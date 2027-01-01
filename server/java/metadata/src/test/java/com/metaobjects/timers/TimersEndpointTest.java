package com.metaobjects.timers;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * Conformance and unit tests for {@link TimersEndpoint}: runs every shared case from
 * {@code fixtures/timers-endpoint-conformance/cases.json} (shared with TypeScript), plus
 * default top-50 cap, midnight clock wraparound, non-resetting reads, and key-guard safety.
 */
public class TimersEndpointTest {

    private static Path findFixture() {
        for (Path p = Path.of("").toAbsolutePath(); p != null; p = p.getParent()) {
            Path f = p.resolve("fixtures/timers-endpoint-conformance/cases.json");
            if (Files.isRegularFile(f)) return f;
        }
        throw new IllegalStateException("could not locate fixtures/timers-endpoint-conformance/cases.json");
    }

    @Test
    public void matchesEverySharedFixtureCase() throws Exception {
        JsonObject fixture = JsonParser.parseString(Files.readString(findFixture(), StandardCharsets.UTF_8)).getAsJsonObject();
        long startedAt = Instant.parse(fixture.get("startedAt").getAsString()).toEpochMilli();
        long nowMs = Instant.parse(fixture.get("now").getAsString()).toEpochMilli();
        String copyId = fixture.get("copyId").getAsString();
        String keyEnv = fixture.get("keyEnv").getAsString();
        String key = fixture.get("key").getAsString();

        TimerRegistry reg = new TimerRegistry(TimerRegistry.MAX_TIMER_NAMES, () -> startedAt);
        for (JsonElement el : fixture.getAsJsonArray("recorded")) {
            JsonObject r = el.getAsJsonObject();
            reg.recordAt(r.get("name").getAsString(), r.get("kind").getAsString(),
                r.get("durationMs").getAsDouble(), r.get("failed").getAsBoolean(),
                Instant.parse(r.get("at").getAsString()).toEpochMilli());
        }
        List<TimersEndpoint.KnownTimer> known = new ArrayList<>();
        for (JsonElement el : fixture.getAsJsonArray("known")) {
            JsonObject k = el.getAsJsonObject();
            known.add(new TimersEndpoint.KnownTimer(k.get("name").getAsString(), k.get("kind").getAsString()));
        }

        TimersEndpoint.Guard guard = TimersEndpoint.createGuard(keyEnv, Map.of(keyEnv, key)::get);
        TimersEndpoint.Guard unsetGuard = TimersEndpoint.createGuard(keyEnv, k -> null);
        TimersEndpoint.Options opts = new TimersEndpoint.Options(reg, known, copyId, () -> nowMs);

        for (JsonElement el : fixture.getAsJsonArray("cases")) {
            JsonObject c = el.getAsJsonObject();
            String name = c.get("name").getAsString();
            String query = c.get("query").getAsString();
            String accept = c.get("accept").isJsonNull() ? null : c.get("accept").getAsString();
            List<String> auth = c.get("authorization").isJsonNull() ? List.of() : List.of(c.get("authorization").getAsString());
            boolean unset = c.has("unsetKey") && c.get("unsetKey").getAsBoolean();
            JsonObject expect = c.getAsJsonObject("expect");

            TimersEndpoint.Outcome out = TimersEndpoint.evaluate(unset ? unsetGuard : guard, auth, query, accept, opts);
            assertEquals(name + " status", expect.get("status").getAsInt(), out.status());
            if (expect.has("contentType")) {
                assertEquals(name + " contentType", expect.get("contentType").getAsString(), out.contentType());
            }
            if (expect.has("text")) {
                assertEquals(name + " text", expect.get("text").getAsString(), out.body());
            }
            if (expect.has("json")) {
                assertJsonRows(name, expect.getAsJsonArray("json"), JsonParser.parseString(out.body()).getAsJsonArray());
            }
            if (expect.has("envelope")) {
                JsonObject expectedEnv = expect.getAsJsonObject("envelope");
                JsonObject actualEnv = JsonParser.parseString(out.body()).getAsJsonObject();
                assertEquals(name + " envelope keys", java.util.Set.of("startedAt", "copyId", "rows"), actualEnv.keySet());
                assertEquals(name + ".startedAt", expectedEnv.get("startedAt").getAsString(), actualEnv.get("startedAt").getAsString());
                assertEquals(name + ".copyId", expectedEnv.get("copyId").getAsString(), actualEnv.get("copyId").getAsString());
                assertJsonRows(name, expectedEnv.getAsJsonArray("rows"), actualEnv.getAsJsonArray("rows"));
            }
            if (expect.has("error")) {
                assertEquals(name + " error", expect.getAsJsonObject("error"), JsonParser.parseString(out.body()).getAsJsonObject());
            }
            Proof.proveCase("timers-endpoint-conformance/cases#" + name);
        }
        // Reading never resets counters
        assertEquals(10L, reg.snapshot().stream()
            .filter(r -> "acme::parcels::ShipmentView".equals(r.name())).findFirst().orElseThrow().calls());
    }

    @Test
    public void defaultTop50MidnightWraparoundAndGuardNeverExposesSecret() {
        TimerRegistry reg = new TimerRegistry();
        for (int i = 1; i <= 60; i++) {
            reg.record(String.format("acme::mod::Op%02d", i), "run", i * 10.0, false);
        }
        TimersEndpoint.ParseResult def = TimersEndpoint.parseQuery("", System.currentTimeMillis());
        assertTrue(def.ok());
        TimersEndpoint.QueryResult qr = TimersEndpoint.query(def.question(),
            new TimersEndpoint.Options(reg, List.of(new TimersEndpoint.KnownTimer("acme::mod::Unused", "list")), "7c1e", System::currentTimeMillis));
        assertEquals(TimersEndpoint.DEFAULT_TOP, qr.rows().size());
        assertEquals("acme::mod::Op60", qr.rows().get(0).name());
        assertEquals("acme::mod::Op11", qr.rows().get(49).name());
        assertTrue(qr.rows().stream().noneMatch(r -> r.calls() == 0));

        // Midnight wraparound for HH:MM
        long fixedNow = Instant.parse("2026-12-27T00:05:00Z").toEpochMilli();
        TimersEndpoint.ParseResult clock = TimersEndpoint.parseQuery("changedSince=23:55", fixedNow);
        assertTrue(clock.ok());
        assertEquals(Long.valueOf(Instant.parse("2026-12-26T23:55:00Z").toEpochMilli()), clock.question().changedSinceMs());

        // Guard: unset/empty disabled, rejects multiple auth headers, never prints secret
        String secret = "super-secret-value-99";
        assertFalse(TimersEndpoint.createGuard("TIMERS_KEY", k -> null).enabled());
        assertFalse(TimersEndpoint.createGuard("TIMERS_KEY", k -> "").enabled());
        TimersEndpoint.Guard guard = TimersEndpoint.createGuard("TIMERS_KEY", Map.of("TIMERS_KEY", secret)::get);
        assertTrue(guard.enabled());
        assertTrue(guard.verifyKey(secret));
        assertFalse(guard.verifyKey("wrong"));
        assertFalse(guard.verifyKey(secret + "x"));
        assertFalse(guard.verifyHeaders(List.of("Bearer " + secret, "Bearer " + secret)));
        assertFalse(guard.toString().contains(secret));

        // Envelope formats startedAt to the second (floors ms) and negotiates ties
        long startWithMs = Instant.parse("2026-12-27T12:04:37.987Z").toEpochMilli();
        TimerRegistry msReg = new TimerRegistry(TimerRegistry.MAX_TIMER_NAMES, () -> startWithMs);
        TimersEndpoint.QueryResult msQr = TimersEndpoint.query(def.question(),
            new TimersEndpoint.Options(msReg, List.of(), "7c1e", () -> startWithMs));
        JsonObject envObj = JsonParser.parseString(TimersEndpoint.formatEnvelope(msQr)).getAsJsonObject();
        assertEquals("2026-12-27T12:04:37Z", envObj.get("startedAt").getAsString());
        assertEquals("7c1e", envObj.get("copyId").getAsString());
        assertEquals(0, envObj.getAsJsonArray("rows").size());

        assertEquals(TimersEndpoint.ResponseFormat.ENVELOPE,
            TimersEndpoint.negotiateFormat("application/vnd.metaobjects.timers+json, application/json"));
        assertEquals(TimersEndpoint.ResponseFormat.ENVELOPE,
            TimersEndpoint.negotiateFormat("application/vnd.metaobjects.timers+json, text/plain"));
        assertEquals(TimersEndpoint.ResponseFormat.JSON,
            TimersEndpoint.negotiateFormat("application/vnd.metaobjects.timers+json;q=0, application/json;q=0.5"));
    }

    private static void assertJsonRows(String name, JsonArray expectedRows, JsonArray actualRows) {
        assertEquals(name + " json length", expectedRows.size(), actualRows.size());
        for (int i = 0; i < expectedRows.size(); i++) {
            JsonObject e = expectedRows.get(i).getAsJsonObject();
            JsonObject a = actualRows.get(i).getAsJsonObject();
            assertEquals(name + "[" + i + "].name", e.get("name").getAsString(), a.get("name").getAsString());
            assertEquals(name + "[" + i + "].kind", e.get("kind").getAsString(), a.get("kind").getAsString());
            assertEquals(name + "[" + i + "].calls", e.get("calls").getAsLong(), a.get("calls").getAsLong());
            assertEquals(name + "[" + i + "].failed", e.get("failed").getAsLong(), a.get("failed").getAsLong());
            assertEquals(name + "[" + i + "].totalMs", e.get("totalMs").getAsDouble(), a.get("totalMs").getAsDouble(), 1e-6);
            assertEquals(name + "[" + i + "].maxMs", e.get("maxMs").getAsDouble(), a.get("maxMs").getAsDouble(), 1e-6);
            double e50 = e.get("p50Ms").getAsDouble();
            double e95 = e.get("p95Ms").getAsDouble();
            assertTrue(name + "[" + i + "].p50Ms", Math.abs(a.get("p50Ms").getAsDouble() - e50) / Math.max(1.0, e50) < 0.09);
            assertTrue(name + "[" + i + "].p95Ms", Math.abs(a.get("p95Ms").getAsDouble() - e95) / Math.max(1.0, e95) < 0.09);
        }
    }
}
