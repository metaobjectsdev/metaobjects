package com.metaobjects.generator.kotlin

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.generator.GeneratorException
import com.metaobjects.loader.MetaDataLoader
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import com.metaobjects.testsupport.Proof

/**
 * Kotlin lane of `fixtures/api-field-names-conformance`: loads, generates (Entity, ExposedTable,
 * Names, Repository), compiles via KotlinCompilation, checks database column names, round-trips
 * JSON preserving original wire names, and refuses post-escape member collisions naming both fields.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class KotlinApiFieldNamesConformanceTest {

    private val mapper = ObjectMapper().findAndRegisterModules().registerKotlinModule()

    private fun corpusRoot(): Path {
        var dir = Path.of("").toAbsolutePath()
        while (dir != null) {
            val candidate = dir.resolve("fixtures/api-field-names-conformance")
            if (Files.isDirectory(candidate)) return candidate
            dir = dir.parent
        }
        error("could not locate fixtures/api-field-names-conformance")
    }

    @Test
    fun `loads generates compiles and round trips original wire names`() {
        val corpus = corpusRoot()
        val loader = MetaDataLoader.fromUris(
            "kotlin-api-field-names",
            listOf(corpus.resolve("model/meta.api-fields.json").toUri()),
        )
        assertTrue(loader.errors.isEmpty(), "expected zero load errors, got: ${loader.errors}")

        val outDir = Files.createTempDirectory("kt-api-field-names-")
        try {
            val args = mapOf("outputDir" to outDir.toString())
            KotlinNamesGenerator().apply { setArgs(args); execute(loader) }
            KotlinEntityGenerator().apply { setArgs(args); execute(loader) }
            KotlinExposedTableGenerator().apply { setArgs(args); execute(loader) }
            KotlinRepositoryGenerator().apply { setArgs(args); execute(loader) }

            val emitted = Files.walk(outDir)
                .filter { it.isRegularFile() && it.fileName.toString().endsWith(".kt") }
                .sorted()
                .toList()
            val sources = emitted.map { p -> SourceFile.kotlin(p.fileName.toString(), p.readText()) }

            val result = KotlinCompilation().apply {
                this.sources = sources
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(
                KotlinCompilation.ExitCode.OK,
                result.exitCode,
                "generated Kotlin failed to compile:\n${result.messages}\n\n" +
                    emitted.joinToString("\n\n") { "=== ${it.fileName} ===\n${it.readText()}" },
            )

            val payload = mapper.readTree(corpus.resolve("payload.json").readText())
            val itemJson = payload.get("Item")
            val recordJson = payload.get("Record")
            val expectedCols = payload.get("expectedColumns")

            val itemClass = result.classLoader.loadClass("acme.api.Item")
            val item = mapper.treeToValue(itemJson, itemClass)
            val itemRoundTrip = mapper.readTree(mapper.writeValueAsString(item))
            assertEquals(itemJson, itemRoundTrip, "Item JSON round-trip must preserve original wire names and values")

            val recordClass = result.classLoader.loadClass("acme.api.Record")
            val record = mapper.treeToValue(recordJson, recordClass)
            val recordRoundTrip = mapper.readTree(mapper.writeValueAsString(record))
            assertEquals(recordJson, recordRoundTrip, "Record JSON round-trip must preserve original wire names and values")

            val recordNamesClass = result.classLoader.loadClass("acme.api.RecordNames")
            val instance = recordNamesClass.getField("INSTANCE").get(null)
            @Suppress("UNCHECKED_CAST")
            val colsByField = recordNamesClass.getMethod("getCOLUMNS_BY_FIELD").invoke(instance) as Map<String, String>
            expectedCols.fields().forEachRemaining { (fieldName, expectedCol) ->
                assertEquals(expectedCol.asText(), colsByField[fieldName], "column for $fieldName")
            }
        } finally {
            outDir.toFile().deleteRecursively()
        }
        Proof.proveCase("api-field-names-conformance/payload")
    }

    @Test
    fun `refuses post escape member collision naming both fields`() {
        val corpus = corpusRoot()
        val loader = MetaDataLoader.fromUris(
            "kotlin-api-field-collision",
            listOf(corpus.resolve("collisions/class-escape-collision.json").toUri()),
        )
        assertTrue(loader.errors.isEmpty(), "expected zero load errors")

        val outDir = Files.createTempDirectory("kt-api-field-collision-")
        try {
            val gen = KotlinEntityGenerator().apply { setArgs(mapOf("outputDir" to outDir.toString())) }
            val ex = assertFailsWith<GeneratorException> { gen.execute(loader) }
            assertTrue(ex.message!!.contains("\"class\""), "message must name 'class': ${ex.message}")
            assertTrue(ex.message!!.contains("\"class_\""), "message must name 'class_': ${ex.message}")
            assertTrue(ex.message!!.contains("member \"class_\""), "message must name colliding member: ${ex.message}")
            assertTrue(
                ex.message!!.contains(
                    "Rename one if the names are yours. If they come from an outside API, rename one field in the model and set @jsonName on it to keep its JSON name."
                ),
                "message must include outside-API guidance: ${ex.message}",
            )
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }
}
