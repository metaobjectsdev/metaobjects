"""Screens vocabulary constants (ADR-0075): view groups and places."""
from __future__ import annotations

SCREENS_PROVIDER_ID = "metaobjects-screens"

GROUP_SUBTYPE_VIEWS = "views"
GROUP_ATTR_VIEWS = "views"
ACTION_ATTR_CONFIRM = "confirm"

PLACE_SUBTYPE_PAGE = "page"
PLACE_ATTR_OPENS = "opens"

GROUP_NAME_LIST = "list"
GROUP_NAME_VIEW = "view"
GROUP_NAME_CREATE = "create"
GROUP_NAME_UPDATE = "update"
GROUP_NAME_CHOICE = "choice"

STANDARD_GROUP_NAMES: tuple[str, ...] = (
    GROUP_NAME_LIST,
    GROUP_NAME_VIEW,
    GROUP_NAME_CREATE,
    GROUP_NAME_UPDATE,
    GROUP_NAME_CHOICE,
)
ENTITY_SCREEN_GROUP_NAMES: tuple[str, ...] = (
    GROUP_NAME_LIST,
    GROUP_NAME_VIEW,
    GROUP_NAME_CREATE,
    GROUP_NAME_UPDATE,
)

PROJECTION_SCREEN_GROUP_NAMES: tuple[str, ...] = (
    GROUP_NAME_LIST,
    GROUP_NAME_VIEW,
)

BUILT_IN_GROUP_ACTIONS: tuple[str, ...] = (
    GROUP_NAME_CREATE,
    GROUP_NAME_UPDATE,
    "delete",
)
