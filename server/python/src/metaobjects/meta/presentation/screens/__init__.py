"""Screens vocabulary (ADR-0075): field groups and members."""
from __future__ import annotations

from .group_members import group_members
from .meta_group import MetaGroup, MetaMember
from .screens_constants import (
    GROUP_NAME_CHOICE,
    GROUP_NAME_CREATE,
    GROUP_NAME_LIST,
    GROUP_NAME_UPDATE,
    GROUP_NAME_VIEW,
    GROUP_SUBTYPE_MEMBERS,
    MEMBER_SUBTYPE_FIELD,
    SCREENS_PROVIDER_ID,
    STANDARD_GROUP_NAMES,
)
from .screens_provider import screens_provider

__all__ = [
    "SCREENS_PROVIDER_ID",
    "GROUP_SUBTYPE_MEMBERS",
    "MEMBER_SUBTYPE_FIELD",
    "GROUP_NAME_CREATE",
    "GROUP_NAME_UPDATE",
    "GROUP_NAME_VIEW",
    "GROUP_NAME_LIST",
    "GROUP_NAME_CHOICE",
    "STANDARD_GROUP_NAMES",
    "MetaGroup",
    "MetaMember",
    "group_members",
    "screens_provider",
]
