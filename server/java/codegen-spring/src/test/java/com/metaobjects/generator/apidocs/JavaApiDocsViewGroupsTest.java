package com.metaobjects.generator.apidocs;

import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/** View groups in Java api-docs (per-unit pages and AGENT-API.md). */
public class JavaApiDocsViewGroupsTest extends SharedRegistryTestBase {

    private static Path repoRoot() {
        Path p = Path.of("").toAbsolutePath();
        while (p != null) {
            if (Files.isDirectory(p.resolve("fixtures")) && Files.isDirectory(p.resolve("server"))) {
                return p;
            }
            p = p.getParent();
        }
        throw new IllegalStateException("repo root not found");
    }

    private static JavaApiModel buildFrom(String caseName, String fileName) throws IOException {
        Path file = repoRoot()
            .resolve("fixtures/docs-page-conformance/cases")
            .resolve(caseName)
            .resolve("input")
            .resolve(fileName);
        String content = Files.readString(file, StandardCharsets.UTF_8);
        MetaDataLoader loader = new MetaDataLoader(
            LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "java-apidocs-groups-" + caseName);
        loader.init();
        loader.load(List.of(new InMemoryStringSource(content, fileName)));
        assertTrue("load errors: " + loader.getErrors(), loader.getErrors().isEmpty());
        return new JavaApiModelBuilder().build(loader, "shop");
    }

    private static ApiUnit unit(JavaApiModel model, String node) {
        for (ApiUnit u : model.units()) {
            if (u.node().equals(node)) return u;
        }
        throw new AssertionError("no unit '" + node + "' in " + model.units());
    }

    @Test
    public void apiDocsListWrittenInheritedReplacedAndExtendedViewGroups() throws IOException {
        JavaApiModel model = buildFrom("schema-view-groups", "meta.shop.json");
        JavaApiDocsRenderer renderer = new JavaApiDocsRenderer();

        String orderPage = renderer.renderUnitPage(unit(model, "Order"), null);
        assertTrue(orderPage.contains("## View groups"));
        assertTrue(orderPage.contains("- `stamps` · views: `createdAt`, `updatedAt`"));
        assertTrue(orderPage.contains(
            "- `list` · views: `id`, `id.link`, `orderNumber`, `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)"));
        assertTrue(orderPage.contains(
            "- `create` · views: `id`, `orderNumber`, `customerId`, `email.entry`, `notes`, `secretToken` · accepts: `orderNumber`, `customerId`, `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)"));
        assertTrue(orderPage.contains(
            "- `update` · views: `orderNumber`, `email.entry`, `updatedAt` · accepts: `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)"));
        assertFalse(orderPage.contains("- `view` ·"));
        assertFalse(orderPage.contains("- `choice` ·"));

        String priorityPage = renderer.renderUnitPage(unit(model, "PriorityOrder"), null);
        assertTrue(priorityPage.contains(
            "- `update` · views: `email.entry`, `expediteCode` · accepts: `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)"));
        assertTrue(priorityPage.contains(
            "- `brief` · views: `id`, `id.link`, `orderNumber`, `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)"));

        String tagPage = renderer.renderUnitPage(unit(model, "Tag"), null);
        assertFalse(tagPage.contains("## View groups"));

        String agent = renderer.renderAgentApi(model);
        assertTrue(agent.contains("View groups:"));
        assertTrue(agent.contains(
            "- `update` · views: `orderNumber`, `email.entry`, `updatedAt` · accepts: `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)"));
        String tagSection = agent.substring(agent.indexOf("## Tag"));
        assertFalse(tagSection.contains("View groups:"));
    }

    @Test
    public void modelWithoutGroupsEmitsNoViewGroupsSection() throws IOException {
        JavaApiModel model = buildFrom("schema-model", "meta.fleet.json");
        JavaApiDocsRenderer renderer = new JavaApiDocsRenderer();
        for (ApiUnit u : model.units()) {
            assertFalse(renderer.renderUnitPage(u, null).contains("View groups"));
        }
        assertFalse(renderer.renderAgentApi(model).contains("View groups"));
    }
}
