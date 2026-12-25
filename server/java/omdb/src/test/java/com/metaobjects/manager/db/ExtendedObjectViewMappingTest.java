package com.metaobjects.manager.db;

import com.metaobjects.MetaRoot;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.manager.ObjectConnection;
import com.metaobjects.manager.QueryOptions;
import com.metaobjects.manager.db.defs.BaseTableDef;
import com.metaobjects.manager.db.defs.ColumnDef;
import com.metaobjects.manager.db.defs.TableDef;
import com.metaobjects.manager.db.defs.ViewDef;
import com.metaobjects.manager.db.driver.SQLiteDriver;
import com.metaobjects.manager.exp.Expression;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.value.ValueObject;
import org.junit.Test;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.util.Collection;
import java.util.List;
import java.util.stream.Collectors;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * An extended (or write-through) entity declares both a writable primary table and a read-only
 * replica view carrying joined ({@code origin.*}) fields. OMDB must read through the view and
 * write to the table.
 */
public class ExtendedObjectViewMappingTest {

    private static final String MODEL = """
        {
          "metadata.root": {
            "package": "acme",
            "children": [
              {
                "object.entity": {
                  "name": "Customer",
                  "children": [
                    { "source.rdb": { "@table": "customers" } },
                    { "field.long": { "name": "id" } },
                    { "field.string": { "name": "name", "@required": true, "@maxLength": 80 } },
                    { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } }
                  ]
                }
              },
              {
                "object.entity": {
                  "name": "OrderBase",
                  "abstract": true,
                  "children": [
                    { "field.long": { "name": "id" } },
                    { "field.long": { "name": "customerId", "@required": true } },
                    { "field.string": { "name": "orderNumber", "@required": true, "@maxLength": 40 } },
                    { "relationship.association": { "name": "customer", "@objectRef": "Customer", "@cardinality": "one" } },
                    { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } },
                    { "identity.reference": { "name": "fkCustomer", "@fields": "customerId", "@references": "Customer" } }
                  ]
                }
              },
              {
                "object.entity": {
                  "name": "OrderExtended",
                  "extends": "OrderBase",
                  "children": [
                    { "source.rdb": { "@role": "primary", "@table": "orders" } },
                    { "source.rdb": { "@role": "replica", "@kind": "view", "@view": "v_order_extended" } },
                    {
                      "field.string": {
                        "name": "customerName",
                        "children": [
                          { "origin.passthrough": { "@from": "Customer.name", "@via": "OrderExtended.customer" } }
                        ]
                      }
                    }
                  ]
                }
              }
            ]
          }
        }
        """;

    /** The same pair with a stored base: the extension adds only its view and inherits the table. */
    private static final String VIEW_ONLY_MODEL = MODEL
        .replace("\"abstract\": true,", "")
        .replace("{ \"field.string\": { \"name\": \"orderNumber\"",
            "{ \"source.rdb\": { \"@table\": \"orders\" } }, { \"field.string\": { \"name\": \"orderNumber\"")
        .replace("{ \"source.rdb\": { \"@role\": \"primary\", \"@table\": \"orders\" } },", "");

    private static MetaRoot loadModel() throws Exception {
        return loadModel(MODEL);
    }

    private static MetaRoot loadModel(String model) throws Exception {
        MetaDataLoader loader = new MetaDataLoader(
            LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL,
            "extended_object_view_mapping_" + System.nanoTime());
        loader.init();
        loader.load(List.of(new InMemoryStringSource(model, "model.json")));
        return loader.getRoot();
    }

    private static MetaObject findObject(MetaRoot root, String name) {
        return root.getChildren(MetaObject.class).stream()
            .filter(o -> name.equals(o.getShortName()))
            .findFirst()
            .orElseThrow();
    }

    private static List<String> columns(ObjectMappingDB mapping) {
        return ((BaseTableDef) mapping.getDBDef()).getColumns().stream()
            .map(ColumnDef::getName)
            .collect(Collectors.toList());
    }

    @Test
    public void readsThroughReplicaViewAndWritesToBaseTable() throws Exception {
        assertReadsViewAndWritesTable(loadModel());
    }

    @Test
    public void anExtensionThatAddsOnlyTheViewWritesTheInheritedTable() throws Exception {
        MetaRoot root = loadModel(VIEW_ONLY_MODEL);
        assertEquals("the extension declares only its view", 1,
            findObject(root, "OrderExtended").getSources(false).size());
        assertReadsViewAndWritesTable(root);
    }

    private static void assertReadsViewAndWritesTable(MetaRoot root) {
        MetaObject orderExt = findObject(root, "OrderExtended");
        SimpleMappingHandlerDB handler = new SimpleMappingHandlerDB();

        ObjectMappingDB read = (ObjectMappingDB) handler.getReadMapping(orderExt);
        assertTrue("read mapping must use ViewDef", read.getDBDef() instanceof ViewDef);
        assertEquals("v_order_extended", read.getDBDef().getNameDef().getName());
        assertTrue("read mapping must include joined customerName", columns(read).contains("customer_name"));

        ObjectMappingDB create = (ObjectMappingDB) handler.getCreateMapping(orderExt);
        assertTrue("create mapping must use TableDef", create.getDBDef() instanceof TableDef);
        assertEquals("orders", create.getDBDef().getNameDef().getName());
        assertTrue("create mapping must exclude derived customerName", !columns(create).contains("customer_name"));

        ObjectMappingDB update = (ObjectMappingDB) handler.getUpdateMapping(orderExt);
        assertTrue("update mapping must use TableDef", update.getDBDef() instanceof TableDef);
        assertEquals("orders", update.getDBDef().getNameDef().getName());

        ObjectMappingDB del = (ObjectMappingDB) handler.getDeleteMapping(orderExt);
        assertTrue("delete mapping must use TableDef", del.getDBDef() instanceof TableDef);
        assertEquals("orders", del.getDBDef().getNameDef().getName());
    }

    @Test
    public void liveSqliteCreateReadUpdateDeleteThroughOmdb() throws Exception {
        MetaRoot root = loadModel();
        MetaObject orderExt = findObject(root, "OrderExtended");

        try (Connection conn = DriverManager.getConnection("jdbc:sqlite::memory:")) {
            try (Statement st = conn.createStatement()) {
                st.execute("CREATE TABLE customers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL)");
                st.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, order_number TEXT NOT NULL)");
                st.execute("CREATE VIEW v_order_extended AS SELECT o.id, o.customer_id, o.order_number, c.name AS customer_name FROM orders o LEFT JOIN customers c ON o.customer_id = c.id");
                st.execute("INSERT INTO customers (id, name) VALUES (1, 'Acme'), (2, 'Globex')");
            }

            ObjectManagerDB om = new ObjectManagerDB();
            om.setDriverClass(SQLiteDriver.class.getName());
            om.setMappingHandler(new SimpleMappingHandlerDB());
            ObjectConnection oc = new ObjectConnectionDB(conn);

            // Create writes to `orders` table (ignoring derived customerName)
            ValueObject created = (ValueObject) orderExt.newInstance();
            created.put("customerId", 1L);
            created.put("orderNumber", "ORD-1");
            om.createObject(oc, created);
            Object id = created.get("id");
            assertNotNull("auto-increment id must be assigned", id);

            // Read back through OMDB reads from `v_order_extended` and returns customerName
            Collection<?> found = om.getObjects(oc, orderExt, new QueryOptions(new Expression("id", id)));
            assertEquals(1, found.size());
            ValueObject row = (ValueObject) found.iterator().next();
            assertEquals("ORD-1", row.get("orderNumber"));
            assertEquals("Acme", row.get("customerName"));

            // Update writes to `orders` table; re-read through view reflects new customerName
            row.put("customerId", 2L);
            row.put("orderNumber", "ORD-1B");
            om.updateObject(oc, row);

            Collection<?> afterUpdate = om.getObjects(oc, orderExt, new QueryOptions(new Expression("customerName", "Globex")));
            assertEquals(1, afterUpdate.size());
            ValueObject updated = (ValueObject) afterUpdate.iterator().next();
            assertEquals("ORD-1B", updated.get("orderNumber"));
            assertEquals("Globex", updated.get("customerName"));

            // Delete removes from `orders` table
            om.deleteObject(oc, updated);
            assertEquals(0L, om.getObjectsCount(oc, orderExt, null));
        }
    }
}
