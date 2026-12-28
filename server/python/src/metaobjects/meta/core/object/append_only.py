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
    IDENTITY_ATTR_FIELDS,
    IDENTITY_REFERENCE_ATTR_ENFORCE,
    IDENTITY_SUBTYPE_REFERENCE,
)
from ..relationship.relationship_constants import (
    ON_DELETE_DEFAULT_BY_SUBTYPE,
    RELATIONSHIP_ATTR_CARDINALITY,
    RELATIONSHIP_ATTR_OBJECT_REF,
    RELATIONSHIP_ATTR_ON_DELETE,
    RELATIONSHIP_ATTR_SOURCE_REF_FIELD,
    RELATIONSHIP_ATTR_THROUGH,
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
_PAIRING_SUFFIXES = ("reference", "ref", "id", "key")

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


def _effective_references(obj: "MetaData") -> list["MetaData"]:
    # ADR-0039: resolving — inherited identity.reference declarations count on the concrete entity.
    return [
        c
        for c in obj.children()
        if c.type == TYPE_IDENTITY and c.sub_type == IDENTITY_SUBTYPE_REFERENCE
    ]


def _effective_relationships(obj: "MetaData") -> list["MetaData"]:
    # ADR-0039: resolving — inherited relationship declarations count on the concrete entity.
    return [c for c in obj.children() if c.type == TYPE_RELATIONSHIP]


def _all_references_to(child: "MetaData", parent: "MetaData") -> list["MetaData"]:
    return [
        ref
        for ref in _effective_references(child)
        if ref_target(ref, _IDENTITY_ATTR_REFERENCES) is parent
    ]


def _enforced_references_to(child: "MetaData", parent: "MetaData") -> list["MetaData"]:
    return [
        ref
        for ref in _all_references_to(child, parent)
        if ref.get_meta_attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is not False
    ]


def _effective_on_delete(rel: "MetaData") -> str | None:
    explicit = rel.get_meta_attr(RELATIONSHIP_ATTR_ON_DELETE)
    if isinstance(explicit, str) and explicit:
        return explicit
    return ON_DELETE_DEFAULT_BY_SUBTYPE.get(rel.sub_type)


def _ref_fk_field(ref: "MetaData") -> str | None:
    raw = ref.get_meta_attr(IDENTITY_ATTR_FIELDS)
    if isinstance(raw, (list, tuple)):
        for item in raw:
            if isinstance(item, str) and item:
                return item
        return None
    if isinstance(raw, str):
        for part in raw.split(","):
            trimmed = part.strip()
            if trimmed:
                return trimmed
    return None


def _strip_one_suffix(value: str) -> str:
    for suffix in _PAIRING_SUFFIXES:
        if len(value) > len(suffix) and value.endswith(suffix):
            return value[: -len(suffix)]
    return value


def _reference_pairing_keys(ref: "MetaData") -> set[str]:
    keys: set[str] = set()
    for val in (ref.name, _ref_fk_field(ref)):
        if val:
            lower = val.lower()
            keys.add(lower)
            keys.add(_strip_one_suffix(lower))
    return keys


def _resolve_relationship_reference(
    holder: "MetaData",
    relationship_name: str,
    target_entity: "MetaData",
    source_ref_field: str | None,
) -> "MetaData | None":
    candidates = [
        ref
        for ref in _effective_references(holder)
        if _ref_fk_field(ref) is not None and ref_target(ref, _IDENTITY_ATTR_REFERENCES) is target_entity
    ]
    if not candidates:
        return None
    if len(candidates) == 1:
        return candidates[0]
    if source_ref_field:
        for c in candidates:
            if _ref_fk_field(c) == source_ref_field:
                return c
        return None
    wanted = relationship_name.lower()
    paired = [c for c in candidates if wanted in _reference_pairing_keys(c)]
    return paired[0] if len(paired) == 1 else None


def _find_sibling_relationship(
    child: "MetaData", ref: "MetaData", parent: "MetaData"
) -> "MetaData | None":
    for r in _effective_relationships(child):
        if r.get_meta_attr(RELATIONSHIP_ATTR_THROUGH) is not None:
            continue
        if ref_target(r, RELATIONSHIP_ATTR_OBJECT_REF) is not parent:
            continue
        srf = r.get_meta_attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD)
        source_ref_field = srf if isinstance(srf, str) and srf else None
        if _resolve_relationship_reference(child, r.name, parent, source_ref_field) is ref:
            return r
    return None


def _find_reverse_relationship(
    child: "MetaData", ref: "MetaData", parent: "MetaData"
) -> "MetaData | None":
    enforced = _enforced_references_to(child, parent)
    if len(enforced) != 1 or enforced[0] is not ref:
        return None
    reverse = [
        r
        for r in _effective_relationships(parent)
        if r.get_meta_attr(RELATIONSHIP_ATTR_THROUGH) is None
        and ref_target(r, RELATIONSHIP_ATTR_OBJECT_REF) is child
    ]
    return reverse[0] if len(reverse) == 1 else None


def _has_non_through_relationship_to(owner: "MetaData", target: "MetaData") -> bool:
    return any(
        r.get_meta_attr(RELATIONSHIP_ATTR_THROUGH) is None
        and ref_target(r, RELATIONSHIP_ATTR_OBJECT_REF) is target
        for r in _effective_relationships(owner)
    )


def _is_to_one(card: object) -> bool:
    return isinstance(card, str) and card.lower() in ("one", "many-to-one", "one-to-one")


def _is_to_many(card: object) -> bool:
    return isinstance(card, str) and card.lower() in ("many", "one-to-many")


def _finding_for(owner: "MetaData", member: "MetaData", message: str) -> ModelRuleFinding:
    if member.parent is owner:
        return ModelRuleFinding(
            severity=MODEL_RULE_SEVERITY_WARN,
            code=WARN_APPEND_ONLY_CASCADE_DELETE,
            node=member,
            message=message,
        )
    from ....rules_check import rules_address

    return ModelRuleFinding(
        severity=MODEL_RULE_SEVERITY_WARN,
        code=WARN_APPEND_ONLY_CASCADE_DELETE,
        path=f"{rules_address(owner)}.{member.name}",
        message=message,
    )


def _check_enforced_reference(
    child: "MetaData", ref: "MetaData", out: list[ModelRuleFinding]
) -> None:
    if ref.get_meta_attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is False:
        return

    # Tier 1: explicit @onDelete directly on the identity.reference governs.
    ref_on_delete = ref.get_meta_attr(_IDENTITY_ATTR_ON_DELETE)
    if isinstance(ref_on_delete, str) and ref_on_delete:
        if ref_on_delete == _REFERENTIAL_ACTION_CASCADE:
            target = ref_target(ref, _IDENTITY_ATTR_REFERENCES)
            target_name = (
                target.name
                if target is not None
                else ref.get_meta_attr(_IDENTITY_ATTR_REFERENCES) or ""
            )
            out.append(
                _finding_for(
                    child,
                    ref,
                    f'reference "{ref.name}" on append-only entity "{child.name}" sets @onDelete: cascade to '
                    f'"{target_name}", which would delete rows of "{child.name}" when a "{target_name}" is '
                    "deleted. Set @onDelete: restrict (or no-action) instead.",
                )
            )
        return

    parent = ref_target(ref, _IDENTITY_ATTR_REFERENCES)
    if parent is None or parent.type != TYPE_OBJECT or parent.sub_type != OBJECT_SUBTYPE_ENTITY:
        return

    # Tier 2: correlated sibling relationship on `child` governs over any parent-side relationship.
    sibling = _find_sibling_relationship(child, ref, parent)
    if sibling is not None:
        if _effective_on_delete(sibling) == _REFERENTIAL_ACTION_CASCADE:
            out.append(
                _finding_for(
                    child,
                    sibling,
                    f'relationship "{sibling.name}" on append-only entity "{child.name}" has delete rule '
                    f'"cascade" to "{parent.name}", which would delete rows of "{child.name}" when a '
                    f'"{parent.name}" is deleted. Set @onDelete: restrict (or no-action) instead.',
                )
            )
        return

    # Tier 3: correlated reverse relationship on `parent`.
    reverse = _find_reverse_relationship(child, ref, parent)
    if reverse is not None and _effective_on_delete(reverse) == _REFERENTIAL_ACTION_CASCADE:
        out.append(
            _finding_for(
                parent,
                reverse,
                f'relationship "{reverse.name}" on "{parent.name}" has delete rule "cascade" targeting '
                f'append-only entity "{child.name}", which would delete rows of "{child.name}" when '
                f'a "{parent.name}" is deleted. Set @onDelete: restrict (or no-action) instead.',
            )
        )


def _check_conceptual_relationship(
    owner: "MetaData", rel: "MetaData", root: "MetaData", out: list[ModelRuleFinding]
) -> None:
    # M:N relationships delegate FKs to the junction entity's own references.
    if rel.get_meta_attr(RELATIONSHIP_ATTR_THROUGH) is not None:
        return
    if _effective_on_delete(rel) != _REFERENTIAL_ACTION_CASCADE:
        return
    target = ref_target(rel, RELATIONSHIP_ATTR_OBJECT_REF)
    if (
        target is None
        or target.type != TYPE_OBJECT
        or target.sub_type != OBJECT_SUBTYPE_ENTITY
        or target.is_abstract
    ):
        return

    # Pairs with any identity.reference are governed solely by the FK pass above.
    if _all_references_to(owner, target) or _all_references_to(target, owner):
        return

    card = rel.get_meta_attr(RELATIONSHIP_ATTR_CARDINALITY)
    if (_is_to_many(card) or not _is_to_one(card)) and is_append_only(target, root):  # type: ignore[arg-type]
        if _has_non_through_relationship_to(target, owner):
            return
        out.append(
            _finding_for(
                owner,
                rel,
                f'relationship "{rel.name}" on "{owner.name}" has delete rule "cascade" targeting '
                f'append-only entity "{target.name}", which would delete rows of "{target.name}" when '
                f'a "{owner.name}" is deleted. Set @onDelete: restrict (or no-action) instead.',
            )
        )
        return

    if _is_to_one(card) and is_append_only(owner, root):  # type: ignore[arg-type]
        out.append(
            _finding_for(
                owner,
                rel,
                f'relationship "{rel.name}" on append-only entity "{owner.name}" has delete rule '
                f'"cascade" to "{target.name}", which would delete rows of "{owner.name}" when a '
                f'"{target.name}" is deleted. Set @onDelete: restrict (or no-action) instead.',
            )
        )


class _AppendOnlyCascadeDeleteRule:
    """Core model rule: advises when a relationship or reference delete rule would cascade-delete
    rows of an ``@appendOnly`` entity."""

    id = APPEND_ONLY_CASCADE_DELETE_RULE_ID

    def check(self, root: "MetaData", context: ModelRuleContext) -> list[ModelRuleFinding]:  # noqa: ARG002
        from ..systems.systems_rules import is_own_top_level

        out: list[ModelRuleFinding] = []
        # ADR-0039: concrete entities hold tables; walk their effective (resolving) references and relationships.
        for top in root.own_children():
            if not is_own_top_level(root, top):
                continue
            if top.type != TYPE_OBJECT or top.sub_type != OBJECT_SUBTYPE_ENTITY or top.is_abstract:
                continue

            if is_append_only(top, root):  # type: ignore[arg-type]
                for ref in _effective_references(top):
                    _check_enforced_reference(top, ref, out)
            for rel in _effective_relationships(top):
                _check_conceptual_relationship(top, rel, root, out)
        return out


APPEND_ONLY_CASCADE_DELETE_RULE = _AppendOnlyCascadeDeleteRule()
