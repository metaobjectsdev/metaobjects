"""Which entity's table an extending entity stores its rows in.

Ported from ``typescript/packages/metadata/src/persistence/source/shared-table.ts``.

An entity that extends a stored entity and adds only a read-only source has no table of its
own: its rows are the base's rows, read through one more view. Repeating the base's
``source.rdb`` says the same thing.
"""

from __future__ import annotations

from typing import TypeGuard

from .meta.core.field import field_constants as fc
from .meta.core.field.meta_field import MetaField
from .meta.core.identity import identity_constants as ic
from .meta.core.object.meta_object import MetaObject
from .meta.core.object.object_constants import OBJECT_ATTR_DISCRIMINATOR, OBJECT_SUBTYPE_ENTITY
from .meta.core.relationship import relationship_constants as rc
from .meta.core.validator import validator_constants as vc
from .meta.meta_data import MetaData
from .meta.persistence.db import db_constants as dbc
from .meta.persistence.source.meta_source import MetaSource
from .meta.persistence.source.source_constants import SOURCE_ROLE_PRIMARY
from .shared.base_types import TYPE_FIELD, TYPE_IDENTITY, TYPE_INDEX, TYPE_RELATIONSHIP, TYPE_VALIDATOR
from .source_resolution import primary_rdb_source, source_address_key

# The attributes that shape a column, a key, an index, a foreign key or a check. A redeclared node
# may differ from the base's in any other attribute and still be the base's column. Every port
# holds the same list (``fixtures/shared-table-conformance/``).
_STORAGE_ATTRS = (
    fc.FIELD_ATTR_COLUMN, dbc.FIELD_ATTR_DB_COLUMN_TYPE, dbc.FIELD_ATTR_DB_DEFAULT, dbc.FIELD_ATTR_DB_INDEXED,
    fc.FIELD_ATTR_FLATTENED_COLUMN_PREFIX, fc.FIELD_ATTR_DEFAULT, fc.FIELD_ATTR_REQUIRED,
    fc.FIELD_ATTR_MAX_LENGTH, fc.FIELD_ATTR_PRECISION, fc.FIELD_ATTR_SCALE, fc.FIELD_ATTR_STORAGE,
    fc.FIELD_ATTR_OBJECT_REF, fc.FIELD_ATTR_VALUE_TYPE, fc.FIELD_ATTR_VALUES, fc.FIELD_ATTR_INT_VALUE_MAP,
    fc.FIELD_ATTR_STRING_VALUE_MAP, dbc.FIELD_ATTR_LOCAL_TIME, fc.FIELD_ATTR_LENIENT, fc.FIELD_ATTR_UNIQUE,
    fc.FIELD_ATTR_AUTO_SET,
    # `fields` and `constraintName` are one name on identities, indexes and validators.
    ic.IDENTITY_ATTR_FIELDS, dbc.IDENTITY_REFERENCE_ATTR_CONSTRAINT_NAME, dbc.IDENTITY_SECONDARY_ATTR_EXPR,
    dbc.IDENTITY_SECONDARY_ATTR_WHERE, dbc.IDENTITY_SECONDARY_ATTR_ORDERS, dbc.IDENTITY_SECONDARY_ATTR_USING,
    ic.IDENTITY_ATTR_GENERATION, dbc.IDENTITY_PRIMARY_ATTR_SEQUENCE_NAME,
    dbc.IDENTITY_PRIMARY_ATTR_SEQUENCE_START, ic.IDENTITY_REFERENCE_ATTR_REFERENCES,
    ic.IDENTITY_REFERENCE_ATTR_ENFORCE, dbc.IDENTITY_REFERENCE_ATTR_ON_DELETE,
    dbc.IDENTITY_REFERENCE_ATTR_ON_UPDATE,
    vc.VALIDATOR_ATTR_DB_CHECK, vc.VALIDATOR_ATTR_MIN, vc.VALIDATOR_ATTR_MAX, vc.VALIDATOR_ATTR_PATTERN,
    vc.VALIDATOR_ATTR_LEFT, vc.VALIDATOR_ATTR_OP, vc.VALIDATOR_ATTR_RIGHT, vc.VALIDATOR_ATTR_FIELD,
    vc.VALIDATOR_ATTR_WHEN, vc.VALIDATOR_ATTR_EQUALS, vc.VALIDATOR_ATTR_CONDITION,
)


def shared_table_base(obj: MetaData) -> MetaObject | None:
    """The entity whose table *obj* shares through ``extends``, or ``None`` when *obj* owns its
    table, has none, or is part of a TPH hierarchy. For a chain of extensions it is the entity
    at the top, the one that owns the table.

    The extension must declare a read-only source of its own, and must store nothing the base's
    table does not. It may redeclare an inherited field or constraint whose column or constraint
    stays the base's, for example to give it a view."""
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
    # ADR-0039 own read: the question is whether THIS entity declares a view. An inherited one
    # reads the base's rows as the base, so the two would be one object under two names.
    if not any(isinstance(c, MetaSource) and c.is_read_only() for c in obj.own_children()):
        return None
    address = _table_address(obj)
    if address is None:
        return None
    owner = next((b for b in reversed(bases) if _table_address(b) == address), None)
    return owner if owner is not None and _stores_nothing_else(obj, owner) else None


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


def _stores_nothing_else(obj: MetaObject, base: MetaObject) -> bool:
    # ADR-0039: resolving - an inherited node is the base's own and differs in nothing.
    base_nodes = base.children()
    inherited = {id(n) for n in base_nodes}
    return all(id(n) in inherited or _is_stored_by(n, base_nodes) for n in obj.children())


def _is_stored_by(node: MetaData, base_nodes: list[MetaData]) -> bool:
    same = [b for b in base_nodes if b.type == node.type]
    if node.type == TYPE_VALIDATOR:
        # A validator may be unnamed, so it is matched by what it checks.
        return any(_stores_the_same(node, b) for b in same)
    counterpart = next((b for b in same if b.name == node.name), None)
    if counterpart is None:
        return not _is_stored(node)
    # A redeclared relationship always counts: its subtype alone decides a default delete action.
    if node.type != TYPE_RELATIONSHIP and not _is_stored(node) and not _is_stored(counterpart):
        return True
    return (
        _stores_the_same(node, counterpart)
        and node.resolved_is_array() == counterpart.resolved_is_array()
        and _is_derived(node) == _is_derived(counterpart)
        and _same_validators(node, counterpart)
    )


def _is_stored(node: MetaData) -> bool:
    """A node the table carries as a column, a key, an index, a foreign key or a check."""
    if node.type == TYPE_FIELD:
        return not _is_derived(node)
    if node.type == TYPE_IDENTITY:
        return not (
            node.sub_type == ic.IDENTITY_SUBTYPE_REFERENCE
            and node.get_meta_attr(ic.IDENTITY_REFERENCE_ATTR_ENFORCE) is False
        )
    if node.type == TYPE_RELATIONSHIP:
        # Navigation only, unless it sets the foreign key's action.
        return (
            node.get_meta_attr(rc.RELATIONSHIP_ATTR_ON_DELETE) is not None
            or node.get_meta_attr(rc.RELATIONSHIP_ATTR_ON_UPDATE) is not None
        )
    return node.type in (TYPE_INDEX, TYPE_VALIDATOR)


def _is_derived(node: MetaData) -> bool:
    return isinstance(node, MetaField) and node.is_derived()


def _stores_the_same(a: MetaData, b: MetaData) -> bool:
    return a.sub_type == b.sub_type and all(
        _same_value(a.get_meta_attr(name), b.get_meta_attr(name)) for name in _STORAGE_ATTRS
    )


def _same_value(a: object, b: object) -> bool:
    # Python alone holds True == 1.
    return a == b and isinstance(a, bool) == isinstance(b, bool)


def _same_validators(a: MetaData, b: MetaData) -> bool:
    xs, ys = ([c for c in n.children() if c.type == TYPE_VALIDATOR] for n in (a, b))
    return all(any(_stores_the_same(x, y) for y in ys) for x in xs) and all(
        any(_stores_the_same(x, y) for x in xs) for y in ys
    )
