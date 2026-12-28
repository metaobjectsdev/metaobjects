package com.metaobjects.timers;

import java.util.List;
import java.util.function.Supplier;

/**
 * Process-wide call timers entry point: one-line {@link #timed} helper for hand-written code
 * (works whether {@code timers.generate} is on or off) and single-layer {@link #openLayer}
 * scopes used by generated Spring code and {@code ObjectManagerDB} so a call is timed once,
 * not once in each layer.
 */
public final class CallTimers {

    public static final TimerRegistry DEFAULT = new TimerRegistry();
    private static final ThreadLocal<Boolean> IN_LAYER = new ThreadLocal<>();

    private CallTimers() {}

    /** Time one hand-written call on {@link #DEFAULT}. Always records; suppresses automatic inner layers. */
    public static <T> T timed(String name, String kind, Supplier<T> fn) {
        Boolean prev = IN_LAYER.get();
        IN_LAYER.set(Boolean.TRUE);
        try {
            return DEFAULT.timed(name, kind, fn);
        } finally {
            if (prev == null) IN_LAYER.remove();
            else IN_LAYER.set(prev);
        }
    }

    /** Void overload of {@link #timed(String, String, Supplier)}. */
    public static void timedRun(String name, String kind, Runnable fn) {
        timed(name, kind, () -> { fn.run(); return null; });
    }

    /** Open an automatic layer scope; returns {@link Scope#NOOP} when an outer call is already timed. */
    public static Scope openLayer(String name, String kind) {
        if (Boolean.TRUE.equals(IN_LAYER.get())) return Scope.NOOP;
        IN_LAYER.set(Boolean.TRUE);
        return new Scope(name, kind, System.nanoTime());
    }

    /** Run {@code fn} inside {@link #openLayer(String, String)}, counting thrown exceptions as failures. */
    public static <T> T timedLayer(String name, String kind, Supplier<T> fn) {
        Scope s = openLayer(name, kind);
        try {
            return fn.get();
        } catch (Throwable e) {
            s.fail();
            throw e;
        } finally {
            s.close();
        }
    }

    /** Void overload of {@link #timedLayer(String, String, Supplier)}. */
    public static void timedLayerRun(String name, String kind, Runnable fn) {
        timedLayer(name, kind, () -> { fn.run(); return null; });
    }

    /** Read a cumulative snapshot from {@link #DEFAULT} without resetting counters. */
    public static List<TimerRegistry.SnapshotRow> snapshot() {
        return DEFAULT.snapshot();
    }

    /** Active timing scope returned by {@link #openLayer}. Never throws. */
    public static final class Scope implements AutoCloseable {
        public static final Scope NOOP = new Scope(null, null, 0L);

        private final String name;
        private final String kind;
        private final long startNanos;
        private boolean failed;
        private boolean closed;

        private Scope(String name, String kind, long startNanos) {
            this.name = name;
            this.kind = kind;
            this.startNanos = startNanos;
        }

        public void fail() { this.failed = true; }

        @Override
        public void close() {
            if (this == NOOP || closed) return;
            closed = true;
            try {
                IN_LAYER.remove();
                DEFAULT.record(name, kind, TimerRegistry.elapsedMs(startNanos), failed);
            } catch (Throwable ignored) {
                // Never make a call fail.
            }
        }
    }
}
