package com.metaobjects.integration.api;

import com.metaobjects.testsupport.Proof;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.integration.api.ApiContractScenarios.ApiRequest;
import com.metaobjects.integration.api.ApiContractScenarios.ApiScenario;
import com.metaobjects.integration.api.generated.GeneratedAuthorControllerHarness;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;

/**
 * Cross-port API contract conformance — Java GENERATED-controller lane (SP-F Unit 1).
 *
 * <p>Where the sibling {@link ApiContractConformanceTest} drives a hand-rolled
 * reference server, this lane drives the <strong>generated</strong> Spring
 * {@code @RestController} (emitted by {@code codegen-spring}) over HTTP via
 * {@link GeneratedAuthorControllerHarness} (generate→compile→embedded Tomcat). It proves
 * the deployed Java API artifact — the generated controller — implements the
 * cross-port contract, not just a hand-written stand-in.</p>
 *
 * <p>The generated controller is hosted UNMODIFIED. The only hand-written piece
 * is the in-memory {@code AuthorRepository} impl behind the generated repository
 * interface (the consumer seam MetaObjects intentionally leaves unimplemented);
 * it is test scaffolding, not a conformance subject. Same 20 scenarios, same
 * {@code expect} bytes, same {@link ApiContractAssertions} as every other port's
 * lane.</p>
 *
 * <p>Run on-demand:
 * <pre>{@code
 *   mvn -f server/java/integration-tests/pom.xml \
 *     test -Dtest=ApiContractGeneratedConformanceTest
 * }</pre>
 */
@DisplayName("API contract — GENERATED Spring controller (codegen-spring) over embedded Tomcat")
final class ApiContractGeneratedConformanceTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Path CORPUS = ApiContractScenarioLoader.findCorpusRoot();
    private static final List<ApiScenario> SCENARIOS =
        ApiContractScenarioLoader.loadScenarios(CORPUS.resolve("scenarios"));
    private static final List<ApiScenario> DECLARED_SORT_SCENARIOS =
        ApiContractScenarioLoader.loadScenarios(CORPUS.resolve("declared-sort").resolve("scenarios"));

    @SuppressWarnings("unchecked")
    private static final List<Map<String, Object>> SEED_ROWS;
    static {
        try {
            String text = Files.readString(CORPUS.resolve("seed.json"), StandardCharsets.UTF_8);
            Map<String, Object> parsed = MAPPER.readValue(text, Map.class);
            Object rows = parsed.get("rows");
            if (!(rows instanceof List<?>))
                throw new IllegalStateException("seed.json: missing 'rows' array");
            SEED_ROWS = (List<Map<String, Object>>) rows;
        } catch (IOException e) {
            throw new RuntimeException("could not load seed.json", e);
        }
    }

    /**
     * The generate→compile→load step is expensive, so the harness is built ONCE
     * per class (the generated artifacts + classloader are reused). Per-scenario
     * isolation comes from {@link GeneratedAuthorControllerHarness#reset(boolean)}
     * rebuilding a freshly-seeded repo + controller + Tomcat.
     */
    private static GeneratedAuthorControllerHarness HARNESS;
    private static GeneratedAuthorControllerHarness DECLARED_SORT_HARNESS;

    @BeforeAll
    static void setUp() throws Exception {
        Path genDir = Files.createTempDirectory("sp-f-generated-author-controller");
        HARNESS = new GeneratedAuthorControllerHarness(CORPUS, genDir, SEED_ROWS);
        Path declaredDir = Files.createTempDirectory("sp-f-generated-author-declared-sort");
        DECLARED_SORT_HARNESS = new GeneratedAuthorControllerHarness(CORPUS, declaredDir, SEED_ROWS, "declared");
    }

    @AfterAll
    static void tearDown() throws Exception {
        if (HARNESS != null) HARNESS.close();
        if (DECLARED_SORT_HARNESS != null) DECLARED_SORT_HARNESS.close();
    }

    static Stream<Arguments> scenarios() {
        return SCENARIOS.stream().map(s -> Arguments.of(s.name(), s));
    }

    static Stream<Arguments> declaredSortScenarios() {
        return DECLARED_SORT_SCENARIOS.stream().map(s -> Arguments.of(s.name(), s));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("scenarios")
    void scenario(String name, ApiScenario scenario) {
        assertDoesNotThrow(() -> {
            HARNESS.reset(!scenario.truncate());
            for (ApiRequest req : scenario.requests()) {
                GeneratedAuthorControllerHarness.Response res =
                    HARNESS.exchange(req.method(), req.path(), req.body());
                Object parsed = HARNESS.parseBody(res.body());
                ApiContractAssertions.assertResponse(scenario.name(), req, res.status(), parsed);
            }
            Proof.proveFile(Path.of(scenario.sourcePath()));
        });
    }

    @ParameterizedTest(name = "declared-sort/{0}")
    @MethodSource("declaredSortScenarios")
    void declaredSortScenario(String name, ApiScenario scenario) {
        assertDoesNotThrow(() -> {
            DECLARED_SORT_HARNESS.reset(!scenario.truncate());
            for (ApiRequest req : scenario.requests()) {
                GeneratedAuthorControllerHarness.Response res =
                    DECLARED_SORT_HARNESS.exchange(req.method(), req.path(), req.body());
                Object parsed = DECLARED_SORT_HARNESS.parseBody(res.body());
                ApiContractAssertions.assertResponse(scenario.name(), req, res.status(), parsed);
            }
            Proof.proveFile(Path.of(scenario.sourcePath()));
        });
    }

    @Test
    void runtimeScreenAgainstLiveGeneratedServer() throws Exception {
        String bun = findBunExecutable();
        if (bun == null) {
            if ("1".equals(System.getenv("MO_RUNTIME_SCREEN_EXPECT"))) {
                org.junit.jupiter.api.Assertions.fail("MO_RUNTIME_SCREEN_EXPECT=1 but `bun` is not on PATH");
            }
            Assumptions.assumeTrue(false, "`bun` not installed; set MO_RUNTIME_SCREEN_EXPECT=1 in CI");
        }

        Path repoRoot = CORPUS.getParent().getParent();
        Path script = repoRoot.resolve("examples/dynamic-grid/scripts/prove-runtime-screen.tsx");
        org.junit.jupiter.api.Assertions.assertTrue(Files.isRegularFile(script), "missing proof script: " + script);

        HARNESS.reset(true);
        String baseUrl = HARNESS.baseUrl() + "/api";
        ProcessBuilder pb = new ProcessBuilder(bun, "run", script.toString());
        pb.directory(repoRoot.toFile());
        pb.environment().put("MO_LIVE_BASE_URL", baseUrl);
        pb.environment().put("MO_LIVE_BACKEND", "java");
        pb.redirectErrorStream(true);
        Process proc = pb.start();
        String output = new String(proc.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        int exit = proc.waitFor();
        if (!output.isBlank()) System.out.println(output.trim());
        org.junit.jupiter.api.Assertions.assertEquals(0, exit, "runtime screen proof failed:\n" + output);
        org.junit.jupiter.api.Assertions.assertTrue(
            output.contains("[runtime-screen] backend=java "),
            "missing proof summary line:\n" + output);
    }

    private static String findBunExecutable() {
        String pathEnv = System.getenv("PATH");
        if (pathEnv == null) return null;
        for (String dir : pathEnv.split(java.io.File.pathSeparator)) {
            if (dir.isEmpty()) continue;
            Path candidate = Path.of(dir, "bun");
            if (Files.isExecutable(candidate)) return candidate.toString();
        }
        return null;
    }
}
