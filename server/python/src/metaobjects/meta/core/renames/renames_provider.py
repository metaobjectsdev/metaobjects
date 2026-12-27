"""renames_provider -- the rename record (cross-port ``metaobjects-renames``, ADR-0076).

Registers the universal ``@renamedFrom`` common attr from ``spec/metamodel/renames.json``,
accepted on every metatype.
"""
from __future__ import annotations

from ....provider import Provider
from ....registry import TypeRegistry
from ....spec_metamodel import load_provider_types
from ...provider_extends import attr_schema_from_entry
from .renames_constants import RENAMES_PROVIDER_ID

_RENAMES_FILE = "renames.json"

renames_provider = Provider(RENAMES_PROVIDER_ID, dependencies=("metaobjects-core-types",))


def _register(registry: TypeRegistry) -> None:
    registry.register_common_attrs(
        [attr_schema_from_entry(a) for t in load_provider_types(_RENAMES_FILE) for a in t.attrs]
    )


renames_provider.on_register(_register)
