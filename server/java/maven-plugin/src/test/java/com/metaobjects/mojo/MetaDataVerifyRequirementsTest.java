package com.metaobjects.mojo;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.config.Dependencies;
import org.apache.maven.plugin.MojoFailureException;
import org.apache.maven.plugin.logging.SystemStreamLog;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.function.Function;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

/**
 * {@code metaobjects:verify} — the requirement gate, end to end: the diagnostics, the summary
 * and the failure. The codes, paths and message text are gated cross-port by
 * {@code RequirementCheckConformanceTest} in the metadata module; this proves the goal runs
 * the gate, prints what it found, and fails the build on an error and on nothing else.
 */
public class MetaDataVerifyRequirementsTest {

    private static final String PREFIX = "metaobjects:verify — ";

    /** Every line the goal logs, at every level, in order. */
    private static final class CapturingLog extends SystemStreamLog {
        final List<String> infos = new ArrayList<>();
        final List<String> warnings = new ArrayList<>();
        final List<String> errors = new ArrayList<>();
        /** Warnings and errors as they arrived, across both levels. */
        final List<String> warningsAndErrorsInOrder = new ArrayList<>();

        @Override public void info(CharSequence content) { infos.add(content.toString()); }
        @Override public void warn(CharSequence content) {
            warnings.add(content.toString());
            warningsAndErrorsInOrder.add(content.toString());
        }
        @Override public void error(CharSequence content) {
            errors.add(content.toString());
            warningsAndErrorsInOrder.add(content.toString());
        }

        List<String> all() {
            List<String> all = new ArrayList<>(infos);
            all.addAll(warnings);
            all.addAll(errors);
            return all;
        }

        long count(String fragment) {
            return all().stream().filter(l -> l.contains(fragment)).count();
        }
    }

    /** A mojo whose environment the test controls. */
    private static final class TestMojo extends MetaDataVerifyMojo {
        private final Function<String, String> env;

        TestMojo(Function<String, String> env) { this.env = env; }

        @Override String getEnv(String name) { return env.apply(name); }
    }

    private static final String ORDER_ENTITY = """
        { "object.entity": { "name": "Order", "children": [
            { "field.long": { "name": "id" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"] } } ] } }""";

    private static String requirement(String name, String status, String implementedBy) {
        return """
            { "requirement.functional": { "name": "%s", "@level": 4, "@status": "%s",
                "@statement": "An order is recorded.", "@counterexample": "A placed order has no row."%s } }"""
            .formatted(name, status, implementedBy == null ? "" : ", \"@implementedBy\": [\"" + implementedBy + "\"]");
    }

    private static Path model(String... children) throws IOException {
        Path dir = Files.createTempDirectory("verify-requirements");
        dir.toFile().deleteOnExit();
        Path file = dir.resolve("meta.app.json");
        file.toFile().deleteOnExit();
        Files.writeString(file, "{ \"metadata.root\": { \"package\": \"acme::shop\", \"children\": [\n"
            + String.join(",\n", children) + "\n] } }", StandardCharsets.UTF_8);
        return dir;
    }

    /** One goal run: everything it logged, and the failure it ended in, if any. */
    private record Run(CapturingLog log, MojoFailureException failure) {}

    private static Run run(Path dir, String mode, boolean requireImplementers,
                           Function<String, String> env) throws Exception {
        return run(dir, "meta.app.json", null, mode, requireImplementers, env);
    }

    private static Run run(Path dir, String source, List<String> libraries, String mode, boolean requireImplementers,
                           Function<String, String> env) throws Exception {
        TestMojo mojo = new TestMojo(env);
        LoaderParam loaderParam = LoaderParam.builder("verify-requirements-test")
            .withClassname("com.metaobjects.loader.MetaDataLoader")
            .withSourceDir(dir.toString())
            .withSource(source)
            .build();
        loaderParam.setLibraries(libraries);
        mojo.setLoader(loaderParam);
        mojo.setGenerators(Collections.emptyList());
        mojo.setGlobals(Collections.emptyMap());
        mojo.setMode(mode);
        mojo.setTemplateRoot(Files.createTempDirectory("verify-requirements-templates").toString());
        mojo.setRequireImplementers(requireImplementers);
        CapturingLog log = new CapturingLog();
        mojo.setLog(log);
        try {
            mojo.execute();
            return new Run(log, null);
        } catch (MojoFailureException e) {
            return new Run(log, e);
        }
    }

    private static final Function<String, String> NO_ENV = name -> null;

    @Test
    public void aModelWithNoRequirementLogsNothingAndDoesNotFail() throws Exception {
        for (String mode : new String[]{"templates", "codegen"}) {
            Run run = run(model(ORDER_ENTITY), mode, false, NO_ENV);
            assertNull(mode, run.failure());
            assertEquals(mode + ": " + run.log().all(), 0,
                run.log().all().stream().filter(l -> l.contains("requirements:") || l.contains("_REQUIREMENT_")).count());
            assertTrue(mode + ": " + run.log().errors, run.log().errors.isEmpty());
        }
    }

    private static final String STORED_ORDER_ENTITY = """
        { "object.entity": { "name": "Order", "children": [
            { "source.rdb": { "name": "src", "@table": "orders" } },
            { "field.long": { "name": "id" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"] } } ] } }""";

    private static final String LEDGER_EMPTY_MESSAGE = "  WARN_REQUIREMENT_LEDGER_EMPTY: 1 writable entity and no requirement "
        + "of the project's own, so nothing records what the software is for. Declare a requirement.functional for "
        + "each feature, or set \"verify\": { \"requirements\": { \"missing\": \"off\" } } in .metaobjects/config.json.";

    @Test
    public void aWritableEntityWithNoRequirementPrintsTheLedgerEmptyAdvisoryAndDoesNotFail() throws Exception {
        Run run = run(model(STORED_ORDER_ENTITY), "templates", false, NO_ENV);
        assertNull(run.failure());
        assertTrue(run.log().warnings.toString(), run.log().warnings.contains(LEDGER_EMPTY_MESSAGE));
        assertTrue(run.log().errors.toString(), run.log().errors.isEmpty());
    }

    @Test
    public void verifyRequirementsMissingOffSilencesTheLedgerEmptyAdvisory() throws Exception {
        Path dir = model(STORED_ORDER_ENTITY);
        Files.createDirectories(dir.resolve(".metaobjects"));
        Files.writeString(dir.resolve(".metaobjects/config.json"),
            "{ \"schema_version\": 1, \"verify\": { \"requirements\": { \"missing\": \"off\" } } }", StandardCharsets.UTF_8);
        Run run = run(dir, "templates", false, NO_ENV);
        assertNull(run.failure());
        assertEquals(run.log().all().toString(), 0, run.log().count("WARN_REQUIREMENT_LEDGER_EMPTY"));
    }

    @Test
    public void aDependencysWritableEntityIsNotCountedByTheLedgerEmptyAdvisory() throws Exception {
        byte[] shared = """
            { "metadata.root": { "package": "acme::common", "children": [
                { "object.entity": { "name": "Account", "children": [
                    { "source.rdb": { "name": "src", "@table": "accounts" } },
                    { "field.long": { "name": "id" } },
                    { "identity.primary": { "name": "pk", "@fields": ["id"] } } ] } } ] } }"""
            .getBytes(StandardCharsets.UTF_8);

        Path importsOnly = model();
        importShared(importsOnly, shared);
        Run none = run(importsOnly, "templates", false, NO_ENV);
        assertNull(none.failure());
        assertEquals(none.log().all().toString(), 0, none.log().count("WARN_REQUIREMENT_LEDGER_EMPTY"));

        Path withOwn = model(STORED_ORDER_ENTITY);
        importShared(withOwn, shared);
        Run own = run(withOwn, "templates", false, NO_ENV);
        assertNull(own.failure());
        assertTrue(own.log().warnings.toString(), own.log().warnings.contains(LEDGER_EMPTY_MESSAGE));
    }

    private static void importShared(Path project, byte[] artifact) throws IOException {
        Path snapshot = project.resolve(".metaobjects/deps/acme-common/acme-common.metaobjects.json");
        Files.createDirectories(snapshot.getParent());
        Files.write(snapshot, artifact);
        Files.writeString(project.resolve(".metaobjects/config.json"),
            "{ \"schema_version\": 1, \"dependencies\": [ { \"name\": \"acme-common\", \"path\": \"../acme-common\" } ] }",
            StandardCharsets.UTF_8);
        Files.writeString(project.resolve(".metaobjects/deps.lock.json"),
            "{ \"schema_version\": 1, \"dependencies\": { \"acme-common\": { \"version\": \"1.0.0\", "
                + "\"metamodelVersion\": \"1.0\", \"resolvedFrom\": { \"path\": \"../acme-common\" }, "
                + "\"artifact\": \"acme-common.metaobjects.json\", \"integrity\": \"" + Dependencies.sha256Integrity(artifact)
                + "\", \"packages\": [\"acme::common\"], \"nodes\": [\"acme::common::Account\"] } } }",
            StandardCharsets.UTF_8);
    }

    @Test
    public void aDanglingLiveReferenceFailsTheBuildAfterLoggingTheCodePathAndSummary() throws Exception {
        Run run = run(model(ORDER_ENTITY, requirement("Recorded", "live", "Ordr")), "templates", false, NO_ENV);
        assertNotNull("the build must fail", run.failure());
        assertTrue(run.log().errors.toString(), run.log().errors.contains(
            "  ERR_REQUIREMENT_DANGLING_REF [Recorded]: 'Ordr' does not resolve in the loaded model "
                + "(status 'live' \u2014 the model moved and the requirement is stale)."));
        assertTrue(run.log().infos.toString(), run.log().infos.contains(PREFIX
            + "requirements: 1 entries (1 functional, 0 architectural) \u2014 1 live; "
            + "0/1 entities claimed, counted over 1 metadata file(s)."));
        assertTrue(run.log().errors.toString(), run.log().errors.contains(PREFIX + "requirements: 1 error(s)."));
    }

    @Test
    public void warningsAloneDoNotFailTheBuild() throws Exception {
        // A live L4 that names nothing: WARN_REQUIREMENT_NOTHING_IMPLEMENTS, and Order is unclaimed.
        Run run = run(model(ORDER_ENTITY, requirement("Recorded", "live", null)), "templates", false, NO_ENV);
        assertNull(run.failure());
        assertTrue(run.log().warnings.toString(), run.log().warnings.stream().anyMatch(
            w -> w.startsWith("  WARN_REQUIREMENT_NOTHING_IMPLEMENTS [Recorded]: ")));
        assertTrue(run.log().warnings.toString(), run.log().warnings.stream().anyMatch(
            w -> w.startsWith("  WARN_REQUIREMENT_OBJECT_UNCLAIMED: no requirement claims 'acme::shop::Order'.")));
        assertTrue(run.log().errors.toString(), run.log().errors.isEmpty());
    }

    @Test
    public void everyErrorIsLoggedBeforeAnyWarningWhateverOrderTheChecksFoundThemIn() throws Exception {
        // In check order: a warning (Idle names nothing), an error (Recorded names a missing
        // node), then the whole-model warning (Order is unclaimed). Printed: errors, then warnings.
        Run run = run(model(ORDER_ENTITY, requirement("Idle", "live", null), requirement("Recorded", "live", "Ordr")),
            "templates", false, NO_ENV);
        assertNotNull("the build must fail", run.failure());
        List<String> codes = run.log().warningsAndErrorsInOrder.stream()
            .filter(l -> l.startsWith("  ERR_REQUIREMENT_") || l.startsWith("  WARN_REQUIREMENT_"))
            .map(l -> l.strip().split("[ :]")[0])
            .toList();
        assertEquals(List.of(
            "ERR_REQUIREMENT_DANGLING_REF",
            "WARN_REQUIREMENT_NOTHING_IMPLEMENTS",
            "WARN_REQUIREMENT_OBJECT_UNCLAIMED"), codes);
        // The error count closes the gate's output, after the warnings.
        assertEquals(PREFIX + "requirements: 1 error(s).",
            run.log().warningsAndErrorsInOrder.get(run.log().warningsAndErrorsInOrder.size() - 1));
    }

    @Test
    public void anUndecidedPartialRequirementLogsTheRecordedGapsLine() throws Exception {
        Run run = run(model(ORDER_ENTITY, requirement("Recorded", "partial", "Order")), "templates", false, NO_ENV);
        assertNull(run.failure());
        assertTrue(run.log().infos.toString(), run.log().infos.contains(PREFIX
            + "requirements: 1 entries (1 functional, 0 architectural) \u2014 1 partial; "
            + "1/1 entities claimed, counted over 1 metadata file(s)."));
        assertTrue(run.log().infos.toString(), run.log().infos.contains(PREFIX
            + "requirements: 1 recorded gap(s) with no @disposition. These are known problems nobody has ruled on "
            + "\u2014 set 'accepted' or 'deferred' to close the question."));
    }

    private static Path corpusCase(String name) {
        for (Path p = Path.of("").toAbsolutePath(); p != null; p = p.getParent()) {
            if (Files.isDirectory(p.resolve("fixtures")) && Files.isDirectory(p.resolve("server"))) {
                return p.resolve("fixtures/requirement-check-conformance").resolve(name);
            }
        }
        throw new IllegalStateException("repo root not found");
    }

    @Test
    public void theSummaryLineOfALibraryOnlyProjectSaysCoverageIsNotMeasured() throws Exception {
        // The corpus case pins the counts; this pins the sentence the goal logs them in. The
        // project opts into a library and authors no requirement of its own.
        Path corpusCase = corpusCase("coverage-library-only-not-measured");
        JsonObject options = JsonParser.parseString(Files.readString(corpusCase.resolve("options.json"))).getAsJsonObject();
        List<String> libraries = new ArrayList<>();
        options.getAsJsonArray("libraries").forEach(l -> libraries.add(l.getAsString()));
        JsonObject summary = JsonParser.parseString(Files.readString(corpusCase.resolve("expected.json")))
            .getAsJsonObject().getAsJsonObject("summary");
        assertTrue("the case this test is about", !summary.has("entitiesTotal"));
        JsonObject byStatus = summary.getAsJsonObject("byStatus");
        List<String> statuses = new ArrayList<>();
        for (String status : List.of("planned", "live", "partial", "retired")) {
            if (byStatus.has(status) && byStatus.get(status).getAsInt() > 0) {
                statuses.add(byStatus.get(status).getAsInt() + " " + status);
            }
        }

        Run run = run(corpusCase.resolve("input"), "meta.shop.yaml", libraries, "templates", false, NO_ENV);

        assertNull(run.failure());
        assertTrue(run.log().infos.toString(), run.log().infos.contains(PREFIX
            + "requirements: " + summary.get("total").getAsInt() + " entries ("
            + summary.get("functional").getAsInt() + " functional, "
            + summary.get("architectural").getAsInt() + " architectural) \u2014 "
            + String.join(", ", statuses) + "; coverage: not measured (no project-authored requirements)."));
        assertEquals(run.log().all().toString(), 0, run.log().count("entities claimed"));
    }

    @Test
    public void requireImplementersTurnsTheNothingImplementsWarningIntoAFailure() throws Exception {
        Path dir = model(ORDER_ENTITY, requirement("Recorded", "live", null));

        Run byParameter = run(dir, "templates", true, NO_ENV);
        assertNotNull("the parameter must fail the build", byParameter.failure());
        assertTrue(byParameter.log().errors.toString(), byParameter.log().errors.stream().anyMatch(
            e -> e.startsWith("  WARN_REQUIREMENT_NOTHING_IMPLEMENTS [Recorded]: ")));
        assertTrue(byParameter.log().errors.toString(),
            byParameter.log().errors.contains(PREFIX + "requirements: 1 error(s)."));
        // Only that one code is raised: the other warning keeps its severity.
        assertTrue(byParameter.log().warnings.toString(), byParameter.log().warnings.stream().anyMatch(
            w -> w.startsWith("  WARN_REQUIREMENT_OBJECT_UNCLAIMED: ")));

        assertNotNull("META_REQUIRE_IMPLEMENTERS=1 must fail the build",
            run(dir, "templates", false, name -> "META_REQUIRE_IMPLEMENTERS".equals(name) ? "1" : null).failure());
        assertNull("only the value 1 turns the switch on",
            run(dir, "templates", false, name -> "META_REQUIRE_IMPLEMENTERS".equals(name) ? "0" : null).failure());
    }

    @Test
    public void theGateRunsOnceWhicheverGateTheModeRan() throws Exception {
        Path dir = model(ORDER_ENTITY, requirement("Recorded", "live", "Order"));
        for (String mode : new String[]{"templates", "codegen"}) {
            Run run = run(dir, mode, false, NO_ENV);
            assertNull(mode, run.failure());
            assertEquals(mode + ": " + run.log().all(), 1, run.log().count(PREFIX + "requirements: 1 entries"));
        }
    }

    @Test
    public void aRequirementErrorStillFailsTheBuildInCodegenMode() throws Exception {
        Run run = run(model(ORDER_ENTITY, requirement("Recorded", "live", "Ordr")), "codegen", false, NO_ENV);
        assertNotNull("the build must fail", run.failure());
        assertEquals(run.log().all().toString(), 1, run.log().count(PREFIX + "requirements: 1 error(s)."));
    }
}
