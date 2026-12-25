"""``group_members(obj, name)`` — effective member names with ADR-0075 section 3 defaults.

ADR-0039: resolving throughout — reads effective groups, effective members, effective fields,
effective identities and effective ``layout.dataGrid @columns``.
"""
from __future__ import annotations

from ...meta_data import MetaData
from ....shared.base_types import (
    TYPE_FIELD,
    TYPE_GROUP,
    TYPE_IDENTITY,
    TYPE_LAYOUT,
    TYPE_MEMBER,
    TYPE_ORIGIN,
)
from ...core.field.credential import is_credential_field
from ...core.field.field_constants import (
    FIELD_ATTR_AUTO_SET,
    FIELD_ATTR_DEFAULT,
    FIELD_ATTR_FORM_EXCLUDE,
    FIELD_ATTR_MUTABILITY,
    MUTABILITY_READ_ONLY,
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
    GROUP_NAME_CREATE,
    GROUP_NAME_LIST,
    GROUP_NAME_UPDATE,
    GROUP_NAME_VIEW,
    GROUP_SUBTYPE_MEMBERS,
    MEMBER_SUBTYPE_FIELD,
)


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


def _is_server_set_for_create(field: MetaData, generated_pks: set[str]) -> bool:
    if field.get_meta_attr(FIELD_ATTR_FORM_EXCLUDE) is True:
        return True
    if is_credential_field(field):  # type: ignore[arg-type]
        return True
    if field.get_meta_attr(FIELD_ATTR_MUTABILITY) == MUTABILITY_READ_ONLY:
        return True
    auto_set = field.get_meta_attr(FIELD_ATTR_AUTO_SET)
    if isinstance(auto_set, str) and auto_set != "":
        return True
    if any(c.type == TYPE_ORIGIN for c in field.children()):
        return True
    if field.name in generated_pks:
        return True
    if _is_db_auto_default(field):
        return True
    return False


def _effective_fields(obj: MetaData) -> list[MetaData]:
    return [c for c in obj.children() if c.type == TYPE_FIELD]


def _effective_group(obj: MetaData, name: str) -> MetaData | None:
    for child in obj.children():
        if child.type == TYPE_GROUP and child.sub_type == GROUP_SUBTYPE_MEMBERS and child.name == name:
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


def group_members(obj: MetaData, name: str) -> list[str]:
    """Return the ordered field names of group ``name`` on ``obj``, applying ADR-0075 defaults."""
    group = _effective_group(obj, name)
    if group is not None:
        return [
            c.name
            for c in group.children()
            if c.type == TYPE_MEMBER and c.sub_type == MEMBER_SUBTYPE_FIELD
        ]
    if name == GROUP_NAME_UPDATE:
        return group_members(obj, GROUP_NAME_CREATE)
    if name == GROUP_NAME_CREATE:
        generated_pks = _generated_primary_key_fields(obj)
        return [f.name for f in _effective_fields(obj) if not _is_server_set_for_create(f, generated_pks)]
    if name == GROUP_NAME_VIEW:
        return [f.name for f in _effective_fields(obj)]
    if name == GROUP_NAME_LIST:
        cols = _data_grid_columns(obj)
        if cols is not None:
            return cols
        return [f.name for f in _effective_fields(obj)]
    return []
