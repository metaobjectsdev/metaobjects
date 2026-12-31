"""FastAPI router codegen — one ``<entity>_router.py`` per routed object.

A writable object (``source.rdb @kind="table"``, or a write-through entity) gets
the full CRUD router. A VIEW-backed object — an ``object.projection`` whose only
source is ``@kind="view"`` / ``"materializedView"`` — gets a READ-ONLY router:
GET list + GET by id, with every write verb answering the cross-port
``405 {"error": "method_not_allowed"}`` (F22). ``storedProc`` /
``tableFunction`` are invocations rather than collections and are still skipped.

FR-008 §2.3. Conforms to the cross-port REST API contract
(see ``docs/features/api-contract.md``):

* Routes: ``<apiPrefix>/<entity-plural-lowercase>`` (e.g. ``/api/authors``; the prefix
  is ``apiPrefix`` in ``metaobjects.config.yaml``, default ``/api``).
* 5 CRUD verbs: GET list, GET by id, POST create, PATCH+PUT update, DELETE.
* ``?withCount=1`` switches list response to ``{"rows", "total"}``.
* ``?filter``, ``?search``, ``?sort=field:asc|desc``: the contract's list query, each
  refusal a 400 envelope (``invalid_filter_field``, ``invalid_sort``, ...).
* ``?limit=N&offset=N`` pagination with defaults (limit=50, offset=0).
* HTTP 404 envelope: ``{"error": "not_found"}``.

``storedProc`` / ``tableFunction`` kinds are skipped — they have no
collection-and-item shape to mount.

Filter operators are wired by delegating to the per-entity
``<entity_snake>_filter_allowlist.py`` module (FR-009 §3.5) and the
shared ``metaobjects.codegen.runtime.filter_parser`` helper. Only fields
with ``@filterable: true`` appear in the allowlist (never a ``view.password``
credential, #484, nor in the sort allowlist); everything else
returns ``invalid_filter_field`` per the cross-port wire envelope. The
generated ``list`` handler accepts the FastAPI ``Request`` to read raw
query string, parses it with ``list_query.parse_list_query`` against the
module's ``_LIST_RULES``, and calls the repository ``Protocol``: ``list_query`` /
``count_query`` when the repository has them, else ``list`` / ``count``.

The generated router declares a ``Protocol`` interface for the consumer's
repository — the consumer wires SQLAlchemy / asyncpg / etc. via FastAPI's
``app.dependency_overrides`` mechanism. This keeps the generator framework-
neutral (no SQLAlchemy import in the emitted module) and lets the consumer
pick their preferred persistence layer.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any
from pathlib import Path

from metaobjects.apidocs.naming import collection_segment as _collection_segment
from metaobjects.apidocs.naming import crud_permission, reverse_finder_fn, reverse_finder_in_fn
from metaobjects.apidocs.naming import service_module_name, service_stem
from metaobjects.apidocs.naming import snake_case as _snake_case
from metaobjects.codegen.constants import GENERATED_EDIT_NOTE, GENERATED_MARKER, generated_header_lines
from metaobjects.codegen.field_names import field_names_of, json_name_of, needs_alias
from metaobjects.codegen.generator import EmittedFile, GenContext, Generator, per_entity
from ..runtime.wire_names_emit import write_names
from metaobjects.wire_name_tables import renames
from metaobjects.codegen.generators.tph_plan import (
    tph_unclear_words,
    TphPlan,
    is_tph_subtype,
    route_rules_suffix,
    tph_credential_names,
    tph_plan_for,
)
from metaobjects.codegen.instance_artifacts import has_composite_key, has_item_route
from metaobjects.meta.core.transition.lifecycle import primary_key_fields
from metaobjects.source_resolution import primary_rdb_source
from metaobjects.codegen.import_path import OUTPUT_LAYOUT_FLAT, ModuleScope, import_line, use_import
from metaobjects.codegen.writer import CodeWriter, Piece, PyWriter, call, group, mapping, seq, str_lit
from metaobjects.codegen.name_claims import claimed_module_path
from metaobjects.codegen.value_objects import pkg_of
from metaobjects.codegen.type_map import PyType, field_is_array, py_type_for
from metaobjects.codegen.sent_secrets import hidden_names, refuse_sent_secrets, sent_objects
from metaobjects.codegen.value_objects import object_ref_target
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.loader.validate_field_mutability import (
    is_read_only_mutability,
    is_write_once_mutability,
)
from metaobjects.meta.core.field.credential import is_credential_field
from metaobjects.meta.core.field.flattened_member import flat_key_of_path
from metaobjects.meta.core.field.meta_field import MetaField
from metaobjects.meta.persistence.db import db_constants as dbc
from metaobjects.meta.persistence.db.db_constants import FIELD_ATTR_LOCAL_TIME
from metaobjects.meta.presentation.layout.layout_constants import (
    LAYOUT_ATTR_TEXT_SORT_CASE,
    LAYOUT_SUBTYPE_DATA_GRID,
)
from metaobjects.meta.core.identity.identity_constants import (
    IDENTITY_ATTR_FIELDS,
    IDENTITY_REFERENCE_ATTR_REFERENCES,
    IDENTITY_SUBTYPE_REFERENCE,
)
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_constants import OBJECT_SUBTYPE_REPORT
from metaobjects.meta.persistence.source.source_constants import (
    SOURCE_KIND_TABLE,
)
from metaobjects.codegen.config import DEFAULT_API_PREFIX
from metaobjects.naming import DEFAULT_COLUMN_NAMING
from metaobjects.naming_refs import ref_target
from metaobjects.api_settings import (
    DEFAULT_MAX_PAGE_LIMIT,
    DEFAULT_PAGE_LIMIT,
    UNKNOWN_FIELDS_REJECT,
    ApiPagination,
    ApiSettings,
    api_of,
)
from metaobjects.timers_settings import timers_of
from metaobjects.wire import WIRE_DURATIONS_ISO, WIRE_NATIVE, WireFormat, wire_of
from metaobjects.meta.core.validator import validator_constants as vc
from metaobjects.shared.base_types import TYPE_IDENTITY, TYPE_VALIDATOR

from ..runtime.fr010_field_mapping import is_required
from ..runtime.m2m_codegen import (
    M2mDescriptor,
    build_object_index,
    m2m_relationships,
    pk_field_name,
    resolve_m2m_descriptors,
)
from ..runtime.shared_predicates import (
    DURATION_WIRE_MODULE,
    emits_router,
    has_duration_field,
    is_read_only_routed,
    resolve_write_group,
)

#: Where the emitted router imports its helper runtime (``filter_parser``,
#: ``constraint_errors``) from. ``False`` — the packaged generator — imports the copy
#: installed with ``metaobjects``: ``from metaobjects.codegen.runtime.<m> import ...``.
#: ``metaobjects eject routes`` flips this line to ``True`` in the owned copy, which then
#: EMITS that runtime's source from ``codegen/runtime/`` (the directory beside the owned
#: generators, :data:`RUNTIME_SOURCE_DIR`) into the generated package as ``_runtime/`` and
#: imports it package-relatively. The runtime is then code the adopter owns: edit
#: ``codegen/runtime/<m>.py``, regenerate, and the generated package carries the change.
OWNED_RUNTIME = False

#: The ``sort`` option of the routes generator.
SORT_ALL_SCALARS = "all"
SORT_DECLARED = "declared"
SORT_MODES = (SORT_ALL_SCALARS, SORT_DECLARED)

#: The helper runtime modules the emitted router imports (ADR-0034 Amendment 3: helper
#: tier, not core). Listed on the registry entry too, which is what ``eject`` copies.
RUNTIME_MODULES: tuple[str, ...] = (
    "constraint_errors",
    "decimal_wire",
    "filter_parser",
    "list_query",
    "list_query_sql",
    "wire_names",
)

#: The report-export request helper. A router imports it only when a ``report-export``
#: generator is wired, and an owned router emits it only then, so a project without export
#: gets the same output as before.
EXPORT_RUNTIME_MODULE = "report_export"

#: The service runtime helper (``PermissionRequest``, ``ServiceRefusal``). A router imports
#: it only under ``api.guard: required``, and an owned router emits it only then.
GUARD_RUNTIME_MODULE = "service_runtime"

#: The shared module the ``report-export`` generator emits; the router imports its cap from it.
EXPORT_WRITER_MODULE = "report_export_writer"

#: The generator name whose presence in a run turns the ``?format=`` branch on.
REPORT_EXPORT_GENERATOR = "report-export"

#: The generator name required beside ``routes`` under ``api.guard: required`` (emits each
#: package's ``<Stem>Policy`` protocol and permission list).
SERVICE_GENERATOR = "service"

#: The generated subpackage an owned router emits the runtime into.
RUNTIME_SUBPACKAGE = "_runtime"

#: Where an owned router reads the runtime source it emits. The packaged generator and an
#: ejected copy sit at the same depth relative to their ``runtime/`` sibling
#: (``metaobjects/codegen/generators`` vs ``codegen/generators``), so one expression
#: serves both.
RUNTIME_SOURCE_DIR = Path(__file__).resolve().parent.parent / "runtime"


def _runtime_module(module: str, scope: ModuleScope = ModuleScope()) -> str:
    """The module path an emitted router imports runtime *module* from."""
    if OWNED_RUNTIME:
        return scope.root(f"{RUNTIME_SUBPACKAGE}.{module}")
    return f"metaobjects.codegen.runtime.{module}"


def _comment_lines(*lines: str) -> str:
    """Comment *lines* as file text (one final newline), laid out by the writer."""
    w = CodeWriter()
    for ln in lines:
        w.line(f"# {ln}")
    return w.to_string()


def _owned_runtime_files(export: bool = False, guarded: bool = False) -> list[EmittedFile]:
    """The runtime source an owned router emits beside itself, marked as generated."""
    files = [EmittedFile(
        path=f"{RUNTIME_SUBPACKAGE}/__init__.py",
        content=_comment_lines(
            f"{GENERATED_MARKER} — {GENERATED_EDIT_NOTE}",
            "Helper runtime for the generated routers. Its source is codegen/runtime/.",
        ),
    )]
    extra: list[str] = []
    if export:
        extra.append(EXPORT_RUNTIME_MODULE)
    if guarded:
        extra.append(GUARD_RUNTIME_MODULE)
    for module in (*RUNTIME_MODULES, *extra):
        src = RUNTIME_SOURCE_DIR / f"{module}.py"
        if not src.is_file():
            raise FileNotFoundError(
                f"the owned routes generator emits its runtime from {src}, which does not "
                f"exist. Copy {module}.py back from the installed package's "
                "metaobjects/codegen/runtime/ directory (`python -c \"import "
                "metaobjects.codegen.runtime as r; print(r.__path__[0])\"` prints it)."
            )
        files.append(EmittedFile(
            path=f"{RUNTIME_SUBPACKAGE}/{module}.py",
            content=_comment_lines(
                f"{GENERATED_MARKER} — {GENERATED_EDIT_NOTE} Copied from "
                f"codegen/runtime/{module}.py: edit that file and regenerate."
            )
            + src.read_text(encoding="utf-8"),
        ))
    return files


def _effective_fqn(entity: MetaObject) -> str:
    """``package::name`` via the canonical :meth:`MetaData.resolution_key` (own
    package, else file-default, else ancestor) — multi-file-merge safe. Mirrors the
    entity-model generator's helper of the same name."""
    return entity.resolution_key()


def _scalar_fields(entity: MetaObject) -> list[MetaField]:
    """All effective fields minus ObjectField — same gate the Java/Kotlin
    controllers use for the sort allowlist (object fields have no plain
    column to sort on)."""
    fields = [f for f in entity.fields() if f.sub_type != fc.FIELD_SUBTYPE_OBJECT]
    if entity.sub_type == OBJECT_SUBTYPE_REPORT:
        # A derived report field over an array or a map is one jsonb value: ordering by it is
        # meaningless, so it is not sortable (nor filterable, see the filter allowlist).
        fields = [f for f in fields if f.sub_type != fc.FIELD_SUBTYPE_MAP and not field_is_array(f)]
    # #484: a hidden credential column is no sort key either (an oracle), on every entity kind.
    return [f for f in fields if not is_credential_field(f)]


#: ADR-0019 Amendment 1 (W2): a request body's decimal fields are parsed exactly (no float
#: detour) before validation; a malformed one is the cross-port 400.
def _write_body_check(w: PyWriter) -> None:
    w.text("""
        if dto is _INVALID_JSON:
            return JSONResponse(status_code=400, content={"error": "invalid_json"})
    """)
    w.text("""
        if dto is None:  # the body was not a JSON object: the cross-port 400, not FastAPI's 422
            return JSONResponse(
                status_code=400, content=validation_envelope(unreadable_body_issues())
            )
    """)


#: ``api.unknownFields: reject`` (the default): a body key no declared field names is refused
#: before anything else reads the body. A declared key the client may not set is NOT unknown;
#: it is dropped later, as under ``drop``.
def _write_unknown_fields_check(w: PyWriter) -> None:
    w.text("""
        _unknown = unknown_body_keys(dto, _KNOWN_FIELDS)
        if _unknown:
            return JSONResponse(
                status_code=400, content={"error": "unknown_fields", "fields": _unknown}
            )
    """)


def _write_decimal_coerce_body(w: PyWriter) -> None:
    w.text("""
        try:
            dto = coerce_decimal_fields(dto, _DECIMAL_FIELDS, _DECIMAL_LIMITS, _NESTED_DECIMALS)
        except ValueError as _exc:
            return JSONResponse(
                status_code=400, content=validation_envelope(value_error_issues(_exc))
            )
    """)


def _write_prelude(w: PyWriter, reject: bool) -> None:
    """The start of every create / PUT / PATCH handler: the unreadable-body answer, the
    unknown-key refusal when the project rejects them (``api.unknownFields``), then the exact
    decimal parse."""
    _write_body_check(w)
    if reject:
        _write_unknown_fields_check(w)
    _write_decimal_coerce_body(w)


def _write_known_fields(w: PyWriter, entities: list[MetaObject]) -> None:
    """``_KNOWN_FIELDS``: every field the body may name, on the wire (RESOLVING ``fields()``,
    ADR-0039; for a single-table hierarchy the base's and every subtype's)."""
    names = list(dict.fromkeys(json_name_of(f) for e in entities for f in e.fields()))
    w.gap()
    w.line("_KNOWN_FIELDS: frozenset[str] = ", _py_set_literal(names, frozen=True))


def _limit_too_large_content(max_limit: int) -> str:
    """The cross-port ``400 limit_too_large`` response body literal."""
    msg = (
        f"At most {max_limit} rows per response; "
        "read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit."
    )
    return f'{{"error": "limit_too_large", "maxLimit": {max_limit}, "message": "{msg}"}}'


def _write_list_limit(w: PyWriter, page: ApiPagination | None) -> None:
    """The limit handling at the top of a list handler body. Uses ``api.pagination`` when set,
    else the default page of 50 and ceiling of 1000; a limit above the ceiling is refused with
    ``400 limit_too_large`` (not clamped: the client is told it asked for more than the server
    serves). A malformed or negative bound was already refused by the parser."""
    default_limit = page.default_limit if page is not None else DEFAULT_PAGE_LIMIT
    max_limit = page.max_limit if page is not None else DEFAULT_MAX_PAGE_LIMIT
    w.open(f"if query.limit is not None and query.limit > {max_limit}:")
    w.open("return JSONResponse(")
    w.line(f"status_code=400, content={_limit_too_large_content(max_limit)}")
    w.close(")")
    w.dedent()
    w.line(f"actual_limit = query.limit if query.limit is not None else {default_limit}")
    w.line("actual_offset = query.offset or 0")


#: The request-body dependency of every write route: the body is read with
#: ``parse_float=Decimal`` so a JSON number never passes through a ``float`` (W2). A body that
#: is not JSON yields ``_INVALID_JSON`` (``400 invalid_json``); JSON that is not an object
#: yields ``None`` (``400 {"error": "validation"}``, not FastAPI's own 422).
def _write_json_body(w: PyWriter) -> None:
    w.text('''
        _INVALID_JSON: dict[str, Any] = {}


        async def _json_body(request: Request) -> dict[str, Any] | None:
            """GENERATED — the request body as a JSON object (non-integer numbers are exact `Decimal`s)."""
            try:
                return parse_json_object(await request.body())
            except InvalidJson:
                return _INVALID_JSON
            except ValueError:
                return None
    ''')


def _decimal_field_names(entities: list[MetaObject]) -> list[str]:
    """Names of the ``field.decimal`` fields across *entities* (ADR-0039 resolving), in
    declaration order, de-duplicated."""
    seen: dict[str, None] = {}
    for entity in entities:
        for f in entity.fields():
            if f.sub_type == fc.FIELD_SUBTYPE_DECIMAL:
                seen.setdefault(json_name_of(f), None)
    return list(seen)


def _duration_field_names(entities: list[MetaObject]) -> list[str]:
    """Names of the ``field.duration`` fields across *entities* (ADR-0039 resolving), in
    declaration order, de-duplicated."""
    seen: dict[str, None] = {}
    for entity in entities:
        for f in entity.fields():
            if f.sub_type == fc.FIELD_SUBTYPE_DURATION:
                seen.setdefault(json_name_of(f), None)
    return list(seen)


def _write_duration_fields(
    w: PyWriter, entities: list[MetaObject], wire: WireFormat, scope: ModuleScope
) -> None:
    """The ``_DURATION_FIELDS`` constant a list handler hands the filter coercion: each
    duration field with the parser its filter operand goes through (D4: ISO-8601 only, a
    malformed one is a 400). Under ``wire.durations: native`` there is no ISO rule to hold an
    operand to, so the map is empty and the repository's own handling applies."""
    names = _duration_field_names(entities) if wire.durations == WIRE_DURATIONS_ISO else []
    if names:
        w.use("parse_duration", scope.root(DURATION_WIRE_MODULE))
    w.line(
        "_DURATION_FIELDS: dict[str, object] = ",
        mapping([(str_lit(n), "parse_duration") for n in names]),
    )


def _decimal_limits(entities: list[MetaObject]) -> dict[str, tuple[int, int]]:
    """``{name: (precision, scale)}`` for each decimal field declaring ``@precision``
    (ADR-0039 resolving; the first declaration of a name wins). The column's range (W3):
    a value with more fraction digits than the scale, or more integer digits than
    ``precision - scale``, is refused on input."""
    out: dict[str, tuple[int, int]] = {}
    for entity in entities:
        for f in entity.fields():
            wire_name = json_name_of(f)
            if f.sub_type != fc.FIELD_SUBTYPE_DECIMAL or wire_name in out:
                continue
            limit = _decimal_limit(f)
            if limit is not None:
                out[wire_name] = limit
    return out


def _decimal_limit(f: MetaField) -> tuple[int, int] | None:
    precision = f.attrs().get(fc.FIELD_ATTR_PRECISION)
    scale = f.attrs().get(fc.FIELD_ATTR_SCALE, 0)
    if isinstance(precision, int) and not isinstance(precision, bool) and isinstance(scale, int):
        return (precision, scale)
    return None


def _nested_decimal_spec(vo: MetaObject, seen: frozenset[str]) -> dict[str, Any] | None:
    """The decimal fields inside the value object *vo* (and the value objects it embeds), as
    ``{"d": {name: (precision, scale) | None}, "o": {name: spec}}``, or ``None`` when it holds
    none (ADR-0019 Amendment 1: a decimal inside a jsonb value object follows the top-level rule)."""
    if vo.name in seen:
        return None
    seen = seen | {vo.name}
    spec: dict[str, Any] = {"d": {}, "o": {}}
    for f in vo.fields():
        wire_name = json_name_of(f)
        if f.sub_type == fc.FIELD_SUBTYPE_DECIMAL:
            spec["d"][wire_name] = _decimal_limit(f)
        elif f.sub_type in (fc.FIELD_SUBTYPE_OBJECT, fc.FIELD_SUBTYPE_MAP):
            inner = _field_decimal_spec(f, seen)
            if inner is not None:
                spec["o"][wire_name] = inner
    return spec if spec["d"] or spec["o"] else None


def _field_decimal_spec(f: MetaField, seen: frozenset[str]) -> dict[str, Any] | None:
    """The spec for a value-object-holding field. A ``field.map`` is wrapped as
    ``{"m": <value object spec>}``: the spec applies to EACH map value and the keys are never
    compared with member names. A map whose value is not a value object has no spec."""
    target = object_ref_target(f)
    inner = _nested_decimal_spec(target, seen) if target is not None else None
    if inner is not None and f.sub_type == fc.FIELD_SUBTYPE_MAP:
        return {"m": inner}
    return inner


def _nested_decimals(entities: list[MetaObject]) -> dict[str, Any]:
    """``{object field name: spec}`` for each jsonb value-object field of *entities* that
    reaches a decimal (the first declaration of a name wins)."""
    out: dict[str, Any] = {}
    for entity in entities:
        for f in entity.fields():
            wire_name = json_name_of(f)
            if wire_name in out or f.sub_type not in (fc.FIELD_SUBTYPE_OBJECT, fc.FIELD_SUBTYPE_MAP):
                continue
            spec = _field_decimal_spec(f, frozenset())
            if spec is not None:
                out[wire_name] = spec
    return out


def _vo_shape(vo: MetaObject, seen: frozenset[str]) -> dict[str, Any]:
    """The declared members of the value object *vo*, as ``{"f": [member, ...], "o": {member:
    shape}}`` (``o`` for the members that are themselves value objects or maps of them). What
    ``nullMembers: emit`` fills in; ``omit`` walks it to reach nested value objects."""
    seen = seen | {vo.name}
    shape: dict[str, Any] = {"f": [json_name_of(f) for f in vo.fields()], "o": {}}
    for f in vo.fields():
        inner = _field_shape(f, seen)
        if inner is not None:
            shape["o"][json_name_of(f)] = inner
    return shape


def _field_shape(f: MetaField, seen: frozenset[str]) -> dict[str, Any] | None:
    if f.sub_type not in (fc.FIELD_SUBTYPE_OBJECT, fc.FIELD_SUBTYPE_MAP):
        return None
    target = object_ref_target(f)
    if target is None or target.name in seen:
        return None
    shape = _vo_shape(target, seen)
    return {"m": shape} if f.sub_type == fc.FIELD_SUBTYPE_MAP else shape


def _lit(value: Any) -> Piece:
    """A Python literal for *value* (a dict, list, tuple, string, number or ``None``) as a
    writer piece, so a long one breaks across lines instead of running past the width."""
    if isinstance(value, dict):
        return mapping([(_lit(k), _lit(v)) for k, v in value.items()])
    if isinstance(value, list):
        return seq([_lit(v) for v in value])
    if isinstance(value, tuple):
        if len(value) == 1:
            return ("(", _lit(value[0]), ",)")
        return group("(", [_lit(v) for v in value], ")")
    if isinstance(value, str):
        return str_lit(value)
    return repr(value)


def _write_wire(
    w: PyWriter,
    entities: list[MetaObject],
    wire: WireFormat,
    scope: ModuleScope,
    name: str = "_WIRE",
) -> None:
    """The *name* constant a response of *entities* is written through: the project's ``wire``
    setting (ADR-0019 Amendment 2) and, when ``nullMembers`` is not ``native``, the declared
    members of each value-object field of *entities* (the first declaration of a name wins).
    A ``field.duration`` adds its formatter, imported from the generated package's own
    ``_duration_wire`` module (ISO) or from ``pydantic_core`` (native)."""
    shapes: dict[str, Any] = {}
    if wire.null_members != WIRE_NATIVE:
        for entity in entities:
            for f in entity.fields():
                wire_name = json_name_of(f)
                if wire_name not in shapes and (shape := _field_shape(f, frozenset())) is not None:
                    shapes[wire_name] = shape
    args: list[Piece] = [f'decimals="{wire.decimals}"', f'null_members="{wire.null_members}"']
    if shapes:
        args.append(("shapes=", _lit(shapes)))
    if any(renames(e) for e in entities):
        # The table drops the hidden members itself, each row by its own subtype's.
        constant = name.replace("_WIRE", "_NAMES")
        write_names(w, entities, constant, _runtime_module("wire_names", scope))
        args.append(f"names={constant}")
    elif hidden := hidden_names(entities):
        args.append(("hidden=", _lit(tuple(hidden))))
    if has_duration_field(entities):
        if wire.durations == WIRE_DURATIONS_ISO:
            w.use("format_duration", scope.root(DURATION_WIRE_MODULE))
            args.append(_DURATION_WIRE_ARG)
        else:
            w.use("to_jsonable_python", "pydantic_core")
            args.append(_NATIVE_DURATION_ARG)
    w.gap()
    w.line(f"{name} = ", call("WireOutput", args))


#: The ``WireOutput`` argument a response holding a ``field.duration`` is written with: its
#: ``timedelta`` leaves as the canonical ISO-8601 duration, not FastAPI's float of seconds.
_DURATION_WIRE_ARG = "duration=format_duration"


#: Under ``wire.durations: native`` a ``timedelta`` leaves as Pydantic itself writes it, not as
#: FastAPI's ``jsonable_encoder`` would (a float of seconds).
_NATIVE_DURATION_ARG = "duration=to_jsonable_python"


def _m2m_wire_name(target: str) -> str:
    """The wire constant an M:N traversal onto *target* writes the target's rows through."""
    return f"_WIRE_{_snake_case(target).upper()}"


def _write_m2m_wire(
    w: PyWriter,
    source: str,
    descriptors: list[M2mDescriptor],
    object_index: dict[str, MetaObject],
    wire: WireFormat,
    scope: ModuleScope,
) -> None:
    """One :func:`_m2m_wire_name` constant per distinct M:N target, shaped by the TARGET's
    value-object fields (and its TPH subtypes' when the target is a discriminator base). A
    target whose rows would carry a ``@secret`` is refused as *source*'s relation."""
    relations: dict[str, str] = {}
    for d in descriptors:
        relations.setdefault(d.target_entity, d.relation_name)
    for name, relation in relations.items():
        target = next(o for o in object_index.values() if o.name == name)
        entities = sent_objects(target, object_index)
        refuse_sent_secrets(f'"{source}.{relation}"', entities)
        _write_wire(w, entities, wire, scope, _m2m_wire_name(name))


def _write_decimal_limits(w: PyWriter, entities: list[MetaObject]) -> None:
    limits = _decimal_limits(entities)
    w.gap()
    w.line(
        "_DECIMAL_LIMITS: dict[str, tuple[int, int]] = ",
        mapping([(str_lit(n), f"({p}, {sc})") for n, (p, sc) in limits.items()]),
    )
    w.gap()
    w.line("_NESTED_DECIMALS: dict[str, Any] = ", _lit(_nested_decimals(entities)))


def _required_field_names(entity: MetaObject) -> list[str]:
    """Every @required field name — scalar AND object/jsonb (unlike
    _scalar_fields, which drops object fields for the sort allowlist). FR-035
    PATCH-2 guards present-null on any of these, and a @required jsonb column can
    be nulled just like a scalar one. When an explicit ``update`` view group is
    declared (ADR-0075), only fields inside that group are guarded; a field with
    ``validator.required`` on its active update view is guarded too."""
    # #203/ADR-0045: an @autoSet field is server-owned — never a caller-facing PATCH field, so
    # it is not present-null-checked (a caller-sent null is ignored/stamped, not a 400). Mirrors
    # the Kotlin controller (which excludes @autoSet from its patch-settable set).
    update_group = resolve_write_group(entity, "update")
    out: list[str] = []
    for f in entity.fields():
        if _is_auto_set(f):
            continue
        if update_group.allowed_fields is not None and f.name not in update_group.allowed_fields:
            continue
        view_vals = update_group.view_validators_by_field.get(f.name, ())
        required_by_view = any(
            v.type == TYPE_VALIDATOR and v.sub_type == vc.VALIDATOR_SUBTYPE_REQUIRED
            for v in view_vals
        )
        if is_required(f) or required_by_view:
            out.append(json_name_of(f))
    return out


# --- #203 / ADR-0045: @autoSet stamping in the generated router (above the repo seam) ----------

_AUTO_SET_TEMPORAL_SUBTYPES = (
    fc.FIELD_SUBTYPE_DATE,
    fc.FIELD_SUBTYPE_TIME,
    fc.FIELD_SUBTYPE_TIMESTAMP,
)


def _is_auto_set(field: MetaField) -> bool:
    """True iff *field* is a server-owned ``@autoSet`` column (ADR-0039 resolving read)."""
    return field.get_meta_attr(fc.FIELD_ATTR_AUTO_SET) in (
        fc.AUTO_SET_ON_CREATE,
        fc.AUTO_SET_ON_UPDATE,
    )


def _denied_names(entity: MetaObject) -> list[str]:
    """#484 — the fields a generated create / PATCH / PUT ignores: ``@formExclude`` (RESOLVING
    read) or a credential. Ignored, never 400'd — a generated edit form submits every field it
    was given. Only the HTTP boundary strips them; the entity model and the application's own
    repository still carry the members."""
    return [
        json_name_of(f)
        for f in entity.fields()
        if f.get_meta_attr(fc.FIELD_ATTR_FORM_EXCLUDE) is True or is_credential_field(f)
    ]


#: A write handler's body step, written at the handler's indent (or nothing at all).
BodyStep = Callable[[PyWriter], None]


def _no_step(w: PyWriter) -> None:
    """The body step for a model that needs none: writes nothing."""


def _denied_strip_step(names: list[str], constant: str = "_DENIED_FIELDS") -> BodyStep:
    """The pop-loop for :func:`_denied_names`. Writes nothing when nothing is denied, so
    output stays the same for a model with no ``@formExclude`` and no ``view.password``."""
    if not names:
        return _no_step

    def step(w: PyWriter) -> None:
        w.text(f"""
            # #484: @formExclude / credential fields are IGNORED on write, never 400'd.
            for _denied in {constant}:
                dto.pop(_denied, None)
        """)
    return step


def _write_denied_const(w: PyWriter, names: list[str], constant: str = "_DENIED_FIELDS") -> None:
    if names:
        w.gap()
        w.line(f"{constant}: frozenset[str] = ", _py_set_literal(names, frozen=True))


def _frozen_names(entity: MetaObject) -> list[str]:
    """FR-037 R1 — the field names a PATCH must never write: `@mutability`
    ``readOnly`` (nobody writes it) and ``writeOnce`` (frozen after create).

    ADR-0045: the OUTERMOST generated write artifact enforces the mode, and for
    FastAPI that is the ROUTER, not the ``<Entity>Patch`` model — the handler binds
    ``dto`` as a dict. Since 1.2.1 the router hands the repository only the keys the
    patch model validated (:func:`_write_validated_check`), which already drops these;
    the explicit pop stays as the FR-037 seam an owned router edits."""
    return [
        f.name
        for f in entity.fields()
        if is_read_only_mutability(f) or is_write_once_mutability(f)
    ]


def _write_frozen_strip(w: PyWriter) -> None:
    w.text("""
        # FR-037 R1: @mutability readOnly / writeOnce are not PATCH-settable.
        # STRIPPED, never 400'd — the uniform behaviour of every excluded key
        # on this path. Popping also covers the FR-035 present-null arm, since
        # clearing a column is itself a write.
        for _frozen in _FROZEN_FIELDS:
            dto.pop(_frozen, None)
    """)


def _frozen_strip_step(entity: MetaObject) -> BodyStep:
    """The pop-loop for :func:`_frozen_names`. Writes nothing for an entity declaring no
    non-readWrite mode, so output stays the same for every existing model."""
    return _write_frozen_strip if _frozen_names(entity) else _no_step


def _reaches_aliased_field(obj: MetaObject, seen: frozenset[str] = frozenset()) -> bool:
    """True iff *obj*, or a value object it embeds at any depth, has an aliased field."""
    seen = seen | {_effective_fqn(obj)}
    for f in obj.fields():
        if needs_alias(f):
            return True
        if f.sub_type in (fc.FIELD_SUBTYPE_OBJECT, fc.FIELD_SUBTYPE_MAP):
            target = object_ref_target(f)
            if target is not None and _effective_fqn(target) not in seen and _reaches_aliased_field(target, seen):
                return True
    return False


#: 1.2.1 security fix. The request body cut down to what the input model validated, emitted
#: once per writable router. 1.2.0 validated the body and then handed the RAW body to the
#: repository, so a client-sent server-generated id, a ``readOnly`` field or a name the entity
#: does not declare (an ``isAdmin``) reached the write. Pydantic ignores a key a model does not
#: declare, and the input models leave out every field a client may not set, so keeping only
#: the keys the model validated (at every depth: a nested value object included) drops all of
#: them silently, as the TypeScript routes do. The values stay the body's own (decimal-exact)
#: values, so a repository receives the same value types as in 1.2.0.
def _write_validated_input(w: PyWriter, *, aliased: bool = False) -> None:
    w.gap()
    if aliased:
        w.text('''
            def _validated_input(valid: BaseModel, raw: dict[str, Any]) -> dict[str, Any]:
                """GENERATED — *raw* cut down to the keys *valid* validated, at every depth. A key the
                input model does not declare (an undeclared name, a server-generated id, a readOnly field)
                is dropped silently and never reaches the repository; values stay the body's own."""
                _fields = type(valid).model_fields
                return {
                    (_fields[_k].alias or _k): _validated_value(getattr(valid, _k), raw[_fields[_k].alias or _k])
                    for _k in valid.model_fields_set
                    if (_fields[_k].alias or _k) in raw
                }
        ''')
    else:
        w.text('''
            def _validated_input(valid: BaseModel, raw: dict[str, Any]) -> dict[str, Any]:
                """GENERATED — *raw* cut down to the keys *valid* validated, at every depth. A key the
                input model does not declare (an undeclared name, a server-generated id, a readOnly field)
                is dropped silently and never reaches the repository; values stay the body's own."""
                return {
                    _k: _validated_value(getattr(valid, _k), raw[_k])
                    for _k in valid.model_fields_set
                }
        ''')
    w.gap()
    w.text('''
        def _validated_value(valid: Any, raw: Any) -> Any:
            if isinstance(valid, BaseModel) and isinstance(raw, dict):
                return _validated_input(valid, raw)
            if isinstance(valid, list) and isinstance(raw, list):
                return [_validated_value(v, r) for v, r in zip(valid, raw)]
            if isinstance(valid, dict) and isinstance(raw, dict):
                return {k: _validated_value(v, raw[k]) for k, v in valid.items() if k in raw}
            return raw
    ''')


def _write_validated_check(
    w: PyWriter,
    model: str,
    *comment: str,
    patch: bool = False,
    required_expr: str = "_REQUIRED_FIELDS",
    names: str | None = None,
) -> None:
    """Validate ``dto`` against the input *model*, then rebind it to what the model validated
    (see :func:`_write_validated_input`): the repository never sees any other key.

    A body that fails answers ``400`` listing EVERY issue. On a *patch* the explicit nulls on
    ``@required`` fields (FR-035 PATCH-2) are issues too, listed beside the model's."""
    for line in comment:
        w.line(f"# {line}")
    # A type that renames a field reads a body by JSON name only, never by model name.
    validate = f"{model}(**dto)" if names is None else f"{model}.model_validate(dto, by_alias=True, by_name=False)"
    if patch:
        w.text(f"""
            _issues = required_null_issues(dto, {required_expr})
            try:
                _valid = {validate}
            except ValidationError as _exc:
                _issues += pydantic_issues(_exc.errors())
            if _issues:
                return JSONResponse(status_code=400, content=validation_envelope(_issues))
        """)
    else:
        w.text(f"""
            try:
                _valid = {validate}
            except ValidationError as _exc:
                return JSONResponse(
                    status_code=400, content=validation_envelope(pydantic_issues(_exc.errors()))
                )
        """)
    w.text("""
        # SECURITY (1.2.1): only what the input model validated reaches the repository. A key
        # it does not declare (an undeclared name, a server-generated id, a readOnly or derived
        # field, a frozen one on update) is dropped silently, never 400'd.
        dto = _validated_input(_valid, dto)
    """)
    if names is not None:
        w.line("# From here on every field has its model name.")
        w.line(f"dto = from_wire_names(dto, {names})")


def _auto_set_split(entity: MetaObject) -> tuple[list[MetaField], list[MetaField]]:
    """The entity's ``@autoSet`` temporal fields split into ``(onCreate, onUpdate)``.

    Reads the RESOLVING ``@autoSet`` (ADR-0039) so an inherited
    ``BaseEntity.createdAt/updatedAt`` is honored; a non-temporal field is skipped.
    Both lists are empty for an entity that declares none, keeping its router
    byte-identical to the pre-#203 output."""
    on_create: list[MetaField] = []
    on_update: list[MetaField] = []
    for f in entity.fields():
        if f.sub_type not in _AUTO_SET_TEMPORAL_SUBTYPES:
            continue
        mode = f.get_meta_attr(fc.FIELD_ATTR_AUTO_SET)  # ADR-0039 resolving: may be inherited via extends
        if mode == fc.AUTO_SET_ON_CREATE:
            on_create.append(f)
        elif mode == fc.AUTO_SET_ON_UPDATE:
            on_update.append(f)
    return on_create, on_update


def _auto_set_stamp_expr(field: MetaField, base_var: str) -> str:
    """The inline now()-expression for an ``@autoSet`` *field*, derived from one shared
    tz-aware *base_var* datetime so every column stamped in one op is equal (a fresh
    row's created == updated). Keyed off the COLUMN's temporal type: ``field.date`` →
    ``.date()``; ``field.time`` → ``.time()``; ``field.timestamp`` → the tz-aware base
    (``@localTime`` → a naive wall-clock value). Mirrors ObjectManager._auto_set_stamp."""
    sub = field.sub_type
    if sub == fc.FIELD_SUBTYPE_DATE:
        return f"{base_var}.date()"
    if sub == fc.FIELD_SUBTYPE_TIME:
        return f"{base_var}.time()"
    is_tz = field.get_meta_attr(dbc.FIELD_ATTR_LOCAL_TIME) is not True  # ADR-0039 resolving
    return base_var if is_tz else f"{base_var}.replace(tzinfo=None)"


def _auto_set_stamp_step(fields: list[MetaField], comment: str) -> BodyStep:
    """A handler-body step stamping *fields* into ``dto`` from ONE captured base instant (so
    all same-op columns are equal), led by *comment*. Writes nothing for no fields, so a
    non-@autoSet router stays the same."""
    if not fields:
        return _no_step

    def step(w: PyWriter) -> None:
        w.line(f"# {comment}")
        w.line("_asnow = _dt.datetime.now(_dt.timezone.utc)")
        for f in fields:
            w.line(f'dto[{str_lit(f.name)}] = {_auto_set_stamp_expr(f, "_asnow")}')
    return step


def _update_autoset_step(on_create: list[MetaField], on_update: list[MetaField]) -> BodyStep:
    """The PATCH / PUT step: drop the write-once onCreate column(s), then bump onUpdate."""
    bump = _auto_set_stamp_step(
        on_update, "#203/ADR-0045: bump onUpdate @autoSet column(s) (server-owned)."
    )

    def step(w: PyWriter) -> None:
        for f in on_create:
            w.line(f"dto.pop({str_lit(f.name)}, None)  # onCreate @autoSet is write-once (server-owned)")
        bump(w)
    return step


def _m2m_target_discs(mounts: list[M2mDescriptor]) -> dict[str, set[str | None]]:
    """Per relation NAME, the set of target discriminators every mount of that
    name resolves to (``None`` = a non-TPH target) — the ONE decision both the
    ``find_related_<relation>`` seam signature and every call site derive from.
    A name mounted more than once (a TPH hierarchy serves it at the base path and
    under subtype segments, and a subtype may legally SHADOW a base-declared
    relationship with a target of different TPH-ness) must not let one mount's
    descriptor decide the seam for all of them."""
    out: dict[str, set[str | None]] = {}
    for d in mounts:
        out.setdefault(d.relation_name, set()).add(d.target_discriminator)
    return out


def _target_subtype_params(discs: set[str | None]) -> list[str]:
    """FW-8 follow-up: the ``target_subtype`` parameter of a ``find_related_<relation>``
    Protocol signature, decided per relation NAME from *discs* (:func:`_m2m_target_discs`):
    none when no mount of the name targets a TPH subtype (unchanged output for the
    overwhelming common case); ``target_subtype: str`` when every mount does; and
    ``target_subtype: str | None`` when only some do — the parameter then threads
    UNIFORMLY for the name, the non-TPH mounts passing an explicit ``None``, so the seam
    and every call site agree on arity."""
    if not discs or discs == {None}:
        return []
    if None in discs:
        return ["target_subtype: str | None"]
    return ["target_subtype: str"]


def _target_subtype_arg(d: M2mDescriptor, discs: set[str | None]) -> str:
    """The call-site counterpart of :func:`_target_subtype_params`, derived from
    the SAME per-name decision: nothing when the name has no parameter, this
    mount's resolved ``@discriminatorValue`` literal when it does, and an
    explicit ``None`` literal for a non-TPH mount of a name that threads it."""
    if not discs or discs == {None}:
        return ""
    if d.target_discriminator is None:
        return ", None"
    return f', "{d.target_discriminator}"'


def _py_set_literal(names: list[str], *, frozen: bool = False) -> Piece:
    """A Python set/frozenset literal from field names, matching the generated allowlist
    idiom (one quoted name per line when it does not fit). Empty → ``frozenset()`` / ``set()``."""
    if not names:
        return "frozenset()" if frozen else "set()"
    body = group("{", [str_lit(name) for name in names], "}")
    return ("frozenset(", body, ")") if frozen else body


def _pk_py_type(entity: MetaObject) -> PyType:
    """The Python type of the entity's primary-key path/id parameter, derived
    from the PK field's declared subtype via ``type_map.py_type_for`` — the same
    mapper the Pydantic entity model uses, so ``field.uuid`` binds ``uuid.UUID``
    on the route exactly as it does on the model (mirrors the C#
    RoutesGenerator's ``CSharpNaming.ScalarFor(pkField.SubType)``).

    Composite PK → ``@fields[0]`` (the TS ``getPkInfo`` behavior); no primary
    identity / unresolvable field → ``int`` (the ``field.long`` default).
    """
    name = pk_field_name(entity)
    pk_field = next((f for f in entity.fields() if f.name == name), None)
    if pk_field is None:
        return PyType("int")
    return py_type_for(pk_field)


#: The ``except`` arm every generated WRITE handler carries, emitted verbatim.
#:
#: A generated CRUD route had no try/except around its write, so a driver failure reached
#: FastAPI's default handler and the caller got a bare 500 — for what is a CLIENT error
#: (a foreign key that does not exist, a value duplicating a unique one), both declared by
#: the same metadata the route already validates against. An UNRECOGNISED exception is
#: re-raised bare, so the operator keeps the full diagnostic and the caller gets a plain
#: 500 carrying none of it. When the table holds a credential, *redact_as* names the entity
#: and an unrecognised DATABASE error is raised without the driver's text instead, because
#: the framework logs it and that text can carry the row. See ``runtime/constraint_errors.py``.
def _write_constraint_except(w: PyWriter, redact_as: str | None = None) -> None:
    if redact_as is not None:
        w.text(f"""
            except Exception as exc:
                failure = classify_constraint_error(exc)
                if failure is None:
                    redacted = redacted_database_error("{redact_as}", exc)
                    if redacted is None:
                        raise
                    raise redacted from None
                return JSONResponse(status_code=failure.status, content=failure.body())
        """)
        return
    w.text("""
        except Exception as exc:
            failure = classify_constraint_error(exc)
            if failure is None:
                raise
            return JSONResponse(status_code=failure.status, content=failure.body())
    """)


@dataclass(frozen=True)

class ReverseFk:
    """One FK an entity ``E`` holds (ADR-0038): the FK FIELD name on ``E`` and the
    bare target entity (``T``) it references. Drives the reverse finder pair on
    ``E``'s repository so ``T`` can navigate to its referencing ``E`` rows."""

    fk_field: str
    target_entity: str


def reverse_fks_for(entity: MetaObject) -> list[ReverseFk]:
    """The entity's ``identity.reference`` FKs, in declaration order — the
    cross-port-canonical source for the reverse-finder pair (mirrors the TS
    ``reverseFksFor``). Each reference contributes one FK field + target entity;
    malformed references (no ``@fields`` / no ``@references``) are skipped.

    ADR-0039 — RESOLVING (children() + get_meta_attr): mirrors the TS
    ``entity.referenceIdentities()`` + ``ref.fields``/``ref.targetEntity`` (all
    resolving); an ``identity.reference`` inherited via ``extends`` is honored.
    """
    out: list[ReverseFk] = []
    for c in entity.children():
        if c.type != TYPE_IDENTITY or c.sub_type != IDENTITY_SUBTYPE_REFERENCE:
            continue
        fields = c.get_meta_attr(IDENTITY_ATTR_FIELDS)  # ADR-0039: resolving (identity attr)
        fk_field: str | None = None
        if isinstance(fields, (list, tuple)) and len(fields) == 1 and isinstance(fields[0], str):
            fk_field = fields[0]
        elif isinstance(fields, str) and fields and "," not in fields:
            fk_field = fields.strip() or None
        # #368 fallout: @references may be the dotted `Entity.field` /
        # `Entity.fieldA,fieldB` explicit-fields form (e.g. "acme::sport::Team.id"),
        # not just a bare/qualified entity name; ref_target binds the owner entity and
        # drops that dotted tail, and its short name is the generated identifier.
        bound = ref_target(c, IDENTITY_REFERENCE_ATTR_REFERENCES)
        if not fk_field or bound is None:
            continue
        # A reference over a flattened value-object member names its flat key on the
        # table (`address.countryId` -> `addressCountryId`), as TypeScript does.
        out.append(ReverseFk(fk_field=flat_key_of_path(entity, fk_field), target_entity=bound.name))
    return out


def _write_sort_clause_type(w: PyWriter) -> None:
    """The ``_SortClause`` model, the sort argument of ``list()``."""
    w.gap()
    w.open("class _SortClause(BaseModel):")
    w.doc("GENERATED — parsed sort directive (field + asc/desc).")
    w.blank()
    w.line("field: str")
    w.line("direction: str")
    w.dedent()


def _auth_docstring_lines(
    *, read_only: bool, guarded: bool = False, policy_class: str = ""
) -> list[str]:
    """The auth-seam paragraph of every generated router's module docstring (#367, ADR-0066
    Amendment 1), led by the blank line that separates it from what comes before.

    Under ``api.guard: required``, every verb asks the package policy for its derived CRUD
    permission (401 ``unauthenticated`` with no actor, 403 ``forbidden`` when refused) and the
    router is mounted through ``include(app, policy=..., get_actor=...)``. Otherwise the router
    is unauthenticated and points at ``api.guard: required``.

    *read_only* only swaps "these endpoints" for "these read endpoints" on a projection's
    GET-only surface; the guidance is otherwise identical."""
    verbs = "read endpoints" if read_only else "endpoints"
    op_kind = "`operation.query`" if read_only else "`operation.query` or `operation.command`"
    if guarded:
        return [
            "",
            f"Auth: these {verbs} are guarded (`api.guard: required`). Every verb asks",
            f"`{policy_class}.allows` for its derived CRUD permission (401 `unauthenticated`",
            "with no actor, 403 `forbidden` when refused). Mount with",
            "`include(app, policy=..., get_actor=...)` — omitting either raises `TypeError`.",
            "",
            'A row-ownership rule ("only the owner may read this row") cannot be expressed as a',
            f"derived CRUD permission: omit this router and declare an owner-scoped {op_kind}",
            "with `@permission` (served by `service` and `service-routes`) whose body filters by",
            "`ctx.actor`.",
        ]
    return [
        "",
        f"Auth: these {verbs} are unauthenticated (`api.guard` is not `required`). Set",
        '`"api": {"guard": "required"}` in `.metaobjects/config.json` (and wire `service`)',
        "to ask the package policy on every verb, or include the router with a dependency,",
        "e.g. `app.include_router(router, dependencies=[Depends(require_auth)])`.",
        "",
        'A row-ownership rule ("only the owner may read this row") cannot be expressed as a',
        f"router dependency: omit this router and declare an owner-scoped {op_kind} with",
        "`@permission` (served by `service` and `service-routes`) whose body filters by",
        "`ctx.actor`.",
    ]


def _policy_class_name(entity: MetaObject) -> str:
    """The package policy Protocol name for *entity*: ``CatalogPolicy``."""
    return f"{service_stem(pkg_of(entity))}Policy"


def _m2m_permission(d: M2mDescriptor) -> str:
    """The derived permission an M:N traversal asks: the target entity's ``list`` permission."""
    return f"{d.target_entity}.list" if not d.target_package else f"{d.target_package}.{d.target_entity}.list"


def _use_guard_imports(w: PyWriter, scope: ModuleScope, policy_class: str) -> None:
    """Imports a guarded router needs for ``include(...)`` and ``_check_permission``."""
    w.use("Callable", "collections.abc")
    w.use("FastAPI", "fastapi")
    use_import(w, import_line(scope.sibling(scope.pkg, service_module_name(scope.pkg)), policy_class))
    w.use("PermissionRequest", _runtime_module(GUARD_RUNTIME_MODULE, scope))
    w.use("ServiceRefusal", _runtime_module(GUARD_RUNTIME_MODULE, scope))


def _write_guard_helpers(w: PyWriter, policy_class: str) -> None:
    """Emit ``_get_policy``, ``_get_actor``, ``_check_permission`` and ``include(...)`` for a
    guarded router under ``api.guard: required``."""
    w.gap()
    w.open(f"def _get_policy() -> {policy_class}[Any]:")
    w.doc("GENERATED — the package policy. Wired by `include(app, policy=..., get_actor=...)`.")
    w.line(
        "raise ",
        call("NotImplementedError", [
            str_lit("Mount this router with include(app, policy=..., get_actor=...)")
        ]),
    )
    w.dedent()
    w.gap()
    w.open("def _get_actor(request: Request) -> Any:")
    w.doc("GENERATED — the caller resolved from `request` (`None` if anonymous). Wired by `include(...)`.")
    w.line(
        "raise ",
        call("NotImplementedError", [
            str_lit("Mount this router with include(app, policy=..., get_actor=...)")
        ]),
    )
    w.dedent()
    w.gap()
    w.open(
        group(
            "def _check_permission(",
            [f"policy: {policy_class}[Any]", "actor: Any", "permission: str"],
            ")",
        ),
        " -> JSONResponse | None:",
    )
    w.doc("GENERATED — ask the policy; refused, answer 401 `unauthenticated` with no actor else 403 `forbidden`.")
    w.open("if policy.allows(PermissionRequest(permission, actor)):")
    w.line("return None")
    w.dedent()
    w.line("refusal = ServiceRefusal.permission_denied(actor)")
    w.line("return JSONResponse(status_code=refusal.status, content=refusal.body)")
    w.dedent()
    w.gap()
    w.open(
        group(
            "def include(",
            [
                "app: FastAPI",
                "*",
                f"policy: {policy_class}[Any]",
                "get_actor: Callable[[Request], Any]",
            ],
            ")",
        ),
        " -> None:",
    )
    w.doc(
        "GENERATED — mount this guarded router onto `app` with its required `policy` and `get_actor`.",
        "",
        "Both `policy` and `get_actor` are required keyword arguments; leaving either out raises",
        "`TypeError` at import.",
    )
    w.open("if policy is None:")
    w.line('raise TypeError("include() requires a policy (got None)")')
    w.dedent()
    w.open("if not callable(get_actor):")
    w.line('raise TypeError("include() requires a callable get_actor")')
    w.dedent()
    w.line("app.include_router(router)")
    w.line("app.dependency_overrides[_get_policy] = lambda: policy")
    w.line("app.dependency_overrides[_get_actor] = get_actor")
    w.dedent()


def _guard_params(policy_class: str | None) -> list[str]:
    """FastAPI dependencies injected into a guarded route handler."""
    if policy_class is None:
        return []
    return [
        f"policy: Annotated[{policy_class}[Any], Depends(_get_policy)]",
        "actor: Annotated[Any, Depends(_get_actor)]",
    ]


def _write_guard_check(w: PyWriter, permission: str | None) -> None:
    """First lines of a guarded route handler: ask the policy before reading or writing."""
    if permission is None:
        return
    w.open(f'if (_denied := _check_permission(policy, actor, "{permission}")) is not None:')
    w.line("return _denied")
    w.dedent()


def _write_get_repository(w: PyWriter, repo_class: str) -> None:
    w.gap()
    w.open(f"def get_repository() -> {repo_class}:")
    w.doc("GENERATED — consumer overrides via `app.dependency_overrides[get_repository]`.")
    w.line(
        "raise ",
        call("NotImplementedError", [
            str_lit("Override get_repository via FastAPI dependency_overrides in the consumer app")
        ]),
    )
    w.dedent()


def _write_timer_failure_helper(w: PyWriter, scope: ModuleScope) -> None:
    """Skip 4xx ServiceRefusal and Starlette/FastAPI HTTPException as route timer failures."""
    w.use("HTTPException", "starlette.exceptions")
    refusal = w.use("ServiceRefusal", _runtime_module(GUARD_RUNTIME_MODULE, scope))
    w.gap()
    w.open("def _is_server_failure(exc: BaseException) -> bool:")
    w.open(f"if isinstance(exc, {refusal}):")
    w.line("return exc.status >= 500")
    w.dedent()
    w.open("if isinstance(exc, HTTPException):")
    w.line("return exc.status_code >= 500")
    w.dedent()
    w.line("return True")
    w.dedent()


def _open_def(
    w: PyWriter,
    name: str,
    params: list[str],
    returns: str,
    *decorators: str,
    timer_name: str | None = None,
    timer_op: str | None = None,
) -> None:
    """Start a top-level ``def`` (after the gap and its decorators): the parameter list breaks
    one per line when the signature does not fit. When *timer_name* and *timer_op* are set,
    opens ``with open_layer(timer_name, timer_op, is_failure=_is_server_failure):``."""
    w.gap()
    for d in decorators:
        w.line(d)
    w.open(group(f"def {name}(", list(params), ")"), f" -> {returns}:")
    if timer_name is not None and timer_op is not None:
        w.use("open_layer", "metaobjects.timers")
        w.open(f"with open_layer({str_lit(timer_name)}, {str_lit(timer_op)}, is_failure=_is_server_failure):")


def _close_def(w: PyWriter, timer_name: str | None = None) -> None:
    if timer_name is not None:
        w.dedent()
    w.dedent()


def _repo_param(repo_class: str) -> str:
    return f"repo: Annotated[{repo_class}, Depends(get_repository)]"


#: The Protocol docstring paragraph on the optional whole-query methods.
_LIST_QUERY_METHODS_DOC: tuple[str, ...] = (
    "",
    "Optional: `list_query(query)` / `count_query(query)` (a `ListQuery`, after any",
    "subtype argument) take the whole parsed list query. Without them a query with",
    "`or`, `search` or several sort keys raises `UnsupportedListQuery`.",
)


#: The list-route query parameters, declared for the OpenAPI document. They are read as text
#: so FastAPI never answers its own 422; ``parse_list_query`` reads the raw query string.
_LIST_QUERY_PARAMS: tuple[str, ...] = (
    "limit: str | None = Query(None)",
    "offset: str | None = Query(None)",
    "sort: str | None = Query(None)",
    "search: str | None = Query(None)",
    'with_count: str | None = Query(None, alias="withCount")',
    'with_more: str | None = Query(None, alias="withMore")',
    'with_next: str | None = Query(None, alias="withNext")',
    "after: str | None = Query(None)",
)


#: PK annotations whose path text the route parses itself, so a bad id is the contract's
#: ``400 invalid_id`` and not FastAPI's 422.
_PARSED_PK_TYPES = ("int", "uuid.UUID")


def _pk_path_param(pk_param: str, pk_type: str) -> str:
    return f"{pk_param}: {'str' if pk_type in _PARSED_PK_TYPES else pk_type}"


def _write_id_check(w: PyWriter, pk_param: str, pk_type: str, pk_bits: int = 64) -> str:
    """Parse the path id into the key's type; returns the expression the repository takes."""
    if pk_type not in _PARSED_PK_TYPES:
        return pk_param
    refusal = 'return JSONResponse(status_code=400, content={"error": "invalid_id"})'
    if pk_type == "int":
        w.line(f"key = parse_integer_id({pk_param}, {pk_bits})")
        w.open("if key is None:")
        w.line(refusal)
        w.dedent()
    else:
        w.open(f"if not is_uuid_text({pk_param}):")
        w.line(refusal)
        w.dedent()
        w.line(f"key = uuid.UUID({pk_param})")
    return "key"


def _pk_bits(entity: MetaObject) -> dict[str, int]:
    """``{"pk_bits": 32}`` for an ``int`` key; nothing otherwise (64 is the default)."""
    name = pk_field_name(entity)
    if any(f.name == name and f.sub_type == fc.FIELD_SUBTYPE_INT for f in entity.fields()):
        return {"pk_bits": 32}
    return {}


def _use_list_imports(w: PyWriter, scope: ModuleScope, pk_type: str) -> None:
    """The ``list_query`` runtime names a router with a list route uses."""
    names = [
        "FilterRule", "ListQuery", "ListQueryRefusal", "ListRules", "SortRule", "encode_marker",
        "filter_rules", "list_page_body", "no_identity_refusal", "parse_list_query",
        "repository_count", "repository_rows", "simple_leaves",
    ]
    if pk_type == "int":
        names.append("parse_integer_id")
    elif pk_type == "uuid.UUID":
        names.append("is_uuid_text")
    for name in names:
        w.use(name, _runtime_module("list_query", scope))


def _filter_rule_piece(f: MetaField) -> Piece | None:
    """The ``FilterRule(...)`` of one field, without its operators (the allowlist's); ``None``
    for a plain string field."""
    sub = f.sub_type
    args: list[Piece] = []
    if sub == fc.FIELD_SUBTYPE_BOOLEAN:
        args.append('kind="boolean"')
    elif sub in (
        fc.FIELD_SUBTYPE_INT, fc.FIELD_SUBTYPE_LONG, fc.FIELD_SUBTYPE_DOUBLE,
        fc.FIELD_SUBTYPE_FLOAT, fc.FIELD_SUBTYPE_DECIMAL, fc.FIELD_SUBTYPE_CURRENCY,
    ):
        args.append('kind="number"')
    elif sub in (fc.FIELD_SUBTYPE_DATE, fc.FIELD_SUBTYPE_TIME, fc.FIELD_SUBTYPE_TIMESTAMP):
        args.append('kind="datetime"')
    # Value checks hold for a scalar field only: an array field's operand is not one element.
    if not field_is_array(f):
        if sub in (fc.FIELD_SUBTYPE_INT, fc.FIELD_SUBTYPE_LONG, fc.FIELD_SUBTYPE_CURRENCY):
            args.append("integer=True")
        elif sub in (
            fc.FIELD_SUBTYPE_DATE, fc.FIELD_SUBTYPE_TIME, fc.FIELD_SUBTYPE_TIMESTAMP,
            fc.FIELD_SUBTYPE_UUID, fc.FIELD_SUBTYPE_DECIMAL, fc.FIELD_SUBTYPE_DURATION,
        ):
            args.append(["format=", str_lit(sub)])
            if sub == fc.FIELD_SUBTYPE_TIMESTAMP and f.attrs().get(FIELD_ATTR_LOCAL_TIME) not in (True, "true"):
                args.append("instant=True")
        elif sub == fc.FIELD_SUBTYPE_ENUM:
            # ADR-0039: resolving, so @values inherited from an abstract enum is seen.
            values = f.attrs().get(fc.FIELD_ATTR_VALUES)
            if isinstance(values, list) and values:
                args.append(["enum_values=", group("(", [str_lit(str(v)) for v in values], ",)" if len(values) == 1 else ")")])
            numbers = f.attrs().get(fc.FIELD_ATTR_INT_VALUE_MAP)
            if isinstance(numbers, dict) and numbers:
                args.append(["stored=", mapping([(str_lit(str(k)), str(int(v))) for k, v in numbers.items()])])
    return call("FilterRule", args) if args else None


def _bool_attr(raw: Any) -> bool | None:
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, str):
        low = raw.lower()
        if low == "true":
            return True
        if low == "false":
            return False
    return None


def _declared_sortable(f: MetaField) -> bool:
    """``@sortable: true``, or no ``@sortable`` and ``@filterable: true``; never an array or a map."""
    if field_is_array(f) or f.sub_type in (fc.FIELD_SUBTYPE_MAP, fc.FIELD_SUBTYPE_OBJECT):
        return False
    sortable = _bool_attr(f.attrs().get(fc.FIELD_ATTR_SORTABLE))
    if sortable is not None:
        return sortable
    return _bool_attr(f.attrs().get(fc.FIELD_ATTR_FILTERABLE)) is True


def _identity_fields(entity: MetaObject, *, writable: bool) -> tuple[str, ...]:
    """Primary identity field names on *entity* (for keyset tie-breaks and markers), or ``()``."""
    if entity.sub_type == OBJECT_SUBTYPE_REPORT:
        return ()
    entity_fields = list(entity.fields())
    by_name = {f.name: f for f in entity_fields}
    primary = entity.primary_identity()
    if primary is None:
        if not writable:
            return ()
        id_field = by_name.get("id")
        return (field_names_of(id_field).json,) if id_field is not None else ("id",)
    raw_fields = primary.get_meta_attr("fields")
    names: list[str] = []
    if isinstance(raw_fields, (list, tuple)):
        names = [str(f).strip() for f in raw_fields if str(f).strip()]
    elif isinstance(raw_fields, str) and raw_fields.strip():
        names = [p.strip() for p in raw_fields.split(",") if p.strip()]
    resolved: list[str] = []
    for n in names:
        if n in by_name:
            resolved.append(field_names_of(by_name[n]).json)
            continue
        ext = next((f for f in entity_fields if (f.super_ref or "").endswith(f".{n}")), None)
        if ext is not None:
            resolved.append(field_names_of(ext).json)
    if not resolved and writable:
        id_field = by_name.get("id")
        return (field_names_of(id_field).json,) if id_field is not None else ("id",)
    return tuple(resolved)


def _is_text_sort_field(field: MetaField) -> bool:
    if field_is_array(field):
        return False
    if field.sub_type == fc.FIELD_SUBTYPE_STRING:
        col_type = field.attrs().get(dbc.FIELD_ATTR_DB_COLUMN_TYPE)
        return col_type not in ("uuid", "jsonb")
    if field.sub_type == fc.FIELD_SUBTYPE_URI:
        return True
    if field.sub_type == fc.FIELD_SUBTYPE_ENUM:
        return field.attrs().get(fc.FIELD_ATTR_INT_VALUE_MAP) is None
    return False


def _declared_text_sort_cases(entities: list[MetaObject]) -> tuple[str, ...]:
    seen: set[str] = set()
    for e in entities:
        for layout in e.children():
            if layout.type != "layout" or layout.sub_type != LAYOUT_SUBTYPE_DATA_GRID:
                continue
            v = layout.attrs().get(LAYOUT_ATTR_TEXT_SORT_CASE)
            if v in ("insensitive", "sensitive"):
                seen.add(v)
    return tuple(m for m in ("insensitive", "sensitive") if m in seen)


def _write_list_rules(
    w: PyWriter,
    entities: list[MetaObject],
    ops_const: str,
    sort_field_nodes: list[MetaField],
    reserves_format: bool = False,
    *,
    unclear: dict[str, str] | None = None,
    suffix: str = "",
) -> None:
    """``_FIELD_RULES`` and ``_LIST_RULES`` (with *suffix*) for the fields of *entities*, keyed
    by the words a client sends; a renamed field also says which model name the word means."""
    unclear = unclear or {}
    fields = [f for e in entities for f in e.fields()]
    credentials = {f.name for f in fields if is_credential_field(f)}
    specs: dict[str, Piece | None] = {}
    models: dict[str, str] = {}
    for f in fields:
        if f.name not in credentials and f.effective_json_name not in unclear:
            specs.setdefault(json_name_of(f), _filter_rule_piece(f))
            if f.effective_json_name != f.name:
                models[f.effective_json_name] = f.name
    spec_map = mapping([(str_lit(n), piece) for n, piece in specs.items() if piece is not None])
    text_cases = _declared_text_sort_cases(entities)
    sorts: dict[str, Piece] = {}
    for f in sort_field_nodes:
        if f.effective_json_name in unclear:
            continue
        order = f.attrs().get(fc.FIELD_ATTR_SORTABLE_DEFAULT_ORDER)
        rule: list[Any] = [str_lit(order)] if order == "desc" else []
        if text_cases and _is_text_sort_field(f):
            cases_lit = "(" + ", ".join(str_lit(c) for c in text_cases) + ("," if len(text_cases) == 1 else "") + ")"
            rule.append(["text_sort_cases=", cases_lit])
        sorts[str(json_name_of(f))] = call("SortRule", rule)
    w.line(f"_FIELD_RULES{suffix}: dict[str, FilterRule] = ", spec_map)
    w.line(f"_LIST_RULES{suffix} = ", call("ListRules", [
        ["filters=", call("filter_rules", [ops_const, f"_FIELD_RULES{suffix}"])],
        ["sort=", mapping([(str_lit(n), piece) for n, piece in sorts.items()])],
        ["field_names=", _py_set_literal(list(specs), frozen=True)],
        ["identity=", "_IDENTITY"],
        ["values=", f"_FIELD_RULES{suffix}"],
        *([["reserves_format=", "True"]] if reserves_format else []),
        *([["models=", _lit(models)]] if models else []),
        *([["elsewhere=", _lit(unclear)]] if unclear else []),
    ]))


def _write_list_support(
    w: PyWriter,
    entities: list[MetaObject],
    ops_const: str,
    sort_field_nodes: list[MetaField],
    identity: tuple[str, ...] = (),
    reserves_format: bool = False,
    unclear: dict[str, str] | None = None,
) -> None:
    """``_LIST_RULES`` (the parser's allowlist), ``_IDENTITY`` (primary key fields) and
    ``_legacy_args`` (the ``list()`` / ``count()`` arguments). *entities* is the table's
    objects: one, or a whole hierarchy. *unclear* are the words the whole table refuses."""
    renaming = any(renames(e) for e in entities)
    models = {f.effective_json_name: f.name for e in entities for f in e.fields()}
    if renaming:
        identity = tuple(models.get(n, n) for n in identity)
    w.gap()
    id_lit = (
        "(" + ", ".join(str_lit(n) for n in identity) + ("," if len(identity) == 1 else "") + ")"
    )
    w.line(f"_IDENTITY: tuple[str, ...] = {id_lit}")
    _write_list_rules(w, entities, ops_const, sort_field_nodes, reserves_format, unclear=unclear)
    w.gap()
    decimals, durations = "_DECIMAL_FIELDS", "_DURATION_FIELDS"
    if renaming:
        # A filter reaches the repository under model names.
        decimals, durations = "_QUERY_DECIMAL_FIELDS", "_QUERY_DURATION_FIELDS"
        w.line(f"{decimals}: frozenset[str] = "
               "frozenset({_LIST_RULES.models.get(n, n) for n in _DECIMAL_FIELDS})")
        w.line(f"{durations}: dict[str, object] = "
               "{_LIST_RULES.models.get(n, n): p for n, p in _DURATION_FIELDS.items()}")
        w.gap()
    w.text(f'''
        def _legacy_args(query: ListQuery) -> tuple[_SortClause | None, _list[FilterPredicate]]:
            """The arguments of list() / count(), for a repository without list_query()."""
            predicates = [FilterPredicate(leaf.field, leaf.op, leaf.raw) for leaf in simple_leaves(query)]
            coerced, error = coerce_decimal_predicates(predicates, {decimals}, {durations})
            if error is not None:
                raise ValueError(f"the list query parser passed a value that does not coerce: {{error}}")
            if not query.sort:
                return None, coerced
            key = query.sort[0]
            return _SortClause(field=key.field, direction=key.order), coerced
    ''')


def _write_not_found(w: PyWriter, missing: str) -> None:
    """``if <missing>:`` answering the cross-port 404 envelope."""
    w.open(f"if {missing}:")
    w.line('return JSONResponse(status_code=404, content={"error": "not_found"})')
    w.dedent()


def _write_list_query_parse(w: PyWriter, rules: str = "_LIST_RULES") -> None:
    """The parse every list body runs: filter, search, sort and page, or the contract's 400."""
    w.text(f"""
        try:
            query = parse_list_query(request.url.query, {rules})
        except ListQueryRefusal as exc:
            return JSONResponse(status_code=400, content=exc.body)
    """)


def _write_page_bounds(
    w: PyWriter,
    *,
    max_expr: str,
    min_limit: int,
    expected_limit: str,
    too_large_return: str,
) -> None:
    """Parse ``limit`` and ``offset`` as text so a malformed one is the cross-port pagination
    400, not FastAPI's 422. Shared by report lists and M:N traversals."""
    min_check = f" or int(limit) < {min_limit}" if min_limit > 0 else ""
    w.text(f"""
        requested_limit: int | None = None
        if limit is not None:
            if not (limit.isascii() and limit.isdigit()){min_check}:
                return JSONResponse(
                    status_code=400,
                    content={{
                        "error": "pagination.invalid_value",
                        "param": "limit",
                        "value": limit,
                        "expected": {expected_limit},
                    }},
                )
            requested_limit = int(limit)
            if requested_limit > {max_expr}:
                {too_large_return}
        actual_offset = 0
        if offset is not None:
            if not (offset.isascii() and offset.isdigit()):
                return JSONResponse(
                    status_code=400,
                    content={{
                        "error": "pagination.invalid_value",
                        "param": "offset",
                        "value": offset,
                        "expected": "a non-negative integer (0 or more)",
                    }},
                )
            actual_offset = int(offset)
    """)


def _write_report_paging(w: PyWriter) -> None:
    """A report list's ``limit`` (1 to ``max_rows``) and ``offset`` checks, read as text so a
    malformed one is the cross-port pagination 400, not FastAPI's 422."""
    _write_page_bounds(
        w,
        max_expr="max_rows",
        min_limit=1,
        expected_limit='f"an integer from 1 to {max_rows}"',
        too_large_return="return too_large",
    )


def _write_list_page_fetch_and_return(
    w: PyWriter,
    repo_var: str,
    total_expr: str,
    scope_arg: str = "",
) -> None:
    """Fetch a list page (reading one row past the limit when ``withMore`` / ``withNext`` /
    ``after`` is set), compute ``more`` / ``next``, and return the bare array or additive
    ``{rows, total?, more?, next?}`` envelope."""
    extra = f", {scope_arg}" if scope_arg else ""
    w.text(f"""
        if (query.with_next or query.after is not None) and not _IDENTITY:
            return JSONResponse(
                status_code=400,
                content=no_identity_refusal("after" if query.after is not None else "withNext").body,
            )
        needs_peek = query.with_more or query.with_next or query.after is not None
        fetch_limit = actual_limit + 1 if needs_peek else actual_limit
        try:
            rows = repository_rows({repo_var}, query, fetch_limit, actual_offset, _legacy_args{extra})
        except ListQueryRefusal as exc:
            return JSONResponse(status_code=400, content=exc.body)
        has_more = len(rows) > actual_limit if needs_peek else False
        if needs_peek:
            rows = rows[:actual_limit]
        has_next = query.with_next or query.after is not None
        next_marker = encode_marker(rows[-1], query.sort, _IDENTITY) if has_next and has_more and rows else None
        total = {total_expr} if with_count == "1" else None
        return list_page_body(
            render_wire(rows, _WIRE),
            total=total,
            more=has_more if query.with_more else None,
            has_next=has_next,
            next_marker=next_marker,
        )
    """)


def _write_entity_export_branch(
    w: PyWriter,
    plural: str,
    repo_var: str = "repo",
    scope_arg: str = "",
    export_fn: str = "export_csv",
    rules: str = "_LIST_RULES",
) -> None:
    """The ``?format=csv`` branch of an entity or projection list route when ``report-export``
    is wired."""
    extra = f", {scope_arg}" if scope_arg else ""
    w.text(f"""
        fmt = requested_format(request.query_params)
        if fmt is not None and fmt != "json":
            if fmt not in ENTITY_EXPORT_FORMATS:
                return JSONResponse(status_code=400, content=invalid_format_envelope(ENTITY_EXPORT_FORMATS))
            if is_truthy_flag(with_count):
                return JSONResponse(status_code=400, content=export_with_count_envelope())
            paging_err = export_paging_refusal(request.query_params)
            if paging_err is not None:
                return JSONResponse(status_code=400, content=paging_err)
            try:
                query = parse_list_query(request.url.query, {rules})
            except ListQueryRefusal as exc:
                return JSONResponse(status_code=400, content=exc.body)
            if query.limit is not None and query.limit > EXPORT_MAX_ROWS:
                return JSONResponse(status_code=400, content=export_too_large_envelope(EXPORT_MAX_ROWS))
            fetch_limit = query.limit if query.limit is not None else EXPORT_MAX_ROWS + 1
            try:
                rows = repository_rows({repo_var}, query, fetch_limit, query.offset or 0, _legacy_args{extra})
            except ListQueryRefusal as exc:
                return JSONResponse(status_code=400, content=exc.body)
            if query.limit is None and len(rows) > EXPORT_MAX_ROWS:
                return JSONResponse(status_code=400, content=export_too_large_envelope(EXPORT_MAX_ROWS))
            data = jsonable_encoder(render_wire(rows, _WIRE))
            headers = {{"Content-Disposition": content_disposition("{plural}", fmt)}}
            return Response(content={export_fn}(data), media_type=EXPORT_CONTENT_TYPES[fmt], headers=headers)
    """)


def _write_json_only_format(w: PyWriter) -> None:
    """The ``format`` refusal of a list the wired ``report-export`` writes no export for."""
    w.text("""
        fmt = requested_format(request.query_params)
        if fmt is not None and fmt != "json":
            return JSONResponse(status_code=400, content=invalid_format_envelope(("json",)))
    """)


def _use_json_only_imports(w: PyWriter, scope: ModuleScope) -> None:
    for name in ("invalid_format_envelope", "requested_format"):
        w.use(name, _runtime_module(EXPORT_RUNTIME_MODULE, scope))


def _write_report_fetch(w: PyWriter) -> None:
    w.text("""
        if query.with_next or query.after is not None:
            return JSONResponse(
                status_code=400,
                content=no_identity_refusal("after" if query.after is not None else "withNext").body,
            )
        # With no limit the repository is asked for one row past the cap, so the
        # refusal comes before any body is written.
        peek = query.with_more and requested_limit is not None
        fetch_limit = (requested_limit + 1 if peek else requested_limit) if requested_limit is not None else max_rows + 1
        try:
            rows = repository_rows(repo, query, fetch_limit, actual_offset, _legacy_args)
        except ListQueryRefusal as exc:
            return JSONResponse(status_code=400, content=exc.body)
        if requested_limit is None and len(rows) > max_rows:
            return too_large
        has_more = (len(rows) > requested_limit) if (peek and requested_limit is not None) else False
        if peek and requested_limit is not None:
            rows = rows[:requested_limit]
    """)


def _write_with_count_return(w: PyWriter, total: str) -> None:
    w.text(f"""
        total = {total} if with_count == "1" else None
        return list_page_body(
            render_wire(rows, _WIRE),
            total=total,
            more=has_more if query.with_more else None,
        )
    """)


def _write_finder(w: PyWriter, name: str, params: list[str]) -> None:
    """One ``Protocol`` finder stub returning a list of rows."""
    w.line(group(f"def {name}(", ["self", *params], ")"), " -> _list[Any]: ...")


def _write_m2m_paging(w: PyWriter, max_limit: int) -> None:
    """Parse ``limit`` (0 to ``max_limit``) and ``offset`` (0 or more) for an M:N traversal."""
    _write_page_bounds(
        w,
        max_expr=str(max_limit),
        min_limit=0,
        expected_limit='"a non-negative integer (0 or more)"',
        too_large_return=f"return JSONResponse(status_code=400, content={_limit_too_large_content(max_limit)})",
    )


def _write_related_rows(w: PyWriter, d: M2mDescriptor, args: str, max_limit: int) -> None:
    """The body of an M:N traversal route: fetch one row past the ceiling when unbounded,
    refuse with ``400 limit_too_large`` if the set exceeds ``max_limit``, and write the
    related rows through the target's wire."""
    w.open("if requested_limit == 0:")
    w.line("return []")
    w.dedent()
    w.line(f"fetch_limit = requested_limit if requested_limit is not None else {max_limit + 1}")
    w.line(f"raw_rows = repo.find_related_{d.relation_name}({args}, fetch_limit, actual_offset)")
    w.open(f"if requested_limit is None and len(raw_rows) > {max_limit}:")
    w.open("return JSONResponse(")
    w.line(f"status_code=400, content={_limit_too_large_content(max_limit)}")
    w.close(")")
    w.dedent()
    w.line("rows: list[Any] = ", call("render_wire", [
        "raw_rows", _m2m_wire_name(d.target_entity),
    ]))
    w.line("return rows")


def _report_list_params(repo_class: str, *, policy_class: str | None = None) -> list[str]:
    """A report list's parameters: paging read as text, so a malformed value is the
    cross-port 400 and not FastAPI's 422."""
    return [
        "request: Request",
        _repo_param(repo_class),
        *_guard_params(policy_class),
        "limit: str | None = Query(None)",
        "offset: str | None = Query(None)",
        "sort: str | None = Query(None)",
        'with_count: str | None = Query(None, alias="withCount")',
        'with_more: str | None = Query(None, alias="withMore")',
        'with_next: str | None = Query(None, alias="withNext")',
        "after: str | None = Query(None)",
    ]


def _composite_key_note(
    entity: MetaObject,
    api_prefix: str,
    plural: str,
    *,
    has_m2m: bool = False,
    read_only: bool = False,
) -> str:
    """Docstring note explaining omitted single-id routes for a composite-PK object."""
    cols = ", ".join(primary_key_fields(entity))
    omitted = "/{id} item routes and /{id}/<relation> routes" if has_m2m else "/{id} item routes"
    noun = "Projection" if read_only else "Entity"
    prefix = api_prefix.rstrip("/")
    return (
        f'{noun} "{entity.name}" has a composite primary key ({cols}); {omitted} are omitted — '
        f"filter `GET {prefix}/{plural}?filter[...]` or query `{entity.name}Repository` / "
        "`ObjectManagerDb.find_many` matching every key column instead."
    )


def _use_writable_imports(
    w: PyWriter, scope: ModuleScope, *, reject: bool, has_autoset: bool, pk_imports: tuple[str, ...],
    redacts: bool = False, pk_type: str = "", has_item: bool = True, needs_response: bool = True,
) -> None:
    """The imports every writable (plain or TPH) router module needs. *redacts*: the table
    holds a credential (see :func:`_write_constraint_except`)."""
    w.use_future()
    if has_autoset:
        # #203/ADR-0045: the router stamps @autoSet columns inline (no runtime dependency).
        w.use_module("datetime", "_dt")
    for pk_import in pk_imports:
        use_import(w, pk_import)
    # The repository ``Protocol`` declares a method named ``list`` (the cross-port contract
    # keeps that name), and inside the class body a later bare ``list[...]`` annotation
    # resolves to that method, not the builtin — ``mypy --strict`` reports ``valid-type``.
    # The Protocol's annotations spell the builtin ``_list`` through this alias instead.
    w.use("list", "builtins", "_list")
    for name in ("Annotated", "Any", "Protocol"):
        w.use(name, "typing")
    for name in ("APIRouter", "Depends", "Query", "Request", "status"):
        w.use(name, "fastapi")
    resp_imports = ("JSONResponse", "Response") if (has_item or needs_response) else ("JSONResponse",)
    for name in resp_imports:
        w.use(name, "fastapi.responses")
    for name in ("BaseModel", "ValidationError"):
        w.use(name, "pydantic")
    errors = ["classify_constraint_error", "pydantic_issues"]
    if has_item:
        errors.append("required_null_issues")
    if redacts:
        errors.append("redacted_database_error")
    if reject:
        errors.append("unknown_body_keys")
    errors += ["unreadable_body_issues", "validation_envelope", "value_error_issues"]
    for name in errors:
        w.use(name, _runtime_module("constraint_errors", scope))
    for name in (
        "coerce_decimal_fields", "coerce_decimal_predicates", "InvalidJson", "parse_json_object",
        "WireOutput", "render_wire",
    ):
        w.use(name, _runtime_module("decimal_wire", scope))
    w.use("FilterPredicate", _runtime_module("filter_parser", scope))
    _use_list_imports(w, scope, pk_type if has_item else "")


#: The most rows a report list answers when no cap is configured, the same default in every
#: port. With no ``limit`` a report answers every row up to the cap and is refused above it,
#: never truncated.
DEFAULT_REPORT_MAX_ROWS = 10_000


class RouterGenerator:
    """One ``<entity_snake>_router.py`` per routed object (FastAPI ``APIRouter``):
    full CRUD for a writable source, read-only for a view-backed one.

    EXTENSION SEAM (open-for-extension). Adopters subclass this and override one of
    the protected ``_emit_*`` hooks to customize the emitted router without forking.
    The factory ``router_generator()`` and the module-level ``render_router()`` both
    delegate to a default instance, so the default suite stays byte-identical.

    Every hook writes through the module's :class:`~metaobjects.codegen.writer.PyWriter`
    (its first argument, ``w``) instead of returning lines (ADR-0063): call ``w.line``,
    ``w.text``, ``w.open`` / ``w.dedent``, and ``w.use(name, module)`` for an import.

    Override points:

    * ``_emit_repository_protocol(w, repo_class, m2m, pk_type)`` — the consumer-
      implemented ``Repository`` ``Protocol`` block (CRUD finders + M:N
      ``find_related_*``); ``pk_type`` is the PK's Python annotation text. It leaves the
      class suite open, so what an override writes after ``super()`` lands in the class.
    * ``_emit_reverse_finders(w, entity)`` — the ADR-0038 reverse-FK finder pair
      (``find_<e_plural>_by_<fk_segment>`` + ``…_in``) written into the ``Protocol``.
    * ``_emit_route_handler(w, name, ...)`` — the CRUD route handlers (list / get /
      create / update / delete), keyed by ``name``.
    * ``_emit_m2m_route(w, d, snake, pk_param, pk_type, repo_class)`` — one M:N
      traversal route.
    * ``_emit_tph_m2m_route(w, d, ..., subtype_expr)`` — one M:N traversal route
      INSIDE a TPH hierarchy (FW-8), threading the discriminator scope through
      the subtype-keyed ``find_related_*`` seam.
    * ``render_router(entity, object_index)`` — the whole module (last resort).

    Skips objects without a ``source.rdb`` child, and the non-collection
    read-only kinds (storedProc / tableFunction). See :func:`emits_router`.
    """

    name = "router-generator"

    def __init__(
        self, report_max_rows: int = DEFAULT_REPORT_MAX_ROWS, sort: str = SORT_ALL_SCALARS
    ) -> None:
        if sort not in SORT_MODES:
            raise ValueError(f"routes: sort must be one of {', '.join(SORT_MODES)}, got {sort!r}")
        self.sort = sort
        # *report_max_rows* is the row cap of a served report's list route: with no `limit`
        # the route answers every row up to it, and one more row (or a `limit` above it) is
        # 400 {"error": "report_too_large", "maxRows": N}. Reports only; an entity's list
        # keeps its paging.
        self.report_max_rows = report_max_rows

    def _sorted_by(self, entity: MetaObject, fields: list[MetaField]) -> list[MetaField]:
        """The fields a list route sorts on. A report's fields are derived, so each sorts."""
        if self.sort == SORT_DECLARED and entity.sub_type != OBJECT_SUBTYPE_REPORT:
            return [f for f in fields if _declared_sortable(f)]
        return fields

    def _emit_repository_protocol(
        self, w: PyWriter, repo_class: str, m2m: list[M2mDescriptor], pk_type: str
    ) -> None:
        """The repository ``Protocol`` block, left open (see the class docstring). Returns/
        accepts ``Any`` so this module stays decoupled from the entity-model import;
        *pk_type* is the PK's Python annotation text (metadata-derived — e.g. ``uuid.UUID``
        / ``int`` / ``str``). Override to add custom finder signatures or change the seam
        shape."""
        append_only = bool(getattr(self, "_current_append_only", False))
        composite_pk = bool(getattr(self, "_current_composite_pk", False))
        w.gap()
        w.open(f"class {repo_class}(Protocol):")
        w.doc(
            "GENERATED — consumer implements with their preferred persistence layer.",
            *_LIST_QUERY_METHODS_DOC,
        )
        w.blank()
        w.text("""
            def list(
                self,
                limit: int,
                offset: int,
                sort: _SortClause | None,
                filters: _list[FilterPredicate],
            ) -> _list[Any]: ...
            def count(self, filters: _list[FilterPredicate]) -> int: ...
        """)
        if not composite_pk:
            w.line(f"def find_by_id(self, id: {pk_type}) -> Any | None: ...")
        w.line("def create(self, dto: Any) -> Any: ...")
        if not append_only and not composite_pk:
            w.text(f"""
                def update(self, id: {pk_type}, dto: Any) -> Any | None: ...
                def delete(self, id: {pk_type}) -> bool: ...
            """)
        discs = _m2m_target_discs(m2m)
        for d in m2m:
            _write_finder(
                w, f"find_related_{d.relation_name}",
                [f"id: {pk_type}", *_target_subtype_params(discs[d.relation_name]), "limit: int", "offset: int"],
            )

    def _emit_reverse_finders(self, w: PyWriter, entity: MetaObject) -> None:
        """ADR-0038 reverse-relationship finders for the repository ``Protocol`` — for
        each FK this entity (``E``) holds (``identity.reference``), a single-value
        ``find_<e_plural>_by_<fk_segment>`` + a batched (anti-N+1) ``…_in`` finder.

        Each is a framework-free single query (``WHERE <fk> = ?`` / ``WHERE <fk> IN (…)``)
        returning ``list[Any]`` (the ``E`` rows matching a given target id) — NOT a lazy
        ORM collection (ADR-0038). The name derives from the FK FIELD (unique within the
        entity), so same-pair FKs yield distinct finders with no collision. Written into
        the open ``Protocol`` suite. Override to customize."""
        for rfk in reverse_fks_for(entity):
            arg = _snake_case(rfk.fk_field)
            _write_finder(w, reverse_finder_fn(entity, rfk.fk_field), [f"{arg}: Any"])
            _write_finder(w, reverse_finder_in_fn(entity, rfk.fk_field), [f"{arg}_values: _list[Any]"])

    def _report_list_with_export(
        self,
        w: PyWriter,
        *,
        plural: str,
        repo_class: str,
        fields_const: str,
        ops_const: str,
        report_max_rows: int,
        policy_class: str | None = None,
        permission: str | None = None,
    ) -> None:
        """A served report's list handler when a ``report-export`` generator is wired.

        One cap rule: without ``?format`` the list route's own cap governs (``report_max_rows``,
        ``report_too_large``, exactly as before). With ``?format`` set the export cap governs
        (``EXPORT_MAX_ROWS``, ``export_too_large``) and ``report_too_large`` never answers; an
        absent ``limit`` is every row up to it (``cap + 1`` rows are fetched so the refusal
        comes before any body byte), an explicit ``limit`` above it is refused, and a smaller
        one pages. ``format`` is read from the raw query string (case-sensitive; ``Accept`` is
        never consulted) and ``withCount`` is read as text so ``withCount=true`` with ``csv`` or
        ``xml`` is the ``export_with_count`` 400 and not FastAPI's own 422. A JSON export with
        ``withCount=1`` is the list route's own ``{rows, total}`` envelope."""
        tn = getattr(self, "_timer_name", None)
        _open_def(
            w,
            f"list_{plural}",
            _report_list_params(repo_class, policy_class=policy_class),
            "Any",
            '@router.get("")',
            timer_name=tn,
            timer_op="list",
        )
        _write_guard_check(w, permission)
        w.text(f"""
            fmt = requested_format(request.query_params)
            if fmt is not None:
                if fmt not in EXPORT_FORMATS:
                    return JSONResponse(status_code=400, content=invalid_format_envelope())
                if fmt != "json":
                    if is_truthy_flag(with_count):
                        return JSONResponse(status_code=400, content=export_with_count_envelope())
                    paging_err = export_paging_refusal(request.query_params)
                    if paging_err is not None:
                        return JSONResponse(status_code=400, content=paging_err)
                max_rows = EXPORT_MAX_ROWS
                too_large = JSONResponse(
                    status_code=400, content=export_too_large_envelope(max_rows)
                )
            else:
                max_rows = {report_max_rows}
                too_large = JSONResponse(
                    status_code=400, content={{"error": "report_too_large", "maxRows": max_rows}}
                )
        """)
        _write_report_paging(w)
        _write_list_query_parse(w)
        _write_report_fetch(w)
        w.text(f"""
            # `withCount` keeps its meaning: 1 is the {{ rows, total }} envelope, on a JSON export too.
            counted = (
                with_count is not None
                and with_count.isascii()
                and with_count.isdigit()
                and int(with_count) == 1
            )
            if fmt is not None:
                data = jsonable_encoder(render_wire(rows, _WIRE))
                headers = {{"Content-Disposition": content_disposition("{plural}", fmt)}}
                if fmt == "json":
                    total = repository_count(repo, query, _legacy_args) if counted else None
                    more = has_more if query.with_more else None
                    return JSONResponse(content=list_page_body(data, total=total, more=more), headers=headers)
                body = export_csv(data) if fmt == "csv" else export_xml(data)
                return Response(
                    content=body, media_type=EXPORT_CONTENT_TYPES[fmt], headers=headers
                )
            total = repository_count(repo, query, _legacy_args) if counted else None
            return list_page_body(
                render_wire(rows, _WIRE),
                total=total,
                more=has_more if query.with_more else None,
            )
        """)
        _close_def(w, tn)

    def _emit_route_handler(
        self,
        w: PyWriter,
        name: str,
        *,
        snake: str,
        plural: str,
        pk_param: str,
        pk_type: str,
        repo_class: str,
        fields_const: str,
        ops_const: str,
        model_name: str,
        patch_model: str,
        create_autoset: BodyStep = _no_step,
        update_autoset: BodyStep = _no_step,
        frozen_strip: BodyStep = _no_step,
        denied_strip: BodyStep = _no_step,
        report_max_rows: int | None = None,
        report_export: bool = False,
        json_only: bool = False,
        reject_unknown: bool = False,
        pagination: ApiPagination | None = None,
        policy_class: str | None = None,
        permission: str | None = None,
        redact_as: str | None = None,
        pk_bits: int = 64,
    ) -> None:
        """One CRUD route handler, dispatched by *name*
        (``list`` / ``get`` / ``create`` / ``update`` / ``delete``). Override to
        change a handler's body / decorators / response shape. *model_name* /
        *patch_model* are the generated create + all-optional PATCH Pydantic models
        used to run field constraints on POST / PATCH (FR-036). The ``*_autoset`` /
        ``*_strip`` arguments are body steps (each writes its lines at the handler's
        indent, or nothing). *report_max_rows* is passed only for a served report's
        ``list``: every row up to that cap, refused above it. *reject_unknown* adds the
        ``api.unknownFields: reject`` refusal to create / update; *pagination* is the
        project's ``api.pagination`` for a ``list`` that is not a report's. *redact_as* is the
        entity's name when its table holds a credential: a write then raises an unrecognised
        database error without the driver's text."""
        pk_arg = _pk_path_param(pk_param, pk_type)
        item = f'"/{{{pk_param}}}"'
        dto_param = "dto: Annotated[dict[str, Any] | None, Depends(_json_body)]"
        gp = _guard_params(policy_class)
        tn = getattr(self, "_timer_name", None)
        if name == "list" and report_max_rows is not None and report_export:
            self._report_list_with_export(
                w,
                plural=plural,
                repo_class=repo_class,
                fields_const=fields_const,
                ops_const=ops_const,
                report_max_rows=report_max_rows,
                policy_class=policy_class,
                permission=permission,
            )
            return
        if name == "list" and report_max_rows is not None:
            _open_def(
                w, f"list_{plural}",
                _report_list_params(repo_class, policy_class=policy_class),
                "Any", '@router.get("")',
                timer_name=tn, timer_op="list",
            )
            _write_guard_check(w, permission)
            if json_only:
                _write_json_only_format(w)
            w.text(f"""
                max_rows = {report_max_rows}
                too_large = JSONResponse(
                    status_code=400, content={{"error": "report_too_large", "maxRows": max_rows}}
                )
            """)
            _write_report_paging(w)
            _write_list_query_parse(w)
            _write_report_fetch(w)
            _write_with_count_return(w, "repository_count(repo, query, _legacy_args)")
            _close_def(w, tn)
            return
        if name == "list":
            _open_def(
                w, f"list_{plural}", ["request: Request", _repo_param(repo_class), *gp, *_LIST_QUERY_PARAMS],
                "Any", '@router.get("")',
                timer_name=tn, timer_op="list",
            )
            _write_guard_check(w, permission)
            if report_export:
                _write_entity_export_branch(w, plural)
            elif json_only:
                _write_json_only_format(w)
            _write_list_query_parse(w)
            _write_list_limit(w, pagination)
            _write_list_page_fetch_and_return(w, "repo", "repository_count(repo, query, _legacy_args)")
            _close_def(w, tn)
            return
        if name == "get":
            _open_def(
                w, f"get_{snake}", [pk_arg, _repo_param(repo_class), *gp], "Any",
                f"@router.get({item})", timer_name=tn, timer_op="get",
            )
            _write_guard_check(w, permission)
            key = _write_id_check(w, pk_param, pk_type, pk_bits)
            w.line(f"row = repo.find_by_id({key})")
            _write_not_found(w, "row is None")
            w.line("return render_wire(row, _WIRE)")
            _close_def(w, tn)
            return
        if name == "create":
            _open_def(
                w, f"create_{snake}", [dto_param, _repo_param(repo_class), *gp], "Any",
                '@router.post("", status_code=status.HTTP_201_CREATED)',
                timer_name=tn, timer_op="create",
            )
            _write_guard_check(w, permission)
            _write_prelude(w, reject_unknown)
            denied_strip(w)
            _write_validated_check(
                w,
                model_name,
                "FR-036: run the generated field constraints (length / pattern /",
                "numeric bounds) before persisting; a violation is the cross-port 400.",
                names=self._body_names,
            )
            # #203/ADR-0045: the generated router (the API surface) stamps @autoSet columns
            # ABOVE the consumer repo seam — onCreate + onUpdate both stamped from one instant
            # (a fresh row's createdAt == updatedAt), ignoring any caller-supplied value.
            create_autoset(w)
            w.open("try:")
            w.line("return render_wire(repo.create(dto), _WIRE)")
            w.dedent()
            _write_constraint_except(w, redact_as)
            _close_def(w, tn)
            return
        if name == "update":
            _open_def(
                w, f"update_{snake}", [pk_arg, dto_param, _repo_param(repo_class), *gp], "Any",
                f"@router.patch({item})", f"@router.put({item})",
                timer_name=tn, timer_op="update",
            )
            _write_guard_check(w, permission)
            key = _write_id_check(w, pk_param, pk_type, pk_bits)
            _write_prelude(w, reject_unknown)
            denied_strip(w)
            _write_validated_check(
                w,
                patch_model,
                "FR-035 PATCH-2: an explicit null on a @required field is a 400 — a present",
                "null on a NON-required field falls through and clears it, and an OMITTED",
                "required field is untouched (never a 400).",
                "FR-036: validate PRESENT, non-null values with the create rules (the",
                "all-optional patch model never fires required-checks on ABSENT fields).",
                patch=True,
                names=self._body_names,
            )
            # #203/ADR-0045: bump onUpdate @autoSet columns (server-owned) on EVERY patch,
            # above the repo seam — a server-inserted present key (compatible with the PATCH
            # present-key tristate); onCreate columns are never touched here.
            update_autoset(w)
            frozen_strip(w)
            w.open("try:")
            w.line(f"saved = repo.update({key}, dto)")
            w.dedent()
            _write_constraint_except(w, redact_as)
            _write_not_found(w, "saved is None")
            w.line("return render_wire(saved, _WIRE)")
            _close_def(w, tn)
            return
        if name == "delete":
            _open_def(
                w, f"delete_{snake}", [pk_arg, _repo_param(repo_class), *gp], "Response",
                f"@router.delete({item}, status_code=status.HTTP_204_NO_CONTENT)",
                timer_name=tn, timer_op="delete",
            )
            _write_guard_check(w, permission)
            key = _write_id_check(w, pk_param, pk_type, pk_bits)
            w.open("try:")
            w.line(f"deleted = repo.delete({key})")
            w.dedent()
            _write_constraint_except(w, redact_as)
            _write_not_found(w, "not deleted")
            w.line("return Response(status_code=status.HTTP_204_NO_CONTENT)")
            _close_def(w, tn)
            return
        raise ValueError(f"unknown route handler '{name}'")

    def _emit_m2m_route(
        self,
        w: PyWriter,
        d: M2mDescriptor,
        snake: str,
        pk_param: str,
        pk_type: str,
        repo_class: str,
        *,
        pagination: ApiPagination | None = None,
        policy_class: str | None = None,
        permission: str | None = None,
        pk_bits: int = 64,
    ) -> None:
        """One M:N traversal route ``GET /{id}/<relationName>`` — parses ``limit`` /
        ``offset``, delegates to the repository's ``find_related_*`` finder, and
        refuses an unbounded set above ``api.pagination.maxLimit`` with ``400
        limit_too_large``. FW-8 follow-up: when the target resolves to a TPH subtype,
        the call also carries the resolved ``target_subtype`` literal (see
        :func:`_target_subtype_arg`) — empty for a vanilla target. A vanilla render
        mounts a name exactly once, so the name's decision set is the mount's own
        singleton."""
        max_limit = pagination.max_limit if pagination is not None else DEFAULT_MAX_PAGE_LIMIT
        tn = getattr(self, "_timer_name", None)
        _open_def(
            w,
            f"list_{snake}_{d.relation_name}",
            [
                _pk_path_param(pk_param, pk_type),
                _repo_param(repo_class),
                *_guard_params(policy_class),
                "limit: str | None = Query(None)",
                "offset: str | None = Query(None)",
            ],
            "Any",
            f'@router.get("/{{{pk_param}}}/{d.relation_name}")',
            timer_name=tn,
            timer_op=d.relation_name,
        )
        _write_guard_check(w, permission)
        key = _write_id_check(w, pk_param, pk_type, pk_bits)
        _write_m2m_paging(w, max_limit)
        _write_related_rows(
            w, d, f"{key}{_target_subtype_arg(d, {d.target_discriminator})}", max_limit
        )
        _close_def(w, tn)

    def _emit_tph_m2m_route(
        self,
        w: PyWriter,
        d: M2mDescriptor,
        *,
        handler_name: str,
        route: str,
        pk_param: str,
        pk_type: str,
        repo_class: str,
        subtype_expr: str,
        gated: bool,
        target_discs: set[str | None],
        pagination: ApiPagination | None = None,
        policy_class: str | None = None,
        permission: str | None = None,
        pk_bits: int = 64,
    ) -> None:
        """One M:N traversal route INSIDE a TPH hierarchy (FW-8) — ``GET`` *route*
        delegating to the subtype-keyed ``find_related_<relation>(subtype, id, ..., limit, offset)``
        seam, the same discriminator-first shape every other TPH Protocol method already
        uses (``find_by_id(subtype, id)``, ...).

        *subtype_expr* is the Python literal threaded as the discriminator scope:
        ``"None"`` for a mount at the BASE path (every row of the shared table is a
        legitimate source — rule a), or a quoted ``@discriminatorValue`` for a mount
        under a subtype's segment (rule b).

        *target_discs* is the relation NAME's decision set across EVERY mount of
        that name in the hierarchy (:func:`_m2m_target_discs`) — the same decision
        the Protocol seam signature derives from, so this call site and the seam
        cannot disagree on the ``target_subtype`` parameter's arity.

        *gated* — True for a subtype mount — composes the seam's OWN
        ``find_by_id(subtype, id)`` (the exact lookup the per-subtype GET route
        already calls, and the ``tph-cross-subtype-404`` conformance scenario
        already gates) as a subtype-ownership check BEFORE the join: a miss
        returns ``[]`` (HTTP 200), never 404 and never the ``find_related_*`` call.
        This ENFORCES rule (c) in generated code rather than delegating it to the
        consumer — a ``find_related_*`` implementation that forgets to filter by
        subtype can no longer leak a sibling's rows, because it is never reached
        for a mismatched id. No new query strategy: it reuses a method the
        consumer must already implement correctly. False (the BASE mount) skips
        the gate — a redundant lookup there would be pure overhead, since every
        row of the shared table is already a legitimate source (rule a)."""
        max_limit = pagination.max_limit if pagination is not None else DEFAULT_MAX_PAGE_LIMIT
        tn = getattr(self, "_timer_name", None)
        _open_def(
            w,
            handler_name,
            [
                _pk_path_param(pk_param, pk_type),
                _repo_param(repo_class),
                *_guard_params(policy_class),
                "limit: str | None = Query(None)",
                "offset: str | None = Query(None)",
            ],
            "Any",
            f'@router.get("{route}")',
            timer_name=tn,
            timer_op=d.relation_name,
        )
        _write_guard_check(w, permission)
        key = _write_id_check(w, pk_param, pk_type, pk_bits)
        _write_m2m_paging(w, max_limit)
        if gated:
            w.open(f"if repo.find_by_id({subtype_expr}, {key}) is None:")
            w.line("return []")
            w.dedent()
        _write_related_rows(
            w, d, f"{subtype_expr}, {key}{_target_subtype_arg(d, target_discs)}", max_limit
        )
        _close_def(w, tn)

    def _emit_tph_list_body(
        self,
        w: PyWriter,
        subtype_expr: str,
        fields_const: str,
        ops_const: str,
        repo_var: str = "repo",
        pagination: ApiPagination | None = None,
        plural: str = "",
        report_export: bool = False,
        json_only: bool = False,
        export_fn: str = "export_csv",
        rules: str = "_LIST_RULES",
    ) -> None:
        """The shared list-handler body. *subtype_expr* is the Python literal threaded as
        the discriminator scope: ``None`` for the polymorphic base, or a quoted
        ``@discriminatorValue`` for a per-subtype route."""
        if report_export and plural:
            _write_entity_export_branch(
                w, plural, repo_var=repo_var, scope_arg=subtype_expr, export_fn=export_fn,
                rules=rules,
            )
        elif json_only:
            _write_json_only_format(w)
        _write_list_query_parse(w, rules)
        _write_list_limit(w, pagination)
        _write_list_page_fetch_and_return(
            w, repo_var, f"repository_count({repo_var}, query, _legacy_args, {subtype_expr})", subtype_expr
        )

    def _render_tph_router(
        self,
        entity: MetaObject,
        plan: TphPlan,
        object_index: dict[str, MetaObject],
        column_naming: str = DEFAULT_COLUMN_NAMING,
        wire: WireFormat = WireFormat(),
        api_prefix: str = DEFAULT_API_PREFIX,
        scope: ModuleScope = ModuleScope(),
        api: ApiSettings | None = None,
        report_export: bool = False,
        json_only: bool = False,
        subtype_exports: frozenset[str] | None = None,
    ) -> str:
        """FR-017 TPH: emit the discriminator base's router — a polymorphic collection
        at the base path + a full per-subtype CRUD set at /<base>/<segment>. The repo
        seam is subtype-keyed (the ``@discriminatorValue``, or ``None`` for the base);
        the consumer's repo applies the single-table discriminator scope.

        FW-8: also emits M:N traversal routes — one for every relationship the BASE
        resolves (rule a), and one for every relationship each CONCRETE SUBTYPE
        resolves, INHERITED ones included (rule b/d). ``resolve_m2m_descriptors`` is
        called directly against the base and against each subtype's entity (never via
        ``render_router``, which returns ``None`` for a TPH subtype before reaching
        M:N resolution at all — the two independent gaps this fix closes)."""
        short_name = entity.name
        # The project's `api` setting: the page size of every list route here, whether an
        # undeclared body key is refused (the default) or dropped, and whether routes are guarded.
        api = api if api is not None else api_of(entity)
        page = api.pagination
        reject = api.unknown_fields == UNKNOWN_FIELDS_REJECT
        guarded = api.guarded
        policy_class = _policy_class_name(entity) if guarded else None
        snake = _snake_case(short_name)
        plural = _collection_segment(entity)
        pk_param = f"{snake}_id"
        # PK type from the BASE's declared primary key (subtypes share the
        # base's single table — mirrors the C# TPH pkType threading).
        pk = _pk_py_type(entity)
        pk_type = pk.expr
        repo_class = f"{short_name}Repository"
        upper = short_name.upper()
        fields_const = f"{upper}_FILTER_FIELDS"
        ops_const = f"{upper}_FILTER_OPS_BY_FIELD"
        allowlist_module = f"{snake}_filter_allowlist"
        hierarchy = [entity, *(st.entity for st in plan.subtypes)]

        # #203/ADR-0045: @autoSet columns live on the BASE entity and are shared by every
        # subtype (RESOLVING _auto_set_split(entity) picks up an inherited BaseEntity
        # column too) — computed once here and threaded into each per-subtype handler
        # below (empty for a non-@autoSet hierarchy → unchanged output).
        on_create_auto, on_update_auto = _auto_set_split(entity)
        has_autoset = bool(on_create_auto or on_update_auto)
        create_autoset = _auto_set_stamp_step(
            on_create_auto + on_update_auto,
            "#203/ADR-0045: stamp @autoSet columns (server-owned; caller ignored).",
        )
        update_autoset = _update_autoset_step(on_create_auto, on_update_auto)

        # Sort allowlist = base scalar fields ∪ every subtype's own scalar fields, so a
        # per-subtype list can sort on a subtype-only column too. Stable order.
        hierarchy_credentials = tph_credential_names(entity, object_index)
        redact_as = short_name if hierarchy_credentials else None
        renaming = any(renames(e) for e in hierarchy)
        sort_field_nodes = [f for f in _scalar_fields(entity) if f.name not in hierarchy_credentials]
        seen = {f.name for f in sort_field_nodes}
        for st in plan.subtypes:
            for f in _scalar_fields(st.entity):
                # Subtypes that rename may share a model name under two words: the word tells.
                key = f.effective_json_name if renaming else f.name
                if key not in seen and f.name not in hierarchy_credentials:
                    seen.add(key)
                    sort_field_nodes.append(f)
        # FR-035 PATCH-2: @required fields across the base AND every subtype — an
        # explicit null on any of these is a 400 (the per-subtype update handlers
        # guard against it before the repo call). Union, stable order.
        required_names = list(dict.fromkeys(n for e in hierarchy for n in _required_field_names(e)))
        # FR-037 R1 — non-readWrite @mutability across the base AND every subtype.
        # Union, stable order: ADR-0045 says the OUTERMOST artifact enforces the mode,
        # and a TPH per-subtype handler is a SEPARATE code path (the 0.19.4 lesson).
        frozen_names = list(dict.fromkeys(n for e in hierarchy for n in _frozen_names(e)))
        # #484 — union across the base AND every subtype, like the frozen set above.
        denied_names = list(dict.fromkeys(n for e in hierarchy for n in _denied_names(e)))
        denied_strip_tph = _denied_strip_step(denied_names)
        # With renamed fields, one subtype's JSON name may be another's ordinary field: each
        # subtype route ignores its own subtype's names only.
        sub_denied = {st.value: _denied_names(st.entity) for st in plan.subtypes} if renaming else {}
        # A subtype-only frozen field still needs the strip emitted.
        frozen_strip_tph = _write_frozen_strip if frozen_names else _no_step

        # FW-8 — FR-018 x FR-017: M:N traversal inside a TPH hierarchy. Resolved
        # directly against the base and against each subtype's OWN entity (never via
        # `render_router`, which bails out for a TPH subtype before any M:N question
        # at all). `resolve_m2m_descriptors` reads the RESOLVING `children()`
        # (m2m_relationships), so a subtype's list already includes relationships
        # inherited from the base or an abstract intermediate level — that overlap
        # with the base's own list is rule (b), not a bug.
        composite_pk = has_composite_key(entity)
        base_m2m = (
            []
            if composite_pk
            else resolve_m2m_descriptors(entity, object_index, column_naming, skip_composite_source=True)
        )
        sub_m2m: dict[str, list[M2mDescriptor]] = {
            st.entity.name: (
                []
                if composite_pk
                else resolve_m2m_descriptors(
                    st.entity, object_index, column_naming, skip_composite_source=True
                )
            )
            for st in plan.subtypes
        }
        all_mounts = [*base_m2m, *(d for st in plan.subtypes for d in sub_m2m[st.entity.name])]
        # One `find_related_<relation>` Protocol seam per DISTINCT relation name
        # anywhere in the hierarchy — mirrors the sort/required/frozen unions above.
        # `subtype` threads through exactly like every other TPH seam method: `None`
        # from the base route, the @discriminatorValue from a subtype route.
        m2m_union: list[M2mDescriptor] = []
        for d in all_mounts:
            if all(u.relation_name != d.relation_name for u in m2m_union):
                m2m_union.append(d)
        # `target_subtype` presence is decided per relation NAME across EVERY mount
        # of that name — base path and subtype segments together — never by the
        # first descriptor the union kept: a subtype may SHADOW a base-declared
        # relationship with a target of different TPH-ness, and the seam signature
        # and every call site below derive from this one map.
        m2m_target_discs = _m2m_target_discs(all_mounts)

        sub_exports: frozenset[str] = (
            subtype_exports
            if subtype_exports is not None
            else (frozenset(st.entity.name for st in plan.subtypes) if report_export else frozenset())
        )
        any_export = report_export or bool(sub_exports)
        export_wired = any_export or json_only

        tph_doc_extra = (
            [
                "",
                _composite_key_note(
                    entity,
                    api_prefix,
                    plural,
                    has_m2m=bool(m2m_relationships(entity))
                    or any(bool(m2m_relationships(st.entity)) for st in plan.subtypes),
                ),
            ]
            if composite_pk
            else []
        )
        w = PyWriter()
        w.header(*generated_header_lines(short_name, _effective_fqn(entity)))
        w.module_doc(
            f"GENERATED — TPH polymorphic REST router for the {short_name} hierarchy "
            "(single-table inheritance: polymorphic base + per-subtype CRUD).",
            *tph_doc_extra,
            *_auth_docstring_lines(read_only=False, guarded=guarded, policy_class=policy_class or ""),
        )
        _use_writable_imports(
            w, scope, reject=reject, has_autoset=has_autoset,
            pk_imports=() if composite_pk else pk.imports,
            redacts=redact_as is not None, pk_type="" if composite_pk else pk_type,
            has_item=not composite_pk, needs_response=any_export,
        )
        if any_export:
            w.use("jsonable_encoder", "fastapi.encoders")
            for name in (
                "ENTITY_EXPORT_FORMATS", "EXPORT_CONTENT_TYPES", "content_disposition",
                "export_paging_refusal", "export_too_large_envelope",
                "export_with_count_envelope", "invalid_format_envelope", "is_truthy_flag",
                "requested_format",
            ):
                w.use(name, _runtime_module(EXPORT_RUNTIME_MODULE, scope))
            if report_export:
                use_import(w, import_line(scope.sibling(scope.pkg, f"{snake}_export"), "export_csv"))
            for st in plan.subtypes:
                if st.entity.name in sub_exports:
                    sub_snake = _snake_case(st.entity.name)
                    use_import(
                        w,
                        import_line(
                            scope.sibling(pkg_of(st.entity), f"{sub_snake}_export"),
                            f"export_csv as export_csv_{st.route_segment}",
                        ),
                    )
            use_import(w, import_line(scope.root(EXPORT_WRITER_MODULE), "EXPORT_MAX_ROWS"))
        elif json_only:
            _use_json_only_imports(w, scope)
        if policy_class is not None:
            _use_guard_imports(w, scope, policy_class)
        rules_suffixes = {
            st.value: route_rules_suffix(entity, st, object_index) for st in plan.subtypes
        }
        own_suffixes = [suffix for suffix in rules_suffixes.values() if suffix]
        use_import(
            w,
            import_line(
                scope.sibling(scope.pkg, allowlist_module),
                ops_const,
                *(f"{ops_const}{suffix}" for suffix in own_suffixes),
            ),
        )
        from metaobjects.meta.core.object.append_only import is_append_only

        append_only = is_append_only(entity)
        # FR-036: each concrete subtype's CREATE (+ all-optional PATCH when mutable) validation models
        # drive the field constraints run on the per-subtype POST / PATCH (sibling
        # modules). These are the wire-shaped validation models, NOT the read model.
        for st in plan.subtypes:
            sub = st.entity.name
            if append_only or composite_pk:
                use_import(w, import_line(scope.sibling(pkg_of(st.entity), sub), f"{sub}Create"))
            else:
                use_import(w, import_line(scope.sibling(pkg_of(st.entity), sub), f"{sub}Create", f"{sub}Patch"))
        w.line(f'router = APIRouter(prefix="{api_prefix}/{plural}", tags=["{plural}"])')
        if getattr(self, "_timer_name", None) is not None:
            _write_timer_failure_helper(w, scope)
        _write_sort_clause_type(w)
        if not composite_pk:
            w.gap()
            w.line("_REQUIRED_FIELDS: frozenset[str] = ", _py_set_literal(required_names, frozen=True))
        w.gap()
        w.line("_DECIMAL_FIELDS: frozenset[str] = ", _py_set_literal(_decimal_field_names(hierarchy), frozen=True))
        _write_duration_fields(w, hierarchy, wire, scope)
        _write_decimal_limits(w, hierarchy)
        refuse_sent_secrets(f'"{short_name}"', hierarchy)
        _write_wire(w, hierarchy, wire, scope)
        _write_m2m_wire(w, short_name, all_mounts, object_index, wire, scope)
        w.gap()
        _write_json_body(w)
        _write_validated_input(w, aliased=any(_reaches_aliased_field(obj) for obj in hierarchy))
        # FR-037 R1 — the names a PATCH must never write. Emitted even when EMPTY so
        # the generated module always carries the seam (an entity that later gains a
        # writeOnce field changes one literal, not the module's shape).
        if not composite_pk:
            w.gap()
            w.line("_FROZEN_FIELDS: frozenset[str] = ", _py_set_literal(frozen_names, frozen=True))
        if reject:
            _write_known_fields(w, hierarchy)
        if renaming:
            for st in plan.subtypes:
                _write_denied_const(w, sub_denied[st.value], f"_DENIED_FIELDS_{st.value.upper()}")
        else:
            _write_denied_const(w, denied_names)
        unclear = {
            word: f'"{word}" names a different field in each subtype here: ask '
            + " or ".join(f"{api_prefix.rstrip('/')}/{plural}/{segment}" for segment in segments)
            for word, segments in tph_unclear_words(entity, object_index).items()
        }
        _write_list_support(
            w, hierarchy, ops_const, self._sorted_by(entity, sort_field_nodes),
            _identity_fields(entity, writable=True), export_wired, unclear,
        )
        if renaming:
            w.use("from_wire_names", _runtime_module("wire_names", scope))
            for st in plan.subtypes:
                own = [f for f in _scalar_fields(st.entity) if not is_credential_field(f)]
                w.gap()
                _write_list_rules(
                    w, [st.entity], f"{ops_const}{rules_suffixes[st.value]}",
                    self._sorted_by(st.entity, own), export_wired, suffix=rules_suffixes[st.value],
                )
            own_suffixes = []
        if own_suffixes:
            w.use("replace", "dataclasses")
        for suffix in own_suffixes:
            w.line(
                f"_LIST_RULES{suffix} = ",
                call("replace", [
                    "_LIST_RULES",
                    ["filters=", call("filter_rules", [f"{ops_const}{suffix}", "_FIELD_RULES"])],
                ]),
            )
        # Subtype-keyed repository Protocol (None == the polymorphic base).
        w.gap()
        w.open(f"class {repo_class}(Protocol):")
        w.doc(
            "GENERATED — TPH seam. `subtype` is the @discriminatorValue, or None for",
            "the polymorphic base; the consumer scopes the single table accordingly.",
            "",
            "For `subtype=None` the base collection is the discriminated union: each row",
            "carries its OWN subtype's fields, and `find_by_id(None, id)` likewise. The",
            "route returns what this returns. ObjectManager's base read projects only the",
            "base's columns, so read a base row through its own subtype entity.",
            *_LIST_QUERY_METHODS_DOC,
        )
        w.blank()
        w.text("""
            def list(
                self,
                subtype: str | None,
                limit: int,
                offset: int,
                sort: _SortClause | None,
                filters: _list[FilterPredicate],
            ) -> _list[Any]: ...
            def count(self, subtype: str | None, filters: _list[FilterPredicate]) -> int: ...
        """)
        if not composite_pk:
            w.line(f"def find_by_id(self, subtype: str | None, id: {pk_type}) -> Any | None: ...")
        w.line("def create(self, subtype: str, dto: Any) -> Any: ...")
        if not append_only and not composite_pk:
            w.text(f"""
                def update(self, subtype: str, id: {pk_type}, dto: Any) -> Any | None: ...
                def delete(self, subtype: str, id: {pk_type}) -> bool: ...
            """)
        # FW-8: one find_related_<relation> seam per relation name resolved ANYWHERE
        # in the hierarchy (base ∪ every subtype) — `subtype` scopes the traversal the
        # same way every method above does; the consumer verifies a subtype-scoped id
        # really is that subtype's, answering [] rather than a sibling's rows.
        for d in m2m_union:
            _write_finder(w, f"find_related_{d.relation_name}", [
                "subtype: str | None", f"id: {pk_type}",
                *_target_subtype_params(m2m_target_discs[d.relation_name]),
                "limit: int", "offset: int",
            ])
        w.dedent()
        _write_get_repository(w, repo_class)
        if policy_class is not None:
            _write_guard_helpers(w, policy_class)

        gp = _guard_params(policy_class)
        list_params = ["request: Request", _repo_param(repo_class), *gp, *_LIST_QUERY_PARAMS]
        pk_arg = _pk_path_param(pk_param, pk_type)
        bits = _pk_bits(entity)
        dto_param = "dto: Annotated[dict[str, Any] | None, Depends(_json_body)]"

        # --- Per-subtype routes FIRST (literal segments match before /{id}). ---
        base_timer = getattr(self, "_timer_name", None)
        for st in plan.subtypes:
            seg = st.route_segment
            val = st.value
            sub = st.entity.name  # the subtype's generated create + PATCH model classes
            sfx = st.route_segment  # handler-name suffix = URL segment (e.g. "bridge"), matches the route
            item = f'"/{seg}/{{{pk_param}}}"'
            table = f"_NAMES.subtypes[{str_lit(val)}]" if renaming else None
            strip = (
                _denied_strip_step(sub_denied[val], f"_DENIED_FIELDS_{val.upper()}")
                if renaming
                else denied_strip_tph
            )
            sub_timer = _effective_fqn(st.entity) if base_timer is not None else None
            self._timer_name = sub_timer
            _open_def(
                w, f"list_{plural}_{sfx}", list_params, "Any", f'@router.get("/{seg}")',
                timer_name=sub_timer, timer_op="list",
            )
            _write_guard_check(w, crud_permission(st.entity, "list") if guarded else None)
            sub_exp = st.entity.name in sub_exports
            self._emit_tph_list_body(
                w, f'"{val}"', fields_const, ops_const, pagination=page, plural=seg,
                report_export=sub_exp,
                json_only=export_wired and not sub_exp,
                export_fn=f"export_csv_{seg}",
                rules=f"_LIST_RULES{rules_suffixes[val]}",
            )
            _close_def(w, sub_timer)

            _open_def(
                w, f"create_{plural}_{sfx}", [dto_param, _repo_param(repo_class), *gp], "Any",
                f'@router.post("/{seg}", status_code=status.HTTP_201_CREATED)',
                timer_name=sub_timer, timer_op="create",
            )
            _write_guard_check(w, crud_permission(st.entity, "create") if guarded else None)
            _write_prelude(w, reject)
            strip(w)
            # The route's subtype is the only source of the discriminator: a body value is
            # dropped silently before validation (as the TypeScript route's `.omit` does), so
            # a foreign tag is never a 400 and never reaches the repository.
            disc_field = next((f for f in entity.fields() if f.name == plan.discriminator_field), None)
            disc_lit = (
                field_names_of(disc_field).json_lit
                if disc_field is not None
                else str_lit(plan.discriminator_field)
            )
            w.line(f"dto.pop({disc_lit}, None)")
            _write_validated_check(
                w, f"{sub}Create", "FR-036: run the subtype's field constraints before persisting.",
                names=table,
            )
            # #203/ADR-0045: stamp @autoSet columns ABOVE the repo seam (empty for a
            # non-@autoSet hierarchy — unchanged output).
            create_autoset(w)
            w.open("try:")
            w.line(f'return render_wire(repo.create("{val}", dto), _WIRE)')
            w.dedent()
            _write_constraint_except(w, redact_as)
            _close_def(w, sub_timer)

            if composite_pk:
                continue

            _open_def(
                w, f"get_{plural}_{sfx}", [pk_arg, _repo_param(repo_class), *gp], "Any",
                f"@router.get({item})", timer_name=sub_timer, timer_op="get",
            )
            _write_guard_check(w, crud_permission(st.entity, "get") if guarded else None)
            key = _write_id_check(w, pk_param, pk_type, **bits)
            w.line(f'row = repo.find_by_id("{val}", {key})')
            _write_not_found(w, "row is None")
            w.line("return render_wire(row, _WIRE)")
            _close_def(w, sub_timer)

            if append_only:
                self._emit_append_only_reject_handlers(w, f"{plural}_{sfx}", plural, pk_param, prefix=f"/{seg}")
            else:
                _open_def(
                    w, f"update_{plural}_{sfx}", [pk_arg, dto_param, _repo_param(repo_class), *gp], "Any",
                    f"@router.patch({item})", f"@router.put({item})",
                    timer_name=sub_timer, timer_op="update",
                )
                _write_guard_check(w, crud_permission(st.entity, "update") if guarded else None)
                key = _write_id_check(w, pk_param, pk_type, **bits)
                _write_prelude(w, reject)
                strip(w)
                w.line(f"dto.pop({disc_lit}, None)")
                sub_req_expr = (
                    _py_set_literal(_required_field_names(st.entity), frozen=True)
                    if resolve_write_group(st.entity, "update").explicit
                    else "_REQUIRED_FIELDS"
                )
                _write_validated_check(
                    w,
                    f"{sub}Patch",
                    "FR-035 PATCH-2: an explicit null on a @required field is a 400.",
                    "FR-036: validate PRESENT, non-null values with the subtype's create rules.",
                    patch=True,
                    required_expr=sub_req_expr,
                    names=table,
                )
                # #203/ADR-0045: pop the write-once onCreate column(s), bump onUpdate — ABOVE
                # the repo seam (empty for a non-@autoSet hierarchy — unchanged output).
                update_autoset(w)
                frozen_strip_tph(w)
                w.open("try:")
                w.line(f'saved = repo.update("{val}", {key}, dto)')
                w.dedent()
                _write_constraint_except(w, redact_as)
                _write_not_found(w, "saved is None")
                w.line("return render_wire(saved, _WIRE)")
                _close_def(w, sub_timer)

                _open_def(
                    w, f"delete_{plural}_{sfx}", [pk_arg, _repo_param(repo_class), *gp], "Response",
                    f"@router.delete({item}, status_code=status.HTTP_204_NO_CONTENT)",
                    timer_name=sub_timer, timer_op="delete",
                )
                _write_guard_check(w, crud_permission(st.entity, "delete") if guarded else None)
                key = _write_id_check(w, pk_param, pk_type, **bits)
                w.open("try:")
                w.line(f'deleted = repo.delete("{val}", {key})')
                w.dedent()
                _write_constraint_except(w, redact_as)
                _write_not_found(w, "not deleted")
                w.line("return Response(status_code=status.HTTP_204_NO_CONTENT)")
                _close_def(w, sub_timer)

            # FW-8 rule (b)/(d): every relationship THIS subtype resolves — inherited
            # from the base or an abstract intermediate level included — mounted under
            # its own segment. Stays inside the subtype loop (registered before the
            # base's `/{id}` routes below) for the same reason the CRUD block above
            # does: a literal segment must be tried before a dynamic one, or FastAPI's
            # path-param coercion 422s before a later, more specific route is tried.
            for d in sub_m2m[sub]:
                self._emit_tph_m2m_route(
                    w,
                    d,
                    handler_name=f"list_{plural}_{sfx}_{d.relation_name}",
                    route=f"/{seg}/{{{pk_param}}}/{d.relation_name}",
                    pk_param=pk_param,
                    pk_type=pk_type,
                    repo_class=repo_class,
                    subtype_expr=f'"{val}"',
                    gated=True,
                    target_discs=m2m_target_discs[d.relation_name],
                    pagination=page,
                    **bits,
                    **({"policy_class": policy_class, "permission": _m2m_permission(d)} if guarded else {}),
                )

        # --- Polymorphic base routes LAST (so /{id} doesn't shadow /<segment>). ---
        self._timer_name = base_timer
        _open_def(
            w, f"list_{plural}", list_params, "Any", '@router.get("")',
            timer_name=base_timer, timer_op="list",
        )
        _write_guard_check(w, crud_permission(entity, "list") if guarded else None)
        self._emit_tph_list_body(
            w, "None", fields_const, ops_const, pagination=page, plural=plural, report_export=report_export,
            json_only=export_wired and not report_export,
        )
        _close_def(w, base_timer)
        if not composite_pk:
            _open_def(
                w, f"get_{snake}", [pk_arg, _repo_param(repo_class), *gp], "Any",
                f'@router.get("/{{{pk_param}}}")', timer_name=base_timer, timer_op="get",
            )
            _write_guard_check(w, crud_permission(entity, "get") if guarded else None)
            key = _write_id_check(w, pk_param, pk_type, **bits)
            w.line(f"row = repo.find_by_id(None, {key})")
            _write_not_found(w, "row is None")
            w.line("return render_wire(row, _WIRE)")
            _close_def(w, base_timer)

        # FW-8 rule (a): every relationship the BASE resolves — every row of the
        # shared table is a legitimate source, so this is the same shape a vanilla
        # entity's mount gets (subtype=None, no discriminator gate).
        for d in base_m2m:
            self._emit_tph_m2m_route(
                w,
                d,
                handler_name=f"list_{snake}_{d.relation_name}",
                route=f"/{{{pk_param}}}/{d.relation_name}",
                pk_param=pk_param,
                pk_type=pk_type,
                repo_class=repo_class,
                subtype_expr="None",
                gated=False,
                target_discs=m2m_target_discs[d.relation_name],
                pagination=page,
                **bits,
                **({"policy_class": policy_class, "permission": _m2m_permission(d)} if guarded else {}),
            )
        return w.to_string()

    def render_router(
        self,
        entity: MetaObject,
        object_index: dict[str, MetaObject] | None = None,
        column_naming: str = DEFAULT_COLUMN_NAMING,
        wire: WireFormat | None = None,
        report_export: bool = False,
        api_prefix: str = DEFAULT_API_PREFIX,
        output_layout: str = OUTPUT_LAYOUT_FLAT,
        api: ApiSettings | None = None,
        json_only: bool = False,
        subtype_exports: frozenset[str] | None = None,
        timers_on: bool | None = None,
    ) -> str | None:
        """Render an entity as a FastAPI ``APIRouter`` module.

        Returns ``None`` when the object gets no router at all — no ``source.rdb``
        child, or a non-collection read-only kind (storedProc / tableFunction). A
        view-backed object returns a READ-ONLY router instead of ``None`` (F22);
        :func:`emits_router` is the predicate.

        When *object_index* is supplied, each M:N navigation on the entity
        (``relationship.* @cardinality:"many" + @through``) also emits a FastAPI
        traversal route ``GET /<source-plural>/{id}/<relationName>`` returning the
        related target rows, plus a typed ``find_related_<relation>`` finder on the
        repository ``Protocol`` seam (the consumer joins through the junction). The
        source URL segment is the ENTITY name pluralized (cross-port grammar), NOT
        the physical ``@table``. Without an index, only CRUD is emitted (back-compat).

        *wire* is the run's ``wire`` setting; omitted, it is read from the loaded root.

        *column_naming* is ``GenConfig.column_naming`` for this run — passed through
        to :func:`resolve_m2m_descriptors` so the M:N descriptor's physical junction
        columns are resolved by the SAME strategy the ``names`` generator applies to
        every other column on the same fields. Nothing this generator currently emits
        reads the descriptor's physical-name fields (only ``.target_entity`` /
        ``.relation_name``), so this has no effect on today's output — it exists so
        the descriptor itself never gives two different answers for one column
        within one run.

        *report_export* offers ``?format=csv`` on the list. *json_only* is the list of a
        project that wires ``report-export`` for other objects: only ``format=json`` passes.

        The module is laid out by the code writer (ADR-0063); no formatter runs over it.
        """
        if not emits_router(entity):
            return None
        # ADR-0019 Amendment 2: the project's `wire` and `api` settings, from the loaded root.
        # A caller holding a detached object (a report's read model) passes them explicitly.
        wire = wire if wire is not None else wire_of(entity)
        api = api if api is not None else api_of(entity)
        page = api.pagination
        reject = api.unknown_fields == UNKNOWN_FIELDS_REJECT
        guarded = api.guarded
        policy_class = _policy_class_name(entity) if guarded else None
        scope = ModuleScope(output_layout, pkg_of(entity))
        timers_enabled = timers_of(entity).generate if timers_on is None else timers_on
        prev_timer = getattr(self, "_timer_name", None)
        self._timer_name = _effective_fqn(entity) if timers_enabled else None
        try:
            return self._render_router_body(
                entity, object_index, column_naming, wire, report_export, api_prefix, scope, api,
                page, reject, guarded, policy_class, json_only, subtype_exports,
            )
        finally:
            self._timer_name = prev_timer

    def _render_router_body(
        self, entity: MetaObject, object_index: dict[str, MetaObject] | None, column_naming: str,
        wire: WireFormat, report_export: bool, api_prefix: str, scope: ModuleScope, api: ApiSettings,
        page: ApiPagination | None, reject: bool, guarded: bool, policy_class: str | None,
        json_only: bool, subtype_exports: frozenset[str] | None,
    ) -> str | None:
        # FR-017 TPH: a concrete subtype is folded into its base's single table — it
        # emits no standalone router (its CRUD lives under the base's per-subtype segment).
        if object_index is not None and is_tph_subtype(entity):
            return None
        src = primary_rdb_source(entity)
        if src is None:
            return None
        # FR-024 §7 (#214): a write-through entity read-view is writable (owns a table
        # source) and MUST emit its CRUD router regardless of source declaration order —
        # the first-source gate below would wrongly skip a view-source-first write-through
        # entity. Reads route to the replica view in the ObjectManager (not here).
        if not entity.is_write_through() and src.effective_kind() != SOURCE_KIND_TABLE:
            # F22: a VIEW-only object is not write-through, and used to stop here —
            # emitting no router at all, while TypeScript and C# served it. It gets a
            # READ-ONLY router instead: GET list + GET by id, every write verb
            # answering the cross-port 405 envelope. Gated by
            # fixtures/api-contract-conformance/projection/.
            if is_read_only_routed(entity):
                return self._render_readonly_router(
                    entity, column_naming, wire, report_export, api_prefix, scope, api, json_only
                )
            return None

        # FR-017 TPH: a discriminator base emits a polymorphic collection at the base
        # path PLUS a full per-subtype CRUD set at /<base>/<discriminatorValue lowercased>.
        if object_index is not None:
            plan = tph_plan_for(entity, object_index)
            if plan is not None:
                return self._render_tph_router(
                    entity, plan, object_index, column_naming, wire, api_prefix, scope, api,
                    report_export=report_export, json_only=json_only,
                    subtype_exports=subtype_exports,
                )

        composite_pk = has_composite_key(entity)
        m2m: list[M2mDescriptor] = (
            []
            if composite_pk
            else (
                resolve_m2m_descriptors(
                    entity, object_index, column_naming, skip_composite_source=True
                )
                if object_index is not None
                else []
            )
        )

        short_name = entity.name
        snake = _snake_case(short_name)
        plural = _collection_segment(entity)
        pk_param = f"{snake}_id"
        pk = _pk_py_type(entity)
        pk_type = pk.expr
        repo_class = f"{short_name}Repository"
        sort_field_nodes = list(_scalar_fields(entity))
        upper = short_name.upper()
        fields_const = f"{upper}_FILTER_FIELDS"
        ops_const = f"{upper}_FILTER_OPS_BY_FIELD"
        allowlist_module = f"{snake}_filter_allowlist"

        # #203/ADR-0045: @autoSet stamp steps for the create/update handlers (nothing for a
        # non-@autoSet entity → unchanged output). insert stamps onCreate+onUpdate from one
        # instant; a patch bumps onUpdate only (createdAt stays immutable).
        _on_create_auto, _on_update_auto = _auto_set_split(entity)
        create_autoset = _auto_set_stamp_step(
            _on_create_auto + _on_update_auto,
            "#203/ADR-0045: stamp @autoSet columns (server-owned; caller ignored).",
        )
        # #203/ADR-0045 (integrity): onCreate @autoSet columns are write-once — strip any
        # caller-supplied value on PATCH before the repo call (a caller cannot mutate createdAt via
        # the deployed API). Mirrors ObjectManager.update (`data.pop(...)`) + the Kotlin controller
        # (which excludes @autoSet from its patch-settable set).
        update_autoset = _update_autoset_step(_on_create_auto, _on_update_auto)
        has_autoset = bool(_on_create_auto or _on_update_auto)

        # RESOLVING fields(): a credential inherited through extends is in this table too.
        redact_as = short_name if any(is_credential_field(f) for f in entity.fields()) else None
        composite_doc = (
            ["", _composite_key_note(entity, api_prefix, plural, has_m2m=bool(m2m_relationships(entity)))]
            if composite_pk
            else []
        )
        w = PyWriter()
        w.header(*generated_header_lines(short_name, _effective_fqn(entity)))
        w.module_doc(
            f"GENERATED — REST router for {short_name} entity. Implements the cross-port API contract.",
            *composite_doc,
            *_auth_docstring_lines(read_only=False, guarded=guarded, policy_class=policy_class or ""),
        )
        _use_writable_imports(
            w, scope, reject=reject, has_autoset=has_autoset,
            pk_imports=() if composite_pk else pk.imports,
            redacts=redact_as is not None, pk_type="" if composite_pk else pk_type,
            has_item=not composite_pk, needs_response=report_export,
        )
        if report_export:
            w.use("jsonable_encoder", "fastapi.encoders")
            for name in (
                "ENTITY_EXPORT_FORMATS", "EXPORT_CONTENT_TYPES", "content_disposition",
                "export_paging_refusal", "export_too_large_envelope",
                "export_with_count_envelope", "invalid_format_envelope", "is_truthy_flag",
                "requested_format",
            ):
                w.use(name, _runtime_module(EXPORT_RUNTIME_MODULE, scope))
            use_import(w, import_line(scope.sibling(scope.pkg, f"{snake}_export"), "export_csv"))
            use_import(w, import_line(scope.root(EXPORT_WRITER_MODULE), "EXPORT_MAX_ROWS"))
        elif json_only:
            _use_json_only_imports(w, scope)
        if policy_class is not None:
            _use_guard_imports(w, scope, policy_class)
        use_import(w, import_line(scope.sibling(scope.pkg, allowlist_module), ops_const))
        from metaobjects.meta.core.object.append_only import is_append_only

        append_only = is_append_only(entity)
        # FR-036: the generated CREATE (+ all-optional PATCH when mutable) validation models drive the
        # field constraints run on POST / PATCH. These are the WIRE-shaped validation
        # models (auto-gen PK / @readOnly omitted from create; PK omitted from patch;
        # both keyed by field.name), NOT the read/entity-shape model.
        if append_only or composite_pk:
            use_import(w, import_line(scope.sibling(scope.pkg, short_name), f"{short_name}Create"))
        else:
            use_import(
                w, import_line(scope.sibling(scope.pkg, short_name), f"{short_name}Create", f"{short_name}Patch")
            )
        w.line(f'router = APIRouter(prefix="{api_prefix}/{plural}", tags=["{plural}"])')
        if getattr(self, "_timer_name", None) is not None:
            _write_timer_failure_helper(w, scope)
        # Sort allowlist + parse helper — per-entity, closed over the allowlist set so
        # callers don't need to thread the set through a runtime argument.
        _write_sort_clause_type(w)
        # FR-035 PATCH-2: an explicit null on a @required field (scalar or jsonb)
        # is a 400 — the update handler guards these before the repo call.
        if not composite_pk:
            w.gap()
            w.line(
                "_REQUIRED_FIELDS: frozenset[str] = ",
                _py_set_literal(_required_field_names(entity), frozen=True),
            )
        w.gap()
        w.line("_DECIMAL_FIELDS: frozenset[str] = ", _py_set_literal(_decimal_field_names([entity]), frozen=True))
        _write_duration_fields(w, [entity], wire, scope)
        _write_decimal_limits(w, [entity])
        refuse_sent_secrets(f'"{short_name}"', [entity])
        _write_wire(w, [entity], wire, scope)
        _write_m2m_wire(w, short_name, m2m, object_index or {}, wire, scope)
        w.gap()
        _write_json_body(w)
        _write_validated_input(w, aliased=_reaches_aliased_field(entity))
        self._body_names = "_NAMES" if renames(entity) else None
        if self._body_names is not None:
            w.use("from_wire_names", _runtime_module("wire_names", scope))
        # FR-037 R1 — the names a PATCH must never write (readOnly / writeOnce). Emitted
        # even when EMPTY so the generated module always carries the seam (an entity that
        # later gains a writeOnce field changes one literal, not the module's shape).
        if not composite_pk:
            w.gap()
            w.line("_FROZEN_FIELDS: frozenset[str] = ", _py_set_literal(_frozen_names(entity), frozen=True))
        if reject:
            _write_known_fields(w, [entity])
        denied_names = _denied_names(entity)
        _write_denied_const(w, denied_names)
        _write_list_support(
            w, [entity], ops_const, self._sorted_by(entity, sort_field_nodes),
            _identity_fields(entity, writable=True), report_export or json_only,
        )
        self._current_append_only = append_only
        self._current_composite_pk = composite_pk
        try:
            self._emit_repository_protocol(w, repo_class, m2m, pk_type)
        finally:
            self._current_append_only = False
            self._current_composite_pk = False
        self._emit_reverse_finders(w, entity)
        w.dedent()
        _write_get_repository(w, repo_class)
        if policy_class is not None:
            _write_guard_helpers(w, policy_class)

        _handler_kwargs = dict(
            snake=snake,
            plural=plural,
            pk_param=pk_param,
            pk_type=pk_type,
            repo_class=repo_class,
            fields_const=fields_const,
            ops_const=ops_const,
            model_name=f"{short_name}Create",
            patch_model=f"{short_name}Patch",
            create_autoset=create_autoset,
            update_autoset=update_autoset,
            # FR-037 R1 — ADR-0045: the ROUTER is the outermost write artifact for
            # FastAPI (the handler binds the body as a dict), so the strip lives here,
            # not in <Entity>Patch.
            frozen_strip=_frozen_strip_step(entity),
            denied_strip=_denied_strip_step(denied_names),
            reject_unknown=reject,
            pagination=page,
            **({"report_export": True} if report_export else {}),
            **({"json_only": True} if json_only else {}),
            **_pk_bits(entity),
        )
        handlers = (
            ("list", "create")
            if composite_pk
            else (("list", "get", "create") if append_only else ("list", "get", "create", "update", "delete"))
        )
        for hname in handlers:
            self._emit_route_handler(
                w,
                hname,
                **_handler_kwargs,
                **({"policy_class": policy_class, "permission": crud_permission(entity, hname)} if guarded else {}),
                **({"redact_as": redact_as} if redact_as is not None else {}),
            )
        if append_only and not composite_pk:
            self._emit_append_only_reject_handlers(w, snake, plural, pk_param)

        # FR-018 — M:N traversal routes: GET /{id}/<relationName> returns the
        # related target rows reached through the junction. The repository seam
        # owns the join (derived source/target FK columns + symmetric union-on-read);
        # the route is a thin pass-through returning the related collection (empty
        # array for an orphan source — never a 404).
        for d in m2m:
            self._emit_m2m_route(
                w,
                d,
                snake,
                pk_param,
                pk_type,
                repo_class,
                pagination=page,
                **_pk_bits(entity),
                **({"policy_class": policy_class, "permission": _m2m_permission(d)} if guarded else {}),
            )
        return w.to_string()

    def _emit_append_only_reject_handlers(
        self,
        w: PyWriter,
        fn_suffix: str,
        plural: str,
        pk_param: str,
        *,
        prefix: str = "",
    ) -> None:
        """ADR-0074: mount explicit PATCH / PUT / DELETE handlers answering 405
        ``{"error": "method_not_allowed"}`` on an append-only entity's item route."""
        item = f'"{prefix}/{{{pk_param}}}"'
        for verb, fn in (
            ("patch", f"update_{fn_suffix}"),
            ("put", f"replace_{fn_suffix}"),
            ("delete", f"delete_{fn_suffix}"),
        ):
            _open_def(w, fn, [], "Any", f"@router.{verb}({item})")
            w.doc(f"GENERATED — {plural} is append-only; updates and deletes are rejected.")
            w.text(f"""
                return JSONResponse(
                    status_code=405,
                    content={{
                        "error": "method_not_allowed",
                        "message": "{verb.upper()} is not supported on an append-only entity.",
                    }},
                )
            """)
            w.dedent()

    def _emit_readonly_reject_handlers(
        self,
        w: PyWriter,
        snake: str,
        plural: str,
        pk_param: str,
        *,
        item_route: bool = True,
        noun: str = "projection",
    ) -> None:
        """The write verbs on a read-only projection, each answering the cross-port
        405 envelope.

        405 and not 404: the resource plainly exists — the same path answers GET —
        and 404 would tell a caller the collection is absent when it is merely not
        writable. Mounted EXPLICITLY rather than left to FastAPI, which answers an
        unmatched method with its own ``{"detail": "Method Not Allowed"}`` and so
        would put a fifth body shape on a wire the other ports spell one way.

        PUT is here because the writable router serves it; a projection has to
        refuse every verb the writable surface offers, or the one it forgets falls
        through to a 404 (which is exactly what TypeScript did until F22).

        *item_route* is false for a keyless object (a report, or a projection with no
        single-field identity): it has no ``/{id}`` path, so only the collection ``POST``
        is refused and the item verbs fall through to the framework's own 404 (FR-044).
        *noun* is what the 405 message calls the resource ("projection" or "report")."""
        refusals = (
            ("post", '""', f"create_{snake}"),
            ("patch", f'"/{{{pk_param}}}"', f"update_{snake}"),
            ("put", f'"/{{{pk_param}}}"', f"replace_{snake}"),
            ("delete", f'"/{{{pk_param}}}"', f"delete_{snake}"),
        )
        for verb, path, fn in refusals[: 4 if item_route else 1]:
            _open_def(w, fn, [], "Any", f"@router.{verb}({path})")
            w.doc(f"GENERATED — {plural} is a read-only {noun}; writes are rejected.")
            w.text(f"""
                return JSONResponse(
                    status_code=405,
                    content={{
                        "error": "method_not_allowed",
                        "message": "{verb.upper()} is not supported on a {noun} (read-only).",
                    }},
                )
            """)
            w.dedent()

    def _render_readonly_router(
        self,
        entity: MetaObject,
        column_naming: str = DEFAULT_COLUMN_NAMING,
        wire: WireFormat = WireFormat(),
        report_export: bool = False,
        api_prefix: str = DEFAULT_API_PREFIX,
        scope: ModuleScope = ModuleScope(),
        api: ApiSettings | None = None,
        json_only: bool = False,
    ) -> str:
        """Render a read-only (`@kind: view` / `materializedView`) object as a FastAPI
        ``APIRouter``: GET list + GET by id, and the four write verbs answering 405. An
        object with no single-field identity (every ``object.report``, and a keyless
        projection) has no item address: GET list and the collection POST refusal only.

        Deliberately a separate assembly from the writable path rather than a pile of
        ``if writable`` branches through it. The writable router carries create/update
        DTO validation, the FR-035 tristate, @autoSet stamping, the FR-037 frozen-field
        strip and constraint-error classification — every one of which is meaningless
        here, and threading a flag through all of them is how the read-only surface
        would drift into carrying write machinery it can never run. The two paths share
        what they genuinely share (the list + get handlers, the sort helper, the filter
        allowlist wiring) by calling the same emitters."""
        api = api if api is not None else api_of(entity)
        guarded = api.guarded
        policy_class = _policy_class_name(entity) if guarded else None
        short_name = entity.name
        snake = _snake_case(short_name)
        plural = _collection_segment(entity)
        pk_param = f"{snake}_id"
        # FR-044: a report (and any projection without a single-field identity) has no
        # item address. It gets the collection routes only: no GET /{id}, no item-verb
        # refusals, no find_by_id on the seam. The framework answers /{id} with its own 404.
        item_route = has_item_route(entity)
        is_report = entity.sub_type == OBJECT_SUBTYPE_REPORT
        noun = "report" if is_report else "projection"
        # Both reports (csv|json|xml) and projections (csv) export when `report-export` is wired.
        export = report_export
        pk = _pk_py_type(entity) if item_route else None
        pk_type = pk.expr if pk is not None else ""
        repo_class = f"{short_name}Repository"
        sort_field_nodes = list(_scalar_fields(entity))
        upper = short_name.upper()
        fields_const = f"{upper}_FILTER_FIELDS"
        ops_const = f"{upper}_FILTER_OPS_BY_FIELD"
        allowlist_module = f"{snake}_filter_allowlist"

        contract = (
            [
                "Implements the cross-port API contract: GET list + GET by id; every write",
                'verb answers 405 {"error": "method_not_allowed"}.',
            ]
            if item_route
            else (
                [
                    'Implements the cross-port API contract: GET list; POST answers 405 {"error": "method_not_allowed"}.',
                    "",
                    _composite_key_note(entity, api_prefix, plural, read_only=True),
                ]
                if has_composite_key(entity)
                else [
                    "Implements the cross-port API contract: GET list only (the resource has no",
                    'identity, so no item route); POST answers 405 {"error": "method_not_allowed"}.',
                ]
            )
        )
        w = PyWriter()
        w.header(*generated_header_lines(short_name, _effective_fqn(entity)))
        w.module_doc(
            f"GENERATED — read-only REST router for the {short_name} {noun}.",
            "",
            *contract,
            *_auth_docstring_lines(read_only=True, guarded=guarded, policy_class=policy_class or ""),
        )
        w.use_future()
        for pk_import in pk.imports if pk is not None else ():
            use_import(w, pk_import)
        w.use("list", "builtins", "_list")
        for name in ("Annotated", "Any", "Protocol"):
            w.use(name, "typing")
        for name in ("APIRouter", "Depends", "Query", "Request"):
            w.use(name, "fastapi")
        w.use("JSONResponse", "fastapi.responses")
        if export:
            w.use("jsonable_encoder", "fastapi.encoders")
            w.use("Response", "fastapi.responses")
        w.use("BaseModel", "pydantic")
        for name in ("coerce_decimal_predicates", "WireOutput", "render_wire"):
            w.use(name, _runtime_module("decimal_wire", scope))
        if export:
            export_names = (
                (
                    "EXPORT_CONTENT_TYPES", "EXPORT_FORMATS", "content_disposition",
                    "export_paging_refusal", "export_too_large_envelope",
                    "export_with_count_envelope", "invalid_format_envelope",
                    "is_truthy_flag", "requested_format",
                )
                if is_report
                else (
                    "ENTITY_EXPORT_FORMATS", "EXPORT_CONTENT_TYPES", "content_disposition",
                    "export_paging_refusal", "export_too_large_envelope",
                    "export_with_count_envelope", "invalid_format_envelope",
                    "is_truthy_flag", "requested_format",
                )
            )
            for name in export_names:
                w.use(name, _runtime_module(EXPORT_RUNTIME_MODULE, scope))
        elif json_only:
            _use_json_only_imports(w, scope)
        w.use("FilterPredicate", _runtime_module("filter_parser", scope))
        _use_list_imports(w, scope, pk_type)
        if policy_class is not None:
            _use_guard_imports(w, scope, policy_class)
        use_import(w, import_line(scope.sibling(scope.pkg, allowlist_module), ops_const))
        if export:
            if is_report:
                use_import(w, import_line(scope.sibling(scope.pkg, f"{snake}_export"), "export_csv", "export_xml"))
            else:
                use_import(w, import_line(scope.sibling(scope.pkg, f"{snake}_export"), "export_csv"))
            use_import(w, import_line(scope.root(EXPORT_WRITER_MODULE), "EXPORT_MAX_ROWS"))
        w.line(f'router = APIRouter(prefix="{api_prefix}/{plural}", tags=["{plural}"])')
        if getattr(self, "_timer_name", None) is not None:
            _write_timer_failure_helper(w, scope)
        _write_sort_clause_type(w)
        w.gap()
        w.line("_DECIMAL_FIELDS: frozenset[str] = ", _py_set_literal(_decimal_field_names([entity]), frozen=True))
        _write_duration_fields(w, [entity], wire, scope)
        refuse_sent_secrets(f'"{short_name}"', [entity])
        _write_wire(w, [entity], wire, scope)
        _write_list_support(
            w, [entity], ops_const, self._sorted_by(entity, sort_field_nodes),
            _identity_fields(entity, writable=False), export or json_only,
        )
        w.gap()
        w.open(f"class {repo_class}(Protocol):")
        w.doc(
            "GENERATED — consumer implements with their preferred persistence layer.",
            *_LIST_QUERY_METHODS_DOC,
            "",
            f"Read-only: a {noun} is not writable, so the seam offers no",
            "create / update / delete.",
        )
        w.blank()
        w.text("""
            def list(
                self,
                limit: int,
                offset: int,
                sort: _SortClause | None,
                filters: _list[FilterPredicate],
            ) -> _list[Any]: ...
            def count(self, filters: _list[FilterPredicate]) -> int: ...
        """)
        if item_route:
            w.line(f"def find_by_id(self, id: {pk_type}) -> Any | None: ...")
        w.dedent()
        _write_get_repository(w, repo_class)
        if policy_class is not None:
            _write_guard_helpers(w, policy_class)

        _handler_kwargs = dict(
            snake=snake,
            plural=plural,
            pk_param=pk_param,
            pk_type=pk_type,
            repo_class=repo_class,
            fields_const=fields_const,
            ops_const=ops_const,
            # The projection has no create / patch validation model. The list + get
            # handlers do not read these; they are required by the shared signature.
            model_name="",
            patch_model="",
            # Only a report is capped; passed for it alone so an adopter's `_emit_route_handler`
            # override that does not take the keyword keeps working for a projection.
            **({"report_max_rows": self.report_max_rows} if is_report else {}),
            **({"pagination": api.pagination} if not is_report and api.pagination else {}),
            **({"report_export": True} if export else {}),
            **({"json_only": True} if json_only else {}),
            **(_pk_bits(entity) if item_route else {}),
        )
        for hname in ("list", "get") if item_route else ("list",):
            self._emit_route_handler(
                w,
                hname,
                **_handler_kwargs,
                **({"policy_class": policy_class, "permission": crud_permission(entity, hname)} if guarded else {}),
            )
        self._emit_readonly_reject_handlers(
            w, snake, plural, pk_param, item_route=item_route, noun=noun
        )
        return w.to_string()

    def generate(self, ctx: GenContext) -> list[EmittedFile]:
        index = build_object_index(ctx.entities)
        api = api_of(ctx.loaded_root) if ctx.loaded_root is not None else ApiSettings()
        timers_enabled = ctx.loaded_root is not None and timers_of(ctx.loaded_root).generate
        if api.guarded and SERVICE_GENERATOR not in ctx.generators:
            has_routed = any(
                ctx.matches(o) and emits_router(o) and not is_tph_subtype(o)
                for o in ctx.entities
            )
            if has_routed:
                raise ValueError(
                    'api.guard is "required": the "routes" generator requires the "service" generator '
                    "in the same run (it emits each package's <Stem>Policy protocol and permission list). "
                    'Add "service" to the target\'s generators list, or set "api": {"guard": "open"} '
                    "in .metaobjects/config.json."
                )

        def emit(entity: MetaObject, c: GenContext) -> list[EmittedFile]:
            # The run's column-naming strategy — same seam `names_generator.py`
            # reads (`c.config.column_naming`) — so the M:N descriptor built here
            # and the per-field constants built there can't disagree about a
            # column name within one run.
            wire = wire_of(c.loaded_root) if c.loaded_root is not None else None
            covered = c.list_export is not None and c.list_export(entity)
            # Passed only when true, so an override without the keyword keeps working.
            extra_kw: dict[str, Any] = {}
            if timers_enabled:
                extra_kw["timers_on"] = True
            if c.list_export is not None:
                if not covered:
                    extra_kw["json_only"] = True
                plan = tph_plan_for(entity, index)
                if plan is not None:
                    extra_kw["subtype_exports"] = frozenset(
                        st.entity.name for st in plan.subtypes if c.list_export(st.entity)
                    )
            source = self.render_router(
                entity, index, c.config.column_naming, wire, covered,
                c.config.api_prefix, c.config.output_layout, api, **extra_kw,
            )
            if source is None:
                return []
            snake = _snake_case(entity.name)
            return [
                EmittedFile(
                    path=claimed_module_path(
                        c.claims, c.config, pkg_of(entity), f"{snake}_router", entity.resolution_key()
                    ),
                    content=source,
                )
            ]

        files = per_entity(emit)(ctx)
        if OWNED_RUNTIME and files:
            files.extend(_owned_runtime_files(REPORT_EXPORT_GENERATOR in ctx.generators, api.guarded or timers_enabled))
        return files


def render_router(
    entity: MetaObject,
    object_index: dict[str, MetaObject] | None = None,
    column_naming: str = DEFAULT_COLUMN_NAMING,
    api_prefix: str = DEFAULT_API_PREFIX,
    *,
    sort: str = SORT_ALL_SCALARS,
    report_export: bool = False,
) -> str | None:
    """Module-level back-compat wrapper. Delegates to a default
    :class:`RouterGenerator` instance so existing callers (and tests) are
    unaffected. Subclass :class:`RouterGenerator` to customize."""
    return RouterGenerator(sort=sort).render_router(
        entity, object_index, column_naming, report_export=report_export, api_prefix=api_prefix
    )


def router_generator(
    report_max_rows: int = DEFAULT_REPORT_MAX_ROWS, sort: str = SORT_ALL_SCALARS
) -> Generator:
    """Generator factory: one ``<entity_snake>_router.py`` per routed object —
    full CRUD for a writable source, read-only for a view-backed one. *report_max_rows*
    is the row cap of a served report's list route (default 10000).

    Returns a :class:`RouterGenerator` (subclassable extension seam). Skips objects
    without a ``source.rdb`` child and the non-collection read-only kinds
    (storedProc / tableFunction)."""
    return RouterGenerator(report_max_rows, sort)
