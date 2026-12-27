"""Bridge the corpus to the Python loader."""
from __future__ import annotations

import dataclasses

from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Optional

from metaobjects import LoadResult, MetaDataLoader
from metaobjects.core_types import core_provider, core_providers
from metaobjects.documentation import doc_provider
from metaobjects.meta.core.reporting.reporting_provider import reporting_provider
from metaobjects.meta.core.requirement.requirements_provider import requirements_provider
from metaobjects.meta.core.rules.rules_provider import rules_provider
from metaobjects.meta.core.systems.systems_provider import systems_provider
from metaobjects.meta.presentation.screens.screens_provider import screens_provider
from metaobjects.meta.core.renames.renames_provider import renames_provider
from metaobjects.meta.persistence.db.db_provider import db_provider
from metaobjects.meta.persistence.view_expressions.view_expressions_provider import (
    view_expressions_provider,
)
from metaobjects.meta.presentation.ui.ui_provider import ui_provider
from metaobjects.meta.presentation.ui.ui_web_provider import ui_web_provider
from metaobjects.meta.template.prompt_provider import prompt_provider
from metaobjects.errors import ErrorCode, ParseError
from metaobjects.meta.meta_data import MetaData
from metaobjects.meta.template.meta_template import MetaTemplate
from metaobjects.provider import Provider
from metaobjects.registry import AttrSchema, ChildRule, TypeDefinition
from metaobjects.serializer_json import (
    canonical_serialize,
    canonical_serialize_effective,
)
from metaobjects.shared.base_types import TYPE_ATTR
from metaobjects.source.error_source import (
    CodeSource,
    JsonSource,
    MergedSource,
    ResolvedSource,
    YamlSource,
)

# ---------------------------------------------------------------------------
# Test-only providers exercised by the provider-extension-* fixtures.
# Mirrors the TS adapter (metadata/test/conformance/adapter.ts) and the C#
# adapter (ConformanceAdapter.cs) shape for cross-port parity.
# ---------------------------------------------------------------------------


def _example_template_briefing_provider() -> Provider:
    """Adds a hypothetical `template.briefing` subtype. Fictional — used only
    by the provider-extension-* fixtures to exercise registry.register without
    colliding with real core subtypes. (Pre-ADR-0011 this was a "toolcall"
    subtype; toolcall is now core, so the test-only one moved to a clearly-
    fictional name.)
    """
    p = Provider(
        "example-template-briefing",
        dependencies=("metaobjects-core-types",),
    )
    p.add(
        TypeDefinition(
            type="template",
            sub_type="briefing",
            factory=lambda t, s, n: MetaTemplate(t, s, n),
            attrs=[
                AttrSchema("payloadRef", "string", required=True),
                AttrSchema("author", "string", required=True),
                AttrSchema("recipient", "string", required=True),
            ],
            child_rules=[ChildRule(TYPE_ATTR, "*")],
        )
    )
    return p


def _example_custom_vocabulary_provider() -> Provider:
    """Test-only: a project's own vocabulary (layout.picker + field.string attrs).

    Mirrors the TS adapter's ``exampleCustomVocabularyProvider``: registers a new
    ``layout.picker`` subtype (one optional ``displayField``) and extends
    ``field.string`` with an optional boolean ``searchable`` and an optional
    string-array ``valueLabels``. The ``provider-custom-vocabulary-*`` fixtures load
    clean with it and are refused without it.
    """
    from metaobjects.meta.presentation.layout.meta_layout import MetaLayout

    p = Provider("example-custom-vocabulary", dependencies=("metaobjects-core-types",))
    p.add(
        TypeDefinition(
            type="layout",
            sub_type="picker",
            factory=MetaLayout,
            attrs=[
                AttrSchema("displayField", "string", required=False),
                AttrSchema("optionNotes", "properties", required=False),
            ],
            child_rules=[ChildRule(TYPE_ATTR, "*")],
        )
    )

    def _extend(registry) -> None:
        registry.extend(
            "field",
            "string",
            attributes=[
                AttrSchema("searchable", "boolean", required=False),
                AttrSchema("valueLabels", "string", required=False, is_array=True),
            ],
        )

    p.on_register(_extend)
    return p


def _example_app_own_groups_provider() -> Provider:
    """Test-only — a downstream project's own group.fields and action.delete beside metaobjects-screens."""
    from metaobjects.meta.meta_data import MetaData as _MetaData
    from metaobjects.shared.base_types import TYPE_GROUP, TYPE_OBJECT

    p = Provider("example-app-own-groups", dependencies=("metaobjects-core-types",))
    p.add(
        TypeDefinition(
            type=TYPE_GROUP,
            sub_type="fields",
            factory=_MetaData,
            attrs=[AttrSchema("fields", "string", required=False, is_array=True)],
            child_rules=[ChildRule(TYPE_ATTR, "*")],
        )
    )
    p.add(
        TypeDefinition(
            type="action",
            sub_type="delete",
            factory=_MetaData,
            attrs=[AttrSchema("confirm", "string", required=False)],
            child_rules=[ChildRule(TYPE_ATTR, "*")],
        )
    )

    def _extend(registry) -> None:
        for st in list(registry.all_sub_types_of(TYPE_OBJECT)):
            registry.extend(
                TYPE_OBJECT,
                st,
                child_rules=[
                    ChildRule(TYPE_GROUP, "*", "*", min=0, max=None),
                    ChildRule("action", "*", "*", min=0, max=None),
                ],
            )

    p.on_register(_extend)
    return p


def _example_marked_name_provider() -> Provider:
    """Test-only — a project's own source.topic, whose @topic holds a name (ADR-0076)."""
    from metaobjects.meta.persistence.source.meta_source import MetaSource
    from metaobjects.shared.base_types import TYPE_SOURCE
    from metaobjects.validation_types import NameFacet

    p = Provider("example-marked-name", dependencies=("metaobjects-core-types",))
    p.add(
        TypeDefinition(
            type=TYPE_SOURCE,
            sub_type="topic",
            factory=MetaSource,
            description="A message topic an object is read from — test-only.",
            attrs=[
                AttrSchema(
                    "topic", "string", required=True, names=NameFacet("topic"),
                    description="The topic's name.",
                )
            ],
            child_rules=[],
        )
    )
    return p


def _noop_provider(provider_id: str, *deps: str) -> Provider:
    return Provider(provider_id, dependencies=tuple(deps))


# Provider-id -> provider. The fixture corpus names providers by their stable
# id (e.g. "metaobjects-core-types"). load_fixture_* resolve those ids to the
# actual provider objects to compose a registry. Test-only providers
# (provider-extension-* fixtures) live alongside the shipped ones; the
# fixture's providers.json acts as the gate.
_PROVIDER_MAP: dict[str, Provider] = {
    core_provider.id: core_provider,                # "metaobjects-core-types"
    doc_provider.id: doc_provider,                  # "metaobjects-documentation"
    # The DB-domain provider — registers the physical field attrs (@column /
    # @dbColumnType) by extending the core field types (mirrors the TS adapter,
    # which maps "metaobjects-db" to the real dbProvider).
    db_provider.id: db_provider,                    # "metaobjects-db"
    # The prompt / AI + serialization domain provider — registers @xmlText / @example
    # / @instruction (field), the field.enum tolerant-extract overlays, and
    # object.value @normalize (FR-033 re-home; mirrors the TS promptProvider,
    # renamed from templateProvider). The template.* per-subtype attrs are OWN and
    # register with the type in core_provider instead — see core_types.py.
    prompt_provider.id: prompt_provider,            # "metaobjects-prompt"
    # The UI / query-surface domain provider — registers @filterable / @sortable /
    # @sortableDefaultOrder (field), view.currency @locale, layout.dataGrid attrs.
    ui_provider.id: ui_provider,                    # "metaobjects-ui"
    # view.textarea @rows and the view.image attrs (ui-web.json).
    ui_web_provider.id: ui_web_provider,            # "metaobjects-ui-web"
    # Business rules (api / operation / binding / transition) and the view-expressions
    # vocabulary (origin.function, projection @union / @grain), each its own pack.
    rules_provider.id: rules_provider,              # "metaobjects-rules"
    view_expressions_provider.id: view_expressions_provider,  # "metaobjects-view-expressions"
    # Reporting (dimension / measure / segment / object.report) and requirements.
    reporting_provider.id: reporting_provider,      # "metaobjects-reporting"
    requirements_provider.id: requirements_provider,  # "metaobjects-requirements"
    systems_provider.id: systems_provider,          # "metaobjects-systems-core"
    screens_provider.id: screens_provider,          # "metaobjects-screens"
    renames_provider.id: renames_provider,          # "metaobjects-renames"
    # Back-compat alias: pre-rename fixtures (and other ports' fixtures) still name the
    # provider "metaobjects-template"; map it to the renamed prompt provider — the same
    # alias the TS adapter keeps (adapter.ts: "metaobjects-template": promptProvider).
    "metaobjects-template": prompt_provider,
    # Test-only — provider-extension-* fixtures.
    "example-template-briefing": _example_template_briefing_provider(),
    "example-custom-vocabulary": _example_custom_vocabulary_provider(),
    "example-app-own-groups": _example_app_own_groups_provider(),
    "example-marked-name": _example_marked_name_provider(),
    "cycle-a": _noop_provider("cycle-a", "cycle-b"),
    "cycle-b": _noop_provider("cycle-b", "cycle-a"),
    "depends-on-missing": _noop_provider("depends-on-missing", "does-not-exist"),
    "duplicate-x": _noop_provider("duplicate-x"),
    # Same `.id` as duplicate-x — surfaces ERR_PROVIDER_DUPLICATE_ID at compose time.
    "duplicate-x-clone": _noop_provider("duplicate-x"),
}


def _resolve_providers(provider_ids: Optional[Iterable[str]]) -> list[Provider]:
    """Map fixture-declared provider ids to provider objects.

    When ``provider_ids`` is None, falls back to the full default provider set
    (``core_providers`` — core types + DB-domain + documentation + template/output
    domain). An unknown id raises (parity with the TS / C# adapters).
    """
    if provider_ids is None:
        return list(core_providers)
    resolved: list[Provider] = []
    for pid in provider_ids:
        p = _PROVIDER_MAP.get(pid)
        if p is None:
            raise ValueError(f'Unknown provider id "{pid}"')
        resolved.append(p)
    return resolved


@dataclass(frozen=True)
class ErrorEnvelopeRecord:
    """FR5a / ADR-0009 — cross-port envelope record surfaced by the adapter.

    Mirrors the TS ``ErrorEnvelopeRecord`` shape so the Python conformance
    runner can do the same per-error envelope assertion the TS runner does.
    FR5d — ``referrer`` and ``target`` are populated for ``format=resolved``
    envelopes (reference-resolution errors).
    """
    code: str
    format: str
    files: tuple[str, ...]
    json_path: Optional[str]
    referrer: Optional[str] = None
    target: Optional[str] = None
    #: The error's message text; asserted only through ``messageIncludes``.
    message: str = ""


def _relativize(file_path: str, input_dir: Path) -> str:
    """Make a file path relative to the fixture's input directory."""
    p = Path(file_path)
    try:
        rel = p.absolute().relative_to(input_dir.absolute())
        return str(rel).replace("\\", "/")
    except ValueError:
        # Already relative or under a different root.
        return file_path.replace("\\", "/")


def _build_envelope_from_source(code: str, env, input_dir: Path) -> ErrorEnvelopeRecord:
    """Build an envelope record from a (code, ErrorSource) pair.

    Shared between error-side and warning-side normalization so both channels
    produce structurally identical records (mirrors the TS adapter's single
    normalization path).
    """
    def rel_files() -> tuple[str, ...]:
        return tuple(_relativize(f, input_dir) for f in env.files)

    if isinstance(env, JsonSource):
        return ErrorEnvelopeRecord(code, "json", rel_files(), env.json_path)
    if isinstance(env, YamlSource):
        return ErrorEnvelopeRecord(code, "yaml", rel_files(), env.json_path)
    if isinstance(env, MergedSource):
        return ErrorEnvelopeRecord(code, "merged", rel_files(), env.json_path)
    if isinstance(env, ResolvedSource):
        # FR5d — surface referrer + target so the cross-port runner can assert them.
        return ErrorEnvelopeRecord(
            code, "resolved", rel_files(), env.json_path,
            referrer=env.referrer, target=env.target,
        )
    if isinstance(env, CodeSource):
        return ErrorEnvelopeRecord(code, "code", (), None)
    # No envelope — synthesize a minimal root-level shape.
    return ErrorEnvelopeRecord(code, "json", (), "$")


def _build_envelope(err, input_dir: Path) -> ErrorEnvelopeRecord:
    """Convert a Python MetaError into the cross-port envelope record."""
    return _build_envelope_from_source(err.code.name, err.envelope, input_dir)


def _build_warning_envelope(warn, input_dir: Path) -> ErrorEnvelopeRecord:
    """Convert a Python LoaderWarning into the cross-port envelope record.

    FR5c-finalize — mirrors :func:`_build_envelope` so the cross-port runner
    can assert warning envelopes the same way it asserts error envelopes.
    """
    return _build_envelope_from_source(warn.code, warn.source, input_dir)


def _load_or_capture_compose_error(
    input_dir: Path,
    providers: list[Provider],
) -> tuple[Optional[LoadResult], Optional[str]]:
    """Try to compose + load. If composition throws, return (None, code_str).
    Otherwise return (result, None). Composition errors surface as
    code-only outcomes — parity with the TS and C# adapters.
    """
    try:
        # ADR-0023 — the library's own conformance corpora load STRICT: an
        # undeclared @-attr is ERR_UNKNOWN_ATTR (no open-attr policy). The public
        # `strict` kwarg defaults False so a downstream app can loosen.
        result = MetaDataLoader.from_directory(
            input_dir, providers=providers, strict=True
        )
        return result, None
    except ParseError as ex:
        # composeRegistry raises ParseError with ERR_PROVIDER_* codes.
        if ex.code in (
            ErrorCode.ERR_PROVIDER_DUPLICATE_ID,
            ErrorCode.ERR_PROVIDER_MISSING_DEPENDENCY,
            ErrorCode.ERR_PROVIDER_DEPENDENCY_CYCLE,
        ):
            return None, ex.code.name
        raise


def load_fixture(
    input_dir: Path,
    provider_ids: Optional[Iterable[str]] = None,
) -> tuple[list[str], list[str], str]:
    """Return (error_codes, warnings, canonical_serialization).

    ``provider_ids`` — declared by the fixture's providers.json. ``None``
    preserves pre-rc.3 behavior (``[core_provider, doc_provider]``).
    """
    providers = _resolve_providers(provider_ids)
    result, compose_code = _load_or_capture_compose_error(input_dir, providers)
    if compose_code is not None:
        return [compose_code], [], ""
    assert result is not None
    codes = [e.code_name for e in result.errors]
    canonical = canonical_serialize(result.root)
    return codes, list(result.warnings), canonical


def load_fixture_with_envelopes(
    input_dir: Path,
    provider_ids: Optional[Iterable[str]] = None,
) -> tuple[
    list[str],
    list[ErrorEnvelopeRecord],
    list[str],
    list[ErrorEnvelopeRecord],
    str,
]:
    """Return (error_codes, error_envelopes, warnings, warning_envelopes, canonical).

    FR5a / ADR-0009 — provides the per-error envelope alongside the legacy
    code-list so the conformance runner can do the envelope assertion.

    FR5c-finalize — additionally provides per-warning envelopes (same
    normalization as the error side) so the runner can assert warning
    envelope shape when ``expected-errors.json#warnings[]`` declares it.

    ``provider_ids`` — declared by the fixture's providers.json. ``None``
    preserves pre-rc.3 behavior (``[core_provider, doc_provider]``).
    """
    providers = _resolve_providers(provider_ids)
    result, compose_code = _load_or_capture_compose_error(input_dir, providers)
    if compose_code is not None:
        # Synthesize a code-only outcome — same shape the TS and C# adapters
        # surface on a composition failure (CodeSource envelope).
        compose_env = ErrorEnvelopeRecord(compose_code, "code", (), None)
        return [compose_code], [compose_env], [], [], ""
    assert result is not None
    codes = [e.code_name for e in result.errors]
    envelopes = [
        dataclasses.replace(_build_envelope(e, input_dir), message=str(e.message))
        for e in result.errors
    ]
    warning_envelopes = [
        _build_warning_envelope(w, input_dir) for w in result.get_envelope_warnings()
    ]
    canonical = canonical_serialize(result.root)
    return codes, envelopes, list(result.warnings), warning_envelopes, canonical


def load_fixture_result(
    input_dir: Path,
    provider_ids: Optional[Iterable[str]] = None,
) -> LoadResult:
    """Return the full LoadResult (including the root node) for script.json checks.

    ``provider_ids`` — declared by the fixture's providers.json. ``None``
    preserves pre-rc.3 behavior (``[core_provider, doc_provider]``).
    """
    providers = _resolve_providers(provider_ids)
    # ADR-0023 — library conformance loads strict (see _load_or_capture_compose_error).
    return MetaDataLoader.from_directory(input_dir, providers=providers, strict=True)


def load_fixture_effective(
    input_dir: Path,
    provider_ids: Optional[Iterable[str]] = None,
) -> str:
    """Return the EFFECTIVE canonical serialization (extends resolved —
    inherited members inlined) of the loaded fixture root.

    Mirrors the TS adapter's ``canonicalSerializeEffective(tree)``. Gated by a
    fixture's ``expected-effective.json`` (see the conformance runner). On a
    composition failure (no tree), returns ``""`` — same shape the canonical
    path uses, so the runner's byte-compare surfaces the mismatch.
    """
    providers = _resolve_providers(provider_ids)
    result, compose_code = _load_or_capture_compose_error(input_dir, providers)
    if compose_code is not None:
        return ""
    assert result is not None
    return canonical_serialize_effective(result.root)
