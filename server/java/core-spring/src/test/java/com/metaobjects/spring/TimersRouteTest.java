package com.metaobjects.spring;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.timers.TimerRegistry;
import com.metaobjects.timers.TimersEndpoint;
import org.junit.Test;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.support.AnnotationConfigWebApplicationContext;
import org.springframework.web.servlet.config.annotation.EnableWebMvc;
import org.springframework.web.servlet.function.RouterFunction;
import org.springframework.web.servlet.function.ServerResponse;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

/**
 * Spring Web MVC {@link TimersRoute} HTTP tests over real {@link MockMvc} + {@code DispatcherServlet}:
 * <ul>
 *   <li>Runs every shared case in {@code fixtures/timers-endpoint-conformance/cases.json} over HTTP.</li>
 *   <li>Proves unset/empty key leaves {@code /timers} unregistered and wrong/missing key returns the
 *       exact same 404 (status, content type, body) as an unknown address.</li>
 *   <li>Proves {@code Cache-Control: no-store}, UTF-8 text encoding, JSON via {@code Accept}, and non-resetting reads.</li>
 * </ul>
 */
public class TimersRouteTest {

    private static Path findFixture() {
        for (Path p = Path.of("").toAbsolutePath(); p != null; p = p.getParent()) {
            Path f = p.resolve("fixtures/timers-endpoint-conformance/cases.json");
            if (Files.isRegularFile(f)) return f;
        }
        throw new IllegalStateException("could not locate fixtures/timers-endpoint-conformance/cases.json");
    }

    @Configuration
    @EnableWebMvc
    static class WebConfig {
        static RouterFunction<ServerResponse> currentRoute;

        @Bean
        RouterFunction<ServerResponse> timersRouter() {
            return currentRoute;
        }
    }

    private static MockMvc buildMvc(RouterFunction<ServerResponse> route) {
        WebConfig.currentRoute = route;
        AnnotationConfigWebApplicationContext ctx = new AnnotationConfigWebApplicationContext();
        ctx.setServletContext(new org.springframework.mock.web.MockServletContext());
        ctx.register(WebConfig.class);
        ctx.refresh();
        return MockMvcBuilders.webAppContextSetup(ctx).build();
    }

    @Test
    public void springRouteMatchesSharedFixtureAndUnknownAddress404Parity() throws Exception {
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
        TimersEndpoint.Options opts = new TimersEndpoint.Options(reg, known, copyId, () -> nowMs);

        MockMvc mvc = buildMvc(TimersRoute.route(keyEnv, "", Map.of(keyEnv, key)::get, opts));
        MockMvc unsetMvc = buildMvc(TimersRoute.route(keyEnv, "", k -> null, opts));
        MockMvc emptyMvc = buildMvc(TimersRoute.route(keyEnv, "", k -> "", opts));

        // Baseline unknown-address 404
        MvcResult unknown = mvc.perform(get("/does-not-exist")).andReturn();
        assertEquals(404, unknown.getResponse().getStatus());

        // Empty env var leaves /timers unregistered (same 404 as unknown address)
        MvcResult emptyRes = emptyMvc.perform(get("/timers").header("Authorization", "Bearer " + key)).andReturn();
        assertEquals(unknown.getResponse().getStatus(), emptyRes.getResponse().getStatus());
        assertEquals(unknown.getResponse().getContentType(), emptyRes.getResponse().getContentType());
        assertEquals(unknown.getResponse().getContentAsString(StandardCharsets.UTF_8),
            emptyRes.getResponse().getContentAsString(StandardCharsets.UTF_8));

        // Run every shared fixture case through Spring MockMvc
        for (JsonElement el : fixture.getAsJsonArray("cases")) {
            JsonObject c = el.getAsJsonObject();
            String name = c.get("name").getAsString();
            String query = c.get("query").getAsString();
            boolean unset = c.has("unsetKey") && c.get("unsetKey").getAsBoolean();
            JsonObject expect = c.getAsJsonObject("expect");

            String uri = query.isEmpty() ? "/timers" : "/timers?" + query;
            MockHttpServletRequestBuilder req = get(uri);
            if (!c.get("authorization").isJsonNull()) {
                req.header("Authorization", c.get("authorization").getAsString());
            }
            if (!c.get("accept").isJsonNull()) {
                req.header("Accept", c.get("accept").getAsString());
            }

            MvcResult res = (unset ? unsetMvc : mvc).perform(req).andReturn();
            int expectedStatus = expect.get("status").getAsInt();
            assertEquals(name + " status", expectedStatus, res.getResponse().getStatus());

            if (expectedStatus == 404) {
                assertEquals(name + " 404 contentType parity",
                    unknown.getResponse().getContentType(), res.getResponse().getContentType());
                assertEquals(name + " 404 body parity",
                    unknown.getResponse().getContentAsString(StandardCharsets.UTF_8),
                    res.getResponse().getContentAsString(StandardCharsets.UTF_8));
                Proof.proveCase("timers-endpoint-conformance/cases#" + name);
                continue;
            }

            assertEquals(name + " cache-control", "no-store", res.getResponse().getHeader("Cache-Control"));
            String body = res.getResponse().getContentAsString(StandardCharsets.UTF_8);

            if (expect.has("contentType")) {
                String expectedCt = expect.get("contentType").getAsString().replace(" ", "").toLowerCase();
                String actualCt = String.valueOf(res.getResponse().getContentType()).replace(" ", "").toLowerCase();
                assertEquals(name + " contentType", expectedCt, actualCt);
            }
            if (expect.has("text")) {
                assertEquals(name + " text", expect.get("text").getAsString(), body);
            }
            if (expect.has("json")) {
                assertJsonRows(name, expect.getAsJsonArray("json"), JsonParser.parseString(body).getAsJsonArray());
            }
            if (expect.has("envelope")) {
                JsonObject expectedEnv = expect.getAsJsonObject("envelope");
                JsonObject actualEnv = JsonParser.parseString(body).getAsJsonObject();
                assertEquals(name + " envelope keys", java.util.Set.of("startedAt", "copyId", "rows"), actualEnv.keySet());
                assertEquals(name + ".startedAt", expectedEnv.get("startedAt").getAsString(), actualEnv.get("startedAt").getAsString());
                assertEquals(name + ".copyId", expectedEnv.get("copyId").getAsString(), actualEnv.get("copyId").getAsString());
                assertJsonRows(name, expectedEnv.getAsJsonArray("rows"), actualEnv.getAsJsonArray("rows"));
            }
            if (expect.has("error")) {
                assertEquals(name + " error", expect.getAsJsonObject("error"), JsonParser.parseString(body).getAsJsonObject());
            }
            Proof.proveCase("timers-endpoint-conformance/cases#" + name);
        }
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
