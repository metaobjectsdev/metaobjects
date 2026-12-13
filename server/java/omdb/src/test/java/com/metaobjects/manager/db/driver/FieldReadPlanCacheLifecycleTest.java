package com.metaobjects.manager.db.driver;

import com.metaobjects.attr.StringAttribute;
import com.metaobjects.field.MetaField;
import com.metaobjects.field.StringField;
import com.metaobjects.object.EntityMetaObject;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.data.DataObject;
import org.junit.Test;

import java.lang.ref.WeakReference;
import java.lang.reflect.Proxy;
import java.sql.ResultSet;

import static org.junit.Assert.*;

/**
 * Verifies {@link GenericSQLDriver}'s cached {@code FieldReadPlan}:
 * <ol>
 *   <li>remains accurate when field metadata changes before {@code freeze()}, and</li>
 *   <li>does not retain strong references to {@link MetaField} / {@link MetaObject} across reloads.</li>
 * </ol>
 */
public class FieldReadPlanCacheLifecycleTest {

    private static final class TestDriver extends PostgresDriver {
        void callParseField(Object o, MetaField f, ResultSet rs, int j) throws Exception {
            parseField(o, f, rs, j);
        }
    }

    private static ResultSet singleStringResultSet(String value) {
        return (ResultSet) Proxy.newProxyInstance(
                ResultSet.class.getClassLoader(),
                new Class<?>[] { ResultSet.class },
                (proxy, method, args) -> {
                    switch (method.getName()) {
                        case "getString": return value;
                        case "wasNull": return value == null;
                        default: return null;
                    }
                });
    }

    @Test
    public void preFreezeFieldMetadataChangeUpdatesReadPlan() throws Exception {
        TestDriver driver = new TestDriver();
        EntityMetaObject mo = new EntityMetaObject("Doc");
        StringField idField = new StringField("externalId");
        mo.addChild(idField);

        String raw = "ABCDEF12-3456-7890-ABCD-EF1234567890";

        // Before freeze: plain string field preserves case
        DataObject row1 = new DataObject(mo);
        driver.callParseField(row1, idField, singleStringResultSet(raw), 1);
        assertEquals(raw, row1._getObjectAttribute("externalId"));

        // Mutate before freeze: mark as @dbColumnType = uuid -> must switch to lowercase UUID read mode
        StringAttribute colType = new StringAttribute("dbColumnType");
        colType.setValue("uuid");
        idField.addChild(colType);

        DataObject row2 = new DataObject(mo);
        driver.callParseField(row2, idField, singleStringResultSet(raw), 1);
        assertEquals(raw.toLowerCase(), row2._getObjectAttribute("externalId"));

        // After freeze: cached read plan still uses lowercase UUID mode
        mo.freeze();
        DataObject row3 = new DataObject(mo);
        driver.callParseField(row3, idField, singleStringResultSet(raw), 1);
        assertEquals(raw.toLowerCase(), row3._getObjectAttribute("externalId"));
    }

    @Test
    @SuppressWarnings("unchecked")
    public void driverDoesNotPinMetadataAfterReload() throws Exception {
        TestDriver longLivedDriver = new TestDriver();
        WeakReference<MetaObject>[] moRefHolder = new WeakReference[1];
        WeakReference<MetaField>[] mfRefHolder = new WeakReference[1];

        populateAndDropMetadata(longLivedDriver, moRefHolder, mfRefHolder);

        for (int i = 0; i < 40 && (moRefHolder[0].get() != null || mfRefHolder[0].get() != null); i++) {
            System.gc();
            Thread.sleep(25);
        }

        // Keep driver strongly alive past the GC loop
        assertNotNull(longLivedDriver);
        assertNull("GenericSQLDriver must not retain MetaObject across reloads", moRefHolder[0].get());
        assertNull("GenericSQLDriver must not retain MetaField across reloads", mfRefHolder[0].get());
    }

    private static void populateAndDropMetadata(
            TestDriver driver,
            WeakReference<MetaObject>[] moRefHolder,
            WeakReference<MetaField>[] mfRefHolder) throws Exception {
        EntityMetaObject mo = new EntityMetaObject("TransientEntity");
        StringField f = new StringField("sku");
        mo.addChild(f);
        mo.freeze();

        DataObject row = new DataObject(mo);
        driver.callParseField(row, f, singleStringResultSet("SKU-1"), 1);
        assertEquals("SKU-1", row._getObjectAttribute("sku"));

        moRefHolder[0] = new WeakReference<>(mo);
        mfRefHolder[0] = new WeakReference<>(f);
    }
}
