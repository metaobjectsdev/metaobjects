package com.metaobjects.generator.kotlin

import com.metaobjects.generator.Generator
import com.metaobjects.metadata.ktx.loadString
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import java.nio.file.Files
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * A column property named after a member of Exposed's `Table` gets a `Column` suffix
 * ([KotlinNaming.safeColumnProperty]), and WHICH names are members depends on the Exposed
 * version the output targets. `options` and `storageParameters` are `Table` properties only
 * in Exposed 1.x (checked with `javap` against exposed-core 0.55.0 and 1.3.1), so they are
 * reserved only under `exposedApi=1`: under 0.x a property of that name compiles, and
 * renaming it would change working generated code.
 */
class KotlinReservedTableMembersTest {

    private val model = """{
      "metadata.root": { "package": "acme::shop", "children": [
        { "object.entity": { "name": "Plan", "children": [
            { "source.rdb": { "@table": "plans" } },
            { "field.long": { "name": "id" } },
            { "field.string": { "name": "options" } },
            { "field.string": { "name": "storageParameters" } },
            { "field.string": { "name": "schemaName" } },
            { "field.string": { "name": "title" } },
            { "identity.primary": { "name": "id", "@fields": ["id"], "@generation": "increment" } },
            { "identity.secondary": { "name": "by_options", "@fields": ["options"] } },
            { "measure.aggregate": { "name": "options", "@agg": "count", "@of": "Plan.id" } }
        ] } },
        { "object.report": { "name": "PlanTotals", "@from": "Plan", "@measures": ["options"],
            "children": [ { "source.rdb": { "@kind": "view", "@view": "v_plan_totals" } } ] } }
      ] }
    }"""

    private fun emit(
        exposedApi: String?,
        gen: Generator = KotlinExposedTableGenerator(),
        extraArgs: Map<String, String> = emptyMap(),
    ): Map<String, String> {
        val outDir = Files.createTempDirectory("reserved-members-")
        try {
            val args = mapOf("outputDir" to outDir.toString(), "packageName" to "acme.shop") +
                extraArgs +
                (exposedApi?.let { mapOf("exposedApi" to it) } ?: emptyMap())
            gen.setArgs(args)
            gen.execute(loadString("reserved-members", model))
            return Files.walk(outDir).use { s ->
                s.filter { it.isRegularFile() }.toList().associate { outDir.relativize(it).toString() to it.readText() }
            }
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `the helper reserves the 1x-only members in 1x mode alone`() {
        for (name in listOf("options", "storageParameters")) {
            assertEquals(name, KotlinNaming.safeColumnProperty(name))
            assertEquals(name, KotlinNaming.safeColumnProperty(name, ExposedApi.V0))
            assertEquals(name + "Column", KotlinNaming.safeColumnProperty(name, ExposedApi.V1))
        }
        // A member of Table in both versions is reserved in both.
        for (api in ExposedApi.values()) {
            assertEquals("schemaNameColumn", KotlinNaming.safeColumnProperty("schemaName", api))
            assertEquals("sourceColumn", KotlinNaming.safeColumnProperty("source", api))
            assertEquals("title", KotlinNaming.safeColumnProperty("title", api))
        }
    }

    @Test
    fun `under Exposed 0x a field named options keeps its property name`() {
        for (api in listOf(null, "0")) {
            val table = emit(api).getValue("acme/shop/PlanTable.kt")
            assertTrue("    val options = text(\"options\").nullable()\n" in table, table)
            assertTrue("    val storageParameters = text(\"storage_parameters\").nullable()\n" in table, table)
            assertTrue("uniqueIndex(\"by_options\", options)" in table, table)
            assertFalse("optionsColumn" in table, table)
            assertFalse("storageParametersColumn" in table, table)
            // schemaName is a Table member in 0.x too.
            assertTrue("    val schemaNameColumn = text(\"schema_name\").nullable()\n" in table, table)
            val report = emit(api).getValue("acme/shop/PlanTotalsTable.kt")
            assertTrue("    val options = long(\"options\")\n" in report, report)
        }
    }

    @Test
    fun `under Exposed 1x a field named options gets the suffixed property, declared and referenced`() {
        val files = emit("1")
        val table = files.getValue("acme/shop/PlanTable.kt")
        // The physical column keeps its name; only the Kotlin property is renamed.
        assertTrue("    val optionsColumn = text(\"options\").nullable()\n" in table, table)
        assertTrue("    val storageParametersColumn = text(\"storage_parameters\").nullable()\n" in table, table)
        assertTrue("uniqueIndex(\"by_options\", optionsColumn)" in table, table)
        assertFalse("val options =" in table, table)
        assertTrue("    val schemaNameColumn = text(\"schema_name\").nullable()\n" in table, table)
        val report = files.getValue("acme/shop/PlanTotalsTable.kt")
        assertTrue("    val optionsColumn = long(\"options\")\n" in report, report)
    }

    @Test
    fun `the controller's sort dispatch references the property the table declares, per mode`() {
        val v0 = emit(null, KotlinSpringControllerGenerator()).values.joinToString("\n")
        assertTrue("\"options\" to PlanTable.options" in v0, v0)
        val v1 = emit("1", KotlinSpringControllerGenerator()).values.joinToString("\n")
        assertTrue("\"options\" to PlanTable.optionsColumn" in v1, v1)
    }

    /**
     * Every name in [KotlinNaming.RESERVED_TABLE_MEMBERS] collides with an Exposed `Table`
     * supertype member, so the table generator emits `<name>Column`. Every generator that
     * references a table column (controller CRUD / TPH / M:N, repository, relations) must use
     * [KotlinNaming.safeColumnProperty] so the generated Kotlin compiles as one unit.
     */
    @OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
    @Test
    fun `every reserved Table member compiles across entity, table, filter, controller, repository, and relations`() {
        val reservedFields = KotlinNaming.RESERVED_TABLE_MEMBERS.sorted().joinToString(",\n") { name ->
            val req = if (name == "source") """, "@required": true""" else ""
            """{ "field.string": { "name": "$name", "@maxLength": 64, "@filterable": true$req } }"""
        }
        val fullModel = """{
          "metadata.root": { "package": "acme::catalog", "children": [
            { "object.entity": { "name": "CatalogEntry", "children": [
                { "source.rdb": { "@table": "catalog_entries" } },
                { "field.long": { "name": "id" } },
                $reservedFields,
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
                { "identity.secondary": { "name": "by_source", "@fields": ["source"] } },
                { "relationship.association": { "name": "tags", "@cardinality": "many", "@objectRef": "acme::catalog::CatalogTag", "@through": "acme::catalog::EntryTag" } }
            ] } },
            { "object.entity": { "name": "CatalogTag", "children": [
                { "source.rdb": { "@table": "catalog_tags" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "source", "@required": true, "@filterable": true } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
            ] } },
            { "object.entity": { "name": "EntryTag", "children": [
                { "source.rdb": { "@table": "entry_tags" } },
                { "field.long": { "name": "id" } },
                { "field.long": { "name": "source", "@required": true } },
                { "field.long": { "name": "columns", "@required": true } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
                { "identity.reference": { "name": "entry_ref", "@fields": ["source"], "@references": "acme::catalog::CatalogEntry" } },
                { "identity.reference": { "name": "tag_ref", "@fields": ["columns"], "@references": "acme::catalog::CatalogTag" } }
            ] } },
            { "object.entity": { "name": "ReservedPk", "children": [
                { "source.rdb": { "@table": "reserved_pks" } },
                { "field.long": { "name": "index" } },
                { "field.timestamp": { "name": "ddl", "@autoSet": "onCreate" } },
                { "field.timestamp": { "name": "sequences", "@autoSet": "onUpdate" } },
                { "identity.primary": { "name": "pk", "@fields": ["index"], "@generation": "assigned" } }
            ] } },
            { "object.entity": { "name": "Event", "@discriminator": "source", "children": [
                { "source.rdb": { "@table": "events" } },
                { "field.long": { "name": "id" } },
                { "field.enum": { "name": "source", "@values": ["Click", "View"], "@required": true } },
                { "field.string": { "name": "fields", "@required": true, "@filterable": true } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
            ] } },
            { "object.entity": { "name": "ClickEvent", "extends": "acme::catalog::Event", "@discriminatorValue": "Click", "children": [
                { "field.string": { "name": "columns", "@filterable": true } }
            ] } },
            { "object.entity": { "name": "ViewEvent", "extends": "acme::catalog::Event", "@discriminatorValue": "View", "children": [
                { "field.string": { "name": "index", "@filterable": true } }
            ] } }
          ] }
        }"""

        val outDir = Files.createTempDirectory("reserved-members-compile-")
        try {
            val loader = loadString("reserved-members-compile", fullModel)
            val baseArgs = mapOf("outputDir" to outDir.toString())
            for (g in listOf(
                KotlinEntityGenerator(),
                KotlinExposedTableGenerator(),
                KotlinFilterAllowlistGenerator(),
                KotlinRelationsGenerator(),
                KotlinSpringControllerGenerator(),
            )) {
                g.setArgs(baseArgs)
                g.execute(loader)
            }
            KotlinRepositoryGenerator().apply {
                setArgs(baseArgs + mapOf(
                    "emitFindAll" to "true",
                    "emitIndexFinders" to "true",
                    "emitColumnWriter" to "true",
                ))
                execute(loader)
            }

            val sources = Files.walk(outDir).use { walk ->
                walk.filter { it.isRegularFile() }.sorted()
                    .map { SourceFile.kotlin(outDir.relativize(it).toString().replace('/', '_'), it.readText()) }
                    .toList()
            }
            val result = KotlinCompilation().apply {
                this.sources = sources
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(
                KotlinCompilation.ExitCode.OK,
                result.exitCode,
                "generated Kotlin for RESERVED_TABLE_MEMBERS failed to compile:\n${result.messages}",
            )
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `under Exposed 1x, controller and repository reference optionsColumn and storageParametersColumn everywhere`() {
        val controller = emit("1", KotlinSpringControllerGenerator()).getValue("acme/shop/PlanController.kt")
        val repo = emit(
            "1",
            KotlinRepositoryGenerator(),
            extraArgs = mapOf("emitIndexFinders" to "true", "emitColumnWriter" to "true"),
        ).getValue("acme/shop/PlanRepositoryBase.kt")

        for (name in KotlinNaming.RESERVED_TABLE_MEMBERS_EXPOSED_1X) {
            val suffixed = "${name}Column"
            assertTrue("PlanTable.$suffixed" in controller, "controller missing PlanTable.$suffixed:\n$controller")
            assertFalse("PlanTable.$name]" in controller, "controller still has bare PlanTable.$name]:\n$controller")
            assertFalse("PlanTable.$name " in controller, "controller still has bare PlanTable.$name :\n$controller")
            assertTrue("PlanTable.$suffixed" in repo, "repository missing PlanTable.$suffixed:\n$repo")
            assertFalse("PlanTable.$name]" in repo, "repository still has bare PlanTable.$name]:\n$repo")
            assertFalse("PlanTable.$name " in repo, "repository still has bare PlanTable.$name :\n$repo")
        }
    }
}
