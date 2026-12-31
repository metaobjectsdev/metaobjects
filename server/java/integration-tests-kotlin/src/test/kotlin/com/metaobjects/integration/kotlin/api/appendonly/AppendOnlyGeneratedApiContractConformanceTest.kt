package com.metaobjects.integration.kotlin.api.appendonly

import com.fasterxml.jackson.databind.ObjectMapper
import com.metaobjects.integration.kotlin.api.ApiContractAssertions
import com.metaobjects.integration.kotlin.api.ApiContractScenarioLoader
import com.metaobjects.integration.kotlin.api.ApiContractScenarios.ApiScenario
import com.metaobjects.integration.kotlin.api.appendonly.generated.GeneratedAppendOnlyControllerHarness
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

/** ADR-0074: Kotlin generated-controller lane for `fixtures/api-contract-conformance/append-only/`. */
@DisplayName("API contract append-only — GENERATED Kotlin Spring controller over embedded Tomcat")
internal class AppendOnlyGeneratedApiContractConformanceTest {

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
        private val MAPPER = ObjectMapper()
        private lateinit var HARNESS: GeneratedAppendOnlyControllerHarness

        @Suppress("UNCHECKED_CAST")
        @BeforeAll
        @JvmStatic
        fun setUp() {
            val corpus = ApiContractScenarioLoader.findCorpusRoot()
            val text = Files.readString(corpus.resolve("append-only/seed.json"), StandardCharsets.UTF_8)
            val seed = MAPPER.readValue(text, Map::class.java) as Map<String, List<Map<String, Any?>>>
            val genDir = Files.createTempDirectory("append-only-generated-kotlin-controllers")
            HARNESS = GeneratedAppendOnlyControllerHarness(corpus, genDir, seed)
        }

        @AfterAll
        @JvmStatic
        fun tearDown() {
            if (::HARNESS.isInitialized) HARNESS.close()
        }

        @JvmStatic
        fun scenarios(): Stream<Arguments> {
            val corpus = ApiContractScenarioLoader.findCorpusRoot()
            return ApiContractScenarioLoader.loadScenarios(corpus.resolve("append-only/scenarios"))
                .stream().map { Arguments.of(it.name, it) }
        }
    }
}
