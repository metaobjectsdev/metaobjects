"""MetaIdentity — primary/secondary/reference key pairing."""
from __future__ import annotations

from dataclasses import dataclass

from ...meta_data import MetaData
from ....naming_refs import ref_target
from ....shared.base_types import TYPE_IDENTITY, TYPE_OBJECT
from .identity_constants import IDENTITY_ATTR_FIELDS, IDENTITY_REFERENCE_ATTR_REFERENCES, IDENTITY_SUBTYPE_PRIMARY


@dataclass(frozen=True)
class ReferenceKeyPair:
    field: str
    target_field: str


class MetaIdentity(MetaData):
    pass


def _read_fields(identity: MetaData) -> list[str]:
    raw = identity.get_meta_attr(IDENTITY_ATTR_FIELDS)
    if isinstance(raw, (list, tuple)):
        return [f for f in raw if isinstance(f, str) and f]
    return [p.strip() for p in raw.split(",") if p.strip()] if isinstance(raw, str) and raw else []


def reference_key_pairs(ref: MetaData) -> tuple[ReferenceKeyPair, ...] | None:
    """Pair every ``@fields`` entry of *ref* by position with the referenced field."""
    fields = _read_fields(ref)
    raw = ref.get_meta_attr(IDENTITY_REFERENCE_ATTR_REFERENCES)
    key = [p.strip() for p in raw.split(".", 1)[1].split(",") if p.strip()] if isinstance(raw, str) and "." in raw else []
    if not key:
        bound = ref_target(ref, IDENTITY_REFERENCE_ATTR_REFERENCES)
        if bound is not None and bound.type == TYPE_OBJECT:
            pk = next((c for c in bound.children() if c.type == TYPE_IDENTITY and c.sub_type == IDENTITY_SUBTYPE_PRIMARY), None)
            if pk is not None:
                key = _read_fields(pk)
    if not fields or len(fields) != len(key):
        return None
    return tuple(ReferenceKeyPair(f, t) for f, t in zip(fields, key))


def composite_key_pairs(holder: MetaData, ref: MetaData) -> tuple[ReferenceKeyPair, ...] | None:
    """Every column pair of a composite reference, or ``None`` for a one-column reference."""
    fields = _read_fields(ref)
    if len(fields) < 2:
        return None
    pairs = reference_key_pairs(ref)
    if pairs is None:
        raw = ref.get_meta_attr(IDENTITY_REFERENCE_ATTR_REFERENCES)
        raise ValueError(
            f'identity.reference "{ref.name}" on "{holder.name}" has {len(fields)} @fields '
            f'({", ".join(fields)}), which do not match the key of "{raw}" one for one. '
            'Name the referenced fields: @references: "<Entity>.<field>,<field>".'
        )
    return pairs
