"""Which fields take caller input on create and on update?

One rule across all six languages (``fixtures/field-input-conformance/``): a field takes input
only when the request accepts it. Mirrors TypeScript's ``core/field/takes-input.ts``.
"""
from __future__ import annotations

from typing import Literal, TYPE_CHECKING

from ....shared.base_types import TYPE_IDENTITY, TYPE_OBJECT, TYPE_ORIGIN
from ..identity.identity_constants import (
    GENERATION_INCREMENT,
    GENERATION_UUID,
    IDENTITY_ATTR_FIELDS,
    IDENTITY_ATTR_GENERATION,
    IDENTITY_SUBTYPE_PRIMARY,
)
from ..object.object_constants import OBJECT_SUBTYPE_PROJECTION
from .field_constants import (
    AUTO_SET_ON_CREATE,
    AUTO_SET_ON_UPDATE,
    FIELD_ATTR_AUTO_SET,
    FIELD_ATTR_MUTABILITY,
    MUTABILITY_READ_ONLY,
    MUTABILITY_WRITE_ONCE,
)

if TYPE_CHECKING:
    from ...meta_data import MetaData

InputMode = Literal["create", "update"]


def _primary_field_names(identity: "MetaData") -> list[str]:
    raw = identity.get_meta_attr(IDENTITY_ATTR_FIELDS)
    if isinstance(raw, (list, tuple)):
        return [str(v) for v in raw]
    if isinstance(raw, str):
        return [raw]
    return []


def takes_input(field: "MetaData", mode: InputMode, owner: "MetaData | None" = None) -> bool:
    """True when *field* takes caller input in *mode* (``"create"`` or ``"update"``).

    Pass *owner* when checking an inherited field in the context of a subtype that may declare
    its own ``identity.primary`` or projection kind; omitted, ``field.parent`` is used.
    """
    if mode not in ("create", "update"):
        raise ValueError(f"takes_input: mode must be 'create' or 'update', got {mode!r}")

    host = owner if owner is not None else field.parent
    if host is not None and host.type == TYPE_OBJECT and host.sub_type == OBJECT_SUBTYPE_PROJECTION:
        return False

    # ADR-0039 own (category 4): origin.* never inherits (ADR-0029).
    if any(c.type == TYPE_ORIGIN for c in field.own_children()):
        return False

    # ADR-0039: resolving — @autoSet and @mutability inherit through extends.
    auto_set = field.get_meta_attr(FIELD_ATTR_AUTO_SET)
    if auto_set in (AUTO_SET_ON_CREATE, AUTO_SET_ON_UPDATE):
        return False

    mutability = field.get_meta_attr(FIELD_ATTR_MUTABILITY)
    if mutability == MUTABILITY_READ_ONLY:
        return False
    if mode == "update" and mutability == MUTABILITY_WRITE_ONCE:
        return False

    if host is not None and host.type == TYPE_OBJECT:
        primary = next(
            (c for c in host.children() if c.type == TYPE_IDENTITY and c.sub_type == IDENTITY_SUBTYPE_PRIMARY),
            None,
        )
        if primary is not None and field.name in _primary_field_names(primary):
            generation = primary.get_meta_attr(IDENTITY_ATTR_GENERATION)
            if generation in (GENERATION_INCREMENT, GENERATION_UUID):
                return False
            # An assigned primary key is supplied on create only; the URL names the row on update.
            if mode == "update":
                return False

    return True
