package com.metaobjects.conformance;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.MetaRoot;
import com.metaobjects.field.FieldInput;
import com.metaobjects.field.InputMode;
import com.metaobjects.field.MetaField;
import com.metaobjects.loader.FileSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;
import org.junit.Before;
import org.junit.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;

/** Cross-port corpus: which fields take input on create and update ({@code fixtures/field-input-conformance/}). */
public class FieldInputConformanceTest {

    private static final Path CORPUS =
        Path.of("..", "..", "..", "fixtures", "field-input-conformance").toAbsolutePath().normalize();

    private JsonObject expected;
    private MetaRoot root;

    @Before
    public void load() throws Exception {
        expected = JsonParser.parseString(Files.readString(CORPUS.resolve("expected.json"))).getAsJsonObject();
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "field_input_conformance");
        loader.init();
        loader.load(List.of(new FileSource(CORPUS.resolve("model.json"))));
        root = loader.getRoot();
    }

    private MetaObject objectNamed(String name) {
        return root.getChildren(MetaObject.class).stream()
            .filter(o -> o.getShortName().equals(name)).findFirst().orElseThrow();
    }

    @Test
    public void everyFieldMatchesExpected() {
        for (JsonElement e : expected.getAsJsonArray("cases")) {
            JsonObject row = e.getAsJsonObject();
            String objName = row.get("object").getAsString();
            String fieldName = row.get("field").getAsString();
            MetaObject obj = objectNamed(objName);
            MetaField<?> field = obj.getMetaField(fieldName);
            String label = objName + "." + fieldName;
            assertEquals(label + " create", row.get("create").getAsBoolean(), FieldInput.takesInput(field, InputMode.CREATE));
            assertEquals(label + " update", row.get("update").getAsBoolean(), FieldInput.takesInput(field, InputMode.UPDATE));
            assertEquals(label + " create (owner)", row.get("create").getAsBoolean(), FieldInput.takesInput(obj, field, InputMode.CREATE));
            assertEquals(label + " update (owner)", row.get("update").getAsBoolean(), FieldInput.takesInput(obj, field, InputMode.UPDATE));
        }
        Proof.proveFile(CORPUS.resolve("expected.json"));
    }
}
