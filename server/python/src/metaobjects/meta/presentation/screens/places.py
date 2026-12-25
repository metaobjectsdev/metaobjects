"""Places, ``@opens`` resolution, group ``@views`` place-entry fallback, and the screen map accessor.

Mirrors TypeScript ``presentation/screens/places.ts``.
"""
from __future__ import annotations

from dataclasses import dataclass

from ....naming_refs import (
    RefOverDropError,
    effective_package_of,
    owner_candidate_keys,
    resolve_object_ref,
    split_child_tail,
    top_level_node_of,
)
from ....shared.base_types import (
    TYPE_API,
    TYPE_FIELD,
    TYPE_GROUP,
    TYPE_IDENTITY,
    TYPE_OBJECT,
    TYPE_OPERATION,
    TYPE_ORIGIN,
    TYPE_PLACE,
    TYPE_RELATIONSHIP,
    TYPE_SOURCE,
)
from ...core.api.api_constants import OPERATION_SUBTYPE_COMMAND
from ...core.identity.identity_constants import (
    IDENTITY_ATTR_FIELDS,
    IDENTITY_REFERENCE_ATTR_REFERENCES,
    IDENTITY_SUBTYPE_REFERENCE,
)
from ...core.object.meta_object import MetaObject
from ...core.object.object_constants import (
    OBJECT_SUBTYPE_ENTITY,
    OBJECT_SUBTYPE_PROJECTION,
    OBJECT_SUBTYPE_REPORT,
)
from ...core.relationship.relationship_constants import (
    CARDINALITY_ONE,
    RELATIONSHIP_ATTR_CARDINALITY,
    RELATIONSHIP_ATTR_OBJECT_REF,
)
from ...core.reporting.report_shape import report_shape
from ...core.transition.lifecycle import (
    entity_lineage,
    entity_transitions,
    operation_is_keyed,
    operation_target,
    primary_key_fields,
    projection_base_entity,
    resolve_object_on,
)
from ...meta_data import MetaData
from ...meta_root import MetaRoot
from ...persistence.origin.origin_constants import (
    ORIGIN_ATTR_FROM,
    ORIGIN_ATTR_VIA,
    ORIGIN_SUBTYPE_PASSTHROUGH,
)
from ..view.view_constants import VIEW_SUBTYPE_HOTLINK
from .group_views import group_views
from .screens_constants import (
    ENTITY_SCREEN_GROUP_NAMES,
    GROUP_ATTR_VIEWS,
    GROUP_NAME_CREATE,
    GROUP_NAME_LIST,
    GROUP_NAME_UPDATE,
    GROUP_NAME_VIEW,
    GROUP_SUBTYPE_VIEWS,
    PLACE_ATTR_OPENS,
    PLACE_SUBTYPE_PAGE,
    PROJECTION_SCREEN_GROUP_NAMES,
    STANDARD_GROUP_NAMES,
)

_BUILTIN_OBJECT_ACTIONS = frozenset({"create", "update", "delete"})
_STANDARD_GROUP_SET = frozenset(STANDARD_GROUP_NAMES)
PACKAGE_SEPARATOR = "::"
DOC_ATTR_TITLE = "title"


@dataclass(frozen=True)
class ScreenPlace:
    """One place on the screen map."""

    name: str
    kind: str
    title: str | None
    parent: str | None
    object: str | None
    group: str | None


@dataclass(frozen=True)
class ScreenArrow:
    """One directed move between two places on the screen map."""

    from_place: str
    to_place: str
    kind: str


@dataclass(frozen=True)
class ScreenMap:
    """The complete screen map of a loaded model, in canonical fixed order."""

    places: tuple[ScreenPlace, ...]
    arrows: tuple[ScreenArrow, ...]


def is_views_group(node: MetaData) -> bool:
    return node.type == TYPE_GROUP and node.sub_type == GROUP_SUBTYPE_VIEWS


def is_place_page(node: MetaData) -> bool:
    return node.type == TYPE_PLACE and node.sub_type == PLACE_SUBTYPE_PAGE


def string_attr(node: MetaData, attr: str) -> str | None:
    v = node.get_meta_attr(attr)
    return v if isinstance(v, str) and len(v) > 0 else None


def string_array_attr(node: MetaData, attr: str) -> list[str]:
    v = node.get_meta_attr(attr)
    if isinstance(v, (list, tuple)):
        return [x for x in v if isinstance(x, str)]
    if isinstance(v, str):
        return [v]
    return []


def is_drawn_object(obj: MetaData) -> bool:
    """Whether ``obj`` is a drawn object (concrete entity or projection with a store)."""
    if obj.type != TYPE_OBJECT:
        return False
    if obj.sub_type not in (OBJECT_SUBTYPE_ENTITY, OBJECT_SUBTYPE_PROJECTION):
        return False
    if obj.is_abstract:
        return False
    return any(c.type == TYPE_SOURCE for c in obj.children())


def _allowed_base_screen_kinds(sub_type: str) -> tuple[str, ...]:
    if sub_type == OBJECT_SUBTYPE_ENTITY:
        return ENTITY_SCREEN_GROUP_NAMES
    if sub_type == OBJECT_SUBTYPE_PROJECTION:
        return PROJECTION_SCREEN_GROUP_NAMES
    return ()


def _extra_screen_group_kind(group: MetaData, allowed: set[str]) -> str | None:
    if group.name in _STANDARD_GROUP_SET:
        return None
    visited: set[int] = {id(group)}
    cur = group.super_data
    while cur is not None and id(cur) not in visited:
        visited.add(id(cur))
        if cur.type != TYPE_GROUP:
            return None
        if cur.name in allowed:
            return cur.name
        cur = cur.super_data
    return None


@dataclass(frozen=True)
class DerivedPlaceInfo:
    group_name: str
    screen_kind: str
    place_name: str
    group_node: MetaData | None


@dataclass(frozen=True)
class WrittenPlaceInfo:
    node: MetaData
    name: str
    parent_name: str | None
    top_level: MetaData
    pkg: str


@dataclass
class PlaceIndex:
    root: MetaData
    drawn_objects: list[MetaData]
    object_qualifier: dict[int, str]
    derived_by_object: dict[int, list[DerivedPlaceInfo]]
    written_places: list[WrittenPlaceInfo]
    written_by_node: dict[int, WrittenPlaceInfo]
    top_level_written_by_key: dict[str, WrittenPlaceInfo]
    commands: list[MetaData]


def build_place_index(root: MetaData) -> PlaceIndex:
    top_level = root.own_children()
    drawn_objects = [c for c in top_level if c.type == TYPE_OBJECT and is_drawn_object(c)]

    obj_name_counts: dict[str, int] = {}
    for obj in drawn_objects:
        obj_name_counts[obj.name] = obj_name_counts.get(obj.name, 0) + 1
    object_qualifier: dict[int, str] = {}
    for obj in drawn_objects:
        object_qualifier[id(obj)] = (
            obj.resolution_key() if obj_name_counts[obj.name] > 1 else obj.name
        )

    derived_by_object: dict[int, list[DerivedPlaceInfo]] = {}
    for obj in drawn_objects:
        qualifier = object_qualifier[id(obj)]
        base_kinds = _allowed_base_screen_kinds(obj.sub_type)
        allowed_set = set(base_kinds)
        eff_groups = [c for c in obj.children() if is_views_group(c)]
        group_by_name = {g.name: g for g in eff_groups}

        entries: list[DerivedPlaceInfo] = []
        for k in base_kinds:
            entries.append(
                DerivedPlaceInfo(
                    group_name=k,
                    screen_kind=k,
                    place_name=f"{qualifier}.{k}",
                    group_node=group_by_name.get(k),
                )
            )
        for g in eff_groups:
            extra_kind = _extra_screen_group_kind(g, allowed_set)
            if extra_kind is not None:
                entries.append(
                    DerivedPlaceInfo(
                        group_name=g.name,
                        screen_kind=extra_kind,
                        place_name=f"{qualifier}.{g.name}",
                        group_node=g,
                    )
                )
        derived_by_object[id(obj)] = entries

    top_places = [c for c in top_level if is_place_page(c)]
    top_place_name_counts: dict[str, int] = {}
    for p in top_places:
        top_place_name_counts[p.name] = top_place_name_counts.get(p.name, 0) + 1

    written_places: list[WrittenPlaceInfo] = []
    written_by_node: dict[int, WrittenPlaceInfo] = {}
    top_level_written_by_key: dict[str, WrittenPlaceInfo] = {}

    def _collect(node: MetaData, parent_name: str | None, top_node: MetaData, pkg: str) -> None:
        name = (
            node.resolution_key()
            if parent_name is None and top_place_name_counts.get(node.name, 0) > 1
            else node.name
        )
        info = WrittenPlaceInfo(
            node=node, name=name, parent_name=parent_name, top_level=top_node, pkg=pkg
        )
        written_places.append(info)
        written_by_node[id(node)] = info
        if parent_name is None:
            top_level_written_by_key[node.resolution_key()] = info
        for child in node.own_children():
            if is_place_page(child):
                _collect(child, name, top_node, pkg)

    for p in top_places:
        _collect(p, None, p, effective_package_of(p))

    commands: list[MetaData] = []
    for child in top_level:
        if child.type != TYPE_API:
            continue
        for op in child.own_children():
            if op.type == TYPE_OPERATION and op.sub_type == OPERATION_SUBTYPE_COMMAND:
                commands.append(op)

    return PlaceIndex(
        root=root,
        drawn_objects=drawn_objects,
        object_qualifier=object_qualifier,
        derived_by_object=derived_by_object,
        written_places=written_places,
        written_by_node=written_by_node,
        top_level_written_by_key=top_level_written_by_key,
        commands=commands,
    )


def resolve_written_place(
    index: PlaceIndex, ref: str, referrer_node: MetaData
) -> WrittenPlaceInfo | None:
    if not ref:
        return None
    _, tail = split_child_tail(ref)
    if tail:
        return None

    referrer_top = top_level_node_of(referrer_node)
    referrer_pkg = effective_package_of(referrer_top)

    if PACKAGE_SEPARATOR in ref:
        try:
            keys = owner_candidate_keys(ref, referrer_pkg)
        except RefOverDropError:
            return None
        for k in keys:
            hit = index.top_level_written_by_key.get(k)
            if hit is not None:
                return hit
        return None

    if is_place_page(referrer_top):
        for p in index.written_places:
            if p.parent_name is not None and p.top_level is referrer_top and p.node.name == ref:
                return p

    try:
        bare_keys = owner_candidate_keys(ref, referrer_pkg)
    except RefOverDropError:
        return None
    for k in bare_keys:
        hit = index.top_level_written_by_key.get(k)
        if hit is not None:
            return hit

    if referrer_pkg:
        for p in index.written_places:
            if p.parent_name is not None and p.pkg == referrer_pkg and p.node.name == ref:
                return p
    for p in index.written_places:
        if p.parent_name is not None and p.pkg == "" and p.node.name == ref:
            return p
    return None


@dataclass(frozen=True)
class PlaceResolution:
    status: str  # "ok" | "ok-abstract-template" | "abstract" | "no-store" | "no-group" | "missing"
    place_name: str | None = None
    object_name: str | None = None
    group_name: str | None = None


def _resolve_derived_place(
    index: PlaceIndex, ref: str, referrer_node: MetaData
) -> PlaceResolution:
    owner, tail = split_child_tail(ref)
    if not tail.startswith("."):
        return PlaceResolution("missing")
    group_name = tail[1:]
    if not group_name or "." in group_name:
        return PlaceResolution("missing")

    referrer_pkg = effective_package_of(top_level_node_of(referrer_node))
    obj = resolve_object_ref(index.root, owner, referrer_pkg)
    if obj is None:
        return PlaceResolution("missing")
    if obj.is_abstract:
        return PlaceResolution("abstract", object_name=obj.name)
    if not is_drawn_object(obj):
        return PlaceResolution("no-store", object_name=obj.name)

    for d in index.derived_by_object.get(id(obj), ()):
        if d.group_name == group_name:
            return PlaceResolution("ok", place_name=d.place_name)
    return PlaceResolution("no-group", object_name=obj.name, group_name=group_name)


def _short_form_matches_abstract_object(obj: MetaData, group_name: str) -> bool:
    base_kinds = _allowed_base_screen_kinds(obj.sub_type)
    if not base_kinds:
        return False
    allowed_set = set(base_kinds)
    if group_name in allowed_set:
        return True
    for child in obj.children():
        if (
            is_views_group(child)
            and child.name == group_name
            and _extra_screen_group_kind(child, allowed_set) is not None
        ):
            return True
    return False


def resolve_opens_target(
    index: PlaceIndex,
    ref: str,
    referrer_node: MetaData,
    short_form_owner: MetaData | None,
) -> PlaceResolution:
    if not ref:
        return PlaceResolution("missing")
    _, tail = split_child_tail(ref)
    if tail:
        return _resolve_derived_place(index, ref, referrer_node)

    if short_form_owner is not None and PACKAGE_SEPARATOR not in ref:
        if is_drawn_object(short_form_owner):
            for d in index.derived_by_object.get(id(short_form_owner), ()):
                if d.group_name == ref:
                    return PlaceResolution("ok", place_name=d.place_name)
        elif short_form_owner.is_abstract and _short_form_matches_abstract_object(
            short_form_owner, ref
        ):
            return PlaceResolution("ok-abstract-template")

    written = resolve_written_place(index, ref, referrer_node)
    if written is not None:
        return PlaceResolution("ok", place_name=written.name)
    return PlaceResolution("missing")


def format_unresolved_message(carrier: str, target: str, res: PlaceResolution) -> str:
    if res.status == "abstract":
        return (
            f'{carrier} opens "{target}", which does not resolve — '
            f'"{res.object_name}" is abstract and has no places'
        )
    if res.status == "no-store":
        return (
            f'{carrier} opens "{target}", which does not resolve — '
            f'"{res.object_name}" has no store and has no places'
        )
    if res.status == "no-group":
        return (
            f'{carrier} opens "{target}", which does not resolve — '
            f'"{res.object_name}" has no place "{res.group_name}"'
        )
    return f'{carrier} opens "{target}", which does not resolve to any place'


def _object_has_own_named_member(index: PlaceIndex, obj: MetaData, entry: str) -> bool:
    if entry in _BUILTIN_OBJECT_ACTIONS:
        return True

    if (
        obj.sub_type == OBJECT_SUBTYPE_REPORT
        and isinstance(index.root, MetaRoot)
        and isinstance(obj, MetaObject)
    ):
        try:
            shape = report_shape(obj, index.root)
            if any(f.name == entry for f in shape.fields):
                return True
        except Exception:
            pass

    for child in obj.children():
        if child.type in (TYPE_FIELD, TYPE_RELATIONSHIP, TYPE_GROUP) and child.name == entry:
            return True

    if obj.sub_type == OBJECT_SUBTYPE_ENTITY:
        for tr in entity_transitions(obj):
            if tr.name == entry:
                return True
        lineage_ids = {id(e) for e in entity_lineage(obj)}
        for op in index.commands:
            if op.name != entry:
                continue
            target = operation_target(op)
            if target is not None and id(target) in lineage_ids:
                return True

    return False


def resolve_group_place_entry(root: MetaData, obj: MetaData, entry: str) -> MetaData | None:
    """Dedicated resolver for a place name written as an entry of a group's ``@views``.

    Looked up only when the owning object has no field, relationship, group or action of that name.
    """
    if not entry or "." in entry:
        return None
    index = build_place_index(root)
    if _object_has_own_named_member(index, obj, entry):
        return None
    hit = resolve_written_place(index, entry, obj)
    return hit.node if hit is not None else None


def _derived_hotlink_target(
    index: PlaceIndex, obj: MetaData, field: MetaData, self_view_place: str
) -> str | None:
    if field.name in primary_key_fields(obj):
        return self_view_place

    for child in obj.children():
        if child.type != TYPE_IDENTITY or child.sub_type != IDENTITY_SUBTYPE_REFERENCE:
            continue
        if field.name not in string_array_attr(child, IDENTITY_ATTR_FIELDS):
            continue
        ref_str = string_attr(child, IDENTITY_REFERENCE_ATTR_REFERENCES)
        if ref_str is None:
            continue
        target_obj = resolve_object_on(child, ref_str)
        if target_obj is not None and is_drawn_object(target_obj):
            return f"{index.object_qualifier[id(target_obj)]}.{GROUP_NAME_VIEW}"

    for child in field.children():
        if child.type != TYPE_ORIGIN or child.sub_type != ORIGIN_SUBTYPE_PASSTHROUGH:
            continue
        from_ref = string_attr(child, ORIGIN_ATTR_FROM)
        if from_ref is None:
            continue
        target_obj = resolve_object_on(child, from_ref)
        if target_obj is None or not is_drawn_object(target_obj):
            continue
        has_via = string_attr(child, ORIGIN_ATTR_VIA) is not None
        if has_via:
            return f"{index.object_qualifier[id(target_obj)]}.{GROUP_NAME_VIEW}"
        base_of_proj = (
            projection_base_entity(obj) if obj.sub_type == OBJECT_SUBTYPE_PROJECTION else None
        )
        if target_obj is not obj and target_obj is not base_of_proj:
            return f"{index.object_qualifier[id(target_obj)]}.{GROUP_NAME_VIEW}"

    return None


def screen_map(root: MetaData) -> ScreenMap:
    """Return the complete screen map (places and arrows, free and written) in canonical fixed order."""
    index = build_place_index(root)
    places: list[ScreenPlace] = []
    arrow_set: dict[tuple[str, str, str], ScreenArrow] = {}

    def add_arrow(from_place: str, to_place: str, kind: str) -> None:
        if from_place == to_place:
            return
        key = (from_place, to_place, kind)
        if key not in arrow_set:
            arrow_set[key] = ScreenArrow(from_place=from_place, to_place=to_place, kind=kind)

    for wp in index.written_places:
        places.append(
            ScreenPlace(
                name=wp.name,
                kind="page" if wp.parent_name is None else "step",
                title=string_attr(wp.node, DOC_ATTR_TITLE),
                parent=wp.parent_name,
                object=None,
                group=None,
            )
        )

        first_step = next((c for c in wp.node.own_children() if is_place_page(c)), None)
        if first_step is not None:
            step_info = index.written_by_node.get(id(first_step))
            if step_info is not None:
                add_arrow(wp.name, step_info.name, "free")

        for target in string_array_attr(wp.node, PLACE_ATTR_OPENS):
            res = resolve_opens_target(index, target, wp.node, None)
            if res.status == "ok" and res.place_name is not None:
                add_arrow(wp.name, res.place_name, "written")

    for obj in index.drawn_objects:
        qualifier = index.object_qualifier[id(obj)]
        derived = index.derived_by_object[id(obj)]
        list_place = f"{qualifier}.{GROUP_NAME_LIST}"
        view_place = f"{qualifier}.{GROUP_NAME_VIEW}"
        create_place = f"{qualifier}.{GROUP_NAME_CREATE}"
        update_place = f"{qualifier}.{GROUP_NAME_UPDATE}"
        is_entity = obj.sub_type == OBJECT_SUBTYPE_ENTITY

        eff_rels: dict[str, MetaData] = {}
        eff_fields: set[str] = set()
        for child in obj.children():
            if child.type == TYPE_RELATIONSHIP:
                eff_rels[child.name] = child
            elif child.type == TYPE_FIELD:
                eff_fields.add(child.name)

        for dp in derived:
            places.append(
                ScreenPlace(
                    name=dp.place_name,
                    kind=dp.screen_kind,
                    title=(
                        string_attr(dp.group_node, DOC_ATTR_TITLE)
                        if dp.group_node is not None
                        else None
                    ),
                    parent=None,
                    object=qualifier,
                    group=dp.group_name,
                )
            )

            if dp.screen_kind == GROUP_NAME_LIST:
                add_arrow(dp.place_name, view_place, "free")
                if is_entity:
                    add_arrow(dp.place_name, create_place, "free")
            elif dp.screen_kind == GROUP_NAME_VIEW and is_entity:
                add_arrow(dp.place_name, update_place, "free")
                add_arrow(dp.place_name, list_place, "free")
            elif dp.screen_kind in (GROUP_NAME_CREATE, GROUP_NAME_UPDATE) and is_entity:
                add_arrow(dp.place_name, view_place, "free")

            if dp.screen_kind in (GROUP_NAME_LIST, GROUP_NAME_VIEW):
                for entry in group_views(obj, dp.group_name):
                    view = entry.view
                    if view is None or view.sub_type != VIEW_SUBTYPE_HOTLINK:
                        continue
                    explicit_opens = string_attr(view, PLACE_ATTR_OPENS)
                    if explicit_opens is not None:
                        res = resolve_opens_target(index, explicit_opens, view, obj)
                        if res.status == "ok" and res.place_name is not None:
                            add_arrow(dp.place_name, res.place_name, "written")
                    elif entry.field is not None:
                        derived_target = _derived_hotlink_target(
                            index, obj, entry.field, view_place
                        )
                        if derived_target is not None:
                            add_arrow(dp.place_name, derived_target, "free")

            if dp.group_node is not None:
                for raw_entry in string_array_attr(dp.group_node, GROUP_ATTR_VIEWS):
                    dot_idx = raw_entry.find(".")
                    head = raw_entry if dot_idx == -1 else raw_entry[:dot_idx]
                    if head not in eff_fields and head in eff_rels:
                        rel = eff_rels[head]
                        target_ref = string_attr(rel, RELATIONSHIP_ATTR_OBJECT_REF)
                        if target_ref is not None:
                            target_obj = resolve_object_on(rel, target_ref)
                            if target_obj is not None and is_drawn_object(target_obj):
                                target_qual = index.object_qualifier[id(target_obj)]
                                is_one = (
                                    rel.get_meta_attr(RELATIONSHIP_ATTR_CARDINALITY)
                                    == CARDINALITY_ONE
                                )
                                if not is_one:
                                    add_arrow(
                                        dp.place_name, f"{target_qual}.{GROUP_NAME_VIEW}", "free"
                                    )
                                    add_arrow(
                                        dp.place_name, f"{target_qual}.{GROUP_NAME_LIST}", "free"
                                    )
                                elif dp.screen_kind not in (GROUP_NAME_CREATE, GROUP_NAME_UPDATE):
                                    add_arrow(
                                        dp.place_name, f"{target_qual}.{GROUP_NAME_VIEW}", "free"
                                    )
                    elif dot_idx == -1 and not _object_has_own_named_member(index, obj, raw_entry):
                        written = resolve_written_place(index, raw_entry, obj)
                        if written is not None:
                            add_arrow(dp.place_name, written.name, "written")

        if is_entity:
            for tr in entity_transitions(obj):
                opens = string_attr(tr, PLACE_ATTR_OPENS)
                if opens is None:
                    continue
                res = resolve_opens_target(index, opens, tr, None)
                if res.status != "ok" or res.place_name is None:
                    continue
                for dp in derived:
                    if dp.screen_kind == GROUP_NAME_VIEW or (
                        dp.group_node is not None
                        and tr.name in string_array_attr(dp.group_node, GROUP_ATTR_VIEWS)
                    ):
                        add_arrow(dp.place_name, res.place_name, "written")

            lineage_ids = {id(e) for e in entity_lineage(obj)}
            for op in index.commands:
                opens = string_attr(op, PLACE_ATTR_OPENS)
                if opens is None:
                    continue
                target = operation_target(op)
                if target is None or id(target) not in lineage_ids:
                    continue
                res = resolve_opens_target(index, opens, op, None)
                if res.status != "ok" or res.place_name is None:
                    continue
                default_kind = GROUP_NAME_VIEW if operation_is_keyed(op) else GROUP_NAME_LIST
                for dp in derived:
                    if dp.screen_kind == default_kind or (
                        dp.group_node is not None
                        and op.name in string_array_attr(dp.group_node, GROUP_ATTR_VIEWS)
                    ):
                        add_arrow(dp.place_name, res.place_name, "written")

    places.sort(key=lambda p: p.name)
    arrows = sorted(arrow_set.values(), key=lambda a: (a.from_place, a.to_place, a.kind))
    return ScreenMap(places=tuple(places), arrows=tuple(arrows))
