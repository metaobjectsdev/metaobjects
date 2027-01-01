"""The :class:`~metaobjects.codegen.runtime.wire_names.Names` tables, built from the metadata."""
from __future__ import annotations

from metaobjects.codegen.runtime.wire_names import Names
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.meta.core.field.credential import is_credential_field
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.naming_refs import ref_target
from typing import Any


def nested_target(field: Any) -> MetaObject | None:
    """The value object *field* holds, or ``None`` for a field that holds no object."""
    if field.sub_type not in (fc.FIELD_SUBTYPE_OBJECT, fc.FIELD_SUBTYPE_MAP):
        return None
    target = ref_target(field, fc.FIELD_ATTR_OBJECT_REF)
    return target if isinstance(target, MetaObject) else None


def renames(obj: MetaObject, seen: set[str] | None = None) -> bool:
    """True iff a field of *obj*, or of a value object it holds at any depth, has a JSON name
    that is not its model name (ADR-0039: resolving reads)."""
    seen = set() if seen is None else seen
    seen.add(obj.resolution_key())
    for field in obj.fields():
        if field.effective_json_name != field.name:
            return True
        target = nested_target(field)
        if target is not None and target.resolution_key() not in seen and renames(target, seen):
            return True
    return False


def names_of(
    obj: MetaObject, built: dict[str, Names] | None = None, *, hide: bool = True
) -> Names:
    """The table of *obj*, with the tables of the value objects it holds. Its credential fields
    are hidden; those of a value object are not (an object inside a row is sent whole, and a
    generator that would send one refuses). With *hide* off nothing is hidden, which is what a stored
    document wants."""
    built = {} if built is None else built
    key = obj.resolution_key()
    if key in built:
        return built[key]
    fields = list(obj.fields())
    table = Names(
        json={f.name: f.effective_json_name for f in fields},
        maps=frozenset(f.name for f in fields if f.sub_type == fc.FIELD_SUBTYPE_MAP),
        hidden=frozenset(f.name for f in fields if hide and not built and is_credential_field(f)),
    )
    built[key] = table
    for field in fields:
        target = nested_target(field)
        if target is not None and renames(target):
            table.nested[field.name] = names_of(target, built)
    return table
