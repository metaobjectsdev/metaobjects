package com.metaobjects.screens;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.ErrorCode;
import com.metaobjects.MetaData;
import com.metaobjects.MetaDataException;
import com.metaobjects.MetaRoot;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.attr.StringAttribute;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.MetaDataSource;
import com.metaobjects.registry.MetaDataRegistry;
import com.metaobjects.registry.MetaDataTypeProvider;
import org.junit.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class PlacesTest {

    private static Path findRepoRoot() {
        Path p = Path.of("").toAbsolutePath();
        while (p != null) {
            if (Files.isDirectory(p.resolve("fixtures/screen-map-conformance"))) return p;
            p = p.getParent();
        }
        throw new IllegalStateException("Could not locate repo root");
    }

    private static MetaDataLoader loadSource(String content, MetaDataSource.MetaDataFormat format,
                                             List<MetaDataTypeProvider> extraProviders) {
        LoaderOptions opts = LoaderOptions.create(false, false, true);
        if (!extraProviders.isEmpty()) opts.setProviders(extraProviders);
        MetaDataLoader loader = new MetaDataLoader(opts, MetaDataLoader.SUBTYPE_MANUAL, "places-test");
        loader.init();
        loader.load(List.of(new InMemoryStringSource(content,
                format == MetaDataSource.MetaDataFormat.YAML ? "model.yaml" : "model.json", format)));
        return loader;
    }

    private static String nullableStr(JsonObject o, String key) {
        JsonElement el = o.get(key);
        return (el == null || el.isJsonNull()) ? null : el.getAsString();
    }

    @Test
    public void sharedScreenMapConformanceFixtureMatchesExpected() throws Exception {
        Path dir = findRepoRoot().resolve("fixtures/screen-map-conformance");
        String modelJson = Files.readString(dir.resolve("model.json"));
        JsonObject expectedObj = JsonParser.parseString(Files.readString(dir.resolve("expected.json"))).getAsJsonObject();

        List<ScreenPlace> expectedPlaces = new ArrayList<>();
        JsonArray placesArr = expectedObj.getAsJsonArray("places");
        for (JsonElement el : placesArr) {
            JsonObject p = el.getAsJsonObject();
            expectedPlaces.add(new ScreenPlace(
                    p.get("name").getAsString(),
                    p.get("kind").getAsString(),
                    nullableStr(p, "title"),
                    nullableStr(p, "parent"),
                    nullableStr(p, "object"),
                    nullableStr(p, "group")));
        }

        List<ScreenArrow> expectedArrows = new ArrayList<>();
        JsonArray arrowsArr = expectedObj.getAsJsonArray("arrows");
        for (JsonElement el : arrowsArr) {
            JsonObject a = el.getAsJsonObject();
            expectedArrows.add(new ScreenArrow(
                    a.get("from").getAsString(),
                    a.get("to").getAsString(),
                    a.get("kind").getAsString()));
        }

        MetaDataLoader loader = loadSource(modelJson, MetaDataSource.MetaDataFormat.JSON, List.of());
        assertEquals(List.of(), loader.getErrors());
        ScreenMap actual = ScreenMaps.screenMap(loader.getRoot());
        assertEquals(expectedPlaces, actual.places());
        assertEquals(expectedArrows, actual.arrows());
        Proof.proveCase("screen-map-conformance/expected");
    }

    @Test
    public void errPlaceUnresolvedMatchesCodesAndMessages() {
        String yaml = """
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Base
        abstract: true
        children:
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
    - object.entity:
        name: NoStore
        children:
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
    - object.entity:
        name: Order
        extends: Base
        children:
          - source.rdb: { table: orders }
          - field.string:
              name: code
              children:
                - view.hotlink: { name: bad, opens: missingLink }
          - group: { name: stamps, views: [id] }
    - object.projection:
        name: OrderSummary
        children:
          - source.rdb: { kind: view, view: v_orders }
          - field.long: { name: id, extends: Order.id }
          - identity.primary: { name: pk, extends: Order.pk }
    - place:
        name: today
        opens: [nowhere, Base.list, NoStore.list, OrderSummary.update, Order.stamps]
""";
        List<MetaDataException> errs = new ArrayList<>();
        LoaderOptions opts = LoaderOptions.create(false, false, true);
        MetaDataLoader loader = new MetaDataLoader(opts, MetaDataLoader.SUBTYPE_MANUAL, "places-err-test");
        loader.init();
        MetaDataException thrown = null;
        try {
            loader.load(List.of(new InMemoryStringSource(yaml, "model.yaml", MetaDataSource.MetaDataFormat.YAML)));
        } catch (MetaDataException last) {
            thrown = last;
        }
        errs.addAll(loader.getErrors());
        if (thrown != null && !errs.contains(thrown)) {
            errs.add(thrown);
        }
        assertEquals(6, errs.size());
        for (MetaDataException e : errs) {
            assertEquals(ErrorCode.ERR_PLACE_UNRESOLVED, e.getCode().orElse(null));
        }
        assertEquals("place \"today\" opens \"nowhere\", which does not resolve to any place", errs.get(0).getMessage());
        assertEquals("place \"today\" opens \"Base.list\", which does not resolve — \"Base\" is abstract and has no places", errs.get(1).getMessage());
        assertEquals("place \"today\" opens \"NoStore.list\", which does not resolve — \"NoStore\" has no store and has no places", errs.get(2).getMessage());
        assertEquals("place \"today\" opens \"OrderSummary.update\", which does not resolve — \"OrderSummary\" has no place \"update\"", errs.get(3).getMessage());
        assertEquals("place \"today\" opens \"Order.stamps\", which does not resolve — \"Order\" has no place \"stamps\"", errs.get(4).getMessage());
        assertEquals("view \"code.bad\" on \"Order\" opens \"missingLink\", which does not resolve to any place", errs.get(5).getMessage());
    }

    @Test
    public void groupPlaceEntryObjectMemberWinsOverWrittenPlace() {
        MetaDataLoader loader = loadSource("""
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Order
        children:
          - source.rdb: { table: orders }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.string: summary
          - group: { name: list, views: [id, summary, importOrders] }
    - place: { name: summary, opens: [Order.list] }
    - place: { name: importOrders, opens: [Order.list] }
""", MetaDataSource.MetaDataFormat.YAML, List.of());
        assertEquals(List.of(), loader.getErrors());
        ScreenMap map = ScreenMaps.screenMap(loader.getRoot());
        assertFalse(map.arrows().stream().anyMatch(a -> "Order.list".equals(a.from()) && "summary".equals(a.to())));
        assertTrue(map.arrows().stream().anyMatch(a -> "Order.list".equals(a.from()) && "importOrders".equals(a.to()) && "written".equals(a.kind())));
    }

    @SuppressWarnings("serial")
    public static final class AppOwnPageNode extends MetaData {
        public AppOwnPageNode(String subType, String name) {
            super("page", subType, name);
        }
    }

    @Test
    public void appOwnPageVocabularyLoadsUntouchedBesidePlacePage() {
        MetaDataTypeProvider appProvider = new MetaDataTypeProvider() {
            @Override
            public void registerTypes(MetaDataRegistry registry) {
                registry.registerType(AppOwnPageNode.class, d -> {
                    d.type("page").subType("summary")
                        .description("App-owned board page.")
                        .optionalChild(MetaAttribute.TYPE_ATTR, "*", "*");
                    d.optionalAttribute("layout", StringAttribute.SUBTYPE_STRING);
                });
                registry.extendStructuralChild(MetaRoot.TYPE_METADATA, MetaRoot.SUBTYPE_ROOT, "page", "*");
            }
            @Override public String getProviderId() { return "test-app-own-page"; }
            @Override public String[] getDependencies() { return new String[]{"core-types"}; }
            @Override public String getDescription() { return "Test-only app page.* provider"; }
        };

        MetaDataLoader loader = loadSource("""
metadata.root:
  package: app
  children:
    - page.summary: { name: board, layout: grid }
    - place: { name: board, title: Today board }
""", MetaDataSource.MetaDataFormat.YAML, List.of(appProvider));
        assertEquals(List.of(), loader.getErrors());
        long pages = loader.getRoot().getChildren(MetaData.class, false).stream().filter(c -> "page".equals(c.getType())).count();
        long places = loader.getRoot().getChildren(MetaData.class, false).stream().filter(c -> "place".equals(c.getType())).count();
        assertEquals(1, pages);
        assertEquals(1, places);
    }
}
