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
from ..identity.identity_constants import (
    IDENTITY_REFERENCE_ATTR_ENFORCE,
    IDENTITY_SUBTYPE_REFERENCE,
)
from ..relationship.relationship_constants import (
    RELATIONSHIP_ATTR_CARDINALITY,
    RELATIONSHIP_ATTR_OBJECT_REF,
    RELATIONSHIP_ATTR_ON_DELETE,
    RELATIONSHIP_ATTR_THROUGH,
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


def _references_to(child: "MetaData", parent: "MetaData") -> list["MetaData"]:
    # ADR-0039: resolving, an inherited identity.reference is a foreign key too.
    return [
        ref
        for ref in child.children()
        if ref.type == TYPE_IDENTITY
        and ref.sub_type == IDENTITY_SUBTYPE_REFERENCE
        and ref.get_meta_attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is not False
        and ref_target(ref, _IDENTITY_ATTR_REFERENCES) is parent
    ]


def _overridden_away_from_cascade(child: "MetaData", parent: "MetaData") -> bool:
    """True when every enforced FK from *child* to *parent* overrides ``@onDelete`` away from cascade."""
    actions = [ref.get_meta_attr(_IDENTITY_ATTR_ON_DELETE) for ref in _references_to(child, parent)]
    return bool(actions) and all(
        isinstance(a, str) and a and a != _REFERENTIAL_ACTION_CASCADE for a in actions
    )


def _is_to_one(card: object) -> bool:
    return isinstance(card, str) and card.lower() in ("one", "many-to-one", "one-to-one")


def _is_to_many(card: object) -> bool:
    return isinstance(card, str) and card.lower() in ("many", "one-to-many")


def _check_relationship(
    owner: "MetaData", rel: "MetaData", root: "MetaData", out: list[ModelRuleFinding]
) -> None:
    # M:N relationships delegate FKs to the junction entity's own references.
    if rel.get_meta_attr(RELATIONSHIP_ATTR_THROUGH) is not None:
        return
    explicit = rel.get_meta_attr(RELATIONSHIP_ATTR_ON_DELETE)
    if isinstance(explicit, str) and explicit:
        effective: str | None = explicit
    elif rel.sub_type == RELATIONSHIP_SUBTYPE_COMPOSITION:
        effective = _REFERENTIAL_ACTION_CASCADE
    else:
        effective = None
    if effective != _REFERENTIAL_ACTION_CASCADE:
        return
    target = ref_target(rel, RELATIONSHIP_ATTR_OBJECT_REF)
    if target is None or target.type != TYPE_OBJECT or target.sub_type != OBJECT_SUBTYPE_ENTITY:
        return

    card = rel.get_meta_attr(RELATIONSHIP_ATTR_CARDINALITY)
    owner_holds_fk = bool(_references_to(owner, target))
    target_holds_fk = bool(_references_to(target, owner))

    # Parent-side relationship: deleting `owner` would cascade-delete rows of append-only `target`.
    parent_to_child = (
        _is_to_many(card)
        or (target_holds_fk and not owner_holds_fk)
        or (not _is_to_one(card) and not owner_holds_fk)
    )
    if (
        parent_to_child
        and is_append_only(target, root)  # type: ignore[arg-type]
        and not _overridden_away_from_cascade(target, owner)
    ):
        out.append(
            ModelRuleFinding(
                severity=MODEL_RULE_SEVERITY_WARN,
                code=WARN_APPEND_ONLY_CASCADE_DELETE,
                node=rel,
                message=(
                    f'relationship "{rel.name}" on "{owner.name}" has delete rule "cascade" targeting '
                    f'append-only entity "{target.name}", which would delete rows of "{target.name}" when '
                    f'a "{owner.name}" is deleted. Set @onDelete: restrict (or no-action) instead.'
                ),
            )
        )
        return

    # Child-side relationship: deleting `target` would cascade-delete rows of append-only `owner`.
    child_to_parent = (_is_to_one(card) and (not target_holds_fk or owner_holds_fk)) or (
        owner_holds_fk and not _is_to_many(card)
    )
    if (
        child_to_parent
        and is_append_only(owner, root)  # type: ignore[arg-type]
        and not _overridden_away_from_cascade(owner, target)
    ):
        out.append(
            ModelRuleFinding(
                severity=MODEL_RULE_SEVERITY_WARN,
                code=WARN_APPEND_ONLY_CASCADE_DELETE,
                node=rel,
                message=(
                    f'relationship "{rel.name}" on append-only entity "{owner.name}" has delete rule '
                    f'"cascade" to "{target.name}", which would delete rows of "{owner.name}" when a '
                    f'"{target.name}" is deleted. Set @onDelete: restrict (or no-action) instead.'
                ),
            )
        )


def _check_reference(owner: "MetaData", ref: "MetaData", out: list[ModelRuleFinding]) -> None:
    if ref.get_meta_attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is False:
        return
    if ref.get_meta_attr(_IDENTITY_ATTR_ON_DELETE) != _REFERENTIAL_ACTION_CASCADE:
        return
    target = ref_target(ref, _IDENTITY_ATTR_REFERENCES)
    target_name = target.name if target is not None else ref.get_meta_attr(_IDENTITY_ATTR_REFERENCES) or ""
    out.append(
        ModelRuleFinding(
            severity=MODEL_RULE_SEVERITY_WARN,
            code=WARN_APPEND_ONLY_CASCADE_DELETE,
            node=ref,
            message=(
                f'reference "{ref.name}" on append-only entity "{owner.name}" sets @onDelete: cascade to '
                f'"{target_name}", which would delete rows of "{owner.name}" when a "{target_name}" is '
                'deleted. Set @onDelete: restrict (or no-action) instead.'
            ),
        )
    )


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
            if top.type != TYPE_OBJECT or top.sub_type != OBJECT_SUBTYPE_ENTITY:
                continue
            append_only = is_append_only(top, root)  # type: ignore[arg-type]

            for child in top.own_children():
                if child.type == TYPE_RELATIONSHIP:
                    _check_relationship(top, child, root, out)
                elif (
                    append_only
                    and child.type == TYPE_IDENTITY
                    and child.sub_type == IDENTITY_SUBTYPE_REFERENCE
                ):
                    _check_reference(top, child, out)
        return out


APPEND_ONLY_CASCADE_DELETE_RULE = _AppendOnlyCascadeDeleteRule()
