package com.metaobjects.integration.kotlin.api.extended

import com.fasterxml.jackson.databind.ObjectMapper
import com.metaobjects.integration.kotlin.api.ApiContractAssertions
import com.metaobjects.integration.kotlin.api.ApiContractScenarioLoader
import com.metaobjects.integration.kotlin.api.ApiContractScenarios.ApiScenario
import com.metaobjects.integration.kotlin.api.extended.generated.GeneratedExtendedControllerHarness
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.DisplayName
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
 * Extended-object api-contract conformance — Kotlin GENERATED-controller lane.
 *
 * Drives the **generated** `OrderController` and `OrderListingController` over HTTP via
 * [GeneratedExtendedControllerHarness]. The two objects are one table, so each must read the rows the
 * other wrote. Generated lane only: what is under test is the emitted artifact.
 */
@DisplayName("API contract extended — GENERATED Kotlin Spring controller over embedded Tomcat")
internal class ExtendedGeneratedApiContractConformanceTest {

    @ParameterizedTest(name = "{0}")
    @MethodSource("scenarios")
    fun scenario(name: String, scenario: ApiScenario) {
        assertDoesNotThrow {
            HARNESS.reset() // fresh H2 + view + seed per scenario (create mutates)
            for (req in scenario.requests) {
                val res = HARNESS.exchange(req.method, req.path, req.body)
                val parsed = HARNESS.parseBody(res.body)
                ApiContractAssertions.assertResponse(scenario.name, req, res.status, parsed)
            }
            Proof.proveFile(Path.of(scenario.sourcePath))
        }
    }

    companion object {
        private val MAPPER = ObjectMapper().enable(com.fasterxml.jackson.databind.DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)

        @Suppress("UNCHECKED_CAST")
        private val SEED: Pair<List<Map<String, Any?>>, List<Map<String, Any?>>> by lazy {
            val corpus = ApiContractScenarioLoader.findCorpusRoot()
            val text = Files.readString(corpus.resolve("extended/seed.json"), StandardCharsets.UTF_8)
            val parsed = MAPPER.readValue(text, Map::class.java) as Map<String, Any?>
            val customers = (parsed["customers"] as? List<Map<String, Any?>>) ?: error("extended/seed.json: missing 'customers'")
            val orders = (parsed["orders"] as? List<Map<String, Any?>>) ?: error("extended/seed.json: missing 'orders'")
            customers to orders
        }

        private lateinit var HARNESS: GeneratedExtendedControllerHarness

        @BeforeAll
        @JvmStatic
        fun setUp() {
            val corpus = ApiContractScenarioLoader.findCorpusRoot()
            val genDir = Files.createTempDirectory("generated-kotlin-extended-controller")
            HARNESS = GeneratedExtendedControllerHarness(corpus, genDir, SEED.first, SEED.second)
        }

        @AfterAll
        @JvmStatic
        fun tearDown() {
            if (::HARNESS.isInitialized) HARNESS.close()
        }

        @JvmStatic
        fun scenarios(): Stream<Arguments> {
            val corpus = ApiContractScenarioLoader.findCorpusRoot()
            val scenarios = ApiContractScenarioLoader.loadScenarios(corpus.resolve("extended/scenarios"))
            return scenarios.stream().map { Arguments.of(it.name, it) }
        }
    }
}
