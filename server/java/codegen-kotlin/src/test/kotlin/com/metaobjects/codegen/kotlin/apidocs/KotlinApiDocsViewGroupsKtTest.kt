package com.metaobjects.codegen.kotlin.apidocs

import com.metaobjects.generator.kotlin.apidocs.KotlinApiDocsRenderer
import com.metaobjects.generator.kotlin.apidocs.KotlinApiModel
import com.metaobjects.generator.kotlin.apidocs.KotlinApiModelBuilder
import com.metaobjects.loader.InMemoryStringSource
import com.metaobjects.loader.LoaderOptions
import com.metaobjects.loader.MetaDataLoader
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** View groups in Kotlin api-docs (per-unit pages and AGENT-API.md). */
class KotlinApiDocsViewGroupsKtTest {

    private fun repoRoot(): Path {
        var p: Path? = Path.of("").toAbsolutePath()
        while (p != null) {
            if (Files.isDirectory(p.resolve("fixtures")) && Files.isDirectory(p.resolve("server"))) {
                return p
            }
            p = p.parent
        }
        error("repo root not found")
    }

    private fun buildFrom(caseName: String, fileName: String): KotlinApiModel {
        val file = repoRoot()
            .resolve("fixtures/docs-page-conformance/cases")
            .resolve(caseName)
            .resolve("input")
            .resolve(fileName)
        val content = Files.readString(file, StandardCharsets.UTF_8)
        val loader = MetaDataLoader(
            LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "kotlin-apidocs-groups-$caseName",
        )
        loader.init()
        loader.load(listOf(InMemoryStringSource(content, fileName)))
        assertTrue(loader.errors.isEmpty(), "load errors: ${loader.errors}")
        return KotlinApiModelBuilder().build(loader, "shop")
    }

    @Test
    fun `api-docs list written inherited replaced and extended view groups`() {
        val model = buildFrom("schema-view-groups", "meta.shop.json")
        val renderer = KotlinApiDocsRenderer()

        val orderPage = renderer.renderUnitPage(model.units.single { it.node == "Order" }, null)
        assertTrue(orderPage.contains("## View groups"))
        assertTrue(orderPage.contains("- `stamps` · views: `createdAt`, `updatedAt`"))
        assertTrue(
            orderPage.contains(
                "- `list` · views: `id`, `id.link`, `orderNumber`, `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
            ),
        )
        assertTrue(
            orderPage.contains(
                "- `create` · views: `id`, `orderNumber`, `customerId`, `email.entry`, `notes`, `secretToken` · accepts: `orderNumber`, `customerId`, `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
            ),
        )
        assertTrue(
            orderPage.contains(
                "- `update` · views: `orderNumber`, `email.entry`, `updatedAt` · accepts: `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
            ),
        )
        assertFalse(orderPage.contains("- `view` ·"))
        assertFalse(orderPage.contains("- `choice` ·"))

        val priorityPage = renderer.renderUnitPage(model.units.single { it.node == "PriorityOrder" }, null)
        assertTrue(
            priorityPage.contains(
                "- `update` · views: `email.entry`, `expediteCode` · accepts: `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
            ),
        )
        assertTrue(
            priorityPage.contains(
                "- `brief` · views: `id`, `id.link`, `orderNumber`, `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
            ),
        )

        val tagPage = renderer.renderUnitPage(model.units.single { it.node == "Tag" }, null)
        assertFalse(tagPage.contains("## View groups"))

        val agent = renderer.renderAgentApi(model)
        assertTrue(agent.contains("View groups:"))
        assertTrue(
            agent.contains(
                "- `update` · views: `orderNumber`, `email.entry`, `updatedAt` · accepts: `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
            ),
        )
        val tagSection = agent.substring(agent.indexOf("## Tag"))
        assertFalse(tagSection.contains("View groups:"))
    }

    @Test
    fun `model without groups emits no view groups section`() {
        val model = buildFrom("schema-model", "meta.fleet.json")
        val renderer = KotlinApiDocsRenderer()
        for (u in model.units) {
            assertFalse(renderer.renderUnitPage(u, null).contains("View groups"))
        }
        assertFalse(renderer.renderAgentApi(model).contains("View groups"))
    }
}
