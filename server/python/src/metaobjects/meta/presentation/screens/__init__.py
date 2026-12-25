"""Screens vocabulary (ADR-0075): view groups and places."""
from __future__ import annotations

from .group_views import GroupViewEntry, group_views
from .meta_group import MetaGroup
from .meta_place import MetaPlace
from .places import (
    ScreenArrow,
    ScreenMap,
    ScreenPlace,
    is_drawn_object,
    resolve_group_place_entry,
    screen_map,
)
from .screens_constants import (
    ENTITY_SCREEN_GROUP_NAMES,
    GROUP_ATTR_VIEWS,
    GROUP_NAME_CHOICE,
    GROUP_NAME_CREATE,
    GROUP_NAME_LIST,
    GROUP_NAME_UPDATE,
    GROUP_NAME_VIEW,
    GROUP_SUBTYPE_VIEWS,
    PLACE_ATTR_OPENS,
    PLACE_SUBTYPE_PAGE,
    PROJECTION_SCREEN_GROUP_NAMES,
    SCREENS_PROVIDER_ID,
    STANDARD_GROUP_NAMES,
)
from .screens_provider import screens_provider

__all__ = [
    "SCREENS_PROVIDER_ID",
    "GROUP_SUBTYPE_VIEWS",
    "GROUP_ATTR_VIEWS",
    "PLACE_SUBTYPE_PAGE",
    "PLACE_ATTR_OPENS",
    "GROUP_NAME_LIST",
    "GROUP_NAME_VIEW",
    "GROUP_NAME_CREATE",
    "GROUP_NAME_UPDATE",
    "GROUP_NAME_CHOICE",
    "STANDARD_GROUP_NAMES",
    "ENTITY_SCREEN_GROUP_NAMES",
    "PROJECTION_SCREEN_GROUP_NAMES",
    "MetaGroup",
    "MetaPlace",
    "GroupViewEntry",
    "group_views",
    "ScreenPlace",
    "ScreenArrow",
    "ScreenMap",
    "is_drawn_object",
    "resolve_group_place_entry",
    "screen_map",
    "screens_provider",
]
