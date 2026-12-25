"""Which entity's table an extending entity stores its rows in.

Ported from ``typescript/packages/metadata/src/persistence/source/shared-table.ts``.

An entity that extends a stored entity and adds only a read-only source has no table of its
own: its rows are the base's rows, read through one more view. Repeating the base's
``source.rdb`` says the same thing.
"""

from __future__ import annotations

from typing import TypeGuard

from .meta.core.identity.identity_constants import (
    IDENTITY_REFERENCE_ATTR_ENFORCE,
    IDENTITY_SUBTYPE_REFERENCE,
)
from .meta.core.object.meta_object import MetaObject
from .meta.core.object.object_constants import OBJECT_ATTR_DISCRIMINATOR, OBJECT_SUBTYPE_ENTITY
from .meta.meta_data import MetaData
from .meta.persistence.source.meta_source import MetaSource
from .meta.persistence.source.source_constants import SOURCE_ROLE_PRIMARY
from .shared.base_types import TYPE_IDENTITY, TYPE_INDEX, TYPE_VALIDATOR
from .source_resolution import primary_rdb_source, source_address_key


def shared_table_base(obj: MetaData) -> MetaObject | None:
    """The entity whose table *obj* shares through ``extends``, or ``None`` when *obj* owns its
    table, has none, or is part of a TPH hierarchy. For a chain of extensions it is the entity
    at the top, the one that owns the table.

    An extension that declares something the base's table would have to store (a field that is not
    derived, a key, an index, an enforced reference, a validator), new or redeclared, does not
    share it."""
    if not _is_stored_entity_candidate(obj):
        return None
    bases: list[MetaObject] = []
    ancestor = obj.super_data
    while ancestor is not None:
        if _is_stored_entity_candidate(ancestor):
            bases.append(ancestor)
        ancestor = ancestor.super_data
    if not bases or obj.get_meta_attr(OBJECT_ATTR_DISCRIMINATOR) is not None:
        return None
    address = _table_address(obj)
    if address is None:
        return None
    owner = next((b for b in reversed(bases) if _table_address(b) == address), None)
    return owner if owner is not None and _adds_nothing_stored(obj, owner) else None


def _is_stored_entity_candidate(node: MetaData) -> TypeGuard[MetaObject]:
    return isinstance(node, MetaObject) and node.sub_type == OBJECT_SUBTYPE_ENTITY and not node.is_abstract


def _table_address(obj: MetaObject) -> str | None:
    # ADR-0039: resolving - the table may be the inherited one.
    if not any(
        isinstance(c, MetaSource) and c.role() == SOURCE_ROLE_PRIMARY and c.is_writable() for c in obj.children()
    ):
        return None
    source = primary_rdb_source(obj)
    return None if source is None else source_address_key(source)


def _adds_nothing_stored(obj: MetaObject, base: MetaObject) -> bool:
    # Only the inherited node itself is already stored: a redeclaration may shape the column or
    # constraint differently.
    inherited = set(base.children())
    stored: list[MetaData] = [f for f in obj.fields() if not f.is_derived()]
    stored += [c for c in obj.children() if _is_constraint(c)]
    return all(n in inherited for n in stored)


def _is_constraint(node: MetaData) -> bool:
    """A node the table carries as a key, an index, a foreign key or a check."""
    if node.type in (TYPE_INDEX, TYPE_VALIDATOR):
        return True
    return node.type == TYPE_IDENTITY and not (
        node.sub_type == IDENTITY_SUBTYPE_REFERENCE
        and node.get_meta_attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is False
    )
