"""Shared field-kind mapping for the FR-010 codegen emitters (``extract_schema_emitter``
+ ``output_format_spec_emitter``).

Maps a metadata field subtype onto the render engine's ``FieldKind`` member, the
idiomatic ``X | None`` Python type used by the extract mirror dataclass, and the
``extract_map.as_*`` accessor that reads it from the forgiving outcome map.

Mirrors the C# ``Fr010FieldMapping`` and the Java ``ExtractSchemaEmitter`` ordering.
Bounded scope (parity with Java / Kotlin / C#): scalar / enum / scalar-array. Nested
object + array-of-enum are deferred (see ``render/extract/KNOWN_GAPS.md``).

Python has a single ``int`` type, so the ``LONG`` and ``CURRENCY`` subtypes map to the
``LONG`` ``FieldKind`` (and ``extract_map.as_long`` — identical to ``as_int``), keeping
the cross-port ``FieldKind`` vocabulary intact even though the emitted accessor is the
same. The mirror annotation collapses ``INT``/``LONG`` to ``int`` (one numeric int type).
"""
from __future__ import annotations

from collections.abc import Iterable

from metaobjects.codegen.field_names import field_names_of
from metaobjects.codegen.writer import str_lit
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.meta.meta_data import MetaData
from metaobjects.meta.template.template_constants import TEMPLATE_ATTR_XML_TEXT
from metaobjects.shared.base_types import TYPE_FIELD


def fields(vo: MetaData) -> list[MetaData]:
    """The field children of a payload value-object, in declaration order
    (effective children — own + inherited via ``extends``)."""
    return [c for c in vo.children() if c.type == TYPE_FIELD]


def is_array(field: MetaData) -> bool:
    """Effective array-ness (ADR-0039 resolving): the native ``is_array`` flag OR the
    ``@isArray`` attr, resolved through the ``extends`` super chain so a concrete field
    inheriting array-ness from an abstract parent is honored."""
    return field.resolved_is_array()


def is_required(field: MetaData) -> bool:
    """``@required`` — accepts a bool ``True`` or the string ``"true"``."""
    v = field.attrs().get(fc.FIELD_ATTR_REQUIRED)
    if v is True:
        return True
    return isinstance(v, str) and v.lower() == "true"


def xml_text(field: MetaData) -> bool:
    """``@xmlText`` — the XML text-content extract marker (accepts a bool ``True`` or the
    string ``"true"``). When set, codegen bakes a ``FieldSpec.text_content_field(...)``.
    Mirrors the TS ``xmlText(field)`` helper."""
    v = field.attrs().get(TEMPLATE_ATTR_XML_TEXT)
    if v is True:
        return True
    return isinstance(v, str) and v.lower() == "true"


def enum_values(field: MetaData) -> list[str]:
    """The string members of an enum field's ``@values`` attr (empty when absent)."""
    v = field.attrs().get(fc.FIELD_ATTR_VALUES)
    if isinstance(v, (list, tuple)):
        return [str(x) for x in v]
    return []


def _attr_string(node: MetaData, name: str) -> str | None:
    """The RESOLVING string value of attr *name* (own + inherited via ``extends``),
    or ``None``.

    ADR-0039 — effective read: a concrete enum field extending an abstract enum may
    inherit ``@coerceDefault``/``@default``/``@normalize`` from the abstract parent,
    so these resolve through the super chain (``get_meta_attr``), never own-only."""
    v = node.get_meta_attr(name)
    return v if isinstance(v, str) else None


def coerce_default(field: MetaData) -> str | None:
    """FR-011: the enum field's effective ``@coerceDefault`` member, or ``None``."""
    return _attr_string(field, fc.FIELD_ATTR_COERCE_DEFAULT)


def default_value(field: MetaData) -> str | None:
    """FR-011: the enum field's effective ``@default`` absent-fill member, or ``None``."""
    return _attr_string(field, fc.FIELD_ATTR_DEFAULT)


def resolve_normalize(field: MetaData, owner: MetaData | None) -> str:
    """FR-011: resolve the enum normalization mode — field-level ``@normalize``, else the
    owning ``object.value``'s ``@normalize`` (the per-object default), else the global
    default (``"strip"``). Mirrors the Java/Kotlin/C#/TS ``resolveNormalize``."""
    field_mode = _attr_string(field, fc.FIELD_ATTR_NORMALIZE)
    if field_mode is not None:
        return field_mode
    if owner is not None:
        owner_mode = _attr_string(owner, fc.FIELD_ATTR_NORMALIZE)
        if owner_mode is not None:
            return owner_mode
    return fc.NORMALIZE_DEFAULT


def scalar_kind(sub_type: str) -> str | None:
    """The render-engine ``FieldKind`` member name for a scalar field subtype, or
    ``None`` if the subtype is non-scalar (enum / object)."""
    if sub_type in (
        fc.FIELD_SUBTYPE_STRING,
        fc.FIELD_SUBTYPE_DATE,
        fc.FIELD_SUBTYPE_TIME,
        fc.FIELD_SUBTYPE_TIMESTAMP,
        # ADR-0036/0037 Wave 3: uri/inet are string scalars on the wire.
        fc.FIELD_SUBTYPE_URI,
        fc.FIELD_SUBTYPE_INET,
        # field.duration: an ISO-8601 duration string on the wire.
        fc.FIELD_SUBTYPE_DURATION,
    ):
        return "STRING"
    if sub_type == fc.FIELD_SUBTYPE_INT:
        return "INT"
    if sub_type in (fc.FIELD_SUBTYPE_LONG, fc.FIELD_SUBTYPE_CURRENCY):
        return "LONG"
    if sub_type in (
        fc.FIELD_SUBTYPE_DOUBLE,
        fc.FIELD_SUBTYPE_FLOAT,
        fc.FIELD_SUBTYPE_DECIMAL,
    ):
        return "DOUBLE"
    if sub_type == fc.FIELD_SUBTYPE_BOOLEAN:
        return "BOOLEAN"
    return None


def mirror_type(field: MetaData) -> str:
    """The ``X | None`` Python annotation for a field in the extract mirror dataclass.

    A extracted array can contain null elements where individual items were lost, so
    the array type is ``list[str | None] | None`` (matches ``extract_map.as_string_list``).
    """
    # Nested object (single OR array): the self-contained path defers to a typed null;
    # the runtime-delegating path overrides this with the nested mirror type. Checked
    # BEFORE the generic is_array branch so an array-of-objects is NOT mistyped as a
    # string array. Mirrors the Java/TS fix.
    if field.sub_type == fc.FIELD_SUBTYPE_OBJECT:
        return "object | None"  # nested deferred (self-contained path)
    if is_array(field):
        return "list[str | None] | None"
    if field.sub_type == fc.FIELD_SUBTYPE_ENUM:
        return "str | None"  # enum is string-backed
    kind = scalar_kind(field.sub_type)
    if kind in ("INT", "LONG"):
        return "int | None"
    if kind == "DOUBLE":
        return "float | None"
    if kind == "BOOLEAN":
        return "bool | None"
    return "str | None"


def extract_map_helper(field: MetaData) -> str | None:
    """The ``extract_map`` accessor a field reads through, or ``None``
    (object/deferred fields read no helper).

    Single source of the field → accessor decision; ``extract_map_call`` builds
    the ``as_*(d, "name")`` call on top of this."""
    # Nested object (single OR array) → no helper in the self-contained path. Checked
    # BEFORE is_array so an array-of-objects is NOT read via as_string_list. Mirrors the
    # Java/TS fix.
    if field.sub_type == fc.FIELD_SUBTYPE_OBJECT:
        return None
    if is_array(field):
        return "as_string_list"
    if field.sub_type == fc.FIELD_SUBTYPE_ENUM:
        return "as_string"
    return {
        "INT": "as_int",
        "LONG": "as_long",
        "DOUBLE": "as_double",
        "BOOLEAN": "as_bool",
    }.get(scalar_kind(field.sub_type) or "", "as_string")


def extract_map_call(field: MetaData, *, is_json: bool = True) -> str:
    """The ``as_*(d, "name")`` call that reads this field from the forgiving map ``d``.

    For JSON (default), reads under ``field_names_of(field).json`` (ADR-0079); for XML,
    reads under the model name ``field.name``.

    The helpers are imported by name into the generated module (see
    ``extract_schema_emitter.extract_map_imports``)."""
    helper = extract_map_helper(field)
    if helper is None:
        # Nested object: the self-contained initializer leaves it None (the
        # runtime-delegating path populates it). Bare ``None`` — no trailing inline
        # comment: this expr is joined into a ``Name(field=..., …)`` call-args list.
        return "None"
    fn = field_names_of(field)
    key_lit = fn.json_lit if is_json else str_lit(fn.model)
    return f"{helper}(d, {key_lit})"


def py_string_literal(value: str) -> str:
    """A safe Python double-quoted string literal for embedding free text
    (``@example`` / ``@instruction`` / ``@enumDoc`` values) into emitted source.

    Uses ``json.dumps`` — a JSON string is a valid Python string literal and escapes
    backslashes / quotes / control chars correctly (NOT naive quoting)."""
    import json

    return json.dumps(value, ensure_ascii=False)


def string_list_literal(values: Iterable[str]) -> str:
    """A Python ``["a", "b"]`` list literal for enum members."""
    return "[" + ", ".join(py_string_literal(v) for v in values) + "]"


def properties_map_literal(attr: object) -> str:
    """A Python ``{"k": "v", …}`` dict literal for a properties-shaped attr
    (``@enumAlias`` / ``@enumDoc``), or ``"None"`` when absent/empty.

    Null values are dropped; keys are sorted to match the canonical-serializer
    properties sort (deterministic output)."""
    if not isinstance(attr, dict):
        return "None"
    entries = [
        (k, v)
        for k, v in attr.items()
        if v is not None
    ]
    if not entries:
        return "None"
    entries.sort(key=lambda kv: str(kv[0]))
    parts = [
        f"{py_string_literal(str(k))}: {py_string_literal(str(v))}"
        for k, v in entries
    ]
    return "{" + ", ".join(parts) + "}"
