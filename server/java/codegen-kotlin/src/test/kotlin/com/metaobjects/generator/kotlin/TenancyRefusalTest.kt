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

/** ADR-0072 section 6: this port refuses to generate data access when the project sets `tenancy`. */
class TenancyRefusalTest {

    private val project: Path = Files.createTempDirectory("kotlin-tenancy")

    @AfterTest
    fun cleanUp() {
        project.toFile().deleteRecursively()
    }

    /** The project the loader walks up from: the setting is read from its `.metaobjects/config.json`. */
    private fun load(): MetaDataLoader {
        Files.createDirectories(project.resolve(".metaobjects")).resolve("config.json").writeText(
            """{ "schema_version": 1, "tenancy": { "tenant": "acme::shop::Item" }, "verify": { "tenancy": { "globalKeys": [] } } }""",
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
    fun `refuses every data access generator and writes nothing`() {
        val loader = load()
        for (g in listOf(
            KotlinRepositoryGenerator(), KotlinSpringControllerGenerator(), KotlinServiceGenerator(),
            KotlinServiceRoutesGenerator(), KotlinReportExportGenerator(), KotlinStoredProcGenerator(),
            KotlinRelationsGenerator(),
        )) {
            val name = g.javaClass.simpleName
            val out = Files.createDirectories(project.resolve("out-$name"))
            g.setArgs(mapOf("outputDir" to out.toString()))
            val e = assertFailsWith<GeneratorException>(name) { g.execute(loader) }
            assertTrue(e.message!!.contains("`tenancy` is set in .metaobjects/config.json"), e.message)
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
