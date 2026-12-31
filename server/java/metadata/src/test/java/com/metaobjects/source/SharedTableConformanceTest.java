package com.metaobjects.source;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collections;
import java.util.List;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;

/**
 * Cross-port corpus {@code fixtures/shared-table-conformance/}: when an entity that extends a
 * stored entity keeps its rows in the base's table.
 */
public class SharedTableConformanceTest extends SharedRegistryTestBase {

    private static final Path CORPUS =
        Path.of("..", "..", "..", "fixtures", "shared-table-conformance").toAbsolutePath().normalize();

    @Test
    public void theExtensionSharesTheTableWhenTheCorpusSaysSo() throws Exception {
        String orders = Files.readString(CORPUS.resolve("meta.orders.json"));
        List<JsonElement> cases = JsonParser.parseString(Files.readString(CORPUS.resolve("cases.json")))
            .getAsJsonObject().getAsJsonArray("cases").asList();
        assertFalse(cases.isEmpty());
        for (JsonElement e : cases) {
            JsonObject row = e.getAsJsonObject();
            String name = row.get("name").getAsString();
            String listing = "{\"metadata.root\": {\"package\": \"acme\", \"children\": [{\"object.entity\": {"
                + "\"name\": \"OrderListing\", \"extends\": \"Order\", \"children\": " + row.get("children") + "}}]}}";
            MetaDataLoader loader = createTestLoader("shared-table-" + name, Collections.emptyList());
            loader.load(List.of(
                new InMemoryStringSource(orders, "meta.orders.json"),
                new InMemoryStringSource(listing, "meta.listing.json")));
            MetaObject base = SharedTable.baseOf(loader.getMetaObjectByName("acme::OrderListing"));
            assertEquals(name, row.get("shares").getAsBoolean() ? "acme::Order" : null,
                base == null ? null : base.getName());
            Proof.proveCase("shared-table-conformance/cases#" + name);
        }
    }
}
