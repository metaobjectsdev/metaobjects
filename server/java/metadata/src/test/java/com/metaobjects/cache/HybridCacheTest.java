package com.metaobjects.cache;

import org.junit.Test;

import java.lang.ref.WeakReference;
import java.util.Optional;

import static org.junit.Assert.*;

public class HybridCacheTest {

    /** A key whose string form is not its identity, as a class loaded twice has. */
    private record Key(String text, int id) {
        @Override public String toString() { return text; }
    }

    @Test
    public void readsAStringKeyByEitherGetter() {
        HybridCache cache = new HybridCache();
        cache.put("k", "v");
        String equalKey = new String("k");
        assertEquals("v", cache.get((Object) equalKey));
        assertEquals(Optional.of("v"), cache.get(equalKey, String.class));
        assertEquals("a value of another type is not returned", Optional.empty(), cache.get("k", Integer.class));
    }

    @Test
    public void countsHitsAndMisses() {
        HybridCache cache = new HybridCache();
        cache.put("k", "v");
        cache.get((Object) "k");
        cache.get("k", String.class);
        cache.get((Object) "absent");
        CacheStrategy.CacheStats stats = cache.getStats().orElseThrow();
        assertEquals(2, stats.hitCount());
        assertEquals(1, stats.missCount());
    }

    @Test
    public void aReadDoesNotRetainItsKey() {
        HybridCache cache = new HybridCache();
        for (int i = 0; i < 100; i++) cache.get((Object) ("absent" + i));
        assertEquals(0, cache.getOptimizationStats().internedKeysSize());
    }

    @Test
    public void removingByObjectKeyRemovesTheStringEntryItNames() {
        HybridCache cache = new HybridCache();
        cache.put("k", "v");
        assertEquals("v", cache.remove((Object) new Key("k", 1)));
        assertNull(cache.get((Object) "k"));
        assertFalse(cache.containsKey("k"));
        assertTrue(cache.isEmpty());
    }

    /** The entry is found by the key's string form after the key itself has been collected. */
    @Test
    public void anObjectKeyIsHeldWeakly() throws InterruptedException {
        HybridCache cache = new HybridCache();
        WeakReference<Object> key = new WeakReference<>(putUnderNewKey(cache));
        for (int i = 0; i < 100 && key.get() != null; i++) {
            System.gc();
            Thread.sleep(10);
        }
        assertNull("the cache kept its key alive", key.get());
        assertEquals("v", cache.get(new Key("weak", 2)));
    }

    private static Object putUnderNewKey(HybridCache cache) {
        Object key = new Key("weak", 1);
        cache.put(key, "v");
        assertEquals("v", cache.get(key));
        return key;
    }
}
