package com.metaobjects.loader;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.MetaDataException;
import com.metaobjects.registry.ObjectClassRegistry;
import com.metaobjects.source.JsonSource;
import org.junit.After;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/**
 * A {@code view.*} child directly under {@code group.views} is refused with
 * {@code ERR_CHILD_NOT_ALLOWED} in both default (non-strict) and strict loads, naming
 * the view, group and object and telling the author to declare the view under its field
 * and name it in {@code @views}. A view declared under its field keeps working in both modes.
 */
public class GroupViewChildNotAllowedTest {

    private static final String VALID_VIEW_UNDER_FIELD =
        "{ \"metadata.root\": { \"package\": \"demo\", \"children\": ["
        + "  { \"object.entity\": { \"name\": \"Order\", \"children\": ["
        + "    { \"field.long\": { \"name\": \"id\" } },"
        + "    { \"identity.primary\": { \"name\": \"pk\", \"@fields\": [\"id\"], \"@generation\": \"increment\" } },"
        + "    { \"field.string\": { \"name\": \"code\", \"children\": [{ \"view.text\": { \"name\": \"summary\" } }] } },"
        + "    { \"group.views\": { \"name\": \"list\", \"@views\": [\"code.summary\"] } }"
        + "  ] } }"
        + "] } }";

    @After
    public void reset() {
        ObjectClassRegistry.resetGlobal();
    }

    private static Path fixture() {
        Path dir = Paths.get("").toAbsolutePath();
        while (dir != null) {
            Path candidate = dir.resolve("fixtures/conformance/error-group-view-child-not-allowed");
            if (Files.isDirectory(candidate)) return candidate;
            dir = dir.getParent();
        }
        throw new AssertionError("fixtures/conformance/error-group-view-child-not-allowed not found");
    }

    private static JsonObject expectedDoc(Path fixture) throws IOException {
        return JsonParser.parseString(
            Files.readString(fixture.resolve("expected-errors.json"), StandardCharsets.UTF_8)).getAsJsonObject();
    }

    private static List<MetaDataException> load(Path fixture, boolean strict) throws IOException {
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, strict),
            MetaDataLoader.SUBTYPE_MANUAL, "demo");
        loader.init();
        List<MetaDataSource> sources = new ArrayList<>();
        try (Stream<Path> files = Files.list(fixture.resolve("input"))) {
            for (Path f : files.filter(p -> p.toString().endsWith(".json")).sorted().toList()) {
                sources.add(new InMemoryStringSource(Files.readString(f, StandardCharsets.UTF_8), f.getFileName().toString()));
            }
        }
        List<MetaDataException> seen = new ArrayList<>();
        MetaDataException thrown = null;
        try {
            loader.load(sources);
        } catch (MetaDataException e) {
            thrown = e;
        }
        seen.addAll(loader.getErrors());
        if (thrown != null) seen.add(thrown);
        return seen;
    }

    private static void assertFixture(boolean strict) throws IOException {
        Path fixture = fixture();
        JsonObject doc = expectedDoc(fixture);
        List<String> expected = new ArrayList<>();
        List<String> needles = new ArrayList<>();
        for (JsonElement e : doc.getAsJsonArray("errors")) {
            JsonObject err = e.getAsJsonObject();
            expected.add(err.get("code").getAsString() + " " + err.getAsJsonObject("source").get("jsonPath").getAsString());
            for (JsonElement n : err.getAsJsonArray("messageIncludes")) {
                needles.add(n.getAsString());
            }
        }

        List<MetaDataException> actualExceptions = load(fixture, strict);
        List<String> actual = new ArrayList<>();
        for (MetaDataException e : actualExceptions) {
            String code = e.getCode().map(Enum::name).orElse("ERR_UNKNOWN");
            String path = e.getEnvelope().filter(JsonSource.class::isInstance)
                .map(s -> ((JsonSource) s).jsonPath()).orElse("");
            actual.add(code + " " + path);
        }
        assertEquals(expected, actual);
        String msg = actualExceptions.get(0).getMessage();
        for (String needle : needles) {
            assertTrue("expected '" + needle + "' in message: " + msg, msg != null && msg.contains(needle));
        }
    }

    @Test
    public void defaultLoadRefusesViewUnderGroupViews() throws IOException {
        assertFixture(false);
    }

    @Test
    public void strictLoadRefusesViewUnderGroupViews() throws IOException {
        assertFixture(true);
    }

    @Test
    public void viewUnderFieldStillLoadsInBothModes() {
        for (boolean strict : new boolean[]{false, true}) {
            MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, strict),
                MetaDataLoader.SUBTYPE_MANUAL, "demo-valid");
            loader.init();
            loader.load(List.of(new InMemoryStringSource(VALID_VIEW_UNDER_FIELD, "valid.json")));
            assertTrue("expected no errors (strict=" + strict + "), got: " + loader.getErrors(),
                loader.getErrors().isEmpty());
        }
    }
}
