package com.metaobjects.generator.kotlin

import com.metaobjects.docsview.DocsSiteInert
import com.metaobjects.generator.kotlin.apidocs.DocsPaths
import com.metaobjects.generator.kotlin.apidocs.KotlinApiDocsRenderer
import com.metaobjects.generator.kotlin.apidocs.KotlinApiModelBuilder
import com.metaobjects.generator.util.GeneratedFileWriter
import com.metaobjects.metadata.ktx.loadDirectory
import com.metaobjects.`object`.MetaObject
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import java.util.TreeMap
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import com.metaobjects.testsupport.Proof

private val reportingProof = Proof.proveTogether("codegen-noop/reporting", 11)

/**
 * FR-044 — what the reporting vocabulary generates in Kotlin, and what stays INERT.
 *
 * `dimension.*`, `measure.*` and `segment.*` generate nothing anywhere. An `object.report`
 * with no read-only source generates its names file ([KotlinNamesGenerator]) and nothing else.
 * A report that declares a read-only `source.rdb @kind: view` is lowered to that view (by TypeScript migrate), and Kotlin
 * generates exactly five files for it (FR-044 Plan 3), one from each of five generators:
 * its read-only Exposed table ([KotlinExposedTableGenerator]), its row data class
 * ([KotlinEntityGenerator]), its filter allowlist ([KotlinFilterAllowlistGenerator]), its
 * read-only controller ([KotlinSpringControllerGenerator]) and its physical names
 * ([KotlinNamesGenerator]). Every other generator in
 * [GENERATOR_REGISTRY] — relations, repository, validator, the prompt tier — emits
 * for a model that USES the vocabulary exactly what it emits for the same model without it,
 * byte for byte, and those five emit nothing else new.
 *
 * The model pair is `fixtures/codegen-noop/reporting/{with,without}`, shared with the other
 * four ports' copies of this test. `with/` carries three sourceless reports
 * (`ProgramEngagement`, `DailyRevenue`, and `ProgramCatalogue`, which declares `@spine` and
 * lists a dimension reached by `@via`) and one view-backed one (`StoreTotals`). A measure's
 * `@default` (`avgDaysPerStarter`) generates nothing either.
 */
class ReportingInertTest {

    private fun modelDir(variant: String): Path {
        var cur: Path? = Paths.get("").toAbsolutePath()
        while (cur != null) {
            val candidate = cur.resolve("fixtures/codegen-noop/reporting/$variant")
            if (Files.isDirectory(candidate)) return candidate
            cur = cur.parent
        }
        throw IllegalStateException("Could not locate fixtures/codegen-noop/reporting from ${Paths.get("").toAbsolutePath()}")
    }

    // One loader name for both variants, so nothing that stamps it into output can differ.
    private fun load(variant: String) = loadDirectory("reporting-inert", modelDir(variant))

    /**
     * Run a generator suite into a fresh directory and read back every file it wrote:
     * relative path to contents. A throw is recorded as the single entry `<threw>`, so a
     * generator that cannot run from a bare model must at least fail identically.
     */
    private fun emit(variant: String, suite: List<GeneratorInfo>): Map<String, String> {
        val loader = load(variant)
        val outDir = Files.createTempDirectory("reporting-inert-")
        val templateRoot = Files.createTempDirectory("reporting-inert-templates-")
        try {
            try {
                GeneratedFileWriter.beginRun().use { run ->
                    for (info in suite) {
                        val gen = info.factory()
                        run.attributeTo(info.name)
                        gen.setArgs(mapOf(
                            "outputDir" to outDir.toString(),
                            // KotlinValidatorGenerator emits a package-level stub and needs one.
                            "packageName" to "acme.shop",
                            "templateRoot" to templateRoot.toString(),
                        ))
                        gen.execute(loader)
                    }
                }
            } catch (e: Exception) {
                return mapOf(THREW to e.message.toString())
            }
            val files = TreeMap<String, String>()
            Files.walk(outDir).use { s ->
                s.filter { it.isRegularFile() }.forEach { files[outDir.relativize(it).toString()] = it.readText() }
            }
            return files
        } finally {
            outDir.toFile().deleteRecursively()
            templateRoot.toFile().deleteRecursively()
        }
    }

    /**
     * Null when [actual] is [expected] plus exactly the paths in [added] (empty for a
     * generator that must stay inert), every [expected] file unchanged; else what leaked.
     * What an added file CONTAINS is pinned elsewhere: the table below, the rest in
     * [KotlinReportRestSurfaceTest].
     */
    private fun sameOrLeak(
        label: String,
        expected: Map<String, String>,
        actual: Map<String, String>,
        added: Set<String> = emptySet(),
    ): String? {
        val wanted = (expected.keys + added).sorted()
        if (wanted != actual.keys.toList()) {
            return "$label: emitted file set $wanted became ${actual.keys}"
        }
        val differing = expected.keys.filter { expected[it] != actual[it] }
        return if (differing.isEmpty()) null else "$label: $differing differ once reporting nodes are declared"
    }

    /**
     * Every generator that writes code. `agent-docs` writes pages, held to its own test below. `api-docs` writes the api reference, not code, and is
     * held to the same inertness by [api docs gain exactly the view-backed report's page], which
     * compares its pages unit by unit.
     */
    // shared-model writes no code: it publishes the model's own metadata files, named by its args,
    // which a bare in-memory model does not have. Its bytes are gated by the shared-model corpus.
    // docs-site documents every node, so it is held to its own line (DocsSiteInert), below.
    // security-tests lists every served route in one file, so it is held to its own test below.
    private val codeGenerators get() = GENERATOR_REGISTRY.values.filter {
        it.name != "api-docs" && it.name != "agent-docs" && it.name != "shared-model" &&
            it.name != "security-tests" && it.name != DocsSiteInert.GENERATOR
    }

    @Test
    fun `security tests list the view-backed report route and no sourceless report`() {
        val info = GENERATOR_REGISTRY.getValue("security-tests")
        val without = emit("without", listOf(info))
        val with = emit("with", listOf(info))
        assertEquals(without.keys, with.keys)
        val file = "security/GeneratedSecurityTest.kt"
        assertTrue("/api/store_totals" in with.getValue(file), "the served report route is missing")
        assertFalse("/api/store_totals" in without.getValue(file), "the report route appeared without the report")
        for (report in SOURCELESS_REPORTS) {
            assertFalse(with.any { (path, text) -> report in path || report in text }, "$report leaked into security tests")
        }
        reportingProof.run()
    }

    @Test
    fun `agent docs list the view-backed report's view and no sourceless report`() {
        // agent-docs writes pages, not code: its schema page lists every table and view, so the served
        // report's view is one more entry there, and nothing else moves.
        val info = GENERATOR_REGISTRY.getValue("agent-docs")
        val without = emit("without", listOf(info))
        val with = emit("with", listOf(info))
        assertEquals(without.keys, with.keys)
        val schema = "agent/schema.md"
        assertTrue("StoreTotals" in with.getValue(schema), "the served report is not on the schema page")
        assertFalse("StoreTotals" in without.getValue(schema), "the schema page names the report without it")
        for (report in SOURCELESS_REPORTS) {
            assertFalse(with.any { (path, text) -> report in path || report in text }, "$report is on an agent page")
        }
        val differing = without.keys.filter { it != schema && without[it] != with[it] }
        assertTrue(differing.isEmpty(), "$differing differ once reporting nodes are declared")
        reportingProof.run()
    }

    @Test
    fun `docs-site differs by exactly the new nodes`() {
        // The explorer lists every node, so each report and each dimension, measure and segment is one more; nothing else moves.
        val info = GENERATOR_REGISTRY.getValue(DocsSiteInert.GENERATOR)
        val problems = DocsSiteInert.check(emit("without", listOf(info)), emit("with", listOf(info)), setOf("object", "dimension", "measure", "segment"))
        assertTrue(problems.isEmpty(), problems.joinToString("\n"))
        reportingProof.run()
    }

    /** What a generator may add for the with-model: one file of the view-backed report, from five generators, and each report's names. */
    private fun allowedFor(info: GeneratorInfo): Set<String> = STORE_TOTALS_FILES[info.name]?.split('|')?.toSet() ?: emptySet()

    @Test
    fun `the with-model really carries the vocabulary`() {
        // Else every comparison below is vacuously green.
        val reports = load("with").metaObjects
            .filter { it.subType == MetaObject.SUBTYPE_REPORT }
            .map { it.shortName }
            .sorted()
        assertEquals(listOf("DailyRevenue", "ProgramCatalogue", "ProgramEngagement", "StoreTotals"), reports)
        assertFalse(load("without").metaObjects.any { it.subType == MetaObject.SUBTYPE_REPORT })
        reportingProof.run()
    }

    @Test
    fun `only five generators emit for a report, and only names for one with no view`() {
        // Every generator is compared before anything is asserted, so one red run names
        // every leak rather than the first.
        val leaks = codeGenerators.mapNotNull { info ->
            sameOrLeak(info.name, emit("without", listOf(info)), emit("with", listOf(info)), allowedFor(info))
        }
        assertTrue(leaks.isEmpty(), leaks.joinToString("\n"))
        reportingProof.run()
    }

    @Test
    fun `the view-backed report emits exactly its Exposed table`() {
        // Else the allowance above is vacuous: the table really is emitted, with this content.
        val info = GENERATOR_REGISTRY.getValue(EXPOSED_TABLE)
        val added = emit("with", listOf(info)) - emit("without", listOf(info)).keys
        assertEquals(mapOf(STORE_TOTALS_TABLE_PATH to STORE_TOTALS_TABLE), added)
        reportingProof.run()
    }

    @Test
    fun `the five generators emit exactly these files for the reports`() {
        // Else the allowance above is vacuous: each file really is emitted.
        for ((name, path) in STORE_TOTALS_FILES) {
            val info = GENERATOR_REGISTRY.getValue(name)
            val added = emit("with", listOf(info)).keys - emit("without", listOf(info)).keys
            assertEquals(path.split('|').toSet(), added, name)
        }
        reportingProof.run()
    }

    @Test
    fun `a sourceless report appears in its names file and in no other`() {
        val files = emit("with", codeGenerators.toList())
        assertFalse(THREW in files, "the combined suite threw: ${files[THREW]}")
        for (report in SOURCELESS_REPORTS) {
            val hits = files.filter { (path, text) -> report in path || report in text }.keys
            assertEquals(setOf("acme/shop/${report}Names.kt"), hits, "$report leaked")
        }
        // The view-backed report is named by its five files and by nothing else.
        val hits = files.filter { (path, text) -> "StoreTotals" in path || "StoreTotals" in text }.keys
        // report-export's shared writer names no report, so it is not among the hits.
        assertEquals(STORE_TOTALS_FILES.values.map { it.substringBefore('|') }.toSet(), hits)
        reportingProof.run()
    }

    @Test
    fun `exactly these generators cannot run from a bare model`() {
        // Each is compared above on its error message alone, which proves nothing about its
        // output. Pinned by name so a generator that starts throwing cannot drop out
        // silently; the list may only shrink.
        val threw = codeGenerators.filter { THREW in emit("without", listOf(it)) }.map { it.name }.sorted()
        assertEquals(emptyList(), threw)
        reportingProof.run()
    }

    @Test
    fun `every runnable generator in one run emits the same files`() {
        val runnable = codeGenerators.filter { THREW !in emit("without", listOf(it)) }
        val expected = emit("without", runnable)
        assertFalse(THREW in expected, "the combined suite threw: ${expected[THREW]}")
        assertTrue(expected.size > 10, "only ${expected.size} files — the suite barely ran")
        val leak = sameOrLeak("combined", expected, emit("with", runnable), STORE_TOTALS_FILES.values.flatMap { it.split('|') }.toSet())
        assertTrue(leak == null, leak)
        reportingProof.run()
    }

    /**
     * The api docs surface: every unit page, the index and the agent page. A served report
     * has a generated API to document (its row, table, list route and allowlist); a
     * sourceless one has none.
     */
    private fun apiDocs(variant: String): Map<String, String> {
        val out = Files.createTempDirectory("reporting-inert-docs-")
        try {
            val docs = GENERATOR_REGISTRY.getValue("api-docs").factory()
            docs.setArgs(mapOf("outputDir" to out.toString(), "projectName" to "shop", "layout" to "package"))
            docs.execute(load(variant))
            val pages = TreeMap<String, String>()
            Files.walk(out).use { s ->
                s.filter { it.isRegularFile() }.forEach {
                    pages[out.resolve("api/kotlin").relativize(it).toString()] = it.readText()
                }
            }
            return pages
        } finally {
            out.toFile().deleteRecursively()
        }
    }

    @Test
    fun `api docs gain exactly the view-backed report's page`() {
        val expected = apiDocs("without")
        val actual = apiDocs("with")
        assertTrue(expected.size > 3, "only ${expected.size} pages — the docs barely ran")
        val added = actual.keys - expected.keys
        assertEquals(1, added.size, added.toString())
        assertTrue("StoreTotals" in added.single(), added.toString())
        assertEquals(emptySet(), expected.keys - actual.keys)
        // Every other unit page is byte-identical; only the two pages that LIST units move.
        val listings = setOf("README.md", "AGENT-API.md")
        val differing = expected.keys.filter { it !in listings && expected[it] != actual[it] }
        assertTrue(differing.isEmpty(), "$differing differ once reporting nodes are declared")
        for (page in listings) {
            // Dropping every line that names the report leaves the page it was (blank
            // separator lines aside: the report's section brings its own).
            val lines = actual.getValue(page).lines()
                .filterNot { it.isBlank() || "StoreTotals" in it || "store_totals" in it }
            assertEquals(expected.getValue(page).lines().filterNot { it.isBlank() }, lines, page)
        }
        for (report in SOURCELESS_REPORTS) {
            assertFalse(actual.any { (path, text) -> report in path || report in text }, "$report is documented")
        }
        reportingProof.run()
    }

    private companion object {
        const val THREW = "<threw>"

        /** The registry id of [KotlinExposedTableGenerator]. */
        const val EXPOSED_TABLE = "exposed-table"

        const val STORE_TOTALS_TABLE_PATH = "acme/shop/StoreTotalsTable.kt"

        /** The with-model's reports that declare no source: inert in every generator but `names`. */
        val SOURCELESS_REPORTS = listOf("DailyRevenue", "ProgramCatalogue", "ProgramEngagement")

        /** Registry id of each generator that emits for a served report, to the one file it adds. */
        val STORE_TOTALS_FILES = mapOf(
            EXPOSED_TABLE to STORE_TOTALS_TABLE_PATH,
            "entity" to "acme/shop/StoreTotals.kt",
            "filter-allowlist" to "acme/shop/StoreTotalsFilterAllowlist.kt",
            "routes" to "acme/shop/StoreTotalsController.kt",
            // D7: the served report's view and derived columns get names constants too.
            // Every report has a names file, served or not.
            "names" to "acme/shop/StoreTotalsNames.kt|acme/shop/DailyRevenueNames.kt" +
                "|acme/shop/ProgramCatalogueNames.kt|acme/shop/ProgramEngagementNames.kt",
            // report-export (opt-in, standalone): the shared writer and entity exports exist in
            // without/ already, so adding a served report adds only its own export module.
            "report-export" to "acme/shop/StoreTotalsExport.kt",
        )

        /** `StoreTotals`: three measures over `Purchase` — two counts and a sum of a currency. */
        val STORE_TOTALS_TABLE = """
            |package acme.shop
            |
            |import org.jetbrains.exposed.sql.Table
            |
            |/** READ-ONLY VIEW — generated from view metadata; do not insert/update/delete directly. */
            |/**
            | * GENERATED — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it.
            | */
            |object StoreTotalsTable : Table("v_store_totals") {
            |    val purchases = long("purchases")
            |    val buyers = long("buyers")
            |    val revenue = long("revenue").nullable()
            |}
            |""".trimMargin()
    }
}
