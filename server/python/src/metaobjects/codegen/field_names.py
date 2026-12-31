"""Safe Python/Pydantic field attribute names for metadata fields.

A metadata field name may be a Python keyword (``from``, ``async``, ``in``, ``is``,
``class``, ...), start with an underscore (``_links`` — Pydantic v2 treats leading
underscores as ``PrivateAttr``, dropping them from model fields and JSON), or collide
with a Pydantic ``BaseModel`` member or annotation builtin (``model_config``,
``model_dump``, ``object``, ``str``, ``int``, ...).

Every Python codegen surface asks :func:`python_field_name` for the Python attribute
identifier and pairs an escaped field with ``Field(alias="<declared>")`` and
``model_config = ConfigDict(populate_by_name=True, serialize_by_alias=True)`` so the
metadata name, JSON wire name, and database column stay as written.

When two distinct fields on one object map to the same Python attribute name (for
example ``from`` and ``from_``, or ``_links`` and ``links_``),
:func:`check_field_collisions` raises :class:`ValueError` naming the object, both
declared fields, and the colliding Python attribute.
"""
from __future__ import annotations

import keyword
from collections.abc import Iterable

from metaobjects.meta.core.field import field_constants as fc
from metaobjects.meta.meta_data import MetaData

#: Pydantic v2 BaseModel members that cannot safely be declared as model fields (they either
#: raise PydanticUserError / ValueError at class creation or shadow BaseModel methods/state).
_PYDANTIC_RESERVED: frozenset[str] = frozenset({
    "model_config",
    "model_fields",
    "model_computed_fields",
    "model_fields_set",
    "model_extra",
    "model_dump",
    "model_dump_json",
    "model_validate",
    "model_validate_json",
    "model_validate_strings",
    "model_copy",
    "model_construct",
    "model_json_schema",
    "model_rebuild",
    "model_parametrized_name",
    "model_post_init",
})

#: Builtin type names that generated Pydantic annotations reference directly in class bodies.
#: A field named after one with a default (``object: str | None = None``) shadows the builtin
#: inside the class namespace during annotation evaluation and breaks subsequent annotations.
_ANNOTATION_BUILTINS: frozenset[str] = frozenset({
    "str",
    "int",
    "bool",
    "float",
    "list",
    "dict",
    "object",
})


def python_field_name(declared: str) -> str:
    """Return a safe Python / Pydantic attribute identifier for *declared*.

    Unchanged for ordinary field names (preserving byte-identical generated output for
    models without reserved, leading-underscore, or Pydantic-clashing field names).
    """
    if declared.startswith("_"):
        stripped = declared.lstrip("_")
        if not stripped:
            return "field_"
        if stripped[0].isdigit():
            return f"f_{stripped}_"
        return f"{stripped}_"
    if keyword.iskeyword(declared) or declared in _PYDANTIC_RESERVED or declared in _ANNOTATION_BUILTINS:
        return f"{declared}_"
    return declared


def json_name_of(field: MetaData) -> str:
    """Effective JSON property name for *field*: declared ``@jsonName`` (resolving through
    ``extends``), else ``field.name`` (ADR-0079)."""
    v = field.get_meta_attr(fc.FIELD_ATTR_JSON_NAME)
    if isinstance(v, str) and v.strip():
        return v
    return field.name


def needs_alias(field: MetaData) -> bool:
    """True iff *field*'s JSON property name differs from its Python attribute identifier
    (either because ``field.name`` was escaped or because ``@jsonName`` overrides it)."""
    return json_name_of(field) != python_field_name(field.name)


def is_aliased_field(declared: str) -> bool:
    """True iff *declared* had to be escaped and therefore needs ``Field(alias=...)``."""
    return python_field_name(declared) != declared


def check_field_collisions(owner: str, field_names: Iterable[str]) -> dict[str, str]:
    """Map every declared field name on *owner* to its Python attribute name, raising
    :class:`ValueError` naming both declared fields if two distinct fields collide."""
    seen: dict[str, str] = {}
    mapping: dict[str, str] = {}
    for declared in field_names:
        py_name = python_field_name(declared)
        prior = seen.get(py_name)
        if prior is not None and prior != declared:
            raise ValueError(
                f'{owner}: fields "{prior}" and "{declared}" both map to generated Python '
                f'attribute "{py_name}". Rename one if the names are yours. '
                "If they come from an outside API, rename one field in the model and set @jsonName on it to keep its JSON name."
            )
        seen[py_name] = declared
        mapping[declared] = py_name
    return mapping
