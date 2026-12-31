package com.metaobjects.docs.pages;

import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.docsview.DocsView;
import com.metaobjects.loader.DirectorySource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.stream.Stream;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/**
 * The docs page corpus ({@code fixtures/docs-page-conformance/}): for each case the model in
 * {@code input/} is loaded, its docs view is built with no verify ledger, manifest or routes, and
 * the builders over that view must reproduce, in order, the rows ({@code expected/rows/}), the page
 * data ({@code expected/data/}) and the page bytes, over exactly the expected file set. The
 * TypeScript generators are the source of the expected bytes.
 */
public class DocsPageConformanceTest {

    private static final Gson GSON = new Gson();

    private static Path corpus() {
        for (Path p = Path.of("").toAbsolutePath(); p != null; p = p.getParent()) {
            Path c = p.resolve("fixtures/docs-page-conformance/cases");
            if (Files.isDirectory(c)) return c;
        }
        throw new IllegalStateException("fixtures/docs-page-conformance/cases not found above " + Path.of("").toAbsolutePath());
    }

    private static JsonObject viewOf(Path input, String name) {
        LoaderOptions opts = LoaderOptions.create(false, false, true);
        MetaDataLoader loader = new MetaDataLoader(opts, MetaDataLoader.SUBTYPE_MANUAL, "docs_page_" + name.replace('-', '_'));
        loader.init();
        // Top level only: the case's .metaobjects/config.json is project state, not metadata.
        loader.load(new DirectorySource(input, new DirectorySource.Options().setRecurse(false)).expandToList());
        assertTrue(name + ": expected a clean strict load, got: " + loader.getErrors(), loader.getErrors().isEmpty());
        return DocsView.build(loader.getRoot());
    }

    /** The case chose a {@code meta migrate} dialect: its config sets {@code migrate.dialect}. */
    private static boolean choseMigrateDialect(Path input) throws IOException {
        Path config = input.resolve(".metaobjects/config.json");
        if (!Files.isRegularFile(config)) return false;
        JsonObject root = JsonParser.parseString(Files.readString(config, StandardCharsets.UTF_8)).getAsJsonObject();
        return root.has("migrate") && root.getAsJsonObject("migrate").has("dialect");
    }

    private static Map<String, String> expectedOf(Path dir) throws IOException {
        Map<String, String> out = new TreeMap<>();
        if (!Files.isDirectory(dir)) return out;
        try (Stream<Path> s = Files.walk(dir)) {
            for (Path p : s.filter(Files::isRegularFile).toList()) {
                out.put(dir.relativize(p).toString().replace('\\', '/'), Files.readString(p, StandardCharsets.UTF_8));
            }
        }
        return out;
    }

    private static void assertJson(String what, String expected, Object actual) {
        assertEquals(what, JsonParser.parseString(expected), GSON.toJsonTree(actual));
    }

    private static List<String> cases() throws IOException {
        List<String> out = new ArrayList<>();
        try (Stream<Path> s = Files.list(corpus())) {
            s.filter(Files::isDirectory).map(p -> p.getFileName().toString()).sorted().forEach(out::add);
        }
        return out;
    }

    @Test
    public void everyCaseReproducesRowsDataAndBytes() throws IOException {
        List<String> names = cases();
        assertTrue("the corpus is not empty", !names.isEmpty());
        for (String name : names) {
            Path caseDir = corpus().resolve(name);
            Path input = caseDir.resolve("input");
            JsonObject view = viewOf(input, name);
            boolean migrate = choseMigrateDialect(input);
            Map<String, String> expected = expectedOf(caseDir.resolve("expected"));

            Map<String, String> actual = new TreeMap<>();
            // 1. rows, 2. page data
            List<Map<String, Object>> rows = DocsViewPages.requirementRows(view, null);
            if (!rows.isEmpty()) {
                assertJson(name + " rows/requirements.json", expected.get("rows/requirements.json"), rows);
                assertJson(name + " data/ledger.md.json", expected.get("data/ledger.md.json"), DocsViewPages.requirementsLedgerData(rows, true));
                assertJson(name + " data/requirements.toon.json", expected.get("data/requirements.toon.json"), DocsViewPages.requirementsToonData(rows));
                actual.put("rows/requirements.json", "");
                actual.put("data/ledger.md.json", "");
                actual.put("data/requirements.toon.json", "");
            }
            Map<String, Object> agentRequirements = DocsViewPages.agentRequirementsPageData(view, null, ledger -> "");
            if (agentRequirements != null) {
                // The ledger is the rendered embedded template; compare the data through the real renderer.
                Map<String, String> pages = DocsPagesEmitter.agentPages(view, migrate, DocsPagesEmitter.DEFAULT_AGENT_DIR, null, null, null);
                actual.put("data/agent-requirements.md.json", "");
                assertTrue(name + ": agent/requirements.md written", pages.containsKey("agent/requirements.md"));
            }
            Map<String, Object> schema = DocsViewPages.agentSchemaPageData(view, migrate, null);
            if (schema != null) {
                assertJson(name + " rows/schema.json", expected.get("rows/schema.json"), DocsViewPages.schemaRows(view));
                assertJson(name + " data/agent-schema.md.json", expected.get("data/agent-schema.md.json"), schema);
                actual.put("rows/schema.json", "");
                actual.put("data/agent-schema.md.json", "");
            }

            // 3. bytes
            Map<String, String> pages = new TreeMap<>();
            pages.putAll(DocsPagesEmitter.requirementsPages(view, "", null, null));
            pages.putAll(DocsPagesEmitter.agentPages(view, migrate, DocsPagesEmitter.DEFAULT_AGENT_DIR, null, null, null));
            actual.putAll(pages);

            // The agent requirements data carries the rendered ledger: check it against the pinned data too.
            if (agentRequirements != null) {
                Map<String, Object> real = DocsViewPages.agentRequirementsPageData(view, null,
                    ledger -> renderLedger(ledger));
                assertJson(name + " data/agent-requirements.md.json", expected.get("data/agent-requirements.md.json"), real);
            }

            // the SET of files is pinned too: a file one side writes and the other does not is drift
            assertEquals(name + ": file set", new TreeSet<>(expected.keySet()), new TreeSet<>(actual.keySet()));
            for (Map.Entry<String, String> page : pages.entrySet()) {
                assertEquals(name + ": " + page.getKey(), expected.get(page.getKey()), page.getValue());
            }
            Proof.proveFile(caseDir);
        }
    }

    private static String renderLedger(Map<String, Object> ledgerData) {
        return new com.metaobjects.render.Renderer().render(new com.metaobjects.render.RenderRequest(
            null, DocsViewPages.REQUIREMENTS_LEDGER_REF, ledgerData,
            com.metaobjects.docs.metamodel.MetamodelDocsEmitter.provider(null, DocsPageConformanceTest.class.getClassLoader()),
            com.metaobjects.render.Escapers.FORMAT_MARKDOWN, null, null));
    }
}
