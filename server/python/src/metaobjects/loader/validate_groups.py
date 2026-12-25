"""Load-time validation for ``group.members`` and ``member.field`` (ADR-0075).

Mirrors TypeScript ``presentation/screens/validate-groups.ts``.
"""
from __future__ import annotations

from ..errors import ErrorCode, MetaError
from ..meta.core.field.field_constants import FIELD_ATTR_FORM_EXCLUDE
from ..meta.core.object.meta_object import MetaObject
from ..meta.core.object.object_constants import OBJECT_SUBTYPE_REPORT
from ..meta.core.reporting.report_shape import report_shape
from ..meta.meta_data import MetaData
from ..meta.meta_root import MetaRoot
from ..meta.presentation.screens.screens_constants import (
    GROUP_NAME_CREATE,
    GROUP_NAME_UPDATE,
    GROUP_SUBTYPE_MEMBERS,
    MEMBER_SUBTYPE_FIELD,
)
from ..shared.base_types import TYPE_FIELD, TYPE_GROUP, TYPE_MEMBER, TYPE_OBJECT


def _is_members_group(node: MetaData) -> bool:
    return node.type == TYPE_GROUP and node.sub_type == GROUP_SUBTYPE_MEMBERS


def _is_field_member(node: MetaData) -> bool:
    return node.type == TYPE_MEMBER and node.sub_type == MEMBER_SUBTYPE_FIELD


def _owner_name(node: MetaData) -> str:
    return node.parent.name if node.parent is not None else ""


def _effective_field_map(obj: MetaData, root: MetaRoot | None) -> dict[str, MetaData | None] | None:
    if obj.sub_type == OBJECT_SUBTYPE_REPORT:
        if root is None or not isinstance(obj, MetaObject):
            return None
        try:
            shape = report_shape(obj, root)
            return {f.name: None for f in shape.fields}
        except Exception:
            return None
    # ADR-0039: resolving — inherited fields belong to the object.
    return {child.name: child for child in obj.children() if child.type == TYPE_FIELD}


def _find_super_cycle(group: MetaData) -> tuple[list[MetaData], bool]:
    path: list[MetaData] = [group]
    index_by_id: dict[int, int] = {id(group): 0}
    cur = group.super_data
    while cur is not None:
        if cur.type != TYPE_GROUP:
            return ([], True)
        existing = index_by_id.get(id(cur))
        if existing is not None:
            return ([*path[existing:], cur], False)
        index_by_id[id(cur)] = len(path)
        path.append(cur)
        cur = cur.super_data
    return ([], False)


def validate_groups(root: MetaData, errors: list[MetaError]) -> None:
    """Validate all ``group.members`` and ``member.field`` nodes across the loaded tree."""
    meta_root = root if isinstance(root, MetaRoot) else None
    reported_cycle_ids: set[int] = set()
    broken_group_ids: set[int] = set()

    # ADR-0039 sanctioned own: root has no super chain.
    objects = [c for c in root.own_children() if c.type == TYPE_OBJECT]

    # Pass 1: Checks 2 & 3 on declared groups before reading effective members.
    for obj in objects:
        for child in obj.own_children():
            if not _is_members_group(child):
                continue
            sup = child.super_data
            if sup is not None and sup.type != TYPE_GROUP:
                broken_group_ids.add(id(child))
                errors.append(
                    MetaError(
                        f'group "{child.name}" on "{obj.name}" extends {sup.type}.{sup.sub_type} "{sup.name}", '
                        "which is not a group — a group may only extend another group.",
                        ErrorCode.ERR_GROUP_EXTENDS_NOT_GROUP,
                        envelope=child.source,
                    )
                )
                continue
            cycle, bad_target = _find_super_cycle(child)
            if bad_target:
                broken_group_ids.add(id(child))
                continue
            if cycle:
                broken_group_ids.add(id(child))
                start = cycle[0]
                if id(start) not in reported_cycle_ids:
                    for node in cycle:
                        reported_cycle_ids.add(id(node))
                    chain = " -> ".join(f"{_owner_name(n)}.{n.name}" for n in cycle)
                    errors.append(
                        MetaError(
                            f'group "{start.name}" on "{_owner_name(start)}" has an extends cycle: {chain}',
                            ErrorCode.ERR_GROUP_EXTENDS_CYCLE,
                            envelope=start.source,
                        )
                    )

    # Pass 2: Checks 1 & 4 on effective members of valid groups.
    for obj in objects:
        field_map = _effective_field_map(obj, meta_root)
        if field_map is None:
            continue

        for group in obj.own_children():
            if not _is_members_group(group) or id(group) in broken_group_ids:
                continue
            check_form_exclude = group.name in (GROUP_NAME_CREATE, GROUP_NAME_UPDATE)
            # ADR-0039: resolving — inspect effective members.
            for member in group.children():
                if not _is_field_member(member):
                    continue
                member_source = member.source if member.parent is group else group.source
                if member.name not in field_map:
                    errors.append(
                        MetaError(
                            f'group "{group.name}" on "{obj.name}" names member "{member.name}", '
                            f'which is not a field of "{obj.name}"',
                            ErrorCode.ERR_GROUP_MEMBER_UNRESOLVED,
                            envelope=member_source,
                        )
                    )
                    continue
                if check_form_exclude:
                    field = field_map[member.name]
                    if field is not None and field.get_meta_attr(FIELD_ATTR_FORM_EXCLUDE) is True:
                        errors.append(
                            MetaError(
                                f'group "{group.name}" on "{obj.name}" includes field "{member.name}", '
                                "which has @formExclude: true — remove the member from the group or drop @formExclude",
                                ErrorCode.ERR_GROUP_MEMBER_FORM_EXCLUDED,
                                envelope=member_source,
                            )
                        )

        # Check 4 edge case: inherited create/update group where this child newly sets @formExclude.
        for group in obj.children():
            if not _is_members_group(group) or group.parent is obj or id(group) in broken_group_ids:
                continue
            if group.name not in (GROUP_NAME_CREATE, GROUP_NAME_UPDATE):
                continue
            base_fields = _effective_field_map(group.parent, meta_root) if group.parent is not None else None
            for member in group.children():
                if not _is_field_member(member):
                    continue
                field = field_map.get(member.name)
                if field is None or field.get_meta_attr(FIELD_ATTR_FORM_EXCLUDE) is not True:
                    continue
                base_field = base_fields.get(member.name) if base_fields is not None else None
                if base_field is not None and base_field.get_meta_attr(FIELD_ATTR_FORM_EXCLUDE) is True:
                    continue
                errors.append(
                    MetaError(
                        f'group "{group.name}" on "{obj.name}" includes field "{member.name}", '
                        "which has @formExclude: true — remove the member from the group or drop @formExclude",
                        ErrorCode.ERR_GROUP_MEMBER_FORM_EXCLUDED,
                        envelope=field.source,
                    )
                )
