"""Screens vocabulary (ADR-0075): view groups and places."""
from __future__ import annotations

from .group_entry_resolver import GroupViewActionKind, GroupViewEntryKind
from .group_views import GroupViewEntry, group_settable_fields, group_views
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
    ACTION_ATTR_CONFIRM,
    BUILT_IN_GROUP_ACTIONS,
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
    "ACTION_ATTR_CONFIRM",
    "PLACE_SUBTYPE_PAGE",
    "PLACE_ATTR_OPENS",
    "GROUP_NAME_LIST",
    "GROUP_NAME_VIEW",
    "GROUP_NAME_CREATE",
    "GROUP_NAME_UPDATE",
    "GROUP_NAME_CHOICE",
    "STANDARD_GROUP_NAMES",
    "BUILT_IN_GROUP_ACTIONS",
    "ENTITY_SCREEN_GROUP_NAMES",
    "PROJECTION_SCREEN_GROUP_NAMES",
    "MetaGroup",
    "MetaPlace",
    "GroupViewEntry",
    "GroupViewEntryKind",
    "GroupViewActionKind",
    "group_views",
    "group_settable_fields",
    "ScreenPlace",
    "ScreenArrow",
    "ScreenMap",
    "is_drawn_object",
    "resolve_group_place_entry",
    "screen_map",
    "screens_provider",
]
