package com.metaobjects.generator.spring;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.config.DependencySet;
import com.metaobjects.generator.AgentDocsGenerator;
import com.metaobjects.generator.Generator;
import com.metaobjects.generator.direct.object.javacode.ExtractorCodeGenerator;
import com.metaobjects.generator.direct.object.javacode.JavaObjectCodeGenerator;
import com.metaobjects.generator.util.GeneratedFileWriter;
import com.metaobjects.loader.FileSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.MetaDataSource;
import com.metaobjects.registry.SharedRegistryTestBase;
import com.metaobjects.testsupport.Proof;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * FR-023 — a node a metadata DEPENDENCY owns is loaded (the project's own nodes extend and
 * reference it) but is another project's to generate. This runs every Spring-tier generator over
 * a project that imports a shared model through the committed snapshot and asserts none of them
 * writes a file, or a line, for an imported node — the Java counterpart of the TypeScript and
 * Python selection points. The project and its snapshot come from the shared
 * {@code fixtures/dependency-conformance} corpus, so the model is the one the other ports load.
 */
public class DependencyImportExclusionTest extends SharedRegistryTestBase {

    private static final String CASE = "a-dependency-adds-its-artifact-to-the-resolved-set";

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private static Path corpus() {
        Path dir = Paths.get("").toAbsolutePath();
        while (dir != null && !Files.isDirectory(dir.resolve("fixtures"))) dir = dir.getParent();
        return dir.resolve("fixtures/dependency-conformance");
    }

    private static JsonObject corpusCase(String name) throws Exception {
        JsonObject all = JsonParser.parseString(
                Files.readString(corpus().resolve("cases.json"), StandardCharsets.UTF_8)).getAsJsonObject();
        JsonObject c = null;
        for (JsonElement el : all.getAsJsonArray("cases")) {
            if (name.equals(el.getAsJsonObject().get("name").getAsString())) c = el.getAsJsonObject();
        }
        assertTrue("corpus case missing: " + name, c != null);
        return c;
    }

    /** Materialize a corpus case as a project directory; returns the project root. */
    private Path materialize(JsonObject c) throws Exception {
        Path root = tempFolder.newFolder().toPath();
        for (Map.Entry<String, JsonElement> e : c.getAsJsonObject("tree").entrySet()) {
            write(root.resolve(e.getKey()), e.getValue().getAsString().getBytes(StandardCharsets.UTF_8));
        }
        for (Map.Entry<String, JsonElement> e : c.getAsJsonObject("treeFiles").entrySet()) {
            write(root.resolve(e.getKey()), Files.readAllBytes(corpus().resolve(e.getValue().getAsString())));
        }
        write(root.resolve(".metaobjects/config.json"), c.getAsJsonObject("config").toString().getBytes(StandardCharsets.UTF_8));
        write(root.resolve(".metaobjects/deps.lock.json"), c.getAsJsonObject("lock").toString().getBytes(StandardCharsets.UTF_8));
        return root;
    }

    private static void write(Path p, byte[] bytes) throws Exception {
        Files.createDirectories(p.getParent());
        Files.write(p, bytes);
    }

    private static MetaDataLoader load(Path root) throws Exception {
        com.metaobjects.config.SourceResolver.ResolvedCollection collection =
                com.metaobjects.config.SourceResolver.resolveCollectionWithDependencies(root);
        DependencySet deps = collection.dependencies();
        List<MetaDataSource> sources = new ArrayList<>(deps.sources());
        for (Path own : collection.ownFiles()) sources.add(new FileSource(own));

        MetaDataLoader loader = new MetaDataLoader(
                LoaderOptions.create(false, false, true), MetaDataLoader.SUBTYPE_MANUAL, "dep-exclusion");
        loader.init();
        loader.setDependencies(deps);
        loader.load(sources);
        return loader;
    }

    private static String shortName(String fqn) {
        return fqn.substring(fqn.lastIndexOf(':') + 1);
    }

    /** Run {@code generators} over a corpus case; returns the output directory. */
    private Path generate(JsonObject c, List<Generator> generators) throws Exception {
        MetaDataLoader loader = load(materialize(c));
        Path outDir = tempFolder.newFolder().toPath();
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            for (Generator gen : generators) {
                run.attributeTo(gen.getClass().getSimpleName());
                gen.setArgs(Map.of("outputDir", outDir.toString(), "type", "class", "flavor", "pojoAware")).execute(loader);
            }
        }
        return outDir;
    }

    /** The two coherent halves of the port ({@link CodegenCompileConformanceTest}): both write a value object's type. */
    private static List<List<Generator>> selections() {
        return List.of(
                List.of(new JavaObjectCodeGenerator(), new SpringNamesGenerator()),
                List.of(new SpringValueObjectGenerator(), new SpringDtoGenerator(), new SpringRepositoryGenerator(),
                        new SpringFilterAllowlistGenerator(), new SpringNamesGenerator()));
    }

    private void assertGeneratesAndCompiles(String name) throws Exception {
        JsonObject c = corpusCase(name);
        for (List<Generator> selection : selections()) {
            Path outDir = generate(c, selection);
            SpringTestFixtures.compileGenerated(outDir, tempFolder.newFolder().toPath());
            StringBuilder all = new StringBuilder();
            try (Stream<Path> s = Files.walk(outDir)) {
                for (Path f : s.filter(Files::isRegularFile).collect(Collectors.toList())) {
                    all.append(outDir.relativize(f)).append('\n').append(Files.readString(f)).append('\n');
                }
            }
            String label = selection.get(0).getClass().getSimpleName() + ": ";
            for (JsonElement want : c.getAsJsonArray("expectGenerated")) {
                String type = shortName(want.getAsString());
                // The entity generator types an enum field as String and declares no enum.
                if (type.equals("AddressKind") || type.equals("UnreachedTier")) {
                    if (selection.get(0) instanceof JavaObjectCodeGenerator) continue;
                }
                assertTrue(label + type + " is generated:\n" + all, java.util.regex.Pattern
                        .compile("\\b(class|record|enum|interface) " + type + "(Dto)?\\b").matcher(all).find());
            }
            if (c.has("expectNotGenerated")) {
                for (JsonElement absent : c.getAsJsonArray("expectNotGenerated")) {
                    assertFalse(label + absent + " is not generated", all.toString().contains(shortName(absent.getAsString())));
                }
            }
        }
        Proof.proveCase("dependency-conformance/cases#" + name);
    }

    @Test
    public void aReachedDependencyValueObjectIsGeneratedAndCompiles() throws Exception {
        assertGeneratesAndCompiles("a-dependency-value-object-an-own-entity-reaches-is-generated");
    }

    @Test
    public void namingThePackageInScopeIncludeStillGeneratesAllOfIt() throws Exception {
        assertGeneratesAndCompiles("a-scope-include-naming-the-package-still-generates-all-of-it");
    }

    @Test
    public void aReachedValueObjectThatScopeExcludesStopsGeneration() throws Exception {
        JsonObject c = corpusCase("a-reached-dependency-value-object-that-scope-excludes-stops-generation");
        for (List<Generator> selection : selections()) {
            try {
                generate(c, selection);
            } catch (Exception e) {
                for (Map.Entry<String, JsonElement> part : c.getAsJsonObject("expectGenerateError").entrySet()) {
                    assertTrue(e.toString(), e.toString().contains(part.getValue().getAsString()));
                }
                continue;
            }
            throw new AssertionError(selection.get(0).getClass().getSimpleName() + ": generation should have stopped");
        }
        Proof.proveCase("dependency-conformance/cases#a-reached-dependency-value-object-that-scope-excludes-stops-generation");
    }

    @Test
    public void noGeneratorEmitsForAnImportedNode() throws Exception {
        MetaDataLoader loader = load(materialize(corpusCase(CASE)));
        assertTrue("the imported model is part of the loaded graph",
                loader.getMetaObjects().stream().anyMatch(o -> o.getName().equals("acme::common::Customer")));

        Path outDir = tempFolder.newFolder("gen").toPath();
        List<Generator> generators = List.of(
                new JavaObjectCodeGenerator(), new ExtractorCodeGenerator(),
                new SpringValueObjectGenerator(), new SpringDtoGenerator(),
                new SpringRepositoryGenerator(), new SpringFilterAllowlistGenerator(),
                new SpringNamesGenerator(), new SpringControllerGenerator(),
                new SpringReportExportGenerator(), new LlmTraceHelperGenerator(),
                new SpringOutputParserGenerator(), new SpringOutputPromptGenerator(),
                new SpringRenderHelperGenerator(), new AgentDocsGenerator());
        try (GeneratedFileWriter.Run run = GeneratedFileWriter.beginRun()) {
            for (Generator gen : generators) {
                run.attributeTo(gen.getClass().getSimpleName());
                gen.setArgs(Map.of("outputDir", outDir.toString(), "type", "class", "flavor", "pojoAware",
                        "templateRoot", SpringTestFixtures.findCorpusRoot().resolve("canonical/prompts").toString()))
                    .execute(loader);
            }
        }

        List<Path> files;
        try (Stream<Path> s = Files.walk(outDir)) {
            files = s.filter(Files::isRegularFile).collect(Collectors.toList());
        }
        assertTrue("the project's own Order must still generate: " + files,
                files.stream().anyMatch(p -> p.getFileName().toString().startsWith("Order")));
        // agent/schema.md documents the project's own storage: the local Order, never an imported table.
        Path schema = outDir.resolve("agent/schema.md");
        assertTrue("agent-docs writes the project's schema page: " + files, Files.isRegularFile(schema));
        String schemaBody = Files.readString(schema, StandardCharsets.UTF_8);
        assertTrue("agent/schema.md names the local Order", schemaBody.contains("app::Order"));
        for (String imported : List.of("Customer", "Address", "Audited", "acme::common")) {
            assertFalse("agent/schema.md names the imported " + imported, schemaBody.contains(imported));
        }
        for (Path f : files) {
            String rel = outDir.relativize(f).toString();
            assertFalse("a file was emitted for an imported node: " + rel,
                    rel.contains("acme") || rel.contains("Customer") || rel.contains("Address"));
            String body = Files.readString(f, StandardCharsets.UTF_8);
            assertFalse(rel + " mentions an imported node", body.contains("Customer") || body.contains("acme::common"));
        }
    }
}
