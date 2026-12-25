"""Map a database constraint violation to a wire response.

A generated CRUD route had no ``try``/``except`` around its write, so a driver failure
propagated out of the handler and FastAPI answered a bare 500. Two problems, and the
first is what a client actually sees:

1. **Wrong status.** A client-supplied foreign key that does not exist, or a value that
   duplicates an existing unique one, is a CLIENT error. The ``identity.reference`` and
   ``identity.secondary`` that declare those constraints are the same metadata the route
   already uses to reject bad enum members and missing required fields — it just never
   translated the constraints the DATABASE enforces.
2. A 500 tells the caller nothing actionable, and an unhandled exception's traceback can
   reach a log (or a debug response) carrying the SQL and its bound parameters. On a POST
   whose columns hold PII that is user data escaping out of generated code the adopter
   never wrote.

This is the Python port of ``runtime-ts``'s ``constraint-errors.ts``, C#'s
``ConstraintErrors`` and Java's ``ConstraintErrors``, and it deliberately keeps their
algorithm rather than inventing a fourth: walk the exception chain, collect codes and
messages, match driver error CODES first with the constraint-name vocabulary as the
fallback. ``docs/features/api-contract.md`` states the ``error`` code vocabulary is not a
hard cross-port invariant beyond ``not_found`` and the filter-parser codes, so there is
exactly ONE code here — ``constraint_violation``, with the offending KIND.

**Why the chain and not the top level:** a persistence layer wraps the driver error
(SQLAlchemy's ``IntegrityError`` carries the DBAPI exception in ``.orig``; a bare ``raise
... from e`` puts it on ``__cause__``), and the wrapper's own text may name no constraint.
A top-level-only read therefore classifies NOTHING — the same defect the TypeScript
version hit under Drizzle's wrapper and the Java one under Spring's ``DataAccessException``.

**Why no driver dependency:** this module must not import psycopg, asyncpg, sqlite3 or
SQLAlchemy — a consumer may be on any of them. SQLSTATE is read from whichever of the
conventional attributes the driver populates (``sqlstate``, ``pgcode``, ``pgerror``,
``code``), and message text covers the drivers that expose none. Only codes and messages
are read — never a statement or its parameters — so the matched text cannot carry user
data into a classification decision.
"""

from __future__ import annotations

import re
from typing import Any, NamedTuple

__all__ = [
    "ConstraintFailure",
    "RedactedDatabaseError",
    "classify_constraint_error",
    "pydantic_issues",
    "redacted_database_error",
    "required_null_issues",
    "unknown_body_keys",
    "unreadable_body_issues",
    "value_error_issues",
    "validation_envelope",
]

#: Constraint kinds worth telling a client apart, in the cross-port snake_case spelling.
_FOREIGN_KEY = "foreign_key"
_UNIQUE = "unique"
_CHECK = "check"
_NOT_NULL = "not_null"

#: The conventional SQLSTATE/code attributes across DBAPI drivers. Read by name so this
#: module imports none of them.
_CODE_ATTRS = ("sqlstate", "pgcode", "pgerror", "code", "errno")

#: How deep to walk a chain. A wrapper whose cause is itself is legal and would otherwise
#: spin; the bound also stops a pathological chain from being walked forever.
_MAX_DEPTH = 8


class ConstraintFailure(NamedTuple):
    """A recognised constraint violation, as status plus the two body fields.

    Never carries SQL, parameters or driver text.
    """

    status: int
    constraint: str

    @property
    def error(self) -> str:
        """The single ``error`` code — see the module docstring for why there is only one."""
        return "constraint_violation"

    def body(self) -> dict[str, str]:
        """The response body for this failure."""
        return {"error": self.error, "constraint": self.constraint}


def _chain(exc: BaseException | None) -> list[Any]:
    """``exc`` and everything in its chain, outermost first.

    Walks ``__cause__`` (``raise ... from``), ``__context__`` (an exception raised while
    handling another) and ``.orig`` (SQLAlchemy's wrapper attribute), which between them
    cover how every common persistence layer hands the driver error on.
    """
    links: list[Any] = []
    seen: set[int] = set()
    queue: list[Any] = [exc]
    depth = 0

    while queue and depth < _MAX_DEPTH:
        cur = queue.pop(0)
        depth += 1
        if cur is None or id(cur) in seen:
            continue
        seen.add(id(cur))
        links.append(cur)

        for attr in ("__cause__", "__context__", "orig"):
            nxt = getattr(cur, attr, None)
            if nxt is not None and id(nxt) not in seen:
                queue.append(nxt)

    return links


def _chain_text(exc: BaseException | None) -> str:
    """Codes and messages for ``exc`` and everything in its chain, upper-cased."""
    parts: list[str] = []
    for cur in _chain(exc):
        for attr in _CODE_ATTRS:
            value = getattr(cur, attr, None)
            if value is not None and not callable(value):
                parts.append(str(value))
        try:
            parts.append(str(cur))
        except Exception:  # noqa: BLE001 - a driver's __str__ must never break classification
            pass
    return " ".join(parts).upper()


def _kind_of(haystack: str) -> str | None:
    """Ordered most- to least-specific, matching the other ports arm for arm.

    A foreign-key violation's message can also contain the word "KEY" from a unique index
    name, so the SQLSTATE arm is what actually discriminates on Postgres; the text arms
    serve the drivers that carry no code.
    """
    if "23503" in haystack or "FOREIGN KEY" in haystack or "SQLITE_CONSTRAINT_FOREIGNKEY" in haystack:
        return _FOREIGN_KEY
    if "23505" in haystack or "UNIQUE CONSTRAINT" in haystack or "SQLITE_CONSTRAINT_UNIQUE" in haystack:
        return _UNIQUE
    if "23514" in haystack or "CHECK CONSTRAINT" in haystack or "SQLITE_CONSTRAINT_CHECK" in haystack:
        return _CHECK
    if "23502" in haystack or "NOT NULL" in haystack or "SQLITE_CONSTRAINT_NOTNULL" in haystack:
        return _NOT_NULL
    return None


def classify_constraint_error(exc: BaseException | None) -> ConstraintFailure | None:
    """The failure ``exc`` represents, or ``None`` when it is not a constraint violation.

    ``None`` means the caller must RE-RAISE, so the operator keeps the diagnostic and the
    client gets a plain 500 carrying none of it (a table that holds a credential raises
    :func:`redacted_database_error` instead). Classifying an unknown failure as a
    constraint violation would tell the caller a falsehood.
    """
    haystack = _chain_text(exc)
    if not haystack:
        return None

    kind = _kind_of(haystack)
    if kind is None:
        return None

    # 409 for referential/uniqueness conflicts with EXISTING state; 400 for a value the
    # request itself got wrong. Both are client errors — neither is a 500.
    status = 409 if kind in (_FOREIGN_KEY, _UNIQUE) else 400
    return ConstraintFailure(status=status, constraint=kind)


#: Class names that mark a database error, matched by NAME anywhere in an exception's MRO so
#: this module imports no driver: DB-API 2's own bases, SQLAlchemy's and asyncpg's.
_DATABASE_ERROR_NAMES = frozenset(
    {"DatabaseError", "InterfaceError", "PendingRollbackError", "PostgresError", "StatementError"}
)

#: What an error CODE looks like (``22001``, ``1406``, ``SQLITE_FULL``). A driver attribute is
#: reported only when it matches: psycopg2's ``pgerror`` is the whole message, row values included.
_CODE_SHAPE = re.compile(r"[A-Z0-9_]{1,40}")

#: Where a driver names the schema object at fault: psycopg's ``diag``, asyncpg's own attributes.
_SCHEMA_ATTRS = ("constraint_name", "table_name", "column_name")


class RedactedDatabaseError(RuntimeError):
    """A database error with everything that could carry a stored value taken out."""


def _error_code(link: Any) -> str | None:
    for attr in _CODE_ATTRS:
        value = getattr(link, attr, None)
        if isinstance(value, (str, int)) and _CODE_SHAPE.fullmatch(str(value)):
            return str(value)
    return None


def redacted_database_error(subject: str, exc: BaseException) -> RedactedDatabaseError | None:
    """``exc`` without its text, or ``None`` when no database error is in its chain.

    A write route over a table that holds a credential raises this in place of a database
    error it does not recognise. The framework logs what a handler raises, and a driver's
    text can carry the row: SQLAlchemy prints the statement's parameters, Postgres a
    ``DETAIL`` line. The error raised instead names the entity (``subject``), each error's
    type and code and, where the driver tells, the constraint, table and column; it keeps the
    original traceback. An error that is not the database's is the application's own to word,
    so it passes through (``None``).
    """
    links = _chain(exc)
    if not any(c.__name__ in _DATABASE_ERROR_NAMES for link in links for c in type(link).__mro__):
        return None

    parts: list[str] = []
    for link in links:
        code = _error_code(link)
        parts.append(type(link).__name__ + (f" (code {code})" if code else ""))
    for attr in _SCHEMA_ATTRS:
        for link in links:
            name = getattr(link, attr, None) or getattr(getattr(link, "diag", None), attr, None)
            if isinstance(name, str):
                parts.append(f"{attr.removesuffix('_name')} {name}")
                break
    message = f"{subject} write failed: {'; '.join(parts)}. The driver's text is left out: it can carry a secret."
    return RedactedDatabaseError(message).with_traceback(exc.__traceback__)


# ---------------------------------------------------------------------------
# The validation envelope: ``400 {"error": "validation", "issues": [...]}``
# ---------------------------------------------------------------------------
#
# Every generated write route answers a body that fails validation with EVERY issue listed,
# in the shape the TypeScript routes use: each issue is ``{"code", "path", "message"}`` where
# ``code`` is one of Zod's names (``invalid_type``, ``too_small``, ``too_big``,
# ``invalid_format``, ``invalid_value``, ``not_multiple_of``, ``unrecognized_keys``,
# ``invalid_union``, ``custom``), ``path`` is the field's WIRE name (the alias) plus any
# nested member names, and ``message`` is this port's own wording.

#: Pydantic error ``type`` -> Zod issue code, for the types that are not decided by a rule below.
_PYDANTIC_CODES: dict[str, str] = {
    "missing": "invalid_type",
    "string_too_long": "too_big",
    "too_long": "too_big",
    "less_than": "too_big",
    "less_than_equal": "too_big",
    "decimal_max_digits": "too_big",
    "decimal_max_places": "too_big",
    "decimal_whole_digits": "too_big",
    "int_parsing_size": "too_big",
    "url_too_long": "too_big",
    "string_too_short": "too_small",
    "too_short": "too_small",
    "greater_than": "too_small",
    "greater_than_equal": "too_small",
    "string_pattern_mismatch": "invalid_format",
    "enum": "invalid_value",
    "literal_error": "invalid_value",
    "multiple_of": "not_multiple_of",
    "extra_forbidden": "unrecognized_keys",
    "union_tag_invalid": "invalid_union",
    "union_tag_not_found": "invalid_union",
}

#: A ``*_parsing`` / ``*_from_*`` type whose text is not in the target's FORMAT (a malformed
#: date, uuid, URL...) is ``invalid_format``; every other ``*_parsing`` (``int_parsing``,
#: ``float_parsing``, ``bool_parsing``, ``decimal_parsing``) is a wrong value TYPE.
_FORMAT_PARSING_PREFIXES: tuple[str, ...] = (
    "date", "datetime", "time", "timedelta", "uuid", "url", "ip", "email",
)


def _issue_code(error_type: str) -> str:
    code = _PYDANTIC_CODES.get(error_type)
    if code is not None:
        return code
    if error_type.endswith("_type") or error_type in ("int_from_float", "is_instance_of"):
        return "invalid_type"
    if error_type.endswith("_parsing"):
        prefix = error_type[: -len("_parsing")]
        return "invalid_format" if prefix in _FORMAT_PARSING_PREFIXES else "invalid_type"
    if error_type.startswith(("date_from_datetime", "datetime_from_date", "time_delta")):
        return "invalid_format"
    return "custom"


def pydantic_issues(errors: list[Any]) -> list[dict[str, Any]]:
    """The envelope's issues for Pydantic's ``ValidationError.errors()`` -- every one, in order.

    ``path`` is Pydantic's ``loc``: the field's alias (the wire name) and, for a nested value
    object, its members after it; ``code`` follows the table above."""
    return [
        {
            "code": _issue_code(str(e.get("type", ""))),
            "path": list(e.get("loc", ())),
            "message": str(e.get("msg", "invalid value")),
        }
        for e in errors
    ]


def required_null_issues(dto: dict[str, Any], required: Any) -> list[dict[str, Any]]:
    """An issue per ``@required`` field *dto* sets to an explicit ``null`` (FR-035 PATCH-2),
    in the order of *required* sorted by name."""
    return [
        {"code": "invalid_type", "path": [k], "message": "expected a value, received null"}
        for k in sorted(required)
        if k in dto and dto[k] is None
    ]


def unknown_body_keys(body: Any, known: Any) -> list[str]:
    """The top-level keys of the JSON object *body* that *known* does not name, sorted by
    code point (``api.unknownFields: reject``). A body that is not a ``dict`` has none: it is
    left to the unreadable-body answer."""
    if not isinstance(body, dict):
        return []
    return sorted(k for k in body if k not in known)


def unreadable_body_issues() -> list[dict[str, Any]]:
    """The single issue for a body that is not a JSON object (``path`` is ``[]``: the body as
    a whole)."""
    return [{"code": "invalid_type", "path": [], "message": "expected a JSON object body"}]


def value_error_issues(exc: ValueError) -> list[dict[str, Any]]:
    """The issues of a decimal-coercion ``ValueError``. The decimal helper raises one carrying
    an ``issues`` list (a wrong type or an out-of-range value, with its wire path); any other
    ``ValueError`` is one ``custom`` issue at the body as a whole."""
    issues = getattr(exc, "issues", None)
    if isinstance(issues, list) and issues:
        return issues
    return [{"code": "custom", "path": [], "message": str(exc)}]


def validation_envelope(issues: list[dict[str, Any]]) -> dict[str, Any]:
    """``{"error": "validation", "issues": [...]}`` -- every issue, with repeats removed.

    A value has one type, so ``invalid_type`` is listed once per path: that is how a required null
    the model also rejects lists once. Any other code keeps each distinct message, so two
    validators failing on one field are both listed."""
    seen: set[tuple[str, str, str]] = set()
    unique: list[dict[str, Any]] = []
    for issue in issues:
        code = issue["code"]
        message = "" if code == "invalid_type" else str(issue.get("message", ""))
        key = (repr(issue["path"]), code, message)
        if key not in seen:
            seen.add(key)
            unique.append(issue)
    return {"error": "validation", "issues": unique}
