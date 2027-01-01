package com.metaobjects.integration.kotlin.api.generated

import com.fasterxml.jackson.databind.ObjectMapper
import com.metaobjects.integration.kotlin.api.ApiContractAssertions
import com.metaobjects.integration.kotlin.api.ApiContractScenarioLoader
import com.metaobjects.integration.kotlin.api.ApiContractScenarios.ApiScenario
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Assertions.fail
import org.junit.jupiter.api.Assumptions
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.DisplayName
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertDoesNotThrow
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.Arguments
import org.junit.jupiter.params.provider.MethodSource
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.stream.Stream
import com.metaobjects.testsupport.Proof
import java.nio.file.Path

/**
 * Cross-port API contract conformance — Kotlin GENERATED-controller lane (SP-F Unit 2).
 *
 * Where the sibling [com.metaobjects.integration.kotlin.api.ApiContractConformanceTest]
 * drives a hand-rolled reference server, this lane drives the **generated** Kotlin
 * Spring `@RestController` (emitted by `codegen-kotlin`'s [com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator])
 * over HTTP via [GeneratedAuthorControllerHarness] (generate→compile→embedded Tomcat). It proves
 * the deployed Kotlin API artifact — the generated controller — implements the cross-port
 * contract, not just a hand-written stand-in.
 *
 * The generated controller is hosted UNMODIFIED. The only hand-written piece is the
 * in-memory H2 (Exposed) bootstrap behind the generated `AuthorTable` (the consumer
 * persistence seam — the Kotlin controller embeds Exposed directly rather than a
 * repository interface); it is test scaffolding, not a conformance subject. Same 20
 * scenarios, same `expect` bytes, same [ApiContractAssertions] as every other port's lane.
 *
 * Run on-demand:
 *   mvn -f server/java/integration-tests-kotlin/pom.xml \
 *     test -Dtest=ApiContractGeneratedConformanceTest
 */
@DisplayName("API contract — GENERATED Kotlin Spring controller (codegen-kotlin) over embedded Tomcat")
internal class ApiContractGeneratedConformanceTest {

    @ParameterizedTest(name = "{0}")
    @MethodSource("scenarios")
    fun scenario(name: String, scenario: ApiScenario) {
        assertDoesNotThrow {
            // Per-scenario isolation: a freshly-seeded H2 database + controller + Tomcat.
            HARNESS.reset(!scenario.truncate)
            for (req in scenario.requests) {
                val res = HARNESS.exchange(req.method, req.path, req.body)
                val parsed = HARNESS.parseBody(res.body)
                ApiContractAssertions.assertResponse(scenario.name, req, res.status, parsed)
            }
            Proof.proveFile(Path.of(scenario.sourcePath))
        }
    }

    @ParameterizedTest(name = "declared-sort/{0}")
    @MethodSource("declaredSortScenarios")
    fun declaredSortScenario(name: String, scenario: ApiScenario) {
        assertDoesNotThrow {
            DECLARED_SORT_HARNESS.reset(!scenario.truncate)
            for (req in scenario.requests) {
                val res = DECLARED_SORT_HARNESS.exchange(req.method, req.path, req.body)
                val parsed = DECLARED_SORT_HARNESS.parseBody(res.body)
                ApiContractAssertions.assertResponse(scenario.name, req, res.status, parsed)
            }
            Proof.proveFile(Path.of(scenario.sourcePath))
        }
    }

    @Test
    fun runtimeScreenAgainstLiveGeneratedServer() {
        val bun = findBunExecutable()
        if (bun == null) {
            if (System.getenv("MO_RUNTIME_SCREEN_EXPECT") == "1") {
                fail<Unit>("MO_RUNTIME_SCREEN_EXPECT=1 but `bun` is not on PATH")
            }
            Assumptions.assumeTrue(false, "`bun` not installed; set MO_RUNTIME_SCREEN_EXPECT=1 in CI")
            return
        }

        val repoRoot = ApiContractScenarioLoader.findCorpusRoot().parent.parent
        val script = repoRoot.resolve("examples/dynamic-grid/scripts/prove-runtime-screen.tsx")
        assertTrue(Files.isRegularFile(script), "missing proof script: $script")

        HARNESS.reset(true)
        val baseUrl = "${HARNESS.baseUrl}/api"
        val pb = ProcessBuilder(bun, "run", script.toString())
        pb.directory(repoRoot.toFile())
        pb.environment()["MO_LIVE_BASE_URL"] = baseUrl
        pb.environment()["MO_LIVE_BACKEND"] = "kotlin"
        pb.redirectErrorStream(true)
        val proc = pb.start()
        val output = proc.inputStream.readAllBytes().toString(StandardCharsets.UTF_8)
        val exit = proc.waitFor()
        if (output.isNotBlank()) println(output.trim())
        assertEquals(0, exit, "runtime screen proof failed:\n$output")
        assertTrue(output.contains("[runtime-screen] backend=kotlin "), "missing proof summary line:\n$output")
    }

    private fun findBunExecutable(): String? {
        val pathEnv = System.getenv("PATH") ?: return null
        for (dir in pathEnv.split(java.io.File.pathSeparator)) {
            if (dir.isEmpty()) continue
            val candidate = java.nio.file.Path.of(dir, "bun")
            if (Files.isExecutable(candidate)) return candidate.toString()
        }
        return null
    }

    companion object {
        private val MAPPER = ObjectMapper().enable(com.fasterxml.jackson.databind.DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)

        @Suppress("UNCHECKED_CAST")
        private val SEED_ROWS: List<Map<String, Any?>> by lazy {
            val corpus = ApiContractScenarioLoader.findCorpusRoot()
            val text = Files.readString(corpus.resolve("seed.json"), StandardCharsets.UTF_8)
            val parsed = MAPPER.readValue(text, Map::class.java) as Map<String, Any?>
            (parsed["rows"] as? List<Map<String, Any?>>) ?: error("seed.json: missing 'rows' array")
        }

        /**
         * The generate→compile→load step is expensive, so the harness is built ONCE per
         * class (the compiled artifacts + classloader are reused). Per-scenario isolation
         * comes from [GeneratedAuthorControllerHarness.reset] rebuilding a freshly-seeded
         * H2 database + controller + Tomcat.
         */
        private lateinit var HARNESS: GeneratedAuthorControllerHarness
        private lateinit var DECLARED_SORT_HARNESS: GeneratedAuthorControllerHarness

        @BeforeAll
        @JvmStatic
        fun setUp() {
            val corpus = ApiContractScenarioLoader.findCorpusRoot()
            val genDir = Files.createTempDirectory("sp-f-generated-kotlin-author-controller")
            HARNESS = GeneratedAuthorControllerHarness(corpus, genDir, SEED_ROWS)
            val declaredDir = Files.createTempDirectory("sp-f-generated-kotlin-author-declared-sort")
            DECLARED_SORT_HARNESS = GeneratedAuthorControllerHarness(corpus, declaredDir, SEED_ROWS, "declared")
        }

        @AfterAll
        @JvmStatic
        fun tearDown() {
            if (::HARNESS.isInitialized) HARNESS.close()
            if (::DECLARED_SORT_HARNESS.isInitialized) DECLARED_SORT_HARNESS.close()
        }

        @JvmStatic
        fun scenarios(): Stream<Arguments> {
            val corpus = ApiContractScenarioLoader.findCorpusRoot()
            val scenarios = ApiContractScenarioLoader.loadScenarios(corpus.resolve("scenarios"))
            return scenarios.stream().map { Arguments.of(it.name, it) }
        }

        @JvmStatic
        fun declaredSortScenarios(): Stream<Arguments> {
            val corpus = ApiContractScenarioLoader.findCorpusRoot()
            val scenarios = ApiContractScenarioLoader.loadScenarios(corpus.resolve("declared-sort").resolve("scenarios"))
            return scenarios.stream().map { Arguments.of(it.name, it) }
        }
    }
}
