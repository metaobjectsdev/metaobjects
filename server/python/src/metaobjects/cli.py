"""The ``metaobjects`` console-script — codegen `gen` + drift `verify` (SP-E Unit 2).

Two subcommands:

  metaobjects gen    <metadataDir> --out <dir> [--package <pkg>]
                     [--templates <dir>] [--template-spec <json>]
      Load metadata, run the Python codegen generator suite, and write files
      under ``--out`` (guarded by the @generated header). Prints each written
      file. Non-zero exit on a load error. ``--template-spec`` appends the
      declarative Mustache template generators (scope perEntity/perPackage/
      perModel + outputPattern) described by a JSON spec.

      ``--templates <dir>`` is the on-disk root every template ref resolves
      under. It feeds BOTH the ``--template-spec`` pass and the ``render-helper``
      generator's build-time drift gate; until 1.0.5 it reached only the former,
      so ``--generators render-helper`` read a hardcoded ``templates`` whatever
      this flag said.

  metaobjects verify <metadataDir> [--codegen] [--templates] [--deps] [--db URL] ...
      Drift gate with explicit subverbs (ADR-0021 D2 — one verify vocabulary
      across ports):

        --codegen    regenerate into a temp dir + diff against the committed
                     ``--out`` tree. Every emitted ``.py`` module must compile
                     first, so generated Python that does not compile fails.
                     The column naming comes from ``naming.columns`` in
                     ``.metaobjects/config.json`` (ADR-0058), the same setting
                     ``gen`` reads, so the ``names`` generator's constants match
                     the committed tree; when another column rule, another
                     table rule, or both reproduce that tree, verify reports a
                     naming mismatch naming the setting instead of asking you
                     to regenerate.
        --templates  template/prompt ``{{field}}`` ↔ payload-VO drift — the
                     render ``verify()`` gate — resolving each ``template.*``
                     node's refs via a filesystem provider rooted at
                     ``templates`` in ``metaobjects.config.yaml`` (else
                     ``--prompts``), over the config's ``metadata``. Alone it
                     checks prompt templates only: it neither compares nor
                     compiles generated code.
        --deps       dependency drift (FR-023): re-resolve each declared
                     dependency's ``path`` and compare its artifact's hash with
                     ``.metaobjects/deps.lock.json`` (``metaobjects deps check``
                     is the same comparison plus a load of the locked snapshots).
                     Opt-in: never part of a bare ``verify``.
        --db URL     REJECTED in the Python port (exit 2): schema verify is the
                     migrate engine (ADR-0015), not this CLI.

      Combining flags runs each requested mode and aggregates the exit code
      (non-zero if ANY mode drifts). A bare ``verify`` runs ``--codegen`` and
      ``--templates`` (the cross-port default gate set) and prints a one-line
      note that the explicit subverbs exist.

Named ``metaobjects``, NOT ``meta``: ``meta`` is the Node schema CLI. This CLI
intentionally has NO ``migrate`` subcommand — schema migrations run in your own tool or the Node
reference helper (ADR-0015 Amendment 2). The ``--codegen`` mode shares the exact same generation
code path as ``gen`` (verify = gen-to-temp + diff), so drift can never be a
generator-wiring divergence between the two commands.
"""

from __future__ import annotations

import argparse
import contextlib
import dataclasses
import json
import os
import re
import sys
import traceback
from pathlib import Path
from typing import Any, Callable, Mapping

from metaobjects import MetaDataLoader, port_gaps
from metaobjects.errors import ErrorCode, MetaError, ParseError
from metaobjects.config.dependencies import (
    Collection,
    imported_from,
    refuse_library_package_misuse,
    reference_nodes_of,
    refuse_unowned_packages,
)
from metaobjects.config.dependencies import read_lock
from metaobjects.config.dependency_check import (
    check_dependencies,
    format_check_line,
    prove_locked_set_loads,
    summary_line,
)
from metaobjects.config.neutral_config import find_project_dir, read_neutral_config
from metaobjects.api_settings import (
    API_KEY_GUARD,
    API_KEY_PAGINATION,
    API_KEY_UNKNOWN_FIELDS,
    INIT_DEFAULT_LIMIT,
    INIT_GUARD,
    INIT_MAX_LIMIT,
    PAGINATION_KEY_DEFAULT_LIMIT,
    PAGINATION_KEY_MAX_LIMIT,
    UNKNOWN_FIELDS_REJECT,
    ApiSettings,
)
from metaobjects.timers_settings import DEFAULT_TIMERS_SETTINGS
from metaobjects.field_lint import lint_duplicate_fields, lint_reference_fields
from metaobjects.loader.meta_data_loader import LoadResult
from metaobjects.loader.sources import FileSource
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.agent_context import (
    AGENT_CONTEXT_MANIFEST_PATH,
    agent_context_staleness,
    installed_metaobjects_version,
)
from metaobjects.meta.core.requirement.requirement_constants import REQUIREMENT_STATUSES
from metaobjects.meta.meta_data import MetaData
from metaobjects.requirement_check import (
    SEVERITY_ERROR,
    Diagnostic,
    check_requirements,
    refuses_before_generating,
    scan_settings_of,
    format_requirement_summary,
    scan_requirements,
    summarise_requirements,
)
from metaobjects.requirement_results import RequirementResultsError, read_junit_results
from metaobjects.codegen.config import DEFAULT_API_PREFIX, CaptureKeys, GenConfig, PlanRecord
from metaobjects.codegen.overwrite_policy import (
    STATUS_SKIPPED,
    STATUS_UNCHANGED,
    HASHES_FILE,
    HashManifest,
    has_hash_manifest,
    is_pristine_generated,
    manifest_batch,
    objects_of_root,
    read_generated_hash,
    set_placement_objects,
)
from metaobjects.codegen.project_config import (
    CONFIG_FILENAME,
    ConfigError,
    GeneratorSettings,
    ProjectConfig,
    TargetConfig,
    load_project_config,
)
from metaobjects.codegen.generator import (
    Generator,
    SelectedGenerator,
    generator_cacheable,
    generator_extra_inputs,
    generator_model_inputs,
)
from metaobjects.codegen import model_key, skip
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.extractor_generator import extractor_generator
from metaobjects.codegen.generators.filter_allowlist_generator import (
    filter_allowlist_generator,
)
from metaobjects.codegen.generators.names_generator import names_generator
from metaobjects.codegen.generators.output_parser_generator import (
    output_parser_generator,
)
from metaobjects.codegen.generators.output_prompt_generator import (
    output_prompt_generator,
)
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.codegen.generator_registry import (
    GENERATOR_REGISTRY,
    GeneratorBuildContext,
    RequirementTestsOptions,
    get_generator,
    list_generators,
    resolve_options,
    unsatisfied_requires,
)
from metaobjects.codegen.generator_skeleton import (
    SCOPES as GENERATOR_SCOPES,
    factory_name_for,
    is_kebab,
    module_stem,
    render_generator_skeleton,
)
from metaobjects.codegen.project_import import import_project_symbol
from metaobjects.codegen.orphan_sweep import refused_orphan_message, sweep_orphans, sweep_scope
from metaobjects.codegen.runner import run_gen
from metaobjects.agent_check import (
    ensure_state_ignored,
    run_agent_check,
    switch_end_of_turn_check,
)
from metaobjects.codegen.constants import only_note_differs
from metaobjects.codegen import eject as owned
from metaobjects.codegen.generators.render_helper_generator import (
    _derive_payload_field_tree,
)
from metaobjects.codegen.value_objects import bound_payload_vo, pkg_of
from metaobjects.meta.template import template_constants as tc
from metaobjects.naming import (
    COLUMN_NAMING_STRATEGIES,
    DEFAULT_COLUMN_NAMING,
    NamingRules,
    package_of_resolution_key,
    registered_column_naming_strategies,
    registered_table_naming_rules,
    removed_naming_source_message,
)
from metaobjects.render.engine import template_engine_of
from metaobjects.response_verify import SEVERITY_ERROR, response_findings
from metaobjects.render.filesystem_provider import FilesystemProvider
from metaobjects.render.verify import (
    ERR_REQUIRED_SLOT_UNUSED,
    PayloadField,
    verify as render_verify,
)
from metaobjects.shared.base_types import TYPE_OBJECT, TYPE_TEMPLATE
from metaobjects.renames_check import check_renames
from metaobjects.rules_check import check_rules
from metaobjects.model_rules import check_model_rules
from metaobjects.rules_settings import RulesSettings, rules_settings_of
from metaobjects.wire import WireFormat, wire_block, wire_candidates


#: The error a run with no generator selection reports.
#:
#: There is no default suite. This port used to run EIGHT generators for a caller who
#: named none — entity, router, filter-allowlist, names, payload, output-parser,
#: output-prompt, extractor — which is a shape nobody chose. Java has never had a
#: default set and has been right all along; TypeScript and C# dropped theirs in the
#: same change.
#:
#: Deciding WHICH code an application needs belongs to whoever is building it —
#: increasingly an LLM working in the repo, which is well able to make that call given a
#: truthful catalog and is badly served by a default that pre-empts it. ``--list`` is
#: that catalog.
NO_GENERATORS_SELECTED = (
    "gen: no generators selected. Nothing is generated until you choose it — "
    "pass --generators <a,b,c>. See the catalog: metaobjects gen --list"
)


class NoGeneratorsSelectedError(ValueError):
    """Raised when a codegen run names no generator. Carries the usage message."""

    def __init__(self) -> None:
        super().__init__(NO_GENERATORS_SELECTED)


#: The migration section every 1.1.0 refusal below points at (ADR-0034 Amendment 9).
_MIGRATION_SECTION = 'See https://github.com/metaobjectsdev/metaobjects/blob/v1.1.0/docs/features/migrations/docs-are-generators.md, section "Python".'

#: What ``metaobjects docs`` prints, exit 2: the command was removed in 1.1.0.
DOCS_COMMAND_REMOVED = (
    "metaobjects docs was removed in 1.1.0. `metaobjects gen` writes documentation now: declare "
    "each docs generator in a target's `generators` in metaobjects.config.yaml. "
    + _MIGRATION_SECTION
)


def no_generator_list_message(command: str) -> str:
    """What *command* prints, exit 2, when there is no ``metaobjects.config.yaml``."""
    return (
        f"{command}: no metaobjects.config.yaml. The generator list lives there in 1.1.0, "
        f"documentation included. {_MIGRATION_SECTION}"
    )


def legacy_docs_message(command: str) -> str:
    """What *command* prints, exit 2, for a config that still carries the 1.0 ``docs`` block."""
    return (
        f"{command}: found 1.0 docs configuration (the docs block in metaobjects.config.yaml). "
        "Nothing reads it any more, so this run would write no documentation. Declare each docs "
        "generator in a target's `generators` in metaobjects.config.yaml. " + _MIGRATION_SECTION
    )


def legacy_template_spec_message(command: str) -> str:
    """What *command* prints, exit 2, when the project still has the conventional
    ``template-spec.json`` and no target declares a ``templateSpec``: through 1.0 the flag form
    discovered that file, and nothing reads it now."""
    return (
        f"{command}: found 1.0 template-spec configuration ({TEMPLATE_SPEC_FILENAME}). Nothing "
        "reads it any more, so this run would not render its templates. Declare it on the target "
        f"it writes into, as `templateSpec: {TEMPLATE_SPEC_FILENAME}` in metaobjects.config.yaml. "
        + _MIGRATION_SECTION
    )


#: What a gen or ``verify --codegen`` run given the 1.0 ``<metadata_dir> --out`` form prints,
#: exit 2, in a project that has its config: the config's ``metadata`` and each target's
#: ``outDir`` say where, and a flag that disagreed with them would be a second list.
FLAG_FORM_NOT_READ = (
    "{command}: <metadata_dir> and --out are not read in 1.1.0. The metadata directory is "
    "`metadata` and each output directory is a target's `outDir` in metaobjects.config.yaml. "
    + _MIGRATION_SECTION
)


def _resolve_providers(specs: list[str] | None) -> tuple[list[object], list[str]]:
    """Import consumer providers named as ``module:symbol`` (repeatable ``--provider``).

    The symbol must be a metaobjects ``Provider`` (or a list of them, or a zero-arg
    factory returning either). A provider carries CODE — factories and optional
    validators — so it is loaded as a native Python object, not a JSON file (#158).
    This is the Python CLI's idiomatic parity with TS ``metaobjects.config.ts``
    ``providers``; the underlying loader already accepts providers.
    """
    if not specs:
        return [], []
    import importlib

    from metaobjects.provider import Provider

    providers: list[object] = []
    errors: list[str] = []
    for spec in specs:
        module_name, sep, symbol = spec.partition(":")
        if not sep or not module_name or not symbol:
            errors.append(
                f"--provider '{spec}' must be in 'module:symbol' form "
                "(e.g. myapp.providers:my_provider)"
            )
            continue
        try:
            module = importlib.import_module(module_name)
        except Exception as exc:  # ImportError + anything raised at import time
            errors.append(f"--provider '{spec}': cannot import '{module_name}': {exc}")
            continue
        try:
            obj = getattr(module, symbol)
        except AttributeError:
            errors.append(
                f"--provider '{spec}': '{module_name}' has no attribute '{symbol}'"
            )
            continue
        # A zero-arg factory is supported: call it to obtain the provider(s).
        if callable(obj) and not isinstance(obj, Provider):
            try:
                obj = obj()
            except Exception as exc:
                errors.append(f"--provider '{spec}': factory '{symbol}()' raised: {exc}")
                continue
        for item in obj if isinstance(obj, list) else [obj]:
            if isinstance(item, Provider):
                providers.append(item)
            else:
                errors.append(
                    f"--provider '{spec}': '{symbol}' resolved to "
                    f"{type(item).__name__}, expected a metaobjects Provider"
                )
    return providers, errors


def _providers_from_args(args: argparse.Namespace) -> tuple[list[object], bool]:
    """Resolve ``--provider`` specs; print resolution errors. Returns (providers, ok)."""
    providers, errors = _resolve_providers(getattr(args, "provider", None))
    if errors:
        print("error: invalid --provider:", file=sys.stderr)
        for msg in errors:
            print(f"  {msg}", file=sys.stderr)
        return providers, False
    return providers, True


def _find_config(args: argparse.Namespace) -> Path | None:
    """The config path: ``--config`` if given (even if missing → clear load error),
    else ``./metaobjects.config.yaml`` in cwd when it exists, else ``None``."""
    explicit = getattr(args, "config", None)
    if explicit:
        return Path(explicit)
    default = Path.cwd() / CONFIG_FILENAME
    return default if default.is_file() else None


def _resolve_config_providers(config: ProjectConfig) -> tuple[list[object], list[str]]:
    """Resolve ``config.providers`` with the config file's directory on ``sys.path``.

    #267: prepend the config directory so a ``module:symbol`` provider living beside
    the config imports with no ``PYTHONPATH=``. Idempotent; the entry is left in
    place (a short-lived CLI process). Prints nothing; returns (providers, errors).
    """
    config_dir = str(config.config_dir)
    if config_dir not in sys.path:
        sys.path.insert(0, config_dir)
    return _resolve_providers(config.providers)


def _config_providers(config: ProjectConfig) -> tuple[list[object], bool]:
    """:func:`_resolve_config_providers`, printing resolution errors; returns (providers, ok)."""
    providers, errors = _resolve_config_providers(config)
    if errors:
        print("error: invalid provider in config:", file=sys.stderr)
        for msg in errors:
            print(f"  {msg}", file=sys.stderr)
        return providers, False
    return providers, True


def _import_config_symbol(spec: str, config_dir: Path) -> tuple[object | None, str | None]:
    """Import a ``module:symbol`` named by the config, relative to *config_dir*.

    The same resolver an owned generator is imported with (:func:`import_project_symbol`; its
    docstring states the rule). In short: the config directory goes on ``sys.path`` so a module
    beside the config imports with no ``PYTHONPATH=``; a cached module of the spec's top-level
    name is dropped only when it is not under the config directory AND the config directory
    offers that name; the running ``metaobjects`` package is never dropped; and a project package
    named like a standard-library module is refused. A package the project does not provide (an
    installed hook package) is imported once and shared by every hook that names it. Returns
    ``(callable, None)`` or ``(None, message)``; the message names the spec, the module and the
    real cause.
    """
    module_name, _sep, symbol = spec.partition(":")
    obj, err = import_project_symbol(module_name, symbol, config_dir)
    if err is not None:
        return None, f"{spec!r}: {err}"
    if not callable(obj):
        return None, f"{spec!r}: {symbol!r} is not callable"
    return obj, None


def _requirement_tests_options(
    config: ProjectConfig,
) -> tuple[RequirementTestsOptions | None, list[str]]:
    """The ``requirementTests`` block with its ``renderer`` and ``filter`` imported.

    ``(None, [])`` when the config carries no block, so the generator's defaults apply.
    """
    block = config.requirement_tests
    if block is None:
        return None, []
    errors: list[str] = []
    hooks: dict[str, object | None] = {}
    for key, spec in (("renderer", block.renderer), ("filter", block.filter)):
        if spec is None:
            hooks[key] = None
            continue
        obj, err = _import_config_symbol(spec, config.config_dir)
        if err is not None:
            errors.append(f"requirementTests.{key}: {err}")
        hooks[key] = obj
    if errors:
        return None, errors
    return (
        RequirementTestsOptions(
            witness_module=block.witness_module,
            grain=block.grain,
            renderer=hooks["renderer"],  # type: ignore[arg-type]
            filter=hooks["filter"],  # type: ignore[arg-type]
            warn_uncovered=block.warn_uncovered,
        ),
        [],
    )


def _select_targets(
    config: ProjectConfig, target_name: str | None
) -> tuple[list[TargetConfig], str | None]:
    """All targets, or the single ``--target`` (error string when the name is unknown)."""
    if target_name is None:
        return config.targets, None
    t = config.target(target_name)
    if t is None:
        known = ", ".join(sorted(x.name for x in config.targets))
        return [], f"unknown --target {target_name!r}; known targets: {known}"
    return [t], None


def _merge_libraries(*groups: "list[str] | tuple[str, ...] | None") -> list[str]:
    """Union several ``libraries`` selection-token groups, de-duplicated and
    order-preserving (first occurrence wins the position).

    Every group is a selection from a DIFFERENT source for the same concept —
    the neutral ``.metaobjects/config.json`` (FR-043 §12 Q4, read at every rung)
    and, where one exists, a per-port config surface's own ``libraries:`` key
    (Python's ``metaobjects.config.yaml``). Neither is authoritative over the
    other, so a project may declare libraries in either place or both.
    """
    seen: dict[str, None] = {}
    for group in groups:
        for token in group or ():
            seen.setdefault(token, None)
    return list(seen)


def _load_root(
    metadata_dir: str,
    strict: bool = False,
    providers: list[object] | None = None,
    libraries: list[str] | None = None,
    unknown_attr_out: list[str] | None = None,
) -> tuple[MetaData | None, list[str]]:
    """Load metadata; return ``(root, error_messages)``. ``root`` is None on error.

    ``unknown_attr_out`` — when given on a LENIENT load, the ERR_UNKNOWN_ATTR findings a
    STRICT load of the same metadata would raise are appended, formatted, so ``gen`` can warn
    about what ``verify`` would reject instead of staying silent. They are derived IN MEMORY
    from the one lenient tree (Check 0 re-run over the loaded root — the TS
    ``loadMemoryWithFindings`` derivation), so the model is never parsed a second time.

    ``strict`` (ADR-0023, #96) — when True, an undeclared own ``@attr`` →
    ``ERR_UNKNOWN_ATTR``. Defaults False so ``gen`` / ``docs`` keep the legacy
    open-attr load; only ``verify`` opts in (strict-by-default with a ``--lax``
    escape).

    ``providers`` (#158) — consumer providers (from ``--provider module:symbol``)
    composed ON TOP of the core set, so a config-registered custom subtype resolves
    through the standalone CLI just as it does when an app loads the loader directly.
    Empty/None keeps the core-providers-only default (``from_directory`` convenience).

    ``libraries`` — MetaObjects-shipped library packages (config key ``libraries``,
    e.g. ``["ai"]``). Without this the CLI could not load ``metaobjects::ai::LlmCallBase``,
    so ``metaobjects gen`` failed with ERR_UNRESOLVED_SUPER on exactly the metadata the
    registered ``trace-helper`` generator exists to consume — the generator was reachable
    from the CLI while its input was not. ADDITIVE to (never a replacement for) the
    neutral ``.metaobjects/config.json``'s own ``libraries`` key (FR-043 §12 Q4), which
    this function ALWAYS also reads, from the project holding ``metadata_dir``
    (:func:`project_root_for`) — an explicit-``metadata_dir`` CLI invocation
    (``gen``, ``docs``, ``verify --templates``, ``verify --codegen``'s
    regenerate-to-temp path) never resolves a `Collection`
    (:func:`resolve_metadata_location`'s docstring: rung 1 is not its concern), so
    without this an adopter whose opt-in lives only in ``.metaobjects/config.json``
    could not run any explicit-directory command against metadata using a library
    at all — exactly the gap ``config``-mode (:func:`_cmd_gen_config`) does not have,
    because it already threads ``config.libraries`` through
    :func:`_load_root_from_collection`.
    """
    try:
        neutral = read_neutral_config(project_root_for(metadata_dir))
    except ParseError as exc:
        return None, [f"{exc.code}: {exc}"]
    all_libraries = _merge_libraries(neutral.libraries if neutral is not None else None, libraries)

    def load(strict_load: bool) -> LoadResult:
        if providers:
            from metaobjects.core_types import core_providers

            return MetaDataLoader.from_directory(
                metadata_dir,
                providers=[*core_providers, *providers],
                strict=strict_load,
                libraries=all_libraries,
                discover_naming=False,
            )
        return MetaDataLoader.from_directory(
            metadata_dir, strict=strict_load, libraries=all_libraries, discover_naming=False
        )

    try:
        result = load(strict)
        if unknown_attr_out is not None and not strict and not result.errors:
            # See `_load_root_from_collection`: the strict findings, derived from this one
            # lenient tree — Check 0 is a pure function of the tree and the registry.
            unknown_attr_out.extend(_strict_unknown_attr_findings(result.root, providers))
    except OSError as e:
        # `DirectorySource.expand()` walks via `iterdir()` (not `rglob()`, so it
        # can follow a symlinked subdirectory — the I1 fix) and raises a plain
        # OSError (FileNotFoundError / NotADirectoryError, or `SymlinkLoopError`
        # on a symlink cycle) when `metadata_dir` itself can't be walked. Nothing
        # upstream of this call catches it, so it would otherwise surface as a
        # raw Python traceback instead of the coded "error: failed to load
        # metadata" every other `_load_root` failure prints. Mirrors the
        # TypeScript reference, which wraps the equivalent `readdir` failure in
        # a clean `Error` at the same boundary (`metadata-files.ts`,
        # `listMetadataFiles`: "cannot read metadata directory ...").
        return None, [f"cannot read metadata directory {metadata_dir}: {e}"]
    if result.errors:
        msgs = [f"{e.code_name}: {e.message}" for e in result.errors]
        return None, msgs
    try:
        # FR-043 §3.4 / §3.5 — same misuse guard the `Collection` load path runs
        # (`_load_collection_result`): an explicit-directory load opted into a
        # library was the one path that never checked for an ejected-copy
        # collision or an adopter node declared straight into the library's
        # package.
        refuse_library_package_misuse(result.root, all_libraries)
    except ParseError as exc:
        return None, [f"{exc.code}: {exc}"]
    # ADR-0058 Decision 3 — the loaded root carries the ONE project naming setting,
    # from the SAME neutral `.metaobjects/config.json` read above for `libraries`,
    # so codegen and the runtime (both reached from an explicit-`metadata_dir` CLI
    # invocation) read the same values `gen`/`verify --codegen` would.
    result.root.naming = neutral.naming if neutral is not None else NamingRules()
    result.root.wire = neutral.wire if neutral is not None else WireFormat()
    result.root.rules_settings = neutral.rules if neutral is not None else RulesSettings()
    result.root.api = neutral.api if neutral is not None else ApiSettings()
    result.root.timers = neutral.timers if neutral is not None else DEFAULT_TIMERS_SETTINGS
    result.root.tenancy_set = neutral.tenancy_set if neutral is not None else False
    return result.root, []


def _load_collection_result(
    collection: Collection,
    strict: bool = False,
    providers: list[object] | None = None,
    libraries: list[str] | None = None,
) -> LoadResult:
    """Load a resolved `Collection`'s files — its dependency artifacts leading,
    each under its `dep:<name>/<artifact>` source id (FR-023) — after running the
    pre-merge ownership refusal (`ERR_DEPENDENCY_PACKAGE_NOT_OWNED`, DESIGN
    §11.5). Mirrors the TS `loadMemory` (`sdk/src/memory.ts`).

    ``libraries`` is ADDITIVE to ``collection.libraries`` (the neutral
    `.metaobjects/config.json`'s own key, read at every rung — FR-043 §12 Q4),
    never a replacement for it: a caller passes a per-port config surface's own
    selection here (Python's `metaobjects.config.yaml` `libraries:` key), and
    both are merged before resolving library sources.

    Lower-level than :func:`_load_root_from_collection`: this returns the raw
    `LoadResult` (structured `MetaError`s, a code + provenance on each) rather
    than the CLI's flattened `(root, message-strings)` contract, so a caller
    that needs the CODE or the offending FILE — the dependency corpus runner —
    can read them. ``refuse_unowned_packages`` runs BEFORE the load and raises
    ``ParseError``: an unmarked local declaration in a dependency's package is
    reported without any loader error.
    """
    # `collection.libraries` (FR-043 §12 Q4 — the neutral `.metaobjects/config.json`,
    # read at every rung) is merged with whatever the caller additionally passes
    # (a per-port config surface's own `libraries:` key, e.g. Python's
    # `metaobjects.config.yaml` — see `_cmd_gen_config`). Neither source is
    # authoritative over the other.
    all_libraries = _merge_libraries(collection.libraries, libraries)

    lib_sources: list[object] = []
    if all_libraries:
        from metaobjects.library import library_sources

        lib_sources = library_sources(all_libraries)

    sources = [FileSource(p, id=collection.file_ids.get(p)) for p in collection.files]

    # FR-023 — before the merge: refuse any unmarked local declaration in a package a
    # dependency owns with ERR_DEPENDENCY_PACKAGE_NOT_OWNED rather than merging or
    # raising ERR_MERGE_CONFLICT.
    refuse_unowned_packages(sources, collection.dependencies)

    if providers:
        from metaobjects.core_types import core_providers

        loader = MetaDataLoader(providers=[*core_providers, *providers], strict=strict)
    else:
        loader = MetaDataLoader(strict=strict)

    result = loader.load([*lib_sources, *sources])
    if not result.errors:
        # FR-043 §3.4 / §3.5 — the same rule for a shipped LIBRARY's package, where the
        # two ways to get it wrong are opposite: a node the library also declares (an
        # ejected copy, still opted in) and one it does not (a new node in someone
        # else's package).
        refuse_library_package_misuse(result.root, all_libraries)
        # Reference sources: the nodes only `reference: true` files declare (codegen skips them).
        if collection.reference_ids:
            result.root.reference_nodes = reference_nodes_of(result.root, collection.reference_ids)
        # The dependencies' packages: their nodes are their owner's to check (the model rules).
        result.root.imported_packages = collection.imported_packages
        # ADR-0058 Decision 3 — the resolved `Collection` already carries this
        # project's ONE naming setting (read at the same rung as `libraries`); attach
        # it to the loaded root so codegen, the runtime and `verify` agree.
        result.root.naming = collection.naming
        result.root.wire = collection.wire
        result.root.rules_settings = collection.rules
        result.root.api = collection.api
        result.root.timers = collection.timers
        result.root.tenancy_set = collection.tenancy_set
    return result


def _load_root_from_collection(
    collection: Collection,
    strict: bool = False,
    providers: list[object] | None = None,
    libraries: list[str] | None = None,
    unknown_attr_out: list[str] | None = None,
) -> tuple[MetaData | None, list[str]]:
    """Load a resolved `Collection` — the source-resolution ladder's
    ``.metaobjects/config.json`` rung (:func:`resolve_metadata_location`), which
    can resolve to several directories, individual files, AND a dependency's
    snapshot artifact, none of which a single ``from_directory`` call can
    express. Mirrors :func:`_load_root`'s ``strict``/``providers``/``libraries``
    contract exactly (CLI-facing: flattened error messages, never a raised
    exception for a plain loader error).
    """
    try:
        result = _load_collection_result(collection, strict=strict, providers=providers, libraries=libraries)
    except ParseError as exc:
        return None, [f"{exc.code}: {exc}"]
    if result.errors:
        msgs = [f"{e.code_name}: {e.message}" for e in result.errors]
        return None, msgs
    if unknown_attr_out is not None and not strict:
        # See `_load_root`: what a strict load (`verify`) would reject, for `gen` to warn —
        # derived IN MEMORY from the lenient tree above (Check 0 re-run over the loaded root),
        # so `gen` parses the model ONCE, never a second strict pass (the TS
        # `loadMemoryWithFindings` derivation). A strict load adds nothing over a lenient one
        # for an `@attr` except that rejection, and Python's parser is strict-blind for bare
        # keys (it drops them in BOTH modes), so there is no second-parse case here either.
        unknown_attr_out.extend(_strict_unknown_attr_findings(result.root, providers))
    return result.root, []


#: Trailing advice after ``gen``'s unknown-attribute warnings. ``gen`` loads leniently
#: unless ``--strict``; ``verify`` is strict by default (ADR-0023), so the line names both.
UNKNOWN_ATTR_GEN_ADVICE = (
    "metaobjects gen loads leniently and generated anyway, but `metaobjects verify` "
    "rejects this metadata (ADR-0023): fix or remove the attribute - a typo'd one "
    "(`isAbstrakt`, `requird`) silently changes what is generated. "
    "Pass `--strict` to make `gen` refuse it too."
)


def _format_unknown_attr(err: MetaError) -> str:
    """One ``gen`` warning: code + message (naming attribute and node), then the file."""
    env = getattr(err, "envelope", None)
    files = [f for f in (getattr(env, "files", None) or ()) if f]
    json_path = getattr(env, "json_path", None)
    where = " ".join(
        p for p in (", ".join(files) if files else None, f"at {json_path}" if json_path else None) if p
    )
    head = f"{err.code_name}: {err.message}"
    return f"{head}\n  in {where}" if where else head


def _unknown_attr_findings_from_errors(errors: list[MetaError]) -> list[str]:
    """Format the ERR_UNKNOWN_ATTR members of *errors* for ``gen`` (one line each)."""
    return [
        _format_unknown_attr(e) for e in errors
        if (e.code.value if hasattr(e.code, "value") else e.code) == ErrorCode.ERR_UNKNOWN_ATTR.value
    ]


def _strict_unknown_attr_findings(root: MetaData, providers: list[object] | None) -> list[str]:
    """What a STRICT load of *root* would reject as unknown attributes, formatted for ``gen``.

    Re-runs Check 0 of the attribute-schema pass IN MEMORY over the already-loaded tree with
    the SAME registry the lenient load composed from the same providers — one parse, not two
    (mirrors the TS ``loadMemoryWithFindings`` derivation)."""
    from metaobjects.core_types import core_providers
    from metaobjects.loader.validation_passes import strict_unknown_attr_errors
    from metaobjects.provider import compose_registry

    all_providers = [*core_providers, *providers] if providers else list(core_providers)
    return _unknown_attr_findings_from_errors(
        strict_unknown_attr_errors(root, compose_registry(all_providers))
    )


def _print_unknown_attr_warnings(findings: list[str]) -> None:
    """``gen`` loads leniently; an unknown attribute ``verify`` would reject is named here
    as a warning (attribute, node, file). Advisory only: the exit code is unchanged."""
    if not findings:
        return
    for f in findings:
        print(f"warning: {f}", file=sys.stderr)
    print(f"warning: {UNKNOWN_ATTR_GEN_ADVICE}", file=sys.stderr)


def _print_identical_owned_notice(root: Path) -> None:
    """ONE advisory line when owned generator copies are identical to the shipped ones: an
    owned copy that was never edited only costs the adopter upgrades. Advisory: the exit
    code is unchanged, and a project with no owned copies reads no file."""
    try:
        names = [e.name for e in owned.identical_owned(root)]
    except Exception:  # noqa: BLE001 — advisory; a packaged module that cannot be read says nothing
        return
    if names:
        print(
            f"note: owned generator copy identical to the shipped one: {', '.join(names)}. "
            "Run `metaobjects eject --undo` to drop the copies and track the shipped "
            "generators again.",
            file=sys.stderr,
        )


def _strict_load_hint(strict_flag: str = "verify") -> str:
    """Actionable next-steps when a strict load rejects an undeclared @attr."""
    opt_out = (
        "OR drop `--strict` to keep the lenient load"
        if strict_flag == "--strict"
        else "OR re-run with `--lax` to keep the legacy open-attr load"
    )
    who = "gen --strict" if strict_flag == "--strict" else "verify"
    return (
        f"{who} is strict (ADR-0023): every authored @attr must be declared. Fix: "
        "register the attr on a metadata provider, OR move arbitrary author-supplied "
        f"properties into an `attr.properties` bag, {opt_out}."
    )


def _load_failure_lines(errors: list[str], strict: bool) -> list[str]:
    """The lines a ``verify`` gate prints for metadata that did not load: the heading, one
    indented line per loader message, and the strict-load advice when an unknown attribute is
    among them."""
    lines = ["error: failed to load metadata:", *(f"  {msg}" for msg in errors)]
    if strict and any("ERR_UNKNOWN_ATTR" in m for m in errors):
        lines.append(_strict_load_hint())
    return lines


#: The canonical directory name for authored template bodies. Named `prompts` because
#: that is what the Node CLI has always called it (`DEFAULT_PROMPTS_DIR`), and the Node
#: CLI is the schema door every project meets first.
DEFAULT_PROMPTS_DIR = "prompts"

#: The name this port defaulted to before 1.0.5, kept as the FALLBACK rather than
#: replaced. Flipping the default outright would move where an existing project's
#: template refs resolve from, and a project whose bodies are in `templates/` would
#: start finding nothing — a silent drift-gate failure, or worse a `verify --codegen`
#: that convicts committed output. A fallback breaks nobody: a project with
#: `templates/` and no `prompts/` behaves exactly as it did.
LEGACY_TEMPLATES_DIR = "templates"


def _default_template_root(base: str | Path = ".") -> str:
    """The template root to use when the caller named none.

    `prompts` when it exists, else `templates`. The two halves of the toolchain
    disagreed about this: the Node CLI has always defaulted to `prompts`, while this
    port and C#'s `GenCommand` defaulted to `templates`, so a project following the
    Node CLI's layout — which this repo's own adopter estate does — had a `gen` that
    looked somewhere its `prompts/` was not.
    """
    return (DEFAULT_PROMPTS_DIR if Path(base, DEFAULT_PROMPTS_DIR).is_dir()
            else LEGACY_TEMPLATES_DIR)


def _templates_dir_flag(args: argparse.Namespace) -> str | None:
    """The template directory a flag names on THIS invocation, or ``None``.

    The two commands spell the directory differently, and that is not cosmetic. On
    ``gen`` it is ``--templates <dir>``. On ``verify`` ``--templates`` is the BOOLEAN
    prompt-drift subverb and the directory is ``--prompts <dir>`` (F101's converged
    spelling; ``--templates-root`` is its deprecated alias, and argparse lands both on
    ``templates_root``). Hence the isinstance check rather than a plain ``or`` chain:
    ``getattr(args, "templates")`` is a ``True`` on one of these commands, and ``or``
    would hand a boolean to a path join.
    """
    gen_dir = getattr(args, "templates", None)
    if isinstance(gen_dir, str) and gen_dir:
        return gen_dir
    return getattr(args, "templates_root", None)


def _template_root_for(args: argparse.Namespace) -> str:
    """The on-disk template root for THIS invocation. Never ``None``.

    EVERY path that builds a generator list must call this, for the same reason the C#
    port says it of its template-spec resolution: ``gen`` and ``verify --codegen``
    regenerate the same suite and diff the result, so if they resolve the template root
    differently, ``verify`` builds ``render-helper`` against another directory and
    reports the committed helpers as stale — with a remedy that loops, since
    regenerating cannot fix a disagreement about where the templates are. That is also
    why the fallback applies to BOTH commands: a default on one and not the other is the
    same disagreement wearing a different hat.
    """
    return _templates_dir_flag(args) or _default_template_root()


#: Where the run's settings are declared, as the refusals and the drift advice name it.
_CONFIG_NAME = "metaobjects.config.yaml"


def _refuse_column_naming_flag(args: argparse.Namespace) -> str | None:
    """ADR-0058 Decision 4 — ``--column-naming`` was removed in 1.1.0: naming is one
    project setting (``naming`` in ``.metaobjects/config.json``), read from the loaded
    root (``MetaRoot.naming``) by every resolver. Returns the refusal (``gen`` and
    ``verify`` print it and exit 2 before anything else runs) when the flag was given at
    all, else ``None``.
    """
    flag = getattr(args, "column_naming", None)
    if flag is None:
        return None
    return "error: " + removed_naming_source_message("--column-naming", flag)


def _build_context_for_project(
    template_root: str,
    config: ProjectConfig,
    collection: Collection,
    providers: list[object],
) -> GeneratorBuildContext:
    """The context every generator factory of ``gen`` and ``verify --codegen`` is built with:
    the template root, the project's directory and its own metadata files (never a dependency's
    artifact), and the consumer providers the run loaded the model with. One definition, so the
    two commands build a generator identically."""
    return GeneratorBuildContext(
        template_root,
        project_root=str(project_root_for(config.metadata_dir())),
        source_files=tuple(str(p) for p in collection.own_files),
        providers=tuple(providers),
    )


def _template_root_for_config(args: argparse.Namespace, config: ProjectConfig) -> tuple[str, str | None]:
    """``(template root, refusal)`` for a config-driven run: ``templates`` in the config, else
    :func:`_template_root_for`. A ``--templates`` (``gen``) or ``--prompts`` (``verify``) that
    names another directory than the config is refused: the config declares the run's inputs
    once (ADR-0034 Amendment 9), and a flag that silently lost, or silently won, is how a plain
    ``metaobjects gen`` came to disagree with ``verify`` about where the templates are."""
    declared = config.templates_dir()
    if declared is None:
        return _template_root_for(args), None
    flag = _templates_dir_flag(args)
    if flag and Path(flag).resolve() != Path(declared):
        return declared, (
            f"error: the template directory {flag!r} contradicts templates: {config.templates} in "
            f"{_CONFIG_NAME}. The config declares it once; drop the flag, or change the config."
        )
    return declared, None


def _resolve_generators(
    names: str, ctx: GeneratorBuildContext | None = None, owned_root: Path | None = None,
    settings: Mapping[str, GeneratorSettings] | None = None,
) -> tuple[list[Generator], list[str]]:
    """Resolve a comma-separated list of STABLE generator names via the registry.

    An entry of the form ``module:symbol`` is an adopter-owned copy (``metaobjects
    eject``), imported with *owned_root* (default: the working directory) on ``sys.path``
    — the config directory in config mode, so a copy beside the config resolves.

    Returns ``(generators, errors)``. An unknown name produces a clear error and
    no generators (so the caller can fail with exit code != 0).

    *ctx* carries what a factory needs beyond the metadata — today the on-disk template
    root, which ``render-helper`` requires for its build-time drift gate. It used to be
    absent entirely: the registry hardcoded ``template_root="templates"``, so
    ``--templates`` reached the template-spec pass and nothing else, and selecting
    ``render-helper`` read a directory the user had never named.

    *settings* is a target's ``generator_settings``: an entry's ``options`` are checked against
    what the generator takes and reach its factory, packaged or owned. An option it does not
    take is an error, not a silent drop.
    """
    if ctx is None:
        ctx = GeneratorBuildContext()
    settings = settings or {}
    requested = [n.strip() for n in names.split(",") if n.strip()]
    gens: list[Generator] = []
    errors: list[str] = []
    selected: list[str] = []
    for n in requested:
        entry = get_generator(n)
        raw_options = settings[n].options if n in settings else {}
        if entry is None and (":" in n or "." in n):
            gen, err = owned.build_owned(
                n, owned_root or Path.cwd(), dataclasses.replace(ctx, options=raw_options))
            if err is not None:
                errors.append(err)
                continue
            gens.append(gen)
            selected.append(gen.name)
            continue
        if entry is None:
            known = ", ".join(sorted(GENERATOR_REGISTRY))
            errors.append(port_gaps.generator_or([n], f"unknown generator {n!r}; known: {known}"))
            continue
        kwargs, option_errors = resolve_options(n, entry.options, raw_options)
        if option_errors:
            errors.extend(option_errors)
            continue
        gens.append(entry.factory(dataclasses.replace(ctx, options=kwargs)))
        selected.append(n)
    if not errors and not gens:
        errors.append("no generators selected (empty --generators list)")
    if not errors:
        for warning in unsatisfied_requires(selected):
            print(f"warning: {warning}", file=sys.stderr)
    return gens, errors


def _apply_generator_selection(
    gens: list[Generator], target: TargetConfig, root: MetaData,
) -> tuple[list[Generator], list[str]]:
    """Limit each generator to the ``packages`` / ``entities`` its entry declares.

    ``gens`` is in the order of ``target.generators`` (one generator per entry). A name that
    matches nothing in the model is refused, the way an unknown option is: a typo here would
    otherwise drop a generator's output and the run would still report success."""
    if not target.generator_settings:
        return gens, []
    # ADR-0039 sanctioned own: top-level object scan on the loader ROOT (never extended).
    objects = [
        c for c in root.own_children() if c.type == TYPE_OBJECT and isinstance(c, MetaObject)
    ]
    in_target = [o for o in objects if target.entities is None or o.name in target.entities]
    known_entities = {o.name for o in in_target}
    known_packages = {pkg_of(o) for o in in_target}
    out: list[Generator] = []
    errors: list[str] = []
    for gen, token in zip(gens, target.generators or []):
        picked = target.generator_settings.get(token)
        if picked is None or not picked.selects:
            out.append(gen)
            continue
        missing_entities = sorted(set(picked.entities or ()) - known_entities)
        missing_packages = sorted(set(picked.packages or ()) - known_packages)
        if missing_entities:
            errors.append(
                f"generator {token!r}: entities {missing_entities} name no object in this target; "
                f"it declares {sorted(known_entities)}"
            )
        if missing_packages:
            errors.append(
                f"generator {token!r}: packages {missing_packages} hold no object in this target; "
                f"it has {sorted(known_packages)}"
            )
        if missing_entities or missing_packages:
            continue
        out.append(SelectedGenerator(
            gen,
            frozenset(picked.packages) if picked.packages is not None else None,
            frozenset(picked.entities) if picked.entities is not None else None,
        ))
    if not errors:
        errors.extend(_unmet_requires_by_selection(out, target.generators or [], in_target))
    return out, errors


def _unmet_requires_by_selection(
    gens: list[Generator], tokens: list[str], objects: list[MetaObject],
) -> list[str]:
    """One error per generator that covers an object a generator it ``requires`` is selected away from.

    ``routes`` imports the filter allowlist of every object it routes; limit ``filter-allowlist``
    to one entity and the other routers import a module nobody wrote, which ``gen`` would only
    show as an ImportError in the generated package."""
    errors: list[str] = []
    for gen, token in zip(gens, tokens):
        entry = get_generator(token)
        if entry is None:
            continue
        inner_filter = getattr(gen, "filter", None)
        written = [o for o in objects if not callable(inner_filter) or inner_filter(o)]
        for dep, dep_token in zip(gens, tokens):
            if dep_token not in entry.requires or not isinstance(dep, SelectedGenerator):
                continue
            # Only what the written objects import from the required generator: `routes` writes
            # nothing for an abstract or sourceless object, so limiting `filter-allowlist` away
            # from one leaves nothing dangling, while a routed object's model still imports its
            # abstract base.
            needs = entry.covers.get(dep_token, lambda o, _objects: (o,))
            needed = {id(n): n for o in written for n in needs(o, objects)}
            gap = sorted(n.name for n in needed.values() if not dep.selects(n))
            if gap:
                errors.append(
                    f"generator {token!r} requires {dep_token!r}, which is limited away from "
                    f"{gap}; limit {token!r} to the same packages/entities, or lift the limit"
                )
    return errors


def _parse_entities(value: str | None) -> list[str] | None:
    """Parse a comma-separated ``--entities`` value into a name list (``None`` =
    no filter = generate every entity). Blank names are dropped."""
    if not value:
        return None
    names = [n.strip() for n in value.split(",") if n.strip()]
    return names or None


def _refuse_imported_entities(
    entity_names: list[str] | None,
    root: MetaData,
    collection: Collection,
) -> str | None:
    """FR-023 §11.1 item 2 — the error message for a target's ``entities:`` (or
    ``--entities``) naming ONLY objects imported from a dependency and excluded
    from output (imported metadata is load-only by default; only the project's
    own `scope.include` naming the package literally opts it in). Returns
    `None` for every other case, INCLUDING a name matching nothing at all —
    that stays the runner's own "no entities matched" warning, unchanged.
    Mirrors the TS `refuseImportedPositional` (`cli/src/commands/gen.ts`).

    A named entity is a bare NAME, not a fully-qualified one, so two packages
    declaring the same short name are both candidates; the refusal fires only
    when NONE of them would generate.
    """
    if not entity_names:
        return None
    # ADR-0039 sanctioned own: top-level object scan on the loader ROOT
    # (metadata.root is never extended, so own == effective) — mirrors
    # `codegen.runner._objects`.
    all_objects = [
        c for c in root.own_children() if c.type == TYPE_OBJECT and isinstance(c, MetaObject)
    ]
    for name in entity_names:
        matches = [o for o in all_objects if o.name == name]
        if not matches:
            continue  # nothing loaded by this name — the runner's own warning covers it
        all_excluded = all(
            collection.imported(o.resolution_key()) and not collection.in_scope(o.resolution_key())
            for o in matches
        )
        if not all_excluded:
            continue
        fqn = matches[0].resolution_key()
        pkg = package_of_resolution_key(fqn)
        dep_name = imported_from(pkg, collection.dependencies) or pkg
        return (
            f"error: '{name}' ({fqn}) is imported from dependency '{dep_name}' and is not "
            "generated here — add its package to scope.include in .metaobjects/config.json"
        )
    return None


def _run_suite(
    root: MetaData,
    out_dir: str,
    generators: list[Generator] | None = None,
    entity_filter: list[str] | None = None,
    emit_package_init: bool = True,
    gen_state_dir: str | None = None,
    column_naming: str = DEFAULT_COLUMN_NAMING,
    project_root: str | None = None,
    baseline: str = "default",
    refused_out: list[str] | None = None,
    select: Callable[[str], bool] | None = None,
    imported: Callable[[str], bool] | None = None,
    excluded_by_scope: Callable[[str], bool] | None = None,
    in_ledger: Callable[[str], bool] | None = None,
    api_prefix: str = DEFAULT_API_PREFIX,
    output_layout: str = "flat",
    provided_enum_namespace: str | None = None,
    provided_enum_packages: dict[str, str] | None = None,
    overwrite_hand_edits: frozenset[str] = frozenset(),
    overwrite_paths_out: set[str] | None = None,
    entity_scope: list[str] | None = None,
    manifest: HashManifest | None = None,
    sink: dict[str, str] | None = None,
    capture_keys: CaptureKeys | None = None,
    plan: PlanRecord | None = None,
) -> list[tuple[str, str]]:
    """Run a generator suite against an ALREADY-LOADED ``root`` into ``out_dir``.

    ``overwrite_hand_edits`` names the generators (by ``.name``) declared
    ``handEdits: overwrite``: a hand-edited file of theirs is replaced with fresh output
    instead of refused. ``overwrite_paths_out`` collects every path those generators emitted,
    which is how ``verify --codegen`` knows that ``gen`` would replace an edit.

    Split out from :func:`_generate` so a single gen invocation can load the
    metadata once and run multiple passes against it (the default Python suite +
    the ``--template-spec`` pass). See :func:`_generate` for the parameter
    semantics. Returns ``(path, status)`` for every emitted file that was not refused
    (status ``unchanged`` marks a file left alone because its bytes already matched).

    ``select`` (FR-023 §11.1 item 2) — normally a resolved `Collection`'s
    `in_scope`: the output filter that excludes an imported dependency's
    objects from codegen unless the project's own `scope.include` names their
    package. `None` (the default) admits everything, byte-identical to a
    project with no dependencies.

    NOTE: ``run_gen``'s output-path collision guard is per-pass — a
    ``--template-spec`` ``outputPattern`` that collides with a default-suite path
    is not flagged across the two passes (it would overwrite, since default files
    carry the ``@generated`` header). Accepted marginal limitation (requires user
    misconfiguration).
    """
    # The hash manifest gives `metaobjects gen` hand-edit detection: without it the
    # write path falls back to the legacy @generated-marker rule, which cannot tell an
    # edited generated file from a pristine one (an edited file keeps its marker).
    # COMMIT `.gen-state/.hashes/`.
    #
    # Anchored on the caller's project, NEVER on `Path.cwd()`. cwd is whatever directory
    # the process happens to sit in, so a cwd default leaks a `.metaobjects/` into any
    # package that merely runs a test through this function — the exact leak codegen-ts's
    # runner refuses, for the same reason. No project ⇒ no manifest ⇒ documented weaker
    # guarantees, rather than state scattered somewhere arbitrary.
    config = GenConfig(
        out_dir=out_dir,
        emit_package_init=emit_package_init,
        gen_state_dir=gen_state_dir,
        column_naming=column_naming,
        api_prefix=api_prefix,
        output_layout=output_layout,
        provided_enum_namespace=provided_enum_namespace,
        provided_enum_packages=dict(provided_enum_packages) if provided_enum_packages else {},
        # Manifest keys are relative to the PROJECT, which is what the manifest is
        # anchored on — not to ``--out``, which varies per run while the manifest does
        # not. Passed alongside gen_state_dir because the two are one decision: state
        # that lives in the project must be keyed by the project.
        project_root=project_root,
        # `--baseline=adopt`: record what is on disk and write nothing. The refusal it
        # exists for is the pre-manifest one, so it reaches every real gen path and no
        # verify path (those pass gen_state_dir=None and record nothing at all).
        baseline=baseline,
        overwrite_hand_edits=overwrite_hand_edits,
        manifest=manifest,
        sink=sink,
        capture_keys=capture_keys,
        plan=plan,
    )
    # No default suite — see NO_GENERATORS_SELECTED. A caller that names none gets a
    # usage error and an empty out dir, never a shape this CLI picked.
    if not generators:
        raise NoGeneratorsSelectedError
    suite = generators
    result = run_gen(
        config, root, generators=suite, entity_filter=entity_filter, select=select,
        imported=imported, excluded_by_scope=excluded_by_scope, in_ledger=in_ledger,
        entity_scope=entity_scope,
    )
    if overwrite_paths_out is not None:
        overwrite_paths_out.update(
            path for path, by in result.generated_by.items() if by in overwrite_hand_edits
        )
    for warning in result.warnings:
        print(f"warning: {warning}")
    # A refusal is a FAILED gate, and the return value carries only what was WRITTEN — so
    # without this the one fact a CI step reads (the exit code) could not see it. An
    # out-list rather than a changed return type: five call sites read the written paths,
    # and only the ones that own an exit code care about the refusals.
    if refused_out is not None:
        refused_out.extend(path for path, status in result.files if status == "refused")
    return [(path, status) for path, status in result.files if status != "refused"]


def gen_state_dir_for(metadata_dir: str) -> str:
    """Where a project's codegen hash manifest lives.

    Anchored on the project — never on ``Path.cwd()``, which is whatever directory the
    process happens to sit in and would scatter ``.metaobjects/`` into any package that
    merely runs a generator.

    It resolves the project through :func:`project_root_for` rather than repeating
    ``Path(metadata_dir).resolve().parent``. That function's own docstring already claimed
    this one "is anchored here" while the code spelled the rule out a second time, and the
    manifest key and the manifest LOCATION have to agree on where the project is or a
    lookup finds nothing and every file reads as "not ours".
    """
    return str(project_root_for(metadata_dir) / ".metaobjects" / ".gen-state")


#: The conventional declarative-template-spec file (SP-1 §4), discovered when
#: ``--template-spec`` is not passed. VISIBLE and at the project root on purpose:
#: this repo splits author input (visible — ``metaobjects/``, ``templates/``) from
#: tool state (hidden — ``.metaobjects/``), and a spec is authored, not generated.
#: It also sits beside the ``templates/`` dir its refs resolve under.
TEMPLATE_SPEC_FILENAME = "template-spec.json"


def project_root_for(metadata_dir: str) -> Path:
    """The project a metadata directory belongs to: its PARENT — the directory
    holding ``metaobjects/``. Same rule as :func:`gen_state_dir_for` (which is
    anchored here) and the C# port's ``GenCommand.ProjectRootFor``."""
    return Path(metadata_dir).resolve().parent


def template_spec_path_for(metadata_dir: str, explicit: str | None) -> str | None:
    """Resolve the template-spec to use, or ``None`` for "no template generators".

    An explicit ``--template-spec`` always wins and is used verbatim (a flag naming
    a missing file stays a hard error at read time — silently ignoring a path the
    user typed would be worse). Otherwise the conventional
    ``<projectRoot>/template-spec.json`` is used IF it exists.

    **Every code path that builds a generator list must call this.** The defect this
    exists to prevent is `gen` and `verify --codegen` resolving the spec differently:
    `gen` honoured the flag while `verify` built its own list and never looked, so
    `verify` regenerated WITHOUT the template generators and reported their committed
    output as stale — with a remedy that loops (regenerating cannot produce files the
    regen does not know about).
    """
    if explicit:
        return explicit
    candidate = project_root_for(metadata_dir) / TEMPLATE_SPEC_FILENAME
    return str(candidate) if candidate.is_file() else None


def template_spec_generators(
    metadata_dir: str, explicit: str | None, templates_dir: str,
) -> tuple[list[Generator], str | None]:
    """The declarative Mustache generators for this project, or an error message.

    Returns ``(generators, None)`` on success — an EMPTY list when there is no spec
    at all — and ``([], message)`` when a spec was found but could not be used.
    """
    spec_path = template_spec_path_for(metadata_dir, explicit)
    if spec_path is None:
        return [], None
    from metaobjects.codegen.template_codegen.template_spec import (
        parse_template_spec,
        template_spec_to_generators,
    )

    try:
        spec = parse_template_spec(json.loads(Path(spec_path).read_text(encoding="utf-8")))
    except (OSError, ValueError) as exc:
        return [], f"error: invalid template-spec {spec_path!r}: {exc}"
    return template_spec_to_generators(spec, FilesystemProvider(templates_dir)), None


def resolve_metadata_location(
    config: ProjectConfig | None,
    root: Path,
) -> Collection:
    """The precedence ladder for where metadata lives, rungs 2-4. First match wins.
    Returns the full FR-023-aware `Collection` at EVERY rung — `dependencies` (and
    `scope`/`migrate.scope`) are read from `root`'s neutral `.metaobjects/config.json`
    regardless of which rung supplied the OWN files (DESIGN §2.3).

    2. This port's native surface — ``metadata`` in ``metaobjects.config.yaml``, when the
       file names it (a config that does not falls through to rungs 3-4).
    3. ``sources`` in the port-neutral ``.metaobjects/config.json``.
    4. The built-in default directory.

    Rung 1 — an explicit CLI argument (the positional ``metadata_dir``) — is
    NOT this function's concern: every command handler that accepts one already
    loads it directly via ``_load_root(args.metadata_dir)`` (``MetaDataLoader
    .from_directory``, a single-directory load with no resolve-then-rejoin step
    of its own) BEFORE this function would even be reachable, so this function is
    only ever called with rung 1 already having been tried and found absent. An
    earlier revision accepted an ``explicit`` parameter and duplicated rung 1
    here via `resolve_sources` — reachable from no command handler, so it could
    silently drift from the real rung-1 path (e.g. picking up
    `source_resolver.py`'s CLI-facing `_pending` exclusion while
    `_load_root`'s loader-level walk does not) with nothing to notice. Removed
    rather than wired: replumbing every metadataDir-taking command onto
    `resolve_sources`'s `from_uris`-based load instead of `from_directory` is a
    materially different, higher-risk change than this ladder needs.

    A file that EXISTS at any rung but is malformed raises rather than falling
    through to the next rung. See
    `docs/superpowers/specs/2026-08-19-cross-port-metadata-sources-design.md` §5.
    """
    from metaobjects.config.source_resolver import (
        build_collection,
        resolve_collection_full,
        resolve_sources,
    )

    if config is not None and config.metadata_declared:
        # `config.metadata_dir()` is already resolved to an absolute path
        # (`ProjectConfig._resolve_under`), so the base passed here is
        # likewise irrelevant to resolving OWN files — but `root` is still
        # where `.metaobjects/config.json` (dependencies/scope) is read from.
        own_files = resolve_sources(root, [{"path": config.metadata_dir()}])
        return build_collection(root, own_files)

    # Rungs 3 and 4 both live in `resolve_collection_full`.
    return resolve_collection_full(root)


def _resolve_metadata_location_or_print_error(
    config: ProjectConfig | None, root: Path
) -> Collection | None:
    """``resolve_metadata_location`` for the no-explicit-``metadata_dir`` CLI
    paths (``docs``, and the ``gen``/``verify --codegen`` neutral fallbacks),
    translating a raised ``ParseError`` into this CLI's print-and-return-1
    convention instead of letting it propagate. Returns ``None`` on failure —
    the caller has nothing further to print and should return 1.
    """
    try:
        return resolve_metadata_location(config=config, root=root)
    except ParseError as exc:
        print(f"error: could not resolve metadata location: {exc}", file=sys.stderr)
        return None


#: ADR-0034 Amendment 3: generators are reference helpers you own with ``metaobjects
#: eject``. Printed above the ``--list`` entries.
LIST_HEADER = (
    "Reference generators — each is a helper, not a guarantee: `metaobjects eject <name>`\n"
    "copies it into codegen/generators/ and the copy is yours to change. What MetaObjects\n"
    "guarantees (verify, render) is not a generator and is not listed.\n"
    "Select with --generators <name,...>:"
)


def _cmd_list(_args: argparse.Namespace) -> int:
    """Print each registered generator ``<stable-name> — <description>`` and exit 0.

    Does NOT run codegen — pure discoverability (ADR-0021 D3).
    """
    print(LIST_HEADER)
    root = Path.cwd()
    for entry in list_generators():
        requires = f" (requires: {', '.join(entry.requires)})" if entry.requires else ""
        verdict = owned.owned_verdict(root, entry)
        mark = f" [owned — {verdict[0]}]" if verdict is not None else ""
        print(f"{entry.name} — {entry.description}{requires}{mark}")
        if verdict is not None:
            for path, status in verdict[1]:
                print(f"    runtime {path.as_posix()}  [{status}]")
        for option in entry.options:
            print(f"    option {option.name}: {option.description}")
    for path, status in owned.runtime_status(root):
        print(f"runtime {path.as_posix()} [owned — {status}]")
    return 0


def _describe_fmt_report(report: "object", cwd: Path) -> str:
    from metaobjects import fmt

    try:
        rel = report.path.relative_to(cwd)
    except ValueError:
        rel = report.path
    if report.status == fmt.STATUS_FORMATTED:
        return f"  reformatted  {rel}"
    if report.status == fmt.STATUS_WOULD_FORMAT:
        return f"  not canonical  {rel}"
    if report.status == fmt.STATUS_UNCHANGED:
        return f"  ok           {rel}"
    if report.status == fmt.STATUS_SKIPPED_YAML:
        return f"  skipped (yaml)     {rel} — {report.detail}"
    if report.status == fmt.STATUS_SKIPPED_OVERLAY:
        return (
            f"  skipped (overlay)  {rel} — this file declares an overlay fmt "
            "cannot resolve standalone"
        )
    if report.status == fmt.STATUS_ERROR:
        return f"  error        {rel} — {report.detail}"
    return f"  {report.status}  {rel}"  # pragma: no cover — exhaustive in practice


def _cmd_fmt(args: argparse.Namespace) -> int:
    """``fmt`` (#304) — rewrite metadata files into canonical form; ``--check``
    lists non-canonical files and exits non-zero without changing anything.

    Mirrors the TS reference surface exactly: no ``metadata_dir`` positional —
    files come from the neutral ``.metaobjects/config.json`` ladder
    (:func:`resolve_metadata_location`, rungs 3-4; this command reads only the
    ``providers`` of this port's own ``metaobjects.config.yaml`` (never its rung 2
    ``metadata`` location), matching the scope the
    C# and Java ports also keep for `fmt`), optionally narrowed by explicit
    file arguments.
    """
    from metaobjects import fmt
    from metaobjects.core_types import core_providers
    from metaobjects.library import library_sources
    from metaobjects.provider import compose_registry

    providers_extra, providers_ok = _providers_from_args(args)
    if not providers_ok:
        return 1
    # The project's own `providers:` (metaobjects.config.yaml) reach fmt too, merged with
    # --provider. Only the providers are read from the config: the metadata location stays
    # on the neutral ladder (see the docstring).
    config_path = _find_config(args)
    if config_path is not None:
        try:
            fmt_config = load_project_config(config_path)
        except ConfigError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
        config_providers, config_providers_ok = _config_providers(fmt_config)
        if not config_providers_ok:
            return 1
        providers_extra = [*config_providers, *providers_extra]
    providers = [*core_providers, *providers_extra]
    registry = compose_registry(providers)

    cwd = Path.cwd()
    collection = _resolve_metadata_location_or_print_error(None, cwd)
    if collection is None:
        return 1

    all_files = list(collection.files)
    own_files = list(collection.own_files)

    if args.files:
        wanted = [Path(f).resolve() for f in args.files]
        owned_set = {p.resolve() for p in own_files}
        missing = [str(p) for p in wanted if p not in owned_set]
        if missing:
            print(
                "error: not among this project's resolved metadata sources: "
                + ", ".join(missing),
                file=sys.stderr,
            )
            print(
                "metaobjects fmt only formats files the metadata-location ladder "
                "already resolves — pass no arguments to format every one of them.",
                file=sys.stderr,
            )
            return 1
        wanted_set = {p for p in wanted}
        targets = [p for p in own_files if p.resolve() in wanted_set]
    else:
        targets = own_files

    lib_sources = library_sources(list(collection.libraries)) if collection.libraries else []

    result = fmt.run(
        all_files=all_files,
        target_files=targets,
        file_ids=dict(collection.file_ids),
        registry=registry,
        lib_sources=lib_sources,
        check=bool(args.check),
        providers=providers,
    )

    if result.fatal is not None:
        print(f"error: {result.fatal}", file=sys.stderr)
        return 1

    if not result.files:
        print("metaobjects fmt — no metadata files to format.")
        return 0

    for report in result.files:
        print(_describe_fmt_report(report, cwd))

    errored = sum(1 for r in result.files if r.status == fmt.STATUS_ERROR)
    needs_format = sum(1 for r in result.files if r.status == fmt.STATUS_WOULD_FORMAT)
    reformatted = sum(1 for r in result.files if r.status == fmt.STATUS_FORMATTED)

    if args.check:
        if needs_format or errored:
            suffix = f", {errored} error(s)" if errored else ""
            print(
                f"metaobjects fmt --check — {needs_format} file(s) not canonical{suffix}. "
                "Run `metaobjects fmt` to fix.",
                file=sys.stderr,
            )
            return 1
        print("metaobjects fmt --check — every file is already canonical.")
        return 0

    if errored:
        print(
            f"metaobjects fmt — {errored} file(s) could not be formatted safely (left unchanged).",
            file=sys.stderr,
        )
        return 1

    print(f"metaobjects fmt — {reformatted} file(s) reformatted.")
    return 0


def _cmd_eject(args: argparse.Namespace) -> int:
    """Copy reference generators into ``codegen/generators/`` to own (ADR-0034 Am. 3), or
    with ``--undo`` drop the copies that are identical to the shipped ones."""
    root = Path(args.root) if args.root else Path.cwd()
    if args.undo:
        result = owned.undo(args.names, root, force=args.force)
    elif not args.names:
        print("error: name at least one generator to eject (`metaobjects gen --list` shows "
              "them), or pass --undo", file=sys.stderr)
        return 2
    else:
        result = owned.eject(args.names, root, force=args.force)
    for line in result.out:
        print(line)
    for line in result.err:
        print(f"error: {line}", file=sys.stderr)
    return result.code


def _cmd_generator_new(args: argparse.Namespace) -> int:
    """Scaffold a generator of the adopter's OWN into ``codegen/generators/`` (ADR-0034
    Amendment 4) — a NEW generator, not a copy of a reference one (that is ``eject``).

    Mirrors TypeScript's ``meta generator new``: kebab-case name, refused when the name is
    a reference generator's, a working commented skeleton whose ``generate()`` follows the
    ``--scope``, and ``--force`` to replace an existing copy. Like ``eject``, it PRINTS the
    ``module:symbol`` config entry rather than editing ``metaobjects.config.yaml``: a YAML
    round-trip would drop the file's comments, and a project may name several targets, so
    the author adds the entry to the target that should run it (``--no-wire`` silences the
    hint)."""
    root = Path(args.root) if args.root else Path.cwd()
    name = args.name
    if not is_kebab(name):
        print(
            f'error: generator name "{name}" must be kebab-case '
            "(e.g. json-schema, openapi, data-dictionary).",
            file=sys.stderr,
        )
        return 2
    if name in GENERATOR_REGISTRY:
        print(
            f"error: \"{name}\" is a reference generator's name. Pick another name for your "
            f"own generator, or take a copy of that one with `metaobjects eject {name}`.",
            file=sys.stderr,
        )
        return 2
    stem = module_stem(name)
    rel = f"codegen/generators/{stem}.py"
    target = root / "codegen" / "generators" / f"{stem}.py"
    existed = target.exists()
    if existed and not args.force:
        print(
            f"error: {rel} already exists — it is yours; edit it, or pass --force to "
            "replace it.",
            file=sys.stderr,
        )
        return 2
    # The owned directory is a package (an empty __init__.py at each level), exactly as
    # eject makes it, so `codegen.generators.<stem>` resolves when `metaobjects gen` imports it.
    (root / "codegen" / "generators").mkdir(parents=True, exist_ok=True)
    for init in (
        root / "codegen" / "__init__.py",
        root / "codegen" / "generators" / "__init__.py",
    ):
        if not init.exists():
            init.write_text("", encoding="utf-8")
    target.write_text(render_generator_skeleton(name, args.scope), encoding="utf-8")
    token = f"codegen.generators.{stem}:{factory_name_for(name)}"
    print(f"{'Overwrote' if existed else 'Created'} {rel} — yours to edit.")
    if not args.no_wire:
        print(
            "Wire it into metaobjects.config.yaml — add the entry to the target that should "
            "run it. This command never edits the config (a YAML round-trip would drop its "
            "comments, and a project may name several targets):"
        )
        print(f"  generators: [..., {token}]")
    print()
    print("Next:")
    print("  metaobjects gen                # runs it; output lands under the target's outDir")
    print("  metaobjects verify --codegen   # drift-gates it (nothing to register)")
    print(
        f"Then edit {rel}: change what it emits, and keep reading the model through the "
        "resolving accessors (fields(), is_required(), enum_values()) — ADR-0039."
    )
    return 0


#: The metadata a fresh ``init`` writes: a loadable, empty model to author into.
_INIT_METADATA = "metadata:\n  package: app\n  children: []\n"

_INIT_CONFIG = """\
# What `metaobjects gen` generates: each target names its outDir and its generators.
# `metaobjects gen --list` shows the catalog.
metadata: metaobjects
# A new project places each generated module in a subpackage keyed by its metadata package
# (acme::alpha -> generated/acme/alpha/). Delete this line for the flat layout.
outputLayout: package
targets:
  app:
    outDir: generated
    generators: []
"""

_INIT_DOCS_CONFIG = """\
  docs:
    outDir: docs
    generators: [api-docs]
"""


def _init_neutral_config() -> str:
    """The port-neutral ``.metaobjects/config.json`` a new project starts with: the same
    new-project settings TypeScript ``meta init`` writes. ``migrate.foreignKeyIndexes`` on (read by
    the TypeScript ``meta migrate`` that owns the schema), ``verify.handEdits`` "fail" (this port's
    ``verify --codegen`` already fails on a hand edit), ``verify.requirements.levels`` "required"
    (so every requirement of the project's own declares its level), a page size on every generated
    list route, ``api.unknownFields`` spelled out at its default so the choice is visible, and
    ``api.guard: "required"`` so generated routes start guarded (ADR-0066 Amendment 1). Never
    written over an existing file, so an upgraded project gains none of them."""
    body = {
        "schema_version": 1,
        "migrate": {"foreignKeyIndexes": True},
        "verify": {
            "handEdits": "fail",
            "requirements": {"levels": "required"},
        },
        "api": {
            API_KEY_PAGINATION: {
                PAGINATION_KEY_DEFAULT_LIMIT: INIT_DEFAULT_LIMIT,
                PAGINATION_KEY_MAX_LIMIT: INIT_MAX_LIMIT,
            },
            API_KEY_UNKNOWN_FIELDS: UNKNOWN_FIELDS_REJECT,
            API_KEY_GUARD: INIT_GUARD,
        },
    }
    return json.dumps(body, indent=2) + "\n"


def _cmd_init(args: argparse.Namespace) -> int:
    """Scaffold ``metaobjects.config.yaml``, the port-neutral ``.metaobjects/config.json``, the
    ``metaobjects/`` metadata directory and the agent-context files ``metaobjects agent-docs``
    writes for this stack.

    Never overwrites: a file that exists is reported and left alone (the agent files follow
    ``agent-docs``' rules — an identical file is not rewritten, a hand-edited one gets the fresh
    text beside it). ``--with-docs`` adds a ``docs`` target running ``api-docs``; without it no
    documentation generator is wired. ``--no-wire-root`` skips the root AGENTS.md / CLAUDE.md
    @import.
    """
    root = Path(args.root) if args.root else Path.cwd()
    config = _INIT_CONFIG + (_INIT_DOCS_CONFIG if args.with_docs else "")
    wrote: list[str] = []
    kept: list[str] = []
    for rel, text in (
        (_CONFIG_NAME, config),
        (".metaobjects/config.json", _init_neutral_config()),
        ("metaobjects/meta.app.yaml", _INIT_METADATA),
    ):
        path = root / rel
        if path.exists():
            kept.append(rel)
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        wrote.append(rel)
    ensure_state_ignored(root)
    for rel in wrote:
        print(f"wrote {rel}")
    for rel in kept:
        print(f"kept {rel} (already exists)")
    if args.with_docs and _CONFIG_NAME in kept:
        print("note: add the docs target yourself: `docs: {outDir: docs, generators: [api-docs]}`")
    # The agent context: the same files `metaobjects agent-docs` writes for this stack
    # (ADR-0033 — one assembler; never a second copy of that code here), the root
    # AGENTS.md / CLAUDE.md @import the TypeScript `meta init` wires included. `--no-wire-root`
    # is the same leave-it-out switch `meta init` and `metaobjects agent-docs` carry.
    from metaobjects.agent_context.agent_docs import run_agent_docs
    from metaobjects.agent_context.shipped import ShippedContextError

    try:
        agent_created, agent_notes = run_agent_docs(
            servers=[], clients=[], out=root, wire_root=not args.no_wire_root,
        )
    except (ShippedContextError, ParseError) as err:
        print(f"metaobjects init: agent context not written: {err}", file=sys.stderr)
        return 2
    if agent_created:
        print(
            f"wrote the MetaObjects agent context ({len(agent_created)} files): "
            ".metaobjects/AGENTS.md + the metaobjects-* skills."
        )
    for note in agent_notes:
        print(f"  {note}")
    print("next: describe your entities in metaobjects/, then run `metaobjects gen`.")
    return 0


def _warn_if_agent_context_stale() -> None:
    """Print ONE advisory line to stderr if the scaffolded agent context is stale.

    Reads ``<cwd>/.metaobjects/.agent-context.json`` (if present), compares its
    stamped ``generatedBy`` to the installed version, and nudges a re-scaffold on
    any drift. Advisory only: never raises, never changes the exit code, never
    writes — a missing or corrupt manifest is silently ignored.
    """
    try:
        manifest_path = Path.cwd() / AGENT_CONTEXT_MANIFEST_PATH
        if not manifest_path.is_file():
            return
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if not isinstance(manifest, dict):
            return
        msg = agent_context_staleness(manifest, installed_metaobjects_version())
        if msg is not None:
            print(msg, file=sys.stderr)
    except Exception:  # noqa: BLE001 — advisory; any failure is silently ignored
        return


def _cmd_gen(args: argparse.Namespace) -> int:
    naming_refusal = _refuse_column_naming_flag(args)
    if naming_refusal is not None:
        print(naming_refusal, file=sys.stderr)
        return 2
    # `--list` is a pure discoverability path: print the registry and exit, no codegen.
    if getattr(args, "list", False):
        return _cmd_list(args)

    _warn_if_agent_context_stale()
    return _cmd_gen_config(args)


def _load_generator_list(
    args: argparse.Namespace, command: str
) -> tuple[ProjectConfig | None, int]:
    """The project's generator list — ``metaobjects.config.yaml`` — for ``gen`` and ``verify
    --codegen``, or ``(None, exit_code)`` after printing why there is none.

    ADR-0034 Amendment 9: nothing is generated that the config does not declare, so a run
    with no config fails rather than generating something this CLI chose, and a config that
    still carries the 1.0 ``docs`` block fails before anything is written: nothing reads it,
    and a passing run would write no documentation."""
    config_path = _find_config(args)
    if config_path is None:
        print(no_generator_list_message(command), file=sys.stderr)
        return None, 2
    try:
        config = load_project_config(config_path)
    except ConfigError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return None, 1
    if config.legacy_docs:
        print(legacy_docs_message(command), file=sys.stderr)
        return None, 2
    unlisted = [t.name for t in config.targets if t.generators is None]
    if unlisted:
        print(
            f"{command}: target(s) {', '.join(repr(n) for n in unlisted)} declare no `generators` "
            "key. In 1.1.0 a target runs only the generators it lists: list them, or write "
            "`generators: []` for a target that writes nothing. " + _MIGRATION_SECTION,
            file=sys.stderr,
        )
        return None, 2
    conventional = project_root_for(config.metadata_dir()) / TEMPLATE_SPEC_FILENAME
    if conventional.is_file() and not any(t.template_spec for t in config.targets):
        print(legacy_template_spec_message(command), file=sys.stderr)
        return None, 2
    return config, 0


def _selection_from_args(args: argparse.Namespace) -> list[str] | None:
    """The ``--generators`` names, or ``None`` for the whole list. A blank ``--generators``
    gives ``[]``, which :func:`_refuse_narrowing` refuses."""
    raw = getattr(args, "generators", None)
    if raw is None:
        return None
    return [n.strip() for n in raw.split(",") if n.strip()]


def _refuse_narrowing(
    args: argparse.Namespace, selection: list[str] | None, root: MetaData, command: str
) -> bool:
    """A narrowing that names nothing: a blank ``--generators`` (an unset shell variable)
    would run the whole list, and an ``--entities`` name that matches no object would
    generate, and so check, nothing. Refused, exit 2."""
    if selection == []:
        print(f"error: {command}: --generators names no generator.", file=sys.stderr)
        return True
    names = _parse_entities(getattr(args, "entities", None))
    if names is None and getattr(args, "entities", None) is not None:
        print(f"error: {command}: --entities names no object.", file=sys.stderr)
        return True
    # ADR-0039 sanctioned own: top-level object scan on the loader ROOT (metadata.root is
    # never extended, so own == effective), as in `_refuse_imported_entities`.
    known = {c.name for c in root.own_children() if c.type == TYPE_OBJECT}
    unknown = [n for n in names or [] if n not in known]
    if unknown:
        print(
            f"error: {command}: --entities names {', '.join(repr(n) for n in unknown)}, "
            "which matches no object in the metadata.",
            file=sys.stderr,
        )
        return True
    return False


def _narrow_entities(
    targets: list[TargetConfig], args: argparse.Namespace
) -> list[TargetConfig]:
    """Apply ``--entities`` to each target: only the named entities are emitted, and a
    target that already lists ``entities`` keeps only the names in both. The target's
    ``entities`` (its model) is left alone: the narrowing is a ``run_selection``."""
    names = _parse_entities(getattr(args, "entities", None))
    if names is None:
        return targets
    return [
        dataclasses.replace(
            t,
            run_selection=names if t.entities is None else [n for n in t.entities if n in names],
        )
        for t in targets
    ]


def _refuse_template_spec_flag(args: argparse.Namespace, command: str) -> bool:
    """``--template-spec`` names no target, and every output directory is a target's, so it
    has nowhere to write. Refused with the key that replaces it."""
    if not getattr(args, "template_spec", None):
        return False
    print(
        f"error: {command}: --template-spec is not read; declare the spec on the target it "
        "writes into, as `templateSpec: <path>` beside its `outDir` in metaobjects.config.yaml.",
        file=sys.stderr,
    )
    return True


def _run_gen_targets(
    config: ProjectConfig,
    targets: list[TargetConfig],
    root: MetaData,
    *,
    gen_state_dir: str | None = None,
    project_root: str | None = None,
    baseline: str = "default",
    refused_out: list[str] | None = None,
    select: Callable[[str], bool] | None = None,
    imported: Callable[[str], bool] | None = None,
    excluded_by_scope: Callable[[str], bool] | None = None,
    in_ledger: Callable[[str], bool] | None = None,
    build_ctx: GeneratorBuildContext | None = None,
    column_naming: str = DEFAULT_COLUMN_NAMING,
    selection: list[str] | None = None,
    targeted_out: set[str] | None = None,
    overwrite_paths_out: set[str] | None = None,
    emitted_out: set[str] | None = None,
    skip_info: skip.SkipRunInfo | None = None,
    sink: dict[str, str] | None = None,
    capture_for: Callable[[str], CaptureKeys] | None = None,
) -> tuple[list[str], list[str]]:
    """Run each target's declared generators into its ``outDir``. Returns (all_written, errors).

    The list is the config (ADR-0034 Amendment 9): a target runs the ``generators`` it lists,
    then the generators of its ``templateSpec`` (a second pass with no ``__init__.py``, since
    their output need not be Python). ``selection`` — the ``--generators`` names — narrows
    that to the declared entries named, across every target; a name no target declares is
    an error, reported before anything is written. A target that declares nothing writes
    nothing and says so.

    This is the path the manifest keying matters most on: every target writes into its
    OWN ``outDir`` while all of them share ONE ``gen_state_dir``, so out-dir-relative
    keys meant target B's hash could claim ownership of target A's identically-named
    file. ``project_root`` is the common anchor that makes the keys distinct.

    Cross-target duplicate-output-path guard (#267): ``run_gen``'s collision guard
    is per-pass, so two targets writing the same full path would silently clobber
    (generated files carry the @generated header). We accumulate every written full
    path across targets and record an error when two targets emit the same one.
    (Detection is post-write — the colliding file may already be on disk — but the
    command still fails, so a misconfigured gate is caught in CI.)

    ``select`` (FR-023 §11.1 item 2) — see :func:`_run_suite`; the SAME predicate
    applies to every target, since a `Collection`'s scope is project-wide.

    ``targeted_out`` collects the ``outDir`` of every target with a declared entry left to
    run after ``selection``: decided from the config, whatever the entries then emit.

    The returned list holds only the files this run WROTE; ``emitted_out`` collects every
    path the run emitted, unchanged ones included (what the orphan sweep and the duplicate
    guard need). ``skip_info`` (ADR-0064) learns whether every generator is cacheable and
    the extra inputs they declared, hashed before the first write.

    A generator entry written as ``{name: ..., handEdits: overwrite}`` replaces its
    hand-edited files instead of refusing them; ``overwrite_paths_out`` collects the paths
    such entries emitted (see :func:`_run_suite`).
    """
    all_written: list[str] = []
    seen: dict[str, str] = {}  # full path -> target name
    errors: list[str] = []
    # The `requirementTests` and `apiDocs` blocks reach a generator factory (packaged or
    # owned) through the build context, so `gen` and `verify --codegen` build it identically.
    requirement_tests, hook_errors = _requirement_tests_options(config)
    if hook_errors:
        return [], hook_errors
    ctx = dataclasses.replace(
        build_ctx or GeneratorBuildContext(),
        requirement_tests=requirement_tests,
        api_docs=config.api_docs,
    )
    template_root = ctx.template_root or _default_template_root()
    packaged_names = {
        name: entry.factory(ctx).name
        for name in selection or []
        if (entry := get_generator(name)) is not None
    }
    matched: set[str] = set()

    def selected(gen: Generator, token: str) -> bool:
        if selection is None:
            return True
        hits = [
            n for n in selection
            if token == n or gen.name == n or packaged_names.get(n) == gen.name
        ]
        matched.update(hits)
        return bool(hits)

    # Resolve every target first, so a bad entry or an undeclared --generators name fails
    # the run before any target writes.
    plan: list[tuple[TargetConfig, list[Generator], list[Generator], frozenset[str]]] = []
    for t in targets:
        gens: list[Generator] = []
        commas = [tok for tok in t.generators or [] if "," in tok]
        if commas:
            errors.extend(
                f"target '{t.name}': generators entry {tok!r} holds a comma; list each "
                "generator as an entry of its own." for tok in commas
            )
            continue
        if t.generators:
            gens, gen_errors = _resolve_generators(
                ",".join(t.generators), ctx, owned_root=config.config_dir,
                settings=t.generator_settings)
            if gen_errors:
                errors.extend(f"target '{t.name}': {m}" for m in gen_errors)
                continue
            gens, select_errors = _apply_generator_selection(gens, t, root)
            if select_errors:
                errors.extend(f"target '{t.name}': {m}" for m in select_errors)
                continue
            overwrite = frozenset(
                g.name for g, tok in zip(gens, t.generators) if tok in t.overwrite_hand_edits
            )
            gens = [g for g, tok in zip(gens, t.generators) if selected(g, tok)]
        else:
            overwrite = frozenset()
        spec_gens: list[Generator] = []
        spec_path = config.template_spec_for(t)
        if spec_path is not None:
            spec_gens, spec_err = template_spec_generators(
                config.metadata_dir(), spec_path, template_root)
            if spec_err is not None:
                errors.append(f"target '{t.name}': {spec_err}")
                continue
            spec_gens = [g for g in spec_gens if selected(g, g.name)]
        plan.append((t, gens, spec_gens, overwrite))
    if selection is not None:
        undeclared = [n for n in selection if n not in matched]
        if undeclared:
            errors.append(
                f"--generators names {', '.join(repr(n) for n in undeclared)}, which no target "
                "in metaobjects.config.yaml declares. --generators only narrows the declared "
                "list; add the entry to a target's `generators` to run it."
            )
    if errors:
        return [], errors

    if skip_info is not None:
        every = [g for _t, gens, spec_gens, _o in plan for g in (*gens, *spec_gens)]
        skip_info.cacheable = all(generator_cacheable(g) for g in every)
        skip_info.extras = {p for g in every for p in generator_extra_inputs(g)}
        base = Path(project_root or ".").resolve()
        for g in every:
            for f in generator_model_inputs(g, root, base):
                try:
                    skip_info.extras.add(f.relative_to(base).as_posix())
                except ValueError:
                    skip_info.extras.add(str(f))
        skip_info.extra_entries = skip.extras_entries(
            Path(project_root or "."), skip_info.extras)

    # The scope of the orphan sweep `gen` runs after this plan, in the real output directories
    # (a verify render's slots stand in for them): the committed files a generator reading the
    # run's output still lists are those it leaves alone.
    real_dir = (lambda d: capture_for(d).out_dir) if capture_for is not None else (lambda d: d)
    narrowed = selection is not None or any(t.run_selection is not None for t, *_ in plan)
    swept = [] if narrowed or baseline == "adopt" else _sweep_dirs(
        config, {t.name for t, *_ in plan},
        {real_dir(config.out_dir_for(t)) for t, gens, spec_gens, _o in plan if gens or spec_gens},
    )
    record = PlanRecord(swept=sweep_scope(swept, frozenset(config.out_dir_for(t) for t in config.targets)))

    # ONE manifest session for the whole run (ADR-0064 decision 1), saved once at the end
    # and only when an entry changed.
    session = HashManifest(gen_state_dir) if gen_state_dir is not None else None
    try:
        return _run_plan(
            config, plan, root, seen, all_written, errors, session, template_root,
            gen_state_dir, project_root, baseline, refused_out, select, column_naming,
            targeted_out, overwrite_paths_out, emitted_out, record, sink, in_ledger, capture_for,
            imported, excluded_by_scope,
        )
    finally:
        if session is not None:
            session.save()


class _CouldNotRun(str):
    """A generation error that is a fault of the settings or of a generator, not of the model."""


def _run_plan(
    config: ProjectConfig,
    plan: list[tuple[TargetConfig, list[Generator], list[Generator], frozenset[str]]],
    root: MetaData,
    seen: dict[str, str],
    all_written: list[str],
    errors: list[str],
    session: HashManifest | None,
    template_root: str,
    gen_state_dir: str | None,
    project_root: str | None,
    baseline: str,
    refused_out: list[str] | None,
    select: Callable[[str], bool] | None,
    column_naming: str,
    targeted_out: set[str] | None,
    overwrite_paths_out: set[str] | None,
    emitted_out: set[str] | None,
    record: PlanRecord,
    sink: dict[str, str] | None = None,
    in_ledger: Callable[[str], bool] | None = None,
    capture_for: Callable[[str], CaptureKeys] | None = None,
    imported: Callable[[str], bool] | None = None,
    excluded_by_scope: Callable[[str], bool] | None = None,
) -> tuple[list[str], list[str]]:
    from metaobjects.codegen.runner import GeneratedSyntaxError, StringifiedObjectError
    from metaobjects.codegen.writer.code_writer import WriterError
    from metaobjects.meta.core.relationship.derive_m2m_fields import M2MDerivationError
    from metaobjects.render.renderer import RenderError

    # A target holding a generator that reads the run's output runs after every other target,
    # so it lists the whole plan's files whatever the declared order (the stable sort keeps it).
    plan = sorted(
        plan,
        key=lambda p: any(getattr(g, "reads_run_output", False) for g in (*p[1], *p[2])),
    )
    for t, gens, spec_gens, overwrite in plan:
        if not gens and not spec_gens:
            print(f"target '{t.name}' declares no generators; nothing written")
            continue
        out_dir = config.out_dir_for(t)
        if targeted_out is not None:
            targeted_out.add(out_dir)
        capture = capture_for(out_dir) if capture_for is not None else None
        results: list[tuple[str, str]] = []
        try:
            if gens:
                results = _run_suite(
                    root, out_dir, gens, t.written_entities, gen_state_dir=gen_state_dir,
                    column_naming=column_naming, project_root=project_root, baseline=baseline,
                    refused_out=refused_out, select=select, imported=imported,
                    excluded_by_scope=excluded_by_scope, in_ledger=in_ledger,
                    api_prefix=config.api_prefix, output_layout=config.output_layout,
                    provided_enum_namespace=config.provided_enum_namespace,
                    provided_enum_packages=config.provided_enum_packages,
                    overwrite_hand_edits=overwrite, overwrite_paths_out=overwrite_paths_out,
                    manifest=session, sink=sink, entity_scope=t.entities, capture_keys=capture,
                    plan=record,
                )
            if spec_gens:
                results = results + _run_suite(
                    root, out_dir, spec_gens, t.written_entities, emit_package_init=False,
                    gen_state_dir=gen_state_dir, column_naming=column_naming,
                    project_root=project_root, baseline=baseline, refused_out=refused_out,
                    select=select, imported=imported, excluded_by_scope=excluded_by_scope,
                    in_ledger=in_ledger,
                    api_prefix=config.api_prefix,
                    output_layout=config.output_layout,
                    provided_enum_namespace=config.provided_enum_namespace,
                    provided_enum_packages=config.provided_enum_packages,
                    manifest=session, sink=sink,
                    entity_scope=t.entities, capture_keys=capture, plan=record,
                )
        except (ValueError, M2MDerivationError) as exc:  # intra-target run_gen collision → clean error
            not_the_model = isinstance(
                exc, (ConfigError, WriterError, GeneratedSyntaxError, StringifiedObjectError))
            errors.append((_CouldNotRun if not_the_model else str)(f"target '{t.name}': {exc}"))
            continue
        except RenderError as exc:
            errors.append(
                f"target '{t.name}': template-spec render failed (check the templateSpec's "
                f"template refs and the --templates dir {template_root!r}): {exc}"
            )
            continue
        emitted = [path for path, _status in results]
        written = [path for path, status in results if status not in _NOT_WRITTEN]
        if emitted_out is not None:
            emitted_out.update(emitted)
        for full in emitted:
            if Path(full).name == "__init__.py":
                continue  # auto-emitted package marker — byte-identical across targets sharing an outDir; not a real collision
            prior = seen.get(full)
            if prior is not None and prior != t.name:
                errors.append(
                    f"duplicate output path across targets: {full!r} written by "
                    f"both '{prior}' and '{t.name}'."
                )
            else:
                seen[full] = t.name
        all_written.extend(written)
    return all_written, errors


#: Statuses of an emitted file that was NOT written: the bytes already matched, it was
#: left alone as an existing file, or its on-disk text was only recorded as the baseline.
_NOT_WRITTEN = frozenset({STATUS_UNCHANGED, STATUS_SKIPPED, "adopted"})


def _skip_identity(
    args: argparse.Namespace,
    config: ProjectConfig,
    config_path: Path | None,
    *,
    strict: bool,
    baseline: str,
) -> list[skip.InputEntry] | None:
    """The generator-side entries of the skip key (ADR-0064 section 3), as named entries.

    Every input that can change what ``gen`` writes OTHER than the model: the engine's built
    code, the generator config, owned generators, templates, the project config and the flags
    that change output. No metadata source file is read: the model is keyed from the loaded
    root (:func:`_model_entries`). ``None`` means an input could not be proven (an owned module
    that cannot be found, a refused template root): the run then goes ahead in full.
    """
    project = project_root_for(config.metadata_dir())
    entries: list[skip.InputEntry] = list(skip.engine_entries())

    def rel(path: Path) -> str:
        try:
            return path.resolve().relative_to(project).as_posix()
        except ValueError:
            return str(path)

    if config_path is not None:
        entries.append(skip.InputEntry(skip.KIND_CONFIG, rel(config_path), skip.hash_file(config_path)))
    meta_dir = project / ".metaobjects"
    for name in ("config.json", "deps.lock.json"):
        entries.append(skip.InputEntry(skip.KIND_CONFIG, f".metaobjects/{name}",
                                       skip.hash_file(meta_dir / name)))
    entries.append(skip.InputEntry(skip.KIND_CONFIG, ".metaobjects/deps",
                                   skip.hash_tree(meta_dir / "deps")))

    flags = {
        "generators": ",".join(_selection_from_args(args) or [])
        if getattr(args, "generators", None) is not None else "<all>",
        "entities": getattr(args, "entities", None) or "<all>",
        "target": getattr(args, "target", None) or "<all>",
        "strict": str(bool(strict)),
        "baseline": baseline,
    }
    for name, value in flags.items():
        entries.append(skip.InputEntry(skip.KIND_FLAG, name, str(value)))

    template_root, refusal = _template_root_for_config(args, config)
    if refusal is not None:
        return None
    entries.append(skip.InputEntry(skip.KIND_TEMPLATES, "root", skip.hash_tree(Path(template_root))))
    for t in config.targets:
        spec = config.template_spec_for(t)
        if spec is not None:
            entries.append(skip.InputEntry(skip.KIND_TEMPLATES, f"spec:{t.name}", skip.hash_file(Path(spec))))

    for t in config.targets:
        for token in t.generators or []:
            if get_generator(token) is not None:
                entries.append(skip.InputEntry(skip.KIND_GENERATOR, token, "stock"))
                continue
            found = skip.module_source_entries(token, config.config_dir)
            if found is None:
                return None
            entries.append(skip.InputEntry(skip.KIND_GENERATOR, token, "owned"))
            entries.extend(found)

    specs = [*config.providers, *(getattr(args, "provider", None) or [])]
    rt = config.requirement_tests
    if rt is not None:
        specs.extend(x for x in (rt.renderer, rt.filter) if x)
    for spec in specs:
        found = skip.module_source_entries(spec, config.config_dir)
        if found is None:
            return None
        entries.extend(found)
    return entries


def _model_entries(root: MetaData) -> list[skip.InputEntry]:
    """The model half of the key: the loaded root's hash tree plus the settings carried on it
    that reach generated output. Built from the loaded root, never from source files."""
    tree = model_key.build_model_tree(root)
    return [
        skip.InputEntry(skip.KIND_MODEL, "model", tree.model),
        skip.InputEntry(skip.KIND_MODEL, "naming", f"{root.naming.columns}/{root.naming.tables}"),
        skip.InputEntry(skip.KIND_MODEL, "wire", wire_block(root.wire)),
    ]


class _SkipState:
    """What one ``gen`` run knows about its stored key, so a failed run can never leave one."""

    def __init__(self) -> None:
        self.kept = False  # the run left the stored key as it found it (a skip, or a narrowed run)
        self.stored = False


def _skip_matches(
    config: ProjectConfig,
    identity: list[skip.InputEntry] | None,
    root: MetaData,
) -> bool:
    """True when the key computed from ``identity`` and the loaded ``root`` equals the stored
    one and every file the manifest records exists."""
    if identity is None:
        return False
    gen_state_dir = gen_state_dir_for(config.metadata_dir())
    stored = skip.read_stored(gen_state_dir)
    if stored is None:
        return False
    project = project_root_for(config.metadata_dir())
    try:
        key = skip.current_key([*identity, *_model_entries(root)], project, stored)
    except Exception:  # noqa: BLE001 - a model that cannot be keyed is not proven unchanged
        return False
    return key == stored.key and skip.outputs_unchanged(
        stored, gen_state_dir, project, [config.out_dir_for(t) for t in config.targets])


def _verify_may_answer(
    args: argparse.Namespace,
    config: ProjectConfig,
    identity: list[skip.InputEntry] | None,
    root: MetaData,
) -> bool:
    """A LOCAL ``verify --codegen`` may answer "no drift" without rendering (ADR-0064 section
    4): not in CI, not ``--full``, the stored key matches and every file the manifest records
    still hashes to its recorded entry."""
    if getattr(args, "full", False) or skip.ci_environment():
        return False
    if not _skip_matches(config, identity, root):
        return False
    return skip.manifest_files_match(
        gen_state_dir_for(config.metadata_dir()), project_root_for(config.metadata_dir()),
        [config.out_dir_for(t) for t in config.targets])


def _cmd_gen_config(args: argparse.Namespace) -> int:
    """``gen`` with the ADR-0064 stored-key guard: unless the run skipped or stored a fresh
    key, whatever key a previous run left is deleted, so a failed or half-written run is never
    mistaken for a current one."""
    state = _SkipState()
    try:
        return _cmd_gen_config_run(args, state)
    finally:
        if not state.kept and not state.stored:
            config_path = _find_config(args)
            try:
                cfg = load_project_config(config_path) if config_path is not None else None
            except ConfigError:
                cfg = None
            if cfg is not None:
                skip.delete_stored(gen_state_dir_for(cfg.metadata_dir()))


def _cmd_gen_config_run(args: argparse.Namespace, state: _SkipState) -> int:
    """``gen`` — run the generator list in ``metaobjects.config.yaml`` (ADR-0034 Amendment 9).

    Load the config, load metadata ONCE, and run every target (or ``--target``) into its own
    ``outDir`` with a cross-target duplicate-path guard. ``--generators`` narrows the run to
    the declared entries named. Providers resolve relative to the config file (no
    ``PYTHONPATH=``). No ``metaobjects.config.yaml`` is an error: the list lives there.
    """
    config, code = _load_generator_list(args, "metaobjects gen")
    if config is None:
        return code
    if args.metadata_dir is not None or args.out is not None:
        print(FLAG_FORM_NOT_READ.format(command="metaobjects gen"), file=sys.stderr)
        return 2
    if _refuse_template_spec_flag(args, "metaobjects gen"):
        return 2

    targets, target_err = _select_targets(config, getattr(args, "target", None))
    if target_err:
        print(f"error: {target_err}", file=sys.stderr)
        return 1
    targets = _narrow_entities(targets, args)

    strict = bool(getattr(args, "strict", False))
    baseline = getattr(args, "baseline", None) or "default"
    gen_state_dir = gen_state_dir_for(config.metadata_dir())

    providers, providers_ok = _config_providers(config)
    if not providers_ok:
        return 1
    flag_providers, flag_providers_ok = _providers_from_args(args)
    if not flag_providers_ok:
        return 1
    providers = [*providers, *flag_providers]

    # FR-023: rung 2 (this native `metaobjects.config.yaml` surface) still reads
    # `dependencies`/`scope`/`migrate.scope` from the project's neutral
    # `.metaobjects/config.json` (DESIGN §2.3 — dependencies apply at EVERY rung).
    collection = _resolve_metadata_location_or_print_error(
        config, project_root_for(config.metadata_dir())
    )
    if collection is None:
        return 1

    # `--strict` is the load `verify` uses (ADR-0023): an unknown attribute is an error and
    # nothing is written. Without it `gen` loads leniently and only warns.
    unknown_attrs: list[str] = []
    root, load_errors = _load_root_from_collection(
        collection, strict=strict, providers=providers, libraries=config.libraries,
        unknown_attr_out=unknown_attrs,
    )
    if root is None:
        print("error: failed to load metadata:", file=sys.stderr)
        for msg in load_errors:
            print(f"  {msg}", file=sys.stderr)
        if strict and any("ERR_UNKNOWN_ATTR" in m for m in load_errors):
            print(_strict_load_hint(strict_flag="--strict"), file=sys.stderr)
        return 1
    _print_unknown_attr_warnings(unknown_attrs)
    for warning in (
        *port_gaps.setting_warnings(project_root_for(config.metadata_dir())),
        *port_gaps.word_warnings(root, collection.in_scope),
    ):
        print(f"warning: {warning}", file=sys.stderr)
    _print_identical_owned_notice(config.config_dir)

    template_root, templates_refusal = _template_root_for_config(args, config)
    if templates_refusal is not None:
        print(templates_refusal, file=sys.stderr)
        return 2
    # ADR-0058 Decision 3 — the loaded root's `naming` (set from `.metaobjects/
    # config.json` at load time) is THE strategy; never a flag or a config key.
    column_naming = root.naming.columns

    selection = _selection_from_args(args)
    if _refuse_narrowing(args, selection, root, "metaobjects gen"):
        return 2
    for t in targets:
        imported_refusal = _refuse_imported_entities(t.written_entities, root, collection)
        if imported_refusal is not None:
            print(imported_refusal, file=sys.stderr)
            return 2

    # Before the skip (a run with nothing to render must not pass either) and with the stored
    # key kept, so nothing on disk changes, records included.
    if _refuse_requirement_errors(root, collection):
        state.kept = True
        return 1

    refused: list[str] = []
    targeted: set[str] = set()
    emitted: set[str] = set()
    project_root = str(project_root_for(config.metadata_dir()))

    # ADR-0064: the decision comes AFTER the load (the key is made of the loaded model) and
    # BEFORE anything renders. A skip renders and writes nothing, the stored key included.
    #
    # An ``--entities``-narrowed run forces exactly those entities: it never skips, never stores
    # a key, and leaves the stored full-run key alone (the flag is also folded into the key's
    # flag entries), so it can neither write nor satisfy the full-run key.
    narrowed = _parse_entities(getattr(args, "entities", None)) is not None
    if narrowed:
        state.kept = True  # the stored key is neither made nor forgotten by this run
    identity = _skip_identity(args, config, _find_config(args), strict=strict, baseline=baseline)
    if (
        not narrowed
        # A legacy manifest is migrated by the next write run (ADR-0064 Amendment 1).
        and not os.path.exists(os.path.join(gen_state_dir, HASHES_FILE))
        and _skip_matches(config, identity, root)
        and not getattr(args, "force", False)
        and baseline != "adopt"
    ):
        state.kept = True
        print("metaobjects gen: nothing changed since the last run, so nothing was generated "
              "(pass --force to regenerate).")
        return 0
    if not narrowed:
        skip.delete_stored(gen_state_dir)
    model_entries = _model_entries(root) if identity is not None else None
    skip_info = skip.SkipRunInfo()
    sweep_refused: list[str] = []
    # Every target and the orphan sweep share one in-memory manifest: one write per run. The
    # batch closes before the stored key is made, which hashes the manifest as written.
    set_placement_objects(gen_state_dir, objects_of_root(root))
    with manifest_batch(gen_state_dir):
        written, errors = _run_gen_targets(
            config, targets, root,
            gen_state_dir=gen_state_dir,
            project_root=project_root,
            baseline=baseline,
            refused_out=refused,
            select=collection.in_scope,
            imported=collection.imported,
            excluded_by_scope=collection.excluded_by_scope,
            in_ledger=collection.in_ledger,
            build_ctx=_build_context_for_project(template_root, config, collection, providers),
            column_naming=column_naming,
            selection=selection,
            targeted_out=targeted,
            emitted_out=emitted,
            skip_info=skip_info,
        )
        if errors:
            for msg in errors:
                print(f"error: {msg}", file=sys.stderr)
            return 1
        for path in written:
            print(path)
        removed = _sweep_orphans_after_gen(
            args, config, targets, targeted, selection, baseline, gen_state_dir, project_root,
            emitted={*emitted, *refused}, root=root, refused_out=sweep_refused,
        )
    for path in removed:
        print(f"removed {path}")
    unchanged = len(emitted) - len(written)
    print(
        f"metaobjects gen: wrote {len(written)} file(s) across {len(targets)} target(s)."
        + (f" {unchanged} file(s) left as they were." if unchanged > 0 else "")
        + (f" Removed {len(removed)} file(s) no generator emits any more." if removed else "")
    )
    if refused:
        # A refusal is a failed gate, matching TypeScript's `meta gen` (exit 1). Python and
        # C# used to warn and exit 0, so an adopter wiring this into CI as a drift gate was
        # green while codegen refused to write — a gate that did not gate. The warnings
        # above carry the detail; this line carries the verdict.
        print(
            f"metaobjects gen: FAILED — {len(refused)} file(s) refused (see the warnings "
            f"above; `--baseline=adopt` records what you have and writes nothing)",
            file=sys.stderr,
        )
        return 1
    if (
        not narrowed and identity is not None and model_entries is not None
        and skip_info.cacheable and baseline != "adopt" and emitted and not sweep_refused  # a refusal is a failure (ADR-0064)
    ):
        outputs = skip.output_hashes(
            gen_state_dir, Path(project_root), [config.out_dir_for(t) for t in config.targets])
        if outputs is not None:  # a recorded file missing after the run: store no key
            skip.write_stored(
                gen_state_dir,
                skip.fold([*identity, *model_entries, *(skip_info.extra_entries or [])]),
                skip_info.extras or [],
                outputs,
                skip.untracked_outputs(
                    gen_state_dir, Path(project_root),
                    [config.out_dir_for(t) for t in config.targets], emitted),
            )
            state.stored = True
    return 0


def _refuse_requirement_errors(root: MetaData, collection: Collection) -> bool:
    """ADR-0057 Amendment 3 — with a requirement setting on (``verify.requirements.levels``,
    ``levelOne`` or ``answered``), print every requirement error and say whether there was one.
    The WHOLE model is checked, whatever entities were asked for. Whether a live requirement's
    test has passed is ``verify``'s question: no test can have run on code that is not
    generated yet."""
    settings = rules_settings_of(root)
    if not refuses_before_generating(settings):
        return False
    scan = scan_requirements(
        root,
        coverable=collection.in_scope,
        in_ledger=collection.in_ledger,
        imported=collection.imported,
        **scan_settings_of(settings),
    )
    errors = [d for d in check_requirements(root, scan) if d.severity == SEVERITY_ERROR]
    for d in errors:
        print(_format_requirement_diagnostic(d), file=sys.stderr)
    if errors:
        print(
            f"metaobjects gen — requirements: {len(errors)} error(s), no file was written.",
            file=sys.stderr,
        )
    return bool(errors)


def _sweep_orphans_after_gen(
    args: argparse.Namespace,
    config: ProjectConfig,
    targets: list[TargetConfig],
    targeted: set[str],
    selection: list[str] | None,
    baseline: str,
    gen_state_dir: str,
    project_root: str,
    *,
    emitted: set[str],
    root: MetaData,
    refused_out: list[str] | None = None,
) -> list[str]:
    """Delete what this run no longer generates (``codegen/orphan_sweep.py``) and return
    the paths removed. Only a run of the WHOLE declared output into a directory sweeps it.

    ``--generators`` and ``--entities`` narrow the output by construction, so every file of
    the part left out would look orphaned: those runs sweep nothing and say so when there
    was something to sweep. ``--target`` sweeps a directory only when every target writing
    into it ran. ``--baseline=adopt`` writes nothing, so it deletes nothing either.
    """
    if baseline == "adopt":
        return []
    out_dirs = _sweep_dirs(config, {t.name for t in targets}, targeted)
    configured = frozenset(config.out_dir_for(t) for t in config.targets)
    narrowed = selection is not None or _parse_entities(getattr(args, "entities", None)) is not None
    if narrowed:
        pending = sweep_orphans(
            gen_state_dir, project_root, out_dirs, emitted, dry_run=True, exclude_nested=configured)
        if pending.removed or pending.refused:
            print(
                "warning: Skipped orphan cleanup: this run was narrowed by --generators or "
                "--entities, so it cannot tell a file the rest of the list writes from one no "
                "generator emits any more. Run `metaobjects gen` without them to delete "
                "generated files that are no longer generated."
            )
        return []
    result = sweep_orphans(
        gen_state_dir, project_root, out_dirs, emitted,
        overwrite_dirs=frozenset(out for out in out_dirs if _overwrites_hand_edits(config, out)),
        exclude_nested=configured,
    )
    for key in result.discarded:
        print(
            f"warning: deleted hand-edited {key}, which no generator emits any more "
            "(handEdits: overwrite)"
        )
    if result.refused:
        print(f"warning: {refused_orphan_message(result.refused, root=root)}")
        if refused_out is not None:
            refused_out.extend(result.refused)
    return result.removed


def _sweep_dirs(config: ProjectConfig, ran: set[str], targeted: set[str]) -> list[str]:
    """The output directories a run of the targets named ``ran`` sweeps: each of ``targeted``
    (written into by a declared entry) whose every writing target ran."""
    return sorted(
        out for out in targeted
        if all(t.name in ran for t in config.targets if config.out_dir_for(t) == out)
    )


def _overwrites_hand_edits(config: ProjectConfig, out_dir: str) -> bool:
    """True when every generator writing into ``out_dir`` is declared ``handEdits: overwrite``.

    The manifest does not record which generator wrote a file, so an edited orphan can be
    deleted only when no generator sharing its directory asked to keep hand edits. A
    ``templateSpec`` pass has no entry to carry the setting, so it always keeps.
    """
    sharing = [t for t in config.targets if config.out_dir_for(t) == out_dir]
    return bool(sharing) and all(
        t.generators
        and config.template_spec_for(t) is None
        and all(tok in t.overwrite_hand_edits for tok in t.generators)
        for t in sharing
    )


#: Never compared: interpreter droppings, not generated artifacts. A committed
#: ``__pycache__`` would otherwise read as drift on every run.
_UNCOMPARED_DIRS = {"__pycache__", ".gen-state", ".metaobjects"}
_UNCOMPARED_SUFFIXES = {".pyc", ".pyo"}


#: The virtual root ``verify --codegen`` keys its in-memory render under. Never created.
_VIRTUAL_RENDER_ROOT = os.path.join(os.sep, "__metaobjects_verify_render__")


def _memory_set(
    rendered: dict[str, str], root: Path, nested: list[Path] | None = None
) -> dict[str, str]:
    """:func:`_relative_set`'s counterpart for a render held in memory: the rendered files
    under the virtual ``root``, keyed by path relative to it, skipping what
    :func:`_relative_set` skips."""
    files: dict[str, str] = {}
    for full, text in sorted(rendered.items()):
        p = Path(full)
        if not p.is_relative_to(root) or any(p.is_relative_to(n) for n in nested or []):
            continue
        rel = p.relative_to(root)
        if any(part in _UNCOMPARED_DIRS for part in rel.parts) or p.suffix in _UNCOMPARED_SUFFIXES:
            continue
        files[str(rel)] = text
    return files


def _relative_set(root: Path, nested: list[Path] | None = None) -> dict[str, str]:
    """Map every generated-artifact file under ``root`` to its content, keyed by rel path.

    Deliberately NOT scoped to ``*.py``. It was, with a note saying to broaden it "if a
    generator ever emits a non-``.py`` artifact" — and one does: the declarative
    ``--template-spec`` generators emit text/markdown/csv/json/xml/html by design. The
    consequence was a gate that answered ``in sync`` with a template-emitted file
    DELETED and another CORRUPTED, because neither was a ``.py`` and neither was
    compared. A gate silent about its own output is worse than one that is wrong.

    Binary files are skipped rather than decoded: every generator this project ships
    emits text, so an undecodable file is by definition not ours.
    """
    files: dict[str, str] = {}
    if not root.exists():
        return files
    for p in sorted(root.rglob("*")):
        if not p.is_file() or any(p.is_relative_to(n) for n in nested or []):
            continue
        rel = p.relative_to(root)
        if any(part in _UNCOMPARED_DIRS for part in rel.parts):
            continue
        if p.suffix in _UNCOMPARED_SUFFIXES:
            continue
        try:
            # Bytes, not read_text(): text mode translates \r\n and lone \r to \n, so a
            # committed CRLF file would compare equal to the LF the generator wrote.
            files[str(rel)] = p.read_bytes().decode("utf-8")
        except (UnicodeDecodeError, OSError):
            continue
    return files


def _out_prefix(out_dir: str, project_root: Path) -> str:
    """The out dir, relative to the project — the translation between this diff's
    out-dir-relative keys and the manifest's project-relative ones.

    BOTH SIDES RESOLVED, and that is the whole content of this function. `project_root`
    arrives resolved; relpath from a resolved anchor to an unresolved path is not the
    path between the two directories, and under a directory symlink it walks OUT of the
    project. Every lookup then misses, `is_ours` is false for every file, and the gate
    prints a clean verdict over stale output — silent in the direction that matters.
    It is written once here rather than at each of the three call sites, because three
    spellings of one translation is how they came to disagree in the first place.
    """
    return os.path.relpath(Path(out_dir).resolve(), project_root)


def _is_ours_for(gen_state_dir: str | None, out_prefix: str = ""):
    """Jurisdiction predicate for the ``extra`` verdict: did WE write this path?

    ``out_dir`` is a DIRECTORY, not a namespace this tool owns — the same ruling the
    TypeScript gate reached (0.24.3), for the same reason. Broadening the comparison
    beyond ``*.py`` means the gate now sees every stranger's file too, and convicting
    those turns a project with zero drift into a red build.

    The manifest already records what we WROTE, so it answers the ownership question
    exactly — but it is keyed relative to the PROJECT while this diff is keyed relative
    to ``out_dir``. ``out_prefix`` (the out dir, relative to the project) is what turns
    one into the other. Getting this wrong is silent in the direction that matters: a
    lookup that finds nothing makes ``is_ours`` false for every file, and the gate simply
    stops reporting stale output while still printing a clean verdict.

    The out-dir-relative name is tried as a fallback, because that is how a manifest
    written before the re-keying spells it — the same fallback ``decide_and_write``
    makes, so the write path and the gate cannot disagree about which entry is a record
    of this file.

    FAILS CLOSED, matching :func:`is_pristine_generated`: with no manifest at all
    nothing is proven, so every file stays in scope and the old verdict stands.
    """
    if gen_state_dir is None or not has_hash_manifest(gen_state_dir):
        return lambda _rel: True

    def is_ours(rel: str) -> bool:
        key = os.path.join(out_prefix, rel) if out_prefix else rel
        return read_generated_hash(gen_state_dir, key, legacy_rel_path=rel) is not None

    return is_ours


def _wrong_exit(args: argparse.Namespace) -> int:
    """The exit code for a wrong model or wrong generated code. ``--detailed-exitcode`` makes it
    3, so that 1 and 2 are left to mean that the check could not run."""
    return 3 if getattr(args, "detailed_exitcode", False) else 1


def _verify_codegen(args: argparse.Namespace) -> int:
    """``verify --codegen`` — regenerate the config's generator list into a temp tree and diff
    it against each target's committed ``outDir`` (ADR-0034 Amendment 9: the list ``gen``
    runs is the list ``verify`` checks)."""
    return _verify_codegen_config(args)


def _temp_slot_for(temp_root: Path, real_outdir: str, config_dir: Path) -> str:
    """The temp mirror of a committed ``outDir``.

    Keyed by the real outDir's path relative to ``config_dir`` when it lives under
    it, else a sanitized flat name — mirroring the TS ``computeCodegenDrift``
    ``tempFor``. Two targets sharing a real outDir map to the SAME slot so their
    co-resident regen accumulates into one tree: the diff is then union-of-
    co-resident-regen vs the shared committed dir, so the other target's files are
    never false ``extra`` drift.
    """
    try:
        rel = Path(real_outdir).relative_to(config_dir)
    except ValueError:
        rel = None
    if rel is None:
        safe = re.sub(r"[^A-Za-z0-9]+", "_", real_outdir)
        return str(temp_root / safe)
    return str(temp_root / rel)


@dataclasses.dataclass(frozen=True)
class _DirReport:
    """One committed outDir diffed against a fresh regen (``verify --codegen`` config mode)."""

    names: str
    expected_count: int
    changed: list[str]
    missing: list[str]
    extra: list[str]
    edited_extra: list[str]
    replaced: list[str]
    overwrite_dir: bool
    #: Project-relative paths whose only difference is the header note of an earlier version.
    outdated: list[str]


def _verify_codegen_config(args: argparse.Namespace) -> int:
    """``verify --codegen`` with no positional ``metadata_dir`` → config mode (#267).

    Symmetric with ``gen`` config mode: ONE whole-selection regen into a temp tree
    (reusing :func:`_run_gen_targets` — the exact gen pipeline, so verify rejects
    exactly what gen rejects, including the cross-target duplicate-output-path
    guard), then a diff per UNIQUE real outDir. Targets that share an outDir are
    verified TOGETHER — the diff is the union of their co-resident regen vs the
    shared committed dir, so a shared outDir is never a false-positive ``extra``
    drift (mirrors the TS ``computeCodegenDrift`` unit = unique outDir).
    ``--target`` widens to the outDir-sharing closure (an outDir is verified as a
    unit). Strict-by-default (ADR-0023) unless ``--lax``.
    No ``metaobjects.config.yaml`` is an error: the list lives there.
    A ``--generators``/``--entities``-narrowed run checks only the paths the narrowed run
    emits, each against the content the whole declared list gives it (an aggregate such as
    ``enums.py`` is built from every entity), never reports ``extra`` (a committed file the
    narrowed run does not emit is some other entry's), and skips an outDir no selected
    entry writes into.
    """
    wrong = _wrong_exit(args)
    config, code = _load_generator_list(args, "metaobjects verify --codegen")
    if config is None:
        return code
    if args.out is not None:
        print(FLAG_FORM_NOT_READ.format(command="metaobjects verify --codegen"), file=sys.stderr)
        return 2
    if _refuse_template_spec_flag(args, "metaobjects verify --codegen"):
        return 2

    selected, target_err = _select_targets(config, getattr(args, "target", None))
    if target_err:
        print(f"error: {target_err}", file=sys.stderr)
        return 1
    selected = _narrow_entities(selected, args)

    # Widen to the outDir-sharing closure: a shared outDir is verified as a unit,
    # so --target a (whose outDir b also writes) pulls b in.
    selected_outdirs = {config.out_dir_for(t) for t in selected}
    closure = _narrow_entities(
        [t for t in config.targets if config.out_dir_for(t) in selected_outdirs], args
    )
    added = [t.name for t in closure if t not in selected]
    if added:
        target_arg = getattr(args, "target", None)
        print(
            f"note: --target {target_arg!r} shares an outDir with "
            f"{', '.join(added)}; verifying the shared outDir as a unit.",
            file=sys.stderr,
        )

    strict = not getattr(args, "lax", False)
    providers, providers_ok = _config_providers(config)
    if not providers_ok:
        return 1
    flag_providers, flag_providers_ok = _providers_from_args(args)
    if not flag_providers_ok:
        return 1
    providers = [*providers, *flag_providers]

    # FR-023: see the matching comment in `_cmd_gen_config` — dependencies apply
    # at this rung too.
    collection = _resolve_metadata_location_or_print_error(
        config, project_root_for(config.metadata_dir())
    )
    if collection is None:
        return 1

    root, load_errors = _load_root_from_collection(
        collection, strict=strict, providers=providers, libraries=config.libraries
    )
    if root is None:
        print("error: failed to load metadata:", file=sys.stderr)
        for msg in load_errors:
            print(f"  {msg}", file=sys.stderr)
        if strict and any("ERR_UNKNOWN_ATTR" in m for m in load_errors):
            print(_strict_load_hint(), file=sys.stderr)
        return wrong

    selection = _selection_from_args(args)
    if _refuse_narrowing(args, selection, root, "metaobjects verify --codegen"):
        return 2
    for t in closure:
        imported_refusal = _refuse_imported_entities(t.written_entities, root, collection)
        if imported_refusal is not None:
            print(imported_refusal, file=sys.stderr)
            return 2
    narrowed = selection is not None or _parse_entities(getattr(args, "entities", None)) is not None

    template_root, templates_refusal = _template_root_for_config(args, config)
    if templates_refusal is not None:
        print(templates_refusal, file=sys.stderr)
        return 2

    # ADR-0064 section 4: locally, after the load, answer from the stored key and the
    # manifest when both prove nothing changed. CI and `--full` always render, and that full
    # render is the guard that catches anything the key missed. Neither `strict` nor the load
    # choice changes what is written, so the key is computed as `gen`'s default run.
    config_path = _find_config(args)
    identity = _skip_identity(args, config, config_path, strict=False, baseline="default")
    scope = _codegen_target_label(config, config_path)
    if _verify_may_answer(args, config, identity, root):
        print(f"metaobjects verify --codegen ({scope}): in sync (the model and every recorded file are unchanged "
              "since the last gen; pass --full to render and compare).")
        return 0
    # ADR-0058 Decision 3 — the loaded root's `naming` is THE strategy.
    column_naming = root.naming.columns

    # Map each unique real outDir to ONE temp slot name (shared real dir => shared slot).
    real_outdirs = sorted({config.out_dir_for(t) for t in closure})
    # Every configured outDir, run or not: one nested in a verified outDir is its own
    # target's, as gen's sweep treats it, so its files are never this outDir's extras.
    configured_outdirs = sorted({config.out_dir_for(t) for t in config.targets})

    def compare(naming: str) -> tuple[list[str], list[_DirReport]]:
        """Regenerate the closure with ``naming`` and diff it against every committed outDir.

        ``edited_extra`` is the subset of ``extra`` edited since ``gen`` wrote it. ``gen``
        deletes an untouched ``extra`` file and refuses an edited one
        (``codegen/orphan_sweep.py``), so the two need different remedies, unless every
        generator writing into the directory is declared ``handEdits: overwrite``
        (``overwrite_dir``), when ``gen`` deletes the edited one too. ``replaced`` is the
        subset of ``changed`` that was edited by hand and that ``gen`` replaces anyway,
        because its generator is declared ``handEdits: overwrite``."""
        # Rendered IN MEMORY (``sink``): nothing is written for the comparison, so a verify
        # run creates no temp tree and no scratch gen-state. The slots are virtual paths that
        # only key the rendered files; they are never created on disk.
        temp_root = _VIRTUAL_RENDER_ROOT
        declared_root = _VIRTUAL_RENDER_ROOT + "-declared"
        sink: dict[str, str] = {}
        declared_sink: dict[str, str] = {}
        temp_for = {
            real: _temp_slot_for(Path(temp_root), real, config.config_dir) for real in real_outdirs
        }
        remapped = [
            dataclasses.replace(t, out_dir=temp_for[config.out_dir_for(t)]) for t in closure
        ]
        # Each slot keys its files at the real outDir it stands in for, against the real
        # project, carrying what it does not render from the committed manifest (read only):
        # what a generator reading the run's output (docs-site) lists is then what gen listed.
        real_for = {str(Path(slot).resolve()): real for real, slot in temp_for.items()}

        def capture_for(slot: str) -> CaptureKeys:
            return CaptureKeys(real_for[slot], gen_state_dir_for(config.metadata_dir()))

        # The exact gen pipeline, rendered into the in-memory sink — verify rejects exactly
        # what gen rejects (incl. the cross-target duplicate-output-path guard).
        # gen_state_dir stays None: this render exists purely to diff, so recording a
        # manifest would mutate the user's project from a read-only drift check.
        # build_ctx from the SAME resolver `gen` uses — a verify that resolved the
        # template root differently would regenerate render-helper against another
        # directory and convict the committed output of being stale.
        targeted: set[str] = set()
        overwrite_paths: set[str] = set()
        regen = dict(
            select=collection.in_scope,
            imported=collection.imported,
            excluded_by_scope=collection.excluded_by_scope,
            in_ledger=collection.in_ledger,
            build_ctx=_build_context_for_project(template_root, config, collection, providers),
            # R31: the `names` generator's constants are strategy-dependent, so the regen
            # must use the strategy `gen` wrote with, or every constant reads as drift.
            column_naming=naming,
            project_root=str(project_root_for(config.metadata_dir())),
            capture_for=capture_for,
        )
        _written, errors = _run_gen_targets(
            config, remapped, root, selection=selection, targeted_out=targeted,
            overwrite_paths_out=overwrite_paths, sink=sink, **regen)
        # A narrowed run's paths get the content the whole declared list writes, which is
        # what `gen` committed: a second regen of the un-narrowed closure supplies it.
        declared_for: dict[str, str] = {}
        if narrowed and not errors:
            unnarrowed = [t for t in config.targets if config.out_dir_for(t) in temp_for]
            for real in temp_for:
                declared_for[real] = _temp_slot_for(Path(declared_root), real, config.config_dir)
                real_for[str(Path(declared_for[real]).resolve())] = real
            _written, errors = _run_gen_targets(
                config,
                [dataclasses.replace(t, out_dir=declared_for[config.out_dir_for(t)])
                 for t in unnarrowed],
                root, sink=declared_sink, **regen)
        if errors:
            return errors, []

        reports: list[_DirReport] = []
        for real_outdir in real_outdirs:
            tmp_slot = temp_for[real_outdir]
            if narrowed and tmp_slot not in targeted:
                continue
            nested = [
                o for o in configured_outdirs if o != real_outdir and Path(o).is_relative_to(real_outdir)
            ]
            inside = [o for o in nested if o in temp_for]
            expected = _memory_set(sink, Path(tmp_slot), [Path(temp_for[o]) for o in inside])
            committed = _relative_set(Path(real_outdir), [Path(o) for o in nested])
            if narrowed:
                declared = _memory_set(
                    declared_sink, Path(declared_for[real_outdir]),
                    [Path(declared_for[o]) for o in inside])
                expected = {k: declared[k] for k in expected if k in declared}

            differs = sorted(
                k for k in expected if k in committed and expected[k] != committed[k]
            )
            old_note = [k for k in differs if only_note_differs(committed[k], expected[k])]
            changed = [k for k in differs if k not in old_note]
            missing = sorted(k for k in expected if k not in committed)
            project_gen_state = gen_state_dir_for(config.metadata_dir())
            prefix = _out_prefix(real_outdir, project_root_for(config.metadata_dir()))
            if narrowed:
                extra: list[str] = []
            else:
                # Same jurisdiction rule as _diff_report — this rung inlines its diff to
                # report per-target, so the guard has to be inlined with it. Without it,
                # broadening the comparison past *.py convicts every stranger's file.
                #
                # PER-TARGET prefix, because that is the whole point on this rung: two
                # targets with different outDirs share one manifest, and the key that tells
                # their identically-named files apart is the one anchored on the project.
                is_ours = _is_ours_for(project_gen_state, prefix)
                extra = sorted(k for k in committed if k not in expected and is_ours(k))
            # The sweep's own test, on the same evidence: with no manifest nothing is
            # proven untouched, and every extra file reads as edited.
            edited_extra = [
                k for k in extra
                if not is_pristine_generated(
                    project_gen_state, os.path.join(prefix, k), committed[k], legacy_rel_path=k
                )
            ]

            replaced = [
                k for k in changed
                if os.path.join(tmp_slot, k) in overwrite_paths
                and not is_pristine_generated(
                    project_gen_state, os.path.join(prefix, k), committed[k], legacy_rel_path=k
                )
            ]

            names = "+".join(
                t.name for t in closure if config.out_dir_for(t) == real_outdir
            )
            reports.append(_DirReport(
                names, len(expected), changed, missing, extra, edited_extra, replaced,
                _overwrites_hand_edits(config, real_outdir),
                [os.path.join(prefix, k) for k in old_note],
            ))
        return [], reports

    errors, reports = compare(column_naming)
    if errors:
        for msg in errors:
            print(f"error: {msg}", file=sys.stderr)
        return 1 if any(isinstance(msg, _CouldNotRun) for msg in errors) else wrong

    failed = False
    regenerable = False
    edited_orphans: list[str] = []
    outdated: list[str] = []
    for rep in reports:
        outdated.extend(rep.outdated)
        if _report_clean(rep.changed, rep.missing, rep.extra):
            if not rep.outdated:
                other = args.metadata_dir is not None and Path(args.metadata_dir).resolve() != Path(config.metadata_dir()).resolve()
                tag = f" [{rep.names}] ({scope})" if other else f" [{rep.names}]"
                print(f"metaobjects verify{tag}: in sync ({rep.expected_count} file(s)).")
            continue
        failed = True
        print(
            f"error: [{rep.names}] generated code is out of sync with metadata.",
            file=sys.stderr,
        )
        for k in rep.changed:
            if k in rep.replaced:
                print(f"  drifted: {k} (edited by hand; its generator sets handEdits: overwrite, "
                      "so gen replaces it with fresh output)", file=sys.stderr)
            else:
                print(f"  drifted: {k}", file=sys.stderr)
        for k in rep.missing:
            print(f"  missing: {k}", file=sys.stderr)
        kept_orphans = [] if rep.overwrite_dir else rep.edited_extra
        for k in rep.extra:
            if k in kept_orphans:
                print(f"  extra:   {k} (no generator emits it any more, and it was edited by hand)",
                      file=sys.stderr)
            elif k in rep.edited_extra:
                print(f"  extra:   {k} (no generator emits it any more, and it was edited by hand; "
                      "handEdits is overwrite, so gen deletes it)", file=sys.stderr)
            else:
                print(f"  extra:   {k} (no generator emits it any more; gen deletes it)",
                      file=sys.stderr)
        edited_orphans.extend(kept_orphans)
        regenerable = regenerable or bool(
            rep.changed or rep.missing or len(rep.extra) > len(kept_orphans))
    if outdated:
        print(
            f"error: {len(outdated)} generated file(s) carry the note from an earlier version of "
            "MetaObjects. Nothing else in the generated code changed. Run 'metaobjects gen' once "
            "and commit:",
            file=sys.stderr,
        )
        for path in outdated:
            print(f"  {path}", file=sys.stderr)
    if not failed:
        return wrong if outdated else 0

    # The committed output may be right and this run's naming wrong: the naming reaches every
    # column and table name, so "regenerate" would commit names the database does not have.
    # When another naming reproduces the committed tree exactly, say that instead. The table
    # rule reaches codegen only through the root (`naming_rules_of`), so each probe sets the
    # candidate on the root and restores the loaded naming afterwards.
    used = root.naming
    for candidate in naming_candidates(used):
        root.naming = candidate
        try:
            other_errors, other_reports = compare(candidate.columns)
        finally:
            root.naming = used
        if not other_errors and all(
            _report_clean(rep.changed, rep.missing, rep.extra) for rep in other_reports
        ):
            print(naming_differs_message(candidate, used), file=sys.stderr)
            return wrong
    # The same question for the `wire` setting: it reaches the JSON every generated route
    # writes, so "regenerate" would change the contract existing clients read.
    used_wire = root.wire
    for wire_candidate in wire_candidates(used_wire):
        root.wire = wire_candidate
        try:
            other_errors, other_reports = compare(column_naming)
        finally:
            root.wire = used_wire
        if not other_errors and all(
            _report_clean(rep.changed, rep.missing, rep.extra) for rep in other_reports
        ):
            print(wire_differs_message(wire_candidate, used_wire), file=sys.stderr)
            return wrong
    if regenerable:
        print("regenerate (metaobjects gen) and commit the result.", file=sys.stderr)
    if edited_orphans:
        # `gen` refuses to delete these, so "regenerate" alone would loop.
        print(
            "For the extra file(s) edited by hand, `metaobjects gen` will NOT delete them: "
            "delete each one, or move your edits into a file of your own first.",
            file=sys.stderr,
        )
    return wrong

def naming_candidates(used: NamingRules) -> list[NamingRules]:
    """Every naming other than ``used``, in the order ``verify --codegen`` probes them (the C#
    port probes the same order): the used table rule first, so a different column rule alone
    is tried before a different table rule; within each, the used column rule first, then
    snake_case, literal, kebab-case, pascal, then every strategy the application registered,
    in registration order (ADR-0058 Amendment 1: the probe goes through the registry)."""
    tables = sorted(registered_table_naming_rules(), key=lambda t: t != used.tables)
    columns = sorted(registered_column_naming_strategies(), key=lambda c: c != used.columns)
    return [
        candidate
        for t in tables
        for c in columns
        if (candidate := NamingRules(columns=c, tables=t, collections=used.collections)) != used
    ]


def _report_clean(changed: list[str], missing: list[str], extra: list[str]) -> bool:
    """The drift verdict of one per-target report: nothing changed, nothing missing,
    nothing extra. It is asked twice — the first pass' per-target print and the naming
    probe — and the two spellings must mean the same thing."""
    return not changed and not missing and not extra


def _naming_block(naming: NamingRules) -> str:
    """A naming as the ``naming`` block that declares it."""
    return f'"naming": {{ "columns": "{naming.columns}", "tables": "{naming.tables}" }}'


def naming_differs_message(committed: NamingRules, used: NamingRules) -> str:
    """What ``verify --codegen`` says, in place of "regenerate", when the committed output was
    generated with ``committed`` and this run's loaded root resolved ``used`` (ADR-0058: the one
    project ``naming`` setting, read from ``.metaobjects/config.json``). The C# port prints the
    same text."""
    return (
        f"The committed output was generated with {_naming_block(committed)}; this run used "
        f"{_naming_block(used)} (.metaobjects/config.json; each rule defaults to snake_case). Do "
        f"not regenerate: that rewrites column or table names to ones the database does not have. "
        f"Declare {_naming_block(committed)} in .metaobjects/config.json, and gen and verify "
        f"--codegen both read it."
    )


def wire_differs_message(committed: WireFormat, used: WireFormat) -> str:
    """What ``verify --codegen`` says, in place of "regenerate", when the committed output was
    generated with the ``committed`` wire format and this run's loaded root resolved ``used``
    (ADR-0019 Amendment 2: the ``wire`` block of ``.metaobjects/config.json``)."""
    return (
        f"The committed output was generated with {wire_block(committed)}; this run used "
        f"{wire_block(used)} (the wire block of .metaobjects/config.json; each key defaults to "
        f"native). Do not regenerate: that changes the JSON the generated routes write "
        f"(decimals, durations, value-object null members) for clients already reading it. "
        f"Declare {wire_block(committed)} in .metaobjects/config.json, and gen and verify "
        f"--codegen both read it."
    )


#: The text-ref attrs a ``template.*`` node may carry. Each is resolved through
#: the filesystem provider and run through the render ``verify()`` gate. A prompt
#: / document uses ``@textRef``; an email uses subject / html / (optional) text
#: part-refs. We check whichever are declared (matching the render-helper gate).
_TEMPLATE_TEXT_REF_ATTRS = (
    tc.TEMPLATE_ATTR_TEXT_REF,
    tc.TEMPLATE_ATTR_SUBJECT_REF,
    tc.TEMPLATE_ATTR_HTML_BODY_REF,
    tc.TEMPLATE_ATTR_TEXT_BODY_REF,
)


def _attr_str_list(raw: object) -> list[str] | None:
    """Coerce a string-array attr (a list, or a single string) to ``list[str]``; ``None``
    when absent — the shape :func:`render.verify` expects for required_slots/required_tags."""
    if isinstance(raw, str):
        return [raw]
    if isinstance(raw, (list, tuple)):
        return [str(x) for x in raw]
    return None


def _verify_templates(args: argparse.Namespace) -> int:
    """``verify --templates`` — the template/prompt ``{{field}}`` ↔ payload drift gate.

    For each ``template.*`` node: resolve its ``@payloadRef`` to an
    ``object.value`` + derive its field tree (reusing the render-helper
    generator's derivation — nested ``@objectRef`` resolved by short-name,
    cycle-guarded), resolve each declared text-ref through a
    :class:`FilesystemProvider` rooted at ``--templates-root``, and run the render
    ``verify()`` engine ({{field}} ↔ payload-field drift). Any drift — an
    unresolvable ref or a non-warning ``verify`` error — is reported and fails
    (exit 1). Clean → 0. Reuses the render engine + field-tree walk; nothing is
    reimplemented here.
    """
    # ADR-0023 strict-by-default (#96) — same as --codegen: an undeclared @attr
    # fails verify unless --lax is passed.
    strict = not getattr(args, "lax", False)
    providers, providers_ok = _providers_from_args(args)
    if not providers_ok:
        return 1

    # The metadata and the template root come from the same metaobjects.config.yaml that
    # `gen` and `verify --codegen` read, when the run names no <metadata_dir>: a gate that
    # refused the project's own config made every adopter spell the paths a second time.
    config_path = _find_config(args) if args.metadata_dir is None else None
    if args.metadata_dir is None and config_path is None:
        print(
            "error: verify --templates needs the metadata: run it beside a "
            "metaobjects.config.yaml (or pass --config), or name <metadata_dir>.",
            file=sys.stderr,
        )
        return 2
    if config_path is not None:
        try:
            config = load_project_config(config_path)
        except ConfigError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
        template_root, templates_refusal = _template_root_for_config(args, config)
        if templates_refusal is not None:
            print(templates_refusal, file=sys.stderr)
            return 2
        config_providers, config_providers_ok = _config_providers(config)
        if not config_providers_ok:
            return 1
        collection = _resolve_metadata_location_or_print_error(
            config, project_root_for(config.metadata_dir())
        )
        if collection is None:
            return 1
        root, errors = _load_root_from_collection(
            collection, strict=strict, providers=[*config_providers, *providers],
            libraries=config.libraries,
        )
    else:
        template_root = getattr(args, "templates_root", None)
        if not template_root:
            print(
                "error: verify --templates requires --prompts (the on-disk "
                "template/prompt dir) when it is given <metadata_dir>.",
                file=sys.stderr,
            )
            return 2
        root, errors = _load_root(args.metadata_dir, strict=strict, providers=providers)
    if root is None:
        print("error: failed to load metadata:", file=sys.stderr)
        for msg in errors:
            print(f"  {msg}", file=sys.stderr)
        if strict and any("ERR_UNKNOWN_ATTR" in m for m in errors):
            print(_strict_load_hint(), file=sys.stderr)
        return 1

    provider = FilesystemProvider(template_root)
    # Toolcall templates have no renderable text body (the body IS the schema) —
    # skip them; there is no {{field}} drift to check.
    templates = [
        # ADR-0039 sanctioned own: top-level scan on the loader ROOT (never extended, own == effective)
        c
        for c in root.own_children()
        if c.type == TYPE_TEMPLATE and c.sub_type != tc.TEMPLATE_SUBTYPE_TOOLCALL
    ]

    if not templates:
        print("metaobjects verify --templates: no template.* nodes found.")
        return 0

    def _verify_body(tmpl: MetaData) -> tuple[int, int]:
        """One template's body against its payload: ``(drift errors, refs checked)``."""
        error_count = 0
        checked = 0
        payload_ref = tmpl.get_meta_attr(tc.TEMPLATE_ATTR_PAYLOAD_REF)  # ADR-0039: template attr resolves via extends (not origin; templates CAN extend)
        if not isinstance(payload_ref, str) or not payload_ref:
            print(f"error: [{tmpl.name}] missing @payloadRef.", file=sys.stderr)
            error_count += 1
            return error_count, checked
        vo = bound_payload_vo(tmpl, tc.TEMPLATE_ATTR_PAYLOAD_REF)
        if vo is None:
            print(
                f"error: [{tmpl.name}] @payloadRef '{payload_ref}' did not "
                "resolve to an object.value.",
                file=sys.stderr,
            )
            error_count += 1
            return error_count, checked

        fields: list[PayloadField] = _derive_payload_field_tree(root, vo, frozenset())

        refs = [
            val
            for a in _TEMPLATE_TEXT_REF_ATTRS
            # ADR-0039: template attr resolves via extends (not origin; templates CAN extend)
            if isinstance(val := tmpl.get_meta_attr(a), str) and val
        ]
        if not refs:
            print(
                f"error: [{tmpl.name}] declares no resolvable text-ref "
                "(@textRef / @subjectRef / @htmlBodyRef / @textBodyRef).",
                file=sys.stderr,
            )
            error_count += 1
            return error_count, checked

        # #193/#230: @requiredSlots/@requiredTags are a template.prompt concept — enforced ONLY on
        # the prompt path (the email/document output gate does not apply them per-part; the #193
        # cross-port consensus). A prompt whose body omits a required output tag →
        # ERR_OUTPUT_TAG_MISSING (drift, fails); an unused required slot → ERR_REQUIRED_SLOT_UNUSED
        # (warning). This brings Python to parity with TS/Java/C# (previously it enforced neither).
        is_prompt = tmpl.sub_type == tc.TEMPLATE_SUBTYPE_PROMPT
        # ADR-0039: resolving read — an inherited @requiredSlots/@requiredTags is honored.
        req_slots = _attr_str_list(tmpl.get_meta_attr(tc.TEMPLATE_ATTR_REQUIRED_SLOTS)) if is_prompt else None
        req_tags = _attr_str_list(tmpl.get_meta_attr(tc.TEMPLATE_ATTR_REQUIRED_TAGS)) if is_prompt else None

        for ref in refs:
            text = provider.resolve(ref)
            if text is None:
                print(
                    f"error: [{tmpl.name}] ref '{ref}' did not resolve under "
                    f"{template_root} (missing template).",
                    file=sys.stderr,
                )
                error_count += 1
                continue
            checked += 1
            for e in render_verify(
                text, fields, provider=provider,
                required_slots=req_slots, required_tags=req_tags,
                engine=template_engine_of(provider, ref),
            ):
                if e.code == ERR_REQUIRED_SLOT_UNUSED:
                    continue  # an unused required slot is a warning, not drift
                print(
                    f"error: [{tmpl.name}] ref '{ref}' — {e.code}: {e.path}",
                    file=sys.stderr,
                )
                error_count += 1
        return error_count, checked

    error_count = 0
    checked = 0
    for tmpl in sorted(templates, key=lambda c: c.name):
        # The reply (`@responseRef`): its field tree, and an xml prompt's tag contract against
        # it. Independent of the payload check, so it runs first.
        reply_error = False
        for finding in response_findings(root, tmpl):
            line = f"[{tmpl.name}] (reply) {finding.code}: {finding.path}"
            if finding.severity == SEVERITY_ERROR:
                print(f"error: {line}", file=sys.stderr)
                error_count += 1
                reply_error = True
            else:
                print(f"warning: {line}", file=sys.stderr)
        body_errors, body_checked = _verify_body(tmpl)
        error_count += body_errors
        checked += body_checked
        # As TypeScript counts: a template the body check did not engage with still counts
        # when its reply check raised an error.
        if body_checked == 0 and reply_error:
            checked += 1

    if error_count > 0:
        print(
            f"metaobjects verify --templates: {error_count} drift error(s).",
            file=sys.stderr,
        )
        return 1
    print(f"metaobjects verify --templates: {checked} template ref(s) clean.")
    return 0


def _verify_db(_args: argparse.Namespace) -> int:
    """``verify --db`` — REJECTED in the Python port (ADR-0021 D2).

    Schema drift is checked by the Node reference helper (ADR-0015), not this codegen CLI.
    """
    print(
        "error: verify --db is not supported in the Python port; schema verify "
        "is the reference migration helper's (`meta verify --db`, with `meta migrate`; "
        "a native tool is equally good, ADR-0015 Amendment 2).",
        file=sys.stderr,
    )
    return 2


#: Opt-out for the advisory field lint, beside ``--no-field-lint`` (Node `meta` parity).
FIELD_LINT_ENV = "META_NO_FIELD_LINT"


@dataclasses.dataclass(frozen=True)
class _VerifyModel:
    """The metadata ``verify`` was pointed at, loaded once for every pass that reads it."""

    root: MetaData
    #: The project's OWN files — a dependency artifact is not the adopter's to edit.
    own_files: list[Path]
    #: Every file that loaded, dependency artifacts included. The denominator's provenance.
    loaded_files: int
    #: ``None`` for an explicit ``<metadata_dir>``, which never resolves one.
    collection: Collection | None


def _load_verify_model(
    args: argparse.Namespace, failure: "list[str] | None" = None
) -> "_VerifyModel | None":
    """Load the metadata ``verify`` was pointed at, for the passes that read the model.

    Returns ``None`` when there is nothing to read: the metadata could not be located or
    did not load. Why not is appended to ``failure`` as the lines to print, in the form the
    gate that normally meets that failure prints it. A gate that ran may have printed the
    same lines already, or NOT: ``--codegen`` with no generators selected returns before it
    loads anything, and then this load is the only one in the command. The caller decides
    (:func:`_report_unloaded_model`); this function only says what went wrong.

    Loads STRICT unless ``--lax``, as every other gate of this command does (ADR-0023), so a
    mistyped attribute on a requirement is refused here and never read as "no such claim".
    The field lint reads the same load, so it says nothing about a model the load refuses:
    that model already fails the command.
    """
    from metaobjects.loader.sources import DirectorySource

    strict = not getattr(args, "lax", False)

    def unread(*lines: str) -> "_VerifyModel | None":
        """Nothing to read: record why, and hand back the ``None`` the caller returns."""
        if failure is not None:
            failure.extend(lines)
        return None

    try:
        providers, provider_errors = _resolve_providers(getattr(args, "provider", None))
        if args.metadata_dir is not None:
            if provider_errors:
                return unread("error: invalid --provider:", *(f"  {m}" for m in provider_errors))
            root, errors = _load_root(args.metadata_dir, strict=strict, providers=providers)
            if root is None:
                args.model_refused = True
                return unread(*_load_failure_lines(errors, strict))
            files = [source.path for source in DirectorySource(args.metadata_dir).expand()]
            collection = None
            loaded_files = len(files)
        else:
            config_path = _find_config(args)
            config = load_project_config(config_path) if config_path is not None else None
            libraries: "list[str] | None" = None
            if config is not None:
                # Merge, never overwrite: the project's providers AND --provider both apply.
                flag_provider_errors = provider_errors
                config_providers, config_provider_errors = _resolve_config_providers(config)
                if config_provider_errors:
                    return unread(
                        "error: invalid provider in config:",
                        *(f"  {m}" for m in config_provider_errors),
                    )
                if flag_provider_errors:
                    return unread("error: invalid --provider:", *(f"  {m}" for m in flag_provider_errors))
                providers = [*config_providers, *providers]
                libraries = config.libraries
                start = project_root_for(config.metadata_dir())
            else:
                if provider_errors:
                    return unread("error: invalid --provider:", *(f"  {m}" for m in provider_errors))
                start = Path.cwd()
            try:
                collection = resolve_metadata_location(config=config, root=start)
            except ParseError as exc:
                return unread(f"error: could not resolve metadata location: {exc}")
            root, errors = _load_root_from_collection(
                collection, strict=strict, providers=providers, libraries=libraries
            )
            if root is None:
                args.model_refused = True
                return unread(*_load_failure_lines(errors, strict))
            files = list(collection.own_files)
            loaded_files = len(collection.files)
    except ConfigError as exc:
        return unread(f"error: {exc}")
    except ParseError as exc:
        args.model_refused = True
        return unread(*_load_failure_lines([f"{exc.code}: {exc}"], strict))
    except OSError as exc:
        return unread(*_load_failure_lines([str(exc)], strict))
    # Only the failures the loader and the config readers RAISE for input that cannot be
    # read are caught above. Anything else is a bug, and it must not read as "no
    # requirements declared": this result feeds a build gate, which a swallowed exception
    # would turn off with exit 0.
    return _VerifyModel(root=root, own_files=files, loaded_files=loaded_files, collection=collection)


class _RecordedStderr:
    """``sys.stderr`` for the gates ``verify`` was asked to run, remembering each line they
    wrote, so a load failure one of them already reported is not printed a second time.

    Asking what was PRINTED, and not which gate returned non-zero or reached its load, is
    deliberate: it cannot be wrong in the direction that matters. A gate that changes its
    wording costs a repeated message. Nothing can make a failure nobody printed look reported.
    """

    def __init__(self, inner: Any) -> None:
        self._inner = inner
        self._parts: list[str] = []

    def write(self, text: str) -> int:
        self._parts.append(text)
        return int(self._inner.write(text))

    def flush(self) -> None:
        self._inner.flush()

    def lines(self) -> set[str]:
        return set("".join(self._parts).splitlines())

    def __getattr__(self, name: str) -> Any:
        return getattr(self._inner, name)


def _report_unloaded_model(failure: list[str], printed: set[str]) -> int:
    """The metadata did not load, so ``verify`` fails: an unloadable model is not a model with
    no ``requirement.*`` node. Prints why, once: skipped when a gate that ran already printed
    every one of these lines. Always returns 1."""
    # A loader message can span lines (a YAML parse error does); compare what a terminal shows.
    if not all(line in printed for line in "\n".join(failure).splitlines()):
        for line in failure:
            print(line, file=sys.stderr)
    return 1


DEFAULT_ADVISORY_LIMIT = 20
ADVISORY_LIMIT_ALL = "all"


def _parse_advisory_limit(raw: str | None) -> int | None:
    if raw is None:
        return DEFAULT_ADVISORY_LIMIT
    if raw == ADVISORY_LIMIT_ALL:
        return None
    if not re.fullmatch(r"[0-9]+", raw) or int(raw) == 0:
        raise ValueError(f"invalid --limit '{raw}'; expected a positive integer or '{ADVISORY_LIMIT_ALL}'")
    return int(raw)


def _print_capped_advisories(lines: list[str], limit: int | None) -> None:
    shown = lines if limit is None else lines[:limit]
    for line in shown:
        print(line, file=sys.stderr)
    withheld = len(lines) - len(shown)
    if withheld > 0:
        print(f"  …and {withheld} more. Raise the cap with --limit <n>, or --limit {ADVISORY_LIMIT_ALL}.", file=sys.stderr)


def _format_model_rule_diagnostic(d: Diagnostic) -> str:
    msg = d.message.replace(" (or run `meta upgrade --apply`)", " in the model file and re-run `metaobjects verify`")
    return f"  {d.code}{'' if d.path is None else f' [{d.path}]'}: {msg}"


def _codegen_target_label(config: ProjectConfig, config_path: Path | None) -> str:
    cwd = Path.cwd().resolve()
    rel = lambda p: str(p.resolve().relative_to(cwd)) if p.resolve().is_relative_to(cwd) else str(p.resolve())
    meta_label = rel(Path(config.metadata_dir()))
    return f"{rel(config_path)}, {meta_label}" if config_path is not None else meta_label


def _run_field_lint_advisory(args: argparse.Namespace, model: "_VerifyModel | None") -> None:
    """The field AUTHORING lint (see :mod:`metaobjects.field_lint`) — runs on every
    ``verify``, whichever gates were selected. Warnings ONLY: it prints to stderr and
    never changes the exit code. Muted by ``--no-field-lint`` or ``META_NO_FIELD_LINT=1``.
    """
    if getattr(args, "no_field_lint", False) or os.environ.get(FIELD_LINT_ENV) == "1":
        return
    if model is None:
        return
    try:
        findings = [*lint_reference_fields(model.root), *lint_duplicate_fields(model.own_files)]
    except Exception:  # noqa: BLE001 — an advisory scan never breaks verify
        return
    if not findings:
        return
    print(
        f"metaobjects verify — fields: {len(findings)} authoring warning(s) "
        "(advisory — does not fail the build):",
        file=sys.stderr,
    )
    _print_capped_advisories(
        [f"  {finding.code} [{finding.path}]: {finding.message}" for finding in findings],
        getattr(args, "_advisory_limit", DEFAULT_ADVISORY_LIMIT),
    )


def _run_renames_advisory(
    model: "_VerifyModel | None",
    limit: int | None = DEFAULT_ADVISORY_LIMIT,
) -> None:
    """What a rename in the model leaves for a person to do (ADR-0076, see
    :mod:`metaobjects.renames_check`) — runs on every ``verify``. Warnings ONLY: it prints to
    stderr and never changes the exit code.
    """
    if model is None:
        return
    findings = check_renames(model.root, rules_settings_of(model.root))
    if not findings:
        return
    print(
        f"metaobjects verify — renames: {len(findings)} finding(s) "
        "(advisory — does not fail the build):",
        file=sys.stderr,
    )
    _print_capped_advisories(
        [_format_requirement_diagnostic(finding) for finding in findings],
        limit,
    )


#: Registry ids of the generators that mount REST routes (ADR-0066 Amendment 1 §1).
_GUARDED_ROUTE_GENERATORS: frozenset[str] = frozenset({"routes", "service-routes"})

#: Advisory code emitted by ``verify`` when routes are wired and ``api.guard`` is absent.
WARN_ROUTES_UNGUARDED = "WARN_ROUTES_UNGUARDED"


def _route_generator_wired(args: argparse.Namespace) -> bool:
    """Whether this run's generator list includes ``routes`` or ``service-routes``: the
    ``--generators`` narrowing when given, else any target of ``metaobjects.config.yaml``."""
    selection = _selection_from_args(args)
    if selection is not None:
        return any(g in _GUARDED_ROUTE_GENERATORS for g in selection)
    config_path = _find_config(args)
    if config_path is None:
        return False
    try:
        config = load_project_config(config_path)
    except ConfigError:
        return False
    return any(g in _GUARDED_ROUTE_GENERATORS for t in config.targets for g in (t.generators or []))


def _run_routes_unguarded_advisory(args: argparse.Namespace, model: "_VerifyModel | None") -> None:
    """``WARN_ROUTES_UNGUARDED``: ONE advisory line on stderr when a ``routes`` or
    ``service-routes`` generator is wired and ``api.guard`` is absent in
    ``.metaobjects/config.json``. Silent when ``api.guard`` is explicitly ``"required"`` or
    ``"open"``. Advisory only: never changes the exit code (ADR-0066 Amendment 1 §1)."""
    if model is None or model.root.api.guard is not None:
        return
    if not _route_generator_wired(args):
        return
    print(
        f"metaobjects verify — {WARN_ROUTES_UNGUARDED} (advisory — does not fail the build): "
        "generated routes are unauthenticated because api.guard is not set. "
        'Set "api": {"guard": "required"} in .metaobjects/config.json (and wire "service") '
        'to guard every route, or set "api": {"guard": "open"} to silence this warning.',
        file=sys.stderr,
    )


#: Raises ``WARN_REQUIREMENT_NOTHING_IMPLEMENTS`` to an error, beside ``--require-implementers``
#: (Node `meta` parity, ADR-0057).
REQUIRE_IMPLEMENTERS_ENV = "META_REQUIRE_IMPLEMENTERS"

#: Raises ``WARN_REQUIREMENT_LIVE_NOT_VERIFIED`` to an error, beside ``--require-verified``
#: (ADR-0057 Amendment 2).
REQUIRE_VERIFIED_ENV = "META_REQUIRE_VERIFIED"


def _format_requirement_diagnostic(d: Diagnostic) -> str:
    return f"  {d.code}{'' if d.path is None else f' [{d.path}]'}: {d.message}"


def _verify_requirements(args: argparse.Namespace, model: "_VerifyModel | None") -> int:
    """The requirement (capability) gate (see :mod:`metaobjects.requirement_check`) — runs
    on EVERY ``verify``, with no subverb to select it: ``requirement.*`` nodes are metadata,
    so a model declaring none is not in drift (it gets at most the absent-ledger advisory).

    Prints the summary line on every run that has a requirement, clean or not (a gate that
    says nothing when it passes cannot be told apart from one that checked nothing), then
    every finding, uncapped. Returns 1 when any finding is an error. Returns 0 and prints
    nothing when the metadata did not load (``model`` is ``None``): that is reported, and
    fails the command, in :func:`_cmd_verify`, and a load that failed is not retried here.
    """
    if model is None:
        return 0
    collection = model.collection
    result_files = list(getattr(args, "requirement_results", None) or ())
    test_results: dict[str, str] | None = None
    if result_files:
        try:
            test_results = read_junit_results(result_files)
        except RequirementResultsError as exc:
            print(f"metaobjects verify — requirements: {exc}", file=sys.stderr)
            return 1

    rules_settings = rules_settings_of(model.root)
    require_verified = (
        bool(getattr(args, "require_verified", False))
        or os.environ.get(REQUIRE_VERIFIED_ENV) == "1"
        or rules_settings.requirements_verified == "required"
    )
    scan = scan_requirements(
        model.root,
        coverable=collection.in_scope if collection is not None else None,
        in_ledger=collection.in_ledger if collection is not None else None,
        imported=collection.imported if collection is not None else None,
        require_implementers=bool(getattr(args, "require_implementers", False))
        or os.environ.get(REQUIRE_IMPLEMENTERS_ENV) == "1",
        **scan_settings_of(rules_settings),
        test_results=test_results,
        require_verified=require_verified,
    )
    summary = summarise_requirements(model.root, scan)
    limit = getattr(args, "_advisory_limit", DEFAULT_ADVISORY_LIMIT)
    # No requirement, so no summary line; a finding about an ABSENT ledger is still reported,
    # and an error among them (a listed package that is not loaded) still fails.
    if summary is not None:
        dependency_count = len(collection.dependencies) if collection is not None else 0
        print(
            format_requirement_summary(
                "metaobjects verify — requirements:",
                summary,
                model.loaded_files,
                dependency_count,
            ),
            file=sys.stderr,
        )
        if summary.undecided > 0:
            print(
                f"metaobjects verify — requirements: {summary.undecided} recorded gap(s) with no @disposition. "
                "These are known problems nobody has ruled on — set 'accepted' or 'deferred' to close the question.",
                file=sys.stderr,
            )

    diagnostics = check_requirements(model.root, scan)
    errors = [d for d in diagnostics if d.severity == SEVERITY_ERROR]
    warnings = [d for d in diagnostics if d.severity != SEVERITY_ERROR]
    for d in errors:
        print(_format_requirement_diagnostic(d), file=sys.stderr)
    _print_capped_advisories([_format_requirement_diagnostic(d) for d in warnings], limit)
    if errors:
        print(f"metaobjects verify — requirements: {len(errors)} error(s).", file=sys.stderr)
        return _wrong_exit(args)
    return 0


def _verify_rules(args: argparse.Namespace, model: "_VerifyModel | None") -> int:
    """The business-rules gate (ADR-0066, see :mod:`metaobjects.rules_check`) — runs on EVERY
    ``verify``, with no subverb to select it: operations and lifecycles are metadata, so a
    model declaring none is silent, not in drift (no line, no finding, exit unchanged).

    Otherwise prints the summary line, then every finding (uncapped), and returns 1 when any
    finding is an error. Returns 0 and prints nothing when the metadata did not load
    (``model`` is ``None``): that is reported, and fails the command, in :func:`_cmd_verify`.
    """
    if model is None:
        return 0
    result = check_rules(model.root, rules_settings_of(model.root))
    if result.summary is None:
        return 0
    s = result.summary
    print(
        f"metaobjects verify — rules: {s.operations} operation(s), {s.lifecycles} lifecycle(s) "
        f"with {s.transitions} transition(s).",
        file=sys.stderr,
    )
    errors = [d for d in result.diagnostics if d.severity == SEVERITY_ERROR]
    warnings = [d for d in result.diagnostics if d.severity != SEVERITY_ERROR]
    for d in errors:
        print(_format_requirement_diagnostic(d), file=sys.stderr)
    _print_capped_advisories(
        [_format_requirement_diagnostic(d) for d in warnings],
        getattr(args, "_advisory_limit", DEFAULT_ADVISORY_LIMIT),
    )
    if errors:
        print(f"metaobjects verify — rules: {len(errors)} error(s).", file=sys.stderr)
        return _wrong_exit(args)
    return 0


def _verify_model_rules(model: "_VerifyModel | None", wrong_exit: int = 1, limit: int | None = DEFAULT_ADVISORY_LIMIT) -> int:
    """The model-rules gate (round 2 call 16(a), see :mod:`metaobjects.model_rules`) — runs on
    EVERY ``verify``, with no subverb: each whole-model rule a provider registered (the bundled
    systems provider registers three, ADR-0070 Amendment 5) runs once over the loaded model.

    Prints the summary line whenever a rule is registered, then errors and advice; a load with no
    registered rule prints nothing. Returns 1 when any finding is an error. Returns 0 and prints
    nothing when the metadata did not load (``model`` is ``None``): that is reported, and fails
    the command, in :func:`_cmd_verify`. This port reads no deploy settings (ADR-0070), so a rule sees none.
    """
    if model is None:
        return 0
    result = check_model_rules(model.root)
    if result.summary is None:
        return 0
    s = result.summary
    print(
        f"metaobjects verify — model rules: {s.rules} rule(s) from {s.providers} provider(s).",
        file=sys.stderr,
    )
    errors = [d for d in result.diagnostics if d.severity == SEVERITY_ERROR]
    warnings = [d for d in result.diagnostics if d.severity != SEVERITY_ERROR]
    for d in errors:
        print(_format_model_rule_diagnostic(d), file=sys.stderr)
    _print_capped_advisories([_format_model_rule_diagnostic(d) for d in warnings], limit)
    if errors:
        print(f"metaobjects verify — model rules: {len(errors)} error(s).", file=sys.stderr)
        return wrong_exit
    return 0


def _deps_project_root(args: argparse.Namespace) -> Path:
    """The project whose ``.metaobjects/config.json`` declares the dependencies: the one holding
    the metadata the run names (``<metadata_dir>``, else the config's ``metadata``), else the
    nearest project at or above the working directory. The same root ``_load_verify_model``
    reads the lock from."""
    metadata_dir = getattr(args, "metadata_dir", None)
    if metadata_dir:
        return project_root_for(metadata_dir)
    config_path = _find_config(args)
    if config_path is not None:
        try:
            return project_root_for(load_project_config(config_path).metadata_dir())
        except ConfigError:
            pass
    return find_project_dir(Path.cwd()) or Path.cwd().resolve()


def _run_deps_check(root: Path, command: str, *, prove_load: bool) -> int:
    """The check both ``deps check`` and ``verify --deps`` run: 0 current, 1 drifted or
    unresolved (``ERR_DEPENDENCY_UPSTREAM_DRIFT``), 2 when the config or lock cannot be read."""
    try:
        neutral = read_neutral_config(root)
        specs = neutral.dependencies if neutral is not None else []
        lock = read_lock(root)
    except ParseError as exc:
        print(f"{command}: {exc.code}: {exc}", file=sys.stderr)
        return 2
    if not specs:
        print(f"{command}: no dependencies declared — nothing to check.")
        return 0

    results = check_dependencies(root, specs, lock)
    failing = [r for r in results if r.status != "current"]
    for r in results:
        print(format_check_line(r), file=sys.stderr if r.status != "current" else sys.stdout)
    if failing:
        print(summary_line(command, len(failing), len(results)), file=sys.stderr)
        return 1
    if prove_load:
        # Matching hashes only prove the snapshot is the locked one, not that it still loads.
        failure = prove_locked_set_loads(root, specs)
        if failure is not None:
            print(f"{command}: the locked dependency set does not load: {failure}", file=sys.stderr)
            return 1
    if command == "metaobjects verify --deps":
        print("verify --deps: every dependency's installed artifact matches the lock.")
    return 0


def _verify_deps(args: argparse.Namespace) -> int:
    return _run_deps_check(_deps_project_root(args), "metaobjects verify --deps", prove_load=False)


def _cmd_deps(args: argparse.Namespace) -> int:
    root = find_project_dir(Path.cwd()) or Path.cwd().resolve()
    return _run_deps_check(root, "metaobjects deps check", prove_load=True)


def _cmd_verify(args: argparse.Namespace) -> int:
    """Subverb dispatch (ADR-0021 D2). Run each requested mode; aggregate exit =
    max (non-zero if ANY mode drifts). Bare ``verify`` (no subverb) runs the
    cross-port default gate set, ``--codegen`` + ``--templates`` (the requirement
    ledger runs on every verify) + a one-line note advertising the subverbs.
    ``--templates`` is skipped with a note when the run names no config and no
    ``--prompts`` root, since there is then no template directory to resolve.
    """
    naming_refusal = _refuse_column_naming_flag(args)
    if naming_refusal is not None:
        print(naming_refusal, file=sys.stderr)
        return 2
    if args.detailed_exitcode and not args.codegen:
        print(
            "metaobjects verify: --detailed-exitcode only applies to the codegen gate. Run: "
            "metaobjects verify --codegen --detailed-exitcode",
            file=sys.stderr,
        )
        return 2
    try:
        advisory_limit = _parse_advisory_limit(getattr(args, "limit", None))
    except ValueError as exc:
        print(f"metaobjects verify: {exc}", file=sys.stderr)
        return 2
    args._advisory_limit = advisory_limit
    if not args.detailed_exitcode:  # its reader wants findings, not advice
        _warn_if_agent_context_stale()

    run_db = args.db is not None
    run_templates = bool(args.templates)
    run_codegen = bool(args.codegen)
    run_deps = bool(args.deps)
    any_explicit = run_db or run_templates or run_codegen or run_deps

    if not any_explicit:
        print(
            "metaobjects verify — running --codegen --templates (default). Explicit "
            "subverbs: --codegen (codegen drift), --templates (template/prompt "
            "drift), --deps (dependency drift), --db (schema drift — not supported in Python).",
            file=sys.stderr,
        )
        run_codegen = True
        if args.metadata_dir is None:
            has_template_root = _find_config(args) is not None
        else:
            has_template_root = bool(getattr(args, "templates_root", None))
        if not has_template_root:
            if args.metadata_dir is not None:
                print(
                    f"metaobjects verify — template gate skipped: checking '{args.metadata_dir}' "
                    "with no --prompts directory, so there is no template root to resolve against.",
                    file=sys.stderr,
                )
            else:
                print(
                    "metaobjects verify — template gate skipped: no metaobjects.config.yaml "
                    "and no --prompts directory, so there is no template root to resolve against.",
                    file=sys.stderr,
                )
        else:
            run_templates = True

    exit_code = 0
    gates_stderr = _RecordedStderr(sys.stderr)
    with contextlib.redirect_stderr(gates_stderr):
        if run_db:
            exit_code = max(exit_code, _verify_db(args))
        if run_codegen:
            exit_code = max(exit_code, _verify_codegen(args))
        if run_templates:
            exit_code = max(exit_code, _verify_templates(args))
        if run_deps:
            exit_code = max(exit_code, _verify_deps(args))
    # One load for both passes that read the model. The requirement gate runs on EVERY verify.
    load_failure: list[str] = []
    model = _load_verify_model(args, load_failure)
    if model is None:
        unloaded = _report_unloaded_model(load_failure, gates_stderr.lines())
        if getattr(args, "model_refused", False):
            unloaded = _wrong_exit(args)
        exit_code = max(exit_code, unloaded)
    exit_code = max(exit_code, _verify_requirements(args, model))
    # ADR-0066: the business-rules gate, also on every verify and also opt-in by declaration.
    exit_code = max(exit_code, _verify_rules(args, model))
    # Round 2 call 16(a): the whole-model rules providers register, also on every verify.
    exit_code = max(exit_code, _verify_model_rules(model, _wrong_exit(args), limit=advisory_limit))
    _run_field_lint_advisory(args, model)
    _run_renames_advisory(model, limit=advisory_limit)
    if exit_code != 2:  # 2 is a refused invocation: its own message is the whole answer
        _run_routes_unguarded_advisory(args, model)
    return exit_code


def _cmd_agent_docs(args: argparse.Namespace) -> int:
    """``agent-docs`` — write the shipped agent files for a stack (no Node)."""
    from metaobjects.agent_context.agent_docs import run_agent_docs
    from metaobjects.agent_context.shipped import ShippedContextError

    out = Path(args.out) if args.out is not None else Path.cwd()
    servers = args.server or []
    if args.end_of_turn_check == "on" and servers and "python" not in servers:
        print(
            "metaobjects agent-docs: --end-of-turn-check here checks a Python project. For "
            "another language, run that language's own agent-docs command.",
            file=sys.stderr,
        )
        return 2
    try:
        created, notes = run_agent_docs(
            servers=args.server or [],
            clients=args.client or [],
            out=out,
            wire_root=not args.no_wire_root,
        )
    except (ShippedContextError, ParseError) as err:
        print(f"metaobjects agent-docs: {err}", file=sys.stderr)
        return 2
    print(
        f"Wrote the MetaObjects agent context ({len(created)} files changed): "
        ".metaobjects/AGENTS.md + the metaobjects-* skills."
    )
    for note in notes:
        print(f"  {note}")
    print("Re-run agent-docs to update; --no-wire-root skips the root AGENTS.md/CLAUDE.md @import.")
    if args.end_of_turn_check is None:
        return 0
    return switch_end_of_turn_check(out, args.end_of_turn_check)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="metaobjects",
        description=(
            "MetaObjects Python codegen CLI. Generate idiomatic Python from "
            "metadata and verify it has not drifted. The reference "
            "migration helper is the Node `meta` CLI (`meta migrate`, one option; a "
            "native tool is equally good, ADR-0015) — there is no `migrate` "
            "subcommand here."
        ),
        epilog="--version, -v, -V  print the version and exit",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    gen = sub.add_parser(
        "gen",
        help=(
            "run the generator list in metaobjects.config.yaml: each target's generators, "
            "into its outDir"
        ),
    )
    # metadata_dir / --out are the 1.0 form. They are accepted so a 1.0 invocation gets the
    # line that says where they went (the config's `metadata` and each target's `outDir`)
    # instead of argparse's "unrecognized arguments".
    gen.add_argument(
        "metadata_dir",
        nargs="?",
        default=None,
        help="not read since 1.1.0: set `metadata` in metaobjects.config.yaml",
    )
    gen.add_argument(
        "--out", default=None,
        help="not read since 1.1.0: each target's `outDir` in metaobjects.config.yaml",
    )
    gen.add_argument(
        "--column-naming",
        dest="column_naming",
        choices=COLUMN_NAMING_STRATEGIES,
        default=None,
        # Still PARSED so passing it gets the refusal message, but hidden from --help: a
        # removed flag advertised in the usage text reads as a supported one.
        help=argparse.SUPPRESS,
    )
    gen.add_argument(
        "--generators",
        default=None,
        help=(
            "narrow the run to these declared entries (comma-separated stable names, or an "
            "owned entry as written in the config). Never adds a generator the config does "
            "not declare; naming one is refused."
        ),
    )
    gen.add_argument(
        "--list",
        action="store_true",
        help="list registered generators (stable name + description) and exit",
    )
    gen.add_argument(
        "--force",
        action="store_true",
        help=(
            "regenerate even when the model and every generator identity match the last "
            "successful run (without it, an unchanged project skips rendering; ADR-0064)."
        ),
    )
    gen.add_argument(
        "--baseline",
        choices=("default", "adopt"),
        default="default",
        help=(
            "first-time-on-existing-file behaviour. 'default' refuses a file that cannot "
            "be proved to be generated output; 'adopt' records the files you have as the "
            "baseline and writes NOTHING — the one run a project with no committed "
            ".gen-state/.hashes/ can perform, since nothing writes a manifest until a "
            "gen succeeds. Adopting DECLARES those files to be generated output: the next "
            "gen regenerates over them, so commit before you run it."
        ),
    )
    gen.add_argument(
        "--template-spec",
        dest="template_spec",
        default=None,
        help=(
            "not read since 1.1.0: declare a template-spec on the target it writes into, "
            "as `templateSpec: <path>` in metaobjects.config.yaml"
        ),
    )
    gen.add_argument(
        "--strict",
        action="store_true",
        help=(
            "strict-attr load, the one `verify` uses (ADR-0023): an undeclared attribute is "
            "an error and nothing is written. Without it gen loads leniently and warns."
        ),
    )
    gen.add_argument(
        "--templates",
        default=None,
        help=(
            "on-disk root that template refs resolve under — used by a target's "
            "declared templateSpec AND by the render-helper generator's drift gate "
            "(default: prompts/ when it exists, else templates/)"
        ),
    )
    gen.add_argument(
        "--package",
        default=None,
        help="(reserved) package hint; Python derives package from metadata",
    )
    gen.add_argument(
        "--entities",
        default=None,
        help=(
            "comma-separated entity NAMES to emit (allowlist). The whole model is "
            "still loaded so `extends` bases and @objectRef VOs resolve; only the "
            "named entities are written. Omit to emit every entity."
        ),
    )
    gen.add_argument(
        "--provider",
        action="append",
        metavar="module:symbol",
        help=(
            "load a consumer metadata Provider as 'module:symbol' (repeatable) — the "
            "Python parity of TS metaobjects.config.ts providers, so a custom subtype "
            "resolves through the standalone CLI (#158)"
        ),
    )
    gen.add_argument(
        "--config",
        default=None,
        help=(
            "path to the metaobjects.config.yaml that declares the generator list "
            "(default: ./metaobjects.config.yaml in cwd)"
        ),
    )
    gen.add_argument(
        "--target",
        default=None,
        help="run only this named target from the config (default: every target)",
    )
    gen.set_defaults(func=_cmd_gen)

    verify = sub.add_parser(
        "verify",
        help=(
            "drift gate — explicit subverbs --codegen / --templates / --deps / --db "
            "(ADR-0021 D2); bare verify runs --codegen and --templates"
        ),
    )
    verify.add_argument(
        "metadata_dir",
        nargs="?",
        default=None,
        help=(
            "directory of metadata JSON/YAML files for --templates when there is no "
            "metaobjects.config.yaml (with one, its `metadata` is read). Not read "
            "since 1.1.0 by --codegen, which always runs config mode: set `metadata` "
            "in metaobjects.config.yaml instead."
        ),
    )
    verify.add_argument(
        "--codegen",
        action="store_true",
        help=(
            "codegen drift: regenerate to a temp dir + diff vs --out (default); generated "
            "Python that does not compile fails"
        ),
    )
    verify.add_argument(
        "--column-naming",
        dest="column_naming",
        choices=COLUMN_NAMING_STRATEGIES,
        default=None,
        # Still PARSED so passing it gets the refusal message, but hidden from --help: a
        # removed flag advertised in the usage text reads as a supported one.
        help=argparse.SUPPRESS,
    )
    verify.add_argument(
        "--detailed-exitcode",
        action="store_true",
        help=(
            "with --codegen: exit 3 when the model or the generated code is wrong (a model that "
            "does not load included); 1 and 2 then mean the check could not run. Without it, "
            "both exit 1"
        ),
    )
    verify.add_argument(
        "--templates",
        action="store_true",
        help=(
            "template drift: each template.* node's {{field}} ↔ payload-VO "
            "field tree (render verify); reads `metadata` and `templates` from "
            "metaobjects.config.yaml, or takes <metadata_dir> with --prompts. Alone it "
            "checks prompt templates only and neither compares nor compiles generated code; "
            "every mode that includes --codegen compiles it"
        ),
    )
    verify.add_argument(
        "--deps",
        action="store_true",
        help=(
            "dependency drift (FR-023): re-resolve each declared dependency's `path` and "
            "compare its artifact's hash with .metaobjects/deps.lock.json. Opt-in, never part "
            "of bare verify: it needs the publisher's directory reachable"
        ),
    )
    verify.add_argument(
        "--db",
        default=None,
        metavar="URL",
        help="schema drift — NOT supported in the Python port (exit 2)",
    )
    verify.add_argument(
        "--out",
        default=None,
        help="not read since 1.1.0: each target's `outDir` in metaobjects.config.yaml",
    )
    # F101 — the prompt directory is spelled three ways across the ports: `--prompts <dir>`
    # (Node `meta`, the reference), `--templates <root>` (dotnet meta, inline on the subverb)
    # and `--templates-root` here. `--prompts` is the converged spelling, adopted from the
    # reference port because it does not overload the subverb's own name. `--templates-root`
    # keeps working — the 1.0 CLI surface is frozen, so this is additive; the old spelling is
    # deprecated in 1.1 and stays until a major. argparse's FIRST option string is the one
    # help prints, so the converged name leads.
    verify.add_argument(
        "--prompts",
        "--templates-root",
        dest="templates_root",
        default=None,
        help=(
            "on-disk template/prompt dir the --templates gate resolves refs against "
            "(--templates-root is the deprecated alias)"
        ),
    )
    verify.add_argument(
        "--entities",
        default=None,
        help="comma-separated entity allowlist for --codegen drift (match `gen --entities`)",
    )
    verify.add_argument(
        "--no-field-lint",
        action="store_true",
        help=(
            "suppress the advisory field AUTHORING lint (a reference identity over a "
            "missing field; a duplicate field name) — never a gate, it cannot fail the "
            "build. META_NO_FIELD_LINT=1 does the same."
        ),
    )
    verify.add_argument(
        "--require-implementers",
        action="store_true",
        help=(
            "raise WARN_REQUIREMENT_NOTHING_IMPLEMENTS (a live functional requirement whose "
            "subtree has no typed link) from a warning to an error. "
            "META_REQUIRE_IMPLEMENTERS=1 does the same."
        ),
    )
    verify.add_argument(
        "--requirement-results",
        action="append",
        metavar="FILE",
        help=(
            "JUnit XML test results file to check against live functional requirements "
            "(repeatable; matches <testcase name> strictly against requirement id or witnessKey)."
        ),
    )
    verify.add_argument(
        "--require-verified",
        action="store_true",
        help=(
            "raise WARN_REQUIREMENT_LIVE_NOT_VERIFIED (a live L4/L5 functional requirement "
            "with no passing test in --requirement-results) from a warning to an error. "
            "META_REQUIRE_VERIFIED=1 or verify.requirements.verified: required does the same."
        ),
    )
    verify.add_argument(
        "--full",
        action="store_true",
        help=(
            "with --codegen: always render and compare, never answer from the stored key "
            "(a local run may skip the render when nothing changed; CI never does)."
        ),
    )
    verify.add_argument(
        "--lax",
        action="store_true",
        help=(
            "opt out of strict-attr load (ADR-0023, #96): verify is strict by "
            "default — an undeclared/typo'd @attr fails. --lax restores the legacy "
            "open-attr load."
        ),
    )
    verify.add_argument(
        "--provider",
        action="append",
        metavar="module:symbol",
        help="load a consumer metadata Provider as 'module:symbol' (repeatable; #158)",
    )
    verify.add_argument(
        "--config",
        default=None,
        help=(
            "path to the metaobjects.config.yaml that declares the generator list "
            "(default: ./metaobjects.config.yaml in cwd). Drives --codegen's "
            "per-target regen+diff."
        ),
    )
    verify.add_argument(
        "--target",
        default=None,
        help="verify only this named target from the config (default: every target)",
    )
    verify.add_argument(
        "--generators",
        default=None,
        help=(
            "narrow --codegen to these declared entries (comma-separated stable names, "
            "or an owned entry as written in the config), matching `gen --generators`. "
            "Never adds a generator the config does not declare; naming one is refused. "
            "With none named, the whole declared list is checked."
        ),
    )
    verify.add_argument(
        "--limit",
        default=None,
        metavar="N|all",
        help=(
            f"cap advisory/warning lines per section (default {DEFAULT_ADVISORY_LIMIT}; "
            f"pass '{ADVISORY_LIMIT_ALL}' to print all; errors are never truncated)."
        ),
    )
    verify.set_defaults(func=_cmd_verify)

    fmt_p = sub.add_parser(
        "fmt",
        help="rewrite metadata files into canonical form (#304)",
    )
    fmt_p.add_argument(
        "files",
        nargs="*",
        metavar="FILE",
        help="optional explicit file(s) to format — must be members of this "
        "project's resolved metadata sources; omit to format every one of them",
    )
    fmt_p.add_argument(
        "--check",
        action="store_true",
        help="list files that are not canonical and exit non-zero; changes nothing",
    )
    fmt_p.add_argument(
        "--provider",
        action="append",
        default=None,
        metavar="MODULE:SYMBOL",
        help="consumer-registered Provider(s), repeatable (module:symbol); merged with the "
        "`providers:` of metaobjects.config.yaml",
    )
    fmt_p.add_argument(
        "--config",
        default=None,
        help="path to the metaobjects.config.yaml whose `providers:` apply "
        "(default: ./metaobjects.config.yaml in cwd)",
    )
    fmt_p.set_defaults(func=_cmd_fmt)

    eject_p = sub.add_parser(
        "eject",
        help="copy reference generators into codegen/generators/ to own and edit",
    )
    eject_p.add_argument("names", nargs="*", metavar="NAME", help="stable generator names")
    eject_p.add_argument("--force", action="store_true",
                         help="replace an existing owned copy with the reference "
                              "(with --undo: remove a copy that differs from it)")
    eject_p.add_argument(
        "--undo", action="store_true",
        help="drop owned copies identical to the shipped generator (all of them, or the "
             "names given); a copy that differs is refused unless --force; prints the "
             "config edit, never makes it",
    )
    eject_p.add_argument("--root", default=None, help="project root (default: cwd)")
    eject_p.set_defaults(func=_cmd_eject)

    generator_p = sub.add_parser(
        "generator",
        help="scaffold a generator of your own (a NEW generator, not an ejected copy)",
    )
    gen_sub = generator_p.add_subparsers(dest="generator_command", required=True)
    gen_new = gen_sub.add_parser(
        "new",
        help=(
            "write a working, commented generator into codegen/generators/ and print the "
            "config entry to wire it with"
        ),
    )
    gen_new.add_argument(
        "name", metavar="NAME",
        help="kebab-case name for your generator (e.g. json-schema, openapi)",
    )
    gen_new.add_argument(
        "--scope", choices=list(GENERATOR_SCOPES), default="entity",
        help=(
            "which objects the skeleton's generate() sees: entity (one file per object, the "
            "default), package (one per metadata package), or model (one for the whole model)"
        ),
    )
    gen_new.add_argument(
        "--force", action="store_true",
        help="replace an existing codegen/generators/<name>.py",
    )
    gen_new.add_argument(
        "--no-wire", action="store_true",
        help="do not print the config entry to wire the generator with",
    )
    gen_new.add_argument("--root", default=None, help="project root (default: cwd)")
    gen_new.set_defaults(func=_cmd_generator_new)

    init_p = sub.add_parser(
        "init",
        help=(
            "scaffold metaobjects.config.yaml, metaobjects/ and the agent-context files "
            "(never overwrites a file)"
        ),
    )
    init_p.add_argument("--with-docs", action="store_true",
                        help="also wire the api-docs generator (a `docs` target)")
    init_p.add_argument(
        "--no-wire-root", action="store_true",
        help="do not add the @import to the root AGENTS.md / CLAUDE.md",
    )
    init_p.add_argument("--root", default=None, help="project root (default: cwd)")
    init_p.set_defaults(func=_cmd_init)

    deps_p = sub.add_parser(
        "deps",
        help=(
            "metadata dependencies (FR-023): `deps check` compares each declared dependency's "
            "publisher artifact with the lock. `deps sync` is the Node `meta` CLI's job"
        ),
    )
    deps_sub = deps_p.add_subparsers(dest="deps_command", required=True)
    deps_check = deps_sub.add_parser(
        "check",
        help=(
            "exit 1 when a declared dependency has drifted from, or cannot be compared with, "
            "the lock (ERR_DEPENDENCY_UPSTREAM_DRIFT). Read-only"
        ),
    )
    deps_check.set_defaults(func=_cmd_deps)

    agent_docs = sub.add_parser(
        "agent-docs",
        help=(
            "write .metaobjects/AGENTS.md and the metaobjects-* skills for this stack "
            "(default --server python); needs no Node"
        ),
    )
    agent_docs.add_argument(
        "--server", action="append",
        help="server language, repeatable: typescript|java|kotlin|csharp|python|rust",
    )
    agent_docs.add_argument(
        "--client", action="append", help="client framework, repeatable: react|tanstack|angular"
    )
    agent_docs.add_argument("--out", help="project directory to write into (default: the current one)")
    agent_docs.add_argument(
        "--no-wire-root", action="store_true",
        help="do not add the @import to the root AGENTS.md / CLAUDE.md",
    )
    agent_docs.add_argument(
        "--end-of-turn-check", choices=("on", "off"), default=None,
        help=(
            "switch the end-of-turn check for Claude Code on or off, for a Python project "
            "(default: leave it as it is; it starts off). When on, 'metaobjects verify "
            "--codegen' runs as the agent finishes, if the model or a generated file changed, "
            "and a failure goes back to the agent once. Written to .claude/settings.json"
        ),
    )
    agent_docs.set_defaults(func=_cmd_agent_docs)

    agent_check = sub.add_parser(
        "agent-check",
        help="the end-of-turn check for Claude Code (agent-docs --end-of-turn-check on)",
        description=(
            "Claude Code runs this as the agent finishes; 'metaobjects agent-docs "
            "--end-of-turn-check on' sets that up. It reads the event on stdin. When the model "
            "or a generated file changed since the last clean check it runs 'metaobjects verify "
            "--codegen', and prints a failure for the agent to repair. It prints nothing when "
            "all is well, and always exits 0."
        ),
    )
    agent_check.set_defaults(func=lambda _args: run_agent_check())

    return parser


# The three spellings that print the bare version — the same set every port's CLI answers.
VERSION_FLAGS = ("--version", "-v", "-V")

# Printed on stderr only when the CLI stops on an error it did not expect — never on a
# mistake in the user's own model, a missing setting, or a usage error.
UNEXPECTED_FAULT_NOTICE = (
    "This looks like a fault in MetaObjects, not in your model. "
    "Your agent can prepare a report for you to read. Nothing is sent without your yes."
)


def _refuse_extras(parser: argparse.ArgumentParser, command: str, extras: list[str]) -> int:
    """Refuse what a subcommand did not consume, naming the subcommand and its flags.

    argparse attributes a subcommand's unknown flag to the TOP-LEVEL parser: it printed
    ``usage: metaobjects [-h] {gen,docs,...}`` and ``unrecognized arguments: --x``, which
    names neither the command nor a flag that would have worked. This is the one wording
    every port's CLI uses for it, and it exits 2.
    """
    subparser = next(
        (
            action.choices.get(command)
            for action in parser._actions  # noqa: SLF001 — argparse exposes no public accessor
            if isinstance(action, argparse._SubParsersAction)  # noqa: SLF001
        ),
        None,
    )
    first = extras[0]
    if not first.startswith("-") or subparser is None:
        print(f"unexpected argument {first!r} for `metaobjects {command}`", file=sys.stderr)
        return 2
    valid = sorted(
        ", ".join(action.option_strings)
        for action in subparser._actions  # noqa: SLF001
        if action.option_strings and "--help" not in action.option_strings
    )
    print(
        f"unknown flag {first} for `metaobjects {command}`. Valid flags: {', '.join(valid)} "
        "(also accepted everywhere: --help)",
        file=sys.stderr,
    )
    return 2


def main(argv: list[str] | None = None) -> int:
    """Entry point. Returns the process exit code (does not call ``sys.exit``)."""
    raw = sys.argv[1:] if argv is None else argv
    if len(raw) == 1 and raw[0] in VERSION_FLAGS:
        print(installed_metaobjects_version())
        return 0
    # `docs` was removed in 1.1.0 (ADR-0034 Amendment 9). Whatever follows it, the answer is
    # the one line that names the gen command and the migration section.
    if raw and raw[0] == "docs":
        print(DOCS_COMMAND_REMOVED, file=sys.stderr)
        return 2
    if raw and (elsewhere := port_gaps.command(raw[0])) is not None:
        print(elsewhere, file=sys.stderr)
        return 2
    parser = _build_parser()
    args, extras = parser.parse_known_args(raw)
    if extras:
        return _refuse_extras(parser, args.command, extras)
    try:
        return int(args.func(args))
    except (ParseError, ConfigError, OSError, RequirementResultsError):
        raise
    except Exception:
        traceback.print_exc(file=sys.stderr)
        print(UNEXPECTED_FAULT_NOTICE, file=sys.stderr)
        return 1


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
