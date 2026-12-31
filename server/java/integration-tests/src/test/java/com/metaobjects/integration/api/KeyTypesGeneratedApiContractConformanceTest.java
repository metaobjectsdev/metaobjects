package com.metaobjects.integration.api;

import com.metaobjects.testsupport.Proof;
import com.metaobjects.integration.api.ApiContractScenarios.ApiRequest;
import com.metaobjects.integration.api.ApiContractScenarios.ApiScenario;
import com.metaobjects.integration.api.generated.GeneratedKeyTypesControllerHarness;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;

/**
 * The Java GENERATED-controller lane for the {@code key-types} api-contract sub-corpus: the
 * generated CRUD routes of an entity keyed by a {@code field.uuid}, a {@code field.string} or a
 * {@code field.int} bind, parse and address that key.
 *
 * <p>Generated lane ONLY, on every port: what is under test is whether the GENERATOR emits routes
 * and repository seams typed by the key, which a hand-rolled reference server would satisfy by
 * construction.</p>
 *
 * <p>Run on-demand:
 * {@code mvn -f server/java/integration-tests/pom.xml test -Dtest=KeyTypesGeneratedApiContractConformanceTest}</p>
 */
@DisplayName("API contract key-types — GENERATED Spring controllers (codegen-spring) over embedded Tomcat")
final class KeyTypesGeneratedApiContractConformanceTest {

    private static final List<ApiScenario> SCENARIOS =
        ApiContractScenarioLoader.loadScenarios(KeyTypesCorpus.scenariosDir());

    private static GeneratedKeyTypesControllerHarness HARNESS;

    @BeforeAll
    static void setUp() throws Exception {
        Path genDir = Files.createTempDirectory("key-types-generated-controllers");
        HARNESS = new GeneratedKeyTypesControllerHarness(
            KeyTypesCorpus.root(), ApiContractScenarioLoader.findCorpusRoot(), genDir,
            KeyTypesCorpus.seedRows("devices"), KeyTypesCorpus.seedRows("countries"),
            KeyTypesCorpus.seedRows("levels"));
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
                GeneratedKeyTypesControllerHarness.Response res =
                    HARNESS.exchange(req.method(), req.path(), req.body());
                Object parsed = HARNESS.parseBody(res.body());
                ApiContractAssertions.assertResponse(scenario.name(), req, res.status(), parsed);
            }
            Proof.proveFile(Path.of(scenario.sourcePath()));
        });
    }
}
