package com.metaobjects.source;

import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Test;

import java.util.Collections;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

/** Which entity's table an extending entity stores its rows in. */
public class SharedTableTest extends SharedRegistryTestBase {

    private static final String TABLE = "{ \"source.rdb\": { \"@table\": \"orders\" } }";
    private static final String VIEW =
        "{ \"source.rdb\": { \"@role\": \"replica\", \"@kind\": \"view\", \"@view\": \"v_order_listing\" } }";
    private static final String DERIVED = "{ \"field.string\": { \"name\": \"noteCopy\", \"children\": ["
        + "{ \"origin.passthrough\": { \"@from\": \"Order.note\" } }] } }";

    @Test
    public void anExtensionThatAddsOnlyAViewSharesTheTable() throws Exception {
        assertEquals("acme::Order", owner("OrderListing", "", VIEW, DERIVED));
        assertEquals("acme::Order", owner("OrderListing", "", TABLE, VIEW, DERIVED));
        assertNull(owner("Order", "", VIEW));
    }

    @Test
    public void aChainOfExtensionsSharesTheTableOfTheEntityAtTheTop() throws Exception {
        String wide = ", { \"object.entity\": { \"name\": \"Wide\", \"extends\": \"OrderListing\", \"children\": ["
            + "{ \"source.rdb\": { \"@role\": \"replica\", \"@kind\": \"view\", \"@view\": \"v_wide\" } }] } }";
        assertEquals("acme::Order", owner("Wide", wide, VIEW));
    }

    @Test
    public void anExtensionThatStoresSomethingOfItsOwnDoesNotShare() throws Exception {
        for (String own : new String[] {
            "{ \"field.string\": { \"name\": \"extra\" } }",
            "{ \"field.string\": { \"name\": \"note\", \"@column\": \"remark\" } }",
            "{ \"field.string\": { \"name\": \"note\", \"@maxLength\": 10 } }",
            "{ \"index.lookup\": { \"name\": \"byNote\", \"@fields\": \"note\" } }",
            "{ \"source.rdb\": { \"@table\": \"order_listings\" } }",
        }) {
            assertNull(own, owner("OrderListing", "", VIEW, own));
        }
    }

    /** The name of the entity whose table {@code of} shares, with {@code children} on {@code OrderListing}. */
    private String owner(String of, String more, String... children) throws Exception {
        String json = "{ \"metadata.root\": { \"package\": \"acme\", \"children\": ["
            + "{ \"object.entity\": { \"name\": \"Order\", \"children\": [" + TABLE + ","
            + "{ \"field.long\": { \"name\": \"id\" } }, { \"field.string\": { \"name\": \"note\" } },"
            + "{ \"identity.primary\": { \"name\": \"id\", \"@fields\": \"id\" } }] } },"
            + "{ \"object.entity\": { \"name\": \"OrderListing\", \"extends\": \"Order\", \"children\": ["
            + String.join(",", children) + "] } }" + more + "] } }";
        MetaDataLoader loader = createTestLoader("shared-table", Collections.emptyList());
        loader.load(List.of(new InMemoryStringSource(json, "shared-table.json")));
        MetaObject base = SharedTable.baseOf(loader.getMetaObjectByName("acme::" + of));
        return base == null ? null : base.getName();
    }
}
