"""Resolution helpers for relationship, ``relationship.group``, nested section group, and
action entries in ``group.views @views`` (ADR-0075 build 5).

Mirrors TypeScript ``presentation/screens/group-entry-resolver.ts``.
Kept in its own module/functions so sibling entry kinds (such as ``place``) merge cleanly.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from ....naming_refs import effective_package_of
from ....shared.base_types import (
    TYPE_API,
    TYPE_GROUP,
    TYPE_OBJECT,
    TYPE_OPERATION,
    TYPE_RELATIONSHIP,
)
from ...core.api.api_constants import (
    API_SUBTYPE_OPERATIONAL,
    OPERATION_ATTR_TRANSITIONS,
    OPERATION_SUBTYPE_COMMAND,
)
from ...core.object.object_constants import OBJECT_SUBTYPE_ENTITY
from ...core.relationship.relationship_constants import RELATIONSHIP_ATTR_OBJECT_REF
from ...core.transition.lifecycle import (
    entity_lineage,
    entity_transitions,
    operation_target,
    resolve_object_on,
    string_list,
)
from ...meta_data import MetaData
from .screens_constants import (
    BUILT_IN_GROUP_ACTIONS,
    GROUP_NAME_CREATE,
    GROUP_NAME_UPDATE,
    GROUP_SUBTYPE_VIEWS,
)

GroupViewEntryKind = Literal["field", "relationship", "relationshipGroup", "action", "unresolved"]
GroupViewActionKind = Literal["builtin", "transition", "command"]

_BUILT_IN_ACTION_SET: frozenset[str] = frozenset(BUILT_IN_GROUP_ACTIONS)
_RESERVED_ACTION_GROUP_NAMES: frozenset[str] = frozenset((GROUP_NAME_CREATE, GROUP_NAME_UPDATE))


@dataclass(frozen=True)
class ObjectGroupEntryScope:
    """Effective relationships, section groups, and actions available on one object."""

    object: MetaData
    relationships: dict[str, MetaData]
    section_groups: dict[str, MetaData]
    transitions: dict[str, MetaData]
    commands: dict[str, list[MetaData]]
    has_built_in_actions: bool


@dataclass(frozen=True)
class ResolvedExtendedEntry:
    """Concrete resolution result for a relationship, ``relationship.group``, section, or action."""

    kind: GroupViewEntryKind
    relationship: MetaData | None = None
    target_group: MetaData | None = None
    section_group: MetaData | None = None
    action: MetaData | None = None
    action_kind: GroupViewActionKind | None = None


def is_views_group(node: MetaData) -> bool:
    return node.type == TYPE_GROUP and node.sub_type == GROUP_SUBTYPE_VIEWS


def resolve_relationship_target_group(rel: MetaData, group_name: str) -> MetaData | None:
    """Resolve ``rel @objectRef`` to its target object and locate effective ``group.views`` ``group_name``."""
    obj_ref = rel.get_meta_attr(RELATIONSHIP_ATTR_OBJECT_REF)
    if not isinstance(obj_ref, str) or not obj_ref:
        return None
    target = resolve_object_on(rel, obj_ref)
    if target is None or target.type != TYPE_OBJECT:
        return None
    for child in target.children():
        if is_views_group(child) and child.name == group_name:
            return child
    return None


def build_object_group_entry_scope(
    obj: MetaData,
    root: MetaData | None = None,
) -> ObjectGroupEntryScope:
    """Build the effective relationship / section-group / action lookup scope for ``obj``."""
    is_entity = obj.sub_type == OBJECT_SUBTYPE_ENTITY
    relationships: dict[str, MetaData] = {}
    section_groups: dict[str, MetaData] = {}

    # ADR-0039: resolving — inherited relationships and groups belong to the object.
    for child in obj.children():
        if child.type == TYPE_RELATIONSHIP:
            relationships[child.name] = child
        elif is_views_group(child):
            if is_entity and child.name in _RESERVED_ACTION_GROUP_NAMES:
                continue
            section_groups[child.name] = child

    transitions: dict[str, MetaData] = {}
    commands: dict[str, list[MetaData]] = {}

    if is_entity:
        lineage = entity_lineage(obj)
        lineage_ids = {id(e) for e in lineage}
        claimed_same_name: set[str] = set()
        tree_root = root if root is not None else obj.root()
        seen_pkg_cmd: set[tuple[str, str]] = set()

        for top in tree_root.own_children():
            if top.type != TYPE_API or top.sub_type != API_SUBTYPE_OPERATIONAL:
                continue
            api_pkg = effective_package_of(top)
            for op in top.children():
                if op.type != TYPE_OPERATION or op.sub_type != OPERATION_SUBTYPE_COMMAND:
                    continue
                target = operation_target(op)
                if target is None or id(target) not in lineage_ids:
                    continue
                dedupe_key = (api_pkg, op.name)
                if dedupe_key in seen_pkg_cmd:
                    continue
                seen_pkg_cmd.add(dedupe_key)
                commands.setdefault(op.name, []).append(op)
                for t_name in string_list(op, OPERATION_ATTR_TRANSITIONS):
                    if t_name == op.name:
                        claimed_same_name.add(t_name)

        for t in entity_transitions(obj):
            if t.name in claimed_same_name:
                continue
            transitions[t.name] = t

    return ObjectGroupEntryScope(
        object=obj,
        relationships=relationships,
        section_groups=section_groups,
        transitions=transitions,
        commands=commands,
        has_built_in_actions=is_entity,
    )


def resolve_relation_section_action_candidates(
    scope: ObjectGroupEntryScope,
    entry: str,
) -> list[str]:
    """Resolve candidate labels for relationship, ``relationship.group``, section, and action entries."""
    candidates: list[str] = []
    if not entry:
        return candidates

    dot_idx = entry.find(".")
    if dot_idx == -1:
        if entry in scope.relationships:
            candidates.append(f'relationship "{entry}"')
        if entry in scope.section_groups:
            candidates.append(f'group "{entry}"')
        if scope.has_built_in_actions and entry in _BUILT_IN_ACTION_SET:
            candidates.append(f'action "{entry}"')
        if entry in scope.transitions:
            candidates.append(f'transition "{entry}"')
        cmds = scope.commands.get(entry)
        if cmds:
            for _ in cmds:
                candidates.append(f'command "{entry}"')
    else:
        rel_name = entry[:dot_idx]
        group_name = entry[dot_idx + 1 :]
        if rel_name and group_name and "." not in group_name:
            rel = scope.relationships.get(rel_name)
            if rel is not None and resolve_relationship_target_group(rel, group_name) is not None:
                candidates.append(f'relationship group "{rel_name}.{group_name}"')
    return candidates


def resolve_relation_section_action_target(
    scope: ObjectGroupEntryScope,
    entry: str,
) -> ResolvedExtendedEntry | None:
    """Resolve ``entry`` to a concrete relationship, ``relationship.group``, section, or action."""
    if not entry:
        return None

    dot_idx = entry.find(".")
    if dot_idx == -1:
        rel = scope.relationships.get(entry)
        if rel is not None:
            return ResolvedExtendedEntry(kind="relationship", relationship=rel)
        section = scope.section_groups.get(entry)
        if section is not None:
            return ResolvedExtendedEntry(kind="field", section_group=section)
        if scope.has_built_in_actions and entry in _BUILT_IN_ACTION_SET:
            return ResolvedExtendedEntry(kind="action", action=None, action_kind="builtin")
        transition = scope.transitions.get(entry)
        if transition is not None:
            return ResolvedExtendedEntry(kind="action", action=transition, action_kind="transition")
        cmds = scope.commands.get(entry)
        if cmds:
            return ResolvedExtendedEntry(kind="action", action=cmds[0], action_kind="command")
        return None

    rel_name = entry[:dot_idx]
    group_name = entry[dot_idx + 1 :]
    if not rel_name or not group_name or "." in group_name:
        return None
    rel = scope.relationships.get(rel_name)
    if rel is None:
        return None
    target_group = resolve_relationship_target_group(rel, group_name)
    if target_group is None:
        return None
    return ResolvedExtendedEntry(
        kind="relationshipGroup",
        relationship=rel,
        target_group=target_group,
    )
