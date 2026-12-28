package com.metaobjects.manager.xml;

import com.metaobjects.MetaDataException;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.manager.ObjectConnection;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.value.ValueObject;
import org.junit.Test;
import org.junit.function.ThrowingRunnable;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/** {@code ObjectManagerXML.updateObject} keeps the stored {@code @autoSet: onCreate} value. */
public class ObjectManagerXMLAutoSetTest {

    private static final String MODEL_JSON = """
        { "metadata.root": { "package": "xmlautoset", "children": [
          { "object.entity": {
            "name": "Note",
            "@object": "com.metaobjects.object.value.ValueObject",
            "children": [
              { "field.long": { "name": "id" } },
              { "field.timestamp": { "name": "createdAt", "@localTime": true, "@autoSet": "onCreate" } },
              { "identity.primary": { "name": "id", "@fields": "id" } }
            ]
          }}
        ]}}
        """;

    @Test
    public void updateObjectKeepsStoredOnCreate() throws Exception {
        MetaDataLoader loader = new MetaDataLoader(
            LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL,
            "xml_autoset_test_" + System.nanoTime());
        loader.init();
        loader.load(List.of(new InMemoryStringSource(MODEL_JSON, "model.json")));
        try {
            MetaObject mc = loader.getMetaObjectByName("xmlautoset::Note");
            ObjectManagerXML om = new ObjectManagerXML();
            Date createdAt = Date.from(Instant.parse("2000-01-01T00:00:00Z"));
            ValueObject stored = (ValueObject) mc.newInstance();
            stored.setLong("id", 1L);
            stored.setDate("createdAt", createdAt);
            ValueObject patch = new ValueObject(mc) {
                @Override
                public boolean equals(Object other) {
                    return other instanceof ValueObject vo && getLong("id").equals(vo.getLong("id"));
                }
            };
            patch.setLong("id", 1L);
            patch.setDate("createdAt", Date.from(Instant.parse("2005-05-05T00:00:00Z")));
            try (ObjectConnection oc = om.getConnection()) {
                @SuppressWarnings("unchecked")
                Map<MetaObject, List<Object>> tables = (Map<MetaObject, List<Object>>) oc.getDatastoreConnection();
                tables.put(mc, new ArrayList<>(List.of(stored)));

                om.updateObject(oc, patch);

                assertEquals(createdAt, patch.getDate("createdAt"));
            }
        } finally {
            loader.destroy();
        }
    }

    @Test
    public void appendOnlyRefusesUpdateAndDelete() throws Exception {
        MetaDataLoader loader = new MetaDataLoader(
            LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL,
            "xml_append_only_test_" + System.nanoTime());
        loader.init();
        String model = MODEL_JSON.replace("\"name\": \"Note\",", "\"name\": \"Note\", \"@appendOnly\": true,");
        loader.load(List.of(new InMemoryStringSource(model, "model.json")));
        try {
            MetaObject mc = loader.getMetaObjectByName("xmlautoset::Note");
            ObjectManagerXML om = new ObjectManagerXML();
            ValueObject stored = (ValueObject) mc.newInstance();
            stored.setLong("id", 1L);
            try (ObjectConnection oc = om.getConnection()) {
                @SuppressWarnings("unchecked")
                Map<MetaObject, List<Object>> tables = (Map<MetaObject, List<Object>>) oc.getDatastoreConnection();
                tables.put(mc, new ArrayList<>(List.of(stored)));

                for (ThrowingRunnable write : List.<ThrowingRunnable>of(
                        () -> om.updateObject(oc, stored), () -> om.deleteObject(oc, stored))) {
                    MetaDataException e = assertThrows(MetaDataException.class, write);
                    assertTrue(e.getMessage(), e.getMessage().contains("@appendOnly"));
                }
                assertEquals(1, tables.get(mc).size());
            }
        } finally {
            loader.destroy();
        }
    }
}
