package com.metaobjects.generator.kotlin

import com.metaobjects.generator.GeneratorException
import com.metaobjects.loader.MetaDataLoader
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.isRegularFile
import kotlin.io.path.writeText
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** ADR-0072 section 6: this port refuses to generate data access when the project sets `tenancy`,
 * and ADR-0073 when `api.rowCheck` is on. Also verifies the removed `appendOnly` config key is
 * refused at config load naming `@appendOnly` (ADR-0074). */
class TenancyRefusalTest {

    private val project: Path = Files.createTempDirectory("kotlin-tenancy")

    @AfterTest
    fun cleanUp() {
        project.toFile().deleteRecursively()
    }

    /** The project the loader walks up from: the setting is read from its `.metaobjects/config.json`. */
    private fun load(
        setting: String = """"tenancy": { "tenant": "acme::shop::Item" }, "verify": { "tenancy": { "globalKeys": [] } }""",
    ): MetaDataLoader {
        Files.createDirectories(project.resolve(".metaobjects")).resolve("config.json").writeText(
            """{ "schema_version": 1, $setting }""",
        )
        val meta = Files.createDirectories(project.resolve("metaobjects"))
        meta.resolve("meta.shop.json").writeText(
            """
            { "metadata.root": { "package": "acme::shop", "children": [
              { "object.entity": { "name": "Item", "children": [
                { "source.rdb": { "@table": "items" } },
                { "field.long": { "name": "id" } },
                { "identity.primary": { "name": "pk", "@fields": "id" } }
              ]}}
            ]}}
            """.trimIndent(),
        )
        return MetaDataLoader.fromDirectory("tenancy", meta)
    }

    private fun filesIn(dir: Path): Int = Files.walk(dir).use { s -> s.filter { it.isRegularFile() }.toList().size }

    @Test
    fun `refuses every data access generator and writes nothing`() =
        assertRefused(load(), "the setting \"tenancy\" in .metaobjects/config.json is not available in Kotlin.")

    @Test
    fun `refuses removed appendOnly config key naming the word`() {
        val e = assertFailsWith<Exception> { load(""""appendOnly": ["acme::shop::Item"]""") }
        val full = generateSequence<Throwable>(e) { it.cause }.mapNotNull { it.message }.joinToString("\n")
        assertTrue(full.contains("@appendOnly"), full)
    }

    @Test
    fun `refuses every data access generator when the row check is on`() =
        assertRefused(
            load(""""api": { "guard": "required", "rowCheck": "on" }"""),
            "the setting \"api.rowCheck\" in .metaobjects/config.json is not available in Kotlin.",
        )

    private fun assertRefused(loader: MetaDataLoader, reason: String) {
        for (g in listOf(
            KotlinRepositoryGenerator(), KotlinSpringControllerGenerator(), KotlinServiceGenerator(),
            KotlinServiceRoutesGenerator(), KotlinReportExportGenerator(), KotlinStoredProcGenerator(),
            KotlinRelationsGenerator(),
        )) {
            val name = g.javaClass.simpleName
            val out = Files.createDirectories(project.resolve("out-$name"))
            g.setArgs(mapOf("outputDir" to out.toString()))
            val e = assertFailsWith<GeneratorException>(name) { g.execute(loader) }
            assertTrue(e.message!!.contains(reason), e.message)
            assertTrue(e.message!!.contains(name), e.message)
            assertEquals(0, filesIn(out))
        }
    }

    @Test
    fun `still generates the entities and tables`() {
        val loader = load()
        val out = Files.createDirectories(project.resolve("out"))
        for (g in listOf(KotlinEntityGenerator(), KotlinExposedTableGenerator())) {
            g.setArgs(mapOf("outputDir" to out.toString()))
            g.execute(loader)
        }
        assertTrue(filesIn(out) >= 2)
    }
}
