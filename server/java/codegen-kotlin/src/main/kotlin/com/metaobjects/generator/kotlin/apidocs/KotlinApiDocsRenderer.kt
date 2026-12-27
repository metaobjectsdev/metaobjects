package com.metaobjects.generator.kotlin.apidocs

import com.metaobjects.generator.kotlin.writer.KotlinWriter

/**
 * Renders the [KotlinApiModel] IR into Kotlin-idiomatic api-doc markdown.
 *
 * One IR, three forms — all derived from the SAME model, never re-derived:
 * - [renderUnitPage] — a per-unit HUMAN page (entity OR template), symbols grouped into ordered
 *   sections + the `**Model / metadata:**` back-link.
 * - [renderIndex] — the consolidated index (README.md), one bullet per unit.
 * - [renderAgentApi] — the token-frugal AGENT form (AGENT-API.md), symbols grouped under their
 *   import line.
 *
 * PRESENTATION ONLY: every symbol name comes from the IR (which keys off the
 * [com.metaobjects.generator.kotlin.KotlinNaming] seam) and every path comes from [DocsPaths] —
 * the renderer never re-derives a name or a path. The section order + headings + the back-link
 * literal mirror the Java / C# / Python renderers so the polyglot doc tree coheres.
 *
 * Every page is laid out by [KotlinWriter] (ADR-0063): a line is `line(...)`, a blank line is
 * `blank()` (which never stacks, so a section that renders nothing leaves no double gap).
 */
class KotlinApiDocsRenderer {

    private companion object {
        // Canonical section order per kind (a unit renders only the kinds it carries). Matches the
        // Java KIND_ORDER. DTO/TRACE are present in the order for cross-port parity even though the
        // Kotlin builder never emits them (see KotlinApiModelBuilder).
        val KIND_ORDER = listOf(
            ApiSymbolKind.MODEL,
            ApiSymbolKind.DTO,
            ApiSymbolKind.DATA_ACCESS,
            ApiSymbolKind.REST,
            ApiSymbolKind.VALIDATION,
            ApiSymbolKind.EXTRACTOR,
            ApiSymbolKind.RENDER,
            ApiSymbolKind.PAYLOAD,
            ApiSymbolKind.PROMPT,
            ApiSymbolKind.OUTPUT_PARSER,
            ApiSymbolKind.FILTER,
            ApiSymbolKind.TRACE,
        )

        fun heading(kind: ApiSymbolKind): String = when (kind) {
            ApiSymbolKind.MODEL -> "Model"
            ApiSymbolKind.DTO -> "DTO"
            ApiSymbolKind.DATA_ACCESS -> "Data access"
            ApiSymbolKind.REST -> "REST"
            ApiSymbolKind.VALIDATION -> "Validation"
            ApiSymbolKind.EXTRACTOR -> "Extractor"
            ApiSymbolKind.RENDER -> "Render"
            ApiSymbolKind.PAYLOAD -> "Payload"
            ApiSymbolKind.PROMPT -> "Prompt"
            ApiSymbolKind.OUTPUT_PARSER -> "Output parser"
            ApiSymbolKind.FILTER -> "Filter"
            ApiSymbolKind.TRACE -> "Trace"
        }

        fun summaryLabel(kind: ApiSymbolKind): String = when (kind) {
            ApiSymbolKind.MODEL -> "model"
            ApiSymbolKind.DTO -> "DTO"
            ApiSymbolKind.DATA_ACCESS -> "data access"
            ApiSymbolKind.REST -> "REST"
            ApiSymbolKind.VALIDATION -> "validation"
            ApiSymbolKind.EXTRACTOR -> "extractor"
            ApiSymbolKind.RENDER -> "render"
            ApiSymbolKind.PAYLOAD -> "payload"
            ApiSymbolKind.PROMPT -> "prompt"
            ApiSymbolKind.OUTPUT_PARSER -> "output parser"
            ApiSymbolKind.FILTER -> "filter"
            ApiSymbolKind.TRACE -> "trace"
        }

        fun mdCell(text: String): String = text.replace("|", "\\|")
    }

    // ------------------------------------------------------------------------
    // Per-unit HUMAN page.
    // ------------------------------------------------------------------------

    /**
     * Render one per-unit human reference page. [modelHref] (when non-null/empty) is a pre-computed
     * relative href back to this unit's model/metadata page — the caller derives it via
     * [DocsPaths.modelCrossHref]; the renderer only places it (as the contract
     * `**Model / metadata:**` back-link).
     */
    fun renderUnitPage(unit: ApiUnit, modelHref: String?): String {
        val w = KotlinWriter()
        w.line("# ", unit.node, " API")
        if (!modelHref.isNullOrEmpty()) {
            w.blank()
            w.line("**Model / metadata:** [", unit.node, "](", modelHref, ")")
        }
        w.blank()
        w.line("> Imports are package-qualified Kotlin types in the generated source set.")

        for (kind in KIND_ORDER) {
            val syms = unit.symbols.filter { it.kind == kind }
            if (syms.isEmpty()) continue
            w.blank()
            w.line("## ", heading(kind))
            for (sym in syms) {
                w.blank()
                w.line("### `", sym.signature, "`")
                w.blank()
                w.line(sym.usage)
                w.blank()
                w.line("```kotlin")
                w.line(sym.importLine)
                w.line("```")
                if (!sym.returns.isNullOrEmpty()) {
                    w.blank()
                    w.line("Returns: ", sym.returns)
                }
                if (sym.fields.isNotEmpty()) {
                    w.blank()
                    w.line("| Field | Type | Required | Notes |")
                    w.line("|---|---|---|---|")
                    for (f in sym.fields) {
                        w.line(
                            "| `", f.name, "` | `", mdCell(f.type), "` | ", if (f.optional) "no" else "yes", " | ",
                            mdCell(f.note ?: ""), " |",
                        )
                    }
                }
            }
        }
        if (unit.viewGroups.isNotEmpty()) {
            w.blank()
            w.line("## View groups")
            w.blank()
            for (line in unit.viewGroups) w.line("- ", line)
        }
        return w.toString()
    }

    // ------------------------------------------------------------------------
    // Consolidated index (README.md).
    // ------------------------------------------------------------------------

    /**
     * Render the consolidated api index (one bullet per unit, entities/values vs templates), at the
     * api root (`README.md`). Each unit's href is the relative link from the index to the unit's
     * page in the given [layout].
     */
    fun renderIndex(model: KotlinApiModel, layout: DocsPaths.Layout): String {
        val entities = model.units.filter { it.kind != "template" }.sortedBy { it.node }
        val templates = model.units.filter { it.kind == "template" }.sortedBy { it.node }

        val w = KotlinWriter()
        w.line("# API Reference")
        w.blank()
        w.line("Generated public API surface, one page per entity and output template.")
        if (entities.isNotEmpty()) {
            w.blank()
            w.line("## Entities")
            w.blank()
            for (u in entities) writeIndexRow(w, u, layout, entities)
        }
        if (templates.isNotEmpty()) {
            w.blank()
            w.line("## Templates")
            w.blank()
            for (u in templates) writeIndexRow(w, u, layout, templates)
        }
        return w.toString()
    }

    private fun writeIndexRow(w: KotlinWriter, u: ApiUnit, layout: DocsPaths.Layout, siblings: List<ApiUnit>) {
        val href = DocsPaths.surfaceCrossHref("README.md", DocsPaths.docPageOutputPath(layout, u.pkg, u.node))
        // Readable when two units share a short name: the label carries the package.
        val label = DocsPaths.indexLabel(u.node, u.pkg, siblings.map { it.node })
        w.line("- [", label, "](", href, ") — ", summary(u), " (", u.symbols.size.toString(), " symbols)")
    }

    private fun summary(unit: ApiUnit): String {
        val parts = mutableListOf<String>()
        for (kind in KIND_ORDER) {
            val n = unit.symbols.count { it.kind == kind }
            if (n == 0) continue
            val label = summaryLabel(kind)
            parts.add(if (n == 1) label else "$n $label")
        }
        return if (parts.isEmpty()) "no public symbols" else parts.joinToString(", ")
    }

    // ------------------------------------------------------------------------
    // Condensed AGENT form (AGENT-API.md).
    // ------------------------------------------------------------------------

    /**
     * Render the condensed agent/LLM form: per unit, symbols grouped under a single import-line
     * header then one compact `` `signature` — usage `` line each. NO prose / field-tables (token
     * budget). Units + symbols keep their IR order.
     */
    fun renderAgentApi(model: KotlinApiModel): String {
        val w = KotlinWriter()
        w.line("# Agent API Reference")
        w.blank()
        w.line(
            "Generated Kotlin API reference for ", model.project,
            "; call these exactly as written. Imports are package-qualified in the generated source set.",
        )
        for (u in model.units) {
            if (u.symbols.isEmpty()) continue
            w.blank()
            w.line("## ", u.node)
            val groups = LinkedHashMap<String, MutableList<ApiSymbol>>()
            for (s in u.symbols) groups.getOrPut(s.importLine) { mutableListOf() }.add(s)
            for ((importLine, syms) in groups) {
                w.blank()
                w.line("`", importLine, "`")
                for (s in syms) w.line("- `", s.signature, "` — ", s.usage)
            }
            if (u.viewGroups.isNotEmpty()) {
                w.blank()
                w.line("View groups:")
                for (line in u.viewGroups) w.line("- ", line)
            }
        }
        return w.toString()
    }
}
