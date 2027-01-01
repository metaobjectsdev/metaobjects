package com.metaobjects.generator.kotlin

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.ErrorCode
import com.metaobjects.MetaDataException
import com.metaobjects.loader.FileSource
import com.metaobjects.loader.MetaDataLoader
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import java.io.ByteArrayOutputStream
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Kotlin lane of `fixtures/real-apis-conformance`: loads the seven published
 * vendor API models, generates (Names, Entity, ExposedTable, Repository, RulesNames,
 * Service, ServiceRoutes), compiles via `KotlinCompilation`, and verifies that adding `calls-with-path-key.json`
 * refuses exactly those calls by name with `ERR_BINDING_PATH_MISMATCH`.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class KotlinRealApisConformanceTest {

    private val mapper = ObjectMapper().findAndRegisterModules().registerKotlinModule()
    private val apis = listOf("gmail", "calendar", "resend", "openai", "slack", "github", "stripe")
    private val addrPattern = Regex("""; "([^"]+)" addresses no row by key""")
    private val onPattern = Regex("""on "([^"]+)"""")

    private fun corpusRoot(): Path {
        var dir = Path.of("").toAbsolutePath()
        while (dir != null) {
            val candidate = dir.resolve("fixtures/real-apis-conformance")
            if (Files.isDirectory(candidate)) return candidate
            dir = dir.parent
        }
        error("could not locate fixtures/real-apis-conformance")
    }

    private fun loadKnownFaults(corpus: Path, api: String): List<String> {
        val root = mapper.readTree(corpus.resolve("known-faults.json").readText())
        return root.get("faults")
            .filter { it.get("language").asText() == "kotlin" && it.get("api").asText() == api }
            .map { it.get("error").asText() }
            .sorted()
    }

    private fun keyedOperations(corpus: Path, api: String): List<String> {
        val doc = mapper.readTree(corpus.resolve("$api/calls-with-path-key.json").readText())
        val out = mutableListOf<String>()
        for (child in doc.get("metadata.root").get("children")) {
            val fields = child.fields()
            while (fields.hasNext()) {
                val (kind, node) = fields.next()
                if (!kind.startsWith("api.")) continue
                val apiName = node.path("name").asText("")
                for (call in node.path("children")) {
                    val cfields = call.fields()
                    while (cfields.hasNext()) {
                        val (ck, cv) = cfields.next()
                        if (ck.startsWith("operation.")) {
                            out.add("$apiName.${cv.path("name").asText("")}")
                        }
                    }
                }
            }
        }
        return out.sorted()
    }

    private fun namedOperation(message: String): String {
        addrPattern.find(message)?.let { return it.groupValues[1] }
        onPattern.find(message)?.let { return it.groupValues[1] }
        return ""
    }

    private fun normalizeCompilerError(line: String): String {
        // Strip temporary compiler source path prefix like "e: file:///tmp/.../Foo.kt:12:5 ..."
        val m = Regex("""^e:\s+(?:file://)?(?:.*/)?([^/:]+\.kt):\d+:\d+\s+(.*)$""").find(line.trim())
        if (m != null) {
            return "${m.groupValues[1]}: ${m.groupValues[2]}"
        }
        return line.trim()
    }

    @Test
    fun `vendor models load generate and compile`() {
        val corpus = corpusRoot()
        for (api in apis) {
            val loader = MetaDataLoader.fromUris(
                "kotlin-real-apis-$api",
                listOf(corpus.resolve("$api/meta.vendor.json").toUri()),
            )
            assertTrue(loader.errors.isEmpty(), "$api: expected zero load errors, got: ${loader.errors}")

            val outDir = Files.createTempDirectory("kt-real-apis-$api-")
            try {
                val args = mapOf("outputDir" to outDir.toString())
                val found = mutableListOf<String>()
                try {
                    KotlinNamesGenerator().apply { setArgs(args); execute(loader) }
                    KotlinEntityGenerator().apply { setArgs(args); execute(loader) }
                    KotlinExposedTableGenerator().apply { setArgs(args); execute(loader) }
                    KotlinRepositoryGenerator().apply { setArgs(args); execute(loader) }
                    KotlinRulesNamesGenerator().apply { setArgs(args); execute(loader) }
                    KotlinServiceGenerator().apply { setArgs(args); execute(loader) }
                    KotlinServiceRoutesGenerator().apply { setArgs(args); execute(loader) }
                } catch (ex: Exception) {
                    found.add("${ex.javaClass.simpleName}: ${ex.message}")
                }

                if (found.isEmpty()) {
                    val emitted = Files.walk(outDir)
                        .filter { it.isRegularFile() && it.fileName.toString().endsWith(".kt") }
                        .sorted()
                        .toList()
                    assertTrue(emitted.isNotEmpty(), "$api: expected generated .kt files")
                    val sources = emitted.map { p -> SourceFile.kotlin(p.fileName.toString(), p.readText()) }

                    val result = KotlinCompilation().apply {
                        this.sources = sources
                        inheritClassPath = true
                        messageOutputStream = ByteArrayOutputStream()
                    }.compile()

                    if (result.exitCode != KotlinCompilation.ExitCode.OK) {
                        val errLines = result.messages.lines()
                            .filter { it.trimStart().startsWith("e:") }
                            .map { normalizeCompilerError(it) }
                        if (errLines.isNotEmpty()) {
                            found.addAll(errLines)
                        } else {
                            found.add("exit=${result.exitCode}: ${result.messages.trim()}")
                        }
                    }
                }

                found.sort()
                val expected = loadKnownFaults(corpus, api)
                assertEquals(expected, found, "$api: compile diagnostics mismatch")
            } finally {
                outDir.toFile().deleteRecursively()
            }
        }
    }

    @Test
    fun `calls with path key are refused by name`() {
        val corpus = corpusRoot()
        for (api in apis) {
            val vendorFile = corpus.resolve("$api/meta.vendor.json")
            val keyedFile = corpus.resolve("$api/calls-with-path-key.json")
            val loader = MetaDataLoader("kotlin-real-apis-keyed-$api")
            var thrown: MetaDataException? = null
            try {
                loader.load(listOf(FileSource(vendorFile), FileSource(keyedFile)))
            } catch (ex: MetaDataException) {
                thrown = ex
            }

            val errs = buildList {
                addAll(loader.errors)
                if (thrown != null) add(thrown)
            }
            val want = keyedOperations(corpus, api)
            val actualCodes = errs.map { it.code.orElse(null) }
            val wantCodes = List(want.size) { ErrorCode.ERR_BINDING_PATH_MISMATCH }
            assertEquals(wantCodes, actualCodes, "$api: error codes")

            val actualOps = errs.map { namedOperation(it.message ?: "") }.sorted()
            assertEquals(want, actualOps, "$api: refused operations")
        }
    }
}
