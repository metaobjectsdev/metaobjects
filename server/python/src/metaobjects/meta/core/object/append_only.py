"""Append-only objects (ADR-0074): an ``object.entity`` carrying ``@appendOnly: true``.

Inherited via ``extends`` like any attribute (ADR-0039 resolving accessor), and objects that
share one table (a TPH hierarchy or two entities mapping to the same primary ``source.rdb``
table) are append-only together. Also defines the core model rule
``append-only-cascade-delete`` (``WARN_APPEND_ONLY_CASCADE_DELETE``).
"""
from __future__ import annotations

import weakref
from typing import TYPE_CHECKING

from .object_constants import (
    OBJECT_ATTR_APPEND_ONLY,
    OBJECT_ATTR_DISCRIMINATOR,
    OBJECT_SUBTYPE_ENTITY,
)
from ..identity.identity_constants import IDENTITY_SUBTYPE_REFERENCE
from ..relationship.relationship_constants import (
    RELATIONSHIP_ATTR_OBJECT_REF,
    RELATIONSHIP_ATTR_ON_DELETE,
    RELATIONSHIP_SUBTYPE_COMPOSITION,
)
from ...persistence.source.source_constants import (
    SOURCE_ATTR_RESOURCE,
    SOURCE_ROLE_PRIMARY,
    SOURCE_SUBTYPE_RDB,
)
from ....model_rules import MODEL_RULE_SEVERITY_WARN, ModelRuleContext, ModelRuleFinding
from ....naming_refs import ref_target
from ....shared.base_types import TYPE_IDENTITY, TYPE_OBJECT, TYPE_RELATIONSHIP, TYPE_SOURCE

if TYPE_CHECKING:
    from ...meta_data import MetaData
    from .meta_object import MetaObject

#: A relationship or reference delete rule would cascade-delete rows of an @appendOnly entity.
WARN_APPEND_ONLY_CASCADE_DELETE = "WARN_APPEND_ONLY_CASCADE_DELETE"

#: The rule id registered under ``metaobjects-core-types``.
APPEND_ONLY_CASCADE_DELETE_RULE_ID = "append-only-cascade-delete"

_REFERENTIAL_ACTION_CASCADE = "cascade"
_IDENTITY_ATTR_ON_DELETE = "onDelete"
_IDENTITY_ATTR_REFERENCES = "references"

_INDEX_CACHE: "weakref.WeakKeyDictionary[MetaData, tuple[set[int], set[tuple[str, str, str]]]]" = (
    weakref.WeakKeyDictionary()
)


def _root_of(node: "MetaData") -> "MetaData | None":
    cur: MetaData | None = node
    while cur is not None and cur.parent is not None:
        cur = cur.parent
    return cur


def _storage_level(obj: "MetaObject") -> "MetaObject":
    # ADR-0039 sanctioned own: @discriminator identifies the hierarchy level owning the table.
    cur: MetaData | None = obj
    while cur is not None:
        d = cur.attr(OBJECT_ATTR_DISCRIMINATOR)
        if isinstance(d, str) and d:
            return cur  # type: ignore[return-value]
        cur = cur.super_data
    return obj


def _is_tph_level(obj: "MetaObject") -> bool:
    d = _storage_level(obj).attr(OBJECT_ATTR_DISCRIMINATOR)
    return isinstance(d, str) and bool(d)


def _primary_table_key(obj: "MetaObject") -> tuple[str, str, str] | None:
    # ADR-0039: resolving — children() walks the extends chain.
    for child in obj.children():
        if child.type != TYPE_SOURCE or child.sub_type != SOURCE_SUBTYPE_RDB:
            continue
        role = getattr(child, "role", lambda: SOURCE_ROLE_PRIMARY)()
        if role != SOURCE_ROLE_PRIMARY:
            continue
        is_writable = getattr(child, "is_writable", lambda: True)()
        if not is_writable:
            continue
        resource = child.get_meta_attr(SOURCE_ATTR_RESOURCE)
        res_s = resource if isinstance(resource, str) else ""
        schema = getattr(child, "schema", lambda: None)() or ""
        table = getattr(child, "physical_name", lambda: "")() or ""
        if not table:
            return None
        return (res_s, schema, table)
    return None


def _index_of(root: "MetaData") -> tuple[set[int], set[tuple[str, str, str]]]:
    cached = _INDEX_CACHE.get(root)
    if cached is not None:
        return cached
    tph_levels: set[int] = set()
    tables: set[tuple[str, str, str]] = set()
    for child in root.own_children():
        if child.type != TYPE_OBJECT or child.sub_type != OBJECT_SUBTYPE_ENTITY:
            continue
        # ADR-0039: resolving — inherited @appendOnly: true counts.
        if child.get_meta_attr(OBJECT_ATTR_APPEND_ONLY) is not True:
            continue
        if _is_tph_level(child):  # type: ignore[arg-type]
            tph_levels.add(id(_storage_level(child)))  # type: ignore[arg-type]
        if not child.is_abstract:
            key = _primary_table_key(child)  # type: ignore[arg-type]
            if key is not None:
                tables.add(key)
    idx = (tph_levels, tables)
    try:
        _INDEX_CACHE[root] = idx
    except TypeError:
        pass
    return idx


def is_append_only(obj: "MetaObject", root: "MetaData | None" = None) -> bool:
    """True for an ``object.entity`` carrying ``@appendOnly: true`` (directly or via
    ``extends``), or sharing a table with one (TPH hierarchy or same primary ``source.rdb`` table)."""
    if obj.type != TYPE_OBJECT or obj.sub_type != OBJECT_SUBTYPE_ENTITY:
        return False
    # ADR-0039: resolving — inherited @appendOnly: true counts.
    if obj.get_meta_attr(OBJECT_ATTR_APPEND_ONLY) is True:
        return True
    resolved_root = root if root is not None else _root_of(obj)
    if resolved_root is None:
        return False
    tph_levels, tables = _index_of(resolved_root)
    if tph_levels and _is_tph_level(obj) and id(_storage_level(obj)) in tph_levels:
        return True
    if tables and not obj.is_abstract:
        key = _primary_table_key(obj)
        if key is not None and key in tables:
            return True
    return False


class _AppendOnlyCascadeDeleteRule:
    """Core model rule: advises when a relationship or reference delete rule would cascade-delete
    rows of an ``@appendOnly`` entity."""

    id = APPEND_ONLY_CASCADE_DELETE_RULE_ID

    def check(self, root: "MetaData", context: ModelRuleContext) -> list[ModelRuleFinding]:  # noqa: ARG002
        from ..systems.systems_rules import is_own_top_level

        out: list[ModelRuleFinding] = []
        # ADR-0039 sanctioned own: report each relationship / reference once on its declaring object.
        for top in root.own_children():
            if not is_own_top_level(root, top):
                continue
            if top.type != TYPE_OBJECT:
                continue

            for child in top.own_children():
                if child.type == TYPE_RELATIONSHIP:
                    explicit = child.get_meta_attr(RELATIONSHIP_ATTR_ON_DELETE)
                    effective = (
                        explicit
                        if isinstance(explicit, str)
                        else (
                            _REFERENTIAL_ACTION_CASCADE
                            if child.sub_type == RELATIONSHIP_SUBTYPE_COMPOSITION
                            else None
                        )
                    )
                    if effective != _REFERENTIAL_ACTION_CASCADE:
                        continue
                    target = ref_target(child, RELATIONSHIP_ATTR_OBJECT_REF)
                    if target is None or not is_append_only(target, root):  # type: ignore[arg-type]
                        continue
                    why = (
                        'declares @onDelete: "cascade"'
                        if isinstance(explicit, str)
                        else 'is a relationship.composition (default @onDelete: "cascade")'
                    )
                    out.append(
                        ModelRuleFinding(
                            severity=MODEL_RULE_SEVERITY_WARN,
                            code=WARN_APPEND_ONLY_CASCADE_DELETE,
                            node=child,
                            message=(
                                f'relationship "{child.name}" on "{top.name}" {why} targeting '
                                f'@appendOnly entity "{target.name}"; deleting a parent row would '
                                'cascade-delete append-only rows. Set @onDelete: "restrict" or '
                                '"setNull" (or use relationship.association).'
                            ),
                        )
                    )
                elif (
                    child.type == TYPE_IDENTITY
                    and child.sub_type == IDENTITY_SUBTYPE_REFERENCE
                    and is_append_only(top, root)  # type: ignore[arg-type]
                ):
                    on_delete = child.get_meta_attr(_IDENTITY_ATTR_ON_DELETE)
                    if on_delete != _REFERENTIAL_ACTION_CASCADE:
                        continue
                    target_name = child.get_meta_attr(_IDENTITY_ATTR_REFERENCES) or "its parent"
                    out.append(
                        ModelRuleFinding(
                            severity=MODEL_RULE_SEVERITY_WARN,
                            code=WARN_APPEND_ONLY_CASCADE_DELETE,
                            node=child,
                            message=(
                                f'identity.reference "{child.name}" on @appendOnly entity "{top.name}" '
                                f'declares @onDelete: "cascade" to "{target_name}"; deleting a parent row '
                                'would cascade-delete append-only rows. Set @onDelete: "restrict" or "setNull".'
                            ),
                        )
                    )
        return out


APPEND_ONLY_CASCADE_DELETE_RULE = _AppendOnlyCascadeDeleteRule()
