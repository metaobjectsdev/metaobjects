package com.metaobjects.registry;

import com.metaobjects.MetaData;
import com.metaobjects.MetaDataException;
import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/** A registered class is built with the widest of the three constructors it may have, every time. */
public class CreateInstanceConstructorTest {

    public static class ByName extends MetaData {
        public ByName(String name) { super("probe", "byName", name); }
    }

    public static class BySubType extends MetaData {
        public BySubType(String name) { super("probe", "wrong", name); }
        public BySubType(String subType, String name) { super("probe", subType, name); }
    }

    public static class ByType extends MetaData {
        public ByType(String subType, String name) { super("probe", "wrong", name); }
        public ByType(String type, String subType, String name) { super(type, subType, name); }
    }

    public static class WithNone extends MetaData {
        public WithNone(int size) { super("probe", "withNone", "n" + size); }
    }

    private static MetaDataRegistry registryOf(Class<? extends MetaData> type, String subType) {
        MetaDataRegistry registry = new MetaDataRegistry();
        registry.registerType(type, def -> def.type("probe").subType(subType).description("probe"));
        return registry;
    }

    @Test
    public void eachClassIsBuiltWithItsWidestConstructorOnEveryCall() {
        Object[][] cases = {{ByName.class, "byName"}, {BySubType.class, "bySubType"}, {ByType.class, "byType"}};
        for (Object[] c : cases) {
            @SuppressWarnings("unchecked")
            MetaDataRegistry registry = registryOf((Class<? extends MetaData>) c[0], (String) c[1]);
            MetaData first = registry.createInstance("probe", (String) c[1], "one");
            MetaData second = registry.createInstance("probe", (String) c[1], "two");
            assertNotSame(first, second);
            assertEquals(c[0], first.getClass());
            assertEquals("probe." + c[1] + " one", first.getType() + "." + first.getSubType() + " " + first.getName());
            assertEquals("probe." + c[1] + " two", second.getType() + "." + second.getSubType() + " " + second.getName());
        }
    }

    @Test
    public void aClassWithNoUsableConstructorAndABadNameAreRefusedOnEveryCall() {
        MetaDataRegistry none = registryOf(WithNone.class, "withNone");
        MetaDataRegistry byName = registryOf(ByName.class, "byName");
        for (int round = 0; round < 2; round++) {
            refuses(none, "withNone", "ok");
            refuses(byName, "byName", "not a name");
        }
    }

    private static void refuses(MetaDataRegistry registry, String subType, String name) {
        try {
            registry.createInstance("probe", subType, name);
            fail("expected a refusal");
        } catch (MetaDataException e) {
            assertTrue(e.getMessage(), e.getMessage().contains("Failed to create instance of type: probe." + subType));
        }
    }
}
