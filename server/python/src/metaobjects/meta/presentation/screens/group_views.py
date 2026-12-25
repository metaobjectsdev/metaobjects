"""``group_views(obj, name)`` — effective view entries with ADR-0075 section 3.3 defaults.

ADR-0039: resolving throughout — reads effective groups, effective ``@views``, effective fields,
effective views on fields, effective identities and effective ``layout.dataGrid @columns``.
"""
from __future__ import annotations

from dataclasses import dataclass

from ...meta_data import MetaData
from ...meta_root import MetaRoot
from ....shared.base_types import (
    TYPE_FIELD,
    TYPE_GROUP,
    TYPE_IDENTITY,
    TYPE_LAYOUT,
    TYPE_ORIGIN,
    TYPE_VALIDATOR,
    TYPE_VIEW,
)
from ...core.field.credential import is_credential_field
from ...core.field.field_constants import (
    FIELD_ATTR_AUTO_SET,
    FIELD_ATTR_DEFAULT,
    FIELD_ATTR_FORM_EXCLUDE,
    FIELD_ATTR_MUTABILITY,
    FIELD_ATTR_REQUIRED,
    FIELD_SUBTYPE_STRING,
    MUTABILITY_READ_ONLY,
    MUTABILITY_WRITE_ONCE,
)
from ...core.identity.identity_constants import (
    GENERATION_ASSIGNED,
    IDENTITY_ATTR_FIELDS,
    IDENTITY_ATTR_GENERATION,
    IDENTITY_SUBTYPE_PRIMARY,
)
from ...core.object.meta_object import MetaObject
from ...core.object.object_constants import (
    OBJECT_SUBTYPE_PROJECTION,
    OBJECT_SUBTYPE_REPORT,
)
from ...core.reporting.report_shape import report_shape
from ..layout.layout_constants import (
    LAYOUT_ATTR_COLUMNS,
    LAYOUT_SUBTYPE_DATA_GRID,
)
from .group_entry_resolver import (
    GroupViewActionKind,
    GroupViewEntryKind,
    ObjectGroupEntryScope,
    build_object_group_entry_scope,
    resolve_relation_section_action_target,
)
from .screens_constants import (
    GROUP_ATTR_VIEWS,
    GROUP_NAME_CHOICE,
    GROUP_NAME_CREATE,
    GROUP_NAME_LIST,
    GROUP_NAME_UPDATE,
    GROUP_NAME_VIEW,
    GROUP_SUBTYPE_VIEWS,
)


@dataclass(frozen=True)
class GroupViewEntry:
    """One resolved entry of a view group (``group_views(obj, name)``)."""

    text: str
    field: MetaData | None = None
    view: MetaData | None = None
    kind: GroupViewEntryKind = "field"
    relationship: MetaData | None = None
    target_group: MetaData | None = None
    action: MetaData | None = None
    action_kind: GroupViewActionKind | None = None
    section: MetaData | None = None


def _is_db_auto_default(field: MetaData) -> bool:
    db_default = field.get_meta_attr("dbDefault")
    if isinstance(db_default, str):
        return db_default.upper() in ("CURRENT_TIMESTAMP", "NOW", "NOW()")
    if field.sub_type == "enum":
        return False
    default_val = field.get_meta_attr(FIELD_ATTR_DEFAULT)
    if not isinstance(default_val, str):
        return False
    return default_val.upper() in ("CURRENT_TIMESTAMP", "NOW", "NOW()")


def _primary_key_field_names(obj: MetaData) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for child in obj.children():
        if child.type != TYPE_IDENTITY or child.sub_type != IDENTITY_SUBTYPE_PRIMARY:
            continue
        fields = child.get_meta_attr(IDENTITY_ATTR_FIELDS)
        if isinstance(fields, (list, tuple)):
            for f in fields:
                if isinstance(f, str) and f not in seen:
                    seen.add(f)
                    out.append(f)
    return out


def _generated_primary_key_fields(obj: MetaData) -> set[str]:
    out: set[str] = set()
    for child in obj.children():
        if child.type != TYPE_IDENTITY or child.sub_type != IDENTITY_SUBTYPE_PRIMARY:
            continue
        gen = child.get_meta_attr(IDENTITY_ATTR_GENERATION)
        if not isinstance(gen, str) or gen == "" or gen == GENERATION_ASSIGNED:
            continue
        fields = child.get_meta_attr(IDENTITY_ATTR_FIELDS)
        if isinstance(fields, (list, tuple)):
            for f in fields:
                if isinstance(f, str):
                    out.add(f)
    return out


def _is_settable(field: MetaData, generated_pks: set[str], mode: str) -> bool:
    if field.get_meta_attr(FIELD_ATTR_FORM_EXCLUDE) is True:
        return False
    if is_credential_field(field):  # type: ignore[arg-type]
        return False
    mut = field.get_meta_attr(FIELD_ATTR_MUTABILITY)
    if mut == MUTABILITY_READ_ONLY:
        return False
    if mode == "update" and mut == MUTABILITY_WRITE_ONCE:
        return False
    auto_set = field.get_meta_attr(FIELD_ATTR_AUTO_SET)
    if isinstance(auto_set, str) and auto_set != "":
        return False
    if any(c.type == TYPE_ORIGIN for c in field.children()):
        return False
    if field.name in generated_pks:
        return False
    if _is_db_auto_default(field):
        return False
    return True


def _is_field_required(field: MetaData) -> bool:
    if field.get_meta_attr(FIELD_ATTR_REQUIRED) is True:
        return True
    return any(c.type == TYPE_VALIDATOR and c.sub_type == "required" for c in field.children())


def _is_text_field_for_choice(field: MetaData) -> bool:
    return (
        field.sub_type == FIELD_SUBTYPE_STRING
        and not field.is_array
        and not is_credential_field(field)  # type: ignore[arg-type]
    )


def _effective_fields(obj: MetaData) -> list[MetaData]:
    return [c for c in obj.children() if c.type == TYPE_FIELD]


def _default_view_for_field(field: MetaData) -> MetaData | None:
    for child in field.children():
        if child.type == TYPE_VIEW:
            return child
    return None


def _field_default_entry(field: MetaData) -> GroupViewEntry:
    return GroupViewEntry(
        text=field.name,
        field=field,
        view=_default_view_for_field(field),
        kind="field",
    )


def _report_field_names(obj: MetaData) -> set[str] | None:
    if obj.sub_type != OBJECT_SUBTYPE_REPORT or not isinstance(obj, MetaObject):
        return None
    root = obj.root()
    if not isinstance(root, MetaRoot):
        return None
    try:
        shape = report_shape(obj, root)
        return {f.name for f in shape.fields}
    except Exception:
        return None


def _resolve_field_entry(
    field_map: dict[str, MetaData],
    report_fields: set[str] | None,
    text: str,
    section: MetaData | None,
) -> GroupViewEntry | None:
    dot_idx = text.find(".")
    if dot_idx == -1:
        field = field_map.get(text)
        if field is not None:
            return GroupViewEntry(
                text=text,
                field=field,
                view=_default_view_for_field(field),
                kind="field",
                section=section,
            )
        if report_fields is not None and text in report_fields:
            return GroupViewEntry(text=text, field=None, view=None, kind="field", section=section)
        return None
    field_name = text[:dot_idx]
    view_name = text[dot_idx + 1 :]
    if not field_name or not view_name or "." in view_name:
        return None
    field = field_map.get(field_name)
    if field is None:
        return None
    view = next(
        (c for c in field.children() if c.type == TYPE_VIEW and c.name == view_name),
        None,
    )
    if view is None:
        return None
    return GroupViewEntry(text=text, field=field, view=view, kind="field", section=section)


def _expand_group_entries(
    group: MetaData,
    field_map: dict[str, MetaData],
    report_fields: set[str] | None,
    scope: ObjectGroupEntryScope,
    section: MetaData | None,
    visiting: set[int],
    out: list[GroupViewEntry],
) -> None:
    raw = group.get_meta_attr(GROUP_ATTR_VIEWS)
    if not isinstance(raw, (list, tuple)):
        return
    for text in raw:
        if not isinstance(text, str):
            continue
        field_entry = _resolve_field_entry(field_map, report_fields, text, section)
        if field_entry is not None:
            out.append(field_entry)
            continue
        extended = resolve_relation_section_action_target(scope, text)
        if extended is not None:
            if extended.section_group is not None:
                sid = id(extended.section_group)
                if sid not in visiting:
                    visiting.add(sid)
                    _expand_group_entries(
                        extended.section_group,
                        field_map,
                        report_fields,
                        scope,
                        extended.section_group,
                        visiting,
                        out,
                    )
                    visiting.discard(sid)
                continue
            out.append(
                GroupViewEntry(
                    text=text,
                    field=None,
                    view=None,
                    kind=extended.kind,
                    relationship=extended.relationship,
                    target_group=extended.target_group,
                    action=extended.action,
                    action_kind=extended.action_kind,
                    section=section,
                )
            )
            continue
        out.append(GroupViewEntry(text=text, field=None, view=None, kind="unresolved", section=section))


def _effective_group(obj: MetaData, name: str) -> MetaData | None:
    for child in obj.children():
        if child.type == TYPE_GROUP and child.sub_type == GROUP_SUBTYPE_VIEWS and child.name == name:
            return child
    return None


def _data_grid_columns(obj: MetaData) -> list[str] | None:
    grids = [c for c in obj.children() if c.type == TYPE_LAYOUT and c.sub_type == LAYOUT_SUBTYPE_DATA_GRID]
    ordered = [g for g in grids if g.name == GROUP_NAME_LIST] + [g for g in grids if g.name != GROUP_NAME_LIST]
    for grid in ordered:
        cols = grid.get_meta_attr(LAYOUT_ATTR_COLUMNS)
        if isinstance(cols, (list, tuple)) and len(cols) > 0:
            return [c for c in cols if isinstance(c, str)]
    return None


def group_views(obj: MetaData, name: str) -> list[GroupViewEntry]:
    """Return the flat ordered view entries of group ``name`` on ``obj``, opening nested sections
    in place and applying ADR-0075 defaults when the group is not explicitly declared."""
    fields = _effective_fields(obj)
    field_map = {f.name: f for f in fields}
    report_fields = _report_field_names(obj)

    group = _effective_group(obj, name)
    if group is not None:
        scope = build_object_group_entry_scope(obj)
        out: list[GroupViewEntry] = []
        visiting: set[int] = {id(group)}
        _expand_group_entries(group, field_map, report_fields, scope, None, visiting, out)
        return out

    if name == GROUP_NAME_LIST:
        cols = _data_grid_columns(obj)
        if cols is not None:
            return [
                _resolve_field_entry(field_map, report_fields, col, None)
                or GroupViewEntry(text=col, field=None, view=None, kind="unresolved")
                for col in cols
            ]
        return [_field_default_entry(f) for f in fields]
    if name == GROUP_NAME_VIEW:
        return [_field_default_entry(f) for f in fields]
    if name == GROUP_NAME_CREATE:
        generated_pks = _generated_primary_key_fields(obj)
        return [_field_default_entry(f) for f in fields if _is_settable(f, generated_pks, "create")]
    if name == GROUP_NAME_UPDATE:
        generated_pks = _generated_primary_key_fields(obj)
        return [_field_default_entry(f) for f in fields if _is_settable(f, generated_pks, "update")]
    if name == GROUP_NAME_CHOICE:
        for f in fields:
            if _is_text_field_for_choice(f) and _is_field_required(f):
                return [_field_default_entry(f)]
        for f in fields:
            if _is_text_field_for_choice(f):
                return [_field_default_entry(f)]
        pk_entries: list[GroupViewEntry] = []
        for pk_name in _primary_key_field_names(obj):
            f = field_map.get(pk_name)
            if f is not None:
                pk_entries.append(_field_default_entry(f))
        return pk_entries
    return []


def group_settable_fields(obj: MetaData, mode: str) -> list[MetaData]:
    """Return the distinct settable fields of ``obj``'s ``create`` or ``update`` group,
    counting fields inside nested sections and excluding non-field and non-settable entries."""
    if obj.sub_type in (OBJECT_SUBTYPE_PROJECTION, OBJECT_SUBTYPE_REPORT):
        return []
    mode_str = mode.value if hasattr(mode, "value") else str(mode)
    group_name = GROUP_NAME_UPDATE if mode_str == "update" else GROUP_NAME_CREATE
    mode_key = "update" if mode_str == "update" else "create"
    generated_pks = _generated_primary_key_fields(obj)
    seen: set[str] = set()
    out: list[MetaData] = []
    for entry in group_views(obj, group_name):
        if entry.kind != "field" or entry.field is None:
            continue
        if entry.field.name in seen:
            continue
        if not _is_settable(entry.field, generated_pks, mode_key):
            continue
        seen.add(entry.field.name)
        out.append(entry.field)
    return out
