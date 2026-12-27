package com.metaobjects.renames;

import com.metaobjects.ErrorCode;
import com.metaobjects.MetaDataException;
import com.metaobjects.attr.StringAttribute;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.MetaDataSource;
import com.metaobjects.registry.MetaDataRegistry;
import com.metaobjects.registry.MetaDataTypeProvider;
import com.metaobjects.source.MetaSource;
import org.junit.Test;

import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/** {@code @renamedFrom} (ADR-0076): the old-name grammar, and a project's own marked attribute. */
public class RenamedFromTest {

    /** A project's own source, written as a project would write it. */
    public static final class QueueSource extends MetaSource {
        public QueueSource(String name) {
            super("queue", name);
        }
    }

    private static final MetaDataTypeProvider QUEUE_PROVIDER = new MetaDataTypeProvider() {
        @Override public String getProviderId() { return "example-queue"; }
        @Override public String[] getDependencies() { return new String[]{"core-types"}; }
        @Override public String getDescription() { return "A project's own source.queue."; }
        @Override public void registerTypes(MetaDataRegistry registry) {
            registry.registerType(QueueSource.class, def -> {
                def.type("source").subType("queue").description("A queue an object is read from.");
                def.optionalAttributeWithConstraints("queue")
                   .ofType(StringAttribute.SUBTYPE_STRING).names("broker.queue").asSingle();
                def.optionalAttributeWithConstraints("group")
                   .ofType(StringAttribute.SUBTYPE_STRING).asSingle();
            });
        }
    };

    private static MetaDataException loadFailure(String renamedFrom) {
        String json = "{\"metadata.root\":{\"package\":\"acme\",\"children\":[{\"object.entity\":{\"name\":\"Order\","
                + "\"children\":[{\"source.queue\":{\"@queue\":\"orders\",\"@group\":\"g\",\"@renamedFrom\":" + renamedFrom + "}},"
                + "{\"field.string\":{\"name\":\"id\"}},{\"identity.primary\":{\"@fields\":\"id\"}}]}}]}}";
        LoaderOptions opts = LoaderOptions.create(false, false, true);
        opts.setProviders(List.of(QUEUE_PROVIDER));
        MetaDataLoader loader = new MetaDataLoader(opts, MetaDataLoader.SUBTYPE_MANUAL, "renames");
        try {
            loader.load(List.of(new InMemoryStringSource(json, "meta.json", MetaDataSource.MetaDataFormat.JSON)));
        } catch (MetaDataException e) {
            return e;
        }
        return loader.getErrors().isEmpty() ? null : loader.getErrors().get(0);
    }

    @Test
    public void aProjectsMarkedAttributeIsAKey() {
        assertNull(loadFailure("{\"queue\":\"main.old-orders\"}"));
    }

    @Test
    public void anUnmarkedAttributeIsRefusedWithTheLegalKeys() {
        MetaDataException e = loadFailure("{\"group\":\"old\"}");
        assertEquals(ErrorCode.ERR_BAD_ATTR_VALUE, e.getCode().orElse(null));
        assertTrue(e.getMessage(), e.getMessage().contains(
                "source.queue of 'acme::Order' attribute '@renamedFrom' has the key 'group', "
                        + "which is not a name of this item. Legal keys: queue."));
    }

    @Test
    public void aValueThatIsNotAMapIsRefusedOnce() {
        MetaDataException e = loadFailure("\"old\"");
        assertEquals(ErrorCode.ERR_BAD_ATTR_VALUE, e.getCode().orElse(null));
        assertTrue(e.getMessage(), e.getMessage().contains(
                "attribute '@renamedFrom' must be of type 'properties' but got string"));
    }

    @Test
    public void aMarkThatIsNotAllowedIsRefused() {
        for (String form : new String[]{"", "a..b", "a-b", ".a"}) {
            assertThrows(IllegalStateException.class, () -> new com.metaobjects.validation.NameFacet(form));
        }
    }

    @Test
    public void readsOldNames() {
        assertEquals(List.of(List.of("public", "customers", "email")),
                RenamedFrom.parseOldNames("public.customers.email"));
        assertEquals(List.of(List.of("a", "b"), List.of("c", "d")), RenamedFrom.parseOldNames(" a.b ,  c.d "));
        assertEquals(List.of(List.of("a.b", "c,d", "say \"x\"")),
                RenamedFrom.parseOldNames("\"a.b\".\"c,d\".\"say \"\"x\"\"\""));
        assertEquals(List.of(List.of("a", " b ")), RenamedFrom.parseOldNames("a . \" b \" "));
    }

    @Test
    public void refusesTextThatIsNotAListOfNames() {
        for (String text : new String[]{"", "a..b", "a,", ",a", "\"a", "a\"b\"", "\"a\"b", "\"\""}) {
            assertNull(text, RenamedFrom.parseOldNames(text));
        }
    }

    @Test
    public void writesAnOldNameBack() {
        List<String> parts = List.of("a.b", "c,d", "say \"x\"", " e ", "plain");
        String written = RenamedFrom.formatOldName(parts);
        assertEquals("\"a.b\".\"c,d\".\"say \"\"x\"\"\".\" e \".plain", written);
        assertEquals(List.of(parts), RenamedFrom.parseOldNames(written));
    }
}
