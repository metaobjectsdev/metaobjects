package com.metaobjects.object;

import com.metaobjects.attr.StringAttribute;
import com.metaobjects.field.MetaField;
import com.metaobjects.field.StringField;
import com.metaobjects.object.data.DataObject;
import org.junit.Test;

import javax.tools.JavaCompiler;
import javax.tools.SimpleJavaFileObject;
import javax.tools.StandardJavaFileManager;
import javax.tools.StandardLocation;
import javax.tools.ToolProvider;
import java.io.File;
import java.lang.ref.WeakReference;
import java.lang.reflect.Method;
import java.net.URI;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collections;

import static org.junit.Assert.*;

/**
 * Verifies that hot-path caches in {@link com.metaobjects.MetaData}, {@link MetaObject},
 * and {@link AbstractObjectRepresentation}:
 * <ol>
 *   <li>never serve stale values when metadata is mutated before {@code freeze()}, and</li>
 *   <li>do not pin dynamically loaded {@link Class} instances after a classloader reload.</li>
 * </ol>
 */
public class HotPathCacheLifecycleTest {

    public static final class DummyAdapter implements ObjectAdapter {
        @Override
        public Object newInstance(MetaObject mo) {
            return new Object();
        }

        @Override
        public Object getValue(MetaObject mo, MetaField mf, Object obj) {
            return "adapted";
        }

        @Override
        public void setValue(MetaObject mo, MetaField mf, Object obj, Object val) {
        }
    }

    private static final class ExposedEntityMetaObject extends EntityMetaObject {
        ExposedEntityMetaObject(String name) {
            super(name);
        }

        ObjectAdapter callResolveAdapter() {
            return resolveAdapter();
        }

        boolean callHasGetterMethod(MetaField f, Class<?> cls) {
            return hasGetterMethod(f, cls);
        }

        boolean callHasSetterMethod(MetaField f, Class<?> cls) {
            return hasSetterMethod(f, cls);
        }

        Method callRetrieveGetterMethod(MetaField f, Class<?> cls) {
            return retrieveGetterMethod(f, cls);
        }

        Method callRetrieveSetterMethod(MetaField f, Class<?> cls) {
            return retrieveSetterMethod(f, cls);
        }
    }

    private static final class ExposedDataObject extends DataObject {
        ExposedDataObject(MetaObject mo) {
            super(mo);
        }

        boolean isPropTrue(String name) {
            return _isObjectPropertyTrue(name);
        }

        String getProp(String name) {
            return _getObjectProperty(name);
        }

        void setProp(String name, String value) {
            _setObjectProperty(name, value);
        }
    }

    @Test
    public void preFreezeFieldAndAttributeMutationsAreVisible() {
        EntityMetaObject parent = new EntityMetaObject("Parent");
        EntityMetaObject child = new EntityMetaObject("Child");
        child.setSuperData(parent);

        // Query misses BEFORE freeze
        assertFalse(child.hasMetaField("title"));
        assertNull(child.findMetaFieldOrNull("title"));
        assertFalse(child.hasMetaField("inheritedCode"));
        assertFalse(child.hasMetaAttr("customTag"));

        // Mutate before freeze: add local field, inherited field, and attribute
        StringField title = new StringField("title");
        child.addChild(title);
        StringField inherited = new StringField("inheritedCode");
        parent.addChild(inherited);
        StringAttribute tag = new StringAttribute("customTag");
        tag.setValue("v1");
        child.addChild(tag);

        assertTrue(child.hasMetaField("title"));
        assertSame(title, child.findMetaFieldOrNull("title"));
        assertSame(title, child.getMetaField("title"));
        assertTrue(child.hasMetaField("inheritedCode"));
        assertSame(inherited, child.findMetaFieldOrNull("inheritedCode"));
        assertTrue(child.hasMetaAttr("customTag"));
        assertEquals("v1", child.getMetaAttr("customTag").getValueAsString());

        // Mutate attribute value in-place before freeze
        tag.setValue("v2");
        assertEquals("v2", child.getMetaAttr("customTag").getValueAsString());

        // After freeze, cached lookups return the same values
        parent.freeze();
        child.freeze();
        assertSame(title, child.findMetaFieldOrNull("title"));
        assertSame(inherited, child.findMetaFieldOrNull("inheritedCode"));
        assertEquals("v2", child.getMetaAttr("customTag").getValueAsString());
    }

    @Test
    public void preFreezeObjectAdapterMutationIsVisible() {
        ExposedEntityMetaObject mo = new ExposedEntityMetaObject("Adaptable");

        // Query when @objectAdapter is absent BEFORE freeze
        assertNull(mo.callResolveAdapter());

        // Attach @objectAdapter before freeze — must NOT stay stuck on NO_ADAPTER
        StringAttribute attr = new StringAttribute(AbstractObjectRepresentation.ATTR_OBJECT_ADAPTER);
        attr.setValue(DummyAdapter.class.getName());
        mo.addChild(attr);

        ObjectAdapter beforeFreeze = mo.callResolveAdapter();
        assertNotNull(beforeFreeze);
        assertTrue(beforeFreeze instanceof DummyAdapter);

        // Freeze and verify adapter is cached and returned consistently
        mo.freeze();
        ObjectAdapter firstFrozen = mo.callResolveAdapter();
        ObjectAdapter secondFrozen = mo.callResolveAdapter();
        assertNotNull(firstFrozen);
        assertSame(firstFrozen, secondFrozen);
    }

    @Test
    public void dataObjectBaseSetAndGetAfterFastPath() {
        EntityMetaObject mo = new EntityMetaObject("Item");
        StringField name = new StringField("name");
        mo.addChild(name);
        mo.freeze();

        ExposedDataObject obj = new ExposedDataObject(mo);
        obj._setObjectAttribute("name", "alpha");
        assertEquals("alpha", obj._getObjectAttribute("name"));
        obj._setObjectAttribute("name", "beta");
        assertEquals("beta", obj._getObjectAttribute("name"));
        assertNull(obj.getProp("missing"));
        assertFalse(obj.isPropTrue("flag"));
        obj.setProp("flag", "true");
        assertTrue(obj.isPropTrue("flag"));
        assertEquals("true", obj.getProp("flag"));
    }

    public static final class LivePojo {
        private String label;

        public String getLabel() {
            return label;
        }

        public void setLabel(String label) {
            this.label = label;
        }
    }

    @Test
    public void cachedAccessorsSurviveGcWhileClassIsReachable() throws Exception {
        ExposedEntityMetaObject mo = new ExposedEntityMetaObject("LiveHost");
        StringField f = new StringField("label");
        mo.addChild(f);
        mo.freeze();

        WeakReference<Method> getter = new WeakReference<>(mo.callRetrieveGetterMethod(f, LivePojo.class));
        WeakReference<Method> setter = new WeakReference<>(mo.callRetrieveSetterMethod(f, LivePojo.class));

        for (int i = 0; i < 5; i++) {
            System.gc();
            Thread.sleep(25);
        }

        assertNotNull("cached getter must survive GC", getter.get());
        assertNotNull("cached setter must survive GC", setter.get());
        assertSame(getter.get(), mo.callRetrieveGetterMethod(f, LivePojo.class));
        assertSame(setter.get(), mo.callRetrieveSetterMethod(f, LivePojo.class));
    }

    /** A loader that only calls {@code init()} never freezes its tree; lookups must still be reused. */
    @Test
    public void accessorsAndAdapterAreReusedOnAnUnfrozenTree() {
        ExposedEntityMetaObject mo = new ExposedEntityMetaObject("UnfrozenHost");
        StringField f = new StringField("label");
        mo.addChild(f);
        StringAttribute attr = new StringAttribute(AbstractObjectRepresentation.ATTR_OBJECT_ADAPTER);
        attr.setValue(DummyAdapter.class.getName());
        mo.addChild(attr);
        assertFalse(mo.isFrozen());

        // Class.getMethod returns a new copy per call, so one instance proves one lookup.
        assertSame(mo.callRetrieveGetterMethod(f, LivePojo.class), mo.callRetrieveGetterMethod(f, LivePojo.class));
        assertSame(mo.callRetrieveSetterMethod(f, LivePojo.class), mo.callRetrieveSetterMethod(f, LivePojo.class));
        assertSame(mo.callResolveAdapter(), mo.callResolveAdapter());
    }

    @Test
    public void methodFlagCacheDoesNotPinUnloadedClasses() throws Exception {
        ExposedEntityMetaObject mo = new ExposedEntityMetaObject("DynamicHost");
        StringField f = new StringField("label");
        mo.addChild(f);
        mo.freeze();

        Path tmpDir = Files.createTempDirectory("mo-gc-class-test");
        try {
            JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
            assertNotNull("JDK compiler required", compiler);
            String src = "public class EphemeralPojo { private String label; "
                    + "public String getLabel() { return label; } "
                    + "public void setLabel(String l) { this.label = l; } }";
            SimpleJavaFileObject file = new SimpleJavaFileObject(
                    URI.create("string:///EphemeralPojo.java"), SimpleJavaFileObject.Kind.SOURCE) {
                @Override
                public CharSequence getCharContent(boolean ignoreEncodingErrors) {
                    return src;
                }
            };
            try (StandardJavaFileManager fm = compiler.getStandardFileManager(null, null, null)) {
                fm.setLocation(StandardLocation.CLASS_OUTPUT, Collections.singletonList(tmpDir.toFile()));
                Boolean ok = compiler.getTask(null, fm, null, null, null, Collections.singletonList(file)).call();
                assertEquals(Boolean.TRUE, ok);
            }

            WeakReference<Class<?>> classRef = loadAndQueryDynamicClass(tmpDir.toFile(), mo, f);

            // Force GC while keeping `mo` and `f` strongly reachable
            for (int i = 0; i < 40 && classRef.get() != null; i++) {
                System.gc();
                Thread.sleep(25);
            }

            // Keep mo and f strongly alive past the GC loop
            assertTrue(mo.isFrozen());
            assertTrue(f.isFrozen());
            assertNull("Method flag cache must not pin unloaded Class instances", classRef.get());
        } finally {
            Files.walk(tmpDir)
                    .sorted((a, b) -> b.compareTo(a))
                    .forEach(p -> p.toFile().delete());
        }
    }

    private static WeakReference<Class<?>> loadAndQueryDynamicClass(
            File classesDir, ExposedEntityMetaObject mo, MetaField f) throws Exception {
        try (URLClassLoader loader = new URLClassLoader(new URL[] { classesDir.toURI().toURL() }, null)) {
            Class<?> dyn = loader.loadClass("EphemeralPojo");
            assertTrue(mo.callHasGetterMethod(f, dyn));
            assertTrue(mo.callHasSetterMethod(f, dyn));
            return new WeakReference<>(dyn);
        }
    }
}
