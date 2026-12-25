"""``group_views(obj, name)`` — effective view entries with ADR-0075 section 3.3 defaults.

ADR-0039: resolving throughout — reads effective groups, effective ``@views``, effective fields,
effective views on fields, effective identities and effective ``layout.dataGrid @columns``.
"""
from __future__ import annotations

from dataclasses import dataclass

from ...meta_data import MetaData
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
from ..layout.layout_constants import (
    LAYOUT_ATTR_COLUMNS,
    LAYOUT_SUBTYPE_DATA_GRID,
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
    field: MetaData | None
    view: MetaData | None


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
    return GroupViewEntry(text=field.name, field=field, view=_default_view_for_field(field))


def _resolve_entry(field_map: dict[str, MetaData], text: str) -> GroupViewEntry:
    dot_idx = text.find(".")
    if dot_idx == -1:
        field = field_map.get(text)
        return GroupViewEntry(
            text=text,
            field=field,
            view=_default_view_for_field(field) if field is not None else None,
        )
    field_name = text[:dot_idx]
    view_name = text[dot_idx + 1 :]
    if not field_name or not view_name or "." in view_name:
        return GroupViewEntry(text=text, field=None, view=None)
    field = field_map.get(field_name)
    if field is None:
        return GroupViewEntry(text=text, field=None, view=None)
    view = next(
        (c for c in field.children() if c.type == TYPE_VIEW and c.name == view_name),
        None,
    )
    return GroupViewEntry(text=text, field=field, view=view)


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
    """Return the ordered view entries of group ``name`` on ``obj``, applying ADR-0075 defaults."""
    fields = _effective_fields(obj)
    field_map = {f.name: f for f in fields}

    group = _effective_group(obj, name)
    if group is not None:
        raw = group.get_meta_attr(GROUP_ATTR_VIEWS)
        if not isinstance(raw, (list, tuple)):
            return []
        return [_resolve_entry(field_map, entry) for entry in raw if isinstance(entry, str)]

    if name == GROUP_NAME_LIST:
        cols = _data_grid_columns(obj)
        if cols is not None:
            return [_resolve_entry(field_map, col) for col in cols]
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
