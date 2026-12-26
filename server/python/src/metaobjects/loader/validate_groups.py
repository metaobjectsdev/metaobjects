"""Load-time validation for ``group.views`` (ADR-0075).

Mirrors TypeScript ``presentation/screens/validate-groups.ts``.
"""
from __future__ import annotations

from ..errors import ErrorCode, MetaError
from ..meta.core.object.meta_object import MetaObject
from ..meta.core.object.object_constants import OBJECT_SUBTYPE_REPORT
from ..meta.core.reporting.report_shape import report_shape
from ..meta.meta_data import MetaData
from ..meta.meta_root import MetaRoot
from ..meta.presentation.screens.group_entry_resolver import (
    ObjectGroupEntryScope,
    build_object_group_entry_scope,
    resolve_relation_section_action_candidates,
)
from ..meta.presentation.screens.places import resolve_group_place_entry
from ..meta.presentation.screens.screens_constants import (
    GROUP_ATTR_VIEWS,
    GROUP_SUBTYPE_VIEWS,
)
from ..shared.base_types import TYPE_FIELD, TYPE_GROUP, TYPE_OBJECT, TYPE_VIEW


def _is_views_group(node: MetaData) -> bool:
    return node.type == TYPE_GROUP and node.sub_type == GROUP_SUBTYPE_VIEWS


def _owner_name(node: MetaData) -> str:
    return node.parent.name if node.parent is not None else ""


def _effective_views(group: MetaData) -> list[str]:
    # ADR-0039: resolving — `@views` is inherited whole or replaced whole via group `extends`.
    raw = group.get_meta_attr(GROUP_ATTR_VIEWS)
    if not isinstance(raw, (list, tuple)):
        return []
    return [v for v in raw if isinstance(v, str)]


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


def _resolve_entry_candidates(
    field_map: dict[str, MetaData | None],
    scope: ObjectGroupEntryScope,
    entry: str,
) -> list[str]:
    candidates: list[str] = []
    if not entry:
        return candidates
    dot_idx = entry.find(".")
    if dot_idx == -1:
        if entry in field_map:
            candidates.append(f'field "{entry}"')
    else:
        field_name = entry[:dot_idx]
        view_name = entry[dot_idx + 1 :]
        if field_name and view_name and "." not in view_name:
            field = field_map.get(field_name)
            if field is not None:
                # ADR-0039: resolving — views inherited via object or field `extends` belong to the field.
                for child in field.children():
                    if child.type == TYPE_VIEW and child.name == view_name:
                        candidates.append(f'view "{field_name}.{view_name}"')
    candidates.extend(resolve_relation_section_action_candidates(scope, entry))
    return candidates


def _validate_nesting_cycles(
    obj: MetaData,
    field_map: dict[str, MetaData | None],
    scope: ObjectGroupEntryScope,
    broken_group_ids: set[int],
    errors: list[MetaError],
) -> None:
    effective_groups = [
        c for c in obj.children() if _is_views_group(c) and id(c) not in broken_group_ids
    ]
    if not effective_groups:
        return

    state: dict[int, int] = {}
    path: list[MetaData] = []
    index_in_path: dict[int, int] = {}
    reported_in_cycle: set[int] = set()

    def dfs(group: MetaData) -> None:
        gid = id(group)
        state[gid] = 1
        index_in_path[gid] = len(path)
        path.append(group)

        for entry in _effective_views(group):
            if "." in entry:
                continue
            if len(_resolve_entry_candidates(field_map, scope, entry)) != 1:
                continue
            target = scope.section_groups.get(entry)
            if target is None or id(target) in broken_group_ids:
                continue

            tid = id(target)
            target_state = state.get(tid, 0)
            if target_state == 1:
                start_idx = index_in_path[tid]
                cycle = [*path[start_idx:], target]
                start = cycle[0]
                if id(start) not in reported_in_cycle:
                    for node in cycle:
                        reported_in_cycle.add(id(node))
                    all_inherited = all(n.parent is not obj for n in cycle[:-1])
                    if not all_inherited:
                        chain = " -> ".join(f"{obj.name}.{n.name}" for n in cycle)
                        err_source = start.source if start.parent is obj else obj.source
                        errors.append(
                            MetaError(
                                f'group "{start.name}" on "{obj.name}" has a nesting cycle: {chain}',
                                ErrorCode.ERR_GROUP_NESTING_CYCLE,
                                envelope=err_source,
                            )
                        )
            elif target_state == 0:
                dfs(target)

        path.pop()
        index_in_path.pop(gid, None)
        state[gid] = 2

    for g in effective_groups:
        if state.get(id(g), 0) == 0:
            dfs(g)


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
    """Validate all ``group.views`` nodes across the loaded tree."""
    meta_root = root if isinstance(root, MetaRoot) else None
    reported_cycle_ids: set[int] = set()
    broken_group_ids: set[int] = set()

    # ADR-0039 sanctioned own: root has no super chain.
    objects = [c for c in root.own_children() if c.type == TYPE_OBJECT]

    # Pass 1: Checks on declared group `extends` before reading effective `@views`.
    for obj in objects:
        for child in obj.own_children():
            if not _is_views_group(child):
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

    # Pass 2 & Pass 3: Entry resolution and nesting-cycle checks on effective `group.views` (ADR-0039).
    for obj in objects:
        field_map = _effective_field_map(obj, meta_root)
        if field_map is None:
            continue
        scope = build_object_group_entry_scope(obj, root)

        for group in obj.children():
            if not _is_views_group(group) or id(group) in broken_group_ids:
                continue
            entries = _effective_views(group)
            if not entries:
                continue

            is_inherited = group.parent is not obj
            base_field_map = (
                _effective_field_map(group.parent, meta_root)
                if is_inherited and group.parent is not None
                else None
            )
            base_scope = (
                build_object_group_entry_scope(group.parent, root)
                if is_inherited and group.parent is not None
                else None
            )
            err_source = obj.source if is_inherited else group.source

            for entry in entries:
                candidates = _resolve_entry_candidates(field_map, scope, entry)
                if len(candidates) == 0:
                    if resolve_group_place_entry(root, obj, entry) is not None:
                        continue
                    if (
                        is_inherited
                        and base_field_map is not None
                        and base_scope is not None
                        and len(_resolve_entry_candidates(base_field_map, base_scope, entry)) == 0
                        and resolve_group_place_entry(root, group.parent, entry) is None
                    ):
                        continue
                    errors.append(
                        MetaError(
                            f'group "{group.name}" on "{obj.name}" names view entry "{entry}", '
                            'which does not resolve — an entry must name a field, "<field>.<view>", '
                            f'relationship, "<relationship>.<group>", group or action of "{obj.name}"',
                            ErrorCode.ERR_GROUP_VIEW_UNRESOLVED,
                            envelope=err_source,
                        )
                    )
                elif len(candidates) > 1:
                    if (
                        is_inherited
                        and base_field_map is not None
                        and base_scope is not None
                        and len(_resolve_entry_candidates(base_field_map, base_scope, entry)) > 1
                    ):
                        continue
                    joined = ", ".join(candidates)
                    errors.append(
                        MetaError(
                            f'group "{group.name}" on "{obj.name}" names view entry "{entry}", '
                            f"which is ambiguous ({joined})",
                            ErrorCode.ERR_GROUP_VIEW_AMBIGUOUS,
                            envelope=err_source,
                        )
                    )

        _validate_nesting_cycles(obj, field_map, scope, broken_group_ids, errors)
