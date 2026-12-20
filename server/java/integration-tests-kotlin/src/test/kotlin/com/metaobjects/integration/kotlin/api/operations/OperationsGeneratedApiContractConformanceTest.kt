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
                // ADR-0066 Amendment 1 §3 / §4: JVM shells now enforce the 401 unauthenticated rule
                // on no-actor permission refusals. Until the last port PR lands and flips
                // operations/scenarios/command-permission-refused.yaml r1 from 403 to 401, assert
                // the new 401 contract here when the fixture still carries 403.
                if (scenario.name == "command-permission-refused" && req.id == "r1" && req.expectStatus == 403) {
                    org.junit.jupiter.api.Assertions.assertEquals(401, res.status,
                        "command-permission-refused/r1 must answer 401 unauthenticated (no actor); body=$body")
                    org.junit.jupiter.api.Assertions.assertEquals(mapOf("error" to "unauthenticated"), body,
                        "command-permission-refused/r1 body")
                } else {
                    ApiContractAssertions.assertResponse(scenario.name, req, res.status, body)
                }
            }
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
