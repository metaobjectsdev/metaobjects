package com.metaobjects.integration.api;

import com.metaobjects.testsupport.Proof;
import com.metaobjects.integration.api.ApiContractScenarios.ApiRequest;
import com.metaobjects.integration.api.ApiContractScenarios.ApiScenario;
import com.metaobjects.integration.api.generated.GeneratedExtendedControllerHarness;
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
 * The Java GENERATED-controller lane for the {@code extended} api-contract sub-corpus: an entity and
 * the extended object that is stored in its table each read what the other wrote, and the field the
 * extended object reads from a third entity is never written.
 *
 * <p>Generated lane only. Java's generated code has no SQL, so the store here is the consumer's
 * seam: this proves the DTOs, patches, repositories and routes, not a table mapping.</p>
 *
 * <p>Run on-demand:
 * {@code mvn -f server/java/integration-tests/pom.xml test -Dtest=ExtendedGeneratedApiContractConformanceTest}</p>
 */
@DisplayName("API contract extended — GENERATED Spring controllers (codegen-spring) over embedded Tomcat")
final class ExtendedGeneratedApiContractConformanceTest {

    private static final List<ApiScenario> SCENARIOS =
        ApiContractScenarioLoader.loadScenarios(ExtendedCorpus.scenariosDir());

    private static GeneratedExtendedControllerHarness HARNESS;

    @BeforeAll
    static void setUp() throws Exception {
        Path genDir = Files.createTempDirectory("extended-generated-controllers");
        HARNESS = new GeneratedExtendedControllerHarness(
            ExtendedCorpus.root(), ApiContractScenarioLoader.findCorpusRoot(), genDir,
            ExtendedCorpus.seedRows("customers"), ExtendedCorpus.seedRows("orders"));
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
                GeneratedExtendedControllerHarness.Response res =
                    HARNESS.exchange(req.method(), req.path(), req.body());
                Object parsed = HARNESS.parseBody(res.body());
                ApiContractAssertions.assertResponse(scenario.name(), req, res.status(), parsed);
            }
            Proof.proveFile(Path.of(scenario.sourcePath()));
        });
    }
}
