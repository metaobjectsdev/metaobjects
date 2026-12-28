package com.metaobjects.mojo;

import org.apache.maven.plugin.MojoFailureException;
import org.apache.maven.plugin.logging.SystemStreamLog;
import org.junit.After;
import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.stream.Stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

/**
 * {@code metaobjects:verify} — the model-rules gate, end to end (round 2 call 16(a); the systems
 * rules of ADR-0070 Amendment 5): the summary line, the diagnostics and the failure. The hook's
 * contract is gated cross-port by {@code ModelRulesConformanceTest}, the rules' codes and paths by
 * {@code SystemsRulesConformanceTest}, both in the metadata module. Kotlin runs this same goal.
 */
public class MetaDataVerifyModelRulesTest {

    private static final String PREFIX = "metaobjects:verify — ";

    private static final class CapturingLog extends SystemStreamLog {
        final List<String> infos = new ArrayList<>();
        final List<String> warnings = new ArrayList<>();
        final List<String> errors = new ArrayList<>();

        @Override public void info(CharSequence c) { infos.add(c.toString()); }
        @Override public void warn(CharSequence c) { warnings.add(c.toString()); }
        @Override public void error(CharSequence c) { errors.add(c.toString()); }
    }

    private static String model(String schedule, boolean maintain) {
        return """
            metadata:
              package: acme
              children:
                - system.software:
                    name: Parcels
                    children:
                      - resource.rdb:
                          name: db
                          schemas: [reporting]
                      - resource.objectStore:
                          name: drops
                          carries: [Feed]
                      - role.service:
                          name: exporter
                          children:
                            - grant.rdb:
                                resource: db
                                schema: reporting
                                access: read%MAINTAIN%
                      - app.job:
                          name: feedJob
                          runsAs: exporter
                          schedule: "%SCHEDULE%"
                          extracts: Line
                          provides: [Feed]
                - object.value:
                    name: Row
                    children:
                      - field.string: { name: code }
                - object.projection:
                    name: Line
                    children:
                      - source.rdb:
                          resource: Parcels.db
                          schema: reporting
                          kind: materializedView
                          materializedView: line
                      - field.string: { name: code }
                - api.batch:
                    name: Feed
                    children:
                      - operation.export:
                          name: lines
                          outputRef: Row
                          frequency: daily
                          availableBy: "03:00"
                          children:
                            - binding.file:
                                transport: sftp
                                path: lines/
                                fileName: "lines-{date}.csv"
                                format: csv
            """
            .replace("%MAINTAIN%", maintain ? "\n                    maintain: true" : "")
            .replace("%SCHEDULE%", schedule);
    }

    private record Run(CapturingLog log, MojoFailureException failure) {}

    private final List<Path> scratch = new ArrayList<>();

    private Path scratchDir(String prefix) throws Exception {
        String root = System.getenv("DEV_SCRATCH");
        Path dir = root == null || root.isBlank()
            ? Files.createTempDirectory(prefix)
            : Files.createTempDirectory(Files.createDirectories(Path.of(root)), prefix);
        scratch.add(dir);
        return dir;
    }

    @After
    public void deleteScratch() throws Exception {
        for (Path dir : scratch) {
            try (Stream<Path> walk = Files.walk(dir)) {
                for (Path p : walk.sorted(java.util.Comparator.reverseOrder()).toList()) Files.deleteIfExists(p);
            }
        }
        scratch.clear();
    }

    private Run run(String yaml) throws Exception {
        Path dir = scratchDir("verify-model-rules");
        Files.writeString(dir.resolve("meta.parcels.yaml"), yaml, StandardCharsets.UTF_8);
        MetaDataVerifyMojo mojo = new MetaDataVerifyMojo();
        mojo.setLoader(LoaderParam.builder("verify-model-rules-test")
            .withClassname("com.metaobjects.loader.MetaDataLoader")
            .withSourceDir(dir.toString())
            .withSource("meta.parcels.yaml")
            .build());
        mojo.setGenerators(Collections.emptyList());
        mojo.setGlobals(Collections.emptyMap());
        mojo.setMode("templates");
        mojo.setTemplateRoot(scratchDir("verify-model-rules-templates").toString());
        CapturingLog log = new CapturingLog();
        mojo.setLog(log);
        try {
            mojo.execute();
            return new Run(log, null);
        } catch (MojoFailureException e) {
            return new Run(log, e);
        }
    }

    @Test
    public void aModelThatKeepsItsPromisesPrintsTheSummaryAndPasses() throws Exception {
        Run run = run(model("0 2 * * *", true));
        assertNull(run.log().errors.toString(), run.failure());
        assertEquals(List.of(PREFIX + "model rules: 8 rule(s) from 3 provider(s)."),
            run.log().infos.stream().filter(l -> l.contains("model rules")).toList());
        assertTrue(run.log().errors.toString(), run.log().errors.stream().noneMatch(l -> l.contains("ERR_")));
    }

    @Test
    public void aBrokenPromiseIsAnErrorThatFailsTheBuild() throws Exception {
        Run run = run(model("0 4 * * *", true));
        assertNotNull("the build must fail", run.failure());
        assertTrue(run.log().errors.toString(), run.log().errors.contains(
            "  ERR_SCHEDULE_BREAKS_PROMISE [acme::Parcels.feedJob]: job \"acme::Parcels.feedJob\" runs on \"0 4 * * *\", and export "
                + "\"acme::Feed.lines\" promises a file daily, by 03:00 UTC: it does not run by 03:00 every day. Change the schedule or the promise."));
        assertTrue(run.log().errors.toString(), run.log().errors.contains(PREFIX + "model rules: 1 error(s)."));
    }

    @Test
    public void adviceAlonePrintsItsLineAndPasses() throws Exception {
        Run run = run(model("0 2 * * *", false));
        assertNull(run.log().errors.toString(), run.failure());
        assertTrue(run.log().warnings.toString(), run.log().warnings.stream().anyMatch(
            l -> l.startsWith("  WARN_MATVIEW_NEVER_REFRESHED [acme::Parcels.feedJob]: ")));
        assertTrue(run.log().errors.stream().noneMatch(l -> l.contains("model rules")));
    }

    @Test
    public void upgradeHintWarningsPointToMavenVerify() throws Exception {
        String yaml = """
            metadata:
              package: acme::auth
              children:
                - object.entity:
                    name: Account
                    children:
                      - field.long: { name: id }
                      - field.string:
                          name: legacyPin
                          children:
                            - view.password: {}
                      - field.timestamp: { name: createdAt, default: "now()" }
                      - identity.primary: { name: pk, fields: [id] }
            """;

        Run run = run(yaml);
        assertNull(run.log().errors.toString(), run.failure());

        List<String> defaultWarns = run.log().warnings.stream()
            .filter(l -> l.contains("WARN_DEFAULT_IS_EXPRESSION [")).toList();
        List<String> credWarns = run.log().warnings.stream()
            .filter(l -> l.contains("WARN_CREDENTIAL_BY_VIEW [")).toList();

        assertEquals(1, defaultWarns.size());
        assertEquals(1, credWarns.size());
        assertTrue(defaultWarns.get(0),
            defaultWarns.get(0).contains("in the model file and re-run `mvn metaobjects:verify`"));
        assertTrue(credWarns.get(0),
            credWarns.get(0).contains("in the model file and re-run `mvn metaobjects:verify`"));
        assertTrue(run.log().warnings.toString(),
            run.log().warnings.stream().noneMatch(l -> l.contains("meta upgrade")));
    }
}
