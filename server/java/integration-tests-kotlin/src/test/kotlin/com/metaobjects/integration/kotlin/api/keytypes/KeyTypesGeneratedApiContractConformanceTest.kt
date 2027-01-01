package com.metaobjects.integration.kotlin.api.keytypes

import com.fasterxml.jackson.databind.ObjectMapper
import com.metaobjects.integration.kotlin.api.ApiContractAssertions
import com.metaobjects.integration.kotlin.api.ApiContractScenarioLoader
import com.metaobjects.integration.kotlin.api.ApiContractScenarios.ApiScenario
import com.metaobjects.integration.kotlin.api.keytypes.generated.GeneratedKeyTypesControllerHarness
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
 * key-types api-contract conformance, Kotlin GENERATED-controller lane: the generated CRUD routes of
 * an entity keyed by a uuid, a string and an int bind, parse and address that key.
 */
@DisplayName("API contract key-types — GENERATED Kotlin Spring controller over embedded Tomcat")
internal class KeyTypesGeneratedApiContractConformanceTest {

    @ParameterizedTest(name = "{0}")
    @MethodSource("scenarios")
    fun scenario(name: String, scenario: ApiScenario) {
        assertDoesNotThrow {
            HARNESS.reset() // fresh H2 + seed per scenario (create mutates)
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

        /** `key-types/seed.json`: two rows per table, keyed by table name. */
        @Suppress("UNCHECKED_CAST")
        private val SEED: Map<String, List<Map<String, Any?>>> by lazy {
            val corpus = ApiContractScenarioLoader.findCorpusRoot()
            val text = Files.readString(corpus.resolve("key-types/seed.json"), StandardCharsets.UTF_8)
            MAPPER.readValue(text, Map::class.java) as Map<String, List<Map<String, Any?>>>
        }

        private lateinit var HARNESS: GeneratedKeyTypesControllerHarness

        @BeforeAll
        @JvmStatic
        fun setUp() {
            val corpus = ApiContractScenarioLoader.findCorpusRoot()
            val genDir = Files.createTempDirectory("key-types-generated-kotlin-controller")
            HARNESS = GeneratedKeyTypesControllerHarness(corpus, genDir, SEED)
        }

        @AfterAll
        @JvmStatic
        fun tearDown() {
            if (::HARNESS.isInitialized) HARNESS.close()
        }

        @JvmStatic
        fun scenarios(): Stream<Arguments> {
            val corpus = ApiContractScenarioLoader.findCorpusRoot()
            val scenarios = ApiContractScenarioLoader.loadScenarios(corpus.resolve("key-types/scenarios"))
            return scenarios.stream().map { Arguments.of(it.name, it) }
        }
    }
}
