package com.metaobjects.generator.kotlin

import com.metaobjects.generator.GeneratorException
import com.metaobjects.generator.util.GeneratedFileWriter
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.loader.uri.URIHelper
import com.metaobjects.metadata.ktx.loadDirectory
import com.metaobjects.metadata.ktx.loadUris
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import java.util.TreeMap
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/**
 * The `service` and `service-routes` generators: what they write for the api-contract `operations/`
 * corpus (which the integration lane serves over HTTP), that the service tier compiles, that a
 * second run writes no byte, and that an operation needing the JVM service layer is refused by name.
 * The routes are compiled and served by the integration lane, which has Spring on its classpath.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class KotlinServiceGeneratorTest {

    private fun fixture(rel: String): Path {
        var cur: Path? = Paths.get("").toAbsolutePath()
        while (cur != null) {
            val candidate = cur.resolve("fixtures/$rel")
            if (Files.isDirectory(candidate)) return candidate
            cur = cur.parent
        }
        throw IllegalStateException("Could not locate fixtures/$rel")
    }

    private fun run(loader: MetaDataLoader, out: Path) {
        for (g in listOf(KotlinEntityGenerator(), KotlinServiceGenerator(), KotlinServiceRoutesGenerator())) {
            g.setArgs(mapOf("outputDir" to out.toString()))
            g.execute(loader)
        }
    }

    private fun files(dir: Path): Map<String, Path> = Files.walk(dir).use { s ->
        s.filter { it.isRegularFile() }.toList().associateByTo(TreeMap()) { dir.relativize(it).toString() }
    }

    @Test
    fun `writes the shells of the operations corpus, the service tier compiles, and a rerun writes nothing`() {
        // The corpus holds its seed and scenarios beside the model: load the model file alone.
        val model = fixture("api-contract-conformance/operations").resolve("meta.json")
        val loader = loadUris("operations", listOf(URIHelper.toURI("model:file:" + model.toAbsolutePath().toString().replace('\\', '/'))))
        val out = Files.createTempDirectory("kotlin-service")
        try {
            GeneratedFileWriter.beginRun().use { run(loader, out) }
            val pkg = out.resolve("acme/notes")
            for (f in listOf("NotesBodies.kt", "NotesPolicy.kt", "NotesService.kt", "NotesServiceRoutes.kt", "MetaOperations.kt")) {
                assertTrue(Files.isRegularFile(pkg.resolve(f)), "$f written")
            }
            val routes = pkg.resolve("NotesServiceRoutes.kt").readText()
            assertTrue(routes.contains("@PutMapping(\"/notes/{id}/title\")"), routes)
            assertTrue(routes.contains("@GetMapping(\"/notes/{id}/noteDigest\")"), routes)
            assertTrue(routes.contains("@GetMapping(\"/noteCount\")"), routes)
            assertTrue(routes.contains("given.set<JsonNode>(\"noteId\", objectMapper.valueToTree(pathId))"), routes)
            assertTrue(routes.contains("return ResponseEntity.noContent().build()"), routes)
            val service = pkg.resolve("NotesService.kt").readText()
            assertTrue(service.contains("check(\"messages.post\", actor, null, input)"), service)
            assertTrue(service.contains("setOf(\"title_unchanged\")"), service)

            // The routes need Spring and the servlet API, which the integration lane supplies.
            val sources = files(out).filterKeys { !it.endsWith("ServiceRoutes.kt") }
                .map { (rel, path) -> SourceFile.kotlin(rel.replace('/', '_'), path.readText()) }
            val result = KotlinCompilation().apply {
                this.sources = sources
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, result.exitCode, result.messages)

            // Codegen never rewrites unchanged bytes.
            val before = files(out).mapValues { Files.getLastModifiedTime(it.value).toMillis() }
            Thread.sleep(20)
            GeneratedFileWriter.beginRun().use { run(loader, out) }
            assertEquals(before, files(out).mapValues { Files.getLastModifiedTime(it.value).toMillis() })
        } finally {
            out.toFile().deleteRecursively()
        }
    }

    @Test
    fun `refuses an operation that needs the service layer`() {
        // The rules no-op corpus's command lists @transitions.
        val loader = loadDirectory("purchasing", fixture("codegen-noop/rules/with"))
        val out = Files.createTempDirectory("kotlin-service-refused")
        try {
            val gen = KotlinServiceGenerator()
            gen.setArgs(mapOf("outputDir" to out.toString()))
            val e = assertFailsWith<GeneratorException> { gen.execute(loader) }
            assertTrue(e.message!!.contains("@transitions"), e.message)
            assertTrue(e.message!!.contains("JVM service layer"), e.message)
        } finally {
            out.toFile().deleteRecursively()
        }
    }
}
