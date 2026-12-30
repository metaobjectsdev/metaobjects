"""run_gen — the codegen orchestrator. Mirrors codegen-ts/src/runner.ts."""
from __future__ import annotations

import os
import re
from pathlib import Path
from dataclasses import dataclass, field
from typing import Callable

from metaobjects.meta.meta_root import MetaRoot
from metaobjects.meta.meta_data import MetaData
from metaobjects.meta.core.field.field_constants import (
    FIELD_ATTR_OBJECT_REF,
    FIELD_SUBTYPE_MAP,
    FIELD_SUBTYPE_OBJECT,
)
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_constants import (
    OBJECT_SUBTYPE_REPORT,
    OBJECT_SUBTYPE_VALUE,
)
from metaobjects.meta.core.reporting.report_read_model import report_read_model
from metaobjects.meta.persistence.source.meta_source import MetaSource
from metaobjects.meta.persistence.source.source_constants import SOURCE_ATTR_PARAMETER_REF
from metaobjects.meta.template.template_constants import (
    TEMPLATE_ATTR_PAYLOAD_REF,
    TEMPLATE_ATTR_RESPONSE_REF,
)
from metaobjects.naming_refs import ref_target
from metaobjects.shared.base_types import TYPE_OBJECT, TYPE_TEMPLATE
from .collection_name_collision import assert_no_collection_name_collisions
from .config import GenConfig, PlanRecord
from .constants import generated_package_init
from .generator import GenContext, Generator
from .import_path import OUTPUT_LAYOUT_PACKAGE
from .name_claims import NameClaims, assert_importable_package_tree
from .orphan_sweep import in_sweep_scope
from .tenancy import refuse_data_access
from .value_objects import is_provided_value_object
from .instance_artifacts import is_abstract, is_served_report
from .overwrite_policy import (
    STATUS_OVERWROTE_EDIT,
    HashManifest,
    decide_and_write,
    has_hash_manifest,
    manifest_batch,
    objects_of_root,
    read_recorded_provenance,
    set_placement_objects,
)

_VALID_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")

# How many refused paths to name before falling back to "…and N more". Mirrors
# codegen-ts's MAX_NAMED / C#'s maxNamed — the same cutoff, so the three ports'
# no-manifest warnings read the same shape.
_MAX_NAMED_REFUSALS = 5


@dataclass
class RunGenResult:
    files: list[tuple[str, str]] = field(default_factory=list)  # (path, status)
    warnings: list[str] = field(default_factory=list)
    #: Which generator emitted each path (``verify --codegen`` reads it to apply a
    #: generator's ``handEdits`` to the file).
    generated_by: dict[str, str] = field(default_factory=dict)
    #: How many files were written outside the project root (never recorded).
    untracked: int = 0


def _objects(root: MetaData) -> list[MetaObject]:
    # ADR-0039 sanctioned own: top-level object scan on the loader ROOT
    # (metadata.root is never extended, so own == effective).
    return [c for c in root.own_children()
            if c.type == TYPE_OBJECT and isinstance(c, MetaObject)]


def _matcher(gen: Generator) -> Callable[[MetaObject], bool]:
    flt = getattr(gen, "filter", None)
    if callable(flt):
        return flt  # type: ignore[no-any-return]

    def _all(_e: MetaObject) -> bool:
        return True

    return _all


def _list_export(generators: list[Generator]) -> Callable[[MetaObject], bool] | None:
    exporter = next((g for g in generators if g.name == "report-export"), None)
    if exporter is None:
        return None
    selected = _matcher(exporter)
    # An owned generator from before `exports_list` writes modules for reports only.
    covers: Callable[[MetaObject], bool] = getattr(exporter, "exports_list", is_served_report)
    return lambda obj: selected(obj) and covers(obj)


def _warn_collector(name: str, sink: list[str]) -> Callable[[str], None]:
    def warn(msg: str) -> None:
        sink.append(f"[{name}] {msg}")

    return warn


def _manifest_key(config: GenConfig, full: str) -> str:
    """The key the hash manifest records ``full`` under (see ``_write_all``); a capture run's
    file is keyed at the real output directory it stands in for."""
    if config.capture_keys is not None:
        full = os.path.join(config.capture_keys.out_dir, os.path.relpath(full, config.out_dir))
    if config.project_root:
        return os.path.relpath(os.path.realpath(full), config.project_root).replace(os.sep, "/")
    return os.path.relpath(full, config.out_dir).replace(os.sep, "/")


def _run_provenance(
    config: GenConfig,
    emitted: dict[str, tuple[str, str]],
    sources: dict[str, str],
) -> dict[str, tuple[str, str | None]]:
    """What the generators that ran before this one emitted, in this run and in the earlier runs
    of its plan, keyed as the manifest keys it, after the committed manifest's files the plan's
    orphan sweep leaves alone. A recorded file inside the sweep is either emitted again (and so
    listed) or deleted, so the list never names a file the run removes."""
    plan = config.plan or PlanRecord()
    committed = config.committed_gen_state_dir()
    recorded = read_recorded_provenance(committed) if committed is not None else {}
    project = Path(config.project_root).resolve() if config.project_root else None
    carried: dict[str, tuple[str, str | None]] = {
        path: prov for path, prov in recorded.items()
        if project is None or not in_sweep_scope((project / path).resolve(), plan.swept)
    }
    carried.update(plan.files)
    for full, (_c, by) in emitted.items():
        carried[_manifest_key(config, full)] = (_stable_name(by), sources.get(full))
    return carried


def _stable_name(generator_name: str) -> str:
    """What the manifest's ``generatedBy`` calls a generator: its stable registry name."""
    from .generator_registry import stable_name_of  # the registry imports the generators

    return stable_name_of(generator_name)


class GeneratedSyntaxError(ValueError):
    """A generator emitted a ``.py`` file that is not valid Python."""


def assert_emitted_python_compiles(out_dir: str, emitted: dict[str, tuple[str, str]]) -> None:
    """Raise :class:`GeneratedSyntaxError` naming each emitted ``.py`` file that does not
    compile and the generator that emitted it. Compiles in memory; writes nothing."""
    broken: list[str] = []
    for full, (content, by) in emitted.items():
        if not full.endswith(".py"):
            continue
        rel = os.path.relpath(full, out_dir)
        try:
            compile(content, rel, "exec", dont_inherit=True)
        except SyntaxError as err:  # IndentationError is a SyntaxError
            broken.append(
                f"{rel} (generator {by!r}) line {err.lineno}: {type(err).__name__}: {err.msg}"
            )
    if broken:
        raise GeneratedSyntaxError(
            "generated Python does not compile, so none of these files were written: "
            + "; ".join(broken)
            + ". A generator subclass written for 1.2 or earlier may be returning pre-indented "
            "lines; see CHANGELOG 'Upgrading from 1.2.0'."
        )


class StringifiedObjectError(ValueError):
    """A generator emitted text carrying ``[object Object]``: an object turned into a string."""


_STRINGIFIED_OBJECT = "[object Object]"
# The marker anywhere but as the exact quoted string literal, which is code on purpose (an
# emitted query-string encoder mirroring JavaScript's).
_STRINGIFIED_OBJECT_RE = re.compile(r'(?<!")\[object Object\](?!")')


def _model_mentions(node: MetaData, text: str) -> bool:
    """True when a string value the model declares contains ``text``, so output carrying it may
    be the model's own prose (an ``@description``, a requirement counterexample). Walks every
    node's own attrs (ADR-0039: each node is visited, so an inherited value is read on its
    declaring node)."""
    if any(text in (v if isinstance(v, str) else repr(v)) for v in node.own_attrs().values()):
        return True
    return any(_model_mentions(child, text) for child in node.own_children())


def assert_no_stringified_object(
    out_dir: str, emitted: dict[str, tuple[str, str]], metadata: MetaData
) -> None:
    """Raise :class:`StringifiedObjectError` naming each emitted file that carries
    ``[object Object]`` and the generator that emitted it, unless a string value in the model
    carries the marker itself. Reads memory; writes nothing."""
    hits = [
        f"{os.path.relpath(full, out_dir)} (generator {by!r})"
        for full, (content, by) in emitted.items()
        if _STRINGIFIED_OBJECT_RE.search(content)
    ]
    if hits and not _model_mentions(metadata, _STRINGIFIED_OBJECT):
        raise StringifiedObjectError(
            f"ERR_GEN_STRINGIFIED_OBJECT: generated output contains {_STRINGIFIED_OBJECT!r}, "
            "which no string in the model carries, so none of these files were written: "
            + "; ".join(hits)
            + ". A generator turned an object into text where code belongs; build the text "
            "with the code writer instead."
        )


#: The package owned generators emit their helper runtime into (``OWNED_RUNTIME``), shared by
#: every one of them: a byte-identical file there is emitted once, not refused.
_SHARED_RUNTIME_PREFIX = "_runtime/"


def run_gen(
    config: GenConfig,
    metadata: MetaData,
    *,
    generators: list[Generator],
    entity_filter: list[str] | None = None,
    select: Callable[[str], bool] | None = None,
    imported: Callable[[str], bool] | None = None,
    excluded_by_scope: Callable[[str], bool] | None = None,
    merge_strategy: str = "overwrite",
    in_ledger: Callable[[str], bool] | None = None,
    entity_scope: list[str] | None = None,
) -> RunGenResult:
    """Mirrors ``codegen-ts``'s ``runner.ts``.

    ``entity_filter`` (``gen --entities``) narrows what is WRITTEN: per-entity files for
    the named entities only, while every generator still sees the whole model in
    ``ctx.entities`` (``ctx.selected`` says which entities were named). ``entity_scope``
    narrows the model itself — a config target's declared ``entities``.

    ``select`` (FR-023 §11.1 item 2) — applied AFTER ``entity_filter``, over each
    object's ``resolution_key()`` (never the bare name — two packages may declare
    the same short name). Normally a resolved ``Collection``'s ``in_scope``: the
    output filter that excludes an imported dependency's objects from codegen
    unless the project's own ``scope.include`` names their package. ``None`` (the
    default) admits everything, byte-identical to a project with no dependencies.
    A generator that renders once over the WHOLE selected set (the shared-enums
    module, so far the only one) reads it off ``ctx.entities`` like any other
    generator — no separate wiring needed, since that list is already the
    post-``select`` set (parity with the TS ``codegen-ts`` runner's ``select``).

    ``imported`` (normally ``Collection.imported``) — is this object a dependency's? Such
    an object is not the project's own: a model holding only those still runs its
    generators.
    """
    result = RunGenResult()
    if not isinstance(metadata, MetaRoot):
        raise ValueError("run_gen: metadata must be a loaded MetaRoot.")
    refuse_data_access(metadata, generators)

    # Reference nodes (declared only by `{"path": ..., "reference": true}` sources) load so
    # references resolve against them, and another run owns their generated types - so they
    # leave the selection here, at the single choke point. With no reference source this is
    # ``select`` unchanged.
    reference_nodes = metadata.reference_nodes
    if reference_nodes:
        outer_select = select

        def select(fqn: str) -> bool:  # noqa: F811 - the composed selection replaces the argument
            return fqn not in reference_nodes and (outer_select is None or outer_select(fqn))

    objs = _objects(metadata)
    model_has_objects = bool(objs)
    # The WHOLE model in scope. `entity_filter` narrows what is written, never what a
    # generator sees: a whole-model file (shared enums, the duration codec, the report
    # writers, relation targets in the object index) rendered from the filtered set would
    # shrink to it, and `gen <Entity>` would rewrite those files for one entity.
    #
    # ``entity_scope`` is the one thing that does shrink it: a config target's declared
    # ``entities``, which IS that target's model (two targets may split one out dir by
    # entity, and each must render its shared files from its own half).
    whole = [
        o for o in objs
        if (entity_scope is None or o.name in entity_scope)
        and (select is None or select(o.resolution_key()))
    ]
    if entity_filter is not None:
        objs = [o for o in objs if o.name in entity_filter]
    if select is not None:
        objs = [o for o in objs if select(o.resolution_key())]

    # A model with no object of the project's own still has something for a generator that
    # reads the whole model (api-docs writes its index pages, shared-model publishes
    # requirements), so that run goes on, and says "no entities" below only if nothing was
    # generated. A run whose own objects the filter or the selection left out stops here.
    no_entities: str | None = None
    if not objs:
        if entity_filter is not None and model_has_objects:
            reason = "no object children match the provided entity_filter"
        elif select is not None and model_has_objects:
            reason = "no object children survived the collection's scope"
        else:
            reason = "root has no object children"
        no_entities = f"No entities to generate — {reason}."
        has_own = any(
            o.resolution_key() not in reference_nodes
            and (imported is None or not imported(o.resolution_key()))
            for o in _objects(metadata)
        )
        if has_own or (entity_filter is not None and model_has_objects):
            result.warnings.append(no_entities)
            return result

    # FR-044: a served report (Table A) is generated from its read model, which the
    # read-only generators emit as a keyless object. Every other report generates its names
    # file alone (``ctx.unserved_reports``): a sourceless report, or one over a kind the
    # lowering skips, has no relation to read.
    # Decided here, at the entity set every generator reads, and not per generator.
    def _generatable(candidates: list[MetaObject]) -> list[MetaObject]:
        return [
            report_read_model(o, metadata) if o.sub_type == OBJECT_SUBTYPE_REPORT else o
            for o in candidates
            if o.sub_type != OBJECT_SUBTYPE_REPORT or is_served_report(o)
        ]

    narrowed = entity_filter is not None
    selected_objs = _generatable(objs)
    selected_keys = {o.resolution_key() for o in [*objs, *selected_objs]}

    def is_selected(o: MetaObject) -> bool:
        return o.resolution_key() in selected_keys

    unserved_reports = [
        o for o in whole
        if o.sub_type == OBJECT_SUBTYPE_REPORT and not is_abstract(o) and not is_served_report(o)
        and _VALID_NAME.match(o.name)
    ]
    if not selected_objs and objs:
        no_entities = (
            "No entities to generate — every selected object is an object.report with no "
            "view source, which has no generated output but its names file (FR-044)."
        )
        # The names generator is the one that writes a file for such a report.
        if not (any(g.name == "names" for g in generators) and any(is_selected(o) for o in unserved_reports)):
            result.warnings.append(no_entities)
            return result

    base_objs = _generatable(whole) if narrowed else selected_objs
    reached_keys: set[str] = set()
    reached_imported: list[MetaObject] = []
    if imported is not None or excluded_by_scope is not None:
        base_keys = {o.resolution_key() for o in base_objs}
        visited: set[str] = set(base_keys)
        queue: list[MetaObject] = list(base_objs)

        def _reach(via: str, target: MetaData | None) -> None:
            if not isinstance(target, MetaObject):
                return
            if target.sub_type != OBJECT_SUBTYPE_VALUE:
                return
            if is_provided_value_object(target):
                return
            if any(isinstance(c, MetaSource) and c.is_rdb() for c in target.children()):
                return
            fqn = target.resolution_key()
            if fqn in reference_nodes:
                return
            if (
                imported is not None
                and imported(fqn)
                and excluded_by_scope is not None
                and excluded_by_scope(fqn)
            ):
                raise ValueError(
                    f'field "{via}" reaches value object "{fqn}", which is ruled out by '
                    f'scope.exclude — remove "{fqn}" from scope.exclude in '
                    ".metaobjects/config.json so the generated code can compile."
                )
            if fqn not in base_keys and imported is not None and imported(fqn) and not is_abstract(target):
                if fqn not in reached_keys:
                    reached_keys.add(fqn)
                    reached_imported.append(target)
                if fqn not in visited:
                    visited.add(fqn)
                    queue.append(target)
            elif fqn not in visited and (select is None or select(fqn)):
                visited.add(fqn)
                queue.append(target)

        for child in metadata.own_children():
            if child.type != TYPE_TEMPLATE:
                continue
            if select is not None and not select(child.resolution_key()):
                continue
            for attr in (TEMPLATE_ATTR_PAYLOAD_REF, TEMPLATE_ATTR_RESPONSE_REF):
                _reach(f"{child.resolution_key()}.{attr}", ref_target(child, attr))

        idx = 0
        while idx < len(queue):
            curr = queue[idx]
            idx += 1
            for fld in curr.fields():
                if fld.sub_type not in (FIELD_SUBTYPE_OBJECT, FIELD_SUBTYPE_MAP):
                    continue
                _reach(f"{curr.resolution_key()}.{fld.name}", ref_target(fld, FIELD_ATTR_OBJECT_REF))
            for src in curr.children():
                if not isinstance(src, MetaSource):
                    continue
                if src.get_meta_attr(SOURCE_ATTR_PARAMETER_REF) is None:
                    continue
                _reach(f"{curr.resolution_key()}.{src.name}", ref_target(src, SOURCE_ATTR_PARAMETER_REF))

    effective_select = (
        select
        if not reached_keys
        else (lambda fqn: fqn in reached_keys or (select is None or select(fqn)))
    )

    safe: list[MetaObject] = []
    for o in [*base_objs, *reached_imported]:
        if not _VALID_NAME.match(o.name):
            if is_selected(o):
                result.warnings.append(
                    f"Skipping entity with unsafe name {o.name!r} — must match ^[A-Za-z_]\\w*$."
                )
            continue
        safe.append(o)
    if selected_objs and not any(is_selected(o) for o in safe):
        return result

    # Refuse before any generator runs — the one choke point that sees the WHOLE
    # entity set every route/router-emitting generator below reads from.
    assert_no_collection_name_collisions(safe)

    claims = NameClaims()  # one registry per run, shared by every generator
    emitted: dict[str, tuple[str, str]] = {}  # full_path -> (content, generated_by)
    # full_path -> the resolution key of the node the file was rendered from, when it was.
    sources: dict[str, str] = {}
    # A generator that reads the run's output runs after every other one, so it sees all of it
    # (the stable sort keeps the declared order among the rest).
    ordered = sorted(generators, key=lambda g: bool(getattr(g, "reads_run_output", False)))
    for gen in ordered:
        reads_output = bool(getattr(gen, "reads_run_output", False))
        ctx = GenContext(
            entities=safe,
            loaded_root=metadata,
            matches=_matcher(gen),
            config=config,
            warn=_warn_collector(gen.name, result.warnings),
            generators=tuple(g.name for g in generators),
            list_export=_list_export(generators),
            in_ledger=in_ledger,
            in_scope=effective_select,
            claims=claims,
            selected=is_selected if narrowed else None,
            unserved_reports=unserved_reports,
            run_provenance=(
                _run_provenance(config, emitted, sources) if reads_output else None
            ),
        )
        for f in gen.generate(ctx):
            full = os.path.join(config.out_dir, f.path)
            if (
                full in emitted
                and emitted[full][0] == f.content
                and f.path.startswith(_SHARED_RUNTIME_PREFIX)
            ):
                # Owned generators (routes, service, service-routes) each emit the helper
                # runtime they import into one shared `_runtime/` package: the same bytes there
                # are one file. Anywhere else a duplicate stays refused, which is how a
                # generator wired twice is caught.
                continue
            if full in emitted:
                raise ValueError(
                    f"Output path collision: {full!r} emitted by "
                    f"{emitted[full][1]!r} and {gen.name!r}."
                )
            emitted[full] = (f.content, gen.name)
            if f.source_node is not None:
                sources[full] = f.source_node
    if no_entities is not None and not emitted:
        result.warnings.append(no_entities)
    # Every emitted Python module must compile before anything is written or compared: a
    # generator (most often an owned subclass on an older hook contract) that hands back
    # malformed source would otherwise be written by `gen` and reported "in sync" by
    # `verify`, and the adopter's import is the first thing to disagree.
    assert_emitted_python_compiles(config.out_dir, emitted)
    # Text an object was turned into (`[object Object]`) is refused the same way, in gen and
    # verify alike: it often still compiles, so nothing else would catch it.
    assert_no_stringified_object(config.out_dir, emitted, metadata)
    if config.plan is not None:
        config.plan.files.update(
            (_manifest_key(config, full), (_stable_name(by), sources.get(full)))
            for full, (_c, by) in emitted.items()
        )

    if config.output_layout == OUTPUT_LAYOUT_PACKAGE:
        assert_importable_package_tree(
            [os.path.relpath(full, config.out_dir).replace(os.sep, "/") for full in emitted]
        )

    # Make the out dir an importable package: emit an @generated __init__.py in
    # every directory that received a generated file (and the intermediate dirs up
    # to out_dir). The generated modules use package-relative imports, so without
    # this a consumer can't import them. A generator-emitted __init__.py wins; a
    # hand-authored one is left untouched by the overwrite policy below.
    #
    # Only directories that hold a generated PYTHON module: an adopter's own generator
    # emitting JSON Schema or OpenAPI into `schemas/` is not writing a package, and an
    # `__init__.py` there is litter that makes the tree look importable.
    if config.emit_package_init:
        pkg_rel_dirs: set[str] = set()
        for full in [p for p in emitted if p.endswith(".py")]:
            d = os.path.dirname(os.path.relpath(full, config.out_dir))
            while True:
                pkg_rel_dirs.add(d)
                if d == "":
                    break
                d = os.path.dirname(d)
        for d in pkg_rel_dirs:
            init_full = os.path.join(config.out_dir, d, "__init__.py")
            if init_full not in emitted:
                emitted[init_full] = (generated_package_init(), "package-init")

    # Captured BEFORE any write, because the first write creates the manifest — read
    # it afterwards and every project looks migrated.
    tracking_hashes = config.gen_state_dir is not None
    set_placement_objects(config.gen_state_dir, objects_of_root(metadata))
    had_manifest = tracking_hashes and has_hash_manifest(config.gen_state_dir or "")

    refused: list[str] = []
    adopted: list[str] = []
    # ONE manifest session for the whole write loop (ADR-0064 decision 1): loaded here,
    # saved once below, and only when an entry changed. A caller that runs several passes
    # hands in its own session through ``config.manifest`` and saves it itself.
    own_session = config.manifest is None and config.gen_state_dir is not None
    session = config.manifest
    if session is None and config.gen_state_dir is not None:
        session = HashManifest(config.gen_state_dir)
    # ``manifest_batch`` joins an outer batch (the CLI's), so the file is still written once
    # per gen-state dir however many passes run.
    with manifest_batch(config.gen_state_dir):
        try:
            _write_all(
                config, emitted, sources, merge_strategy, session, result, refused, adopted
            )
        finally:
            if own_session and session is not None:
                session.save()
    return _finish(result, config, emitted, refused, adopted, tracking_hashes, had_manifest)


def _write_all(
    config: GenConfig,
    emitted: dict[str, tuple[str, str]],
    sources: dict[str, str],
    merge_strategy: str,
    session: HashManifest | None,
    result: RunGenResult,
    refused: list[str],
    adopted: list[str],
) -> None:
    for full, (content, by) in emitted.items():
        result.generated_by[full] = by
        if config.sink is not None:
            config.sink[full] = content
            result.files.append((full, "new"))
            continue
        # The out-dir-relative name: what the manifest used to be keyed by, and still
        # what a refusal is REPORTED as (it is the name the reader sees in `--out`).
        rel = os.path.relpath(full, config.out_dir)
        # The manifest key. Project-root-relative when the caller knows the project, so
        # two runs with different --out cannot collide on one key inside the single
        # manifest that is anchored on that project. `rel` rides along as the legacy
        # spelling so an existing manifest keeps working and converges on the new one.
        # BOTH SIDES RESOLVED. `project_root` arrives resolved (project_root_for calls
        # .resolve()) while `full` is built from the raw `out_dir`, and relpath between a
        # resolved anchor and an unresolved path is not the path between the two
        # directories — under a directory symlink it walks OUT of the project
        # (`../link/gen/X.py`). Every key then points outside, `_is_ours_for` matches
        # none of them, and `verify --codegen` prints `in sync (0 file(s))` over stale
        # output. The pre-existing `relpath(full, out_dir)` was immune by accident: both
        # sides came from the same unresolved string, so it was symmetric. Symmetry is
        # the property, and resolving both is how it is kept deliberately.
        key = (
            os.path.relpath(os.path.realpath(full), config.project_root)
            if config.project_root
            else rel
        )
        # A file written OUTSIDE the project has no place in the project's manifest: its
        # key would be `../`-relative and committed into the manifest. It gets the
        # manifest-less rule a run with no project gets — written, never recorded.
        outside = bool(config.project_root) and (key.startswith("..") or os.path.isabs(key))
        if outside:
            result.untracked += 1
        status = decide_and_write(
            full,
            content,
            merge_strategy,
            gen_state_dir=None if outside else config.gen_state_dir,
            rel_path=key,
            legacy_rel_path=rel if key != rel else None,
            baseline=config.baseline,
            hand_edits="overwrite" if by in config.overwrite_hand_edits else "keep",
            manifest=None if outside else session,
        )
        result.files.append((full, status))
        # Which node each recorded file came from, beside its hash (the docs view's files).
        # Only with a real project root, as codegen-ts: the entry is keyed by the same key
        # the write used, and the session's save applies it to entries that hold a hash.
        if session is not None and not outside and config.project_root:
            session.note_provenance(key, _stable_name(by), sources.get(full))
        if status == STATUS_OVERWROTE_EDIT:
            result.warnings.append(
                f"overwrote hand-edited {rel} with fresh output (handEdits: overwrite on {by})"
            )
        if status == "refused":
            refused.append(rel)
        elif status == "adopted":
            adopted.append(rel)


def _finish(
    result: RunGenResult,
    config: GenConfig,
    emitted: dict[str, tuple[str, str]],
    refused: list[str],
    adopted: list[str],
    tracking_hashes: bool,
    had_manifest: bool,
) -> RunGenResult:
    untracked = result.untracked
    if untracked:
        result.warnings.append(
            f"{untracked} generated file(s) were written outside the project root and are "
            f"not recorded in .metaobjects/.gen-state/.hashes/, so hand-edit protection "
            f"does not apply to them beyond the @generated header rule."
        )

    if refused:
        if not tracking_hashes:
            # No state to reason from, so decide_and_write can only have refused for
            # ONE reason: the file carries no @generated marker. Reporting the
            # hash-manifest message here would describe a mechanism that is not
            # running and send the reader to fix the wrong thing.
            for rel in refused:
                result.warnings.append(
                    f"Refused to overwrite {rel}: the file exists and carries no "
                    f"@generated header, so it is treated as hand-written."
                )
        elif not had_manifest:
            # Every refusal here has the SAME cause and the same one-line fix, so
            # stating it once beats a wall of per-file warnings that buries the
            # instruction. Self-extinguishing: once the manifest exists, never again.
            shown = ", ".join(refused[:_MAX_NAMED_REFUSALS])
            more = (
                f", and {len(refused) - _MAX_NAMED_REFUSALS} more"
                if len(refused) > _MAX_NAMED_REFUSALS
                else ""
            )
            result.warnings.append(
                f"Refused to overwrite {len(refused)} existing file(s), and this project "
                f"has no codegen hash manifest — so codegen cannot tell your edits from "
                f"its own stale output, and will not guess. This is the expected first run "
                f"for a project created before the manifest was committed. ONE-TIME FIX: "
                f"re-run with --baseline=adopt — it records the files you have as the "
                f"baseline and writes NOTHING — then commit "
                f"'.metaobjects/.gen-state/.hashes/' and run gen again, where the "
                f"regeneration arrives as its own reviewable diff. Adopting DECLARES these "
                f"files to be generated output, so an edit already inside one of them is "
                f"part of the baseline and that regeneration will replace it — commit "
                f"before you run it. Files: {shown}{more}."
            )
        else:
            for rel in refused:
                result.warnings.append(
                    f"Refused to overwrite {rel}: it has been edited since it was "
                    f"generated, or there is no record of generating it. Move your edits "
                    f"into a non-generated file, or delete it to accept fresh output."
                )

    if adopted:
        # Aggregated for the same reason the no-manifest refusal is: one cause, one next
        # step. Reported even though nothing failed, because a run that writes nothing and
        # exits 0 is otherwise indistinguishable from a no-op, while the file it DID
        # produce (the manifest) is the one that now has to be committed.
        shown = ", ".join(adopted[:_MAX_NAMED_REFUSALS])
        more = (
            f", and {len(adopted) - _MAX_NAMED_REFUSALS} more"
            if len(adopted) > _MAX_NAMED_REFUSALS
            else ""
        )
        result.warnings.append(
            f"Recorded {len(adopted)} existing file(s) as the codegen baseline and wrote "
            f"nothing. NEXT: commit '.metaobjects/.gen-state/.hashes/', then run gen "
            f"again — these files regenerate normally from here, as their own reviewable "
            f"diff. Adopting DECLARED them to be generated output: an edit already inside "
            f"one is part of the baseline and that regeneration will replace it, so check "
            f"the diff against git. Files: {shown}{more}."
        )
    return result
