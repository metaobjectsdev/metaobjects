"""object.* → Pydantic v2 model module (sub-project A).

ADR-0056: this is also the ONE place a value object's model is declared. The template
tier (response parsers, extractors, render helpers) imports ``<Name>.py`` from here and
declares no model of its own, so a run that wires a template-tier generator needs this
one too. A value object is never renamed: it emits under its own name, in the directory
:mod:`metaobjects.codegen.import_path` gives its metadata package (the ``package`` output
layout), and two objects emitting one module into one directory fail with
``ERR_NAME_COLLISION``."""
from __future__ import annotations

import keyword
import re
from collections.abc import Callable
from pathlib import Path

from metaobjects.meta.core.field.credential import is_credential_field
from metaobjects.meta.core.field.meta_field import MetaField
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.meta_data import MetaData
from metaobjects.meta.core.object.object_constants import (
    OBJECT_SUBTYPE_ENTITY,
    OBJECT_SUBTYPE_VALUE,
)
from metaobjects.meta.core.field import field_constants as fc
# FR-037 R1 — THE mutability accessors. Every consumer deciding "may this be
# written, and when?" goes through these, so the absent-means-readWrite default
# lives in exactly one place per port.
from metaobjects.loader.validation_passes import EXPR_FN_COALESCE, EXPR_OP_IS_NOT_NULL, EXPR_OP_NOT
from metaobjects.loader.validate_field_mutability import (
    is_read_only_mutability,
    is_write_once_mutability,
)
from metaobjects.meta.core.identity.identity_constants import (
    GENERATION_INCREMENT,
    GENERATION_UUID,
    IDENTITY_ATTR_FIELDS,
    IDENTITY_ATTR_GENERATION,
)
from metaobjects.meta.core.validator import validator_constants as vc
from metaobjects.meta.persistence.db import db_constants as dbc
from metaobjects.meta.persistence.db.default_expression import has_starting_value
from metaobjects.wire import WIRE_DURATIONS_ISO, wire_of
from metaobjects.meta.persistence.origin.origin_constants import (
    AGG_ALL,
    AGG_ANY,
    AGG_COLLECT,
    ORIGIN_ATTR_AGG,
    ORIGIN_SUBTYPE_AGGREGATE,
)
from metaobjects.shared.base_types import TYPE_ORIGIN, TYPE_VALIDATOR
from metaobjects.codegen.collision_names import pascal_segment
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.constants import GENERATED_EDIT_NOTE, GENERATED_MARKER, generated_header_lines
from metaobjects.codegen.type_map import effective_enum_values, field_is_array, py_type_for
from metaobjects.codegen.writer import (
    ERR_WRITER_LEADING_WHITESPACE,
    CodeWriter,
    Piece,
    PyWriter,
    WriterError,
    call,
    flat,
    group,
    str_lit,
)
from metaobjects.codegen.field_names import (
    check_field_collisions,
    json_name_of,
    needs_alias,
    python_field_name,
    shadowed_attribute_names,
)
from metaobjects.codegen.generator import EmittedFile, GenContext, Generator, per_entity
from metaobjects.wire_name_tables import nested_target, renames
from metaobjects.codegen.generators.tph_plan import tph_plan_for, tph_subtype_binding
from metaobjects.codegen.import_path import (
    ModuleScope,
    import_line,
    output_path,
    use_import,
)
from metaobjects.codegen.name_claims import claim_local_name, claim_module
from metaobjects.codegen.value_objects import (
    is_provided_value_object,
    object_ref_class_name,
    local_name,
    object_ref_target,
    pkg_of,
)

from ..runtime import fr019_shared_enum as fr019
from ..runtime import provided_vo_validator as pvv
from ..runtime.m2m_codegen import build_object_index, resolve_m2m_descriptors
from ..runtime.shared_predicates import (
    DURATION_WIRE_MODULE,
    array_default,
    check_create_group_required_fields,
    has_duration_field,
    has_literal_default,
    resolve_write_group,
)


def _is_int(value: object) -> bool:
    """A real int (bool is an int subclass, so `@maxLength: true` etc. must not count)."""
    return isinstance(value, int) and not isinstance(value, bool)


# ADR-0036/0037 Wave 3 — the CANONICAL hostname matcher for @stringFormat: hostname.
# The matcher lives in codegen (NOT author validator.regex) so every port replicates
# the SAME canonical form — cross-language regex engines diverge, so this one
# expression is the byte-identical source of truth. RFC 1123 labels: 1–63 chars each,
# alphanumeric + internal hyphens, dot-separated; total length 1–253; anchored.
# Byte-identical to the TS zod-validators HOSTNAME_REGEX_LITERAL body.
_HOSTNAME_REGEX = (
    r"^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)"
    r"(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$"
)


#: field.duration under ``wire.durations: iso``: a ``datetime.timedelta`` held to the ISO-8601
#: wire rule (fixtures/duration-wire). Under ``native`` the field is a plain ``timedelta`` and
#: Pydantic's own parser and serializer apply. On input only an accepted ISO-8601 duration string (or a
#: ``timedelta`` in process) is taken, so Pydantic's own timedelta parser, which also takes
#: numbers, clock text and calendar spans, never sees a value; in JSON the canonical form is
#: written (Pydantic writes ``PT5400S`` for 90 minutes). A Python-mode dump keeps the native
#: ``timedelta``.
DURATION_TYPE: Piece = group("Annotated[", [
    "datetime.timedelta",
    "BeforeValidator(parse_duration_input)",
    'PlainSerializer(format_duration, return_type=str, when_used="json")',
], "]")
#: The generated package's copy of the duration codec, emitted beside the models when any of
#: them has a ``field.duration`` (:func:`duration_wire_module`). A copy rather than an import of
#: the installed ``metaobjects``, so the generated package runs on its own, as an owned router's
#: ``_runtime/`` does; the router imports its formatter from the same module.
DURATION_IMPORTS: tuple[str, ...] = (
    "import datetime",
    "from typing import Annotated",
    "from pydantic import BeforeValidator, PlainSerializer",
    f"from .{DURATION_WIRE_MODULE} import format_duration, parse_duration_input",
)


def duration_imports(scope: ModuleScope) -> tuple[str, ...]:
    """:data:`DURATION_IMPORTS` with the codec module imported from where the file lives."""
    return (
        *DURATION_IMPORTS[:-1],
        import_line(scope.root(DURATION_WIRE_MODULE), "format_duration", "parse_duration_input"),
    )

#: Where the codec source is read from: ``codegen/runtime/`` beside this generator, which is the
#: packaged ``metaobjects/codegen/runtime`` or, for an ejected copy, the adopter's own
#: ``codegen/runtime`` (eject copies ``duration_wire.py`` there with this generator).
_RUNTIME_SOURCE_DIR = Path(__file__).resolve().parent.parent / "runtime"


def duration_wire_module() -> EmittedFile:
    """The ``_duration_wire.py`` module a model with a ``field.duration`` imports its codec from:
    ``codegen/runtime/duration_wire.py``, verbatim, under a generated header."""
    src = _RUNTIME_SOURCE_DIR / "duration_wire.py"
    banner = CodeWriter().line(
        f"# {GENERATED_MARKER} — {GENERATED_EDIT_NOTE} Copied from codegen/runtime/duration_wire.py: "
        "edit that file and regenerate."
    )
    return EmittedFile(
        path=f"{DURATION_WIRE_MODULE}.py",
        content=banner.to_string() + src.read_text(encoding="utf-8"),
    )


def _validators(
    field: MetaField, sub_type: str, extra_validators: tuple[MetaData, ...] = ()
) -> list[MetaData]:
    """The field's own ``validator.<sub_type>`` children (effective, supers included),
    plus any view-level validators active for the current write group."""
    found: list[MetaData] = [
        c
        for c in field.children()
        if c.type == TYPE_VALIDATOR and c.sub_type == sub_type
    ]
    if extra_validators:
        found.extend(
            v
            for v in extra_validators
            if v.type == TYPE_VALIDATOR and v.sub_type == sub_type
        )
    return found


def _bound_attr(
    field: MetaField,
    sub_type: str,
    attr_name: str,
    *,
    strictest: str,
    extra_validators: tuple[MetaData, ...] = (),
) -> int | None:
    """Strictest int-valued *attr_name* across the field's and active view's ``validator.<sub_type>``."""
    out: int | None = None
    for v in _validators(field, sub_type, extra_validators):
        val = v.attr(attr_name)
        if _is_int(val):
            assert isinstance(val, int)
            if out is None:
                out = val
            else:
                out = max(out, val) if strictest == "max" else min(out, val)
    return out


class _AsciiPattern(str):
    """A ``validator.regex`` / hostname expression emitted as ``re.compile(..., re.ASCII)``.

    Pydantic's default ``pattern=`` string runs on pydantic-core's Rust regex, where ``\\d``
    ``\\w`` ``\\s`` are Unicode (Arabic-Indic digits pass) and lookaround is unsupported. A
    COMPILED pattern is run on Python ``re`` instead, so ``re.ASCII`` can pin the classes to
    ASCII like the TS and Java ports and like the runtime validator (validator_runner.py)."""

    schema_pattern: str = ""


def _full_match_pattern(raw: str, field: MetaField) -> _AsciiPattern:
    """FR-036 Pin 2 — a validator.regex is a FULL match. A compiled pydantic pattern is a
    ``search``, so anchor the authored expression in a non-capturing group (alternation
    still spans the whole value). ``\\Z`` not ``$``: ``$`` would also accept a trailing
    newline.

    Fails at generation when Python ``re`` cannot compile the expression (for example a
    Java/ICU ``\\p{L}`` property class, which Python lacks), instead of emitting a module
    that raises at import. The runtime validator reports the same pattern as invalid."""
    anchored = f"^(?:{raw})\\Z"
    try:
        re.compile(anchored, re.ASCII)
    except re.error as exc:
        raise ValueError(
            f"field '{field.name}': validator pattern {raw!r} is not valid in Python's re "
            f"({exc}); Unicode property classes such as \\p{{L}} are not supported by the "
            "Python port, spell the character class out"
        ) from exc
    pat = _AsciiPattern(anchored)
    # The published JSON-Schema / OpenAPI pattern must be ECMA-262 valid: ``\\Z`` is a
    # literal ``Z`` there, so schema consumers get the portable ``$`` form instead.
    pat.schema_pattern = f"^(?:{raw})$"
    return pat


def _validator_constraints(
    field: MetaField,
    *,
    wire: bool,
    extra_validators: tuple[MetaData, ...] = (),
) -> dict[str, object]:
    """Map the field's ``validator.*`` children + active view validators + field attrs to
    Pydantic ``Field`` kwargs. Cross-port-canonical semantics (TS is the reference):

    - ``validator.regex @pattern`` -> ``pattern=`` (plus ``_extra_patterns`` when >1 regex applies)
    - ``validator.numeric @min/@max`` -> ``ge=``/``le=`` (numeric value bounds)
    - ``validator.length @min`` + field ``@maxLength`` -> ``min_length=``/``max_length=``
    - ``validator.array @min/@max`` -> list ``min_length=``/``max_length=`` (element count)

    *wire* gates FR-036 Pin 1 (#224): Pin 1 is a WIRE-TIER rule (it governs the
    generated Create/Patch input-validation models a router binds against), never
    an in-process one — an ``object.entity``/``object.value`` READ model applies
    every OTHER constraint above unconditionally but must not self-validate Pin 1
    at construction (that broke a downstream adopter's in-process prompt-payload
    ``object.value`` models on legitimately-empty slots). Callers building a read
    model (``_field_line``) pass ``wire=False``; callers building a wire model
    (``_create_field_line``/``_patch_field_line``) pass ``wire=True``.

    *wire* is keyword-only and REQUIRED (no default, item 5 of the #224
    cleanup): a forgotten flag at a future wire call site must fail loudly
    (``TypeError``) at generation time rather than silently falling back to a
    permissive read-model tier.
    """
    kwargs: dict[str, object] = {}

    # String length: validator.length @min/@max + field @maxLength (strictest wins).
    min_len = _bound_attr(field, vc.VALIDATOR_SUBTYPE_LENGTH, vc.VALIDATOR_ATTR_MIN, strictest="max", extra_validators=extra_validators)
    max_len = _bound_attr(field, vc.VALIDATOR_SUBTYPE_LENGTH, vc.VALIDATOR_ATTR_MAX, strictest="min", extra_validators=extra_validators)
    field_max = field.attrs().get(fc.FIELD_ATTR_MAX_LENGTH)
    # On a field.enum @maxLength is the column length, not an input rule: the Literal of its
    # members is the rule, and every member fits.
    if _is_int(field_max) and field.sub_type != fc.FIELD_SUBTYPE_ENUM:
        # FR-036 A3 — strictest-wins: when BOTH a validator.length @max and a field
        # @maxLength cap a string, the smaller bound governs (never the field attr
        # unconditionally, which could loosen a tighter validator).
        max_len = field_max if max_len is None else min(max_len, field_max)
    if min_len is not None:
        kwargs["min_length"] = min_len
    if max_len is not None:
        kwargs["max_length"] = max_len

    # Array element count: validator.array @min/@max -> list min_length/max_length.
    arr_min = _bound_attr(field, vc.VALIDATOR_SUBTYPE_ARRAY, vc.VALIDATOR_ATTR_MIN, strictest="max", extra_validators=extra_validators)
    arr_max = _bound_attr(field, vc.VALIDATOR_SUBTYPE_ARRAY, vc.VALIDATOR_ATTR_MAX, strictest="min", extra_validators=extra_validators)
    if arr_min is not None:
        kwargs["min_length"] = arr_min
    if arr_max is not None:
        kwargs["max_length"] = arr_max

    # Numeric value bounds: validator.numeric @min/@max -> ge/le.
    num_min = _bound_attr(field, vc.VALIDATOR_SUBTYPE_NUMERIC, vc.VALIDATOR_ATTR_MIN, strictest="max", extra_validators=extra_validators)
    num_max = _bound_attr(field, vc.VALIDATOR_SUBTYPE_NUMERIC, vc.VALIDATOR_ATTR_MAX, strictest="min", extra_validators=extra_validators)
    if num_min is not None:
        kwargs["ge"] = num_min
    if num_max is not None:
        kwargs["le"] = num_max

    # Regex: validator.regex @pattern -> pattern (plus extra patterns when field + view both carry one).
    patterns: list[_AsciiPattern] = []
    seen_raw: set[str] = set()
    for v in _validators(field, vc.VALIDATOR_SUBTYPE_REGEX, extra_validators):
        pattern = v.attr(vc.VALIDATOR_ATTR_PATTERN)
        if isinstance(pattern, str) and pattern not in seen_raw:
            seen_raw.add(pattern)
            patterns.append(_full_match_pattern(pattern, field))

    # ADR-0036/0037 Wave 3 — @stringFormat: hostname -> a codegen-owned canonical
    # hostname pattern= (the matcher lives HERE, never author validator.regex, so
    # every port replicates the byte-identical form). @stringFormat: email is bound
    # as EmailStr in _field_line (a type, not a pattern), so it is not handled here.
    if field.attrs().get(fc.FIELD_ATTR_STRING_FORMAT) == fc.STRING_FORMAT_HOSTNAME:
        host_pat = _full_match_pattern(_HOSTNAME_REGEX, field)
        if not patterns:
            patterns.append(host_pat)
        elif _HOSTNAME_REGEX not in seen_raw:
            patterns = [host_pat, *patterns]

    if patterns:
        kwargs["pattern"] = patterns[0]
    if len(patterns) > 1:
        kwargs["_extra_patterns"] = patterns[1:]

    # FR-036 Pin 1 (#224 — WIRE TIER ONLY) — a @required non-array string is
    # non-empty by default: reject null / "" but ACCEPT whitespace-only. Emit an
    # implicit min_length of 1 ONLY when no validator.length @min was authored.
    # Never applied to the in-process read model (wire=False).
    required_by_view = any(
        v.type == TYPE_VALIDATOR and v.sub_type == vc.VALIDATOR_SUBTYPE_REQUIRED
        for v in extra_validators
    )
    if (
        wire
        and field.sub_type == fc.FIELD_SUBTYPE_STRING
        and not field_is_array(field)
        and (field.attrs().get(fc.FIELD_ATTR_REQUIRED) is True or required_by_view)
    ):
        if min_len is None:
            kwargs["min_length"] = 1
        elif min_len == 0:
            kwargs.pop("min_length", None)

    return kwargs


# Constraint kwargs are emitted in this fixed order so generated output is deterministic.
_CONSTRAINT_ORDER = ("pattern", "ge", "le", "min_length", "max_length")


def _constraint_parts(constraints: dict[str, object]) -> list[str]:
    """The ``Field(...)`` constraint kwargs, one per keyword, in the stable order."""
    return [kw for k in _CONSTRAINT_ORDER if k in constraints for kw in _constraint_source(k, constraints[k])]


def _field_parts(
    field: MetaField, *, wire: bool, extra_validators: tuple[MetaData, ...] = ()
) -> tuple[list[str], list[_AsciiPattern]]:
    """Every ``Field(...)`` keyword of a member plus any extra regex patterns beyond the first."""
    constraints = _validator_constraints(field, wire=wire, extra_validators=extra_validators)
    extra_patterns = list(constraints.get("_extra_patterns", ()))  # type: ignore[arg-type]
    parts = _constraint_parts(constraints)
    return ([*parts, "repr=False"] if is_credential_field(field) else parts), extra_patterns


def _extra_pattern_validator_step(
    field_name: str, extra_patterns: list[_AsciiPattern], imports: set[str]
) -> WriteStep:
    """Emit a ``@field_validator`` enforcing additional regex patterns beyond ``Field(pattern=...)``.

    Pydantic v2 merges a field-level ``Field(pattern=...)`` with an ``Annotated[..., Field(pattern=...)]``
    by keeping only one pattern, so additional patterns (e.g. a view-level regex stacked onto a
    field-level regex) are checked explicitly with ``PydanticCustomError("string_pattern_mismatch")``
    so the router maps them to ``invalid_format``.
    """
    imports.add("import re")
    imports.add("from pydantic_core import PydanticCustomError")

    py_name = python_field_name(field_name)

    def write(w: PyWriter) -> None:
        w.blank()
        w.line(f'@field_validator({str_lit(py_name)})')
        w.line("@classmethod")
        w.open(f"def _check_{py_name}_patterns(cls, v: str | None) -> str | None:")
        w.open("if v is not None:")
        for pat in extra_patterns:
            w.open(f"if not re.compile({str_lit(str(pat))}, re.ASCII).search(v):")
            w.line(
                f'raise PydanticCustomError("string_pattern_mismatch", '
                f'"String should match pattern \'{{pattern}}\'", {{"pattern": {str_lit(pat.schema_pattern)}}})'
            )
            w.dedent()
        w.dedent()
        w.line("return v")
        w.dedent()

    return write


def _constraint_source(key: str, value: object) -> list[str]:
    """The keyword argument(s) one constraint becomes."""
    if isinstance(value, _AsciiPattern):
        # json_schema_extra overrides the schema ``pattern`` (the compiled one carries the
        # Python-only ``\\Z`` anchor) with an ECMA-262-valid form for OpenAPI consumers.
        return [
            f"{key}=re.compile({str_lit(str(value))}, re.ASCII)",
            f"json_schema_extra={{{str_lit('pattern')}: {str_lit(value.schema_pattern)}}}",
        ]
    return [f"{key}={py_literal(value)}"]


def py_literal(value: object) -> str:
    """*value* as Python source: strings double-quoted (:func:`str_lit`), lists and dicts
    spelled item by item, anything else by ``repr``."""
    if isinstance(value, str):
        return str_lit(str(value))
    if isinstance(value, list):
        return "[" + ", ".join(py_literal(v) for v in value) + "]"
    if isinstance(value, dict):
        return "{" + ", ".join(f"{py_literal(k)}: {py_literal(v)}" for k, v in value.items()) + "}"
    return repr(value)


def _member(name: str, annotation: Piece, value: Piece | None) -> Piece:
    """A model member: ``name: annotation`` with its ``= value`` when it has one."""
    declaration = (f"{name}: ", annotation)
    return declaration if value is None else (*declaration, " = ", value)


def _optional(type_expr: Piece) -> Piece:
    return (type_expr, " | None")


def _field_call(parts: list[str], default: str | None = None) -> Piece:
    """``Field(default=..., <constraints>)``: one breakable list, so a member too long for the
    line puts each keyword on its own line."""
    return call("Field", parts if default is None else [f"default={default}", *parts])


def _type_expr_for_field(
    field: MetaField,
    imports: set[str],
    config: GenConfig,
    *,
    wire: bool,
    scope: ModuleScope = ModuleScope(),
) -> tuple[Piece, str | None]:
    """The Python annotation for *field* (arrays wrapped in ``list[...]``) plus the
    shared-enum class name when the field resolves to one (used to render an enum
    default). Collects any required imports into *imports*. Shared by the create-model
    and patch-model emitters so both carry byte-identical typing.

    FR-019: a field resolving to a package-level shared enum is typed by the materialized
    standalone class (imported from the shared ``enums`` module) or — when @provided — an
    external module; inline enums keep their ``Literal[...]`` (py_type_for).

    *wire* (#224): in a wire context (create/patch), a ``field.object``/``field.map``
    ``@objectRef`` annotates with the referenced VO's own WIRE model (``<Ref>Create``)
    rather than its read model, so a required-string Pin 1 violation nested inside the
    VO still validates on the wire (api-contract jsonb r10). A VO's own Create lines
    are emitted through this same wire path, so nested-VO-in-VO recurses naturally.

    *wire* is keyword-only and REQUIRED (no default, item 5 of the #224 cleanup)
    — see ``_validator_constraints`` for the rationale."""
    shared = (
        fr019.shared_enum_for_field(field)
        if field.sub_type == fc.FIELD_SUBTYPE_ENUM
        else None
    )
    enum_type_name: str | None = None
    type_expr: Piece
    if shared is not None:
        type_name, enum_import = fr019.enum_type_and_import(shared, config, scope)
        imports.add(enum_import)
        enum_type_name = type_name
        type_expr = f"list[{type_name}]" if field_is_array(field) else type_name
    else:
        pt = py_type_for(field)
        imports.update(pt.imports)
        type_expr = pt.expr
    # ADR-0036/0037 Wave 3 — @stringFormat: email narrows a plain string to a validated
    # email (Pydantic EmailStr, the Python analogue of Zod .email()); hostname stays a
    # plain str with a codegen-owned canonical pattern= (in _validator_constraints).
    if (
        field.sub_type == fc.FIELD_SUBTYPE_STRING
        and field.attrs().get(fc.FIELD_ATTR_STRING_FORMAT) == fc.STRING_FORMAT_EMAIL
    ):
        imports.add("from pydantic import EmailStr")
        type_expr = "list[EmailStr]" if field_is_array(field) else "EmailStr"
    if field.sub_type == fc.FIELD_SUBTYPE_DURATION:
        # `wire.durations: native` leaves Pydantic's own timedelta handling in place, both ways;
        # `iso` holds the field to the ISO-8601 wire rule.
        duration_type: Piece
        if wire_of(field).durations == WIRE_DURATIONS_ISO:
            imports.update(duration_imports(scope))
            duration_type = DURATION_TYPE
        else:
            imports.add("import datetime")
            duration_type = "datetime.timedelta"
        type_expr = ("list[", duration_type, "]") if field_is_array(field) else duration_type
    if field.sub_type in (fc.FIELD_SUBTYPE_OBJECT, fc.FIELD_SUBTYPE_MAP):
        # A field.object (-> VO) and a field.map with @objectRef (-> dict[str, VO]) both
        # reference a value-object; import its model so the emitted annotation resolves.
        # The generated models live flat in one package, under the name the value object
        # emits as (ADR-0056 — collision-qualified, resolved package-local; the same
        # name py_type_for typed the annotation with). #224 — a WIRE context binds the
        # referenced VO's <Ref>Create instead (see docstring above).
        ref_name = object_ref_class_name(field)
        if ref_name is not None:
            target = object_ref_target(field)
            is_prov = target is not None and is_provided_value_object(target)
            use_create = wire and not is_prov
            bound_name = f"{ref_name}Create" if use_create else ref_name
            if target is not None:
                imports.add(scope.import_object(target, "Create" if use_create else ""))
            else:
                imports.add(import_line(scope.sibling(scope.pkg, ref_name), bound_name))
            if wire:
                if field.sub_type == fc.FIELD_SUBTYPE_MAP:
                    type_expr = f"dict[str, {bound_name}]"
                elif field_is_array(field):
                    type_expr = f"list[{bound_name}]"
                else:
                    type_expr = bound_name
    return type_expr, enum_type_name


def origin_guaranteed_non_null(field: MetaField) -> bool:
    """#195 — a field derived by an origin.aggregate ``@agg:any|all|collect`` is
    COALESCE-guaranteed non-null in the synthesized view (any→false, all→true,
    collect→[]), so its read type is non-null even when the field is not ``@required``.
    origin.first is deliberately NOT here — an empty related set selects no row (→ null);
    origin.computed nullability is expression-dependent, so it stays the conservative
    nullable default. Mirrors the TS originGuaranteedNonNull."""
    # ADR-0039 sanctioned own — origin.* never inherits (ADR-0029), so own is correct.
    for child in field.own_children():
        if child.type == TYPE_ORIGIN and child.sub_type == ORIGIN_SUBTYPE_AGGREGATE:
            agg = child.attr(ORIGIN_ATTR_AGG)  # ADR-0039 own — origin attr
            if agg in (AGG_ANY, AGG_ALL, AGG_COLLECT):
                return True
    return False


def _literal_default_expr(field: MetaField, enum_type_name: str | None) -> str:
    """The Python source of a literal @default: the list an array default spells, an enum
    member (Type.MEMBER, UPPER_CASE), or the value's own literal."""
    default_raw = field.attrs().get(fc.FIELD_ATTR_DEFAULT)
    if field_is_array(field):
        return py_literal(array_default(field))
    if enum_type_name is not None:
        return f"{enum_type_name}.{str(default_raw).upper()}"
    return py_literal(default_raw)


def _alias_parts(py_name: str, wire_name: str) -> list[str]:
    """The ``Field(...)`` alias keyword of a member, empty when its JSON name is *py_name*."""
    return [] if py_name == wire_name else [f"alias={str_lit(wire_name)}"]


def _field_line(
    field: MetaField,
    imports: set[str],
    config: GenConfig,
    scope: ModuleScope = ModuleScope(),
) -> tuple[Piece, bool]:
    """Return (member, uses_field). Collects required imports into *imports*."""
    type_expr, enum_type_name = _type_expr_for_field(field, imports, config, wire=False, scope=scope)
    required = field.attrs().get(fc.FIELD_ATTR_REQUIRED) is True
    # A default the database works out (@dbDefault, or a listed old spelling of @default)
    # is filled by the DB — the Python model carries no default for it (the field keeps
    # its required/optional shape). Only literal defaults become Pydantic defaults.
    has_default = has_literal_default(field)

    parts, _extra_patterns = _field_parts(field, wire=False)
    py_name = python_field_name(field.name)
    parts = [*_alias_parts(py_name, json_name_of(field)), *parts]
    uses_field = bool(parts)

    default_expr = _literal_default_expr(field, enum_type_name) if has_default else None

    # #195 — a field derived by an origin.aggregate any|all|collect always COALESCEs
    # to a value (any→false, all→true, collect→[]), so its read type is mandatory
    # non-null exactly like a @required field (no `| None`, no default). origin.first /
    # origin.computed stay the conservative nullable default.
    mandatory = required or origin_guaranteed_non_null(field)
    # A field is Optional only when it is neither mandatory nor carries a @default.
    annotation = type_expr if (mandatory or has_default) else _optional(type_expr)
    value: Piece | None
    if has_default and uses_field:
        value = _field_call(parts, default_expr)
    elif has_default:
        value = default_expr
    elif mandatory and uses_field:
        value = _field_call(parts)
    elif mandatory:
        value = None
    elif uses_field:
        value = _field_call(parts, "None")
    else:
        value = "None"

    return _member(py_name, annotation, value), uses_field


def _primary_identity_field_names(entity: MetaObject) -> list[str]:
    """The field names in the entity's primary identity (``identity.primary @fields``),
    normalized to a list. Empty when there is no primary identity. Mirrors the TS
    ``primaryIdentityFieldNames``."""
    primary = entity.primary_identity()
    if primary is None:
        return []
    # ADR-0039: resolving (identity attr) — an identity.primary may be inherited via extends.
    fields = primary.get_meta_attr(IDENTITY_ATTR_FIELDS)
    if isinstance(fields, (list, tuple)):
        return [str(f) for f in fields]
    if isinstance(fields, str) and fields:
        return [s.strip() for s in fields.split(",") if s.strip()]
    return []


def _auto_gen_pk_field_names(entity: MetaObject) -> set[str]:
    """Primary-key field names that the SERVER generates (``identity.primary
    @generation: increment|uuid``) — excluded from the create-validation shape because
    the caller never supplies them. An ``assigned`` (or ungenerated) PK is NOT excluded
    (the caller provides it). Mirrors the TS ``autoGenPkFieldNames``."""
    primary = entity.primary_identity()
    if primary is None:
        return set()
    # ADR-0039: resolving (identity attr).
    generation = primary.get_meta_attr(IDENTITY_ATTR_GENERATION)
    if generation not in (GENERATION_INCREMENT, GENERATION_UUID):
        return set()
    return set(_primary_identity_field_names(entity))


def _assigned_pk_field_names(entity: MetaObject) -> set[str]:
    """Primary-key field names the CALLER must supply on create: an ASSIGNED primary key
    — a natural key or an externally-issued id, i.e. an ``identity.primary`` carrying no
    ``@generation`` (or an explicit ``assigned``).

    These are create-REQUIRED regardless of ``@required``: nothing else can produce the
    value, so a create body omitting one can only fail at the database. Excludes the
    ``increment|uuid`` keys, which ``_auto_gen_pk_field_names`` already drops from the
    create shape entirely. A PK carrying a ``@default`` stays optional (the column has
    that default) — handled at the call site, which knows the field.

    Mirrors the TS ``assignedPkFieldNames``; gated cross-port by the
    ``assigned-pk-missing`` case in ``fixtures/validation-conformance``."""
    auto_gen = _auto_gen_pk_field_names(entity)
    return {n for n in _primary_identity_field_names(entity) if n not in auto_gen}


# --- Cross-field validators on the full record (create) model ----------------
# Mirrors migrate-ts ``crossFieldCheck`` / ``renderEquals``: null-safe, SQL-CHECK-like
# (None is SQL NULL; "" is NOT null). Enforced on the Create model only: a Patch body
# cannot see the merged row, so the DB CHECK stays the enforcement point there.
_COMPARISON_PY_OP = {"gt": ">", "gte": ">=", "lt": "<", "lte": "<=", "ne": "!=", "eq": "=="}
_INT_SUBTYPES = (fc.FIELD_SUBTYPE_INT, fc.FIELD_SUBTYPE_LONG)
_FLOAT_SUBTYPES = (fc.FIELD_SUBTYPE_DOUBLE, fc.FIELD_SUBTYPE_FLOAT)
_DECIMAL_SUBTYPES = (fc.FIELD_SUBTYPE_DECIMAL, fc.FIELD_SUBTYPE_CURRENCY)
_NUMERIC_CROSS = _INT_SUBTYPES + _FLOAT_SUBTYPES + _DECIMAL_SUBTYPES
_ORDERED_CROSS = (
    fc.FIELD_SUBTYPE_STRING, fc.FIELD_SUBTYPE_DATE, fc.FIELD_SUBTYPE_TIME, fc.FIELD_SUBTYPE_TIMESTAMP,
    fc.FIELD_SUBTYPE_DURATION,
)
# Subtypes whose values test only equality: compared with ``==``, never ordered (a uri or an
# inet value need not order, and ordering one raises TypeError).
_EQUALITY_ONLY_CROSS = (
    fc.FIELD_SUBTYPE_BOOLEAN, fc.FIELD_SUBTYPE_ENUM,
    fc.FIELD_SUBTYPE_UUID, fc.FIELD_SUBTYPE_URI, fc.FIELD_SUBTYPE_INET,
)


def _comparable(left: MetaField, right: MetaField, op: str) -> bool:
    """Whether a comparison between these two fields has a sound meaning, as in every port: numerics
    compare with each other, strings, temporals and durations only with their own subtype and @localTime flag (a
    date has no ordering against a timestamp, nor an aware datetime against a naive one, and Python
    raises TypeError on both), and boolean, enum, uuid, uri
    and inet fields only test equality. Anything else is skipped, never rejected."""
    a, b = left.sub_type, right.sub_type
    if a in _NUMERIC_CROSS and b in _NUMERIC_CROSS:
        return True
    if a != b:
        return False
    if (left.get_meta_attr(dbc.FIELD_ATTR_LOCAL_TIME) is True) != (
        right.get_meta_attr(dbc.FIELD_ATTR_LOCAL_TIME) is True
    ):
        return False
    if a in _ORDERED_CROSS:
        return True
    return op in ("eq", "ne") and a in _EQUALITY_ONLY_CROSS
_CROSS_FIELD_SUBTYPES = (
    vc.VALIDATOR_SUBTYPE_COMPARISON,
    vc.VALIDATOR_SUBTYPE_REQUIRED_WHEN,
    vc.VALIDATOR_SUBTYPE_PRESENT_IFF,
    vc.VALIDATOR_SUBTYPE_AT_LEAST_ONE,
    vc.VALIDATOR_SUBTYPE_EXACTLY_ONE,
)
_NUMERIC_LITERAL = re.compile(r"^-?\d+(\.\d+)?$")


def _equals_literal(raw: object, when_field: MetaField, imports: set[str]) -> str:
    """Python source for an ``@equals`` gating literal, typed by the gating field's
    subtype (boolean -> True/False, numeric -> number, else string). Mirrors
    ``renderEquals``."""
    text = str(raw)
    sub = when_field.sub_type
    if sub == fc.FIELD_SUBTYPE_BOOLEAN:
        return "True" if text in ("true", "1", "TRUE") else "False"
    if sub in _INT_SUBTYPES and _NUMERIC_LITERAL.match(text):
        return str(int(float(text))) if "." not in text else repr(float(text))
    if sub in _FLOAT_SUBTYPES and _NUMERIC_LITERAL.match(text):
        return repr(float(text))
    if sub in _DECIMAL_SUBTYPES and _NUMERIC_LITERAL.match(text):
        imports.add("from decimal import Decimal")
        return f"Decimal({str_lit(text)})"
    return str_lit(text)


# --- @condition: a rule is checked only where its condition is TRUE -----------
# The CHECK is ``NOT (condition) OR (rule)``, so a condition that is FALSE or NULL (SQL
# three-valued logic) lets the record through. The condition is generated as a small Python
# expression of type ``bool | None`` (``None`` is SQL NULL); the helpers below are declared
# inside the generated method, so the generated model imports nothing from MetaObjects.
#: A piece of the generated model written straight onto the writer.
WriteStep = Callable[[PyWriter], None]


def _write_helper_cmp(w: PyWriter) -> None:
    w.text("""
        def _cmp(a: object, b: object) -> int | None:
            if a is None or b is None:
                return None
            try:
                return (a > b) - (a < b)  # type: ignore[operator]
            except TypeError:
                return None
    """)


def _write_helper_tri(w: PyWriter) -> None:
    w.text("""
        def _all(*v: bool | None) -> bool | None:
            return False if False in v else None if None in v else True

        def _any(*v: bool | None) -> bool | None:
            return True if True in v else None if None in v else False

        def _not(v: bool | None) -> bool | None:
            return None if v is None else not v
    """)


_HELPER_CMP: WriteStep = _write_helper_cmp
_HELPER_TRI: WriteStep = _write_helper_tri
_CONDITION_HELPERS = (_HELPER_CMP, _HELPER_TRI)
_NUMERIC_SUBTYPES = (*_INT_SUBTYPES, *_FLOAT_SUBTYPES, *_DECIMAL_SUBTYPES)
EXPR_OP_IS_NULL, EXPR_OP_AND, EXPR_OP_OR = "isNull", "and", "or"
_COMPARE_NUMBER, _COMPARE_DURATION, _COMPARE_PLAIN = "number", "duration", "plain"
_TEMPORAL_PARSERS = {
    fc.FIELD_SUBTYPE_DATE: "datetime.date.fromisoformat",
    fc.FIELD_SUBTYPE_TIME: "datetime.time.fromisoformat",
    fc.FIELD_SUBTYPE_TIMESTAMP: "datetime.datetime.fromisoformat",
}


def _compare_kind(field: MetaField | None) -> str:
    if field is None:
        return _COMPARE_PLAIN
    if field.sub_type in _NUMERIC_SUBTYPES:
        return _COMPARE_NUMBER
    if field.sub_type == fc.FIELD_SUBTYPE_DURATION:
        return _COMPARE_DURATION
    return _COMPARE_PLAIN


_DURATION_LITERAL = re.compile(
    r"^([-+])?P(?!$)(?:(\d+)W)?(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(?:\.(\d+))?S)?)?$",
    re.ASCII,
)


def _duration_micros(text: str) -> int | None:
    """An ISO-8601 duration literal (weeks, days, hours, minutes, seconds; the accepted wire
    form) as microseconds, or ``None`` when it is not one."""
    m = _DURATION_LITERAL.match(text)
    if m is None:
        return None
    sign, w, d, h, mi, sec, frac = m.groups()
    hours = (int(w or 0) * 7 + int(d or 0)) * 24 + int(h or 0)
    micros = ((hours * 60 + int(mi or 0)) * 60 + int(sec or 0)) * 1_000_000 + int((frac or "").ljust(6, "0")[:6] or 0)
    return -micros if sign == "-" else micros


class _ConditionBuilder:
    """Lowers an ``@condition`` expression to a ``bool | None`` Python expression over the
    model's fields; ``None`` from a method means a field is not in the model (skip the rule)."""

    def __init__(self, by_name: dict[str, MetaField], imports: set[str]) -> None:
        self.by_name = by_name
        self.imports = imports
        self.helpers: set[WriteStep] = set()

    def _node_field(self, node: object) -> MetaField | None:
        if not isinstance(node, dict):
            return None
        name = node.get("field")
        if isinstance(name, str):
            return self.by_name.get(name)
        args = node.get("args")
        if node.get("fn") == EXPR_FN_COALESCE and isinstance(args, list):
            for a in args:
                f = self._node_field(a)
                if f is not None:
                    return f
        return None

    def _node_fields(self, node: object) -> list[MetaField]:
        """Every field a value node reads: the field itself, or each field among a coalesce's arguments."""
        if not isinstance(node, dict):
            return []
        name = node.get("field")
        if isinstance(name, str):
            f = self.by_name.get(name)
            return [] if f is None else [f]
        args = node.get("args")
        if node.get("fn") == EXPR_FN_COALESCE and isinstance(args, list):
            return [f for a in args for f in self._node_fields(a)]
        return []

    def _pairs_comparable(self, left: object, right: object, op: str) -> bool:
        """A comparison inside a condition follows the validator rule: every pair of fields it
        reads must be comparable, or the whole rule is left to the database."""
        fields = self._node_fields(left) + self._node_fields(right)
        return all(_comparable(a, b, op) for i, a in enumerate(fields) for b in fields[i + 1:])

    def _literal(self, value: object, kind: str, field: MetaField | None) -> str | None:
        if kind == _COMPARE_DURATION and isinstance(value, str):
            micros = _duration_micros(value)
            if micros is None:
                return None
            self.imports.add("import datetime")
            return f"datetime.timedelta(microseconds={micros})"
        if kind == _COMPARE_PLAIN and isinstance(value, str) and field is not None:
            parser = _TEMPORAL_PARSERS.get(field.sub_type)
            if parser is not None:
                self.imports.add("import datetime")
                return f"{parser}({str_lit(value)})"
        return py_literal(value)

    def value(self, node: object, kind: str, ref: MetaField | None) -> str | None:
        if not isinstance(node, dict):
            return None
        name = node.get("field")
        if isinstance(name, str):
            return f"self.{python_field_name(name)}" if name in self.by_name else None
        if "value" in node:
            return self._literal(node["value"], kind, ref)
        args = node.get("args")
        if node.get("fn") == EXPR_FN_COALESCE and isinstance(args, list):
            parts = [self.value(a, kind, ref) for a in args]
            if any(p is None for p in parts):
                return None
            return f"next((x for x in ({', '.join(parts)},) if x is not None), None)"  # type: ignore[arg-type]
        return None

    def condition(self, node: object) -> str | None:
        if not isinstance(node, dict):
            return None
        op = node.get("op")
        if isinstance(op, str) and op in _COMPARISON_PY_OP:
            if not self._pairs_comparable(node.get("left"), node.get("right"), op):
                return None
            ref = self._node_field(node.get("left")) or self._node_field(node.get("right"))
            kind = _compare_kind(ref)
            left = self.value(node.get("left"), kind, ref)
            right = self.value(node.get("right"), kind, ref)
            if left is None or right is None:
                return None
            if ref is not None and ref.sub_type in _EQUALITY_ONLY_CROSS:
                return (
                    f"(lambda a, b: None if a is None or b is None else a {_COMPARISON_PY_OP[op]} b)"
                    f"({left}, {right})"
                )
            self.helpers.add(_HELPER_CMP)
            return f"(lambda c: None if c is None else c {_COMPARISON_PY_OP[op]} 0)(_cmp({left}, {right}))"
        if op in (EXPR_OP_IS_NULL, EXPR_OP_IS_NOT_NULL):
            arg = self.value(node.get("arg"), _COMPARE_PLAIN, None)
            if arg is None:
                return None
            return f"({arg} is {'' if op == EXPR_OP_IS_NULL else 'not '}None)"
        if op == EXPR_OP_NOT:
            arg = self.condition(node.get("arg"))
            if arg is None:
                return None
            self.helpers.add(_HELPER_TRI)
            return f"_not({arg})"
        args = node.get("args")
        if op in (EXPR_OP_AND, EXPR_OP_OR) and isinstance(args, list):
            parts = [self.condition(a) for a in args]
            if any(p is None for p in parts):
                return None
            self.helpers.add(_HELPER_TRI)
            return f"{'_all' if op == EXPR_OP_AND else '_any'}({', '.join(parts)})"  # type: ignore[arg-type]
        return None


def _raise_if(condition: str, label: str) -> WriteStep:
    """``if <condition>: raise ValueError(<label>)``."""

    def write(w: PyWriter) -> None:
        w.open(f"if {condition}:")
        w.line(f"raise ValueError({label})")
        w.dedent()

    return write


def _ordered_check(left: str, right: str, op: str, label: str) -> WriteStep:
    """A comparison validator: both sides present, then ordered (a TypeError counts as not)."""

    left_attr = python_field_name(left)
    right_attr = python_field_name(right)

    def write(w: PyWriter) -> None:
        w.open(f"if self.{left_attr} is not None and self.{right_attr} is not None:")
        w.open("try:")
        w.line(f"_ordered = self.{left_attr} {op} self.{right_attr}")
        w.dedent()
        w.open("except TypeError:")
        w.line("_ordered = False")
        w.dedent()
        _raise_if("not _ordered", label)(w)
        w.dedent()

    return write


def _cross_field_rules_method(
    entity: MetaObject,
    model_name: str,
    model_fields: set[str],
    imports: set[str],
    *,
    function_name: str | None = None,
) -> WriteStep | None:
    """A ``model_validator(mode="after")`` enforcing the entity's cross-field validators
    over the fields the model actually carries; ``None`` when none apply. A validator whose
    referenced field is missing from the model is skipped silently (as the DB CHECK is).
    With *function_name*, the same rules are a module function over a ``@provided`` value."""
    by_name = {
        f.name: f
        for f in entity.fields()
        if f.name in model_fields or python_field_name(f.name) in model_fields
    }
    checks: list[WriteStep] = []
    builder = _ConditionBuilder(by_name, imports)

    def guarded(v: MetaData, block: WriteStep) -> None:
        """Add a rule's block, checked only where its ``@condition`` is TRUE (three-valued)."""
        condition = v.get_meta_attr(vc.VALIDATOR_ATTR_CONDITION)
        if condition is None:
            checks.append(block)
            return
        guard = builder.condition(condition)
        if guard is None:
            # Left to the database: undo the imports and helpers this rule asked for, so a
            # dropped rule leaves nothing unused in the generated module.
            imports.intersection_update(kept[0])
            builder.helpers.intersection_update(kept[1])
            return

        def write(w: PyWriter) -> None:
            w.open(f"if {guard} is True:")
            block(w)
            w.dedent()

        checks.append(write)

    for v in entity.children():
        if v.type != TYPE_VALIDATOR or v.sub_type not in _CROSS_FIELD_SUBTYPES:
            continue
        kept = (set(imports), set(builder.helpers))  # what the rules kept so far need

        # ADR-0039: resolving read — a cross-field validator's attrs may be inherited.
        def attr(name: str, node: MetaData = v) -> object:
            return node.get_meta_attr(name)

        label = str_lit(v.name)
        if v.sub_type == vc.VALIDATOR_SUBTYPE_COMPARISON:
            left, right = attr(vc.VALIDATOR_ATTR_LEFT), attr(vc.VALIDATOR_ATTR_RIGHT)
            op = _COMPARISON_PY_OP.get(str(attr(vc.VALIDATOR_ATTR_OP)))
            if left not in by_name or right not in by_name or op is None:
                continue
            if field_is_array(by_name[str(left)]) or field_is_array(by_name[str(right)]):
                continue
            if not _comparable(by_name[str(left)], by_name[str(right)], str(attr(vc.VALIDATOR_ATTR_OP))):
                continue
            guarded(v, _ordered_check(str(left), str(right), op, label))
        elif v.sub_type in (vc.VALIDATOR_SUBTYPE_REQUIRED_WHEN, vc.VALIDATOR_SUBTYPE_PRESENT_IFF):
            target, when = attr(vc.VALIDATOR_ATTR_FIELD), attr(vc.VALIDATOR_ATTR_WHEN)
            if target not in by_name or when not in by_name or field_is_array(by_name[str(when)]):
                continue
            lit = _equals_literal(attr(vc.VALIDATOR_ATTR_EQUALS), by_name[str(when)], imports)
            cmp_op = "is" if lit in ("True", "False") else "=="
            when_attr = python_field_name(str(when))
            target_attr = python_field_name(str(target))
            gate = f"(self.{when_attr} is not None and self.{when_attr} {cmp_op} {lit})"
            if v.sub_type == vc.VALIDATOR_SUBTYPE_REQUIRED_WHEN:
                guarded(v, _raise_if(f"{gate} and self.{target_attr} is None", label))
            else:
                guarded(v, _raise_if(f"(self.{target_attr} is not None) != {gate}", label))
        else:
            raw = attr(vc.VALIDATOR_ATTR_FIELDS)
            names = list(raw) if isinstance(raw, (list, tuple)) else ([raw] if isinstance(raw, str) else [])
            if not names or any(n not in by_name for n in names):
                continue
            if v.sub_type == vc.VALIDATOR_SUBTYPE_EXACTLY_ONE:
                present = ", ".join(f"self.{python_field_name(n)}" for n in names)
                guarded(v, _raise_if(f"sum(x is not None for x in ({present},)) != 1", label))
            else:
                guarded(v, _raise_if(" and ".join(f"self.{python_field_name(n)} is None" for n in names), label))
    if not checks:
        return None
    # Declared in a fixed order, so the output does not depend on which rule needed one first.
    helpers = [h for h in _CONDITION_HELPERS if h in builder.helpers]

    def write(w: PyWriter) -> None:
        if function_name is None:
            w.blank()
            w.line('@model_validator(mode="after")')
            w.open(f"def _cross_field_rules(self) -> {model_name}:")
        else:
            w.open(f"def {function_name}(self: Any) -> {model_name}:")
        for helper in helpers:
            helper(w)
            w.blank()
        for check in checks:
            check(w)
        w.line("return self")
        w.dedent()

    return write


def _create_field_line(
    field: MetaField,
    imports: set[str],
    config: GenConfig,
    *,
    force_required: bool = False,
    scope: ModuleScope = ModuleScope(),
    extra_validators: tuple[MetaData, ...] = (),
    extra_steps: list[WriteStep] | None = None,
) -> tuple[Piece, bool]:
    """A CREATE-model member (FR-036): keyed by the WIRE name (``field.name``) and
    carrying the WIRE-TIER per-field constraints (#224 — includes FR-036 Pin 1
    non-empty-string; the read model does NOT carry Pin 1). A ``@required`` field
    that is SERVER-FILLED — it has a ``@default`` or a ``@dbDefault`` (a SQL
    expression the database works out), or an ``@autoSet`` — is
    emitted OPTIONAL, because the DB / trigger provides it and a POST that omits it must
    not 400 (mirrors the TS InsertSchema ``fieldWillBeOptional``). A literal ``@default``
    is preserved as the Python default; a ``@dbDefault`` / ``@autoSet`` carries
    no Python default (the server fills it). Also used, unchanged, to emit an
    ``object.value``'s own ``<Name>Create`` wire model (#224) — the PK/TPH/derived-field
    guards in the caller no-op for a VO carrying none of those. Returns (member,
    uses_field)."""
    type_expr, enum_type_name = _type_expr_for_field(field, imports, config, wire=True, scope=scope)
    required_by_view = any(
        v.type == TYPE_VALIDATOR and v.sub_type == vc.VALIDATOR_SUBTYPE_REQUIRED
        for v in extra_validators
    )
    required = field.attrs().get(fc.FIELD_ATTR_REQUIRED) is True or required_by_view
    literal_default = has_literal_default(field)
    auto_set = field.attrs().get(fc.FIELD_ATTR_AUTO_SET)
    is_auto_set = auto_set in (fc.AUTO_SET_ON_CREATE, fc.AUTO_SET_ON_UPDATE)
    # A field is required in the CREATE shape only when @required AND not server-filled:
    # a @default, a @dbDefault or an @autoSet means the DB fills it, so the wire
    # body may omit it (the FR-036 #1 regression fix).
    server_filled = has_starting_value(field) or is_auto_set
    # An assigned PK is create-REQUIRED whatever @required says (see
    # _assigned_pk_field_names) — unless it is server-filled by a default.
    create_required = (required or force_required) and not server_filled

    parts, extra_patterns = _field_parts(field, wire=True, extra_validators=extra_validators)
    if extra_patterns and extra_steps is not None:
        extra_steps.append(_extra_pattern_validator_step(field.name, extra_patterns, imports))
    py_name = python_field_name(field.name)
    parts = [*_alias_parts(py_name, json_name_of(field)), *parts]
    uses_field = bool(parts)

    if literal_default:
        # Preserve the literal @default exactly as the read model does — the caller may
        # omit the field and the model fills the default.
        default_expr = _literal_default_expr(field, enum_type_name)
        annotation = type_expr
        value: Piece | None = _field_call(parts, default_expr) if uses_field else default_expr
    elif create_required:
        annotation = type_expr
        value = _field_call(parts) if uses_field else None
    else:
        annotation = _optional(type_expr)
        value = _field_call(parts, "None") if uses_field else "None"

    return _member(py_name, annotation, value), uses_field


def _patch_field_line(
    field: MetaField,
    imports: set[str],
    config: GenConfig,
    scope: ModuleScope = ModuleScope(),
    extra_validators: tuple[MetaData, ...] = (),
    extra_steps: list[WriteStep] | None = None,
) -> tuple[Piece, bool]:
    """A PATCH-model member: the field is made Optional (default ``None``) yet
    carries the SAME wire-tier per-field constraints as the create model (#224), so a
    present, non-null value is validated with the create rules (FR-036) while an
    absent field is left untouched. A ``@default`` is never emitted (a patch does not
    default a column). Returns (member, uses_field)."""
    type_expr, _enum = _type_expr_for_field(field, imports, config, wire=True, scope=scope)
    parts, extra_patterns = _field_parts(field, wire=True, extra_validators=extra_validators)
    if extra_patterns and extra_steps is not None:
        extra_steps.append(_extra_pattern_validator_step(field.name, extra_patterns, imports))
    py_name = python_field_name(field.name)
    parts = [*_alias_parts(py_name, json_name_of(field)), *parts]
    if parts:
        return _member(py_name, _optional(type_expr), _field_call(parts, "None")), True
    return _member(py_name, _optional(type_expr), "None"), False


def _discriminator_member(name: str, value: str, wire_name: str | None) -> tuple[str, bool]:
    """FR-017 TPH: a subtype's discriminator pinned to its own value. Returns (line, uses_field)."""
    py_name = python_field_name(name)
    alias = wire_name if wire_name is not None else name
    if py_name != alias:
        parts = ", ".join(_alias_parts(py_name, alias))
        return f'{py_name}: Literal["{value}"] = Field(default="{value}", {parts})', True
    return f'{name}: Literal["{value}"] = "{value}"', False


def _effective_fqn(entity: MetaObject) -> str:
    """`package::name` via the canonical :meth:`MetaData.resolution_key` — own
    package, else the file-default package (captured at parse), else the nearest
    ancestor's. The ``file_default_package`` step is load-bearing after a multi-file
    merge: every node hangs under one package-less merged root, so the ancestor walk
    alone would fold each object onto the alphabetically-first file's package."""
    return entity.resolution_key()


def module_scope(entity: MetaObject, config: GenConfig) -> ModuleScope:
    """Where *entity*'s model module lives (its metadata package under the run's output
    layout), which every import it emits is relative to."""
    return ModuleScope(config.output_layout, pkg_of(entity), config=config)


def model_imports(entity: MetaObject, object_index: dict[str, MetaObject]) -> list[MetaObject]:
    """The objects whose model modules *entity*'s own model module imports: its ``extends``
    base, the value object each ``field.object`` / ``field.map`` ``@objectRef`` binds, and its
    M:N targets, plus the concrete subtypes of a discriminator base (its router imports their
    ``Create`` / ``Patch`` models). The same sources :meth:`EntityModelGenerator.render_entity_model`
    collects imports from."""
    found: list[MetaObject] = []
    plan = tph_plan_for(entity, object_index)
    if plan is not None:
        found.extend(sub.entity for sub in plan.subtypes)
    sup_is_provided = entity.super_data is not None and is_provided_value_object(entity.super_data)
    if entity.super_data is not None and not sup_is_provided:
        found.append(entity.super_data)
    # ADR-0039 SANCTIONED OWN — the model declares only its own fields when it subclasses a
    # generated base; when its super is a @provided value object it emits all effective fields.
    fields_iter = entity.fields() if sup_is_provided else entity.own_fields()
    for f in fields_iter:
        if f.sub_type in (fc.FIELD_SUBTYPE_OBJECT, fc.FIELD_SUBTYPE_MAP):
            target = object_ref_target(f)
            if target is not None and not is_provided_value_object(target):
                found.append(target)
    for d in resolve_m2m_descriptors(entity, object_index):
        target = object_index.get(f"{d.target_package}::{d.target_entity}")
        if target is not None:
            found.append(target)
    return found


def model_import_closure(entity: MetaObject, objects: list[MetaObject]) -> list[MetaObject]:
    """*entity* and every object whose model module its model module imports, directly or
    through another model module it imports."""
    index = build_object_index(objects)
    seen: dict[int, MetaObject] = {}
    pending = [entity]
    while pending:
        current = pending.pop()
        if id(current) in seen:
            continue
        seen[id(current)] = current
        pending.extend(model_imports(current, index))
    return list(seen.values())


def _inline_enum_members(values: list[str]) -> dict[str, str]:
    """Member name to wire value: UPPER_CASE, as in the shared ``enums.py``. An inline enum has
    always generated, so values that only differ by case keep their own spelling here rather
    than failing the run."""
    folded = [v.upper() for v in values]
    names = folded if len(set(folded)) == len(values) else values
    # Python reserves `_X_` and `__X` in an enum body, and a keyword is no member name.
    return {
        f"VALUE{n}" if n.startswith("_") else f"{n}_" if keyword.iskeyword(n) else n: v
        for n, v in zip(names, values)
    }


def _write_enum_class(w: PyWriter, name: str, members: dict[str, str]) -> None:
    """One str-enum: UPPER_CASE member names over the wire values, so ``Name("paid")`` and
    ``member == "paid"`` both work."""
    w.open(f"class {name}(str, Enum):")
    for member, value in members.items():
        w.line(f'{member} = "{value}"')
    w.dedent()
    w.gap()


def _holds(obj: MetaObject, key: str, seen: set[str]) -> bool:
    """True iff *obj* is the type *key*, or holds it at any depth."""
    if obj.resolution_key() == key:
        return True
    seen.add(obj.resolution_key())
    return any(
        target is not None and target.resolution_key() not in seen and _holds(target, key, seen)
        for target in map(nested_target, obj.fields())
    )


def _looping_imports(entity: MetaObject, scope: ModuleScope) -> tuple[set[str], set[str]]:
    """The imports of *entity*'s module that lead back to it: those of itself, then those of
    the value objects that hold it."""
    own: set[str] = set()
    others: set[str] = set()
    for target in map(nested_target, entity.fields()):
        if target is None or not _holds(target, entity.resolution_key(), set()):
            continue
        statements = {scope.import_object(target, suffix) for suffix in ("", "Create")}
        (own if target.resolution_key() == entity.resolution_key() else others).update(statements)
    return own, others


class EntityModelGenerator:
    """``object.*`` → a Pydantic v2 model module per object.

    EXTENSION SEAM (open-for-extension). Adopters subclass this and override one of
    the protected ``_emit_*`` hooks (or ``render_entity_model``) to customize the
    emitted model without forking the generator. The factory ``entity_model()`` and
    the module-level ``render_entity_model()`` both delegate to a default instance,
    so subclassing changes nothing for the default suite (output stays byte-identical).

    Override points (in emission order):

    * ``_emit_class_header(entity, base_class)`` — the ``class <Name>(<Base>):`` line.
    * ``_emit_field_lines(entity, imports)`` — the body members (scalars + M:N
      collections); collect any extra imports into the ``imports`` set.
    * ``_emit_create_lines`` / ``_emit_cross_field_rules`` / ``_emit_patch_lines`` — the
      ``<Name>Create`` and ``<Name>Patch`` wire models.
    * ``_write_model(w, header, doc, members, extra)`` — one class onto the writer.
    * ``render_entity_model(entity, object_index)`` — the whole module (last resort).

    A member is a writer piece (:mod:`metaobjects.codegen.writer`) WITHOUT indentation —
    ``"name: int | None = None"``, or a tuple whose ``Field(...)`` call is a breakable list —
    and the writer lays it out (ADR-0063). The module is written by
    :class:`~metaobjects.codegen.writer.PyWriter`; no formatter runs over it.
    """

    name = "entity-model"

    def _emit_class_header(self, entity: MetaObject, base_class: str) -> str:
        """The ``class <Name>(<Base>):`` declaration line. ``<Name>`` is the object's
        emitted model name (``model_class_name`` — a value object's may be
        collision-qualified). Override to inject a decorator, a metaclass, or an
        alternate base. A header of several lines (a decorator above the class) is written
        line by line; its last line opens the class body."""
        return f"class {entity.name}({base_class}):"

    def _emit_field_lines(
        self,
        entity: MetaObject,
        imports: set[str],
        object_index: dict[str, MetaObject] | None,
        config: GenConfig | None = None,
    ) -> tuple[list[Piece], bool]:
        """The model body: one member per own field, then M:N nested collections when
        *object_index* is supplied. Returns ``(lines, uses_field)`` where
        ``uses_field`` is True iff any line used a pydantic ``Field(...)`` (so the
        caller knows to import ``Field``). Required imports are collected into
        *imports*. *config* carries the FR-019 @provided-enum resolution AND the
        column-naming strategy the M:N descriptor below is resolved with — the same
        ``GenConfig`` the ``names`` generator reads, so the two can't disagree about a
        column name within one run. Override to add/transform body lines."""
        cfg = config if config is not None else GenConfig(out_dir="")
        scope = module_scope(entity, cfg)
        uses_field = False
        lines: list[Piece] = []
        # ADR-0039 SANCTIONED OWN — codegen subclass-emit: the generated model
        # `extends` its generated base, so only OWN fields are emitted here (the base
        # class already declares inherited ones). When the super is a @provided value
        # object (e.g. DiscountedMoney extends @provided Money), the generated model
        # subclasses BaseModel directly and emits all effective fields so it works even
        # when the hand-written parent is a plain @dataclass rather than a BaseModel.
        sup_is_provided = entity.super_data is not None and is_provided_value_object(
            entity.super_data
        )
        fields_iter = entity.fields() if sup_is_provided else entity.own_fields()
        for f in fields_iter:
            line, used = _field_line(f, imports, cfg, scope)
            uses_field = uses_field or used
            lines.append(line)

        # M:N nested collections (FR-018). Element type is the target entity; a
        # self-join element type is a forward-ref string so the model can name itself.
        # Nothing here reads the descriptor's physical-name fields (only
        # `.target_entity` / `.relation_name`), but `cfg.column_naming` is already in
        # scope, so there is no reason for this call to resolve them under a
        # different strategy than the rest of the run.
        if object_index is not None:
            for d in resolve_m2m_descriptors(entity, object_index, cfg.column_naming):
                if d.target_entity == entity.name and d.target_package == pkg_of(entity):
                    element = f'"{entity.name}"'
                else:
                    element = d.target_local_name
                    imports.add(
                        scope.import_named(d.target_package, d.target_entity, d.target_local_name)
                    )
                # default_factory, not `= []`: a class-level list literal is one shared object
                # as far as a linter or a reader can tell (pydantic copies it, a dataclass-style
                # reader would not).
                lines.append(f"{d.relation_name}: list[{element}] = Field(default_factory=list)")
                uses_field = True
        return lines, uses_field

    def _emit_create_lines(
        self,
        entity: MetaObject,
        imports: set[str],
        config: GenConfig | None = None,
    ) -> tuple[list[Piece], bool]:
        """The ``<Name>Create`` body — the CREATE-validation shape the generated router
        validates a POST body against (FR-036). Restates every EFFECTIVE field (own +
        inherited via ``extends``) EXCEPT the ones the server owns: an auto-generated PK
        (``identity.primary @generation``; FR-036 #2) and any ``@readOnly`` field
        (FR-013) are omitted, and a ``@required`` server-filled field (``@default`` /
        ``@autoSet``; FR-036 #1) is made optional. Keyed by the wire name; a TPH
        subtype's discriminator is pinned to its ``Literal`` value (the route injects it
        from the URL, so it stays optional with a default). M:N navigations are omitted
        (a create body targets columns, not relations). Also used, unchanged, to emit an
        ``object.value``'s own wire model (#224) — a VO has no PK/TPH/derived fields, so
        those guards simply no-op. Returns ``(lines, uses_field)``. Override to
        add/transform create-model lines."""
        cfg = config if config is not None else GenConfig(out_dir="")
        scope = module_scope(entity, cfg)
        create_group = resolve_write_group(entity, "create")
        check_create_group_required_fields(entity, create_group)
        auto_gen_pk = _auto_gen_pk_field_names(entity)
        assigned_pk = _assigned_pk_field_names(entity)
        binding = tph_subtype_binding(entity)
        disc_field = binding[0] if binding is not None else None
        uses_field = False
        lines: list[Piece] = []
        self._create_extra_steps: list[WriteStep] = []
        # RESOLVING (fields()): the flat Create model subclasses BaseModel (not the entity
        # base), so it restates inherited fields too — unlike the read model's own_fields
        # subclass-emit.
        for f in entity.fields():
            if disc_field is not None and f.name == disc_field:
                continue  # pinned below (prepended), never as a normal field line
            if f.name in auto_gen_pk:
                continue  # FR-036 #2 — a server-generated PK is never in the create body
            if is_read_only_mutability(f):
                continue  # FR-037 R1 — readOnly is DB/owner-written, not create input.
                # writeOnce is deliberately NOT skipped: settable exactly once is the mode.
            if f.is_derived():
                continue  # FR-024 §7 (#214) — a derived (origin.*) field is view-computed, not create input
            if create_group.allowed_fields is not None and f.name not in create_group.allowed_fields:
                continue
            line, used = _create_field_line(
                f,
                imports,
                cfg,
                force_required=f.name in assigned_pk,
                scope=scope,
                extra_validators=create_group.view_validators_by_field.get(f.name, ()),
                extra_steps=self._create_extra_steps,
            )
            uses_field = uses_field or used
            lines.append(line)
        # FR-017 TPH: pin the inherited discriminator to this subtype's value (with a
        # default so the URL-injected create body may omit it) — mirrors the read model.
        if binding is not None:
            disc_name, disc_value = binding
            disc_f = next((f for f in entity.fields() if f.name == disc_name), None)
            disc_line, disc_uses_field = _discriminator_member(
                disc_name,
                disc_value,
                json_name_of(disc_f) if disc_f is not None else None,
            )
            lines = [disc_line, *lines]
            uses_field = uses_field or disc_uses_field
            imports.add("from typing import Literal")
        return lines, uses_field

    def _emit_cross_field_rules(
        self, entity: MetaObject, create_lines: list[Piece], imports: set[str]
    ) -> WriteStep | None:
        """The ``<Name>Create`` cross-field ``model_validator`` (comparison / requiredWhen /
        presentIff / atLeastOne / exactlyOne, each optionally under an ``@condition``), keyed by
        the field lines the create model carries.
        Create only: a Patch body cannot see the merged row. ``None`` when no rule applies.
        Override to customize."""
        carried = {m.group(1) for line in create_lines if (m := re.match(r"(\w+):", flat(line)))}
        return _cross_field_rules_method(entity, f"{entity.name}Create", carried, imports)

    def _emit_patch_lines(
        self,
        entity: MetaObject,
        imports: set[str],
        config: GenConfig | None = None,
    ) -> tuple[list[Piece], bool]:
        """The ``<Name>Patch`` body: every EFFECTIVE field (own + inherited via
        ``extends``) made Optional while retaining its create-model constraints, so the
        generated PATCH handler can validate present, non-null values without
        bean-validating absent ones (FR-036). The primary-key field(s) are excluded
        (route-authoritative; FR-036 #4) and M:N navigations are omitted (a patch
        targets columns, not relations). Returns ``(lines, uses_field)``. Override to
        add/transform patch-model lines."""
        cfg = config if config is not None else GenConfig(out_dir="")
        scope = module_scope(entity, cfg)
        update_group = resolve_write_group(entity, "update")
        pk_fields = set(_primary_identity_field_names(entity))
        uses_field = False
        lines: list[Piece] = []
        self._patch_extra_steps: list[WriteStep] = []
        # RESOLVING (fields()): the flat Patch model is self-contained (subclasses
        # BaseModel, not the entity base), so it restates inherited fields too.
        for f in entity.fields():
            if f.name in pk_fields:
                continue  # FR-036 #4 — the PK is route-authoritative, never patched
            if f.is_derived():
                continue  # FR-024 §7 (#214) — a derived (origin.*) field is view-computed, never patched
            if is_read_only_mutability(f) or is_write_once_mutability(f):
                # FR-037 R1 — both non-readWrite modes leave the PATCH shape: readOnly is
                # never written at all, writeOnce is frozen after create. Omitted rather
                # than rejected, matching the TS reference (a key absent from the settable
                # set is STRIPPED on this path) — and clearing counts as a write, so the
                # FR-035 present-null arm never reaches them either.
                continue
            if update_group.allowed_fields is not None and f.name not in update_group.allowed_fields:
                continue
            line, used = _patch_field_line(
                f,
                imports,
                cfg,
                scope,
                extra_validators=update_group.view_validators_by_field.get(f.name, ()),
                extra_steps=self._patch_extra_steps,
            )
            uses_field = uses_field or used
            lines.append(line)
        return lines, uses_field

    def render_entity_model(
        self,
        entity: MetaObject,
        object_index: dict[str, MetaObject] | None = None,
        config: GenConfig | None = None,
    ) -> str:
        """Render an entity as a Pydantic v2 model module, laid out by the writer.

        When *object_index* is supplied, M:N navigations (``relationship.*``
        ``@cardinality:"many" + @through``) are emitted as nested Pydantic
        collections (``tags: list[Tag] = Field(default_factory=list)``); a self-join uses a
        forward-ref string (``following: list["Person"] = Field(default_factory=list)``).
        Without an index, only scalar/object fields are emitted (back-compat). *config* carries the FR-019 @provided-enum
        resolution; when omitted, only the non-provided shared-materialize path is reachable."""
        check_field_collisions(entity.name, [f.name for f in entity.fields()])
        imports: set[str] = set()
        scope = module_scope(entity, config if config is not None else GenConfig(out_dir=""))
        base_class = "BaseModel"
        base_import: str | None = None
        sup_is_provided = entity.super_data is not None and is_provided_value_object(
            entity.super_data
        )
        if entity.super_data is not None and not sup_is_provided:
            sup = entity.super_data
            base_class = local_name(sup)
            base_import = scope.import_object(sup)
            imports.add(base_import)

        lines, uses_field = self._emit_field_lines(entity, imports, object_index, config)

        # FR-017 TPH: a concrete subtype pins the inherited discriminator field to its
        # own value (Literal) so the Pydantic model rejects a foreign-subtype tag —
        # the type-layer parity with the TS `z.literal` / C# discriminator pin. (Python's
        # runtime is dict-based, so the base's discriminated-UNION alias is intentionally
        # deferred: it isn't consumed by the generated routes/ObjectManager and would
        # force a base↔subtype circular import for an unused artifact.)
        binding = tph_subtype_binding(entity)
        if binding is not None:
            disc_field, disc_value = binding
            disc_f = next((f for f in entity.fields() if f.name == disc_field), None)
            disc_line, disc_uses_field = _discriminator_member(
                disc_field,
                disc_value,
                json_name_of(disc_f) if disc_f is not None else None,
            )
            lines = [disc_line, *lines]
            uses_field = uses_field or disc_uses_field
            imports.add("from typing import Literal")
        has_aliased = any(needs_alias(f) for f in entity.fields())
        body: list[Piece] = lines if lines else ["pass"]

        # FR-036 — an object.entity emits two flat WIRE-validation models the generated
        # router binds: a ``<Name>Create`` (POST-body shape: auto-gen PK / @readOnly
        # omitted, @default/@autoSet optional, other @required required) and an
        # all-optional ``<Name>Patch`` (PATCH-body shape: PK excluded). Both key by the
        # WIRE name and carry the wire-tier field constraints (#224 — includes FR-036
        # Pin 1), so present values are validated with the create rules.
        #
        # #224 — an object.value is reached OVER THE WIRE too: it nests into an entity's
        # Create/Patch body via a field.object/field.map ``@objectRef`` (see
        # ``_type_expr_for_field``'s wire mode), so it also emits its own ``<Name>Create``
        # wire model — Create only, since a nested VO is whole-value replace on both POST
        # and PATCH (the same reason TS embeds one ``<Ref>InsertSchema`` in both Insert
        # and Update schemas; no separate VO ``Patch`` shape exists). A ``<Name>Patch`` is
        # entity-only (PK exclusion + partial-update semantics are entity-specific).
        # object.projection is read-only and never routed — it emits neither.
        from metaobjects.meta.core.object.append_only import is_append_only

        emit_create = entity.sub_type in (OBJECT_SUBTYPE_ENTITY, OBJECT_SUBTYPE_VALUE)
        emit_patch = entity.sub_type == OBJECT_SUBTYPE_ENTITY and not is_append_only(entity)
        create_lines: list[Piece] = []
        cross_rules: WriteStep | None = None
        create_uses_field = False
        patch_lines: list[Piece] = []
        patch_uses_field = False
        self._create_extra_steps = []
        self._patch_extra_steps = []
        if emit_create:
            create_lines, create_uses_field = self._emit_create_lines(entity, imports, config)
            cross_rules = self._emit_cross_field_rules(entity, create_lines, imports)
        if emit_patch:
            patch_lines, patch_uses_field = self._emit_patch_lines(entity, imports, config)

        # Import only the pydantic names actually referenced. The main model imports
        # BaseModel only when it has no generated super, but the flat Create/Patch models
        # always subclass BaseModel, so their presence forces the import regardless.
        pyd_names: list[str] = []
        if entity.super_data is None or sup_is_provided or emit_create or emit_patch:
            pyd_names.append("BaseModel")
        if has_aliased:
            pyd_names.append("ConfigDict")
        if uses_field or create_uses_field or patch_uses_field:
            pyd_names.append("Field")
        if self._create_extra_steps or self._patch_extra_steps:
            pyd_names.append("field_validator")
        if cross_rules is not None:
            pyd_names.append("model_validator")

        # ADR-0026: collect @provided value objects referenced by Create / Patch so their
        # declared metadata rules still run at validation time even when the hand-written
        # class declares no Field(...) constraints. Emits nothing when none are referenced.
        create_carried = {
            m.group(1) for line in create_lines if (m := re.match(r"(\w+):", flat(line)))
        }
        patch_carried = {
            m.group(1) for line in patch_lines if (m := re.match(r"(\w+):", flat(line)))
        }
        create_prov_fields = [
            f for f in entity.fields() if f.name in create_carried or python_field_name(f.name) in create_carried
        ] if emit_create else []
        patch_prov_fields = [
            f for f in entity.fields() if f.name in patch_carried or python_field_name(f.name) in patch_carried
        ] if emit_patch else []
        prov_roots = [
            vo for _f, vo in pvv.provided_fields_of([*create_prov_fields, *patch_prov_fields], wire=True)
        ]

        create_prov_step: WriteStep | None = (
            (lambda writer: pvv.write_field_validators(writer, create_prov_fields, wire=True))
            if pvv.provided_fields_of(create_prov_fields, wire=True)
            else None
        )
        patch_prov_step: WriteStep | None = (
            (lambda writer: pvv.write_field_validators(writer, patch_prov_fields, wire=True))
            if pvv.provided_fields_of(patch_prov_fields, wire=True)
            else None
        )
        create_extras: list[WriteStep] = [
            *([create_prov_step] if create_prov_step is not None else []),
            *self._create_extra_steps,
            *([cross_rules] if cross_rules is not None else []),
        ]
        patch_extras: list[WriteStep] = [
            *([patch_prov_step] if patch_prov_step is not None else []),
            *self._patch_extra_steps,
        ]

        def _combine(steps: list[WriteStep]) -> WriteStep | None:
            if not steps:
                return None
            if len(steps) == 1:
                return steps[0]

            def write_all(w: PyWriter) -> None:
                for step in steps:
                    step(w)

            return write_all

        create_extra = _combine(create_extras)
        patch_extra = _combine(patch_extras)

        # The read model holds a @provided value to the rules a generated nested model
        # declares on itself. An inherited member keeps the validator of its generated base.
        read_carried = {m.group(1) for line in lines if (m := re.match(r"(\w+):", flat(line)))}
        read_prov_fields = [f for f, _vo in pvv.provided_fields_of(
            [f for f in entity.fields() if f.name in read_carried or python_field_name(f.name) in read_carried],
            wire=False,
        )]
        read_prov_step: WriteStep | None = (
            (lambda writer: pvv.write_field_validators(writer, read_prov_fields, wire=False, suffix="_read"))
            if read_prov_fields
            else None
        )

        # FR-018 M:N — the nav collections' target imports are DEFERRED into a
        # `if TYPE_CHECKING:` block, never emitted at module level.
        #
        # Two entities that navigate each other through one junction (`Shipment.carriers`
        # and `Carrier.shipments`, both `@through Leg`) each imported the other at module
        # level, and Python could then import NEITHER — `ImportError: cannot import name
        # 'Carrier' from partially initialized module`. The whole generated package was
        # unimportable, so no route in it could run. The hazard was already known here:
        # the base↔subtype discriminated-union alias is deferred a few lines above for
        # exactly this reason ("would force a base↔subtype circular import for an unused
        # artifact"). The M:N navs are the same hazard, unnoticed because no fixture
        # declares a junction in BOTH directions.
        #
        # Deferring costs nothing at runtime: `from __future__ import annotations` is
        # always emitted above, so every annotation is already a string, and a type
        # checker still resolves the name. The self-join arm has always done the
        # equivalent (a quoted forward ref, no import) — a module cannot import itself.
        #
        # The base-class import is subtracted back out: when an entity BOTH extends a
        # target and navigates to it, the base class is needed at class-creation time and
        # deferring it would break the module for a different reason.
        if any("re.compile(" in flat(line) for line in (*body, *create_lines, *patch_lines)):
            imports.add("import re")
        deferred = self._deferred_nav_imports(
            entity, object_index, config if config is not None else GenConfig(out_dir="")
        ) - ({base_import} if base_import is not None else set())
        deferred &= imports
        # A renamed value object that holds itself: a module cannot import itself, and one
        # that imports it back is imported after the classes, when the names exist.
        own, later = _looping_imports(entity, scope) if renames(entity) else (set(), set())
        imports -= own
        later &= imports
        w = PyWriter()
        w.header(*generated_header_lines(entity.name, _effective_fqn(entity)))
        w.use_future()
        for statement in sorted(imports - deferred - later):
            use_import(w, statement)
        if deferred:
            w.use("TYPE_CHECKING", "typing")
        for name in pyd_names:
            w.use(name, "pydantic")
        # The deferred imports open the body: a conditional block in the middle of the import
        # section splits the group an import sorter expects to be contiguous.
        if deferred:
            w.open("if TYPE_CHECKING:")
            for statement in sorted(deferred):
                w.line(statement)
            w.dedent()
        w.gap()
        for enum_name, members in self._inline_enum_constants(entity).items():
            w.use("Enum", "enum")
            _write_enum_class(w, enum_name, members)
        if prov_roots:
            rules_fns: dict[str, str] = {}
            for vo in pvv.reachable_validated_vos(prov_roots, wire=True):
                rule_imports: set[str] = set()
                fn = f"{pvv.validator_fn_name(vo)}_rules"
                rules = _cross_field_rules_method(
                    vo, "Any", {f.name for f in vo.fields()}, rule_imports, function_name=fn
                )
                if rules is None:
                    continue
                for statement in sorted(rule_imports):
                    use_import(w, statement)
                w.use("Any", "typing")
                rules(w)
                w.gap()
                rules_fns[vo.resolution_key()] = fn
            if pvv.write_provided_vo_validators(w, prov_roots, wire=True, rules_fns=rules_fns):
                w.gap()
        if read_prov_fields:
            read_roots = [vo for _f, vo in pvv.provided_fields_of(read_prov_fields, wire=False)]
            if pvv.write_provided_vo_validators(w, read_roots, wire=False, suffix="_read"):
                w.gap()
        _alias_cfg: Piece = "model_config = ConfigDict(populate_by_name=True, serialize_by_alias=True)"
        if shadowed_attribute_names(entity.fields()):
            # Both switches are written off: a base class may have turned them on, and Pydantic
            # 2.11 does not let `populate_by_name=False` alone undo an inherited one.
            _alias_cfg = (
                "model_config = ",
                call(
                    "ConfigDict",
                    ["populate_by_name=False", "validate_by_name=False", "serialize_by_alias=True"],
                ),
            )
        read_body: list[Piece] = [_alias_cfg, *body] if (has_aliased and body != ["pass"]) else body
        self._write_model(w, self._emit_class_header(entity, base_class), None, read_body, read_prov_step)
        if emit_create:
            create_body: list[Piece] = [_alias_cfg, *create_lines] if (has_aliased and create_lines) else create_lines
            self._write_model(
                w,
                f"class {entity.name}Create(BaseModel):",
                "GENERATED — CREATE input: auto-gen PK / @mutability readOnly omitted "
                "(writeOnce is settable here, once); @default/@autoSet optional; present "
                "values validated (FR-036).",
                create_body,
                create_extra,
            )
        if emit_patch:
            patch_body: list[Piece] = [_alias_cfg, *patch_lines] if (has_aliased and patch_lines) else patch_lines
            self._write_model(
                w,
                f"class {entity.name}Patch(BaseModel):",
                "GENERATED — PATCH input: all fields optional (PK, @mutability readOnly and "
                "writeOnce excluded); present values validated (FR-036).",
                patch_body,
                patch_extra,
            )
        for statement in sorted(later):
            w.line(f"{statement}  # noqa: E402")
        return w.to_string()

    def _write_model(
        self,
        w: PyWriter,
        header: str,
        doc: str | None,
        members: list[Piece],
        extra: WriteStep | None,
    ) -> None:
        """One class: its header line(s), the docstring (kept on one line, however long, with
        a blank line after it), one line per member, then *extra* (the cross-field method),
        and the two-line gap before whatever follows."""
        *above, opener = header.splitlines()
        for line in above:
            w.line(line)
        w.open(opener)
        if doc is not None:
            w.line(f'"""{doc}"""')
            w.blank()
        for member in members:
            self._refuse_indented(member)
            w.line(member)
        if extra is not None:
            extra(w)
        w.dedent()
        w.gap()

    def _refuse_indented(self, member: Piece) -> None:
        """A member that carries its own indent is the 1.1.x/1.2.x hook contract (a string
        with four leading spaces). The writer indents members itself, so such a member lands
        one level deeper than its siblings and the module no longer compiles. Refused here,
        naming the generator that returned it, rather than by the writer's generic message."""
        text = flat(member)
        if text[:1] in (" ", "\t"):
            raise WriterError(
                ERR_WRITER_LEADING_WHITESPACE,
                f"{type(self).__module__}.{type(self).__qualname__} returned the model member "
                f"{text!r}, which starts with whitespace. Since 1.3.0 _emit_field_lines, "
                f"_emit_create_lines and _emit_patch_lines return members WITHOUT indentation "
                f"(the code writer indents them, ADR-0063): drop the leading spaces.",
            )

    @staticmethod
    def _deferred_nav_imports(
        entity: MetaObject,
        object_index: dict[str, MetaObject] | None,
        cfg: GenConfig,
    ) -> set[str]:
        """The module-level imports the M:N nav collections would otherwise add.

        Re-resolves the descriptors rather than having `_emit_field_lines` hand them
        back: that method is a documented override seam, and widening its signature
        would break every adopter subclass to save one cheap metadata walk.
        """
        if object_index is None:
            return set()
        scope = module_scope(entity, cfg)
        return {
            scope.import_named(d.target_package, d.target_entity, d.target_local_name)
            for d in resolve_m2m_descriptors(entity, object_index, cfg.column_naming)
            if not (d.target_entity == entity.name and d.target_package == pkg_of(entity))
        }

    def _inline_enum_constants(self, entity: MetaObject) -> dict[str, dict[str, str]]:
        """The importable constant of each INLINE enum field: ``OrderStatusEnum`` to its
        members (``{"PAID": "PAID"}``). The field's own annotation stays a ``Literal``; this is
        what hand-written code imports instead of typing the value. Named as the TypeScript
        entity file names its own (``enumUnionAliasName``): the owner plus the field, or the
        field it extends. When another field's different members hold that name, it is the
        owner plus the field. A shared or ``@provided`` enum has its class already. Override to
        rename or drop them."""
        out: dict[str, dict[str, str]] = {}
        # RESOLVING (fields()): the constant is reached through this model's module, so an
        # inherited enum field has one here too, as in the TypeScript entity file.
        for f in entity.fields():
            if f.sub_type != fc.FIELD_SUBTYPE_ENUM or fr019.shared_enum_for_field(f) is not None:
                continue
            values = effective_enum_values(f)
            if not values:
                continue
            base = f.super_data
            own_name = f"{local_name(entity)}{pascal_segment(f.name)}Enum"
            name = f"{pascal_segment(base.name)}Enum" if base is not None else own_name
            members = _inline_enum_members(values)
            if out.get(name, members) != members:
                name = own_name
            if out.setdefault(name, members) != members:
                raise ValueError(
                    f"ERR_NAME_COLLISION: enum field '{entity.name}.{f.name}' needs the constant "
                    f"{name}, which already holds other members; rename the field"
                )
        return out

    def _render_shared_enums_module(self, entities: list[MetaObject]) -> EmittedFile | None:
        """FR-019: the shared ``enums.py`` module — one module-level
        ``class <Name>(str, Enum)`` per materialized (package-level abstract, non-``@provided``,
        consumed) enum. ``None`` when the model has no materialized shared enum, so the inline
        default output is byte-identical (no spurious empty module)."""
        shared = fr019.materialized_shared_enums(entities)
        if not shared:
            return None
        w = PyWriter()
        w.header(*generated_header_lines("enums", "enums"))
        w.use_future()
        w.use("Enum", "enum")
        w.gap()
        for e in shared:
            # Two values folding to one member name ('Open' / 'open') would make the
            # second an alias of the first at import time, silently dropping a value.
            names: dict[str, str] = {}
            for m in e.values:
                if m.upper() in names:
                    raise ValueError(
                        f"shared enum '{e.name}': values '{names[m.upper()]}' and '{m}' both map "
                        f"to the Python member {m.upper()}; rename one so the members are distinct"
                    )
                names[m.upper()] = m
            _write_enum_class(w, e.name, names)
        return EmittedFile(path="enums.py", content=w.to_string())

    def generate(self, ctx: GenContext) -> list[EmittedFile]:
        index = build_object_index(ctx.entities)

        def emit(e: MetaObject, c: GenContext) -> list[EmittedFile]:
            if is_provided_value_object(e):
                return []
            claim_module(c.claims, c.config, pkg_of(e), e.name, e.resolution_key())
            claim_local_name(c.claims, e)
            return [
                EmittedFile(
                    path=output_path(c.config.output_layout, pkg_of(e), f"{e.name}.py"),
                    content=self.render_entity_model(e, index, c.config),
                )
            ]

        files = per_entity(emit)(ctx)
        matched = [e for e in ctx.entities if ctx.matches(e)]
        enums_module = self._render_shared_enums_module(matched)
        if enums_module is not None:
            files.append(enums_module)
        if has_duration_field(matched) and any(wire_of(e).durations == WIRE_DURATIONS_ISO for e in matched):
            files.append(duration_wire_module())
        return files


def render_entity_model(
    entity: MetaObject,
    object_index: dict[str, MetaObject] | None = None,
    config: GenConfig | None = None,
) -> str:
    """Module-level back-compat wrapper. Delegates to a default
    :class:`EntityModelGenerator` instance so existing callers (and the golden
    tests) are unaffected. Subclass :class:`EntityModelGenerator` to customize."""
    return EntityModelGenerator().render_entity_model(entity, object_index, config)


def entity_model() -> Generator:
    """Generator factory: object.* → a Pydantic model module per object.

    Returns an :class:`EntityModelGenerator` (subclassable extension seam)."""
    return EntityModelGenerator()
