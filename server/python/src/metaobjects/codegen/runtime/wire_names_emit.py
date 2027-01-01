"""Emits the ``Names`` tables of a generated file (``@jsonName``): one named table per type, with
the tables of the value objects it holds linked by name afterwards, so a type that holds itself
has a table like any other."""

from __future__ import annotations

from .wire_names import Names
from metaobjects.apidocs.naming import snake_case
from metaobjects.codegen.writer import Piece, PyWriter, call, group, mapping, str_lit
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_constants import (
    OBJECT_ATTR_DISCRIMINATOR,
    OBJECT_ATTR_DISCRIMINATOR_VALUE,
)
from metaobjects.wire_name_tables import names_of


def _names_piece(table: Names) -> Piece:
    """The ``Names(...)`` literal of *table*, without the tables it holds."""
    args: list[Piece] = [("json=", mapping([(str_lit(k), str_lit(v)) for k, v in table.json.items()]))]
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
    built: list[dict[str, Names]] = [{} for _ in entities]
    roots = [names_of(e, b) for e, b in zip(entities, built)]
    if len(entities) == 1:
        refs = [constant]
    else:
        # ADR-0039 sanctioned own: each subtype's @discriminatorValue is its own.
        values = [str_lit(str(e.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE))) for e in entities[1:]]
        refs = [f"{constant}.base", *(f"{constant}.subtypes[{v}]" for v in values)]

    # The expression each table is read through: a type of *entities* by its place in the
    # constant, any other by a constant of its own.
    named = {id(root): ref for root, ref in zip(roots, refs)}
    by_type = {e.resolution_key(): ref for e, ref in zip(entities, refs)}
    held: list[tuple[str, Names]] = []
    linked = list(zip(refs, roots))
    for tables in built:
        for key, table in tables.items():
            if id(table) in named:
                continue
            ref = by_type.get(key)
            if ref is None:
                ref = f"{constant}__{snake_case(key.rsplit('::', 1)[-1]).upper()}"
                if any(ref == taken for taken, _ in held):
                    ref = f"{ref}_{len(held)}"
                by_type[key] = ref
                held.append((ref, table))
                linked.append((ref, table))
            named[id(table)] = ref

    w.gap()
    for ref, table in held:
        w.line(f"{ref} = ", _names_piece(table))
    if len(entities) == 1:
        w.line(f"{constant} = ", _names_piece(roots[0]))
    else:
        w.use("SubtypeNames", module)
        subtypes = [(v, _names_piece(t)) for v, t in zip(values, roots[1:])]
        w.line(f"{constant} = ", call("SubtypeNames", [
            # ADR-0039 sanctioned own: a discriminator base own-declares @discriminator.
            ["discriminator=", str_lit(str(base.attr(OBJECT_ATTR_DISCRIMINATOR)))],
            ["base=", _names_piece(roots[0])],
            ["subtypes=", mapping(subtypes)],
        ]))
    for ref, table in linked:
        for field, nested in table.nested.items():
            w.line(f"{ref}.nested[{str_lit(field)}] = {named[id(nested)]}")
