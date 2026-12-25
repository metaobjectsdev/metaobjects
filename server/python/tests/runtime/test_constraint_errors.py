"""``constraint_errors`` — the Python half of the cross-port constraint mapping.

Ported from ``runtime-ts``'s ``constraint-errors.ts``, C#'s ``ConstraintErrors`` and Java's
``ConstraintErrors``, so these cases mirror theirs arm for arm rather than testing a fourth
design.
"""

from __future__ import annotations

import sqlite3
import traceback
from types import SimpleNamespace

from metaobjects.codegen.runtime.constraint_errors import (
    RedactedDatabaseError,
    classify_constraint_error,
    redacted_database_error,
)


class _DriverError(Exception):
    """A DBAPI-shaped error: message plus the SQLSTATE attribute drivers populate."""

    def __init__(self, message: str, sqlstate: str | None = None) -> None:
        super().__init__(message)
        self.sqlstate = sqlstate


def test_foreign_key_violation_is_409() -> None:
    failure = classify_constraint_error(
        _DriverError('insert on table "leg" violates foreign key constraint', "23503")
    )
    assert failure is not None
    assert failure.constraint == "foreign_key"
    # A dangling reference conflicts with EXISTING state.
    assert failure.status == 409
    assert failure.error == "constraint_violation"
    assert failure.body() == {"error": "constraint_violation", "constraint": "foreign_key"}


def test_unique_violation_is_409() -> None:
    failure = classify_constraint_error(
        _DriverError("duplicate key value violates unique constraint", "23505")
    )
    assert failure is not None
    assert failure.constraint == "unique"
    assert failure.status == 409


def test_check_and_not_null_are_400() -> None:
    """A value the request itself got wrong, not a conflict with existing state."""
    check = classify_constraint_error(_DriverError("violates check constraint", "23514"))
    assert check is not None and check.constraint == "check" and check.status == 400

    not_null = classify_constraint_error(
        _DriverError("null value in column violates not-null constraint", "23502")
    )
    assert not_null is not None and not_null.constraint == "not_null" and not_null.status == 400


def test_reads_through_a_wrapper_rather_than_the_top_level() -> None:
    """The defect the chain walk exists for.

    A persistence layer's wrapper names no constraint in its own text, so a top-level-only
    read classifies NOTHING and every violation falls to a bare 500 — exactly how the
    TypeScript version first behaved under Drizzle's wrapper.
    """
    driver = _DriverError("violates foreign key constraint", "23503")
    try:
        raise driver
    except _DriverError as exc:
        wrapper = RuntimeError("statement failed")
        wrapper.__cause__ = exc

    assert classify_constraint_error(RuntimeError("statement failed")) is None
    assert classify_constraint_error(wrapper) is not None


def test_reads_the_sqlalchemy_orig_attribute() -> None:
    """SQLAlchemy hands the DBAPI exception on ``.orig`` rather than ``__cause__``."""

    class IntegrityError(Exception):
        def __init__(self, orig: Exception) -> None:
            super().__init__("(psycopg.errors.UniqueViolation) …")
            self.orig = orig

    failure = classify_constraint_error(
        IntegrityError(_DriverError("duplicate key value", "23505"))
    )
    assert failure is not None
    assert failure.constraint == "unique"


def test_falls_back_to_message_text_when_the_driver_gives_no_code() -> None:
    failure = classify_constraint_error(
        _DriverError("UNIQUE constraint failed: shipment.reference")
    )
    assert failure is not None
    assert failure.constraint == "unique"


def test_returns_none_for_anything_that_is_not_a_constraint_violation() -> None:
    """``None`` means RE-RAISE: the operator keeps the diagnostic, the client gets none of it."""
    assert classify_constraint_error(RuntimeError("connection refused")) is None
    assert classify_constraint_error(ValueError("pool exhausted")) is None
    assert classify_constraint_error(None) is None


def test_tolerates_a_self_referential_chain() -> None:
    """A cause cycle is legal and must not spin."""
    a = RuntimeError("a")
    b = RuntimeError("b")
    a.__cause__ = b
    b.__cause__ = a
    assert classify_constraint_error(a) is None


class _DiagError(sqlite3.DatabaseError):
    """psycopg-shaped: ``pgerror`` is the whole message, and ``diag`` names the schema object."""

    def __init__(self) -> None:
        super().__init__("value too long\nDETAIL:  Failing row contains (1, HUNTER2).")
        self.sqlstate = None
        self.pgcode = "22001"
        self.pgerror = str(self)
        self.diag = SimpleNamespace(constraint_name=None, table_name="accounts", column_name="pin_hash")


def _wrapped(inner: Exception) -> RuntimeError:
    try:
        try:
            raise inner
        except Exception as cause:
            raise RuntimeError("could not write ('HUNTER2',)") from cause
    except RuntimeError as exc:
        return exc


def test_a_database_error_is_redacted_to_what_an_operator_needs() -> None:
    exc = _wrapped(_DiagError())
    redacted = redacted_database_error("Account", exc)
    assert isinstance(redacted, RedactedDatabaseError)
    assert str(redacted) == (
        "Account write failed: RuntimeError; _DiagError (code 22001); table accounts; column pin_hash. "
        "The driver's text is left out: it can carry a secret."
    )
    assert redacted.__traceback__ is exc.__traceback__
    assert redacted.__cause__ is None and redacted.__context__ is None


def test_a_logged_redacted_error_prints_no_value() -> None:
    try:
        try:
            raise _wrapped(_DiagError())
        except Exception as exc:
            redacted = redacted_database_error("Account", exc)
            assert redacted is not None
            raise redacted from None
    except RedactedDatabaseError as logged:
        text, message = "".join(traceback.format_exception(logged)), str(logged)
    assert "Account write failed" in text
    assert "in _wrapped" in text  # the original stack is kept
    # This file's own source lines are in the traceback, so the value is looked for in the message.
    assert "Failing row contains" not in message and "HUNTER2" not in message
    assert "_DiagError: value too long" not in text


def test_an_application_error_is_not_redacted() -> None:
    assert redacted_database_error("Account", ValueError("the plan is full")) is None
    assert redacted_database_error("Account", _wrapped(KeyError("x"))) is None


def test_a_real_sqlite_error_is_recognised() -> None:
    with sqlite3.connect(":memory:") as db:
        try:
            db.execute("insert into missing values ('HUNTER2')")
        except sqlite3.Error as exc:
            redacted = redacted_database_error("Account", exc)
    assert redacted is not None and "OperationalError" in str(redacted)
