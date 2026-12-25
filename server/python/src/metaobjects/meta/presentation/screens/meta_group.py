"""Concrete node class for ``group.views`` (ADR-0075)."""
from __future__ import annotations

from ...meta_data import MetaData
from .screens_constants import GROUP_ATTR_VIEWS


class MetaGroup(MetaData):
    """A named, ordered view group (``group.views``) on an ``object.*``."""

    def views(self) -> list[str]:
        """Effective ``@views`` entries in display order (ADR-0039: resolving)."""
        raw = self.get_meta_attr(GROUP_ATTR_VIEWS)
        if not isinstance(raw, (list, tuple)):
            return []
        return [v for v in raw if isinstance(v, str)]
