package com.metaobjects.timers;

import org.junit.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * Core guarantees for {@link TimerRegistry} and {@link CallTimers}: fixed-size 100-bucket records,
 * percentiles within 9%, concurrency with zero lost calls, overflow row, throwing call passthrough,
 * non-resetting snapshots, fail-safe internals, one-line hand helper, and single-layer timing.
 */
public class CallTimersTest {

    private static TimerRegistry.SnapshotRow findRow(List<TimerRegistry.SnapshotRow> rows, String name, String kind) {
        for (TimerRegistry.SnapshotRow r : rows) {
            if (name.equals(r.name()) && kind.equals(r.kind())) return r;
        }
        return null;
    }

    private static long sumBuckets(long[] buckets) {
        long s = 0;
        for (long b : buckets) s += b;
        return s;
    }

    @Test
    public void constantsAndPercentilesWithinNinePercent() {
        assertEquals(10_000, TimerRegistry.MAX_TIMER_NAMES);
        assertEquals(100, TimerRegistry.TIMER_BUCKET_COUNT);
        assertEquals("__other__", TimerRegistry.OVERFLOW_TIMER_NAME);
        assertEquals("overflow", TimerRegistry.OVERFLOW_TIMER_KIND);

        TimerRegistry reg = new TimerRegistry();
        for (int i = 1; i <= 1000; i++) {
            reg.record("acme::parcels::Parcel", "list", i, i % 10 == 0);
        }
        List<TimerRegistry.SnapshotRow> snap = reg.snapshot();
        assertEquals(1, snap.size());
        TimerRegistry.SnapshotRow row = snap.get(0);
        assertEquals(1000L, row.calls());
        assertEquals(100L, row.failed());
        assertEquals(500_500.0, row.totalMs(), 0.001);
        assertEquals(1.0, row.minMs(), 0.001);
        assertEquals(1000.0, row.maxMs(), 0.001);
        assertEquals(TimerRegistry.TIMER_BUCKET_COUNT, row.buckets().length);
        assertEquals(1000L, sumBuckets(row.buckets()));
        assertTrue(row.minMs() <= row.p50Ms() && row.p50Ms() <= row.p95Ms() && row.p95Ms() <= row.p99Ms() && row.p99Ms() <= row.maxMs());
        assertTrue(Math.abs(row.p50Ms() - 500.0) / 500.0 < 0.09);
        assertTrue(Math.abs(row.p95Ms() - 950.0) / 950.0 < 0.09);
        assertTrue(Math.abs(row.p99Ms() - 990.0) / 990.0 < 0.09);
    }

    @Test
    public void singleSampleProducesExactPercentiles() {
        TimerRegistry reg = new TimerRegistry();
        reg.record("acme::parcels::Parcel", "get", 42.5, false);
        TimerRegistry.SnapshotRow row = reg.snapshot().get(0);
        assertEquals(42.5, row.minMs(), 0.0001);
        assertEquals(42.5, row.p50Ms(), 0.0001);
        assertEquals(42.5, row.p95Ms(), 0.0001);
        assertEquals(42.5, row.p99Ms(), 0.0001);
        assertEquals(42.5, row.maxMs(), 0.0001);
    }

    @Test
    public void manyThreadsLoseNoCallOnSharedRowAndAcrossCapOverflow() throws Exception {
        int threads = 8;
        int perThread = 2_000;
        TimerRegistry reg = new TimerRegistry(10);
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        CountDownLatch start = new CountDownLatch(1);
        try {
            List<Future<?>> futures = new ArrayList<>();
            for (int t = 0; t < threads; t++) {
                final int tid = t;
                futures.add(pool.submit(() -> {
                    start.await();
                    for (int i = 0; i < perThread; i++) {
                        boolean fail = (i % 10) == 0;
                        reg.record("acme::orders::Order", "create", (i % 50) + 1, fail);
                        // Also hammer distinct names past maxNames=10 concurrently
                        reg.record("acme::dyn::Name" + ((tid * 100) + (i % 25)), "op", 2.0, false);
                    }
                    return null;
                }));
            }
            start.countDown();
            for (Future<?> f : futures) f.get();
        } finally {
            pool.shutdownNow();
        }

        TimerRegistry.SnapshotRow order = findRow(reg.snapshot(), "acme::orders::Order", "create");
        assertNotNull(order);
        assertEquals((long) threads * perThread, order.calls());
        assertEquals((long) threads * (perThread / 10), order.failed());
        assertEquals((long) threads * perThread, sumBuckets(order.buckets()));

        // Distinct tracked records never exceed maxNames and total calls across all rows are exact.
        assertEquals(10, reg.size());
        long totalCalls = 0;
        for (TimerRegistry.SnapshotRow r : reg.snapshot()) {
            totalCalls += r.calls();
            assertEquals(r.calls(), sumBuckets(r.buckets()));
        }
        assertEquals((long) threads * perThread * 2L, totalCalls);
        assertNotNull(findRow(reg.snapshot(), TimerRegistry.OVERFLOW_TIMER_NAME, TimerRegistry.OVERFLOW_TIMER_KIND));
    }

    @Test
    public void readingNeverResetsAndSnapshotsAreIsolated() {
        TimerRegistry reg = new TimerRegistry();
        reg.record("acme::orders::Order", "get", 5.0, false);
        List<TimerRegistry.SnapshotRow> first = reg.snapshot();
        List<TimerRegistry.SnapshotRow> second = reg.snapshot();
        assertEquals(first.get(0).calls(), second.get(0).calls());
        first.get(0).buckets()[0] = 999_999L;

        reg.record("acme::orders::Order", "get", 10.0, true);
        TimerRegistry.SnapshotRow third = reg.snapshot().get(0);
        assertEquals(2L, third.calls());
        assertEquals(1L, third.failed());
        assertEquals(15.0, third.totalMs(), 0.001);
        assertEquals(2L, sumBuckets(third.buckets()));
    }

    @Test
    public void overflowRowCollectsNamesBeyondCapWhileTrackedNamesKeepRecording() {
        TimerRegistry reg = new TimerRegistry(4);
        for (int i = 0; i < 10; i++) {
            reg.record("acme::Entity" + i, "get", i + 1, i == 7);
        }
        reg.record("acme::Entity0", "get", 20.0, false);

        assertEquals(4, reg.size());
        List<TimerRegistry.SnapshotRow> snap = reg.snapshot();
        assertEquals(5, snap.size());
        assertEquals(2L, findRow(snap, "acme::Entity0", "get").calls());
        TimerRegistry.SnapshotRow overflow = findRow(snap, TimerRegistry.OVERFLOW_TIMER_NAME, TimerRegistry.OVERFLOW_TIMER_KIND);
        assertNotNull(overflow);
        assertEquals(6L, overflow.calls());
        assertEquals(1L, overflow.failed());
    }

    @Test
    public void throwingCallCountsFailureAndPassesExactExceptionUnchanged() {
        TimerRegistry reg = new TimerRegistry();
        IllegalStateException boom = new IllegalStateException("expected failure");
        try {
            reg.timed("acme::ship::Shipment", "dispatch", () -> { throw boom; });
            fail("expected exception");
        } catch (IllegalStateException caught) {
            assertSame(boom, caught);
        }

        AssertionError err = new AssertionError("error failure");
        try {
            reg.timedRun("acme::ship::Shipment", "dispatch", () -> { throw err; });
            fail("expected error");
        } catch (AssertionError caught) {
            assertSame(err, caught);
        }

        TimerRegistry.SnapshotRow row = findRow(reg.snapshot(), "acme::ship::Shipment", "dispatch");
        assertNotNull(row);
        assertEquals(2L, row.calls());
        assertEquals(2L, row.failed());
    }

    @Test
    public void brokenTimerClockNeverMakesTimedCallFail() {
        AtomicLong calls = new AtomicLong();
        TimerRegistry reg = new TimerRegistry(10, () -> {
            if (calls.incrementAndGet() > 1) throw new RuntimeException("clock exploded");
            return 1000L;
        });
        assertEquals("ok", reg.timed("acme::ship::Shipment", "check", () -> "ok"));
        assertEquals("ok2", reg.timed(null, null, () -> "ok2"));
    }

    @Test
    public void handHelperWorksWithSettingOffAndLayersDoNotDoubleTime() {
        String tag = "acme::manual::Step_" + System.nanoTime();
        assertEquals(Integer.valueOf(42), CallTimers.timed(tag, "run", () -> 42));
        TimerRegistry.SnapshotRow manual = findRow(CallTimers.snapshot(), tag, "run");
        assertNotNull(manual);
        assertEquals(1L, manual.calls());
        assertEquals(0L, manual.failed());

        // Outer generated layer suppresses inner automatic layer (timed once, not twice)
        String outer = "acme::layer::Outer_" + System.nanoTime();
        String inner = "acme::layer::Inner_" + System.nanoTime();
        assertEquals("res", CallTimers.timedLayer(outer, "list",
            () -> CallTimers.timedLayer(inner, "list", () -> "res")));
        assertEquals(1L, findRow(CallTimers.snapshot(), outer, "list").calls());
        assertNull(findRow(CallTimers.snapshot(), inner, "list"));

        // Exception inside outer layer cleans up ThreadLocal so subsequent call still times
        try {
            CallTimers.timedLayer(outer, "fail", () -> { throw new IllegalArgumentException("bad"); });
            fail("expected exception");
        } catch (IllegalArgumentException ignored) {
            // expected
        }
        assertEquals(1L, findRow(CallTimers.snapshot(), outer, "fail").failed());
        CallTimers.timedLayerRun(inner, "after", () -> {});
        assertEquals(1L, findRow(CallTimers.snapshot(), inner, "after").calls());

        // Hand-written timed() suppresses automatic inner layer too, while explicit nested timed() records both
        String hand = "acme::hand::Op_" + System.nanoTime();
        String sub = "acme::hand::Sub_" + System.nanoTime();
        String autoInner = "acme::hand::Auto_" + System.nanoTime();
        CallTimers.timed(hand, "outer", () -> {
            CallTimers.timedLayerRun(autoInner, "db", () -> {});
            return CallTimers.timed(sub, "inner", () -> "done");
        });
        assertEquals(1L, findRow(CallTimers.snapshot(), hand, "outer").calls());
        assertEquals(1L, findRow(CallTimers.snapshot(), sub, "inner").calls());
        assertNull(findRow(CallTimers.snapshot(), autoInner, "db"));
    }
}
