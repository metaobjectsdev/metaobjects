package com.metaobjects.mojo;

import org.apache.maven.plugin.logging.SystemStreamLog;
import org.junit.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/**
 * {@code metaobjects:verify} — the advisory {@code WARN_ROUTES_UNGUARDED} (ADR-0066 Amendment 1):
 * a project that wires a {@code routes} or {@code service-routes} generator and omits
 * {@code api.guard} in {@code .metaobjects/config.json} is warned without failing the build;
 * setting {@code api.guard} to {@code "required"} or {@code "open"}, or wiring no routes
 * generator, silences it.
 */
public class MetaDataVerifyRoutesUnguardedAdvisoryTest {

    private static final class CapturingLog extends SystemStreamLog {
        final List<String> warnings = new ArrayList<>();

        @Override
        public void warn(CharSequence content) {
            if (content.toString().contains("WARN_ROUTES_UNGUARDED")) warnings.add(content.toString());
        }
    }

    private static Path cleanCase() {
        Path dir = Paths.get("").toAbsolutePath();
        while (dir != null) {
            Path candidate = dir.resolve("fixtures/field-lint-conformance/clean/input");
            if (Files.isDirectory(candidate)) return candidate;
            dir = dir.getParent();
        }
        throw new AssertionError("Could not locate fixtures/field-lint-conformance/clean");
    }

    private static Path project(String configJson) throws Exception {
        Path dir = Files.createTempDirectory("verify-routes-unguarded");
        Files.copy(cleanCase().resolve("meta.app.json"), dir.resolve("meta.app.json"));
        if (configJson != null) {
            Files.createDirectories(dir.resolve(".metaobjects"));
            Files.writeString(dir.resolve(".metaobjects/config.json"), configJson);
        }
        return dir;
    }

    private static CapturingLog verify(Path project, String generatorClass, boolean noFieldLint) throws Exception {
        MetaDataVerifyMojo mojo = new MetaDataVerifyMojo();
        mojo.setNoFieldLint(noFieldLint);
        mojo.setLoader(LoaderParam.builder("verify-routes-unguarded-test")
                .withClassname("com.metaobjects.loader.MetaDataLoader")
                .withSourceDir(project.toString())
                .withSource("meta.app.json")
                .build());
        List<GeneratorParam> generators = new ArrayList<>();
        if (generatorClass != null) {
            GeneratorParam g = new GeneratorParam();
            g.setClassname(generatorClass);
            generators.add(g);
        }
        mojo.setGenerators(generators);
        mojo.setGlobals(java.util.Collections.emptyMap());
        mojo.setMode("templates");
        mojo.setTemplateRoot(Files.createTempDirectory("verify-routes-unguarded-templates").toString());
        CapturingLog log = new CapturingLog();
        mojo.setLog(log);
        mojo.execute();   // an advisory never throws
        return log;
    }

    @Test
    public void absentGuardWithJavaRoutesEmitsAdvisory() throws Exception {
        CapturingLog log = verify(project("{\"schema_version\": 1}"),
                "com.metaobjects.generator.spring.SpringControllerGenerator", false);
        assertEquals(log.warnings.toString(), 1, log.warnings.size());
    }

    @Test
    public void absentGuardWithKotlinRoutesEmitsAdvisory() throws Exception {
        CapturingLog log = verify(project("{\"schema_version\": 1}"),
                "com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator", false);
        assertEquals(log.warnings.toString(), 1, log.warnings.size());
    }

    @Test
    public void absentGuardWithServiceRoutesEmitsAdvisory() throws Exception {
        CapturingLog javaLog = verify(project("{\"schema_version\": 1}"),
                "com.metaobjects.generator.spring.SpringServiceRoutesGenerator", false);
        assertEquals(javaLog.warnings.toString(), 1, javaLog.warnings.size());

        CapturingLog kotlinLog = verify(project("{\"schema_version\": 1}"),
                "com.metaobjects.generator.kotlin.KotlinServiceRoutesGenerator", false);
        assertEquals(kotlinLog.warnings.toString(), 1, kotlinLog.warnings.size());
    }

    @Test
    public void explicitRequiredOrOpenSilencesAdvisory() throws Exception {
        String req = "{\"schema_version\": 1, \"api\": {\"guard\": \"required\"}}";
        assertTrue(verify(project(req), "com.metaobjects.generator.spring.SpringControllerGenerator", false)
                .warnings.isEmpty());

        String open = "{\"schema_version\": 1, \"api\": {\"guard\": \"open\"}}";
        assertTrue(verify(project(open), "com.metaobjects.generator.spring.SpringControllerGenerator", false)
                .warnings.isEmpty());
    }

    @Test
    public void nonRouteGeneratorEmitsNoAdvisory() throws Exception {
        assertTrue(verify(project("{\"schema_version\": 1}"),
                "com.metaobjects.generator.spring.SpringDtoGenerator", false).warnings.isEmpty());
        assertTrue(verify(project("{\"schema_version\": 1}"), null, false).warnings.isEmpty());
    }

    @Test
    public void turningFieldLintOffStillEmitsAdvisory() throws Exception {
        CapturingLog log = verify(project("{\"schema_version\": 1}"),
                "com.metaobjects.generator.spring.SpringControllerGenerator", true);
        assertEquals(log.warnings.toString(), 1, log.warnings.size());
    }
}
