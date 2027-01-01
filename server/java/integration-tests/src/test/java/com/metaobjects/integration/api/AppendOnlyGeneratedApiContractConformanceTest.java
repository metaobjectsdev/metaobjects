package com.metaobjects.integration.api;

import com.metaobjects.testsupport.Proof;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.integration.api.ApiContractScenarios.ApiRequest;
import com.metaobjects.integration.api.ApiContractScenarios.ApiScenario;
import com.metaobjects.integration.api.generated.GeneratedAppendOnlyControllerHarness;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;

/** ADR-0074: Java generated-controller lane for {@code fixtures/api-contract-conformance/append-only/}. */
@DisplayName("API contract append-only — GENERATED Spring controller (codegen-spring) over embedded Tomcat")
final class AppendOnlyGeneratedApiContractConformanceTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Path CORPUS = ApiContractScenarioLoader.findCorpusRoot();
    private static final List<ApiScenario> SCENARIOS =
        ApiContractScenarioLoader.loadScenarios(CORPUS.resolve("append-only/scenarios"));

    private static GeneratedAppendOnlyControllerHarness HARNESS;

    @SuppressWarnings("unchecked")
    @BeforeAll
    static void setUp() throws Exception {
        String text = Files.readString(CORPUS.resolve("append-only/seed.json"), StandardCharsets.UTF_8);
        Map<String, List<Map<String, Object>>> seed = MAPPER.readValue(text, Map.class);
        Path genDir = Files.createTempDirectory("append-only-generated-controllers");
        HARNESS = new GeneratedAppendOnlyControllerHarness(CORPUS, genDir, seed);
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
                GeneratedAppendOnlyControllerHarness.Response res =
                    HARNESS.exchange(req.method(), req.path(), req.body());
                Object parsed = HARNESS.parseBody(res.body());
                ApiContractAssertions.assertResponse(scenario.name(), req, res.status(), parsed);
            }
            Proof.proveFile(Path.of(scenario.sourcePath()));
        });
    }
}
