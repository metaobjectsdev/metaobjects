"""Turns a payload value-object into Python source fragments for the FR-010 extract
codegen:

* :func:`schema_literal`       — a ``ExtractSchema(Format.X, "root", [FieldSpec(...), …])``
                                 baked descriptor for the emitted parser module.
* :func:`schema_piece`         — the same descriptor as a writer piece.
* :func:`extract_map_imports`  — the ``extract_map`` accessors the descriptor's specs read.

The nullable mirror dataclasses live in ``extract_delegate_emitter``.

Mirrors the C# / Java ``ExtractSchemaEmitter`` adapted to Python syntax + the
nullable-mirror shape. Bounded scope: scalar / enum / scalar-array. Nested object +
array-of-enum deferred.
"""
from __future__ import annotations

from . import fr010_field_mapping as fm
from metaobjects.codegen.field_names import field_names_of
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.meta.meta_data import MetaData
from metaobjects.codegen.writer import Piece, flat, seq, str_lit

# The extract_map accessors a generated module may import (sorted, deduped subset).
ALL_EXTRACT_MAP_HELPERS: tuple[str, ...] = (
    "as_bool",
    "as_double",
    "as_int",
    "as_long",
    "as_string",
    "as_string_list",
)


def _format_enum(fmt: str) -> str:
    return "Format.XML" if fmt.lower() == "xml" else "Format.JSON"


def _field_spec_literal(field: MetaData, owner: MetaData, *, is_json: bool = True) -> str:
    fn = field_names_of(field)
    name_lit = fn.json_lit if is_json else str_lit(fn.model)
    required = fm.is_required(field)
    req = "True" if required else "False"

    # An enum ARRAY is checked BEFORE the scalar-enum branch below: it is baked as a
    # string-list scalar slot (read via as_string_list), NOT a scalar enum_field —
    # otherwise the runtime collapses the list to one stringified value (the cross-port
    # "enum-before-isArray" ordering bug). The mirror type / extract_map helper already
    # route arrays first; this keeps the baked schema spec consistent with them. Scoped
    # to the enum case so NON-enum scalar arrays keep their real element FieldKind below
    # (the self-contained baked path drops arrays as MALFORMED before kind is read, so
    # the kind is inert either way — but emitting the true kind is correct + clearer).
    if fm.is_array(field) and field.sub_type == fc.FIELD_SUBTYPE_ENUM:
        return f"FieldSpec.scalar({name_lit}, FieldKind.STRING, {req})"

    if field.sub_type == fc.FIELD_SUBTYPE_ENUM:
        values_lit = fm.string_list_literal(fm.enum_values(field))
        alias_lit = fm.properties_map_literal(field.attrs().get(fc.FIELD_ATTR_ENUM_ALIAS))
        # FR-011: resolve the three new enum args (field → object.value → "strip" for
        # normalize). Keep the back-compat 4-arg form when nothing is set; otherwise
        # emit the 7-arg form (..., coerce_default, normalize, default_value).
        coerce_default = fm.coerce_default(field)
        default_value = fm.default_value(field)
        normalize = fm.resolve_normalize(field, owner)
        if (
            coerce_default is None
            and default_value is None
            and normalize == fc.NORMALIZE_DEFAULT
        ):
            return f"FieldSpec.enum_field({name_lit}, {req}, {values_lit}, {alias_lit})"
        cd_lit = "None" if coerce_default is None else fm.py_string_literal(coerce_default)
        norm_lit = fm.py_string_literal(normalize)
        dv_lit = "None" if default_value is None else fm.py_string_literal(default_value)
        return (
            f"FieldSpec.enum_field({name_lit}, {req}, {values_lit}, {alias_lit}, "
            f"{cd_lit}, {norm_lit}, {dv_lit})"
        )

    if field.sub_type == fc.FIELD_SUBTYPE_OBJECT:
        # Self-contained path models a nested object as a plain (opaque) STRING scalar
        # slot — it does not recurse. The runtime-delegating ``*_with_loader`` entry
        # populates the real nested graph. (No trailing inline comment: this literal is
        # joined into a ``[...]`` argument list, where a ``#`` comment would be illegal.)
        return f"FieldSpec.scalar({name_lit}, FieldKind.STRING, {req})"

    kind = fm.scalar_kind(field.sub_type) or "STRING"
    # @xmlText: a scalar field marked to receive its element's XML text content
    # (JAXB @XmlValue / Jackson @JacksonXmlText / .NET [XmlText]). Mirrors the TS
    # extract-schema-emitter textContentField branch. No effect for JSON.
    if fm.xml_text(field):
        return f"FieldSpec.text_content_field({name_lit}, FieldKind.{kind}, {req})"
    return f"FieldSpec.scalar({name_lit}, FieldKind.{kind}, {req})"


def schema_piece(vo: MetaData, fmt: str, root_name: str) -> Piece:
    """``ExtractSchema(Format.X, "rootName", [FieldSpec(...), …])`` as a writer piece, so the
    writer breaks the field list one spec per line when it does not fit."""
    is_json = fmt.lower() != "xml"
    specs = [_field_spec_literal(f, vo, is_json=is_json) for f in fm.fields(vo)]
    return (f"ExtractSchema({_format_enum(fmt)}, {str_lit(root_name)}, ", seq(specs), ")")


def schema_literal(vo: MetaData, fmt: str, root_name: str) -> str:
    """Emit ``ExtractSchema(Format.X, "rootName", [FieldSpec(...), …])`` on one line."""
    return flat(schema_piece(vo, fmt, root_name))


def extract_map_imports(vo: MetaData) -> list[str]:
    """The sorted, deduped ``extract_map`` accessor names the mirror initializer needs."""
    used: set[str] = set()
    for f in fm.fields(vo):
        h = fm.extract_map_helper(f)
        if h is not None:
            used.add(h)
    return [h for h in ALL_EXTRACT_MAP_HELPERS if h in used]
