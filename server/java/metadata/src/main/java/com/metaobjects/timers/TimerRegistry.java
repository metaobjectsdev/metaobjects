package com.metaobjects.timers;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/**
 * Fixed-memory, thread-safe, monotonic-counter call timer registry. Mirrors TypeScript's
 * {@code TimerRegistry}: 100 logarithmic histogram buckets, 10,000-name cap with one overflow
 * row, non-resetting snapshots, and fail-safe recording that never causes a timed call to fail.
 */
public final class TimerRegistry {

    public static final int MAX_TIMER_NAMES = 10_000;
    public static final String OVERFLOW_TIMER_NAME = "__other__";
    public static final String OVERFLOW_TIMER_KIND = "overflow";
    public static final int TIMER_BUCKET_COUNT = 100;

    private static final double BUCKET_MIN_MS = 0.01;
    private static final double BUCKET_RATIO = 1.185;
    private static final double LOG_BUCKET_MIN = Math.log(BUCKET_MIN_MS);
    private static final double INV_LOG_RATIO = 1.0 / Math.log(BUCKET_RATIO);
    private static final int LAST_BUCKET = TIMER_BUCKET_COUNT - 1;
    private static final double[] BUCKET_MIDPOINTS = new double[TIMER_BUCKET_COUNT];

    static {
        BUCKET_MIDPOINTS[0] = BUCKET_MIN_MS * 0.5;
        for (int i = 1; i < LAST_BUCKET; i++) {
            BUCKET_MIDPOINTS[i] = BUCKET_MIN_MS * Math.pow(BUCKET_RATIO, i - 0.5);
        }
        BUCKET_MIDPOINTS[LAST_BUCKET] = BUCKET_MIN_MS * Math.pow(BUCKET_RATIO, LAST_BUCKET - 1);
    }

    /** Immutable cumulative snapshot of one timer record. Reading never resets counters. */
    public record SnapshotRow(
        String name, String kind, long calls, long failed, double totalMs,
        double minMs, double maxMs, double p50Ms, double p95Ms, double p99Ms,
        long[] buckets, long lastChangedAt
    ) {}

    private static final class Record {
        final String name;
        final String kind;
        long calls;
        long failed;
        double totalMs;
        double minMs = Double.POSITIVE_INFINITY;
        double maxMs;
        final long[] buckets = new long[TIMER_BUCKET_COUNT];
        long lastChangedAt;

        Record(String name, String kind) {
            this.name = name;
            this.kind = kind;
        }

        synchronized void add(double ms, boolean isFailed, long nowMs) {
            calls++;
            if (isFailed) failed++;
            totalMs += ms;
            if (ms < minMs) minMs = ms;
            if (ms > maxMs) maxMs = ms;
            buckets[bucketIndex(ms)]++;
            lastChangedAt = nowMs;
        }

        synchronized SnapshotRow toSnapshot() {
            double min = calls > 0 ? minMs : 0.0;
            return new SnapshotRow(
                name, kind, calls, failed, totalMs, min, maxMs,
                percentile(buckets, calls, 0.5, min, maxMs),
                percentile(buckets, calls, 0.95, min, maxMs),
                percentile(buckets, calls, 0.99, min, maxMs),
                buckets.clone(), lastChangedAt);
        }
    }

    private final long startedAt;
    private final int maxNames;
    private final LongSupplier clock;
    private final ConcurrentHashMap<String, Record> records = new ConcurrentHashMap<>();
    private final Object capLock = new Object();
    private volatile Record overflow;

    public TimerRegistry() { this(MAX_TIMER_NAMES, System::currentTimeMillis); }

    public TimerRegistry(int maxNames) { this(maxNames, System::currentTimeMillis); }

    public TimerRegistry(int maxNames, LongSupplier clock) {
        this.maxNames = Math.max(0, maxNames);
        this.clock = clock != null ? clock : System::currentTimeMillis;
        this.startedAt = this.clock.getAsLong();
    }

    public long startedAt() { return startedAt; }
    public int maxNames() { return maxNames; }
    public int size() { return records.size(); }

    /** Record one completed call duration in milliseconds. Never throws. */
    public void record(String name, String kind, double durationMs, boolean failed) {
        try {
            recordAt(name, kind, durationMs, failed, clock.getAsLong());
        } catch (Throwable ignored) {
            // A timer error must never surface to application code.
        }
    }

    /** Record one completed call with an explicit epoch-ms timestamp. Never throws. */
    public void recordAt(String name, String kind, double durationMs, boolean failed, long nowMs) {
        try {
            String n = name != null && !name.isEmpty() ? name : "unknown";
            String k = kind != null ? kind : "unknown";
            double ms = Double.isFinite(durationMs) && durationMs > 0.0 ? durationMs : 0.0;
            String key = n + '\0' + k;
            Record rec = records.get(key);
            if (rec == null) {
                synchronized (capLock) {
                    rec = records.get(key);
                    if (rec == null) {
                        if (records.size() < maxNames) {
                            rec = new Record(n, k);
                            records.put(key, rec);
                        } else {
                            if (overflow == null) overflow = new Record(OVERFLOW_TIMER_NAME, OVERFLOW_TIMER_KIND);
                            rec = overflow;
                        }
                    }
                }
            }
            rec.add(ms, failed, nowMs);
        } catch (Throwable ignored) {
            // A timer error must never surface to application code.
        }
    }

    /** Time one call, counting failures and rethrowing any exception unchanged. */
    public <T> T timed(String name, String kind, Supplier<T> fn) {
        long start = System.nanoTime();
        boolean failed = false;
        try {
            return fn.get();
        } catch (Throwable e) {
            failed = true;
            throw e;
        } finally {
            record(name, kind, elapsedMs(start), failed);
        }
    }

    /** Time one void call, counting failures and rethrowing any exception unchanged. */
    public void timedRun(String name, String kind, Runnable fn) {
        timed(name, kind, () -> { fn.run(); return null; });
    }

    /** Read cumulative stats for every record with calls. Never resets counters. */
    public List<SnapshotRow> snapshot() {
        List<SnapshotRow> rows = new ArrayList<>(records.size() + 1);
        for (Record rec : records.values()) {
            SnapshotRow row = rec.toSnapshot();
            if (row.calls() > 0) rows.add(row);
        }
        Record ov = overflow;
        if (ov != null) {
            SnapshotRow row = ov.toSnapshot();
            if (row.calls() > 0) rows.add(row);
        }
        return rows;
    }

    static double elapsedMs(long startNanos) {
        long diff = System.nanoTime() - startNanos;
        return diff > 0 ? diff / 1_000_000.0 : 0.0;
    }

    private static int bucketIndex(double ms) {
        if (ms < BUCKET_MIN_MS) return 0;
        int idx = 1 + (int) ((Math.log(ms) - LOG_BUCKET_MIN) * INV_LOG_RATIO);
        if (idx < 1) return 1;
        return idx >= LAST_BUCKET ? LAST_BUCKET : idx;
    }

    private static double percentile(long[] buckets, long total, double q, double minMs, double maxMs) {
        if (total <= 0) return 0.0;
        long target = Math.max(1L, Math.min(total, (long) Math.ceil(total * q)));
        long seen = 0;
        for (int i = 0; i < buckets.length; i++) {
            seen += buckets[i];
            if (seen >= target) {
                double est = i < LAST_BUCKET ? BUCKET_MIDPOINTS[i] : maxMs;
                return minMs <= maxMs ? Math.min(maxMs, Math.max(minMs, est)) : est;
            }
        }
        return maxMs;
    }
}
