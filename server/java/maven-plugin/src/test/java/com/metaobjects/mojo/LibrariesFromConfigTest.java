package com.metaobjects.mojo;

import com.metaobjects.ErrorCode;
import com.metaobjects.MetaDataException;
import com.metaobjects.generator.kotlin.KotlinEntityGenerator;
import com.metaobjects.generator.kotlin.KotlinNamesGenerator;
import com.metaobjects.generator.spring.SpringDtoGenerator;
import com.metaobjects.generator.spring.SpringNamesGenerator;
import com.metaobjects.generator.spring.SpringValueObjectGenerator;
import com.metaobjects.testsupport.Proof;
import org.apache.maven.project.MavenProject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.mockito.Mockito;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/**
 * The {@code libraries} setting in {@code .metaobjects/config.json} turns ready-made libraries on
 * in both Java and Kotlin Maven builds, the same as in every other language.
 *
 * <p>Covers:
 * <ul>
 *   <li>the config.json line alone ({@code ["timers"]}, then {@code ["iam", "iam/db"]}) on an empty model</li>
 *   <li>combining {@code <loader><libraries>} in {@code pom.xml} with {@code libraries} in
 *       {@code .metaobjects/config.json}, deduplicated</li>
 *   <li>an unknown library name in {@code .metaobjects/config.json} failing with the wrong word,
 *       the file name, and the selectable library tokens</li>
 *   <li>neither set changing nothing</li>
 *   <li>{@code metaobjects:verify} and {@code metaobjects:fmt} honoring the same setting</li>
 * </ul>
 */
public class LibrariesFromConfigTest {

    private static final String EMPTY_APP_MODEL =
            "{\n  \"metadata.root\": {\n    \"package\": \"app\",\n    \"children\": []\n  }\n}\n";

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    // ------------------------------------------------------------------------
    // Java: config.json line alone, merged with pom.xml, and wrong name
    // ------------------------------------------------------------------------

    @Test
    public void javaConfigLibrariesAloneTurnsOnTimersAndIamDb() throws Exception {
        Path timersProject = emptyProject("[\"timers\"]");
        generate(timersProject, null, javaGenerators());
        List<String> timersFiles = generatedFiles(timersProject.resolve("gen"));
        assertTrue("timers should emit TimerRow.java, got: " + timersFiles,
                timersFiles.stream().anyMatch(f -> f.endsWith("TimerRow.java")));
        assertTrue("timers should emit TimerQuestion.java, got: " + timersFiles,
                timersFiles.stream().anyMatch(f -> f.endsWith("TimerQuestion.java")));

        Path iamProject = emptyProject("[\"iam\", \"iam/db\"]");
        generate(iamProject, null, javaGenerators());
        List<String> iamFiles = generatedFiles(iamProject.resolve("gen"));
        Path userNames = iamProject.resolve("gen/metaobjects/iam/UserNames.java");
        assertTrue("iam/db should emit UserNames.java, got: " + iamFiles, Files.isRegularFile(userNames));
        String content = Files.readString(userNames, StandardCharsets.UTF_8);
        assertTrue("iam/db must contribute a table source to User, got:\n" + content,
                content.contains("SOURCE_PRIMARY_TABLE"));

        Proof.proveCase("java", "own/libraries-from-config");
    }

    @Test
    public void javaCombinesPomAndConfigLibrariesWithoutDuplication() throws Exception {
        Path project = emptyProject("[\"iam\", \"iam/db\"]");
        generate(project, List.of("timers", "iam"), javaGenerators());

        List<String> files = generatedFiles(project.resolve("gen"));
        assertTrue("pom library timers must load, got: " + files,
                files.stream().anyMatch(f -> f.endsWith("TimerRow.java")));
        Path userNames = project.resolve("gen/metaobjects/iam/UserNames.java");
        assertTrue("config library iam/db must load, got: " + files, Files.isRegularFile(userNames));
        String content = Files.readString(userNames, StandardCharsets.UTF_8);
        assertTrue("iam/db from config.json must contribute SOURCE_PRIMARY_TABLE, got:\n" + content,
                content.contains("SOURCE_PRIMARY_TABLE"));
    }

    @Test
    public void javaUnknownLibraryInConfigFailsNamingWordFileAndAvailable() throws Exception {
        Path project = emptyProject("[\"no-such-lib\"]");
        MetaDataException ex = assertThrows(MetaDataException.class,
                () -> generate(project, null, javaGenerators()));
        assertEquals(ErrorCode.ERR_UNKNOWN_LIBRARY, ex.getCode().orElse(null));
        String msg = ex.getMessage();
        assertTrue("must name the wrong word, got: " + msg, msg.contains("no-such-lib"));
        assertTrue("must name config.json, got: " + msg, msg.contains("config.json"));
        assertTrue("must list available libraries, got: " + msg,
                msg.contains("timers") && msg.contains("iam/db"));
    }

    @Test
    public void javaNeitherPomNorConfigChangesNothing() throws Exception {
        Path project = emptyProject(null);
        generate(project, null, javaGenerators());
        assertTrue("no library files should be generated when neither setting is present",
                generatedFiles(project.resolve("gen")).isEmpty());
    }

    // ------------------------------------------------------------------------
    // Kotlin: config.json line alone, merged with pom.xml, and wrong name
    // ------------------------------------------------------------------------

    @Test
    public void kotlinConfigLibrariesAloneTurnsOnTimersAndIamDb() throws Exception {
        Path timersProject = emptyProject("[\"timers\"]");
        generate(timersProject, null, kotlinGenerators());
        List<String> timersFiles = generatedFiles(timersProject.resolve("gen"));
        assertTrue("timers should emit TimerRow.kt, got: " + timersFiles,
                timersFiles.stream().anyMatch(f -> f.endsWith("TimerRow.kt")));
        assertTrue("timers should emit TimerQuestion.kt, got: " + timersFiles,
                timersFiles.stream().anyMatch(f -> f.endsWith("TimerQuestion.kt")));

        Path iamProject = emptyProject("[\"iam\", \"iam/db\"]");
        generate(iamProject, null, kotlinGenerators());
        List<String> iamFiles = generatedFiles(iamProject.resolve("gen"));
        Path userNames = iamProject.resolve("gen/metaobjects/iam/UserNames.kt");
        assertTrue("iam/db should emit UserNames.kt, got: " + iamFiles, Files.isRegularFile(userNames));
        String content = Files.readString(userNames, StandardCharsets.UTF_8);
        assertTrue("iam/db must contribute a table source to User, got:\n" + content,
                content.contains("SOURCE_PRIMARY_TABLE"));

        Proof.proveCase("kotlin", "own/libraries-from-config");
    }

    @Test
    public void kotlinCombinesPomAndConfigLibrariesWithoutDuplication() throws Exception {
        Path project = emptyProject("[\"iam\", \"iam/db\"]");
        generate(project, List.of("timers", "iam"), kotlinGenerators());

        List<String> files = generatedFiles(project.resolve("gen"));
        assertTrue("pom library timers must load, got: " + files,
                files.stream().anyMatch(f -> f.endsWith("TimerRow.kt")));
        Path userNames = project.resolve("gen/metaobjects/iam/UserNames.kt");
        assertTrue("config library iam/db must load, got: " + files, Files.isRegularFile(userNames));
        String content = Files.readString(userNames, StandardCharsets.UTF_8);
        assertTrue("iam/db from config.json must contribute SOURCE_PRIMARY_TABLE, got:\n" + content,
                content.contains("SOURCE_PRIMARY_TABLE"));
    }

    @Test
    public void kotlinUnknownLibraryInConfigFailsNamingWordFileAndAvailable() throws Exception {
        Path project = emptyProject("[\"no-such-lib\"]");
        MetaDataException ex = assertThrows(MetaDataException.class,
                () -> generate(project, null, kotlinGenerators()));
        assertEquals(ErrorCode.ERR_UNKNOWN_LIBRARY, ex.getCode().orElse(null));
        String msg = ex.getMessage();
        assertTrue("must name the wrong word, got: " + msg, msg.contains("no-such-lib"));
        assertTrue("must name config.json, got: " + msg, msg.contains("config.json"));
        assertTrue("must list available libraries, got: " + msg,
                msg.contains("timers") && msg.contains("iam/db"));
    }

    // ------------------------------------------------------------------------
    // Other Maven goals (verify, fmt) share the one resolution point
    // ------------------------------------------------------------------------

    @Test
    public void verifyAndFmtReadLibrariesFromConfig() throws Exception {
        Path project = tmp.newFolder().toPath();
        Files.createDirectories(project.resolve(".metaobjects"));
        Files.writeString(project.resolve(".metaobjects/config.json"),
                "{\"schema_version\": 1, \"libraries\": [\"ai\"]}\n", StandardCharsets.UTF_8);
        Files.createDirectories(project.resolve("metaobjects"));
        // Extends a library base: both verify and fmt fail unless the config's libraries loaded.
        Files.writeString(project.resolve("metaobjects/meta.trace.json"), """
                {
                  "metadata.root": {
                    "package": "acme::trace",
                    "children": [
                      { "object.entity": { "name": "AgentCall", "extends": "metaobjects::ai::LlmCallBase", "children": [
                        { "source.rdb": { "@table": "agent_call" } },
                        { "identity.primary": { "name": "pk", "@fields": ["spanId"] } }
                      ] } }
                    ]
                  }
                }
                """, StandardCharsets.UTF_8);

        generate(project, null, javaGenerators());

        MetaDataVerifyMojo verify = new MetaDataVerifyMojo();
        verify.project = mavenProject(project);
        verify.setLoader(loaderParam(null));
        verify.setGenerators(javaGenerators());
        verify.setGlobals(Collections.emptyMap());
        verify.setMode("codegen");
        verify.setFull(true);
        verify.execute();

        MetaDataFmtMojo fmt = new MetaDataFmtMojo();
        fmt.project = mavenProject(project);
        fmt.setLoader(loaderParam(null));
        fmt.setGlobals(Collections.emptyMap());
        fmt.check = false;
        fmt.execute();
    }

    // ------------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------------

    private Path emptyProject(String librariesJsonArray) throws IOException {
        Path project = tmp.newFolder().toPath();
        Files.createDirectories(project.resolve(".metaobjects"));
        String config = librariesJsonArray == null
                ? "{\"schema_version\": 1}\n"
                : "{\"schema_version\": 1, \"libraries\": " + librariesJsonArray + "}\n";
        Files.writeString(project.resolve(".metaobjects/config.json"), config, StandardCharsets.UTF_8);
        Files.createDirectories(project.resolve("metaobjects"));
        Files.writeString(project.resolve("metaobjects/meta.app.json"), EMPTY_APP_MODEL, StandardCharsets.UTF_8);
        return project;
    }

    private static MavenProject mavenProject(Path basedir) {
        MavenProject project = Mockito.mock(MavenProject.class);
        Mockito.when(project.getBasedir()).thenReturn(basedir.toFile());
        Mockito.when(project.getFile()).thenReturn(basedir.resolve("pom.xml").toFile());
        Mockito.when(project.getGroupId()).thenReturn("com.acme");
        Mockito.when(project.getArtifactId()).thenReturn("app");
        Mockito.when(project.getVersion()).thenReturn("1.0.0");
        Mockito.when(project.getDependencies()).thenReturn(List.of());
        return project;
    }

    private static LoaderParam loaderParam(List<String> pomLibraries) {
        LoaderParam loader = LoaderParam.builder("libraries-config-test")
                .withClassname("com.metaobjects.loader.MetaDataLoader")
                .build();
        if (pomLibraries != null) loader.setLibraries(pomLibraries);
        return loader;
    }

    private static List<GeneratorParam> javaGenerators() {
        return List.of(
                generatorParam(SpringValueObjectGenerator.class),
                generatorParam(SpringDtoGenerator.class),
                generatorParam(SpringNamesGenerator.class));
    }

    private static List<GeneratorParam> kotlinGenerators() {
        return List.of(
                generatorParam(KotlinEntityGenerator.class),
                generatorParam(KotlinNamesGenerator.class));
    }

    private static GeneratorParam generatorParam(Class<?> generatorClass) {
        GeneratorParam param = new GeneratorParam();
        param.setClassname(generatorClass.getName());
        param.setArgs(Map.of("outputDir", "gen"));
        return param;
    }

    private static void generate(Path basedir, List<String> pomLibraries, List<GeneratorParam> generators)
            throws Exception {
        MetaDataGeneratorMojo mojo = new MetaDataGeneratorMojo();
        mojo.project = mavenProject(basedir);
        mojo.setLoader(loaderParam(pomLibraries));
        mojo.setGenerators(generators);
        mojo.setGlobals(Collections.emptyMap());
        mojo.execute();
    }

    private static List<String> generatedFiles(Path dir) throws IOException {
        if (!Files.isDirectory(dir)) return List.of();
        List<String> out = new ArrayList<>();
        try (Stream<Path> walk = Files.walk(dir)) {
            walk.filter(Files::isRegularFile)
                    .map(p -> dir.relativize(p).toString().replace(File.separatorChar, '/'))
                    .sorted()
                    .forEach(out::add);
        }
        return out;
    }
}
