package com.metaobjects.manager.db;

import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.manager.ObjectConnection;
import com.metaobjects.manager.QueryOptions;
import com.metaobjects.manager.db.driver.DerbyDriver;
import com.metaobjects.manager.exp.Expression;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.value.ValueObject;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.Test;

import javax.sql.DataSource;
import java.io.PrintWriter;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.SQLNonTransientConnectionException;
import java.sql.Statement;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalTime;
import java.util.Collection;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.logging.Logger;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * Verifies {@code @autoSet: onCreate|onUpdate} stamping on single and bulk creates/updates in
 * {@link ObjectManagerDB}, alongside backward compatibility with the legacy {@code auto} attribute.
 */
public class AutoSetStampsTest {

    private static final String MODEL_JSON = """
        {
          "metadata.root": {
            "package": "autosettest",
            "children": [
              { "object.entity": {
                "name": "StampedBase",
                "abstract": true,
                "children": [
                  { "field.long": { "name": "id" } },
                  { "field.timestamp": { "name": "createdAt", "@column": "created_at", "@required": true, "@localTime": true, "@autoSet": "onCreate" } },
                  { "field.timestamp": { "name": "updatedAt", "@column": "updated_at", "@required": true, "@localTime": true, "@autoSet": "onUpdate" } },
                  { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } }
                ]
              }},
              { "object.entity": {
                "name": "StampedItem",
                "extends": "StampedBase",
                "@object": "com.metaobjects.object.value.ValueObject",
                "children": [
                  { "source.rdb": { "@table": "stamped_items" } },
                  { "field.string": { "name": "title", "@column": "title", "@required": true } }
                ]
              }},
              { "object.entity": {
                "name": "TemporalItem",
                "@object": "com.metaobjects.object.value.ValueObject",
                "children": [
                  { "source.rdb": { "@table": "temporal_items" } },
                  { "field.long": { "name": "id" } },
                  { "field.string": { "name": "label", "@column": "label", "@required": true } },
                  { "field.date": { "name": "createdDate", "@column": "created_date", "@required": true, "@autoSet": "onCreate" } },
                  { "field.time": { "name": "updatedTime", "@column": "updated_time", "@required": true, "@autoSet": "onUpdate" } },
                  { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } }
                ]
              }},
              { "object.entity": {
                "name": "LegacyAutoItem",
                "@object": "com.metaobjects.object.value.ValueObject",
                "children": [
                  { "source.rdb": { "@table": "legacy_auto_items" } },
                  { "field.long": { "name": "id" } },
                  { "field.string": { "name": "label", "@column": "label", "@required": true } },
                  { "field.timestamp": { "name": "createdAt", "@column": "created_at", "@localTime": true, "@auto": "create" } },
                  { "field.timestamp": { "name": "updatedAt", "@column": "updated_at", "@localTime": true, "@auto": "update" } },
                  { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } }
                ]
              }}
            ]
          }
        }
        """;

    private static final Date OLD_DATE = Date.from(Instant.parse("2000-01-01T00:00:00Z"));
    private static final Date SPOOF_DATE = Date.from(Instant.parse("2005-05-05T00:00:00Z"));

    private static MetaDataLoader loader;
    private static ObjectManagerDB omdb;
    private static String dbName;

    @BeforeClass
    public static void setup() throws Exception {
        loader = new MetaDataLoader(
            LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL,
            "autoset_test_" + System.nanoTime());
        loader.init();
        loader.load(List.of(new InMemoryStringSource(MODEL_JSON, "model.json")));

        dbName = "autoset-" + System.nanoTime();
        Class.forName("org.apache.derby.jdbc.EmbeddedDriver");
        try (Connection c = openConn(); Statement st = c.createStatement()) {
            st.execute("CREATE TABLE stamped_items ("
                + "id BIGINT NOT NULL GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "
                + "title VARCHAR(100) NOT NULL, "
                + "created_at TIMESTAMP NOT NULL, "
                + "updated_at TIMESTAMP NOT NULL)");
            st.execute("CREATE TABLE temporal_items ("
                + "id BIGINT NOT NULL GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "
                + "label VARCHAR(100) NOT NULL, "
                + "created_date DATE NOT NULL, "
                + "updated_time TIME NOT NULL)");
            st.execute("CREATE TABLE legacy_auto_items ("
                + "id BIGINT NOT NULL GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "
                + "label VARCHAR(100) NOT NULL, "
                + "created_at TIMESTAMP, "
                + "updated_at TIMESTAMP)");
        }

        DataSource ds = new DataSource() {
            @Override public Connection getConnection() throws SQLException { return openConn(); }
            @Override public Connection getConnection(String u, String p) throws SQLException { return openConn(); }
            @Override public PrintWriter getLogWriter() { return new PrintWriter(System.out); }
            @Override public void setLogWriter(PrintWriter out) {}
            @Override public void setLoginTimeout(int s) {}
            @Override public int getLoginTimeout() { return 100; }
            @Override public Logger getParentLogger() { throw new UnsupportedOperationException(); }
            @Override public <T> T unwrap(Class<T> iface) { return null; }
            @Override public boolean isWrapperFor(Class<?> iface) { return false; }
        };

        omdb = new ObjectManagerDB();
        omdb.setDatabaseDriver(new DerbyDriver());
        omdb.setDataSource(ds);
        omdb.init();
    }

    private static Connection openConn() throws SQLException {
        return DriverManager.getConnection("jdbc:derby:memory:" + dbName + ";create=true");
    }

    @AfterClass
    public static void teardown() throws Exception {
        if (dbName != null) {
            try { DriverManager.getConnection("jdbc:derby:memory:" + dbName + ";drop=true"); }
            catch (SQLNonTransientConnectionException ignored) {}
        }
        if (loader != null) loader.destroy();
    }

    private static void assertRecent(Date actual, long beforeMs, long afterMs) {
        assertNotNull("Expected timestamp to be stamped", actual);
        long t = actual.getTime();
        assertTrue("Timestamp " + actual + " should be >= " + beforeMs, t >= beforeMs);
        assertTrue("Timestamp " + actual + " should be <= " + afterMs, t <= afterMs);
    }

    private static ValueObject findById(ObjectConnection oc, MetaObject mc, long id) {
        Collection<?> rows = omdb.getObjects(oc, mc, new QueryOptions(new Expression("id", id)));
        assertEquals(1, rows.size());
        return (ValueObject) rows.iterator().next();
    }

    private static long seedStampedItem(String title, Date createdAt, Date updatedAt) throws SQLException {
        java.util.Calendar utc = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC"));
        try (Connection c = openConn();
             PreparedStatement ps = c.prepareStatement(
                 "INSERT INTO stamped_items (title, created_at, updated_at) VALUES (?, ?, ?)",
                 Statement.RETURN_GENERATED_KEYS)) {
            ps.setString(1, title);
            ps.setTimestamp(2, new Timestamp(createdAt.getTime()), utc);
            ps.setTimestamp(3, new Timestamp(updatedAt.getTime()), utc);
            ps.executeUpdate();
            try (var keys = ps.getGeneratedKeys()) {
                assertTrue(keys.next());
                return keys.getLong(1);
            }
        }
    }

    @Test
    public void createObjectStampsAutoSetAndOverridesCaller() throws Exception {
        MetaObject mc = loader.getMetaObjectByName("autosettest::StampedItem");
        try (ObjectConnection oc = omdb.getConnection()) {
            ValueObject omitted = (ValueObject) mc.newInstance();
            omitted.setString("title", "Omitted");
            long t0 = System.currentTimeMillis();
            omdb.createObject(oc, omitted);
            long t1 = System.currentTimeMillis();

            ValueObject stored = findById(oc, mc, omitted.getLong("id"));
            assertRecent(stored.getDate("createdAt"), t0, t1);
            assertRecent(stored.getDate("updatedAt"), t0, t1);
            assertEquals(stored.getDate("createdAt"), stored.getDate("updatedAt"));

            ValueObject overridden = (ValueObject) mc.newInstance();
            overridden.setString("title", "Override");
            overridden.setDate("createdAt", OLD_DATE);
            overridden.setDate("updatedAt", OLD_DATE);
            long t2 = System.currentTimeMillis();
            omdb.createObject(oc, overridden);
            long t3 = System.currentTimeMillis();

            ValueObject stored2 = findById(oc, mc, overridden.getLong("id"));
            assertRecent(stored2.getDate("createdAt"), t2, t3);
            assertRecent(stored2.getDate("updatedAt"), t2, t3);
            assertEquals(stored2.getDate("createdAt"), stored2.getDate("updatedAt"));
            assertNotEquals(OLD_DATE, stored2.getDate("createdAt"));
        }
    }

    @Test
    public void createObjectsBulkStampsEveryRow() throws Exception {
        MetaObject mc = loader.getMetaObjectByName("autosettest::StampedItem");
        try (ObjectConnection oc = omdb.getConnection()) {
            ValueObject a = (ValueObject) mc.newInstance();
            a.setString("title", "BulkA");
            ValueObject b = (ValueObject) mc.newInstance();
            b.setString("title", "BulkB");
            b.setDate("createdAt", OLD_DATE);
            b.setDate("updatedAt", OLD_DATE);

            long t0 = System.currentTimeMillis();
            omdb.createObjects(oc, List.of(a, b));
            long t1 = System.currentTimeMillis();

            for (ValueObject vo : List.of(a, b)) {
                ValueObject stored = findById(oc, mc, vo.getLong("id"));
                assertRecent(stored.getDate("createdAt"), t0, t1);
                assertRecent(stored.getDate("updatedAt"), t0, t1);
                assertEquals(stored.getDate("createdAt"), stored.getDate("updatedAt"));
            }
        }
    }

    @Test
    public void updateObjectPreservesOnCreateAndStampsOnUpdate() throws Exception {
        MetaObject mc = loader.getMetaObjectByName("autosettest::StampedItem");
        long id = seedStampedItem("Seed", OLD_DATE, OLD_DATE);
        try (ObjectConnection oc = omdb.getConnection()) {
            ValueObject patch = (ValueObject) mc.newInstance();
            patch.setLong("id", id);
            patch.setString("title", "Updated");
            patch.setDate("createdAt", SPOOF_DATE);
            patch.setDate("updatedAt", SPOOF_DATE);

            long t0 = System.currentTimeMillis();
            omdb.updateObject(oc, patch);
            long t1 = System.currentTimeMillis();

            ValueObject stored = findById(oc, mc, id);
            assertEquals("Updated", stored.getString("title"));
            assertEquals(OLD_DATE.getTime(), stored.getDate("createdAt").getTime());
            assertRecent(stored.getDate("updatedAt"), t0, t1);
            assertNotEquals(SPOOF_DATE.getTime(), stored.getDate("updatedAt").getTime());
        }
    }

    @Test
    public void updateObjectsCollectionAndFilteredPreserveOnCreateAndStampOnUpdate() throws Exception {
        MetaObject mc = loader.getMetaObjectByName("autosettest::StampedItem");
        long id1 = seedStampedItem("GroupA", OLD_DATE, OLD_DATE);
        long id2 = seedStampedItem("GroupA", OLD_DATE, OLD_DATE);
        long id3 = seedStampedItem("GroupB", OLD_DATE, OLD_DATE);

        try (ObjectConnection oc = omdb.getConnection()) {
            // Filtered bulk update
            long t0 = System.currentTimeMillis();
            int updated = omdb.updateObjects(
                oc,
                mc,
                new Expression("title", "GroupA"),
                Map.of("title", "GroupA-Edited", "createdAt", SPOOF_DATE, "updatedAt", SPOOF_DATE));
            long t1 = System.currentTimeMillis();
            assertEquals(2, updated);

            for (long id : List.of(id1, id2)) {
                ValueObject stored = findById(oc, mc, id);
                assertEquals("GroupA-Edited", stored.getString("title"));
                assertEquals(OLD_DATE.getTime(), stored.getDate("createdAt").getTime());
                assertRecent(stored.getDate("updatedAt"), t0, t1);
            }
            ValueObject untouched = findById(oc, mc, id3);
            assertEquals(OLD_DATE.getTime(), untouched.getDate("updatedAt").getTime());

            // Collection bulk update
            ValueObject c1 = (ValueObject) mc.newInstance();
            c1.setLong("id", id3);
            c1.setString("title", "GroupB-Edited");
            c1.setDate("createdAt", SPOOF_DATE);
            long t2 = System.currentTimeMillis();
            omdb.updateObjects(oc, List.of(c1));
            long t3 = System.currentTimeMillis();

            ValueObject stored3 = findById(oc, mc, id3);
            assertEquals("GroupB-Edited", stored3.getString("title"));
            assertEquals(OLD_DATE.getTime(), stored3.getDate("createdAt").getTime());
            assertRecent(stored3.getDate("updatedAt"), t2, t3);
        }
    }

    @Test
    public void autoSetStampsDateAndTimeFields() throws Exception {
        MetaObject mc = loader.getMetaObjectByName("autosettest::TemporalItem");
        try (ObjectConnection oc = omdb.getConnection()) {
            ValueObject vo = (ValueObject) mc.newInstance();
            vo.setString("label", "t1");
            omdb.createObject(oc, vo);

            ValueObject stored = findById(oc, mc, vo.getLong("id"));
            assertNotNull(stored.getDate("createdDate"));
            assertTrue(stored.getObject("updatedTime") instanceof LocalTime);
        }
    }

    @Test
    public void legacyAutoAttributeStillWorks() throws Exception {
        MetaObject mc = loader.getMetaObjectByName("autosettest::LegacyAutoItem");
        try (ObjectConnection oc = omdb.getConnection()) {
            ValueObject vo = (ValueObject) mc.newInstance();
            vo.setString("label", "legacy");
            long t0 = System.currentTimeMillis();
            omdb.createObject(oc, vo);
            long t1 = System.currentTimeMillis();

            ValueObject stored = findById(oc, mc, vo.getLong("id"));
            assertRecent(stored.getDate("createdAt"), t0, t1);
            assertRecent(stored.getDate("updatedAt"), t0, t1);

            Thread.sleep(5);
            long t2 = System.currentTimeMillis();
            int n = omdb.updateObjects(oc, mc, new Expression("id", vo.getLong("id")), Map.of("label", "legacy-2"));
            long t3 = System.currentTimeMillis();
            assertEquals(1, n);

            ValueObject after = findById(oc, mc, vo.getLong("id"));
            assertEquals(stored.getDate("createdAt").getTime(), after.getDate("createdAt").getTime());
            assertRecent(after.getDate("updatedAt"), t2, t3);
        }
    }

    @Test
    public void bulkOperationSupportDriverReceivesStampedObjects() throws Exception {
        MetaObject mc = loader.getMetaObjectByName("autosettest::StampedItem");
        long seededId = seedStampedItem("BulkDriverSeed", OLD_DATE, OLD_DATE);

        class RecordingBulkDriver extends DerbyDriver implements BulkOperationSupport {
            Collection<Object> created;
            Collection<Object> updated;

            @Override
            public int createBulk(Connection conn, MetaObject m, ObjectMappingDB mapping, Collection<Object> objects) {
                this.created = objects;
                return objects.size();
            }

            @Override
            public int updateBulk(Connection conn, MetaObject m, ObjectMappingDB mapping, Collection<Object> objects) {
                this.updated = objects;
                return objects.size();
            }

            @Override
            public int deleteBulk(Connection conn, MetaObject m, ObjectMappingDB mapping, Collection<Object> objects) {
                return objects.size();
            }
        }

        RecordingBulkDriver driver = new RecordingBulkDriver();
        ObjectManagerDB bulkOm = new ObjectManagerDB();
        bulkOm.setDatabaseDriver(driver);
        bulkOm.setDataSource(omdb.getDataSource());
        bulkOm.init();

        try (ObjectConnection oc = bulkOm.getConnection()) {
            ValueObject toCreate = (ValueObject) mc.newInstance();
            toCreate.setString("title", "NativeBulkCreate");
            long t0 = System.currentTimeMillis();
            bulkOm.createObjects(oc, List.of(toCreate));
            long t1 = System.currentTimeMillis();
            assertNotNull(driver.created);
            assertRecent(toCreate.getDate("createdAt"), t0, t1);
            assertRecent(toCreate.getDate("updatedAt"), t0, t1);
            assertEquals(toCreate.getDate("createdAt"), toCreate.getDate("updatedAt"));

            ValueObject toUpdate = (ValueObject) mc.newInstance();
            toUpdate.setLong("id", seededId);
            toUpdate.setString("title", "NativeBulkUpdate");
            toUpdate.setDate("createdAt", SPOOF_DATE);
            toUpdate.setDate("updatedAt", OLD_DATE);
            long t2 = System.currentTimeMillis();
            bulkOm.updateObjects(oc, List.of(toUpdate));
            long t3 = System.currentTimeMillis();
            assertNotNull(driver.updated);
            assertEquals(OLD_DATE.getTime(), toUpdate.getDate("createdAt").getTime());
            assertRecent(toUpdate.getDate("updatedAt"), t2, t3);
        }
    }
}
