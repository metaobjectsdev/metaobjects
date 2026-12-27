"""MetaDataLoader: source-polymorphic loader.

The cross-language Tier-1 loader: takes a list of MetaDataSource impls,
runs parse -> merge -> super-resolve -> validate -> freeze, and returns a
LoadResult { root, errors, warnings }.

Source format (JSON vs YAML) is declared by the source, not sniffed by the
loader. This replaces both the per-file extension switch from the old
free function and the TS FileMetaDataLoader.parseSource override.

The three class-method factories (from_directory / from_uris / from_string)
cover the 99% case; module-level shortcuts in `metaobjects.__init__` wrap
them with Pythonic ergonomics.
"""
from __future__ import annotations

import json
import warnings
from dataclasses import dataclass, field
from pathlib import Path

from ..core_types import core_providers
from ..errors import ErrorCode, MetaError, ParseError
from ..meta.core.renames.renamed_from import former_name_hints
from ..meta.meta_data import MetaData
from ..meta.meta_root import MetaRoot
from ..parser import ParseResult, parse_document
from ..parser_yaml import parse_yaml
from ..provider import Provider, compose_registry
from ..registry import TypeRegistry
from ..shared.base_types import SUBTYPE_ROOT, TYPE_METADATA
from ..source import CodeSource, ErrorSource, JsonSource, LoaderWarning
from ..super_resolve import resolve_supers
from .merge import merge_roots
from .resolve_references import resolve_references
from .sources import (
    DirectorySource,
    InMemoryStringSource,
    MetaDataFormat,
    MetaDataSource,
    UriSource,
)
from .validation_passes import run_validations


def _first_file_location(uris: list[str]) -> Path | None:
    from urllib.parse import unquote, urlparse

    for uri in uris:
        parsed = urlparse(uri)
        if parsed.scheme == "file":
            return Path(unquote(parsed.path))
        if parsed.scheme in ("", ) or (len(parsed.scheme) == 1):  # plain / drive-letter path
            return Path(uri)
    return None


def _apply_discovered_naming(result: "LoadResult", start: Path) -> None:
    """Attach the project's ``naming`` (nearest ``.metaobjects/config.json`` at or above
    *start*) to the loaded root; warn once when there is none and the default applies."""
    from ..config.neutral_config import find_project_dir
    from ..naming import attach_naming
    from ..wire import attach_wire

    project = find_project_dir(start if start.is_dir() else start.parent)
    if project is not None:
        attach_naming(result.root, project)
        attach_wire(result.root, project)
        return
    warnings.warn(
        f"no .metaobjects/config.json found at or above {start}: physical names use the "
        "snake_case default. A database whose columns are named exactly like the fields "
        'needs "naming": {"columns": "literal"} in that file, or '
        "metaobjects.naming.attach_naming(root, project_dir) after the load "
        "(see docs/features/migrations/physical-naming.md).",
        UserWarning,
        stacklevel=4,
    )


@dataclass
class LoadResult:
    """The Tier-1 load result. Same field shape across all four ports."""

    root: MetaData
    errors: list[MetaError] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    # FR5c — envelope-shaped warnings (e.g. ``WARN_DUPLICATE_DECLARATION``)
    # produced during parse / merge. Distinct from the legacy
    # ``warnings: list[str]`` channel: those flow through the parser /
    # validator surface as plain strings and get wrapped at the loader
    # boundary (or surfaced verbatim by the conformance runner for the
    # expected-warnings.json check); envelope warnings already carry their
    # own ``code`` + ``source``. Mirrors TS ``LoadResult.warnings`` (whose
    # singular channel ships ``LoaderWarning`` envelopes after the FR5c
    # WARN_LEGACY-wrapping pass).
    envelope_warnings: list[LoaderWarning] = field(default_factory=list)

    def get_envelope_warnings(self) -> list[LoaderWarning]:
        """FR5c — accessor mirroring TS ``loader.envelopeWarnings`` /
        Java ``loader.getEnvelopeWarnings()``.

        Returns the in-order list of envelope-shaped warnings (typed with a
        ``code`` + ``source`` envelope) produced during parse / merge. The
        legacy string channel (``self.warnings``) is unchanged.
        """
        return list(self.envelope_warnings)


_NODE_SKIPPING_CODES = frozenset({ErrorCode.ERR_UNKNOWN_SUBTYPE, ErrorCode.ERR_UNKNOWN_TYPE})


class MetaDataLoader:
    """Source-polymorphic metadata loader.

    Construct once with a provider list (defaults to ``core_providers`` —
    core types + DB-domain + documentation + template/output domain);
    call ``.load(sources)`` for arbitrary source combinations, or use the
    ``from_*`` class-method factories for the common cases.
    """

    def __init__(
        self,
        providers: list[Provider] | None = None,
        strict: bool = False,
    ) -> None:
        self._registry: TypeRegistry = compose_registry(
            providers if providers is not None else list(core_providers)
        )
        # ADR-0023 — strict load closes the open-attr policy: an authored own
        # @-attr matching no per-type schema and no commonAttr → ERR_UNKNOWN_ATTR
        # (alongside Python's always-on unknown TYPE/SUBTYPE rejection). Defaults
        # False so a downstream app keeps the legacy open-attr behavior; the
        # library's own conformance corpora load strict.
        self._strict: bool = strict

    @property
    def registry(self) -> TypeRegistry:
        return self._registry

    # --- core API ------------------------------------------------------

    def load(self, sources: list[MetaDataSource]) -> LoadResult:
        """Parse -> merge -> super-resolve -> validate -> freeze."""
        # Canonical empty root (matches parse_document's seed).
        result = LoadResult(root=MetaRoot(TYPE_METADATA, SUBTYPE_ROOT, ""))
        roots: list[MetaData] = []

        for src in sources:
            parsed = self._parse_source(src, result.errors)
            if parsed is None:
                continue
            result.errors.extend(parsed.errors)
            result.warnings.extend(parsed.warnings)
            # FR5c — collect envelope-shaped warnings from each parse pass.
            # Today these only arrive from merge sites (see merge_roots);
            # the channel is exposed here for future parser-emitted ones.
            result.envelope_warnings.extend(parsed.envelope_warnings)
            if not parsed.errors or all(
                e.code in _NODE_SKIPPING_CODES for e in parsed.errors
            ):
                # An unknown type/subtype drops only that node; the rest of the tree is
                # intact, so keep it and let the validation passes report what else is
                # wrong in the same load (cross-port: the TS loader does the same).
                roots.append(parsed.root)

        if roots:
            # FR5c — merge_roots is the site that emits ERR_MERGE_CONFLICT
            # into errors and WARN_DUPLICATE_DECLARATION into both channels
            # (legacy string + envelope) so the conformance runner's
            # expected-warnings.json check sees the string forms while
            # downstream tooling can consume the envelope shape.
            result.root = merge_roots(
                roots,
                result.errors,
                result.warnings,
                result.envelope_warnings,
            )
            resolve_supers(result.root, result.errors)

        run_validations(
            result.root,
            self._registry,
            result.errors,
            result.warnings,
            envelope_warnings=result.envelope_warnings,
            strict=self._strict,
        )
        if roots:
            # ADR-0059 R5 -- after the last validation pass, before freeze: resolve every
            # reference once, record its target and rewrite it to its canonical spelling.
            resolve_references(result.root, self._registry)
            # ADR-0076 -- an error that quotes a former name says what the item is called now.
            if result.errors:
                hint = former_name_hints(result.root)
                for e in result.errors:
                    e.message += hint(e.message)
        # The registry's model rules ride on the root, for verify's model-rules gate to run.
        if isinstance(result.root, MetaRoot):
            result.root.model_rules = self._registry.model_rules()
        result.root.freeze()
        return result

    # --- static factories (the 99% case, cross-language consistent) ----

    @classmethod
    def from_directory(
        cls,
        directory: Path | str,
        providers: list[Provider] | None = None,
        exclude: list[str] | None = None,
        recurse: bool = True,
        strict: bool = False,
        libraries: list[str] | None = None,
        discover_naming: bool = True,
    ) -> LoadResult:
        """Load every JSON/YAML file under ``directory`` (recursive by default).

        ``discover_naming`` (ADR-0058) — the loaded root's ``naming`` is read from the
        nearest ``.metaobjects/config.json`` at or above ``directory``, the setting
        ``gen`` and ``verify`` read, so the ObjectManager queries the columns the code
        was generated for. With no such file the ``snake_case`` default applies and a
        ``UserWarning`` says so. :func:`metaobjects.naming.attach_naming` afterwards
        still wins. The CLI passes ``False``: it attaches its own.

        ``strict`` (ADR-0023) — when True, an undeclared own ``@-attr`` →
        ``ERR_UNKNOWN_ATTR``. Defaults False (downstream-friendly open policy).

        ``libraries`` — opt in to MetaObjects-shipped standard metadata packages,
        e.g. ``libraries=["ai"]`` to make ``metaobjects::ai::LlmCallBase`` available
        to ``extends``. Omitted by default: shipping a package nobody asked for would
        put names into every adopter's model.

        Library sources are prepended for a deterministic, TS-matching order — NOT
        because resolution needs it. ``resolve_supers`` runs once after every root has
        merged, so appending resolves identically; do not treat source order here as
        load-bearing.
        """
        loader = cls(providers=providers, strict=strict)
        sources: list[MetaDataSource] = []
        if libraries:
            # Imported lazily — keeps the embedded library module off the import path
            # for the (overwhelmingly common) load that requests no libraries.
            from metaobjects.library import library_sources

            sources.extend(library_sources(libraries))
        sources.extend(
            DirectorySource(directory, exclude=exclude, recurse=recurse).expand()
        )
        result = loader.load(sources)
        if discover_naming:
            _apply_discovered_naming(result, Path(directory))
        return result

    @classmethod
    def from_uris(
        cls,
        uris: list[str],
        providers: list[Provider] | None = None,
        strict: bool = False,
        libraries: list[str] | None = None,
        discover_naming: bool = True,
    ) -> LoadResult:
        """Load metadata from a list of URIs (file:// or http(s)://).

        ``discover_naming`` — see :meth:`from_directory`; the search starts at the
        first ``file://`` URI (or plain path). A load with no file URI has no project
        to find and keeps the default silently.

        ``strict`` (ADR-0023) — see :meth:`from_directory`.

        ``libraries`` — see :meth:`from_directory`; prepended the same way, so a
        caller resolving an explicit file list (e.g. the CLI's
        ``.metaobjects/config.json`` ``sources`` rung) can opt in to a shipped
        library package exactly like a single-directory load can.
        """
        loader = cls(providers=providers, strict=strict)
        sources: list[MetaDataSource] = []
        if libraries:
            from metaobjects.library import library_sources

            sources.extend(library_sources(libraries))
        sources.extend(UriSource(u) for u in uris)
        result = loader.load(sources)
        if discover_naming:
            start = _first_file_location(uris)
            if start is not None:
                _apply_discovered_naming(result, start)
        return result

    @classmethod
    def from_string(
        cls,
        content: str,
        format: MetaDataFormat = MetaDataFormat.JSON,
        providers: list[Provider] | None = None,
        strict: bool = False,
        project_dir: Path | str | None = None,
    ) -> LoadResult:
        """Load metadata from an in-memory string (defaults to JSON).

        ``strict`` (ADR-0023) — see :meth:`from_directory`.

        ``project_dir`` — the project whose ``.metaobjects/config.json`` supplies
        ``naming`` (searched upward from it). Omitted, a string has no project and
        keeps the ``snake_case`` default without a warning.
        """
        loader = cls(providers=providers, strict=strict)
        result = loader.load([InMemoryStringSource(content, format=format)])
        if project_dir is not None:
            _apply_discovered_naming(result, Path(project_dir))
        return result

    # --- internals -----------------------------------------------------

    def _parse_source(
        self, src: MetaDataSource, errors: list[MetaError]
    ) -> ParseResult | None:
        """Read a source's content and dispatch to the JSON or YAML parser.

        Returns ``None`` if the source could not be read or its syntax was
        malformed; the caller appends an error and skips this source from
        the merge set.
        """
        # FR5a / ADR-0009 — top-level envelope for the source. Until the parser
        # walk descends, the offending location is the root (`$`). Matches C#
        # Parser.cs:140 — only fall back to CodeSource when there is no source
        # id at all; "<inline>" is a valid source identifier and must yield a
        # JsonSource so envelope formats remain consistent across error sites.
        envelope: ErrorSource = (
            JsonSource(files=(src.id,), json_path="$")
            if src.id
            else CodeSource.DEFAULT
        )

        try:
            text = src.read()
        except OSError as exc:
            errors.append(MetaError(
                str(exc), ErrorCode.ERR_UNKNOWN, src.id, envelope=envelope,
            ))
            return None

        match src.format:
            case MetaDataFormat.YAML:
                try:
                    return parse_yaml(text, self._registry, source=src.id)
                except ParseError as exc:
                    errors.append(MetaError(
                        str(exc), exc.code, src.id, envelope=envelope,
                    ))
                    return None
            case MetaDataFormat.JSON:
                try:
                    doc = json.loads(text)
                except json.JSONDecodeError as exc:
                    errors.append(MetaError(
                        str(exc), ErrorCode.ERR_MALFORMED_JSON, src.id,
                        envelope=envelope,
                    ))
                    return None
                return parse_document(doc, self._registry, source=src.id)
