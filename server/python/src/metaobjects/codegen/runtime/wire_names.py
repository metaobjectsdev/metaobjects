"""The one place a model name and a JSON name (``@jsonName``, ADR-0079) are exchanged.

Code names a field by its model name; everything outside names it by its JSON name. A
:class:`Names` table is per concrete type, never per database table: two subtypes that share a
model name or a JSON name keep their own table each. Generated routers carry the table of the
types they serve, and the runtime ``ObjectManager`` builds the same table from the metadata
(:mod:`metaobjects.wire_name_tables`) for the documents it stores, which keep JSON names.

A type that renames nothing, at any depth, has no table. Standard library only: ``metaobjects
eject`` copies this module beside the other request helpers."""
from __future__ import annotations

import dataclasses
from collections.abc import Mapping
from typing import Any, NewType

#: A value ready to be sent: JSON names, and no member that must not leave.
WireBody = NewType("WireBody", object)
#: The same, of a list of rows: still a list, so a route can declare it as one.
WireRows = NewType("WireRows", list[Any])


@dataclasses.dataclass(frozen=True)
class Names:
    """One concrete type. *json* names every field (model name to JSON name); *nested* the table
    of the value object a field holds, alone, in a list or as the values of a map (*maps*);
    *hidden* the model names that are never sent."""

    json: Mapping[str, str]
    nested: dict[str, Names] = dataclasses.field(default_factory=dict)
    maps: frozenset[str] = frozenset()
    hidden: frozenset[str] = frozenset()


@dataclasses.dataclass(frozen=True)
class SubtypeNames:
    """A type with subtypes: a row is written by the table of the subtype its *discriminator*
    (a model name) says it is, and holds that subtype's fields only."""

    discriminator: str
    base: Names
    subtypes: Mapping[str, Names]

    def of(self, row: Mapping[str, Any]) -> Names:
        value = row.get(self.discriminator)
        return self.subtypes.get(str(getattr(value, "value", value)), self.base)


def _each(value: Any, table: Names, key: str, convert: Any) -> Any:
    """*value*, what the nested field *key* holds, converted by that field's table."""
    nested = table.nested[key]
    if key in table.maps and isinstance(value, Mapping):
        return {k: _document(v, nested, convert) for k, v in value.items()}
    return _document(value, nested, convert)


def _document(value: Any, table: Names, convert: Any) -> Any:
    if isinstance(value, (list, tuple)):
        return [_document(v, table, convert) for v in value]
    return convert(value, table)


def to_wire_names(value: Any, names: Names | SubtypeNames) -> Any:
    """A row, a document or a list of them, as the repository answers it (model names), under
    its JSON names and without its hidden members. A Pydantic instance already writes its JSON
    names, so only its hidden members are left out."""
    if isinstance(value, (list, tuple)):
        return [to_wire_names(v, names) for v in value]
    instance = getattr(value, "model_dump", None)
    if callable(instance):
        row = instance(by_alias=True)
        if isinstance(names, SubtypeNames):
            names = names.of(instance(by_alias=False))
        sent = {names.json.get(k, k) for k in names.hidden}
        return {k: v for k, v in row.items() if k not in sent}
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        value = {f.name: getattr(value, f.name) for f in dataclasses.fields(value)}
    if not isinstance(value, Mapping):
        return value
    # A row of a hierarchy may carry a sibling's columns: only its own fields are sent.
    own_only = isinstance(names, SubtypeNames)
    table = names.of(value) if isinstance(names, SubtypeNames) else names
    out: dict[str, Any] = {}
    for key, item in value.items():
        if key in table.hidden or (own_only and key not in table.json):
            continue
        if key in table.nested and item is not None:
            item = _each(item, table, key, to_wire_names)
        out[table.json.get(key, key)] = item
    return out


def from_wire_names(value: Any, names: Names) -> Any:
    """A row, a document or a list of them under JSON names, under its model names. A key that
    is no field's JSON name is left as it is."""
    if isinstance(value, (list, tuple)):
        return [from_wire_names(v, names) for v in value]
    if not isinstance(value, Mapping):
        return value
    models = {wire: model for model, wire in names.json.items()}
    out: dict[str, Any] = {}
    for key, item in value.items():
        model = models.get(key, key)
        if model in names.nested and item is not None:
            item = _each(item, names, model, from_wire_names)
        out[model] = item
    return out
