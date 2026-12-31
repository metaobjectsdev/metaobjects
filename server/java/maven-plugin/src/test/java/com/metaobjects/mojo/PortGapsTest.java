package com.metaobjects.mojo;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.generator.kotlin.KotlinEntityGenerator;
import com.metaobjects.generator.kotlin.KotlinRepositoryGenerator;
import com.metaobjects.generator.spring.SpringDtoGenerator;
import com.metaobjects.generator.spring.SpringRepositoryGenerator;
import com.metaobjects.testsupport.Proof;
import org.apache.maven.plugin.MojoFailureException;
import org.apache.maven.plugin.logging.Log;
import org.apache.maven.project.MavenProject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.io.IOException;
import java.io.InputStreamReader;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/**
 * ADR-0078: a user of the Maven plugin who asks for a feature that only another language has is
 * told so. For Java and for Kotlin this asks the plugin for every entry of that language's message
 * file, and checks that the answer names the feature, the language and its row of the public page.
 * Maven itself answers for a goal the plugin does not have; {@code JavaGenTest} asks for the commands.
 */
public class PortGapsTest {

    private static final Pattern PAGE =
            Pattern.compile("/docs/features/language-differences\\.md#([a-z0-9-]+)");

    /** What a project writes to ask for each setting. */
    private static final Map<String, String> SETTINGS = Map.of(
            "tenancy", "\"tenancy\": { \"tenant\": \"shop::Item\" }, \"verify\": { \"tenancy\": { \"globalKeys\": [] } }",
            "api.rowCheck", "\"api\": { \"guard\": \"required\", \"rowCheck\": \"on\" }",
            "libraries", "\"libraries\": [\"ai\"]");

    /** A model that asks for each feature a word of the model asks for, by its row of the page. */
    private static final Map<String, String> WORDS = Map.of("callable-sources", """
            , { "object.projection": { "name": "Totals", "children": [
                { "source.rdb": { "@kind": "tableFunction" } }, { "field.long": { "name": "total" } } ] } }
            , { "object.projection": { "name": "Sums", "children": [
                { "source.rdb": { "@kind": "tableFunction" } }, { "field.long": { "name": "total" } } ] } }
            """);

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    @Test
    public void javaGetsAClearAnswerForEveryFeatureItDoesNotHave() throws Exception {
        everyAnswerIsClear("java", "Java", SpringDtoGenerator.class, SpringRepositoryGenerator.class);
    }

    @Test
    public void kotlinGetsAClearAnswerForEveryFeatureItDoesNotHave() throws Exception {
        everyAnswerIsClear("kotlin", "Kotlin", KotlinEntityGenerator.class, KotlinRepositoryGenerator.class);
    }

    @Test
    public void aProjectThatAsksForNothingMissingIsToldNothing() throws Exception {
        assertEquals(List.of(), generate(project("", ""), SpringDtoGenerator.class, List.of()));
        assertEquals("the pom's own list is what the message asks for", List.of(),
                generate(project(SETTINGS.get("libraries"), ""), SpringDtoGenerator.class, List.of("ai")));
    }

    private void everyAnswerIsClear(String port, String language, Class<?> model, Class<?> dataAccess)
            throws Exception {
        JsonObject texts;
        try (Reader in = new InputStreamReader(PortGapsTest.class.getResourceAsStream(
                "/metaobjects/port-gaps/" + port + ".json"), StandardCharsets.UTF_8)) {
            texts = JsonParser.parseReader(in).getAsJsonObject();
        }
        Set<String> rows = new TreeSet<>();

        assertTrue(!texts.getAsJsonObject("generators").isEmpty());
        for (String name : texts.getAsJsonObject("generators").keySet()) {
            rows.add(clear("\"" + name + "\"", language, eject(name, port, false)));
        }
        clear("\"hooks\"", language, eject("hooks", port, true));
        for (String name : texts.getAsJsonObject("settings").keySet()) {
            List<String> warnings = generate(project(SETTINGS.get(name), ""), model, List.of());
            assertEquals(warnings.toString(), 1, warnings.size());
            rows.add(clear("\"" + name + "\"", language, warnings.get(0)));
        }
        for (String name : texts.getAsJsonObject("stops").keySet()) {
            Path project = project(SETTINGS.get(name), "");
            Throwable stopped = assertThrows(Throwable.class, () -> generate(project, dataAccess, List.of()));
            while (stopped.getCause() != null) stopped = stopped.getCause();
            rows.add(clear("\"" + name + "\"", language, stopped.getMessage()));
            assertTrue(stopped.getMessage(), stopped.getMessage().endsWith(" Stopped: " + dataAccess.getSimpleName() + "."));
        }
        assertEquals("a new word needs a model", WORDS.size(), texts.getAsJsonArray("words").size());
        for (Map.Entry<String, String> word : WORDS.entrySet()) {
            List<String> warnings = generate(project("", word.getValue()), model, List.of());
            assertEquals(warnings.toString(), 1, warnings.size());
            assertEquals(word.getKey(), clear("Totals and 1 more uses a feature", language, warnings.get(0)));
            rows.add(word.getKey());
        }

        for (String row : rows) Proof.proveCase(port, "asks/" + row);
    }

    /** The row of the public page {@code answer} names, after checking that it is clear. */
    private static String clear(String asked, String language, String answer) {
        assertTrue(answer, answer.contains(asked));
        assertTrue(answer, answer.contains("available in " + language + ": ")
                || answer.contains("available in " + language + ". "));
        Matcher page = PAGE.matcher(answer);
        assertTrue(answer, page.find());
        String row = page.group(1);
        assertTrue("more than one row: " + answer, !page.find());
        return row;
    }

    private String eject(String name, String port, boolean undo) throws IOException {
        MetaDataEjectMojo mojo = new MetaDataEjectMojo();
        mojo.project = mavenProject(tmp.newFolder().toPath());
        mojo.names = name;
        mojo.port = port;
        mojo.undo = undo;
        return assertThrows(name, MojoFailureException.class, mojo::execute).getMessage();
    }

    /** A project whose {@code config.json} has {@code settings} and whose model is one entity and {@code objects}. */
    private Path project(String settings, String objects) throws IOException {
        Path project = tmp.newFolder().toPath();
        Files.createDirectories(project.resolve(".metaobjects"));
        Files.writeString(project.resolve(".metaobjects/config.json"),
                "{ \"schema_version\": 1" + (settings.isEmpty() ? "" : ", " + settings) + " }");
        Files.createDirectories(project.resolve("metaobjects"));
        Files.writeString(project.resolve("metaobjects/meta.shop.json"), """
                { "metadata.root": { "package": "shop", "children": [
                  { "object.entity": { "name": "Item", "children": [
                    { "source.rdb": { "@table": "items" } },
                    { "field.long": { "name": "id" } },
                    { "identity.primary": { "name": "pk", "@fields": ["id"] } }
                  ] } } %s
                ] } }
                """.formatted(objects));
        return project;
    }

    private static MavenProject mavenProject(Path basedir) {
        MavenProject project = Mockito.mock(MavenProject.class);
        Mockito.when(project.getBasedir()).thenReturn(basedir.toFile());
        Mockito.when(project.getGroupId()).thenReturn("com.acme");
        Mockito.when(project.getArtifactId()).thenReturn("shop");
        Mockito.when(project.getVersion()).thenReturn("1.0.0");
        Mockito.when(project.getDependencies()).thenReturn(List.of());
        return project;
    }

    /** Runs {@code generate} with one generator, and returns its warnings that name the page. */
    private List<String> generate(Path basedir, Class<?> generator, List<String> libraries) throws Exception {
        MetaDataGeneratorMojo mojo = new MetaDataGeneratorMojo();
        mojo.project = mavenProject(basedir);
        LoaderParam loader = LoaderParam.builder("port-gaps")
                .withClassname("com.metaobjects.loader.MetaDataLoader")
                .withSourceDir(basedir.resolve("metaobjects").toString())
                .build();
        if (!libraries.isEmpty()) loader.setLibraries(libraries);
        mojo.setLoader(loader);
        GeneratorParam param = new GeneratorParam();
        param.setClassname(generator.getName());
        param.setArgs(Map.of("outputDir", "gen"));
        mojo.setGenerators(List.of(param));
        mojo.allowUnmetRequires = true;
        Log log = Mockito.mock(Log.class);
        mojo.setLog(log);
        mojo.execute();
        ArgumentCaptor<CharSequence> warned = ArgumentCaptor.forClass(CharSequence.class);
        Mockito.verify(log, Mockito.atLeast(0)).warn(warned.capture());
        return warned.getAllValues().stream().map(CharSequence::toString)
                .filter(w -> PAGE.matcher(w).find()).collect(Collectors.toList());
    }
}
