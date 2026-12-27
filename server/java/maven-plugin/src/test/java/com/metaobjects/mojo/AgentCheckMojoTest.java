package com.metaobjects.mojo;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.generator.kotlin.KotlinEntityGenerator;
import com.metaobjects.generator.spring.SpringDtoGenerator;
import com.metaobjects.generator.spring.SpringValueObjectGenerator;
import org.apache.maven.plugin.MojoExecutionException;
import org.apache.maven.project.MavenProject;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.mockito.Mockito;

import java.io.IOException;
import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/** The end-of-turn check over a small generated project, and the switch that turns it on. */
public class AgentCheckMojoTest {

    private static final String MODEL = "model/meta.demo.json";

    @Rule
    public TemporaryFolder temp = new TemporaryFolder();

    private Path base;
    private String model;
    private int verifies;

    @Before
    public void setUp() throws Exception {
        base = temp.getRoot().toPath().toRealPath();
        model = Files.readString(Path.of("src/test/resources/mojo/verify-test-metadata.json"));
        write(MODEL, model);
        Files.createDirectories(base.resolve(".metaobjects"));
        MetaDataGeneratorMojo gen = new MetaDataGeneratorMojo();
        configure(gen);
        gen.execute();
    }

    @Test
    public void aCleanProjectIsSilentAndAnUnchangedOneIsNotVerified() throws Exception {
        assertNull(check("s1"));
        assertEquals(1, verifies);
        assertNull(check("s1"));
        assertNull(check("s2"));
        assertEquals(1, verifies);
        assertTrue(Files.isRegularFile(base.resolve(AgentCheckMojo.STATE_FILE)));
    }

    @Test
    public void aHandEditIsHandedBackOnceAndThenIsOneLine() throws Exception {
        assertNull(check("s1"));
        Path dto = generated("WidgetDto.java");
        Files.writeString(dto, Files.readString(dto) + "\n// mine\n");

        JsonObject first = check("s1");
        assertEquals("block", first.get("decision").getAsString());
        String reason = first.get("reason").getAsString();
        assertTrue(reason, reason.contains("[content-differs] " + dto));
        assertTrue(reason, reason.contains("then run `mvn metaobjects:generate`"));

        JsonObject again = check("s1");
        assertFalse(again.has("decision"));
        assertTrue(again.toString(), again.get("systemMessage").getAsString().startsWith("MetaObjects check still fails"));
        assertNull("the same state is not said twice", check("s1"));
    }

    @Test
    public void outOfDateCodeIsHandedBack() throws Exception {
        assertNull(check("s1"));
        write(MODEL, model.replace("\"quantity\"", "\"amount\""));
        JsonObject output = check("s1");
        assertEquals("block", output.get("decision").getAsString());
        assertTrue(output.toString(), output.get("reason").getAsString().contains("stale"));
    }

    @Test
    public void aModelThatDoesNotLoadIsHandedBack() throws Exception {
        assertNull(check("s1"));
        write(MODEL, model.replace("field.boolean", "field.nonsense"));
        JsonObject output = check("s1");
        assertEquals(output.toString(), "block", output.get("decision").getAsString());
        assertTrue(output.toString(), output.get("reason").getAsString().contains("nonsense"));
    }

    @Test
    public void onlyARefusalOfTheModelIsHandedBack() {
        GeneratorException refusal = new GeneratorException("two objects map to one class");
        assertTrue(MetaDataVerifyMojo.isModelError(refusal));
        assertTrue(MetaDataVerifyMojo.isModelError(new MojoExecutionException("codegen failed", refusal)));

        IOException disk = new IOException("disk full");
        assertFalse(MetaDataVerifyMojo.isModelError(new GeneratorException("could not write", disk)));
        assertFalse(MetaDataVerifyMojo.isModelError(
                new AbstractMetaDataMojo.ProjectClassLoaderException("no classpath", disk)));
        assertFalse(MetaDataVerifyMojo.isModelError(new IllegalStateException("a crash")));
    }

    @Test
    public void unreadableSettingsAreSaidOnce() throws Exception {
        write(".metaobjects/config.json", "{ not json");
        JsonObject output = check("s1");
        assertTrue(output.toString(), output.get("systemMessage").getAsString().startsWith("MetaObjects check skipped: "));
        assertFalse(output.get("systemMessage").getAsString().contains("\n"));
        assertNull(check("s1"));
    }

    @Test
    public void anotherWorktreeIsLeftAlone() throws Exception {
        git(base, "init", "-q");
        git(base, "add", "-A");
        git(base, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "x");
        Path other = temp.newFolder("elsewhere").toPath().resolve("tree");
        git(base, "worktree", "add", "-q", other.toString());
        assertNull(check("s1"));
        String text = mojo().check(event("s2", other));
        assertTrue(text, text.contains("another git worktree"));
        assertNull(mojo().check(event("s2", other)));
    }

    // -- the switch ------------------------------------------------------------

    @Test
    public void nothingIsSwitchedOnUnlessAsked() throws Exception {
        agentDocs(null);
        assertFalse(Files.exists(base.resolve(AgentCheck.SETTINGS_FILE)));
        // Without the flag the file is not even read: a directory in its place would not be readable.
        Files.createDirectories(base.resolve(AgentCheck.SETTINGS_FILE));
        agentDocs(null);
    }

    @Test
    public void onAddsTheHookOnceAndOffRemovesIt() throws Exception {
        write("pom.xml", "<project/>");
        agentDocs("on");
        Path settings = base.resolve(AgentCheck.SETTINGS_FILE);
        String on = Files.readString(settings);
        assertTrue(on, on.contains("mvn -q metaobjects:agent-check || exit 1"));
        assertEquals(".gen-state/*\n!.gen-state/.hashes/\n", Files.readString(base.resolve(InitMojo.GITIGNORE)));

        String customised = on.replace("mvn -q", "./mvnw -q");
        Files.writeString(settings, customised);
        agentDocs("on");
        assertEquals(customised, Files.readString(settings));
        agentDocs("off");
        assertEquals("{}\n", Files.readString(settings));
    }

    @Test
    public void refusals() throws Exception {
        assertThrows(MojoExecutionException.class, () -> agentDocs("yes"));
        MojoExecutionException noPom = assertThrows(MojoExecutionException.class, () -> agentDocs("on"));
        assertTrue(noPom.getMessage(), noPom.getMessage().contains("pom.xml"));
        assertFalse(noPom.getMessage().contains("\n"));

        write("pom.xml", "<project/>");
        write(AgentCheck.SETTINGS_FILE, "[]");
        MojoExecutionException refused = assertThrows(MojoExecutionException.class, () -> agentDocs("on"));
        assertTrue(refused.getMessage(), refused.getMessage().contains("metaobjects:agent-check"));
        assertEquals("[]", Files.readString(base.resolve(AgentCheck.SETTINGS_FILE)));
    }

    // -- helpers ----------------------------------------------------------------

    private void agentDocs(String to) throws Exception {
        AgentDocsMojo mojo = new AgentDocsMojo();
        set(mojo, "outputDirectory", base.toFile());
        set(mojo, "wireRoot", false);
        set(mojo, "endOfTurnCheck", to);
        mojo.execute();
    }

    private static void set(Object target, String field, Object value) throws Exception {
        Field f = target.getClass().getDeclaredField(field);
        f.setAccessible(true);
        f.set(target, value);
    }

    private AgentCheckMojo mojo() {
        AgentCheckMojo mojo = new AgentCheckMojo() {
            @Override
            List<Run> runs() {
                MetaDataVerifyMojo verify = new MetaDataVerifyMojo() {
                    @Override
                    String[] agentCheckVerify() {
                        verifies++;
                        return super.agentCheckVerify();
                    }
                };
                configure(verify);
                return List.of(new Run(base.toFile(), verify));
            }
        };
        mojo.baseDir = base.toFile();
        return mojo;
    }

    private String event(String session, Path cwd) {
        JsonObject event = new JsonObject();
        event.addProperty("session_id", session);
        event.addProperty("cwd", cwd.toString());
        return event.toString();
    }

    private JsonObject check(String session) throws Exception {
        String output = mojo().check(event(session, base));
        return output == null ? null : JsonParser.parseString(output).getAsJsonObject();
    }

    private void write(String relative, String text) throws IOException {
        Path file = base.resolve(relative);
        Files.createDirectories(file.getParent());
        Files.writeString(file, text, StandardCharsets.UTF_8);
    }

    private Path generated(String name) throws IOException {
        try (Stream<Path> files = Files.walk(base.resolve("java"))) {
            return files.filter(p -> p.getFileName().toString().equals(name)).findFirst().orElseThrow();
        }
    }

    private static void git(Path dir, String... args) throws Exception {
        List<String> command = new java.util.ArrayList<>(List.of("git", "-C", dir.toString()));
        command.addAll(List.of(args));
        assertEquals(0, new ProcessBuilder(command).inheritIO().start().waitFor());
    }

    private void configure(AbstractMetaDataMojo mojo) {
        MavenProject project = Mockito.mock(MavenProject.class);
        Mockito.when(project.getBasedir()).thenReturn(base.toFile());
        mojo.project = project;
        mojo.setLoader(LoaderParam.builder("agent-check")
                .withClassname("com.metaobjects.loader.MetaDataLoader")
                .withSourceDir(base.resolve("model").toString())
                .withSource("meta.demo.json")
                .build());
        mojo.setGenerators(List.of(
                GeneratorParam.builder(KotlinEntityGenerator.class.getName())
                        .withArg("outputDir", base.resolve("kt").toString()).build(),
                GeneratorParam.builder(SpringValueObjectGenerator.class.getName())
                        .withArg("outputDir", base.resolve("java").toString()).build(),
                GeneratorParam.builder(SpringDtoGenerator.class.getName())
                        .withArg("outputDir", base.resolve("java").toString()).build()));
        mojo.setGlobals(Map.of());
    }

    @Test
    public void aModuleOfAReactorIsNamedInItsCommands() {
        java.nio.file.Path root = java.nio.file.Path.of("build").toAbsolutePath();
        org.junit.Assert.assertEquals("", AgentCheckMojo.onlyModule(root, root));
        org.junit.Assert.assertEquals(" -pl apps/api",
                AgentCheckMojo.onlyModule(root, root.resolve("apps").resolve("api")));
    }
}
