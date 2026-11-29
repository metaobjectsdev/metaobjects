package com.metaobjects.codegen.kotlin.apidocs

import com.metaobjects.generator.kotlin.apidocs.ApiSymbol
import com.metaobjects.generator.kotlin.apidocs.ApiSymbolKind
import com.metaobjects.generator.kotlin.apidocs.ApiUnit
import com.metaobjects.generator.kotlin.apidocs.DocsPaths
import com.metaobjects.generator.kotlin.apidocs.FieldShape
import com.metaobjects.generator.kotlin.apidocs.KotlinApiDocsRenderer
import com.metaobjects.generator.kotlin.apidocs.KotlinApiModel
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * The api-docs renderer's three pages (unit page, index, agent form) over a hand-built model that
 * reaches every branch: every symbol kind, a field table with a `|` in a type and a null note, a
 * symbol with and without `returns`, an entity and a template unit, a unit with no symbols, and
 * both page layouts. The snapshots are the bytes the renderer wrote when it concatenated
 * Markdown by hand, so moving it onto the code writer is held to byte-identical output.
 * Regenerate deliberately with `-Dapidocs.snapshot.update=true`.
 */
class KotlinApiDocsRendererSnapshotKtTest {

    private fun sym(
        kind: ApiSymbolKind, name: String, importLine: String, returns: String? = null,
        fields: List<FieldShape> = emptyList(),
    ) = ApiSymbol(
        name = name, kind = kind, importLine = importLine,
        signature = "fun $name()", usage = "Use $name for ${kind.name.lowercase()}.",
        returns = returns, fields = fields,
    )

    private val model = KotlinApiModel(
        "shop",
        listOf(
            ApiUnit(
                "Order", "acme::shop", "entity",
                ApiSymbolKind.entries.mapIndexed { i, k ->
                    sym(
                        k, "sym$i", "import acme.shop.${if (i % 2 == 0) "Order" else "OrderTable"}",
                        returns = if (i % 3 == 0) "List<Order>" else null,
                        fields = if (i == 0) listOf(
                            FieldShape("id", "Long", false),
                            FieldShape("status", "OrderStatus | null", true, "one of: new | paid"),
                            FieldShape("memo", "String", true, null),
                        ) else emptyList(),
                    )
                },
            ),
            ApiUnit("Empty", "acme::shop", "entity", emptyList()),
            ApiUnit("Invoice", "acme::billing", "entity", listOf(sym(ApiSymbolKind.MODEL, "inv", "import acme.billing.Invoice"))),
            ApiUnit(
                "CoachNote", "acme::shop", "template",
                listOf(
                    sym(ApiSymbolKind.PROMPT, "p", "import acme.shop.CoachNoteResponseFormat"),
                    sym(ApiSymbolKind.OUTPUT_PARSER, "q", "import acme.shop.CoachNoteParser"),
                    sym(ApiSymbolKind.OUTPUT_PARSER, "r", "import acme.shop.CoachNoteParser"),
                ),
            ),
        ),
    )

    private val snapDir: Path = Path.of(System.getProperty("user.dir"))
        .resolve("src/test/resources/snapshots/api-docs-renderer")

    private fun check(file: String, actual: String) {
        val p = snapDir.resolve(file)
        if (System.getProperty("apidocs.snapshot.update") == "true") {
            Files.createDirectories(snapDir)
            Files.writeString(p, actual)
        }
        assertEquals(Files.readString(p), actual, file)
    }

    @Test
    fun `the renderer's pages are byte-stable`() {
        val r = KotlinApiDocsRenderer()
        for (u in model.units) {
            check("unit-${u.pkg.replace("::", "-")}-${u.node}.md", r.renderUnitPage(u, "../model/${u.node}.md"))
        }
        check("unit-no-backlink.md", r.renderUnitPage(model.units[0], null))
        check("unit-empty-backlink.md", r.renderUnitPage(model.units[1], ""))
        check("index-package.md", r.renderIndex(model, DocsPaths.Layout.PACKAGE))
        check("index-flat.md", r.renderIndex(model, DocsPaths.Layout.FLAT))
        check("index-empty.md", r.renderIndex(KotlinApiModel("p", emptyList()), DocsPaths.Layout.FLAT))
        check("agent.md", r.renderAgentApi(model))
        check("agent-empty.md", r.renderAgentApi(KotlinApiModel("p", emptyList())))
    }
}
