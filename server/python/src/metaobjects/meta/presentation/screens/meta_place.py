"""Concrete node class for ``place.page`` (screens flows)."""
from __future__ import annotations

from ....shared.base_types import TYPE_PLACE
from ...meta_data import MetaData
from .screens_constants import PLACE_ATTR_OPENS, PLACE_SUBTYPE_PAGE


class MetaPlace(MetaData):
    """A hand-written screen (``place.page``, written ``place``) or a step inside another place."""

    def opens(self) -> list[str]:
        """Effective ``@opens`` place names in declaration order (ADR-0039: resolving)."""
        raw = self.get_meta_attr(PLACE_ATTR_OPENS)
        if not isinstance(raw, (list, tuple)):
            return []
        return [v for v in raw if isinstance(v, str)]

    def steps(self) -> list[MetaPlace]:
        """Effective nested step ``place.page`` children in declaration order."""
        return [
            c
            for c in self.children()
            if c.type == TYPE_PLACE and c.sub_type == PLACE_SUBTYPE_PAGE and isinstance(c, MetaPlace)
        ]
