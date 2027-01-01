package com.metaobjects.integration.api.generated;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.testsupport.Proof;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import java.util.stream.Stream;
import java.util.stream.StreamSupport;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * The {@code json-name-conformance/doors} cases (ADR-0079) through the generated Java code: each
 * door where a value or a word crosses between the model's names and the JSON names.
 * {@link JsonNameDoorsApi} is the program the cases run against.
 *
 * <p>{@code copied-generators-compile} runs beside the eject command, in the Maven plugin's
 * {@code EjectContractTest}.
 */
final class JsonNameDoorsTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final JsonNode CORPUS = read(JsonNameDoorsApi.DOORS.resolve("cases.json"));

    @TempDir
    private static Path tmp;

    /** One program per project setting the cases name; building one runs every generator. */
    private static final Map<String, JsonNameDoorsApi> BUILT = new HashMap<>();

    private static JsonNode read(Path file) {
        try {
            return MAPPER.readTree(Files.readString(file));
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    private static JsonNameDoorsApi api(String unknownFields) throws Exception {
        JsonNameDoorsApi api = BUILT.get(unknownFields);
        if (api == null) {
            api = new JsonNameDoorsApi(tmp.resolve("doors-" + unknownFields), CORPUS, unknownFields);
            BUILT.put(unknownFields, api);
        }
        return api;
    }

    @AfterAll
    static void close() throws Exception {
        for (JsonNameDoorsApi api : BUILT.values()) api.close();
        BUILT.clear();
    }

    static Stream<String> cases() {
        return elements(CORPUS.get("cases"))
            .filter(c -> !c.get("kind").asText().equals("copied-generators"))
            .map(c -> c.get("name").asText());
    }

    private static Stream<JsonNode> elements(JsonNode node) {
        return StreamSupport.stream(node.spliterator(), false);
    }

    private static List<String> texts(JsonNode node) {
        return elements(node).map(JsonNode::asText).toList();
    }

    @ParameterizedTest
    @MethodSource("cases")
    void everyDoorPutsTheRightNameThrough(String name) throws Exception {
        JsonNode c = elements(CORPUS.get("cases")).filter(n -> n.get("name").asText().equals(name)).findFirst().orElseThrow();
        JsonNameDoorsApi api = api(c.at("/settings/api/unknownFields").asText("reject"));
        switch (c.get("kind").asText()) {
            case "http" -> runHttp(api, c);
            case "parse" -> {
                for (JsonNode got : api.parse(c.get("template").asText(), c.get("text").asText())) assertEquals(c.get("value"), got);
            }
            case "output-format" -> {
                String text = api.promptFormat(c.get("template").asText());
                for (String part : texts(c.get("has"))) assertTrue(text.contains(part), text);
                for (String part : texts(c.get("hasNot"))) assertFalse(text.contains(part), text);
            }
            case "render" -> {
                for (String template : texts(c.get("templates"))) {
                    assertEquals(c.get("text").asText(), api.render(template, c.get("payload")), template);
                }
            }
            case "api-pages" -> runApiPages(api, c);
            case "security-tests" -> assertEquals(new TreeSet<>(texts(c.get("createBodyKeys"))),
                new TreeSet<>(api.securityTestCreateBodyKeys(c.get("object").asText())));
            default -> throw new IllegalStateException("no runner for a case of kind " + c.get("kind"));
        }
        Proof.proveCase("json-name-conformance/doors/cases#" + name);
    }

    @Test
    void everyRouteThatExistsIsCalledByACase() throws Exception {
        JsonNameDoorsApi api = api("reject");
        api.called.clear();
        for (JsonNode c : CORPUS.get("cases")) {
            if (!c.get("kind").asText().equals("http") || c.has("settings")) continue;
            api.reset();
            for (JsonNode request : c.get("requests")) {
                api.send(request.get("method").asText(), request.get("path").asText().replace("$next", ""), request.get("body"));
            }
        }
        List<String> uncalled = new ArrayList<>();
        for (JsonNameDoorsApi.Route route : api.routes()) {
            if (api.called.contains(route)) continue;
            // A verb the object refuses reads no body and answers no row: it has no door.
            String path = route.path().replaceAll("\\{[^}]+}", "1");
            if (api.send(route.method(), path, MAPPER.createObjectNode()).status() != 405) uncalled.add(route.toString());
        }
        assertEquals(List.of(), uncalled);
    }

    private static void runHttp(JsonNameDoorsApi api, JsonNode c) throws Exception {
        api.reset();
        String marker = "";
        for (JsonNode request : c.get("requests")) {
            String path = request.get("path").asText().replace("$next", URLEncoder.encode(marker, StandardCharsets.UTF_8));
            String where = c.get("name").asText() + ": " + request.get("method").asText() + " " + path;
            var response = api.send(request.get("method").asText(), path, request.get("body"));
            check(where, request, response.status(), response.body());
            if (request.path("keepNext").asBoolean()) marker = MAPPER.readTree(response.body()).get("next").asText();
            if (request.has("stored")) {
                JsonNode want = request.at("/stored/row");
                assertEquals(want, api.storedRow(request.at("/stored/object").asText(), want.get("id").asLong()), where + ": stored");
            }
            if (request.has("received")) {
                assertEquals(request.at("/received/input"),
                    api.received.get(request.at("/received/operation").asText()), where + ": received");
            }
        }
    }

    private static void check(String where, JsonNode request, int status, String text) throws Exception {
        assertEquals(request.get("status").asInt(), status, where + ": " + text);
        if (request.has("text")) assertEquals(lines(request.get("text").asText()), lines(text), where);
        for (String part : texts(request.path("textHas"))) assertTrue(text.contains(part), where + ": " + text);
        if (request.has("text") || request.has("textHas") || text.isEmpty()) return;

        JsonNode body = MAPPER.readTree(text);
        if (request.has("anyOrder")) {
            String key = request.get("anyOrder").asText();
            body = MAPPER.valueToTree(elements(body).sorted(Comparator.comparing(r -> r.get(key).asLong())).toList());
        }
        if (request.has("reply")) {
            JsonNode want = request.get("reply");
            assertEquals(want, asExpected(body, want, request.path("partial").asBoolean()), where);
        }
        for (var not : request.path("notReply").properties()) {
            assertNotEquals(not.getValue(), body.get(not.getKey()), where);
        }
        for (JsonNode row : body.isArray() ? body : MAPPER.createArrayNode().add(body)) {
            assertTrue(Collections.disjoint(keys(row), texts(request.path("absent"))), where + ": " + row);
        }
        for (int i = 0; i < request.path("absentPerRow").size(); i++) {
            assertTrue(Collections.disjoint(keys(body.get(i)), texts(request.get("absentPerRow").get(i))), where + ": " + body.get(i));
        }
        if (request.has("ids")) assertIds(where, request.get("ids"), body);
        if (request.has("envelope")) {
            JsonNode envelope = request.get("envelope");
            assertIds(where, envelope.get("ids"), body.get("rows"));
            if (envelope.has("total")) assertEquals(envelope.get("total"), body.get("total"), where);
        }
        if (request.has("paths")) {
            assertEquals("validation", body.path("error").asText(), where + ": " + text);
            List<JsonNode> paths = elements(body.get("issues")).map(issue -> issue.get("path")).toList();
            for (JsonNode path : request.get("paths")) assertTrue(paths.contains(path), where + ": " + text);
        }
    }

    private static String lines(String text) {
        return text.replace("\r\n", "\n");
    }

    private static List<String> keys(JsonNode row) {
        List<String> keys = new ArrayList<>();
        row.fieldNames().forEachRemaining(keys::add);
        return keys;
    }

    /** {@code want} is the JSON key of the id, then the ids in order. */
    private static void assertIds(String where, JsonNode want, JsonNode rows) {
        List<JsonNode> got = elements(rows).map(r -> r.path(want.get(0).asText())).toList();
        assertEquals(elements(want.get(1)).toList(), got, where);
    }

    /**
     * A null member may be written or left out, {@code $any} takes whatever is there, and a
     * partial case names only the members it is about.
     */
    private static JsonNode asExpected(JsonNode got, JsonNode want, boolean partial) {
        if (want != null && want.asText().equals("$any") && !got.isNull()) return want;
        if (got.isArray()) {
            var out = MAPPER.createArrayNode();
            for (int i = 0; i < got.size(); i++) out.add(asExpected(got.get(i), want == null ? null : want.get(i), partial));
            return out;
        }
        if (!got.isObject()) return got;
        var out = MAPPER.createObjectNode();
        for (var member : got.properties()) {
            JsonNode wanted = want == null ? null : want.get(member.getKey());
            if (member.getValue().isNull() || (partial && wanted == null)) continue;
            out.set(member.getKey(), asExpected(member.getValue(), wanted, partial));
        }
        return out;
    }

    /** Each renamed field has one line of the object's pages that holds both of its names. */
    private static void runApiPages(JsonNameDoorsApi api, JsonNode c) throws Exception {
        List<String> lines = api.apiPageLines(tmp.resolve("pages"), c.get("object").asText());
        for (JsonNode names : c.get("names")) {
            assertTrue(lines.stream().map(line -> List.of(line.split("`")))
                .anyMatch(words -> words.containsAll(texts(names))), names + " in no line of " + lines);
        }
    }
}
