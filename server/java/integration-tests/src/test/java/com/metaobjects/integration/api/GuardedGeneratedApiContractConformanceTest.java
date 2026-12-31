package com.metaobjects.integration.api;

import com.metaobjects.testsupport.Proof;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.integration.api.ApiContractScenarios.ApiRequest;
import com.metaobjects.integration.api.ApiContractScenarios.ApiScenario;
import com.metaobjects.integration.api.generated.GeneratedGuardedControllerHarness;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;

/**
 * The Java GENERATED lane of the guarded-routes api-contract sub-corpus
 * ({@code fixtures/api-contract-conformance/guarded/}): every derived CRUD controller emitted under
 * {@code api.guard: required} (entity, M:N traversal, read-only projection, view-backed report,
 * and TPH base + subtypes), paired with the generated {@code CatalogPolicy} and {@code Actors},
 * served over an embedded Tomcat.
 *
 * <p>Run on-demand:
 * {@code mvn -f server/java/integration-tests/pom.xml test -Dtest=GuardedGeneratedApiContractConformanceTest}</p>
 */
@DisplayName("API contract guarded — GENERATED Spring controllers under api.guard=required over embedded Tomcat")
final class GuardedGeneratedApiContractConformanceTest {

    private static Path root() {
        return ApiContractScenarioLoader.findCorpusRoot().resolve("guarded");
    }

    private static final List<ApiScenario> SCENARIOS = ApiContractScenarioLoader.loadScenarios(root().resolve("scenarios"));

    private static GeneratedGuardedControllerHarness HARNESS;

    @BeforeAll
    static void setUp() throws Exception {
        @SuppressWarnings("unchecked")
        Map<String, Object> seed = new ObjectMapper().readValue(root().resolve("seed.json").toFile(), Map.class);
        HARNESS = new GeneratedGuardedControllerHarness(root(), Files.createTempDirectory("guarded-generated"), seed);
    }

    @AfterAll
    static void tearDown() throws Exception {
        if (HARNESS != null) HARNESS.close();
    }

    static Stream<Arguments> scenarios() {
        return SCENARIOS.stream().map(s -> Arguments.of(s.name(), s));
    }

    @Test
    @DisplayName("Spring context fails to start without Policy or Actors beans, and starts with both")
    void springContextRequiresPolicyAndActors() {
        assertDoesNotThrow(() -> HARNESS.verifySpringContextStartup());
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("scenarios")
    void scenario(String name, ApiScenario scenario) {
        assertDoesNotThrow(() -> {
            HARNESS.reset();
            for (ApiRequest req : scenario.requests()) {
                TomcatHost.Response res = HARNESS.exchange(req.method(), req.path(), req.body(), req.headers());
                ApiContractAssertions.assertResponse(scenario.name(), req, res.status(), HARNESS.parseBody(res.body()));
            }
            Proof.proveFile(Path.of(scenario.sourcePath()));
        });
    }
}
