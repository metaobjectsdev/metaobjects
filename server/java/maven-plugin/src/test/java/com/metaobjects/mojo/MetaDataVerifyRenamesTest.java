package com.metaobjects.mojo;

import org.apache.maven.plugin.MojoFailureException;
import org.apache.maven.plugin.logging.SystemStreamLog;
import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

/** {@code metaobjects:verify} prints the rename advisories (ADR-0076) and never fails for them. */
public class MetaDataVerifyRenamesTest {

    private static final String PREFIX = "metaobjects:verify — ";

    private static final class CapturingLog extends SystemStreamLog {
        final List<String> infos = new ArrayList<>();
        final List<String> warnings = new ArrayList<>();
        final List<String> errors = new ArrayList<>();

        @Override public void info(CharSequence c) { infos.add(c.toString()); }
        @Override public void warn(CharSequence c) { warnings.add(c.toString()); }
        @Override public void error(CharSequence c) { errors.add(c.toString()); }
    }

    private static final String RENAMED = """
        { "object.entity": { "name": "Order", "children": [
            { "source.rdb": { "name": "src", "@table": "orders" } },
            { "field.long": { "name": "id" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"] } },
            { "field.object": { "name": "note", "@objectRef": "Note", "@storage": "jsonb" } } ] } },
        { "object.value": { "name": "Note", "children": [
            { "field.string": { "name": "body", "@renamedFrom": { "name": "acme::shop::Note.text" } } } ] } }""";

    private static Path model(String settings, String... children) throws Exception {
        Path dir = Files.createTempDirectory("verify-renames");
        dir.toFile().deleteOnExit();
        Files.writeString(dir.resolve("meta.app.json"), "{ \"metadata.root\": { \"package\": \"acme::shop\", \"children\": [\n"
            + String.join(",\n", children) + "\n] } }", StandardCharsets.UTF_8);
        if (settings != null) {
            Files.createDirectories(dir.resolve(".metaobjects"));
            Files.writeString(dir.resolve(".metaobjects/config.json"), settings, StandardCharsets.UTF_8);
        }
        return dir;
    }

    private record Run(CapturingLog log, MojoFailureException failure) {}

    private static Run run(Path dir) throws Exception {
        MetaDataVerifyMojo mojo = new MetaDataVerifyMojo();
        mojo.setLoader(LoaderParam.builder("verify-renames-test")
            .withClassname("com.metaobjects.loader.MetaDataLoader")
            .withSourceDir(dir.toString())
            .withSource("meta.app.json")
            .build());
        mojo.setGenerators(Collections.emptyList());
        mojo.setGlobals(Collections.emptyMap());
        mojo.setMode("templates");
        mojo.setTemplateRoot(Files.createTempDirectory("verify-renames-templates").toString());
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
    public void anOldNameInStoredJsonIsPrintedAndTheRunSucceeds() throws Exception {
        Run run = run(model(null, RENAMED));
        assertNull(run.failure());
        assertTrue(run.log().warnings.toString(), run.log().warnings.stream().anyMatch(
            w -> w.startsWith(PREFIX + "renames: 1 warning(s)")));
        assertTrue(run.log().warnings.toString(), run.log().warnings.stream().anyMatch(
            w -> w.startsWith("  WARN_RENAMED_FROM_STORED_JSON [acme::shop::Note.body]: ")));
    }
}
