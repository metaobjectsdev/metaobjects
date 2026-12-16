"""systems_provider -- the systems vocabulary (cross-port ``metaobjects-systems-core``).

ADR-0070, new in 1.4.0: organizations, systems, apps, builds, resources, roles and the
roles' grants, plus ``@resource`` on ``source.rdb``/``.document``/``.search``, read
from ``spec/metamodel/systems.json`` so the types, their attrs, their structural children
and their reference facets (``system @owner``, ``app @runsAs``, ``role @memberOf``,
``role.token @heldBy``) are single-sourced from the shared definition. The references are
enforced by the generic reference resolver. The provider also registers three model rules
(``apis``, ``extracts``, ``schedules``; ADR-0070 Amendment 5, ``systems_rules.py``), which
``metaobjects verify`` runs and the loader never does. It is its
OWN provider, in the default bundle after requirements, and admits ``organization.company``
and ``system.software`` on a document root through the file's ``extends``. Mirrors the TS
``systemsCoreProvider``.
"""
from __future__ import annotations

from ....provider import Provider
from ....registry import ChildRule, TypeDefinition, TypeRegistry
from ....shared.base_types import TYPE_ATTR, TYPE_SOURCE
from ...persistence.source.meta_source import MetaSource
from ....spec_metamodel import load_provider_types
from ...provider_extends import attr_schema_from_entry, register_extends
from .meta_systems_node import MetaSystemsNode

SYSTEMS_CORE_PROVIDER_ID = "metaobjects-systems-core"
_SYSTEMS_FILE = "systems.json"

systems_provider = Provider(SYSTEMS_CORE_PROVIDER_ID, dependencies=("metaobjects-core-types",))

for _t in load_provider_types(_SYSTEMS_FILE):
    systems_provider.add(
        TypeDefinition(
            type=_t.type,
            sub_type=_t.sub_type,
            # source.document and source.search are sources: MetaSource backs them, as
            # it backs core's source subtypes.
            factory=MetaSource if _t.type == TYPE_SOURCE else MetaSystemsNode,
            extends_base=_t.extends_base,
            attrs=[attr_schema_from_entry(a) for a in _t.attrs],
            # Structural children are re-derived from systems.json by the strict
            # structural pass; the any-attr wildcard is the only rule declared here.
            child_rules=[ChildRule(TYPE_ATTR, "*")],
        )
    )


def _register(registry: TypeRegistry) -> None:
    register_extends(registry, _SYSTEMS_FILE)
    # ADR-0070 Amendment 5: the whole-model rules `verify` runs over this vocabulary.
    from .systems_rules import SYSTEMS_RULES

    for rule in SYSTEMS_RULES:
        registry.register_model_rule(rule)


systems_provider.on_register(_register)
