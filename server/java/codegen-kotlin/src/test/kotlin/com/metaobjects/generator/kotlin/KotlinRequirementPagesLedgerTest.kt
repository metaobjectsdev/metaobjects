package com.metaobjects.generator.kotlin

import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.metaobjects.config.SourceResolver
import com.metaobjects.generator.util.GeneratedFileWriter
import com.metaobjects.loader.FileSource
import com.metaobjects.loader.LoaderOptions
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.loader.MetaDataSource
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * The Kotlin `requirements` and `agent-docs` generators list the project's own ledger: its own
 * requirements, and a dependency's only when `requirements.inherit` names that dependency's package.
 * The projects and the ledger each must list (`expectLedger`) are the shared
 * `fixtures/dependency-conformance` cases every port's loader is held to. A requirement in the
 * dependency's artifact that the case's ledger does not hold must appear on neither page.
 */
class KotlinRequirementPagesLedgerTest {

    private val scratch = mutableListOf<Path>()

    @AfterTest
    fun cleanUp() {
        scratch.forEach { it.toFile().deleteRecursively() }
        scratch.clear()
    }

    private fun tempDir(prefix: String): Path = Files.createTempDirectory(prefix).also { scratch.add(it) }

    private fun corpus(): Path {
        var dir: Path? = Paths.get("").toAbsolutePath()
        while (dir != null && !Files.isDirectory(dir.resolve("fixtures"))) dir = dir.parent
        return dir!!.resolve("fixtures/dependency-conformance")
    }

    private fun case(name: String): JsonObject =
        JsonParser.parseString(Files.readString(corpus().resolve("cases.json")))
            .asJsonObject.getAsJsonArray("cases")
            .map { it.asJsonObject }.first { it["name"].asString == name }

    private fun write(p: Path, bytes: ByteArray) {
        Files.createDirectories(p.parent)
        Files.write(p, bytes)
    }

    /** Every requirement a case's metadata declares, keyed `<package>::<dotted path>`, with its statement. */
    private fun declaredStatements(case: JsonObject): Map<String, String> {
        val docs = case.getAsJsonObject("tree").entrySet().map { JsonParser.parseString(it.value.asString) } +
            case.getAsJsonObject("treeFiles").entrySet().map {
                JsonParser.parseString(Files.readString(corpus().resolve(it.value.asString)))
            }
        val out = mutableMapOf<String, String>()
        fun walk(node: JsonElement, pkg: String?, path: String?) {
            if (!node.isJsonObject) return
            for ((key, value) in node.asJsonObject.entrySet()) {
                if (!value.isJsonObject) continue
                val body = value.asJsonObject
                val ownPkg = body["package"]?.asString ?: pkg
                var childPath = path
                if (key.startsWith("requirement.")) {
                    childPath = if (path == null) body["name"].asString else "$path.${body["name"].asString}"
                    out["$ownPkg::$childPath"] = body["@statement"].asString
                }
                body.getAsJsonArray("children")?.forEach { walk(it, ownPkg, childPath) }
            }
        }
        docs.forEach { walk(it, null, null) }
        return out
    }

    private fun load(case: JsonObject): MetaDataLoader {
        val project = tempDir("kreq-ledger-project-")
        for ((k, v) in case.getAsJsonObject("tree").entrySet()) write(project.resolve(k), v.asString.toByteArray())
        for ((k, v) in case.getAsJsonObject("treeFiles").entrySet()) {
            write(project.resolve(k), Files.readAllBytes(corpus().resolve(v.asString)))
        }
        write(project.resolve(".metaobjects/config.json"), case.getAsJsonObject("config").toString().toByteArray())
        write(project.resolve(".metaobjects/deps.lock.json"), case.getAsJsonObject("lock").toString().toByteArray())

        val collection = SourceResolver.resolveCollectionWithDependencies(project)
        val deps = collection.dependencies()
        val sources = ArrayList<MetaDataSource>(deps.sources())
        collection.ownFiles().forEach { sources.add(FileSource(it)) }
        val loader = MetaDataLoader(LoaderOptions.create(false, false, true), MetaDataLoader.SUBTYPE_MANUAL, "kreq-ledger")
        loader.init()
        loader.setDependencies(deps)
        loader.load(sources)
        return loader
    }

    /** The two pages that list requirements, by path; a page the run did not write is absent. */
    private fun pages(loader: MetaDataLoader): Map<String, String> {
        val out = tempDir("kreq-ledger-out-")
        GeneratedFileWriter.beginRun().use { run ->
            for (gen in listOf(KotlinRequirementsGenerator(), KotlinAgentDocsGenerator())) {
                run.attributeTo(gen.javaClass.simpleName)
                gen.setArgs(mapOf("outputDir" to out.toString())).execute(loader)
            }
        }
        return listOf("requirements.toon", "agent/requirements.md")
            .filter { Files.isRegularFile(out.resolve(it)) }
            .associateWith { Files.readString(out.resolve(it)) }
    }

    private fun assertPagesListTheLedger(caseName: String) {
        val case = case(caseName)
        val ledger = case.getAsJsonObject("expectLedger").keySet()
        val declared = declaredStatements(case)
        assertTrue(declared.keys.containsAll(ledger), "$caseName: the corpus ledger names an undeclared requirement")
        val pages = pages(load(case))

        if (ledger.isEmpty()) {
            assertTrue(pages.isEmpty(), "$caseName: an empty ledger writes no requirement page, got ${pages.keys}")
            return
        }
        assertTrue(pages.keys == setOf("requirements.toon", "agent/requirements.md"), "$caseName: ${pages.keys}")
        for ((page, text) in pages) {
            for ((fqn, statement) in declared) {
                if (fqn in ledger) {
                    assertTrue(statement in text, "$caseName: $page omits the ledger's $fqn")
                } else {
                    assertFalse(statement in text, "$caseName: $page lists $fqn, which the ledger does not hold")
                }
            }
        }
    }

    @Test fun `an uninherited dependency's requirements stay off the pages beside the project's own`() =
        assertPagesListTheLedger("an-own-requirement-beside-an-uninherited-dependency-ledger-is-the-whole-ledger")

    @Test fun `requirements inherit naming the dependency's package brings its requirements onto the pages`() =
        assertPagesListTheLedger("requirements-inherit-naming-the-package-takes-on-its-ledger")

    @Test fun `a wildcard inherit lists no dependency requirement`() =
        assertPagesListTheLedger("a-wildcard-inherit-does-not-name-a-package")

    @Test fun `a scope include naming the dependency lists none of its requirements`() =
        assertPagesListTheLedger("a-scope-include-naming-the-package-does-not-inherit-its-requirements")

    /**
     * `subDir` names the directory the agent pages land in, in place of `agent`, as the TypeScript
     * `agentDocsFile({ subDir })`, Python `AgentDocsGenerator(sub_dir=...)` and Rust `agent-docs`
     * options do: `llm` writes `llm/schema.md`, never `llm/agent/schema.md`.
     */
    @Test fun `subDir replaces the agent directory`() {
        val loader = load(case("an-own-requirement-beside-an-uninherited-dependency-ledger-is-the-whole-ledger"))
        val out = tempDir("kreq-ledger-subdir-")
        GeneratedFileWriter.beginRun().use { run ->
            val gen = KotlinAgentDocsGenerator()
            run.attributeTo(gen.javaClass.simpleName)
            gen.setArgs(mapOf("outputDir" to out.toString(), "subDir" to "llm")).execute(loader)
        }
        val written = Files.walk(out).use { s ->
            s.filter { Files.isRegularFile(it) }.map { out.relativize(it).toString().replace('\\', '/') }.toList().toSet()
        }
        assertTrue(written == setOf("llm/requirements.md", "llm/schema.md"), "written: $written")
    }
}
