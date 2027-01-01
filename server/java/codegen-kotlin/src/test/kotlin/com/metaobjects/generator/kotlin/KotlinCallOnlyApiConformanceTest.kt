package com.metaobjects.generator.kotlin

import com.google.gson.JsonParser
import com.metaobjects.config.DependencySet
import com.metaobjects.generator.util.GeneratedFileWriter
import com.metaobjects.generator.util.OperationWalk
import com.metaobjects.loader.uri.URIHelper
import com.metaobjects.metadata.ktx.loadUris
import com.metaobjects.testsupport.Proof
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import kotlin.io.path.isRegularFile
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Shared conformance gate for call-only API skipping in Kotlin service & service-routes
 * codegen (`fixtures/call-only-api-conformance/cases.json`).
 */
class KotlinCallOnlyApiConformanceTest {

    private fun corpusDir(): Path {
        var cur: Path? = Paths.get("").toAbsolutePath()
        while (cur != null) {
            val candidate = cur.resolve("fixtures/call-only-api-conformance")
            if (Files.isDirectory(candidate)) return candidate
            cur = cur.parent
        }
        throw IllegalStateException("Could not locate fixtures/call-only-api-conformance")
    }

    @Test
    fun `shared call-only API conformance corpus`() {
        val corpus = corpusDir()
        val doc = JsonParser.parseString(
            Files.readString(corpus.resolve("cases.json"), StandardCharsets.UTF_8)
        ).asJsonObject
        val cases = doc.getAsJsonArray("cases")
        assertTrue(cases.size() >= 3)

        for (el in cases) {
            val c = el.asJsonObject
            val name = c.get("name").asString
            val uris = c.getAsJsonArray("files").map {
                val p = corpus.resolve(it.asString).toAbsolutePath().toString().replace('\\', '/')
                URIHelper.toURI("model:file:$p")
            }
            val importedPackages = c.getAsJsonArray("importedPackages").map { it.asString }.toSet()
            val expectedOps = c.getAsJsonArray("expectedOperations").map { it.asString }.sorted()
            val expectedSkipped = c.getAsJsonArray("expectedSkippedApis").map { it.asString }.sorted()

            val loader = loadUris("kotlin-call-only-$name", uris)
            loader.root.dependencySet = DependencySet.ofImportedPackages(importedPackages)
            assertTrue(loader.errors.isEmpty(), "$name: load errors: ${loader.errors}")

            val skipped = OperationWalk.callOnlyApisOf(loader.root).map { it.name }.sorted()
            assertEquals(expectedSkipped, skipped, "$name: skipped APIs")

            val out = Files.createTempDirectory("kotlin-call-only-$name")
            try {
                val svc = KotlinServiceGenerator().apply { setArgs(mapOf("outputDir" to out.toString())) }
                val routes = KotlinServiceRoutesGenerator().apply { setArgs(mapOf("outputDir" to out.toString())) }
                GeneratedFileWriter.beginRun().use {
                    svc.execute(loader)
                    routes.execute(loader)
                }
                val emitted = Files.walk(out).use { s ->
                    s.filter { it.isRegularFile() }.map { out.relativize(it).toString() }.toList()
                }
                if (expectedOps.isEmpty()) {
                    assertTrue(emitted.isEmpty(), "$name: expected no files, got $emitted")
                } else {
                    assertTrue(emitted.any { it.endsWith("Service.kt") }, "$name: expected Service.kt in $emitted")
                    assertTrue(emitted.any { it.endsWith("ServiceRoutes.kt") }, "$name: expected ServiceRoutes.kt in $emitted")
                }
                for (apiKey in expectedSkipped) {
                    assertTrue(svc.warnings.any { it.contains(apiKey) && it.contains("grant.api") },
                        "$name: service warnings missing $apiKey: ${svc.warnings}")
                    assertTrue(routes.warnings.any { it.contains(apiKey) && it.contains("grant.api") },
                        "$name: routes warnings missing $apiKey: ${routes.warnings}")
                }
            } finally {
                out.toFile().deleteRecursively()
            }
        }
        Proof.proveCase("call-only-api-conformance")
    }
}
