"""MetaRoot — the metadata.root node."""
from __future__ import annotations

from typing import TYPE_CHECKING

from ..naming import NamingRules
from ..api_settings import ApiSettings
from ..rules_settings import DEFAULT_RULES_SETTINGS, RulesSettings
from ..timers_settings import DEFAULT_TIMERS_SETTINGS, TimersSettings
from ..wire import WireFormat
from .meta_data import MetaData

if TYPE_CHECKING:
    from ..model_rules import RegisteredModelRule


class MetaRoot(MetaData):
    def __init__(self, type_: str, sub_type: str, name: str) -> None:
        super().__init__(type_, sub_type, name)
        # ADR-0058 — the ONE project physical-naming setting, read by every resolver
        # via `naming_rules_of()`. Defaults to `NamingRules()` (both `snake_case`) for
        # a root nobody has attached project config to (a hand-built tree, a bare
        # `MetaDataLoader.from_directory()` call with no project). A project-aware
        # load (the CLI's collection ladder, `naming.attach_naming`) overwrites this
        # after loading — never during construction, since the loader seeds an empty
        # root before any file is read.
        self.naming: NamingRules = NamingRules()
        # ADR-0019 Amendment 2 — the project `wire` setting (output form of the generated
        # REST surface), attached by the same project-aware loads as `naming`; read with
        # `wire_of()`. `native` for both keys until a load attaches the project's own.
        self.wire: WireFormat = WireFormat()
        # ADR-0066 — the project `rules` / `verify` settings, attached by the same project-aware
        # loads as `wire`; read with `rules_settings_of()`. Defaults until a load attaches them.
        self.rules_settings: RulesSettings = DEFAULT_RULES_SETTINGS
        # The project `api` setting (page size, unknown-field rule), attached the same way; read with `api_of()`.
        self.api: ApiSettings = ApiSettings()
        # The project `timers` setting (`timers.generate`), attached the same way; read with `timers_of()`.
        self.timers: TimersSettings = DEFAULT_TIMERS_SETTINGS
        # ADR-0072 — whether the project sets `tenancy`, attached the same way.
        self.tenancy_set: bool = False
        # The resolution keys of the top-level nodes only REFERENCE sources declare
        # (`{"path": ..., "reference": true}` in `.metaobjects/config.json`). They load and
        # resolve like any other node; no generator emits them, because another run owns them.
        # Set by the project-aware load; empty for a tree loaded with no reference source.
        self.reference_nodes: frozenset[str] = frozenset()
        # The packages this project's dependencies own (FR-023): their nodes load and resolve,
        # and are their owner's to check. Set by the project-aware load; empty otherwise.
        self.imported_packages: frozenset[str] = frozenset()
        # Round 2 call 16(a) -- the whole-model rules the load that built this tree registered,
        # in registration order (`TypeRegistry.register_model_rule`). verify's model-rules gate
        # runs them; the loader never does.
        self.model_rules: "list[RegisteredModelRule]" = []
