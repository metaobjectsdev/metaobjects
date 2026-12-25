"""Concrete node classes for ``group.members`` and ``member.field`` (ADR-0075)."""
from __future__ import annotations

from ...meta_data import MetaData
from ....shared.base_types import TYPE_MEMBER
from .screens_constants import MEMBER_SUBTYPE_FIELD


class MetaGroup(MetaData):
    """A named, ordered group of an object's members (``group.members``)."""

    def members(self) -> list[MetaMember]:
        """Effective ``member.field`` children in display order (ADR-0039: resolving)."""
        return [
            c
            for c in self.children()
            if c.type == TYPE_MEMBER and c.sub_type == MEMBER_SUBTYPE_FIELD and isinstance(c, MetaMember)
        ]

    def member_names(self) -> list[str]:
        """Effective member names in display order (ADR-0039: resolving)."""
        return [
            c.name
            for c in self.children()
            if c.type == TYPE_MEMBER and c.sub_type == MEMBER_SUBTYPE_FIELD
        ]


class MetaMember(MetaData):
    """One field entry inside a ``group.members`` (``member.field``)."""
