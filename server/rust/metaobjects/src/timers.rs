//! In-process call timers: fixed-size per-`(name, kind)` records with logarithmic histogram
//! buckets, single-layer deduplication across sync and async layers, and one-line helpers for
//! hand-written code (active whether `timers.generate` is on or off).

use std::cell::Cell;
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, LockResult, Mutex, OnceLock, RwLock};
use std::task::{Context, Poll};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

pub const MAX_TIMER_NAMES: usize = 10_000;
pub const OVERFLOW_TIMER_NAME: &str = "__other__";
pub const OVERFLOW_TIMER_KIND: &str = "overflow";
pub const TIMER_BUCKET_COUNT: usize = 100;

const BUCKET_MIN_MS: f64 = 0.01;
const BUCKET_RATIO: f64 = 1.185;
const LAST_BUCKET: usize = TIMER_BUCKET_COUNT - 1;

fn midpoints() -> &'static [f64; TIMER_BUCKET_COUNT] {
    static MIDPOINTS: OnceLock<[f64; TIMER_BUCKET_COUNT]> = OnceLock::new();
    MIDPOINTS.get_or_init(|| {
        let mut m = [0.0; TIMER_BUCKET_COUNT];
        m[0] = BUCKET_MIN_MS * 0.5;
        for (i, slot) in m.iter_mut().enumerate().take(LAST_BUCKET).skip(1) {
            *slot = BUCKET_MIN_MS * BUCKET_RATIO.powf(i as f64 - 0.5);
        }
        m[LAST_BUCKET] = BUCKET_MIN_MS * BUCKET_RATIO.powi((LAST_BUCKET - 1) as i32);
        m
    })
}

fn bucket_index(ms: f64) -> usize {
    if ms < BUCKET_MIN_MS {
        return 0;
    }
    let raw = (ms.ln() - BUCKET_MIN_MS.ln()) / BUCKET_RATIO.ln();
    if !raw.is_finite() || raw < 0.0 {
        1
    } else if raw >= (LAST_BUCKET - 1) as f64 {
        LAST_BUCKET
    } else {
        1 + (raw as usize)
    }
}

fn percentile(buckets: &[u64; TIMER_BUCKET_COUNT], total: u64, q: f64, min: f64, max: f64) -> f64 {
    if total == 0 {
        return 0.0;
    }
    let target = ((total as f64 * q).ceil() as u64).clamp(1, total);
    let (mut seen, mids) = (0u64, midpoints());
    for (i, &count) in buckets.iter().enumerate() {
        seen += count;
        if seen >= target {
            let est = if i < LAST_BUCKET { mids[i] } else { max };
            return if min <= max { est.clamp(min, max) } else { est };
        }
    }
    max
}

fn system_now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis().min(i64::MAX as u128) as i64)
}

fn elapsed_ms(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1000.0
}

fn unpoison<T>(res: LockResult<T>) -> T {
    res.unwrap_or_else(|e| e.into_inner())
}

/// Immutable cumulative snapshot of one timer record. Reading never resets counters.
#[derive(Debug, Clone, PartialEq)]
pub struct TimerSnapshotRow {
    pub name: String,
    pub kind: String,
    pub calls: u64,
    pub failed: u64,
    pub total_ms: f64,
    pub min_ms: f64,
    pub max_ms: f64,
    pub p50_ms: f64,
    pub p95_ms: f64,
    pub p99_ms: f64,
    pub buckets: Vec<u64>,
    pub last_changed_at: i64,
}

struct Entry {
    calls: u64,
    failed: u64,
    total_ms: f64,
    min_ms: f64,
    max_ms: f64,
    buckets: [u64; TIMER_BUCKET_COUNT],
    last_changed_at: i64,
}

impl Entry {
    const EMPTY: Self = Self {
        calls: 0,
        failed: 0,
        total_ms: 0.0,
        min_ms: 0.0,
        max_ms: 0.0,
        buckets: [0; TIMER_BUCKET_COUNT],
        last_changed_at: 0,
    };

    fn add(&mut self, ms: f64, is_failed: bool, now_ms: i64) {
        if self.calls == 0 || ms < self.min_ms {
            self.min_ms = ms;
        }
        self.calls = self.calls.saturating_add(1);
        if is_failed {
            self.failed = self.failed.saturating_add(1);
        }
        self.total_ms += ms;
        self.max_ms = self.max_ms.max(ms);
        let idx = bucket_index(ms);
        self.buckets[idx] = self.buckets[idx].saturating_add(1);
        self.last_changed_at = now_ms;
    }

    fn snapshot(&self, name: &str, kind: &str) -> TimerSnapshotRow {
        let pct = |q| percentile(&self.buckets, self.calls, q, self.min_ms, self.max_ms);
        TimerSnapshotRow {
            name: name.to_string(),
            kind: kind.to_string(),
            calls: self.calls,
            failed: self.failed,
            total_ms: self.total_ms,
            min_ms: self.min_ms,
            max_ms: self.max_ms,
            p50_ms: pct(0.5),
            p95_ms: pct(0.95),
            p99_ms: pct(0.99),
            buckets: self.buckets.to_vec(),
            last_changed_at: self.last_changed_at,
        }
    }
}

type EntryMap = HashMap<(String, String), Arc<Mutex<Entry>>>;

/// Fixed-memory, thread-safe, monotonic-counter timer registry for one process or isolated test.
pub struct TimerRegistry {
    started_at: i64,
    max_names: usize,
    clock: Box<dyn Fn() -> i64 + Send + Sync>,
    records: RwLock<EntryMap>,
    overflow: Mutex<Entry>,
    copy_id: OnceLock<String>,
}

impl Default for TimerRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl TimerRegistry {
    pub fn new() -> Self {
        Self::with_options(MAX_TIMER_NAMES, system_now_ms)
    }

    pub fn with_options(max_names: usize, clock: impl Fn() -> i64 + Send + Sync + 'static) -> Self {
        Self {
            started_at: clock(),
            max_names,
            clock: Box::new(clock),
            records: RwLock::new(HashMap::new()),
            overflow: Mutex::new(Entry::EMPTY),
            copy_id: OnceLock::new(),
        }
    }

    pub fn started_at(&self) -> i64 {
        self.started_at
    }

    pub fn max_names(&self) -> usize {
        self.max_names
    }

    pub(crate) fn copy_id(&self, init: impl FnOnce() -> String) -> &str {
        self.copy_id.get_or_init(init)
    }

    pub fn size(&self) -> usize {
        unpoison(self.records.read()).len()
    }

    pub fn record(&self, name: &str, kind: &str, duration_ms: f64, failed: bool) {
        self.record_at(name, kind, duration_ms, failed, (self.clock)());
    }

    pub(crate) fn record_at(
        &self,
        name: &str,
        kind: &str,
        duration_ms: f64,
        failed: bool,
        now_ms: i64,
    ) {
        let name = if name.is_empty() { "unknown" } else { name };
        let ms = if duration_ms.is_finite() && duration_ms > 0.0 {
            duration_ms
        } else {
            0.0
        };
        let key = (name.to_string(), kind.to_string());
        let found = unpoison(self.records.read()).get(&key).cloned();
        let entry = found.or_else(|| {
            let mut map = unpoison(self.records.write());
            if let Some(e) = map.get(&key) {
                return Some(e.clone());
            }
            (map.len() < self.max_names).then(|| {
                let e = Arc::new(Mutex::new(Entry::EMPTY));
                map.insert(key, e.clone());
                e
            })
        });
        match entry {
            Some(e) => unpoison(e.lock()).add(ms, failed, now_ms),
            None => unpoison(self.overflow.lock()).add(ms, failed, now_ms),
        }
    }

    pub fn snapshot(&self) -> Vec<TimerSnapshotRow> {
        let items: Vec<_> = unpoison(self.records.read())
            .iter()
            .map(|((n, k), e)| (n.clone(), k.clone(), e.clone()))
            .collect();
        let mut rows: Vec<_> = items
            .into_iter()
            .map(|(n, k, e)| unpoison(e.lock()).snapshot(&n, &k))
            .filter(|r| r.calls > 0)
            .collect();
        let ov = unpoison(self.overflow.lock()).snapshot(OVERFLOW_TIMER_NAME, OVERFLOW_TIMER_KIND);
        if ov.calls > 0 {
            rows.push(ov);
        }
        rows
    }
}

/// Process-wide default timer registry used by generated code and hand-written helpers.
pub fn default_timers() -> &'static TimerRegistry {
    static DEFAULT: OnceLock<TimerRegistry> = OnceLock::new();
    DEFAULT.get_or_init(TimerRegistry::new)
}

thread_local! {
    static IN_LAYER: Cell<bool> = const { Cell::new(false) };
}

struct LayerFlagGuard(bool);
impl LayerFlagGuard {
    fn enter() -> Self {
        Self(IN_LAYER.with(|c| c.replace(true)))
    }
}
impl Drop for LayerFlagGuard {
    fn drop(&mut self) {
        IN_LAYER.with(|c| c.set(self.0));
    }
}

struct SyncDropGuard<'a>(&'a str, &'a str, Instant, bool);
impl Drop for SyncDropGuard<'_> {
    fn drop(&mut self) {
        if !self.3 {
            default_timers().record(self.0, self.1, elapsed_ms(self.2), true);
        }
    }
}

fn run_sync<T, F: FnOnce() -> T, P: FnOnce(&T) -> bool>(
    name: &str,
    kind: &str,
    is_failure: P,
    f: F,
) -> T {
    let _flag = LayerFlagGuard::enter();
    let mut guard = SyncDropGuard(name, kind, Instant::now(), false);
    let out = f();
    guard.3 = true;
    default_timers().record(name, kind, elapsed_ms(guard.2), is_failure(&out));
    out
}

/// Time one synchronous hand-written call on [`default_timers`] (works even when `timers.generate` is off).
pub fn timed<T, F: FnOnce() -> T>(name: &str, kind: &str, f: F) -> T {
    run_sync(name, kind, |_| false, f)
}

/// Time one fallible synchronous hand-written call on [`default_timers`]; every `Err` and panic counts as a failure.
pub fn try_timed<T, E, F: FnOnce() -> Result<T, E>>(name: &str, kind: &str, f: F) -> Result<T, E> {
    run_sync(name, kind, Result::is_err, f)
}

/// Time one fallible synchronous hand-written call on [`default_timers`], using `is_failure` to
/// decide whether an `Err` counts as a failure (so refusals under 500 can count as calls and not
/// failures). Panics always count as failures; the result passes through unchanged.
pub fn try_timed_with<T, E, P, F>(name: &str, kind: &str, is_failure: P, f: F) -> Result<T, E>
where
    P: FnOnce(&E) -> bool,
    F: FnOnce() -> Result<T, E>,
{
    run_sync(name, kind, |r| r.as_ref().is_err_and(is_failure), f)
}

enum State {
    Init,
    Active(Instant),
    Suppressed,
    Done,
}

/// Future returned by [`time_layer`], [`timed_async`], [`try_timed_async`], and [`try_timed_async_with`].
/// Deduplicates nested automatic layers across `.await` points and worker threads, and counts
/// dropped (cancelled) futures as failures (matching C# cancellation semantics).
pub struct TimedFuture<F, O, P = fn(&O) -> bool> {
    name: String,
    kind: String,
    suppress: bool,
    is_failure: Option<P>,
    state: State,
    inner: Pin<Box<F>>,
    _out: std::marker::PhantomData<fn() -> O>,
}

impl<F, O, P> TimedFuture<F, O, P> {
    fn new(name: &str, kind: &str, suppress: bool, is_failure: P, fut: F) -> Self {
        Self {
            name: name.to_string(),
            kind: kind.to_string(),
            suppress,
            is_failure: Some(is_failure),
            state: State::Init,
            inner: Box::pin(fut),
            _out: std::marker::PhantomData,
        }
    }
}

impl<F: Future<Output = O>, O, P: FnOnce(&O) -> bool + Unpin> Future for TimedFuture<F, O, P> {
    type Output = O;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<O> {
        let this = self.get_mut();
        if matches!(this.state, State::Init) {
            this.state = if this.suppress && IN_LAYER.with(Cell::get) {
                State::Suppressed
            } else {
                State::Active(Instant::now())
            };
        }
        let _flag = matches!(this.state, State::Active(_)).then(LayerFlagGuard::enter);
        match this.inner.as_mut().poll(cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(out) => {
                if let State::Active(start) = this.state {
                    this.state = State::Done;
                    let failed = this.is_failure.take().is_some_and(|f| f(&out));
                    default_timers().record(&this.name, &this.kind, elapsed_ms(start), failed);
                }
                Poll::Ready(out)
            }
        }
    }
}

impl<F, O, P> Drop for TimedFuture<F, O, P> {
    fn drop(&mut self) {
        if let State::Active(start) = self.state {
            self.state = State::Done;
            default_timers().record(&self.name, &self.kind, elapsed_ms(start), true);
        }
    }
}

/// Time one async hand-written call on [`default_timers`] (works even when `timers.generate` is off).
pub fn timed_async<T, F: Future<Output = T>>(name: &str, kind: &str, fut: F) -> TimedFuture<F, T> {
    TimedFuture::new(name, kind, false, |_| false, fut)
}

/// Time one fallible async hand-written call on [`default_timers`]; every `Err`, panic and drop counts as a failure.
pub fn try_timed_async<T, E, F: Future<Output = Result<T, E>>>(
    name: &str,
    kind: &str,
    fut: F,
) -> TimedFuture<F, Result<T, E>> {
    TimedFuture::new(name, kind, false, Result::is_err, fut)
}

/// Time one fallible async hand-written call on [`default_timers`], using `is_failure` to decide
/// whether an `Err` counts as a failure (so refusals under 500 can count as calls and not
/// failures). Panics and dropped futures always count as failures; the result passes through unchanged.
pub fn try_timed_async_with<T, E, P, F>(
    name: &str,
    kind: &str,
    is_failure: P,
    fut: F,
) -> impl Future<Output = Result<T, E>>
where
    P: FnOnce(&E) -> bool + Unpin,
    F: Future<Output = Result<T, E>>,
{
    TimedFuture::<F, Result<T, E>, _>::new(
        name,
        kind,
        false,
        move |r: &Result<T, E>| r.as_ref().is_err_and(is_failure),
        fut,
    )
}

/// Time one automatic generated layer (route, service, or store) on [`default_timers`].
pub fn time_layer<O, F: Future<Output = O>>(
    name: &str,
    kind: &str,
    fut: F,
    is_failure: fn(&O) -> bool,
) -> TimedFuture<F, O> {
    TimedFuture::new(name, kind, true, is_failure, fut)
}
