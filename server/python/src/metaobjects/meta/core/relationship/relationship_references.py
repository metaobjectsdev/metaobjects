"""Association -> identity.reference resolution (issue #368).

An entity may declare more than one identity.reference onto the SAME target
entity (Match.homeTeamRef and Match.awayTeamRef both -> Team). A
``@cardinality: one`` relationship names only its target, so when two
references match, the target alone cannot say which FK the navigation uses.
Taking the first match emits a join on the wrong column that typechecks, has
correct DDL and passes verify -- so the ladder below resolves it explicitly or
not at all. ADR-0029 Section 5: ambiguity is a load error naming the
candidates.

Python port of the TypeScript reference implementation
(``metadata/src/core/relationship/resolve-relationship-reference.ts``) --
that file is the authoritative spec; this module mirrors it exactly (same
suffix list, same order, same "candidate side only" stripping).
"""
from __future__ import annotations

from ...meta_data import MetaData
from ....naming_refs import ref_target
from ....shared.base_types import TYPE_IDENTITY
from ....shared.separators import PACKAGE_SEP
from ..identity.identity_constants import (
    IDENTITY_ATTR_FIELDS,
    IDENTITY_REFERENCE_ATTR_REFERENCES,
    IDENTITY_SUBTYPE_REFERENCE,
)

# Trailing suffixes stripped from a CANDIDATE's name/FK field when building its
# pairing keys. Ordered -- first match wins, so "reference" is tested before
# "ref". Never applied to the relationship name (see reference_pairing_keys).
PAIRING_SUFFIXES: tuple[str, ...] = ("reference", "ref", "id", "key")


def _strip_one_suffix(value: str) -> str:
    for suffix in PAIRING_SUFFIXES:
        if len(value) > len(suffix) and value.endswith(suffix):
            return value[: len(value) - len(suffix)]
    return value


def reference_fields(ref: MetaData) -> list[str]:
    """The full @fields tuple of an identity.reference, in declared order.

    @fields may be authored as a JSON array (the normal identity.reference
    shape) or as a single bare string (as identity.primary sometimes is) --
    both are normalized here so callers never branch on authoring shape.
    """
    fields = ref.get_meta_attr(IDENTITY_ATTR_FIELDS)  # ADR-0039: resolving.
    if isinstance(fields, (list, tuple)):
        return [f for f in fields if isinstance(f, str)]
    if isinstance(fields, str) and fields:
        return [f.strip() for f in fields.split(",") if f.strip()]
    return []


def reference_target_entity(ref: MetaData) -> str | None:
    """The TARGET-ENTITY half of an ``identity.reference``'s ``@references``.

    ``@references`` is either a bare entity name (``Team`` / ``acme::sport::Team``,
    meaning "the target's primary identity") or the dotted ``Entity.field`` /
    ``Entity.fieldA,fieldB`` form (``Team.id``) naming explicit target fields.
    Both forms name the same entity, so the entity half is the segment BEFORE the
    first ``.`` — mirroring the other three ports' ``targetEntity`` accessor
    (TS ``MetaReferenceIdentity.targetEntity``, C# ``MetaReferenceIdentity.TargetEntity``,
    Java ``ReferenceIdentity.getTargetEntity()``), which is the authoritative shape.
    Python has no MetaReferenceIdentity subclass to hang it on, so it lives here.

    The dot is searched only AFTER the last package separator so a ``::``-qualified
    name can never have a package segment mistaken for the field separator. Returns
    None when the attr is absent or empty.

    Reused (not reimplemented) by ``codegen.generators.router_generator.reverse_fks_for``
    and ``derive_m2m_fields`` — both had their own copy of this exact
    blind spot before #368's follow-up fixed them onto this one. ``naming_refs.
    _split_child_tail`` runs the same character-level search but stays a separate,
    private implementation (desugar-phase, over raw pre-resolution strings, five
    attribute kinds, keeps the tail) — see its docstring for why it isn't merged here.
    """
    raw = ref.get_meta_attr(IDENTITY_REFERENCE_ATTR_REFERENCES)  # ADR-0039: resolving.
    if not isinstance(raw, str) or not raw:
        return None
    sep = raw.rfind(PACKAGE_SEP)
    start = sep + len(PACKAGE_SEP) if sep >= 0 else 0
    dot = raw.find(".", start)
    return raw if dot == -1 else raw[:dot]


def _first_fk_field(ref: MetaData) -> str | None:
    """The FK field a reference is anchored on (first column)."""
    fields = reference_fields(ref)
    return fields[0] if fields else None


def format_reference_candidates(candidates: list[MetaData]) -> str:
    """Render candidate references as ``name(fkField)`` or
    ``name(fieldA, fieldB, ...)`` so composite references sharing a prefix
    column print distinguishably.
    """
    return ", ".join(f"{c.name}({', '.join(reference_fields(c))})" for c in candidates)


def match_reference_by_source_ref_field(
    candidates: list[MetaData], declared: str
) -> tuple[str, MetaData | None, int]:
    """Pick one candidate reference by ``@sourceRefField``:

      1. candidates whose FIRST column is ``declared``: exactly one -> ``("matched", ref, 1)``.
      2. otherwise candidates having ``declared`` as ANY column: exactly one -> ``("matched", ref, 1)``.
      3. otherwise -> ``("ambiguous", None, count)`` if > 1, else ``("none", None, 0)``.
    """
    first_matches = [c for c in candidates if reference_fields(c)[:1] == [declared]]
    if len(first_matches) == 1:
        return ("matched", first_matches[0], 1)
    any_matches = [c for c in candidates if declared in reference_fields(c)]
    if len(any_matches) == 1:
        return ("matched", any_matches[0], 1)
    if len(any_matches) > 1:
        return ("ambiguous", None, len(any_matches))
    return ("none", None, 0)


def _pairing_keys_for(ref: MetaData, fields: list[str]) -> set[str]:
    keys: set[str] = set()

    def _add(value: str | None) -> None:
        if not value:
            return
        lower = value.lower()
        keys.add(lower)
        keys.add(_strip_one_suffix(lower))

    _add(ref.name)
    for field in fields:
        _add(field)
    return keys


def reference_pairing_keys(ref: MetaData) -> set[str]:
    """The set of lowercased names a candidate reference answers to: its own
    name and every FK column in its ``@fields``, each with and without one
    stripped suffix."""
    return _pairing_keys_for(ref, reference_fields(ref))


def reference_candidates_for(holder: MetaData, target: MetaData | None) -> list[MetaData]:
    """Every identity.reference on ``holder`` whose @references binds to ``target``.

    ADR-0059 R7: compared by the BOUND object, never by a short name. ``target`` is the
    entity node. A ``None`` target matches nothing.
    """
    target_node = target
    if target_node is None:
        return []
    candidates: list[MetaData] = []
    # ADR-0039: resolving -- children() honors references inherited via extends.
    for child in holder.children():
        if child.type != TYPE_IDENTITY or child.sub_type != IDENTITY_SUBTYPE_REFERENCE:
            continue
        if ref_target(child, IDENTITY_REFERENCE_ATTR_REFERENCES) is not target_node:
            continue
        if _first_fk_field(child) is None:
            continue
        candidates.append(child)
    return candidates


def resolve_relationship_reference(
    holder: MetaData,
    relationship_name: str,
    target_entity: MetaData | None,
    source_ref_field: str | None = None,
) -> MetaData | None:
    """Which identity.reference does this ``@cardinality: one`` relationship
    navigate through? The ladder, in order:

      1. exactly one candidate            -> that one (the common case; unchanged behaviour)
      2. ``@sourceRefField`` declared     -> unique first-column match, else unique any-column
                                             match, else None (never falls through)
      3. exactly one candidate name-pairs -> unique match on name + first column, else unique
                                             match on name + any column
      4. otherwise                        -> None (caller reports the ambiguity)

    Returns None for "no candidate" and "cannot choose" alike; callers that
    need to tell them apart use :func:`reference_candidates_for`.
    """
    candidates = reference_candidates_for(holder, target_entity)
    if len(candidates) == 0:
        return None
    if len(candidates) == 1:
        return candidates[0]

    if source_ref_field is not None and source_ref_field != "":
        kind, matched, _ = match_reference_by_source_ref_field(candidates, source_ref_field)
        return matched if kind == "matched" else None

    wanted = relationship_name.lower()
    paired_first = [
        c for c in candidates if wanted in _pairing_keys_for(c, reference_fields(c)[:1])
    ]
    if len(paired_first) == 1:
        return paired_first[0]
    paired_any = [c for c in candidates if wanted in reference_pairing_keys(c)]
    return paired_any[0] if len(paired_any) == 1 else None
