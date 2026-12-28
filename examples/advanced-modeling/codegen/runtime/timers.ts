// In-process call timers: fixed-size per-(name, kind) records with logarithmic histogram buckets.
// Zero dependencies, no background thread, no growing sample list, capped distinct name count with
// a single overflow row, never resets on read, and never makes a timed call fail.

/** Default upper bound on distinct (name, kind) records kept per registry. */
export const MAX_TIMER_NAMES = 10_000;

/** Name and kind of the single overflow row used once a registry reaches {@link MAX_TIMER_NAMES}. */
export const OVERFLOW_TIMER_NAME = "__other__";
export const OVERFLOW_TIMER_KIND = "overflow";

/** Number of fixed logarithmic histogram buckets kept per timer record. */
export const TIMER_BUCKET_COUNT = 100;

// Bucket 0 covers [0, 0.01 ms). Buckets 1..98 span 0.01 ms * 1.185^(i-1) to 0.01 ms * 1.185^i
// (~167.6 s at i=98), giving at most sqrt(1.185) - 1 = 8.86% (< 9%) relative error from the
// geometric midpoint. Bucket 99 holds durations >= 167.6 s.
const BUCKET_MIN_MS = 0.01;
const BUCKET_RATIO = 1.185;
const LOG_BUCKET_MIN = Math.log(BUCKET_MIN_MS);
const INV_LOG_RATIO = 1 / Math.log(BUCKET_RATIO);
const LAST_BUCKET = TIMER_BUCKET_COUNT - 1;

const BUCKET_MIDPOINTS = new Float64Array(TIMER_BUCKET_COUNT);
BUCKET_MIDPOINTS[0] = BUCKET_MIN_MS * 0.5;
for (let i = 1; i < LAST_BUCKET; i++) {
  BUCKET_MIDPOINTS[i] = BUCKET_MIN_MS * Math.pow(BUCKET_RATIO, i - 0.5);
}
BUCKET_MIDPOINTS[LAST_BUCKET] = BUCKET_MIN_MS * Math.pow(BUCKET_RATIO, LAST_BUCKET - 1);

/** Target accepted by {@link timed}: a model name string or a generated entity constant. */
export type TimerTarget = string | { readonly $entity: string };

/** Model name and operation kind passed by generated service operations. */
export interface TimerLabel {
  readonly name: string;
  readonly op: string;
}

/** Immutable cumulative snapshot of one timer record. Reading never resets counters. */
export interface TimerSnapshotRow {
  readonly name: string;
  readonly kind: string;
  readonly calls: number;
  readonly failed: number;
  readonly totalMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly buckets: readonly number[];
  readonly lastChangedAt: number;
}

export interface TimerRegistryOptions {
  /** Maximum distinct (name, kind) records tracked before routing new names to the overflow row. */
  readonly maxNames?: number;
}

interface TimerRecord {
  readonly name: string;
  readonly kind: string;
  calls: number;
  failed: number;
  totalMs: number;
  minMs: number;
  maxMs: number;
  readonly buckets: Float64Array;
  lastChangedAt: number;
}

function makeRecord(name: string, kind: string): TimerRecord {
  return {
    name,
    kind,
    calls: 0,
    failed: 0,
    totalMs: 0,
    minMs: Infinity,
    maxMs: 0,
    buckets: new Float64Array(TIMER_BUCKET_COUNT),
    lastChangedAt: 0,
  };
}

function bucketIndex(ms: number): number {
  if (ms < BUCKET_MIN_MS) return 0;
  const idx = 1 + (((Math.log(ms) - LOG_BUCKET_MIN) * INV_LOG_RATIO) | 0);
  if (idx < 1) return 1;
  return idx >= LAST_BUCKET ? LAST_BUCKET : idx;
}

/** Compute quantile `q` (in (0, 1]) from histogram bucket counts, clamped to `[minMs, maxMs]`. */
function percentileFromBuckets(
  buckets: ArrayLike<number>,
  total: number,
  q: number,
  minMs: number,
  maxMs: number,
): number {
  if (total <= 0) return 0;
  const target = Math.max(1, Math.min(total, Math.ceil(total * q)));
  let seen = 0;
  for (let i = 0; i < buckets.length; i++) {
    seen += buckets[i]!;
    if (seen >= target) {
      const est = i < LAST_BUCKET ? BUCKET_MIDPOINTS[i]! : maxMs;
      if (minMs <= maxMs) return Math.min(maxMs, Math.max(minMs, est));
      return est;
    }
  }
  return maxMs;
}

/** High-resolution monotonic timestamp in milliseconds; never throws. */
export function timerNow(): number {
  try {
    if (typeof performance !== "undefined" && typeof performance.now === "function") {
      return performance.now();
    }
    return Date.now();
  } catch {
    return 0;
  }
}

/** Non-negative elapsed milliseconds since `start`; never throws. */
export function timerElapsed(start: number): number {
  const end = timerNow();
  return end >= start ? end - start : 0;
}

function resolveTargetName(target: TimerTarget): string {
  try {
    if (typeof target === "string") return target;
    if (target !== null && typeof target === "object") {
      if (typeof target.$entity === "string" && target.$entity.length > 0) return target.$entity;
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/**
 * True when an error thrown from a timed call counts as a failure: any error without an HTTP
 * client status (400–499). Mirrors `route-errors.ts` (`isDeliberateClientError`), reading
 * `statusCode` (Fastify) before `status` (Hono / Refusal). Never throws.
 */
function isFailureError(err: unknown): boolean {
  try {
    const o = err as { statusCode?: unknown; status?: unknown } | null;
    const status = typeof o?.statusCode === "number" ? o.statusCode : o?.status;
    return !(typeof status === "number" && status >= 400 && status < 500);
  } catch {
    return true;
  }
}

function toSnapshotRow(rec: TimerRecord): TimerSnapshotRow {
  const minMs = rec.calls > 0 ? rec.minMs : 0;
  return {
    name: rec.name,
    kind: rec.kind,
    calls: rec.calls,
    failed: rec.failed,
    totalMs: rec.totalMs,
    minMs,
    maxMs: rec.maxMs,
    p50Ms: percentileFromBuckets(rec.buckets, rec.calls, 0.5, minMs, rec.maxMs),
    p95Ms: percentileFromBuckets(rec.buckets, rec.calls, 0.95, minMs, rec.maxMs),
    p99Ms: percentileFromBuckets(rec.buckets, rec.calls, 0.99, minMs, rec.maxMs),
    buckets: Array.from(rec.buckets),
    lastChangedAt: rec.lastChangedAt,
  };
}

/** Fixed-memory, monotonic-counter timer registry for one process or isolated test. */
export class TimerRegistry {
  private _startedAt: number | undefined;
  readonly maxNames: number;
  private readonly records = new Map<string, TimerRecord>();
  private overflow: TimerRecord | undefined = undefined;

  constructor(opts?: TimerRegistryOptions) {
    try {
      const now = Date.now();
      if (now > 0) this._startedAt = now;
    } catch {
      // Defer start-time capture until first use inside a request if the load-time clock is unavailable.
    }
    const cap = opts?.maxNames ?? MAX_TIMER_NAMES;
    this.maxNames = Number.isFinite(cap) && cap >= 0 ? Math.floor(cap) : MAX_TIMER_NAMES;
  }

  private captureStartedAt(now?: number): number {
    if (this._startedAt !== undefined) return this._startedAt;
    try {
      const ts = now ?? Date.now();
      if (ts > 0) this._startedAt = ts;
      return ts;
    } catch {
      return 0;
    }
  }

  /** Wall-clock start time (ms since epoch), fixed on first non-zero clock read. */
  get startedAt(): number {
    return this.captureStartedAt();
  }

  /** Number of distinct tracked (name, kind) records (excluding the overflow row). */
  get size(): number {
    return this.records.size;
  }

  /** Record one completed call duration in milliseconds. Never throws. */
  record(name: string, kind: string, durationMs: number, failed = false): void {
    try {
      const ms = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
      const key = `${name}\0${kind}`;
      let rec = this.records.get(key);
      if (rec === undefined) {
        if (this.records.size < this.maxNames) {
          rec = makeRecord(name, kind);
          this.records.set(key, rec);
        } else {
          rec = this.overflow ?? (this.overflow = makeRecord(OVERFLOW_TIMER_NAME, OVERFLOW_TIMER_KIND));
        }
      }
      rec.calls += 1;
      if (failed) rec.failed += 1;
      rec.totalMs += ms;
      if (ms < rec.minMs) rec.minMs = ms;
      if (ms > rec.maxMs) rec.maxMs = ms;
      const idx = bucketIndex(ms);
      rec.buckets[idx] = rec.buckets[idx]! + 1;
      const now = Date.now();
      this.captureStartedAt(now);
      rec.lastChangedAt = now;
    } catch {
      // A timer error must never surface to application code.
    }
  }

  /**
   * Time a synchronous or asynchronous call. Counts both successes and failures, passes the
   * return value or thrown/rejected error through unchanged, and never causes a call to fail.
   */
  timed<T>(target: TimerTarget, op: string, fn: () => T): T {
    this.captureStartedAt();
    const name = resolveTargetName(target);
    const kind = typeof op === "string" ? op : "unknown";
    const start = timerNow();
    let result: T;
    try {
      result = fn();
    } catch (err) {
      this.record(name, kind, timerElapsed(start), isFailureError(err));
      throw err;
    }
    if (isPromiseLike(result)) {
      return result.then(
        (value) => {
          this.record(name, kind, timerElapsed(start), false);
          return value;
        },
        (err) => {
          this.record(name, kind, timerElapsed(start), isFailureError(err));
          throw err;
        },
      ) as T;
    }
    this.record(name, kind, timerElapsed(start), false);
    return result;
  }

  /** Read cumulative stats for every record with calls. Never resets or mutates counters. */
  snapshot(): readonly TimerSnapshotRow[] {
    this.captureStartedAt();
    const rows: TimerSnapshotRow[] = [];
    for (const rec of this.records.values()) rows.push(toSnapshotRow(rec));
    if (this.overflow !== undefined && this.overflow.calls > 0) {
      rows.push(toSnapshotRow(this.overflow));
    }
    return rows;
  }
}

/** Process-wide default timer registry used by generated code and {@link timed}. */
const DEFAULT_TIMERS_KEY: unique symbol = Symbol.for("@metaobjectsdev/runtime-ts/defaultTimers");
const shared = globalThis as { [DEFAULT_TIMERS_KEY]?: TimerRegistry };
export const defaultTimers: TimerRegistry = (shared[DEFAULT_TIMERS_KEY] ??= new TimerRegistry());

/**
 * Time one call in application code (sync or async), whether `timers.generate` is on or off:
 *   await timed("acme::shipping::Shipment", "priceCheck", () => price(order));
 */
export function timed<T>(target: TimerTarget, op: string, fn: () => T): T {
  return defaultTimers.timed(target, op, fn);
}

/** Read a cumulative snapshot from {@link defaultTimers} without resetting counters. */
export function getTimerSnapshot(): readonly TimerSnapshotRow[] {
  return defaultTimers.snapshot();
}
