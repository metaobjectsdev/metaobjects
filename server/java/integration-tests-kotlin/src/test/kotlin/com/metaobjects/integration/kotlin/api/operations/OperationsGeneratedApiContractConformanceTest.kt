package com.metaobjects.integration.kotlin.api.operations

import com.fasterxml.jackson.databind.ObjectMapper
import com.metaobjects.integration.kotlin.api.ApiContractAssertions
import com.metaobjects.integration.kotlin.api.ApiContractScenarioLoader
import com.metaobjects.integration.kotlin.api.ApiContractScenarios.ApiScenario
import com.metaobjects.integration.kotlin.api.operations.generated.GeneratedOperationsHarness
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.assertDoesNotThrow
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.DisplayName
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.Arguments
import org.junit.jupiter.params.provider.MethodSource
import java.nio.file.Files
import java.util.stream.Stream
import com.metaobjects.testsupport.Proof
import java.nio.file.Path

/**
 * The Kotlin GENERATED lane of the declared-operations api-contract sub-corpus
 * (`fixtures/api-contract-conformance/operations/`): the `service` and `service-routes`
 * generators' output, with the corpus README's hand-written bodies and policy, served over an
 * embedded Tomcat.
 *
 * Generated lane only, as on every port: what is under test is whether the generators mount the
 * declared operations, and a hand-rolled server would answer every scenario by construction.
 */
@DisplayName("API contract operations — GENERATED Kotlin Spring service routes over embedded Tomcat")
internal class OperationsGeneratedApiContractConformanceTest {

    @ParameterizedTest(name = "{0}")
    @MethodSource("scenarios")
    fun scenario(name: String, scenario: ApiScenario) {
        assertDoesNotThrow {
            HARNESS.reset()
            for (req in scenario.requests) {
                val res = HARNESS.exchange(req.method, req.path, req.body, req.headers)
                val body = HARNESS.parseBody(res.body)
                ApiContractAssertions.assertResponse(scenario.name, req, res.status, body)
            }
            Proof.proveFile(Path.of(scenario.sourcePath))
        }
    }

    companion object {
        private lateinit var HARNESS: GeneratedOperationsHarness
        private lateinit var GEN_DIR: java.nio.file.Path

        @BeforeAll
        @JvmStatic
        fun setUp() {
            val root = ApiContractScenarioLoader.findCorpusRoot().resolve("operations")
            @Suppress("UNCHECKED_CAST")
            val seed = ObjectMapper().readValue(root.resolve("seed.json").toFile(), Map::class.java) as Map<String, Any?>
            @Suppress("UNCHECKED_CAST")
            val notes = seed["notes"] as List<Map<String, Any?>>
            GEN_DIR = Files.createTempDirectory("operations-generated-kotlin")
            HARNESS = GeneratedOperationsHarness(root, GEN_DIR, notes)
        }

        @AfterAll
        @JvmStatic
        fun tearDown() {
            if (::HARNESS.isInitialized) HARNESS.close()
            if (::GEN_DIR.isInitialized) GEN_DIR.toFile().deleteRecursively()
        }

        @JvmStatic
        fun scenarios(): Stream<Arguments> {
            val root = ApiContractScenarioLoader.findCorpusRoot().resolve("operations")
            return ApiContractScenarioLoader.loadScenarios(root.resolve("scenarios")).stream().map { Arguments.of(it.name, it) }
        }
    }
}
