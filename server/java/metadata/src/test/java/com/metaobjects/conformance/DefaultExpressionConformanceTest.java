package com.metaobjects.conformance;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.database.DatabaseDefault;
import com.metaobjects.field.MetaField;
import com.metaobjects.loader.FileSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.modelrules.ModelRuleContext;
import com.metaobjects.modelrules.ModelRuleFinding;
import com.metaobjects.object.MetaObject;
import org.junit.Before;
import org.junit.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

/** Cross-port corpus: which defaults are plain values and which the database works out
 *  ({@code fixtures/default-expression-conformance/}). */
public class DefaultExpressionConformanceTest {

    private static final Runnable PROOF = Proof.proveTogether("default-expression-conformance/expected", 4);

    private static final Path CORPUS =
        Path.of("..", "..", "..", "fixtures", "default-expression-conformance").toAbsolutePath().normalize();

    private JsonObject expected;
    private MetaRoot root;

    @Before
    public void load() throws Exception {
        expected = JsonParser.parseString(Files.readString(CORPUS.resolve("expected.json"))).getAsJsonObject();
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "default_expression_conformance");
        loader.init();
        loader.load(List.of(new FileSource(CORPUS.resolve("model.json"))));
        root = loader.getRoot();
    }

    private MetaObject sample() {
        return root.getChildren(MetaObject.class).stream()
            .filter(o -> o.getShortName().equals("Sample")).findFirst().orElseThrow();
    }

    @Test
    public void theListIsTheSharedOne() {
        List<String> spellings = new ArrayList<>();
        for (JsonElement e : expected.getAsJsonArray("spellings")) spellings.add(e.getAsString());
        assertEquals(spellings, DatabaseDefault.SPELLINGS);
        PROOF.run();
    }

    @Test
    public void everyFieldReadsAsTheCorpusSays() {
        for (JsonElement e : expected.getAsJsonArray("fields")) {
            JsonObject row = e.getAsJsonObject();
            String name = row.get("field").getAsString();
            MetaField<?> field = sample().getMetaField(name);
            JsonElement expression = row.get("expression");
            assertEquals(name, expression.isJsonNull() ? null : expression.getAsString(), DatabaseDefault.expression(field));
            JsonElement plain = row.get("plain");
            Object got = DatabaseDefault.plainDefault(field);
            assertEquals(name, plain.isJsonNull() ? null : plain.getAsString(), got == null ? null : got.toString());
            assertEquals(name, row.get("startingValue").getAsBoolean(), DatabaseDefault.hasStartingValue(field));
        }
        PROOF.run();
    }

    @Test
    public void anExpressionIsNeverTheValueOfANewObject() {
        assertNull(sample().getMetaField("nowCall").getDefaultValue());
        assertNull(sample().getMetaField("randomUuid").getDefaultValue());
        assertEquals("Untitled()", sample().getMetaField("titleLooksLikeACall").getDefaultValue());
        PROOF.run();
    }

    @Test
    public void theAdvisoryNamesEachOldSpelling() {
        List<String> want = new ArrayList<>();
        for (JsonElement e : expected.getAsJsonArray("advisories")) want.add(e.getAsJsonObject().get("message").getAsString());
        List<String> got = new ArrayList<>();
        for (ModelRuleFinding f : DatabaseDefault.RULE.check(root, (ModelRuleContext) null)) {
            assertEquals(expected.get("advisoryCode").getAsString(), f.code());
            got.add(f.message());
        }
        assertEquals(want, got);
        PROOF.run();
    }
}
