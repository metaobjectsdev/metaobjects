"""Screens vocabulary (ADR-0075): view groups."""
from __future__ import annotations

from .group_views import GroupViewEntry, group_views
from .meta_group import MetaGroup
from .screens_constants import (
    GROUP_ATTR_VIEWS,
    GROUP_NAME_CHOICE,
    GROUP_NAME_CREATE,
    GROUP_NAME_LIST,
    GROUP_NAME_UPDATE,
    GROUP_NAME_VIEW,
    GROUP_SUBTYPE_VIEWS,
    SCREENS_PROVIDER_ID,
    STANDARD_GROUP_NAMES,
)
from .screens_provider import screens_provider

__all__ = [
    "SCREENS_PROVIDER_ID",
    "GROUP_SUBTYPE_VIEWS",
    "GROUP_ATTR_VIEWS",
    "GROUP_NAME_LIST",
    "GROUP_NAME_VIEW",
    "GROUP_NAME_CREATE",
    "GROUP_NAME_UPDATE",
    "GROUP_NAME_CHOICE",
    "STANDARD_GROUP_NAMES",
    "MetaGroup",
    "GroupViewEntry",
    "group_views",
    "screens_provider",
]
