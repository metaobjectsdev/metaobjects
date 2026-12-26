"""Renders the :class:`ApiModel` IR into Python-idiomatic api-doc markdown.

One IR, three forms — all derived from the SAME model, never re-derived:

* :func:`render_unit_page`  — a per-unit HUMAN page (entity OR template), symbols
  grouped into ordered sections + the ``**Model / metadata:**`` back-link.
* :func:`render_index`      — the consolidated index (README.md), one bullet per unit.
* :func:`render_agent_api`  — the token-frugal AGENT form (AGENT-API.md), symbols
  grouped under their import line.

PRESENTATION ONLY: every symbol name comes from the IR (which keys off the naming
seam) and every path comes from :mod:`metaobjects.codegen.runtime.api_docs_paths` — the renderer never
re-derives a name or a path. The section order + headings + the back-link literal
mirror the Java / C# renderers so the polyglot doc tree coheres.
"""
from __future__ import annotations

from metaobjects.codegen.writer import CodeWriter

from .api_docs_model import ApiModel, ApiSymbolKind, ApiUnit
from .api_docs_paths import Layout, doc_page_output_path, index_label, surface_cross_href

# Canonical section order per kind (a unit renders only the kinds it carries).
_KIND_ORDER: tuple[ApiSymbolKind, ...] = (
    ApiSymbolKind.MODEL,
    ApiSymbolKind.DATA_ACCESS,
    ApiSymbolKind.REST,
    ApiSymbolKind.VALIDATION,
    ApiSymbolKind.EXTRACTOR,
    ApiSymbolKind.RENDER,
    ApiSymbolKind.PAYLOAD,
    ApiSymbolKind.PROMPT,
    ApiSymbolKind.OUTPUT_PARSER,
    ApiSymbolKind.FILTER,
)

_HEADINGS: dict[ApiSymbolKind, str] = {
    ApiSymbolKind.MODEL: "Model",
    ApiSymbolKind.DATA_ACCESS: "Data access",
    ApiSymbolKind.REST: "REST",
    ApiSymbolKind.VALIDATION: "Validation",
    ApiSymbolKind.EXTRACTOR: "Extractor",
    ApiSymbolKind.RENDER: "Render",
    ApiSymbolKind.PAYLOAD: "Payload",
    ApiSymbolKind.PROMPT: "Prompt",
    ApiSymbolKind.OUTPUT_PARSER: "Output parser",
    ApiSymbolKind.FILTER: "Filter",
}

_SUMMARY_LABELS: dict[ApiSymbolKind, str] = {
    ApiSymbolKind.MODEL: "model",
    ApiSymbolKind.DATA_ACCESS: "data access",
    ApiSymbolKind.REST: "REST",
    ApiSymbolKind.VALIDATION: "validation",
    ApiSymbolKind.EXTRACTOR: "extractor",
    ApiSymbolKind.RENDER: "render",
    ApiSymbolKind.PAYLOAD: "payload",
    ApiSymbolKind.PROMPT: "prompt",
    ApiSymbolKind.OUTPUT_PARSER: "output parser",
    ApiSymbolKind.FILTER: "filter",
}


def _md_cell(text: str) -> str:
    return text.replace("|", "\\|")


def _prose(w: CodeWriter, text: str) -> None:
    """Text that may run over several lines: each line written as it is, at the margin."""
    for line in text.splitlines() or [""]:
        w.line(line)


def render_unit_page(unit: ApiUnit, model_href: str | None) -> str:
    """Render one per-unit human reference page. *model_href* (when non-empty) is a
    pre-computed relative href back to this unit's model/metadata page — the caller
    derives it via :func:`metaobjects.codegen.runtime.api_docs_paths.model_cross_href`; the renderer
    only places it (as the contract ``**Model / metadata:**`` back-link)."""
    w = CodeWriter()
    w.line(f"# {unit.node} API")
    if model_href:
        w.blank()
        w.line(f"**Model / metadata:** [{unit.node}]({model_href})")
    w.blank()
    w.line("> Import paths are relative to the generated package; add it to your Python path.")

    for kind in _KIND_ORDER:
        syms = [s for s in unit.symbols if s.kind == kind]
        if not syms:
            continue
        w.blank()
        w.line(f"## {_HEADINGS[kind]}")
        for sym in syms:
            w.blank()
            w.line(f"### `{sym.signature}`")
            w.blank()
            _prose(w, sym.usage)
            w.blank()
            w.line("```python")
            _prose(w, sym.module)
            w.line("```")
            if sym.returns:
                w.blank()
                w.line(f"Returns: {sym.returns}")
            if sym.fields:
                w.blank()
                w.line("| Field | Type | Required | Notes |")
                w.line("|---|---|---|---|")
                for f in sym.fields:
                    required = "no" if f.optional else "yes"
                    w.line(
                        f"| `{f.name}` | `{_md_cell(f.type)}` | {required} | "
                        f"{_md_cell(f.note or '')} |"
                    )
    if unit.view_groups:
        w.blank()
        w.line("## View groups")
        w.blank()
        for line in unit.view_groups:
            w.line(f"- {line}")
    return w.to_string()


def render_index(model: ApiModel, layout: Layout) -> str:
    """Render the consolidated api index (README.md): one bullet per unit, entities/
    values vs templates. Each unit's href is the relative link from the index to the
    unit's page in the given *layout*."""
    entities = sorted(
        (u for u in model.units if u.kind != "template"), key=lambda u: u.node
    )
    templates = sorted(
        (u for u in model.units if u.kind == "template"), key=lambda u: u.node
    )

    w = CodeWriter()
    w.line("# API Reference")
    w.blank()
    w.line("Generated public API surface, one page per entity and output template.")
    for heading, units in (("Entities", entities), ("Templates", templates)):
        if not units:
            continue
        w.blank()
        w.line(f"## {heading}")
        w.blank()
        for u in units:
            w.line(_index_row(u, layout, units))
    return w.to_string()


def _index_row(unit: ApiUnit, layout: Layout, siblings: list[ApiUnit]) -> str:
    href = surface_cross_href(
        "README.md", doc_page_output_path(layout, unit.package, unit.node)
    )
    # Readable when two units share a short name: the label carries the package.
    label = index_label(unit.node, unit.package, [s.node for s in siblings])
    return f"- [{label}]({href}) — {_summary(unit)} ({len(unit.symbols)} symbols)"


def _summary(unit: ApiUnit) -> str:
    parts: list[str] = []
    for kind in _KIND_ORDER:
        n = sum(1 for s in unit.symbols if s.kind == kind)
        if n == 0:
            continue
        label = _SUMMARY_LABELS[kind]
        parts.append(label if n == 1 else f"{n} {label}")
    return ", ".join(parts) if parts else "no public symbols"


def render_agent_api(model: ApiModel) -> str:
    """Render the condensed agent/LLM form (AGENT-API.md): per unit, symbols grouped
    under a single import-line header then one compact ``` `signature` — usage ``` line
    each. NO prose / field-tables (token budget). Units + symbols keep their IR order."""
    w = CodeWriter()
    w.line("# Agent API Reference")
    w.blank()
    w.line(
        f"Generated Python API reference for {model.project}; call these exactly as "
        "written. Import paths are relative to the generated package."
    )
    for unit in model.units:
        if not unit.symbols:
            continue
        w.blank()
        w.line(f"## {unit.node}")
        groups: dict[str, list[str]] = {}
        for s in unit.symbols:
            groups.setdefault(s.module, []).append(f"- `{s.signature}` — {s.usage}")
        for module, rows in groups.items():
            w.blank()
            w.line(f"`{module}`")
            for row in rows:
                w.line(row)
        if unit.view_groups:
            w.blank()
            w.line("View groups:")
            for line in unit.view_groups:
                w.line(f"- {line}")
    return w.to_string()


class PythonApiDocsRenderer:
    """Object wrapper around the module-level render functions (parity with the
    Java / C# renderer classes; the functions are the canonical entry points)."""

    def render_unit_page(self, unit: ApiUnit, model_href: str | None) -> str:
        return render_unit_page(unit, model_href)

    def render_index(self, model: ApiModel, layout: Layout) -> str:
        return render_index(model, layout)

    def render_agent_api(self, model: ApiModel) -> str:
        return render_agent_api(model)
