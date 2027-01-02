package com.metaobjects.mojo;

import com.metaobjects.generator.Generator;
import com.metaobjects.generator.direct.metadata.ai.MetaDataAIDocumentationGenerator;
import com.metaobjects.generator.direct.metadata.html.MetaDataHtmlDocumentationGenerator;
import com.metaobjects.generator.direct.plantuml.PlantUMLGenerator;
import com.metaobjects.generator.spring.SpringNamesGenerator;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.uri.URIHelper;
import org.apache.maven.plugin.logging.Log;
import org.apache.maven.plugin.logging.SystemStreamLog;
import org.apache.maven.project.MavenProject;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import javax.tools.Diagnostic;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.StandardJavaFileManager;
import javax.tools.StandardLocation;
import javax.tools.ToolProvider;
import java.io.File;
import java.io.IOException;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * Retiring Java generators ({@code html-docs}, {@code ai-docs}, {@code plantuml}, ADR-0034
 * Amendment 13): each still writes the exact same files as before, logs one warning line per
 * generator per run naming its replacement and Maven 8.5.0, builds without them log nothing
 * new, and an ejected copy belongs to its project and does not warn.
 */
@SuppressWarnings({"deprecation", "removal"})
public class DeprecatedGeneratorsWarningTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private Path module;

    @Before
    public void aModuleOfItsOwn() throws Exception {
        module = tmp.newFolder("module").toPath();
    }

    private static final class CapturingLog extends SystemStreamLog {
        final List<String> warnings = new ArrayList<>();

        @Override public void warn(CharSequence content) { warnings.add(String.valueOf(content)); }
        @Override public void warn(CharSequence content, Throwable error) { warnings.add(String.valueOf(content)); }
        @Override public void warn(Throwable error) { warnings.add(String.valueOf(error)); }
    }

    private static LoaderParam testLoader() {
        return LoaderParam.builder("deprecated-generators-test")
                .withClassname("com.metaobjects.loader.MetaDataLoader")
                .withSourceDir(new File("src/test/resources").getAbsolutePath())
                .withSource("mojo/verify-test-metadata.json")
                .build();
    }

    private MetaDataGeneratorMojo generateGoal(List<GeneratorParam> generators, CapturingLog log,
                                               ClassLoader extraLoader) {
        MetaDataGeneratorMojo mojo = extraLoader == null
                ? new MetaDataGeneratorMojo()
                : new MetaDataGeneratorMojo() {
                    @Override
                    protected ClassLoader createProjectClassLoader() {
                        return extraLoader;
                    }
                };
        MavenProject project = Mockito.mock(MavenProject.class);
        Mockito.when(project.getBasedir()).thenReturn(module.toFile());
        mojo.project = project;
        mojo.setLog(log);
        mojo.setLoader(testLoader());
        mojo.setGenerators(generators);
        mojo.setGlobals(Collections.emptyMap());
        return mojo;
    }

    private MetaDataVerifyMojo verifyGoal(List<GeneratorParam> generators, CapturingLog log) {
        MetaDataVerifyMojo mojo = new MetaDataVerifyMojo();
        MavenProject project = Mockito.mock(MavenProject.class);
        Mockito.when(project.getBasedir()).thenReturn(module.toFile());
        mojo.project = project;
        mojo.setLog(log);
        mojo.setLoader(testLoader());
        mojo.setGenerators(generators);
        mojo.setGlobals(Collections.emptyMap());
        mojo.setMode("codegen");
        mojo.setFull(true);
        return mojo;
    }

    private String directRun(Generator generator, String filename) throws IOException {
        Path directOut = tmp.newFolder().toPath();
        MetaDataLoader loader = new MetaDataLoader(
                com.metaobjects.loader.LoaderOptions.create(false, false, true),
                MetaDataLoader.SUBTYPE_MANUAL, "deprecated-generators-test");
        File metaFile = new File("src/test/resources/mojo/verify-test-metadata.json").getAbsoluteFile();
        loader.setSourceURIs(List.of(URIHelper.toURI(
                "model:file:" + metaFile.toPath().normalize().toString().replace('\\', '/'))));
        loader.init();
        assertTrue("clean load expected: " + loader.getErrors(), loader.getErrors().isEmpty());
        generator.setArgs(Map.of("outputDir", directOut.toString(), "outputFilename", filename))
                .execute(loader);
        return Files.readString(directOut.resolve(filename), StandardCharsets.UTF_8);
    }

    private static List<String> deprecationLines(CapturingLog log) {
        return log.warnings.stream()
                .filter(w -> w.contains("8.5.0") || w.toLowerCase(java.util.Locale.ROOT).contains("deprecated"))
                .collect(Collectors.toList());
    }

    @Test
    public void htmlDocsEmitsSameFileAndPrintsOneWarningLine() throws Exception {
        String expected = directRun(new MetaDataHtmlDocumentationGenerator(), "meta.html");
        assertFalse(expected.isEmpty());

        CapturingLog log = new CapturingLog();
        generateGoal(List.of(GeneratorParam.builder(MetaDataHtmlDocumentationGenerator.class.getName())
                .withArg("outputDir", "docs")
                .withArg("outputFilename", "meta.html")
                .build()), log, null).execute();

        assertEquals(expected, Files.readString(module.resolve("docs/meta.html"), StandardCharsets.UTF_8));
        List<String> warned = deprecationLines(log);
        assertEquals("expected one deprecation warning, got: " + warned, 1, warned.size());
        String line = warned.get(0);
        assertFalse("warning must be one line: " + line, line.contains("\n"));
        assertTrue(line, line.contains("html-docs"));
        assertTrue(line, line.contains("metamodel-docs"));
        assertTrue(line, line.contains("MetamodelDocsGenerator"));
        assertTrue(line, line.contains("8.5.0"));
    }

    @Test
    public void aiDocsEmitsSameFileAndPrintsOneWarningLine() throws Exception {
        String expected = directRun(new MetaDataAIDocumentationGenerator(), "meta.json");
        assertFalse(expected.isEmpty());

        CapturingLog log = new CapturingLog();
        generateGoal(List.of(GeneratorParam.builder(MetaDataAIDocumentationGenerator.class.getName())
                .withArg("outputDir", "docs")
                .withArg("outputFilename", "meta.json")
                .build()), log, null).execute();

        assertEquals(expected, Files.readString(module.resolve("docs/meta.json"), StandardCharsets.UTF_8));
        List<String> warned = deprecationLines(log);
        assertEquals("expected one deprecation warning, got: " + warned, 1, warned.size());
        String line = warned.get(0);
        assertFalse("warning must be one line: " + line, line.contains("\n"));
        assertTrue(line, line.contains("ai-docs"));
        assertTrue(line, line.contains("metamodel-docs"));
        assertTrue(line, line.contains("MetamodelDocsGenerator"));
        assertTrue(line, line.contains("8.5.0"));
    }

    @Test
    public void plantumlEmitsSameFileAndPrintsOneWarningLineNotingNoPuml() throws Exception {
        String expected = directRun(new PlantUMLGenerator(), "model.puml");
        assertFalse(expected.isEmpty());

        CapturingLog log = new CapturingLog();
        generateGoal(List.of(GeneratorParam.builder(PlantUMLGenerator.class.getName())
                .withArg("outputDir", "docs")
                .withArg("outputFilename", "model.puml")
                .build()), log, null).execute();

        assertEquals(expected, Files.readString(module.resolve("docs/model.puml"), StandardCharsets.UTF_8));
        List<String> warned = deprecationLines(log);
        assertEquals("expected one deprecation warning, got: " + warned, 1, warned.size());
        String line = warned.get(0);
        assertFalse("warning must be one line: " + line, line.contains("\n"));
        assertTrue(line, line.contains("plantuml"));
        assertTrue(line, line.contains("docs-site"));
        assertTrue(line, line.contains("DocsSiteGenerator"));
        assertTrue(line, line.contains(".puml"));
        assertTrue(line, line.contains("8.5.0"));
    }

    @Test
    public void duplicateEntriesInOneRunWarnOncePerGenerator() throws Exception {
        CapturingLog log = new CapturingLog();
        generateGoal(List.of(
                GeneratorParam.builder(PlantUMLGenerator.class.getName())
                        .withArg("outputDir", "docs")
                        .withArg("outputFilename", "a.puml")
                        .build(),
                GeneratorParam.builder(PlantUMLGenerator.class.getName())
                        .withArg("outputDir", "docs")
                        .withArg("outputFilename", "b.puml")
                        .build()), log, null).execute();

        assertTrue(Files.isRegularFile(module.resolve("docs/a.puml")));
        assertTrue(Files.isRegularFile(module.resolve("docs/b.puml")));
        List<String> warned = deprecationLines(log);
        assertEquals("expected one deprecation warning per generator per run, got: " + warned, 1, warned.size());
    }

    @Test
    public void buildWithoutDeprecatedGeneratorsPrintsNothingNew() throws Exception {
        CapturingLog log = new CapturingLog();
        generateGoal(List.of(GeneratorParam.builder(SpringNamesGenerator.class.getName())
                .withArg("outputDir", "generated")
                .build()), log, null).execute();

        assertEquals("no deprecation warning expected, got: " + log.warnings,
                List.of(), deprecationLines(log));
    }

    @Test
    public void ejectedCopiesEmitSameFilesAndDoNotWarn() throws Exception {
        // Eject all three into an owned package and compile them.
        Path ejectProject = tmp.newFolder("ejected").toPath();
        MavenProject project = Mockito.mock(MavenProject.class);
        Mockito.when(project.getBasedir()).thenReturn(ejectProject.toFile());
        Mockito.when(project.getGroupId()).thenReturn("com.acme");
        Mockito.when(project.getArtifactId()).thenReturn("widgets");
        Mockito.when(project.getVersion()).thenReturn("1.0.0");
        Mockito.when(project.getDependencies()).thenReturn(List.of());

        MetaDataEjectMojo eject = new MetaDataEjectMojo();
        eject.project = project;
        eject.names = "plantuml,html-docs,ai-docs";
        eject.port = "java";
        eject.execute();

        List<File> sources;
        try (Stream<Path> s = Files.walk(ejectProject.resolve("codegen/src/main/java"))) {
            sources = s.filter(p -> p.toString().endsWith(".java")).map(Path::toFile).collect(Collectors.toList());
        }
        assertFalse(sources.isEmpty());
        for (String simpleName : List.of("PlantUMLGenerator", "MetaDataHtmlDocumentationGenerator",
                "MetaDataAIDocumentationGenerator")) {
            Path ejectedFile = ejectProject.resolve("codegen/src/main/java/com/acme/codegen/" + simpleName + ".java");
            String ejectedSource = Files.readString(ejectedFile, StandardCharsets.UTF_8);
            assertFalse(simpleName + " ejected copy must not carry @Deprecated: " + ejectedSource,
                    ejectedSource.contains("@Deprecated"));
            assertFalse(simpleName + " ejected copy must not carry @deprecated Javadoc: " + ejectedSource,
                    ejectedSource.contains("@deprecated"));
            assertFalse(simpleName + " ejected copy must not say scheduled for removal in Maven 8.5.0",
                    ejectedSource.contains("scheduled for removal in Maven 8.5.0"));
        }
        Path classes = tmp.newFolder("ejected-classes").toPath();
        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        DiagnosticCollector<JavaFileObject> diagnostics = new DiagnosticCollector<>();
        try (StandardJavaFileManager fm = javac.getStandardFileManager(diagnostics, null, StandardCharsets.UTF_8)) {
            fm.setLocation(StandardLocation.CLASS_OUTPUT, List.of(classes.toFile()));
            javac.getTask(null, fm, diagnostics,
                    List.of("-proc:none", "-classpath", System.getProperty("java.class.path")),
                    null, fm.getJavaFileObjectsFromFiles(sources)).call();
        }
        String compileErrors = diagnostics.getDiagnostics().stream()
                .filter(d -> d.getKind() == Diagnostic.Kind.ERROR)
                .map(Object::toString).collect(Collectors.joining("\n"));
        assertEquals("ejected copies must compile cleanly", "", compileErrors);

        String expectedPuml = directRun(new PlantUMLGenerator(), "model.puml");
        String expectedHtml = directRun(new MetaDataHtmlDocumentationGenerator(), "meta.html");
        String expectedAi = directRun(new MetaDataAIDocumentationGenerator(), "meta.json");

        CapturingLog log = new CapturingLog();
        try (URLClassLoader cl = new URLClassLoader(new URL[]{classes.toUri().toURL()}, getClass().getClassLoader())) {
            generateGoal(List.of(
                    GeneratorParam.builder("com.acme.codegen.PlantUMLGenerator")
                            .withArg("outputDir", "docs").withArg("outputFilename", "model.puml").build(),
                    GeneratorParam.builder("com.acme.codegen.MetaDataHtmlDocumentationGenerator")
                            .withArg("outputDir", "docs").withArg("outputFilename", "meta.html").build(),
                    GeneratorParam.builder("com.acme.codegen.MetaDataAIDocumentationGenerator")
                            .withArg("outputDir", "docs").withArg("outputFilename", "meta.json").build()),
                    log, cl).execute();
        }

        assertEquals(expectedPuml, Files.readString(module.resolve("docs/model.puml"), StandardCharsets.UTF_8));
        assertEquals(expectedHtml, Files.readString(module.resolve("docs/meta.html"), StandardCharsets.UTF_8));
        assertEquals(expectedAi, Files.readString(module.resolve("docs/meta.json"), StandardCharsets.UTF_8));
        assertEquals("ejected copies belong to their project and must not warn: " + log.warnings,
                List.of(), deprecationLines(log));
    }

    @Test
    public void verifyWarnsOncePerDeprecatedGenerator() throws Exception {
        List<GeneratorParam> gens = List.of(GeneratorParam.builder(PlantUMLGenerator.class.getName())
                .withArg("outputDir", "docs")
                .withArg("outputFilename", "model.puml")
                .build());
        generateGoal(gens, new CapturingLog(), null).execute();

        CapturingLog verifyLog = new CapturingLog();
        verifyGoal(gens, verifyLog).execute();

        List<String> warned = deprecationLines(verifyLog);
        assertEquals("expected one deprecation warning in verify, got: " + warned, 1, warned.size());
        assertTrue(warned.get(0), warned.get(0).contains("plantuml"));
        assertTrue(warned.get(0), warned.get(0).contains("docs-site"));
        assertTrue(warned.get(0), warned.get(0).contains("8.5.0"));
    }

    @Test
    public void classesAreMarkedDeprecatedForRemovalAndListMentionsRetirement() throws Exception {
        for (Class<?> cls : List.of(
                PlantUMLGenerator.class,
                MetaDataHtmlDocumentationGenerator.class,
                MetaDataAIDocumentationGenerator.class)) {
            Deprecated ann = cls.getAnnotation(Deprecated.class);
            assertNotNull(cls.getSimpleName() + " must carry @Deprecated", ann);
            assertTrue(cls.getSimpleName() + " must set forRemoval = true", ann.forRemoval());
            assertFalse(cls.getSimpleName() + " must set since", ann.since().isBlank());
        }

        MetaDataEjectMojo listMojo = new MetaDataEjectMojo();
        MavenProject project = Mockito.mock(MavenProject.class);
        Mockito.when(project.getBasedir()).thenReturn(module.toFile());
        listMojo.project = project;
        listMojo.list = true;
        Log log = Mockito.mock(Log.class);
        listMojo.setLog(log);
        listMojo.execute();

        ArgumentCaptor<CharSequence> captor = ArgumentCaptor.forClass(CharSequence.class);
        Mockito.verify(log).info(captor.capture());
        String listOut = captor.getValue().toString();

        String plantumlLine = listOut.lines().filter(l -> l.trim().startsWith("plantuml ")).findFirst().orElse("");
        assertTrue("plantuml row must mention 8.5.0, docs-site and .puml: " + plantumlLine,
                plantumlLine.contains("8.5.0") && plantumlLine.contains("docs-site") && plantumlLine.contains(".puml"));

        String htmlLine = listOut.lines().filter(l -> l.trim().startsWith("html-docs ")).findFirst().orElse("");
        assertTrue("html-docs row must mention 8.5.0 and metamodel-docs: " + htmlLine,
                htmlLine.contains("8.5.0") && htmlLine.contains("metamodel-docs"));

        String aiLine = listOut.lines().filter(l -> l.trim().startsWith("ai-docs ")).findFirst().orElse("");
        assertTrue("ai-docs row must mention 8.5.0 and metamodel-docs: " + aiLine,
                aiLine.contains("8.5.0") && aiLine.contains("metamodel-docs"));
    }
}
