package com.metaobjects.integration.api;

import com.metaobjects.testsupport.Proof;
import com.metaobjects.integration.api.ApiContractScenarios.ApiRequest;
import com.metaobjects.integration.api.ApiContractScenarios.ApiScenario;
import com.metaobjects.integration.api.generated.GeneratedGroupsControllerHarness;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;

/**
 * The Java GENERATED-controller lane for the {@code groups} api-contract sub-corpus (ADR-0075).
 */
@DisplayName("API contract groups — GENERATED Spring controllers (codegen-spring) over embedded Tomcat")
final class GroupsGeneratedApiContractConformanceTest {

    private static final List<ApiScenario> SCENARIOS =
        ApiContractScenarioLoader.loadScenarios(GroupsCorpus.scenariosDir());

    private static GeneratedGroupsControllerHarness HARNESS;

    @BeforeAll
    static void setUp() throws Exception {
        Path genDir = Files.createTempDirectory("groups-generated-controllers");
        Map<String, List<Map<String, Object>>> seeds = new LinkedHashMap<>();
        seeds.put("categories", GroupsCorpus.seedRows("categories"));
        seeds.put("contacts", GroupsCorpus.seedRows("contacts"));
        seeds.put("articles", GroupsCorpus.seedRows("articles"));
        seeds.put("plain_notes", GroupsCorpus.seedRows("plain_notes"));
        HARNESS = new GeneratedGroupsControllerHarness(
            GroupsCorpus.root(), ApiContractScenarioLoader.findCorpusRoot(), genDir, seeds);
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
                GeneratedGroupsControllerHarness.Response res =
                    HARNESS.exchange(req.method(), req.path(), req.body());
                Object parsed = HARNESS.parseBody(res.body());
                ApiContractAssertions.assertResponse(scenario.name(), req, res.status(), parsed);
            }
            Proof.proveFile(Path.of(scenario.sourcePath()));
        });
    }
}
