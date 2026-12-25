"""Screens vocabulary constants (ADR-0075): field groups and members."""
from __future__ import annotations

SCREENS_PROVIDER_ID = "metaobjects-screens"

GROUP_SUBTYPE_MEMBERS = "members"
MEMBER_SUBTYPE_FIELD = "field"

GROUP_NAME_CREATE = "create"
GROUP_NAME_UPDATE = "update"
GROUP_NAME_VIEW = "view"
GROUP_NAME_LIST = "list"
GROUP_NAME_CHOICE = "choice"

STANDARD_GROUP_NAMES: tuple[str, ...] = (
    GROUP_NAME_CREATE,
    GROUP_NAME_UPDATE,
    GROUP_NAME_VIEW,
    GROUP_NAME_LIST,
    GROUP_NAME_CHOICE,
)
