"""screens_provider -- the screens vocabulary (cross-port ``metaobjects-screens``, ADR-0075).

Registers ``group.views`` (default subtype ``group``) from ``spec/metamodel/screens.json``,
admits ``group.*`` on every ``object.*``, and admits ``validator.*`` under every ``view.*``.
"""
from __future__ import annotations

from ....provider import Provider
from ....registry import ChildRule, TypeDefinition, TypeRegistry
from ....shared.base_types import TYPE_ATTR, TYPE_GROUP, TYPE_OBJECT, TYPE_VIEW
from ....spec_metamodel import load_provider_types
from ...provider_extends import attr_schema_from_entry, register_extends
from .meta_group import MetaGroup
from .screens_constants import (
    GROUP_SUBTYPE_VIEWS,
    SCREENS_PROVIDER_ID,
)

_SCREENS_FILE = "screens.json"

screens_provider = Provider(
    SCREENS_PROVIDER_ID,
    dependencies=("metaobjects-core-types", "metaobjects-rules"),
)

for _t in load_provider_types(_SCREENS_FILE):
    _child_rules = [ChildRule(TYPE_ATTR, "*")] + [
        ChildRule(
            child_type=c.child_type,
            child_sub_type=c.child_sub_type,
            child_name=c.child_name,
            min=c.min,
            max=c.max,
            max_is_null=c.max_is_null,
            named=c.named,
        )
        for c in _t.children
    ]
    screens_provider.add(
        TypeDefinition(
            type=_t.type,
            sub_type=_t.sub_type,
            factory=MetaGroup,
            extends_base=_t.extends_base,
            attrs=[attr_schema_from_entry(a) for a in _t.attrs],
            child_rules=_child_rules,
            parents=list(_t.parents),
        )
    )


def _register(registry: TypeRegistry) -> None:
    register_extends(
        registry,
        _SCREENS_FILE,
        field_subtype_expansion={
            TYPE_OBJECT: tuple(registry.all_sub_types_of(TYPE_OBJECT)),
            TYPE_VIEW: tuple(registry.all_sub_types_of(TYPE_VIEW)),
        },
    )
    registry.set_default_sub_type(TYPE_GROUP, GROUP_SUBTYPE_VIEWS)


screens_provider.on_register(_register)
