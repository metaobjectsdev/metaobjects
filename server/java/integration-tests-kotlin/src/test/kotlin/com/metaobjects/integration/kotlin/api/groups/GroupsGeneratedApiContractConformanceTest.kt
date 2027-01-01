package com.metaobjects.integration.kotlin.api.groups

import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.ObjectMapper
import com.metaobjects.integration.kotlin.api.ApiContractAssertions
import com.metaobjects.integration.kotlin.api.ApiContractScenarioLoader
import com.metaobjects.integration.kotlin.api.ApiContractScenarios.ApiScenario
import com.metaobjects.integration.kotlin.api.groups.generated.GeneratedGroupsControllerHarness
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
 * View-groups api-contract conformance — Kotlin GENERATED-controller lane (ADR-0075).
 */
@DisplayName("API contract groups — GENERATED Kotlin Spring controllers over embedded Tomcat")
internal class GroupsGeneratedApiContractConformanceTest {

    @ParameterizedTest(name = "{0}")
    @MethodSource("scenarios")
    fun scenario(name: String, scenario: ApiScenario) {
        assertDoesNotThrow {
            HARNESS.reset()
            for (req in scenario.requests) {
                val res = HARNESS.exchange(req.method, req.path, req.body)
                val parsed = HARNESS.parseBody(res.body)
                ApiContractAssertions.assertResponse(scenario.name, req, res.status, parsed)
            }
            Proof.proveFile(Path.of(scenario.sourcePath))
        }
    }

    companion object {
        private val MAPPER = ObjectMapper().enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)

        @Suppress("UNCHECKED_CAST")
        private val SEEDS: Map<String, List<Map<String, Any?>>> by lazy {
            val corpus = ApiContractScenarioLoader.findCorpusRoot()
            val text = Files.readString(corpus.resolve("groups/seed.json"), StandardCharsets.UTF_8)
            val parsed = MAPPER.readValue(text, Map::class.java) as Map<String, Any?>
            listOf("categories", "contacts", "articles", "plain_notes").associateWith { k ->
                (parsed[k] as? List<Map<String, Any?>>) ?: error("groups/seed.json: missing '$k'")
            }
        }

        private lateinit var HARNESS: GeneratedGroupsControllerHarness

        @BeforeAll
        @JvmStatic
        fun setUp() {
            val corpus = ApiContractScenarioLoader.findCorpusRoot()
            val genDir = Files.createTempDirectory("generated-kotlin-groups-controller")
            HARNESS = GeneratedGroupsControllerHarness(corpus, genDir, SEEDS)
        }

        @AfterAll
        @JvmStatic
        fun tearDown() {
            if (::HARNESS.isInitialized) HARNESS.close()
        }

        @JvmStatic
        fun scenarios(): Stream<Arguments> {
            val corpus = ApiContractScenarioLoader.findCorpusRoot()
            val scenarios = ApiContractScenarioLoader.loadScenarios(corpus.resolve("groups/scenarios"))
            return scenarios.stream().map { Arguments.of(it.name, it) }
        }
    }
}
