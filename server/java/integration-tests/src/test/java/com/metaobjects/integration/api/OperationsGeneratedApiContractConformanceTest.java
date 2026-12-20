package com.metaobjects.integration.api;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.integration.api.ApiContractScenarios.ApiRequest;
import com.metaobjects.integration.api.ApiContractScenarios.ApiScenario;
import com.metaobjects.integration.api.generated.GeneratedOperationsHarness;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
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
 * The Java GENERATED lane of the declared-operations api-contract sub-corpus
 * ({@code fixtures/api-contract-conformance/operations/}): the {@code service} and
 * {@code service-routes} generators' output, with the corpus README's hand-written bodies and
 * policy, served over an embedded Tomcat.
 *
 * <p>Generated lane only, as on every port: what is under test is whether the generators mount
 * the declared operations, and a hand-rolled server would answer every scenario by construction.</p>
 *
 * <p>Run on-demand:
 * {@code mvn -f server/java/integration-tests/pom.xml test -Dtest=OperationsGeneratedApiContractConformanceTest}</p>
 */
@DisplayName("API contract operations — GENERATED Spring service routes over embedded Tomcat")
final class OperationsGeneratedApiContractConformanceTest {

    private static Path root() {
        return ApiContractScenarioLoader.findCorpusRoot().resolve("operations");
    }

    private static final List<ApiScenario> SCENARIOS = ApiContractScenarioLoader.loadScenarios(root().resolve("scenarios"));

    private static GeneratedOperationsHarness HARNESS;

    @BeforeAll
    static void setUp() throws Exception {
        @SuppressWarnings("unchecked")
        Map<String, Object> seed = new ObjectMapper().readValue(root().resolve("seed.json").toFile(), Map.class);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> notes = (List<Map<String, Object>>) seed.get("notes");
        HARNESS = new GeneratedOperationsHarness(root(), Files.createTempDirectory("operations-generated"), notes);
    }

    @AfterAll
    static void tearDown() throws Exception {
        if (HARNESS != null) HARNESS.close();
    }

    static Stream<Arguments> scenarios() {
        return SCENARIOS.stream().map(s -> Arguments.of(s.name(), s));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("scenarios")
    void scenario(String name, ApiScenario scenario) {
        assertDoesNotThrow(() -> {
            HARNESS.reset();
            for (ApiRequest req : scenario.requests()) {
                TomcatHost.Response res = HARNESS.exchange(req.method(), req.path(), req.body(), req.headers());
                Object body = HARNESS.parseBody(res.body());
                // ADR-0066 Amendment 1 §3 / §4: JVM shells now enforce the 401 unauthenticated rule
                // on no-actor permission refusals. Until the last port PR lands and flips
                // operations/scenarios/command-permission-refused.yaml r1 from 403 to 401, assert
                // the new 401 contract here when the fixture still carries 403.
                if ("command-permission-refused".equals(scenario.name()) && "r1".equals(req.id())
                        && req.expectStatus() == 403) {
                    org.junit.jupiter.api.Assertions.assertEquals(401, res.status(),
                        "command-permission-refused/r1 must answer 401 unauthenticated (no actor); body=" + body);
                    org.junit.jupiter.api.Assertions.assertEquals(Map.of("error", "unauthenticated"), body,
                        "command-permission-refused/r1 body");
                } else {
                    ApiContractAssertions.assertResponse(scenario.name(), req, res.status(), body);
                }
            }
        });
    }
}
