package com.metaobjects.generator.spring;

import com.metaobjects.config.RulesSettings;
import com.metaobjects.generator.FileEmittingGenerator;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.generator.util.GeneratedFileWriter;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/**
 * The {@code service} and {@code service-routes} generators: what they write for the api-contract
 * {@code operations/} corpus (which the integration lane serves over HTTP), that the output
 * compiles, that a second run writes no byte, and that an operation needing the JVM service layer
 * is refused by name.
 */
public class SpringServiceGeneratorTest extends SharedRegistryTestBase {

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private static Path fixtures() {
        return SpringTestFixtures.findCorpusRoot().getParent();
    }

    private MetaDataLoader load(Path json, String name) throws Exception {
        return SpringTestFixtures.loadFixture(tempFolder.newFolder().toPath(), name,
            Files.readString(json, StandardCharsets.UTF_8));
    }

    private static void run(MetaDataLoader loader, Path outDir) {
        SpringValueObjectGenerator vo = new SpringValueObjectGenerator();
        vo.setArgs(Map.of("outputDir", outDir.toString()));
        vo.execute(loader);
        SpringDtoGenerator dto = new SpringDtoGenerator();
        dto.setArgs(Map.of("outputDir", outDir.toString()));
        dto.execute(loader);
        for (FileEmittingGenerator g : List.of(new SpringServiceGenerator(), new SpringServiceRoutesGenerator())) {
            g.setArgs(Map.of("outputDir", outDir.toString()));
            g.execute(loader);
        }
    }

    private static Map<String, Long> mtimes(Path dir) throws Exception {
        try (Stream<Path> s = Files.walk(dir)) {
            Map<String, Long> out = new TreeMap<>();
            for (Path p : s.filter(Files::isRegularFile).collect(Collectors.toList())) {
                out.put(dir.relativize(p).toString(), Files.getLastModifiedTime(p).toMillis());
            }
            return out;
        }
    }

    @Test
    public void writesTheShellsOfTheOperationsCorpusAndTheyCompile() throws Exception {
        MetaDataLoader loader = load(fixtures().resolve("api-contract-conformance/operations/meta.json"), "operations");
        Path out = tempFolder.newFolder("gen").toPath();
        try (GeneratedFileWriter.Run r = GeneratedFileWriter.beginRun()) {
            run(loader, out);
        }
        Path pkg = out.resolve("acme/notes");
        for (String f : List.of("Actors.java", "NotesBodies.java", "NotesPolicy.java", "NotesService.java", "NotesServiceRoutes.java")) {
            assertTrue(f + " written", Files.isRegularFile(pkg.resolve(f)));
        }
        String routes = Files.readString(pkg.resolve("NotesServiceRoutes.java"));
        assertTrue(routes, routes.contains("@PutMapping(\"/notes/{id}/title\")"));
        assertTrue(routes, routes.contains("@GetMapping(\"/notes/{id}/noteDigest\")"));
        assertTrue(routes, routes.contains("@GetMapping(\"/noteCount\")"));
        // A list of keys is many rows, so no key is in the address.
        assertTrue(routes, routes.contains("@PostMapping(\"/notes/pinNotes\")"));
        assertTrue(routes, routes.contains("given.set(\"noteId\", objectMapper.valueToTree(pathId));"));
        assertTrue(routes, routes.contains("return ResponseEntity.noContent().build();"));
        String service = Files.readString(pkg.resolve("NotesService.java"));
        assertTrue(service, service.contains("check(\"messages.post\", actor, null, input);"));
        assertTrue(service, service.contains("ServiceRefusal.unauthenticated()"));
        assertTrue(service, service.contains("java.util.Set.of(\"title_unchanged\")"));
        SpringTestFixtures.compileGenerated(out, tempFolder.newFolder("classes").toPath());

        // Codegen never rewrites unchanged bytes.
        Map<String, Long> before = mtimes(out);
        Thread.sleep(20);
        try (GeneratedFileWriter.Run r = GeneratedFileWriter.beginRun()) {
            run(loader, out);
        }
        assertEquals(before, mtimes(out));
    }

    @Test
    public void emitsPackagePolicyForCrudOnlyPackagesUnderApiGuardRequired() throws Exception {
        Path guardedDir = fixtures().resolve("api-contract-conformance/guarded");
        MetaDataLoader loader = load(guardedDir.resolve("meta.json"), "guarded");
        loader.getRoot().setApiSettings(
            com.metaobjects.config.SourceResolver.discoverApiSettings(List.of(guardedDir.toUri())).orElseThrow());
        Path out = tempFolder.newFolder("gen-guarded").toPath();
        try (GeneratedFileWriter.Run r = GeneratedFileWriter.beginRun()) {
            SpringServiceGenerator gen = new SpringServiceGenerator();
            gen.setArgs(Map.of("outputDir", out.toString()));
            gen.execute(loader);
        }
        Path pkg = out.resolve("acme/catalog");
        assertTrue("CatalogPolicy.java written", Files.isRegularFile(pkg.resolve("CatalogPolicy.java")));
        assertTrue("no CatalogBodies when package has no operations", !Files.exists(pkg.resolve("CatalogBodies.java")));
        assertTrue("no CatalogService when package has no operations", !Files.exists(pkg.resolve("CatalogService.java")));
        String policy = Files.readString(pkg.resolve("CatalogPolicy.java"));
        for (String perm : List.of(
                "acme::catalog.Item.list", "acme::catalog.Item.get", "acme::catalog.Item.create",
                "acme::catalog.Item.update", "acme::catalog.Item.delete",
                "acme::catalog.Tag.list", "acme::catalog.ItemSummary.list", "acme::catalog.ItemSummary.get",
                "acme::catalog.CategoryTotals.list", "acme::catalog.Asset.list", "acme::catalog.Asset.get",
                "acme::catalog.BookAsset.list", "acme::catalog.BookAsset.create", "acme::catalog.BookAsset.delete")) {
            assertTrue("expected " + perm + " in CatalogPolicy:\n" + policy, policy.contains("\"" + perm + "\""));
        }
        SpringTestFixtures.compileGenerated(out, tempFolder.newFolder("classes-guarded").toPath());
    }

    @Test
    public void refusesAnOperationThatNeedsTheServiceLayer() throws Exception {
        // The rules no-op corpus's command lists @transitions.
        MetaDataLoader loader = load(fixtures().resolve("codegen-noop/rules/with/meta.purchasing.json"), "purchasing");
        SpringServiceGenerator gen = new SpringServiceGenerator();
        gen.setArgs(Map.of("outputDir", tempFolder.newFolder().toString()));
        GeneratorException e = assertThrows(GeneratorException.class, () -> gen.execute(loader));
        assertTrue(e.getMessage(), e.getMessage().contains("@transitions"));
        assertTrue(e.getMessage(), e.getMessage().contains("JVM service layer"));
    }

    private GeneratorException refusalOf(String json) throws Exception {
        return refusalOf(json, null);
    }

    private GeneratorException refusalOf(String json, RulesSettings settings) throws Exception {
        MetaDataLoader loader = SpringTestFixtures.loadFixture(tempFolder.newFolder().toPath(), "operations", json);
        if (settings != null) loader.getRoot().setRulesSettings(settings);
        SpringServiceGenerator gen = new SpringServiceGenerator();
        gen.setArgs(Map.of("outputDir", tempFolder.newFolder().toString()));
        return assertThrows(GeneratorException.class, () -> gen.execute(loader));
    }

    private static String corpus() throws Exception {
        return Files.readString(fixtures().resolve("api-contract-conformance/operations/meta.json"), StandardCharsets.UTF_8);
    }

    @Test
    public void refusesAnUndeclaredPermissionWhenTheProjectRequiresNames() throws Exception {
        String json = corpus().replace("\"@outputRef\": \"NoteCount\",\n                \"@public\": true",
            "\"@outputRef\": \"NoteCount\"");
        RulesSettings d = RulesSettings.DEFAULT;
        RulesSettings require = new RulesSettings(RulesSettings.PermissionNames.REQUIRE, d.lifecycleCreate(),
            d.lifecycleCommands(), d.lifecycleUnreachable(), d.requirementsMissing(), d.requirementsVerified());
        GeneratorException e = refusalOf(json, require);
        assertTrue(e.getMessage(), e.getMessage().contains("noteCount"));
        assertTrue(e.getMessage(), e.getMessage().contains("rules.permissions.names is \"require\""));
        // Under the default setting the same model generates: the derived name is asked.
        MetaDataLoader derive = SpringTestFixtures.loadFixture(tempFolder.newFolder().toPath(), "operations", json);
        Path out = tempFolder.newFolder("derive").toPath();
        try (GeneratedFileWriter.Run r = GeneratedFileWriter.beginRun()) {
            run(derive, out);
        }
        assertTrue(Files.readString(out.resolve("acme/notes/NotesService.java")).contains("acme::notes.noteCount"));
    }

    @Test
    public void refusesAnOperationOnARouteTheDerivedControllerMounts() throws Exception {
        String json = corpus().replace("\"@path\": \"/drafts\"", "\"@path\": \"/notes\"")
            .replace("\"@method\": \"DELETE\"", "\"@method\": \"POST\"");
        GeneratorException e = refusalOf(json);
        assertTrue(e.getMessage(), e.getMessage().contains("Note create"));
        assertTrue(e.getMessage(), e.getMessage().contains("clearDrafts"));
    }

    @Test
    public void refusesACommandAnsweringItsTargetRowWithKeyedAndUnkeyedGuidance() throws Exception {
        String unkeyed = corpus().replace(
            "\"name\": \"clearDrafts\",",
            "\"name\": \"clearDrafts\", \"@outputRef\": \"Note\",");
        GeneratorException e1 = refusalOf(unkeyed);
        assertTrue(e1.getMessage(), e1.getMessage().contains(
            "addresses no row by key and answers one Note (@outputRef); give it a key or answer a value object instead"));
        assertFalse(e1.getMessage(), e1.getMessage().contains("TypeScript or Rust"));

        // renameNote takes RenameInput (borrowing Note.id); swap its outputRef to Note.
        String keyed = corpus().replace(
            "\"@inputRef\": \"RenameInput\",\n                \"@outputRef\": \"NoteDigest\"",
            "\"@inputRef\": \"RenameInput\",\n                \"@outputRef\": \"Note\"");
        GeneratorException e2 = refusalOf(keyed);
        assertTrue(e2.getMessage(), e2.getMessage().contains("answers its target's row (@outputRef \"Note\")"));
        assertTrue(e2.getMessage(), e2.getMessage().contains("JVM service layer"));
    }
}
