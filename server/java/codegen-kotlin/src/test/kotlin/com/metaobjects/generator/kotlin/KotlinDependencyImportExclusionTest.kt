package com.metaobjects.generator.kotlin

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.metaobjects.config.SourceResolver
import com.metaobjects.generator.Generator
import com.metaobjects.generator.util.GeneratedFileWriter
import com.metaobjects.loader.FileSource
import com.metaobjects.loader.LoaderOptions
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.loader.MetaDataSource
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * FR-023 — Kotlin inherits dependency consumption from the Java loader and Maven plugin; what it
 * owns is its generators. An object a metadata dependency owns loads (the project's own nodes
 * extend and reference it) but is another project's to generate, so no Kotlin generator may write a
 * file or a line for it. The project and its snapshot are the shared
 * `fixtures/dependency-conformance` corpus case the other ports load.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class KotlinDependencyImportExclusionTest {

    private val caseName = "a-dependency-adds-its-artifact-to-the-resolved-set"

    private fun corpus(): Path {
        var dir: Path? = Paths.get("").toAbsolutePath()
        while (dir != null && !Files.isDirectory(dir.resolve("fixtures"))) dir = dir.parent
        return dir!!.resolve("fixtures/dependency-conformance")
    }

    private fun write(p: Path, bytes: ByteArray) {
        Files.createDirectories(p.parent)
        Files.write(p, bytes)
    }

    private fun corpusCase(name: String): JsonObject =
        JsonParser.parseString(Files.readString(corpus().resolve("cases.json")))
            .asJsonObject.getAsJsonArray("cases")
            .map { it.asJsonObject }.first { it["name"].asString == name }

    /** Lay a corpus case out as a project and load it with its dependency. */
    private fun load(case: JsonObject, project: Path): MetaDataLoader {
        for ((k, v) in case.getAsJsonObject("tree").entrySet()) {
            write(project.resolve(k), v.asString.toByteArray())
        }
        for ((k, v) in case.getAsJsonObject("treeFiles").entrySet()) {
            write(project.resolve(k), Files.readAllBytes(corpus().resolve(v.asString)))
        }
        write(project.resolve(".metaobjects/config.json"), case.getAsJsonObject("config").toString().toByteArray())
        write(project.resolve(".metaobjects/deps.lock.json"), case.getAsJsonObject("lock").toString().toByteArray())

        val collection = SourceResolver.resolveCollectionWithDependencies(project)
        val deps = collection.dependencies()
        val sources = ArrayList<MetaDataSource>(deps.sources())
        collection.ownFiles().forEach { sources.add(FileSource(it)) }

        val loader = MetaDataLoader(LoaderOptions.create(false, false, true), MetaDataLoader.SUBTYPE_MANUAL, "kdep")
        loader.init()
        loader.setDependencies(deps)
        loader.load(sources)
        return loader
    }

    private fun run(loader: MetaDataLoader, generators: List<Generator>, outDir: Path) =
        GeneratedFileWriter.beginRun().use { run ->
            for (gen in generators) {
                run.attributeTo(gen.javaClass.simpleName)
                gen.setArgs(mapOf("outputDir" to outDir.toString(), "packageName" to "demo")).execute(loader)
            }
        }

    /** The generators whose output compiles without Spring on the class path (CodegenCompileConformanceTest). */
    private fun compiledTier(): List<Generator> = listOf(
        KotlinEntityGenerator(), KotlinExposedTableGenerator(), KotlinNamesGenerator(),
        KotlinRelationsGenerator(), KotlinFilterAllowlistGenerator(), KotlinValidatorGenerator(),
    )

    private fun inTempDirs(body: (project: Path, outDir: Path) -> Unit) {
        val project = Files.createTempDirectory("kdep-project-")
        val outDir = Files.createTempDirectory("kdep-out-")
        try {
            body(project, outDir)
        } finally {
            project.toFile().deleteRecursively()
            outDir.toFile().deleteRecursively()
        }
    }

    private fun assertGeneratesAndCompiles(name: String) = inTempDirs { project, outDir ->
        val case = corpusCase(name)
        run(load(case, project), compiledTier(), outDir)
        val files = Files.walk(outDir).use { s -> s.filter { it.toString().endsWith(".kt") }.toList() }
        val result = KotlinCompilation().apply {
            sources = files.map { SourceFile.kotlin(outDir.relativize(it).toString().replace('/', '_'), Files.readString(it)) }
            inheritClassPath = true
            messageOutputStream = System.out
        }.compile()
        assertEquals(KotlinCompilation.ExitCode.OK, result.exitCode, result.messages)
        val all = files.joinToString("\n") { "${outDir.relativize(it)}\n${Files.readString(it)}" }
        for (want in case.getAsJsonArray("expectGenerated")) {
            val type = want.asString.substringAfterLast(':')
            assertTrue(Regex("\\bclass $type\\b").containsMatchIn(all), "$type is generated:\n$all")
        }
        case.getAsJsonArray("expectNotGenerated")?.forEach {
            assertFalse(it.asString.substringAfterLast(':') in all, "$it is not generated")
        }
    }

    @Test fun `a reached dependency value object is generated and compiles`() =
        assertGeneratesAndCompiles("a-dependency-value-object-an-own-entity-reaches-is-generated")

    @Test fun `naming the package in scope include still generates all of it`() =
        assertGeneratesAndCompiles("a-scope-include-naming-the-package-still-generates-all-of-it")

    @Test fun `a reached value object that scope excludes stops generation`() = inTempDirs { project, outDir ->
        val case = corpusCase("a-reached-dependency-value-object-that-scope-excludes-stops-generation")
        val loader = load(case, project)
        val failure = assertNotNull(runCatching { run(loader, compiledTier(), outDir) }.exceptionOrNull(),
            "generation should have stopped")
        for ((_, part) in case.getAsJsonObject("expectGenerateError").entrySet()) {
            assertTrue(part.asString in failure.toString(), failure.toString())
        }
    }

    @Test fun `no Kotlin generator emits for an imported node`() {
        val project = Files.createTempDirectory("kdep-project-")
        val outDir = Files.createTempDirectory("kdep-out-")
        try {
            val loader = load(corpusCase(caseName), project)
            assertTrue(loader.metaObjects.any { it.name == "acme::common::Customer" },
                "the imported model is part of the loaded graph")

            val generators: List<Generator> = listOf(
                KotlinEntityGenerator(), KotlinExposedTableGenerator(), KotlinRelationsGenerator(),
                KotlinRepositoryGenerator(), KotlinNamesGenerator(), KotlinFilterAllowlistGenerator(),
                KotlinSpringControllerGenerator(), KotlinReportExportGenerator(),
                KotlinStoredProcGenerator(), KotlinExtractorGenerator(), KotlinAgentDocsGenerator(),
            )
            run(loader, generators, outDir)

            val files = Files.walk(outDir).use { s -> s.filter { Files.isRegularFile(it) }.toList() }
            assertTrue(files.any { it.fileName.toString().startsWith("Order") },
                "the project's own Order must still generate: $files")
            // agent/schema.md documents the project's own storage: the local Order, never an imported table.
            val schema = outDir.resolve("agent/schema.md")
            assertTrue(Files.isRegularFile(schema), "agent-docs writes the project's schema page: $files")
            val schemaBody = Files.readString(schema)
            assertTrue("app::Order" in schemaBody, "agent/schema.md names the local Order")
            for (imported in listOf("Customer", "Address", "Audited", "acme::common")) {
                assertFalse(imported in schemaBody, "agent/schema.md names the imported $imported")
            }
            for (f in files) {
                val rel = outDir.relativize(f).toString()
                assertFalse("acme" in rel || "Customer" in rel || "Address" in rel,
                    "a file was emitted for an imported node: $rel")
                val body = Files.readString(f)
                assertFalse("Customer" in body || "acme::common" in body, "$rel mentions an imported node")
            }
        } finally {
            project.toFile().deleteRecursively()
            outDir.toFile().deleteRecursively()
        }
    }
}
