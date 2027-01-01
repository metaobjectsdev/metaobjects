package com.metaobjects.manager.db;

import com.metaobjects.config.TimersSettings;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.MetaDataSource;
import com.metaobjects.manager.ObjectConnection;
import com.metaobjects.manager.ObjectNotFoundException;
import com.metaobjects.manager.QueryOptions;
import com.metaobjects.manager.db.driver.SQLiteDriver;
import com.metaobjects.manager.exp.Expression;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.value.ValueObject;
import com.metaobjects.testsupport.Proof;
import com.metaobjects.timers.CallTimers;
import com.metaobjects.timers.TimerRegistry;
import org.junit.Test;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;

/**
 * {@link ObjectManagerDB} call timers: silent when {@code timers.generate} is off, times each
 * persistence operation when on, counts failures without altering exceptions, and skips when an
 * outer layer (e.g. generated Spring controller) is already timing the call.
 */
public class ObjectManagerDBTimersTest {

    private static TimerRegistry.SnapshotRow findRow(String name, String kind) {
        for (TimerRegistry.SnapshotRow r : CallTimers.snapshot()) {
            if (name.equals(r.name()) && kind.equals(r.kind())) return r;
        }
        return null;
    }

    private static MetaDataLoader loadEntity(String entityName, boolean timersOn) {
        String model = """
            { "metadata.root": { "package": "acme::omdbtimer", "children": [
              { "object.entity": { "name": "%s", "children": [
                { "source.rdb": { "@table": "items" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "title", "@required": true } },
                { "identity.primary": { "name": "pk", "@fields": "id" } }
              ]}}
            ]}}
            """.formatted(entityName);
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "omdb-timers-" + entityName);
        loader.init();
        loader.load(List.of(new InMemoryStringSource(model, "meta.items.json", MetaDataSource.MetaDataFormat.JSON)));
        loader.getRoot().setTimersSettings(new TimersSettings(timersOn));
        return loader;
    }

    private static ObjectManagerDB sqliteManager() {
        ObjectManagerDB om = new ObjectManagerDB();
        om.setDatabaseDriver(new SQLiteDriver());
        om.setEnforceTransaction(false);
        return om;
    }

    @Test
    public void silentWhenOffAndRecordsOncePerOperationWhenOn() throws Exception {
        String offName = "ItemOff_" + System.nanoTime();
        String onName = "ItemOn_" + System.nanoTime();
        String offFqn = "acme::omdbtimer::" + offName;
        String onFqn = "acme::omdbtimer::" + onName;

        try (Connection conn = DriverManager.getConnection("jdbc:sqlite::memory:")) {
            try (Statement st = conn.createStatement()) {
                st.execute("CREATE TABLE items (id INTEGER PRIMARY KEY, title TEXT NOT NULL)");
            }
            ObjectConnection oc = new ObjectConnectionDB(conn);
            ObjectManagerDB om = sqliteManager();

            // Off: zero timer rows recorded
            MetaObject mcOff = loadEntity(offName, false).getMetaObjectByName(offFqn);
            ValueObject vOff = (ValueObject) mcOff.newInstance();
            vOff.setLong("id", 1L);
            vOff.setString("title", "alpha");
            om.createObject(oc, vOff);
            om.getObjects(oc, mcOff, new QueryOptions());
            assertNull(findRow(offFqn, "create"));
            assertNull(findRow(offFqn, "list"));

            // On: create, load, list, count, update, updateMany, delete, and failure each timed once
            MetaObject mcOn = loadEntity(onName, true).getMetaObjectByName(onFqn);
            ValueObject vOn = (ValueObject) mcOn.newInstance();
            vOn.setLong("id", 2L);
            vOn.setString("title", "beta");
            om.createObject(oc, vOn);
            om.loadObject(oc, vOn);
            om.getObjects(oc, mcOn, new QueryOptions());
            om.getObjectsCount(oc, mcOn, null);
            vOn.setString("title", "beta2");
            om.updateObject(oc, vOn);
            om.updateObjects(oc, mcOn, new Expression("id", 2L), Map.of("title", "beta3"));
            om.deleteObject(oc, vOn);

            // Throwing call counts as failed and propagates ObjectNotFoundException unchanged
            ValueObject missing = (ValueObject) mcOn.newInstance();
            missing.setLong("id", 999L);
            assertThrows(ObjectNotFoundException.class, () -> om.loadObject(oc, missing));

            assertEquals(1L, findRow(onFqn, "create").calls());
            assertEquals(2L, findRow(onFqn, "load").calls());
            assertEquals(1L, findRow(onFqn, "load").failed());
            assertEquals(1L, findRow(onFqn, "list").calls());
            assertEquals(1L, findRow(onFqn, "count").calls());
            assertEquals(1L, findRow(onFqn, "update").calls());
            assertEquals(1L, findRow(onFqn, "updateMany").calls());
            assertEquals(1L, findRow(onFqn, "delete").calls());

            // Single-layer check: inside an outer timedLayer (e.g. Spring controller), OMDB does not double-time
            String ctrlName = "acme::ctrl::ItemCtrl_" + System.nanoTime();
            CallTimers.timedLayer(ctrlName, "list", () -> om.getObjects(oc, mcOn, new QueryOptions()));
            assertNotNull(findRow(ctrlName, "list"));
            assertEquals(1L, findRow(ctrlName, "list").calls());
            assertEquals(1L, findRow(onFqn, "list").calls()); // still 1, not 2
        }
        Proof.proveCase("own/timers-data-access");
    }
}
