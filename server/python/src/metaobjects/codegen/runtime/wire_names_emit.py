"""Emits the ``Names`` tables of a generated file (``@jsonName``)."""

from __future__ import annotations

from .wire_names import Names
from metaobjects.codegen.writer import Piece, PyWriter, call, group, mapping, str_lit
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_constants import (
    OBJECT_ATTR_DISCRIMINATOR,
    OBJECT_ATTR_DISCRIMINATOR_VALUE,
)
from metaobjects.wire_name_tables import names_of


def _names_piece(table: Names) -> Piece:
    """The ``Names(...)`` literal of *table*."""
    args: list[Piece] = [("json=", mapping([(str_lit(k), str_lit(v)) for k, v in table.json.items()]))]
    if table.nested:
        args.append(("nested=", mapping([(str_lit(k), _names_piece(v)) for k, v in table.nested.items()])))
    for key, members in (("maps=", table.maps), ("hidden=", table.hidden)):
        if members:
            args.append((key, ("frozenset(", group("{", [str_lit(m) for m in sorted(members)], "}"), ")")))
    return call("Names", args)


def write_names(
    w: PyWriter, entities: list[MetaObject], constant: str, module: str
) -> None:
    """The *constant* name table of *entities*: one type, or a base and then its subtypes.
    *module* is where the generated file imports the ``wire_names`` runtime from."""
    base = entities[0]
    w.use("Names", module)
    if len(entities) == 1:
        w.gap()
        w.line(f"{constant} = ", _names_piece(names_of(base)))
        return
    w.use("SubtypeNames", module)
    # ADR-0039 sanctioned own: each subtype's @discriminatorValue is its own.
    subtypes = [(str_lit(str(e.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE))), _names_piece(names_of(e))) for e in entities[1:]]
    w.gap()
    w.line(f"{constant} = ", call("SubtypeNames", [
        # ADR-0039 sanctioned own: a discriminator base own-declares @discriminator.
        ["discriminator=", str_lit(str(base.attr(OBJECT_ATTR_DISCRIMINATOR)))],
        ["base=", _names_piece(names_of(base))],
        ["subtypes=", mapping(subtypes)],
    ]))
