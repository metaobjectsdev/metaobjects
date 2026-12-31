package com.metaobjects.integration.kotlin.api.guarded

import com.fasterxml.jackson.databind.ObjectMapper
import com.metaobjects.integration.kotlin.api.ApiContractAssertions
import com.metaobjects.integration.kotlin.api.ApiContractScenarioLoader
import com.metaobjects.integration.kotlin.api.ApiContractScenarios.ApiScenario
import com.metaobjects.integration.kotlin.api.guarded.generated.GeneratedGuardedControllerHarness
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.DisplayName
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertDoesNotThrow
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.Arguments
import org.junit.jupiter.params.provider.MethodSource
import java.nio.file.Files
import java.nio.file.Path
import java.util.stream.Stream
import com.metaobjects.testsupport.Proof

/**
 * The Kotlin GENERATED lane of the guarded-routes api-contract sub-corpus
 * (`fixtures/api-contract-conformance/guarded/`): every derived CRUD controller emitted under
 * `api.guard: required` (entity, M:N traversal, read-only projection, view-backed report, and TPH
 * base + subtypes), paired with `CatalogPolicy` and `Actors`, served over embedded Tomcat + Exposed.
 */
@DisplayName("API contract guarded — GENERATED Kotlin Spring controllers under api.guard=required over embedded Tomcat")
internal class GuardedGeneratedApiContractConformanceTest {

    @Test
    @DisplayName("Spring context fails to start without Policy or Actors beans, and starts with both")
    fun springContextRequiresPolicyAndActors() {
        assertDoesNotThrow { HARNESS.verifySpringContextStartup() }
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("scenarios")
    fun scenario(name: String, scenario: ApiScenario) {
        assertDoesNotThrow {
            HARNESS.reset()
            for (req in scenario.requests) {
                val res = HARNESS.exchange(req.method, req.path, req.body, req.headers)
                ApiContractAssertions.assertResponse(scenario.name, req, res.status, HARNESS.parseBody(res.body))
            }
            Proof.proveFile(Path.of(scenario.sourcePath))
        }
    }

    companion object {
        private lateinit var HARNESS: GeneratedGuardedControllerHarness
        private lateinit var GEN_DIR: Path

        @BeforeAll
        @JvmStatic
        fun setUp() {
            val root = ApiContractScenarioLoader.findCorpusRoot().resolve("guarded")
            @Suppress("UNCHECKED_CAST")
            val seed = ObjectMapper().readValue(root.resolve("seed.json").toFile(), Map::class.java) as Map<String, Any?>
            GEN_DIR = Files.createTempDirectory("guarded-generated-kotlin")
            HARNESS = GeneratedGuardedControllerHarness(root, GEN_DIR, seed)
        }

        @AfterAll
        @JvmStatic
        fun tearDown() {
            if (::HARNESS.isInitialized) HARNESS.close()
            if (::GEN_DIR.isInitialized) GEN_DIR.toFile().deleteRecursively()
        }

        @JvmStatic
        fun scenarios(): Stream<Arguments> {
            val root = ApiContractScenarioLoader.findCorpusRoot().resolve("guarded")
            return ApiContractScenarioLoader.loadScenarios(root.resolve("scenarios")).stream().map { Arguments.of(it.name, it) }
        }
    }
}
