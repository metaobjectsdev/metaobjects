package com.metaobjects.manager.db.ai;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.loader.FileSource;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.value.ValueObject;
import com.metaobjects.registry.MetaDataLoaderRegistry;
import com.metaobjects.registry.ServiceRegistryFactory;
import com.metaobjects.testsupport.Proof;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Date;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/**
 * Shared conformance gate for AI LLM-call cost recording ({@code costMicros} + {@code costMinor})
 * ({@code fixtures/ai-cost-conformance/cases.json}).
 */
public class AiCostConformanceTest {

    private static MetaDataLoader loader;
    private static MetaObject llmCallMo;

    private static Path repoFile(String rel) {
        Path cur = Paths.get("").toAbsolutePath();
        while (cur != null) {
            Path candidate = cur.resolve(rel);
            if (Files.exists(candidate)) return candidate;
            cur = cur.getParent();
        }
        throw new IllegalStateException("Could not locate " + rel);
    }

    @BeforeClass
    public static void setup() {
        loader = new MetaDataLoader("ai-cost-conformance");
        loader.load(List.of(
            new FileSource(repoFile("library/ai/model.yaml")),
            new FileSource(repoFile("library/ai/db.yaml"))
        ));
        assertTrue("shipped library/ai failed to load: " + loader.getErrors(), loader.getErrors().isEmpty());
        for (MetaObject mo : loader.getRoot().getChildren(MetaObject.class, true)) {
            if ("metaobjects::ai::LlmCall".equals(mo.getName())) {
                llmCallMo = mo;
                break;
            }
        }
        assertNotNull("concrete LlmCall not found in library/ai", llmCallMo);
    }

    @AfterClass
    public static void teardown() {
        if (loader != null) loader.destroy();
    }

    private static Long nullableLong(JsonObject obj, String key) {
        JsonElement el = obj.get(key);
        return (el == null || el.isJsonNull()) ? null : el.getAsLong();
    }

    @Test
    public void sharedAiCostConformanceCorpus() throws Exception {
        Path casesFile = repoFile("fixtures/ai-cost-conformance/cases.json");
        JsonObject doc = JsonParser.parseString(Files.readString(casesFile, StandardCharsets.UTF_8)).getAsJsonObject();
        JsonArray cases = doc.getAsJsonArray("cases");
        assertTrue("corpus must have cases", cases.size() >= 10);

        for (JsonElement el : cases) {
            JsonObject c = el.getAsJsonObject();
            String name = c.get("name").getAsString();
            JsonObject inpObj = c.getAsJsonObject("input");
            Long costMicros = nullableLong(inpObj, "costMicros");
            Long costMinor = nullableLong(inpObj, "costMinor");

            LlmCallInput input = new LlmCallInput(
                "11111111-1111-1111-1111-111111111111",
                "22222222-2222-2222-2222-222222222222",
                null, null, "greeting", null,
                new Date(1_700_000_000_000L), Map.of("prompt", "hi"), "{\"ok\":true}",
                null, null, null, null,
                costMinor, costMicros,
                null, null,
                LlmCallInput.STATUS_OK, null);

            if (c.has("expectError") && c.get("expectError").getAsBoolean()) {
                assertThrows(name + ": expected conflicting costs to throw",
                    IllegalArgumentException.class,
                    () -> LlmTraceRowBuilder.buildLlmCallRow(llmCallMo, input));
                continue;
            }

            ValueObject row = LlmTraceRowBuilder.buildLlmCallRow(llmCallMo, input);
            JsonObject expect = c.getAsJsonObject("expect");
            Long expMicros = nullableLong(expect, "costMicros");
            Long expMinor = nullableLong(expect, "costMinor");
            assertEquals(name + ": costMicros", expMicros, row.getObject("costMicros"));
            assertEquals(name + ": costMinor", expMinor, row.getObject("costMinor"));
            if (costMicros != null) {
                assertEquals(name + ": costMicrosToMinor", expMinor.longValue(), LlmTraceRowBuilder.costMicrosToMinor(costMicros));
            }
        }
        Proof.proveCase("ai-cost-conformance");
    }
}
