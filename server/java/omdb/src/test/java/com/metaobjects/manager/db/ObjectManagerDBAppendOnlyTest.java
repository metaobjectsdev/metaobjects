package com.metaobjects.manager.db;

import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.MetaDataSource;
import com.metaobjects.manager.ObjectConnection;
import com.metaobjects.manager.PersistenceException;
import com.metaobjects.manager.exp.Expression;
import com.metaobjects.object.MetaObject;
import org.junit.Test;

import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/** ADR-0074: runtime ObjectManagerDB refuses update and delete on an {@code @appendOnly} entity. */
public class ObjectManagerDBAppendOnlyTest {

    private static final String MODEL = """
        { "metadata.root": { "package": "acme", "children": [
          { "object.entity": { "name": "AuditEntry", "@appendOnly": true, "children": [
            { "source.rdb": { "@table": "audit_entries" } },
            { "field.long": { "name": "id" } },
            { "field.string": { "name": "message", "@required": true } },
            { "identity.primary": { "name": "pk", "@fields": "id", "@generation": "increment" } }
          ]}}
        ]}}
        """;

    private static ObjectConnection dummyConn() {
        Connection sqlConn = (Connection) Proxy.newProxyInstance(
            Connection.class.getClassLoader(),
            new Class<?>[]{ Connection.class },
            (proxy, method, args) -> {
                if ("getAutoCommit".equals(method.getName())) return true;
                return null;
            });
        return new ObjectConnection() {
            @Override public Object getDatastoreConnection() { return sqlConn; }
            @Override public boolean isReadOnly() { return false; }
            @Override public void setReadOnly(boolean readOnly) {}
            @Override public boolean isClosed() { return false; }
            @Override public void close() {}
            @Override public void setAutoCommit(boolean autoCommit) {}
            @Override public boolean getAutoCommit() { return true; }
            @Override public void commit() {}
            @Override public void rollback() {}
        };
    }

    @Test
    public void refusesUpdateAndDeleteOnAppendOnlyEntity() {
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "omdb-append-only");
        loader.init();
        loader.load(List.of(new InMemoryStringSource(MODEL, "meta.audit.json", MetaDataSource.MetaDataFormat.JSON)));
        MetaObject mc = loader.getMetaObjectByName("acme::AuditEntry");

        ObjectManagerDB om = new ObjectManagerDB() {
            @Override
            public MetaObject getMetaObjectFor(Object obj) {
                return mc;
            }
        };
        om.setEnforceTransaction(false);
        ObjectConnection c = dummyConn();
        Map<String, Object> row = Map.of("id", 1L, "message", "hello");

        PersistenceException u = assertThrows(PersistenceException.class, () -> om.updateObject(c, row));
        assertTrue(u.getMessage(), u.getMessage().contains("@appendOnly"));

        PersistenceException d = assertThrows(PersistenceException.class, () -> om.deleteObject(c, row));
        assertTrue(d.getMessage(), d.getMessage().contains("@appendOnly"));

        PersistenceException dm = assertThrows(PersistenceException.class, () -> om.deleteObjects(c, mc, null));
        assertTrue(dm.getMessage(), dm.getMessage().contains("@appendOnly"));

        PersistenceException ub = assertThrows(PersistenceException.class, () -> om.updateObjectsBulk(c, mc, List.of(row)));
        assertTrue(ub.getMessage(), ub.getMessage().contains("@appendOnly"));

        PersistenceException f = assertThrows(PersistenceException.class,
            () -> om.updateObjects(c, mc, new Expression("id", 1L), Map.of("message", "x")));
        assertTrue(f.getMessage(), f.getMessage().contains("@appendOnly"));
    }
}
