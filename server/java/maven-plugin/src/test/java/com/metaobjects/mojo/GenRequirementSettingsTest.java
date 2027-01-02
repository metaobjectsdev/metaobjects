package com.metaobjects.mojo;

import com.metaobjects.generator.GeneratorBase;
import com.metaobjects.generator.util.GeneratedFileWriter;
import com.metaobjects.loader.MetaDataLoader;
import org.apache.maven.plugin.MojoFailureException;
import org.apache.maven.plugin.logging.SystemStreamLog;
import org.apache.maven.project.MavenProject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.mockito.Mockito;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/**
 * {@code verify.requirements.levels}, {@code levelOne} and {@code answered} on the command line
 * (ADR-0057 Amendment 3), for Java and Kotlin projects alike: {@code metaobjects:generate} writes,
 * deletes and touches nothing while the requirement gate reports an error, and with none of the
 * three set it does not ask it.
 */
public class GenRequirementSettingsTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    /** One file per entity, naming its fields, so a changed model changes the output. */
    public static class FieldNamesGenerator extends GeneratorBase {
        @Override
        public void execute(MetaDataLoader loader) {
            loader.getMetaObjects().forEach(o -> {
                try {
                    GeneratedFileWriter.write(getOutputDir().toPath().resolve(o.getShortName() + ".java"),
                            "/** GENERATED */\nclass " + o.getShortName() + " { /* "
                                    + o.getMetaFields().stream().map(f -> f.getShortName()).toList() + " */ }\n");
                } catch (IOException e) {
                    throw new UncheckedIOException(e);
                }
            });
        }
    }

    private static final class ErrorLog extends SystemStreamLog {
        final List<String> errors = new ArrayList<>();

        @Override public void error(CharSequence content) { errors.add(content.toString()); }
    }

    private final ErrorLog log = new ErrorLog();

    private void write(String path, String text) throws IOException {
        Path file = tmp.getRoot().toPath().resolve(path);
        Files.createDirectories(file.getParent());
        Files.writeString(file, text);
    }

    private void model(Integer level, String extraField) throws IOException {
        String requirement = level == null ? "" : """
            , { "requirement.functional": { "name": "Shop", "@level": %d, "@status": "planned",
                "@statement": "Customers buy from the shop.",
                "@counterexample": "A customer cannot place an order." } }""".formatted(level);
        write("metaobjects/meta.shop.json", """
            { "metadata.root": { "package": "acme::shop", "children": [
              { "object.entity": { "name": "Order", "children": [
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "%s" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"] } } ] } },
              { "object.entity": { "name": "Customer", "children": [
                { "field.long": { "name": "id" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"] } } ] } }%s
            ] } }""".formatted(extraField, requirement));
    }

    private void settings(String requirements) throws IOException {
        write(".metaobjects/config.json", "{ \"schema_version\": 1"
                + (requirements == null ? "" : ", \"verify\": { \"requirements\": " + requirements + " }") + " }");
    }

    private <M extends AbstractMetaDataMojo> M configured(M mojo) {
        MavenProject project = Mockito.mock(MavenProject.class);
        Mockito.when(project.getBasedir()).thenReturn(tmp.getRoot());
        mojo.project = project;
        mojo.setLoader(LoaderParam.builder("gen-requirement-settings")
                .withClassname("com.metaobjects.loader.MetaDataLoader")
                .withSourceDir(tmp.getRoot().toPath().resolve("metaobjects").toString())
                .build());
        GeneratorParam g = new GeneratorParam();
        g.setClassname(FieldNamesGenerator.class.getName());
        g.setArgs(Map.of(GeneratorBase.ARG_OUTPUTDIR, "gen"));
        mojo.setGenerators(List.of(g));
        log.errors.clear();
        mojo.setLog(log);
        return mojo;
    }

    private void gen(String entities, boolean force) throws Exception {
        MetaDataGeneratorMojo mojo = configured(new MetaDataGeneratorMojo());
        mojo.entities = entities;
        mojo.force = force;
        mojo.execute();
    }

    /** Every file in the project with its time and text. */
    private Map<String, String> snapshot() throws IOException {
        Map<String, String> out = new TreeMap<>();
        try (Stream<Path> files = Files.walk(tmp.getRoot().toPath())) {
            for (Path f : files.filter(Files::isRegularFile).toList()) {
                out.put(f.toString(), Files.getLastModifiedTime(f) + "\n" + Files.readString(f));
            }
        }
        return out;
    }

    @Test
    public void aBrokenRuleStopsGenerateAndEveryFileStaysAsItWas() throws Exception {
        settings("{ \"levels\": \"required\" }");
        model(1, "title");
        gen(null, false);

        model(2, "reference");
        Map<String, String> before = snapshot();
        for (String entities : new String[]{null, "Customer"}) {
            for (boolean force : new boolean[]{false, true}) {
                MojoFailureException e = assertThrows(MojoFailureException.class, () -> gen(entities, force));
                assertEquals("metaobjects:generate — requirements: 1 error(s), no file was written.", e.getMessage());
                assertEquals(List.of("  ERR_REQUIREMENT_NO_LEVEL_ONE [Shop]: is level 2 and has no parent. "
                        + "Nest it under the level 1 it belongs to."), log.errors);
                assertEquals(before, snapshot());
            }
        }

        // Nothing is stuck: the repaired model generates, the changed entity included.
        model(1, "reference");
        gen(null, false);
        assertNotEquals(before, snapshot());
        assertTrue(Files.readString(tmp.getRoot().toPath().resolve("gen/Order.java")).contains("reference"));
    }

    @Test
    public void withNoSettingOnTheSameModelGenerates() throws Exception {
        for (String requirements : new String[]{null, "{ \"levels\": \"optional\" }", "{ \"answered\": [] }"}) {
            settings(requirements);
            model(2, "title");
            gen(null, true);
            assertEquals(List.of(), log.errors);
            assertTrue(Files.exists(tmp.getRoot().toPath().resolve("gen/Order.java")));
        }
    }

    @Test
    public void aRequiredTestResultDoesNotStopGenerate() throws Exception {
        settings("{ \"levels\": \"required\", \"verified\": \"required\" }");
        model(1, "title");
        gen(null, false);
        assertEquals(List.of(), log.errors);
    }

    @Test
    public void aListedPackageFailsBothGoalsWhenNoRequirementLoadedAtAll() throws Exception {
        settings("{ \"answered\": [\"acme::defaults\"] }");
        model(null, "title");
        assertThrows(MojoFailureException.class, () -> gen(null, false));
        String finding = "  ERR_REQUIREMENT_UNANSWERED: verify.requirements.answered lists package 'acme::defaults'";
        assertTrue(log.errors.toString(), log.errors.get(0).startsWith(finding));

        MetaDataVerifyMojo verify = configured(new MetaDataVerifyMojo());
        verify.setMode("templates");
        verify.setTemplateRoot(tmp.newFolder("templates").toString());
        assertThrows(MojoFailureException.class, verify::execute);
        assertTrue(log.errors.toString(), log.errors.stream().anyMatch(l -> l.startsWith(finding)));
    }

    @Test
    public void aWrongValueStopsGenerateAndNamesTheKey() throws Exception {
        model(1, "title");
        for (String[] m : new String[][]{{"levels", "\"yes\""}, {"levelOne", "-1"}, {"answered", "[\"\"]"}}) {
            settings("{ \"" + m[0] + "\": " + m[1] + " }");
            Exception e = assertThrows(m[0], Exception.class, () -> gen(null, false));
            StringBuilder messages = new StringBuilder();
            for (Throwable t = e; t != null; t = t.getCause()) messages.append(t.getMessage()).append('\n');
            assertTrue(messages.toString(), messages.toString().contains("verify.requirements." + m[0]));
        }
    }
}
