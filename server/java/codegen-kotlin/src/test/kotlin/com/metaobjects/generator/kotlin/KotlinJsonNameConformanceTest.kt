package com.metaobjects.generator.kotlin

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.ErrorCode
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

/**
 * Kotlin lane of `fixtures/json-name-conformance` (ADR-0077): loads, generates (Entity,
 * ExposedTable, Names, Repository, FilterAllowlist), compiles via KotlinCompilation, reads and
 * writes JSON using `@jsonName` keys (`content-type`, `@type`, resolved clashes, inherited
 * `created_at`), checks database columns stay derived from model field names, checks filter/sort
 * allowlists use `@jsonName`, and verifies duplicate JSON names fail at load with
 * `ERR_JSON_NAME_COLLISION` naming both fields.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class KotlinJsonNameConformanceTest {

    private val mapper = ObjectMapper().findAndRegisterModules().registerKotlinModule()

    private fun corpusRoot(): Path {
        var dir = Path.of("").toAbsolutePath()
        while (dir != null) {
            val candidate = dir.resolve("fixtures/json-name-conformance")
            if (Files.isDirectory(candidate)) return candidate
            dir = dir.parent
        }
        error("could not locate fixtures/json-name-conformance")
    }

    @Test
    fun `loads generates compiles and round trips json names`() {
        val corpus = corpusRoot()
        val loader = MetaDataLoader.fromUris(
            "kotlin-json-name",
            listOf(corpus.resolve("model/meta.json-name.json").toUri()),
        )
        assertTrue(loader.errors.isEmpty(), "expected zero load errors, got: ${loader.errors}")

        val outDir = Files.createTempDirectory("kt-json-name-")
        try {
            val args = mapOf("outputDir" to outDir.toString())
            KotlinNamesGenerator().apply { setArgs(args); execute(loader) }
            KotlinEntityGenerator().apply { setArgs(args); execute(loader) }
            KotlinExposedTableGenerator().apply { setArgs(args); execute(loader) }
            KotlinRepositoryGenerator().apply { setArgs(args); execute(loader) }
            KotlinFilterAllowlistGenerator().apply { setArgs(args); execute(loader) }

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
            val envJson = payload.get("ApiEnvelope")
            val recJson = payload.get("ApiRecord")
            val expectedCols = payload.get("expectedColumns")

            val envClass = result.classLoader.loadClass("acme.jsonname.ApiEnvelope")
            val env = mapper.treeToValue(envJson, envClass)
            val envRoundTrip = mapper.readTree(mapper.writeValueAsString(env))
            assertEquals(envJson, envRoundTrip, "ApiEnvelope JSON round-trip must use @jsonName keys")

            val recClass = result.classLoader.loadClass("acme.jsonname.ApiRecord")
            val rec = mapper.treeToValue(recJson, recClass)
            val recRoundTrip = mapper.readTree(mapper.writeValueAsString(rec))
            assertEquals(recJson, recRoundTrip, "ApiRecord JSON round-trip must use @jsonName keys")

            val recNamesClass = result.classLoader.loadClass("acme.jsonname.ApiRecordNames")
            val instance = recNamesClass.getField("INSTANCE").get(null)
            @Suppress("UNCHECKED_CAST")
            val colsByField = recNamesClass.getMethod("getCOLUMNS_BY_FIELD").invoke(instance) as Map<String, String>
            expectedCols.fields().forEachRemaining { (fieldName, expectedCol) ->
                assertEquals(expectedCol.asText(), colsByField[fieldName], "column for $fieldName")
            }

            val filterClass = result.classLoader.loadClass("acme.jsonname.ApiRecordFilterAllowlist")
            val filterInstance = filterClass.getField("INSTANCE").get(null)
            @Suppress("UNCHECKED_CAST")
            val filterFields = filterClass.getMethod("getFIELDS").invoke(filterInstance) as Set<String>
            for (f in payload.get("expectedFilterFields")) {
                assertTrue(filterFields.contains(f.asText()), "missing filter field ${f.asText()}")
            }
            @Suppress("UNCHECKED_CAST")
            val sortMap = filterClass.getMethod("getSORT").invoke(filterInstance) as Map<String, *>
            for (s in payload.get("expectedSortFields")) {
                assertTrue(sortMap.containsKey(s.asText()), "missing sort field ${s.asText()}")
            }
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `rejects duplicate json names at load naming both fields`() {
        val corpus = corpusRoot()
        val thrown = assertFailsWith<RuntimeException> {
            MetaDataLoader.fromUris(
                "kotlin-json-name-collision",
                listOf(corpus.resolve("collisions/duplicate-json-name.json").toUri()),
            )
        }
        val msg = generateSequence<Throwable>(thrown) { it.cause }
            .mapNotNull { it.message }
            .joinToString("\n")
        assertTrue(msg.contains(ErrorCode.ERR_JSON_NAME_COLLISION.name), "expected ERR_JSON_NAME_COLLISION: $msg")
        assertTrue(msg.contains("code") && msg.contains("statusCode"), "expected both field names: $msg")
    }
}
