package com.metaobjects.mojo;

import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.Test;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;

/** The shared end-of-turn check cases every port runs ({@code fixtures/agent-check-conformance/}). */
public class AgentCheckConformanceTest {

    private static final Path DIR = Path.of("../../../fixtures/agent-check-conformance");

    private static JsonObject read(String file) throws IOException {
        return JsonParser.parseString(Files.readString(DIR.resolve(file))).getAsJsonObject();
    }

    private static String text(JsonElement e) {
        return e == null || e.isJsonNull() ? null : e.getAsString();
    }

    @Test
    public void settingsCases() throws Exception {
        JsonObject fixture = read("settings.json");
        String command = text(fixture.get("command"));
        String marker = text(fixture.get("marker"));
        int cases = 0;
        for (JsonElement element : fixture.getAsJsonArray("cases")) {
            JsonObject c = element.getAsJsonObject();
            String name = text(c.get("name"));
            String to = text(c.get("to"));
            assertNotEquals(name, "keep", to);
            AgentCheck.Edit edit = AgentCheck.editSettings(text(c.get("before")), "on".equals(to), command, marker);
            JsonElement expect = c.get("expect");
            if (expect.isJsonObject()) {
                assertEquals(name, text(expect.getAsJsonObject().get("write")), edit.write());
            } else {
                assertEquals(name, "refused".equals(text(expect)) ? AgentCheck.Edit.REFUSED : AgentCheck.Edit.UNCHANGED, edit);
            }
            cases++;
            Proof.proveCase("agent-check-conformance/settings#" + name);
        }
        assertEquals(fixture.getAsJsonArray("cases").size(), cases);
    }

    @Test
    public void decisionCases() throws Exception {
        JsonObject fixture = read("decisions.json");
        Gson gson = new Gson();
        AgentCheck.Commands commands = gson.fromJson(fixture.get("commands"), AgentCheck.Commands.class);
        for (JsonElement element : fixture.getAsJsonArray("cases")) {
            JsonObject c = element.getAsJsonObject();
            String name = text(c.get("name"));
            AgentCheck.State state = gson.fromJson(c.get("state"), AgentCheck.State.class);
            AgentCheck.Now now = gson.fromJson(c.get("now"), AgentCheck.Now.class);
            if (c.get("verdict").isJsonNull()) {
                assertEquals(name, false, AgentCheck.needsCheck(state, now));
                Proof.proveCase("agent-check-conformance/decisions#" + name);
                continue;
            }
            assertEquals(name, true, AgentCheck.needsCheck(state, now));
            JsonObject v = c.getAsJsonObject("verdict");
            AgentCheck.Verdict verdict = new AgentCheck.Verdict(
                    AgentCheck.Kind.valueOf(text(v.get("kind")).toUpperCase().replace('-', '_')), text(v.get("text")));
            AgentCheck.Result result = AgentCheck.decide(state, now, verdict, commands);
            JsonObject expect = c.getAsJsonObject("expect");
            assertEquals(name, expect.get("state"), gson.toJsonTree(result.state()));
            JsonElement output = expect.get("output");
            assertEquals(name, output.isJsonNull() ? null : output, result.output() == null ? null : gson.toJsonTree(result.output()));
            Proof.proveCase("agent-check-conformance/decisions#" + name);
        }
    }

    @Test
    public void longTextIsCutAndARefusalIsOneLine() {
        assertEquals(6000 + "\n... (more; run the command to see it all)".length(), AgentCheck.cutText("x".repeat(7000)).length());
        assertEquals("a: b", AgentCheck.oneLine("a:\n  b\nc"));
    }
}
