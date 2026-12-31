"""FR-017 Tier 4 — codegen-side descriptor for a table-per-hierarchy (TPH) base.

Mirrors the C# ``TphPlan`` / TS ``tph-discriminator.ts``: an ``object.entity``
carrying ``@discriminator`` is the TPH base; concrete entities that ``extends`` it
and declare ``@discriminatorValue`` are its subtypes, all sharing ONE physical
table (single-table inheritance). The plan is the single source of truth every
TPH-aware generator reads, so the route-segment rule and subtype set never drift.

The per-subtype REST route segment is the ``@discriminatorValue`` lowercased
(``"Bridge"`` → ``bridge``, ``"BulkPermit"`` → ``bulkpermit``) — derived in exactly
one place (:func:`route_segment`).
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from metaobjects.wire_name_tables import renames
from metaobjects.meta.core.identity.identity_constants import (
    IDENTITY_REFERENCE_ATTR_REFERENCES,
    IDENTITY_SUBTYPE_REFERENCE,
)
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_constants import (
    OBJECT_ATTR_DISCRIMINATOR,
    OBJECT_ATTR_DISCRIMINATOR_VALUE,
    OBJECT_SUBTYPE_ENTITY,
)
from metaobjects.meta.core.relationship.relationship_constants import (
    CARDINALITY_MANY,
    RELATIONSHIP_ATTR_CARDINALITY,
    RELATIONSHIP_ATTR_OBJECT_REF,
    RELATIONSHIP_ATTR_SOURCE_REF_FIELD,
    RELATIONSHIP_ATTR_THROUGH,
)
from metaobjects.meta.core.relationship.relationship_references import (
    reference_fields,
    reference_pairing_keys,
)
from metaobjects.naming_refs import ref_target
from metaobjects.shared.base_types import TYPE_IDENTITY, TYPE_RELATIONSHIP


@dataclass(frozen=True)
class TphSubtypePlan:
    #: The concrete subtype entity.
    entity: MetaObject
    #: Its ``@discriminatorValue`` (e.g. ``"Bridge"``).
    value: str
    #: The per-subtype REST route segment (e.g. ``"bridge"``).
    route_segment: str


@dataclass(frozen=True)
class TphPlan:
    #: The discriminator base entity.
    base: MetaObject
    #: The discriminator field name (the base's ``@discriminator``).
    discriminator_field: str
    #: Concrete subtypes in stable (name-sorted) order.
    subtypes: list[TphSubtypePlan]


def route_segment(discriminator_value: str) -> str:
    """The per-subtype REST route segment — the ONE place this rule lives: the
    discriminator value lowercased."""
    return discriminator_value.lower()


def _discriminator_root(obj: MetaObject) -> MetaObject | None:
    """The nearest ``@discriminator``-bearing ancestor (or self), walking ``extends``."""
    cursor: MetaObject | None = obj
    while cursor is not None:
        # ADR-0039 sanctioned own: explicit super-resolution walk — @discriminator
        # is read own at each node while climbing the extends chain by hand.
        field = cursor.attr(OBJECT_ATTR_DISCRIMINATOR)
        if isinstance(field, str) and field:
            return cursor
        cursor = cursor.super_data  # type: ignore[assignment]
    return None


def tph_subtype_binding(obj: MetaObject) -> tuple[str, str] | None:
    """For a concrete TPH subtype, return ``(discriminator_field, discriminator_value)``
    — the field NAME inherited from the ``@discriminator`` base + this subtype's own
    ``@discriminatorValue``. ``None`` when *obj* is not a subtype. Used by the entity
    generator to pin the inherited discriminator field to a ``Literal`` on the subtype."""
    # ADR-0039 sanctioned own: @discriminatorValue is THIS subtype's own value.
    value = obj.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE)
    if not isinstance(value, str) or not value:
        return None
    root = _discriminator_root(obj)
    if root is None or root is obj:
        return None
    # ADR-0039 sanctioned own: @discriminator read on the located declaring base.
    field = root.attr(OBJECT_ATTR_DISCRIMINATOR)
    if not isinstance(field, str) or not field:
        return None
    return (field, value)


def is_tph_subtype(obj: MetaObject) -> bool:
    """True when *obj* is a concrete TPH subtype: it declares ``@discriminatorValue``
    and (transitively) extends a ``@discriminator``-bearing base. Such an entity emits
    NO standalone table/router — it is folded into the base's single table."""
    # ADR-0039 sanctioned own: @discriminatorValue is THIS subtype's own value.
    value = obj.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE)
    if not isinstance(value, str) or not value:
        return False
    root = _discriminator_root(obj)
    return root is not None and root is not obj


def tph_plan_for(base: MetaObject, object_index: dict[str, MetaObject]) -> TphPlan | None:
    """The :class:`TphPlan` for a discriminator base, or ``None`` when *base* is not a
    discriminator base (no ``@discriminator``, or no concrete subtypes)."""
    # ADR-0039 sanctioned own: a discriminator base is the node that OWN-declares
    # @discriminator; we ask each candidate whether it declares one directly.
    disc_field = base.attr(OBJECT_ATTR_DISCRIMINATOR)
    if not isinstance(disc_field, str) or not disc_field:
        return None
    subtypes: list[TphSubtypePlan] = []
    for obj in object_index.values():
        if obj is base or getattr(obj, "is_abstract", False):
            continue
        # ADR-0039 sanctioned own: @discriminatorValue is each subtype's own value.
        value = obj.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE)
        if not isinstance(value, str) or not value:
            continue
        # Walk the extends chain looking for `base`.
        cursor = obj.super_data
        found = False
        while cursor is not None:
            if cursor is base:
                found = True
                break
            cursor = cursor.super_data
        if found:
            subtypes.append(TphSubtypePlan(obj, value, route_segment(value)))
    if not subtypes:
        return None
    subtypes.sort(key=lambda s: s.entity.name)
    return TphPlan(base, disc_field, subtypes)


def is_tph_base(obj: MetaObject, object_index: dict[str, MetaObject]) -> bool:
    """True when *obj* carries ``@discriminator`` AND has at least one concrete subtype."""
    return tph_plan_for(obj, object_index) is not None


def tph_credential_names(entity: MetaObject, object_index: dict[str, MetaObject]) -> frozenset[str]:
    """The names of the columns any declaration in *entity*'s TPH hierarchy marks as a
    credential (``view.password``). One table backs the base and every subtype, so a name a
    sibling subtype hides is no more filterable or sortable here than there. Empty when
    *entity* is not part of a TPH hierarchy."""
    from metaobjects.meta.core.field.credential import is_credential_field

    base = _discriminator_root(entity)
    plan = tph_plan_for(base, object_index) if base is not None else None
    if plan is None:
        return frozenset()
    members = [plan.base, *(st.entity for st in plan.subtypes)]
    return frozenset(f.name for m in members for f in m.fields() if is_credential_field(f))


def _resolve_inverse_fk_field(
    source: MetaObject, rel: Any, target: MetaObject
) -> str | None:
    """Single-field FK on *target* pointing back to *source* (or its lineage) for a 1:N to-many."""
    lineage: list[Any] = []
    cur: Any = source
    while cur is not None and all(cur is not seen for seen in lineage):
        lineage.append(cur)
        cur = cur.super_data

    candidates: list[tuple[Any, str]] = []
    for child in target.children():
        if child.type != TYPE_IDENTITY or child.sub_type != IDENTITY_SUBTYPE_REFERENCE:
            continue
        fields = reference_fields(child)
        if len(fields) != 1:
            continue
        ref_obj = ref_target(child, IDENTITY_REFERENCE_ATTR_REFERENCES)
        if ref_obj is not None and any(ref_obj is anc for anc in lineage):
            candidates.append((child, fields[0]))

    if not candidates:
        return None
    if len(candidates) == 1:
        return candidates[0][1]

    declared = rel.get_meta_attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD)
    if isinstance(declared, str) and declared:
        for _, field_name in candidates:
            if field_name == declared:
                return field_name

    wanted = rel.name.lower()
    paired = [field_name for ref, field_name in candidates if wanted in reference_pairing_keys(ref)]
    if len(paired) == 1:
        return paired[0]

    for ref, field_name in candidates:
        if ref_target(ref, IDENTITY_REFERENCE_ATTR_REFERENCES) is source:
            return field_name
    return candidates[0][1]


def request_key_field_names(
    entity: MetaObject, object_index: dict[str, MetaObject] | None = None
) -> set[str]:
    """Fields of *entity* the generated screens filter by without ``@filterable`` (with ``eq``
    and ``in`` only): the single-field primary key and each reference field a to-many relationship
    of another entity points back through. Entities only."""
    names: set[str] = set()
    if entity.sub_type != OBJECT_SUBTYPE_ENTITY:
        return names
    pk = entity.primary_identity()
    if pk is not None:
        pk_fields = reference_fields(pk)
        if len(pk_fields) == 1:
            names.add(pk_fields[0])
    if object_index is None:
        return names
    seen_sources: set[int] = set()
    for source in object_index.values():
        if id(source) in seen_sources:
            continue
        seen_sources.add(id(source))
        for rel in source.children():
            if rel.type != TYPE_RELATIONSHIP:
                continue
            if rel.get_meta_attr(RELATIONSHIP_ATTR_CARDINALITY) != CARDINALITY_MANY:
                continue
            if rel.get_meta_attr(RELATIONSHIP_ATTR_THROUGH) is not None:
                continue
            if ref_target(rel, RELATIONSHIP_ATTR_OBJECT_REF) is not entity:
                continue
            back_ref = _resolve_inverse_fk_field(source, rel, entity)
            if back_ref is not None:
                names.add(back_ref)
    return names


def route_rules_suffix(
    base: MetaObject, subtype: TphSubtypePlan, object_index: dict[str, MetaObject] | None
) -> str:
    """``""`` when a TPH subtype route answers with the base's allowlist, else the suffix
    of the constants that are its own."""
    # A hierarchy that renames a field gives each subtype route an allowlist of its own words.
    plan = None if object_index is None else tph_plan_for(base, object_index)
    renaming = plan is not None and any(renames(o) for o in (base, *(t.entity for t in plan.subtypes)))
    if not renaming and request_key_field_names(subtype.entity, object_index) == request_key_field_names(
        base, object_index
    ):
        return ""
    return f"_{subtype.value}"


def tph_unclear_words(base: MetaObject, object_index: dict[str, MetaObject]) -> dict[str, list[str]]:
    """The query words the whole-table route of *base* refuses, each with the route segments
    that accept it. A word is clear only when it names the same field in every subtype that
    has it, and the repository, which is asked by model name, can tell that field apart. Only a
    hierarchy that renames a field (``@jsonName``) has any."""
    plan = tph_plan_for(base, object_index)
    if plan is None or not any(renames(o) for o in (base, *(t.entity for t in plan.subtypes))):
        return {}
    pairs = [(f.effective_json_name, f.name, t.route_segment) for t in plan.subtypes for f in t.entity.fields()]
    models: dict[str, set[str]] = {}
    words: dict[str, set[str]] = {}
    for word, model, _ in pairs:
        models.setdefault(word, set()).add(model)
        words.setdefault(model, set()).add(word)
    out: dict[str, list[str]] = {}
    for word, model, segment in pairs:
        if len(models[word]) > 1 or len(words[model]) > 1:
            if segment not in out.setdefault(word, []):
                out[word].append(segment)
    return out
