//! Unit and concurrency tests for `.metaobjects/config.json` `timers` settings and
//! `metaobjects::timers` (`TimerRegistry`, `timed`, `try_timed`, `timed_async`,
//! `try_timed_async`, `time_layer`).

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll, Waker};
use std::thread;

use metaobjects::config::parse_config;
use metaobjects::errors::ERR_BAD_ATTR_VALUE;
use metaobjects::naming::NamingRegistry;
use metaobjects::timers::{
    MAX_TIMER_NAMES, OVERFLOW_TIMER_KIND, OVERFLOW_TIMER_NAME, TIMER_BUCKET_COUNT, TimerRegistry,
    default_timers, time_layer, timed, timed_async, try_timed, try_timed_async,
    try_timed_async_with, try_timed_with,
};
use serde_json::json;

fn noop_waker() -> Waker {
    struct Noop;
    impl std::task::Wake for Noop {
        fn wake(self: Arc<Self>) {}
    }
    Waker::from(Arc::new(Noop))
}

fn block_on_ready<F: Future>(fut: F) -> F::Output {
    let waker = noop_waker();
    let mut cx = Context::from_waker(&waker);
    let mut fut = Box::pin(fut);
    loop {
        if let Poll::Ready(out) = fut.as_mut().poll(&mut cx) {
            return out;
        }
        std::thread::yield_now();
    }
}

struct PendingOnce(bool);
impl Future for PendingOnce {
    type Output = &'static str;
    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        if self.0 {
            Poll::Ready("done")
        } else {
            self.0 = true;
            cx.waker().wake_by_ref();
            Poll::Pending
        }
    }
}

struct NeverReady;
impl Future for NeverReady {
    type Output = &'static str;
    fn poll(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<Self::Output> {
        Poll::Pending
    }
}

#[test]
fn timers_config_setting_parses_and_refuses_wrong_shapes() {
    let naming = NamingRegistry::builtin();
    let parse = |doc: serde_json::Value| parse_config(&doc, "config.json", &naming);

    let absent = parse(json!({ "schema_version": 1 })).unwrap();
    assert!(!absent.config.timers_generate());
    assert!(absent.warnings.is_empty());

    let empty = parse(json!({ "schema_version": 1, "timers": {} })).unwrap();
    assert!(!empty.config.timers_generate());
    assert!(empty.warnings.is_empty());

    let off = parse(json!({ "schema_version": 1, "timers": { "generate": false } })).unwrap();
    assert!(!off.config.timers_generate());

    let on = parse(json!({ "schema_version": 1, "timers": { "generate": true } })).unwrap();
    assert!(on.config.timers_generate());

    for bad in [
        json!({ "schema_version": 1, "timers": true }),
        json!({ "schema_version": 1, "timers": "yes" }),
        json!({ "schema_version": 1, "timers": [] }),
        json!({ "schema_version": 1, "timers": null }),
        json!({ "schema_version": 1, "timers": { "extra": true } }),
        json!({ "schema_version": 1, "timers": { "generate": "true" } }),
        json!({ "schema_version": 1, "timers": { "generate": 1 } }),
        json!({ "schema_version": 1, "timers": { "generate": null } }),
    ] {
        let err = parse(bad.clone()).expect_err(&bad.to_string());
        assert_eq!(err.code, ERR_BAD_ATTR_VALUE, "{bad}: {}", err.message);
        assert!(err.message.contains("timers"), "{bad}: {}", err.message);
    }
}

#[test]
fn histogram_buckets_percentiles_non_resetting_and_constants() {
    assert_eq!(MAX_TIMER_NAMES, 10_000);
    assert_eq!(OVERFLOW_TIMER_NAME, "__other__");
    assert_eq!(OVERFLOW_TIMER_KIND, "overflow");
    assert_eq!(TIMER_BUCKET_COUNT, 100);

    let reg = TimerRegistry::with_options(100, || 1_700_000_000_000);
    assert_eq!(reg.started_at(), 1_700_000_000_000);
    for _ in 0..9 {
        reg.record("acme::orders::Order", "list", 210.0, false);
    }
    reg.record("acme::orders::Order", "list", 1900.0, true);
    // Non-finite and negative durations are clamped to 0.0 without failing.
    reg.record("acme::orders::Edge", "op", f64::NAN, false);
    reg.record("acme::orders::Edge", "op", -5.0, false);
    reg.record("acme::orders::Edge", "op", f64::INFINITY, false);

    let s1 = reg.snapshot();
    let s2 = reg.snapshot();
    assert_eq!(s1, s2, "reading must never reset counters");

    let row = s1
        .iter()
        .find(|r| r.name == "acme::orders::Order" && r.kind == "list")
        .unwrap();
    assert_eq!(row.calls, 10);
    assert_eq!(row.failed, 1);
    assert_eq!(row.total_ms, 3790.0);
    assert_eq!(row.min_ms, 210.0);
    assert_eq!(row.max_ms, 1900.0);
    assert_eq!(row.buckets.len(), TIMER_BUCKET_COUNT);
    assert_eq!(row.p50_ms, 210.0);
    assert!((row.p95_ms - 1866.0).abs() < 1.0, "got p95={}", row.p95_ms);
}

#[test]
fn overflow_row_caps_distinct_names_and_accumulates_excess() {
    let reg = TimerRegistry::with_options(3, || 1000);
    reg.record("acme::A", "get", 10.0, false);
    reg.record("acme::B", "get", 20.0, false);
    reg.record("acme::C", "get", 30.0, false);
    assert_eq!(reg.size(), 3);
    assert!(
        !reg.snapshot().iter().any(|r| r.name == OVERFLOW_TIMER_NAME),
        "overflow row must not appear until cap is exceeded"
    );

    reg.record("acme::D", "get", 40.0, false);
    reg.record("acme::E", "list", 50.0, true);
    // Existing tracked names still record into their own slots.
    reg.record("acme::A", "get", 15.0, false);

    assert_eq!(reg.size(), 3);
    let snap = reg.snapshot();
    assert_eq!(snap.len(), 4);
    let ov = snap
        .iter()
        .find(|r| r.name == OVERFLOW_TIMER_NAME && r.kind == OVERFLOW_TIMER_KIND)
        .expect("overflow row present");
    assert_eq!(ov.calls, 2);
    assert_eq!(ov.failed, 1);
    assert_eq!(ov.total_ms, 90.0);
    assert_eq!(ov.min_ms, 40.0);
    assert_eq!(ov.max_ms, 50.0);
}

#[test]
fn many_threads_record_concurrently_with_no_lost_calls() {
    let reg = Arc::new(TimerRegistry::with_options(100, || 42));
    let threads = 8usize;
    let per_thread = 500u64;
    let handles: Vec<_> = (0..threads)
        .map(|t| {
            let reg = Arc::clone(&reg);
            thread::spawn(move || {
                for i in 0..per_thread {
                    reg.record("acme::concurrent::Item", "work", 1.5, i % 10 == 0);
                    reg.record(
                        &format!("acme::concurrent::PerThread{t}"),
                        "run",
                        2.0,
                        false,
                    );
                }
            })
        })
        .collect();
    for h in handles {
        h.join().unwrap();
    }
    let snap = reg.snapshot();
    let shared = snap
        .iter()
        .find(|r| r.name == "acme::concurrent::Item" && r.kind == "work")
        .unwrap();
    assert_eq!(shared.calls, (threads as u64) * per_thread);
    assert_eq!(shared.failed, (threads as u64) * (per_thread / 10));
    for t in 0..threads {
        let row = snap
            .iter()
            .find(|r| r.name == format!("acme::concurrent::PerThread{t}"))
            .unwrap();
        assert_eq!(row.calls, per_thread);
    }
}

#[test]
fn sync_and_async_helpers_count_failures_cancellations_and_deduplicate_layers() {
    let unique_prefix = format!("acme::unit_{}", std::process::id());
    let sync_ok = format!("{unique_prefix}::SyncOk");
    let sync_err = format!("{unique_prefix}::SyncErr");
    let sync_panic = format!("{unique_prefix}::SyncPanic");
    let async_ok = format!("{unique_prefix}::AsyncOk");
    let async_err = format!("{unique_prefix}::AsyncErr");
    let async_cancel = format!("{unique_prefix}::AsyncCancel");
    let outer_layer = format!("{unique_prefix}::OuterLayer");
    let inner_layer = format!("{unique_prefix}::InnerLayer");

    assert_eq!(timed(&sync_ok, "run", || 7), 7);

    let err: Result<(), &str> = try_timed(&sync_err, "run", || Err("boom"));
    assert_eq!(err, Err("boom"));

    let panicked = std::panic::catch_unwind(|| {
        timed(&sync_panic, "run", || -> () { panic!("sync-panic") });
    });
    assert!(panicked.is_err());

    let async_val = block_on_ready(timed_async(&async_ok, "fetch", PendingOnce(false)));
    assert_eq!(async_val, "done");

    let async_res: Result<(), &str> = block_on_ready(try_timed_async(&async_err, "fetch", async {
        PendingOnce(false).await;
        Err("async-boom")
    }));
    assert_eq!(async_res, Err("async-boom"));

    // Cancelled future: polled once, then dropped before completion -> counted as call + failure.
    {
        let waker = noop_waker();
        let mut cx = Context::from_waker(&waker);
        let mut fut = Box::pin(timed_async(&async_cancel, "hang", NeverReady));
        assert!(matches!(fut.as_mut().poll(&mut cx), Poll::Pending));
        drop(fut);
    }

    // Nested automatic layers: only outer records; inner is suppressed even across Pending.
    let nested_val = block_on_ready(time_layer(
        &outer_layer,
        "http",
        async { time_layer(&inner_layer, "store", PendingOnce(false), |_| false).await },
        |_| false,
    ));
    assert_eq!(nested_val, "done");

    let snap = default_timers().snapshot();
    let find = |n: &str| snap.iter().find(|r| r.name == n);

    assert_eq!(find(&sync_ok).unwrap().calls, 1);
    assert_eq!(find(&sync_ok).unwrap().failed, 0);

    assert_eq!(find(&sync_err).unwrap().calls, 1);
    assert_eq!(find(&sync_err).unwrap().failed, 1);

    // Predicate helpers: refusals under 500 count as calls (not failures); 500+ count as failures.
    let sync_pred = format!("{unique_prefix}::SyncPred");
    let async_pred = format!("{unique_prefix}::AsyncPred");
    let is_5xx = |status: &u16| *status >= 500;

    assert_eq!(
        try_timed_with(&sync_pred, "op", is_5xx, || Ok::<_, u16>(1)),
        Ok(1)
    );
    assert_eq!(
        try_timed_with(&sync_pred, "op", is_5xx, || Err::<i32, _>(404)),
        Err(404)
    );
    assert_eq!(
        try_timed_with(&sync_pred, "op", is_5xx, || Err::<i32, _>(409)),
        Err(409)
    );
    assert_eq!(
        try_timed_with(&sync_pred, "op", is_5xx, || Err::<i32, _>(503)),
        Err(503)
    );

    assert_eq!(
        block_on_ready(try_timed_async_with(&async_pred, "op", is_5xx, async {
            PendingOnce(false).await;
            Ok::<_, u16>(2)
        })),
        Ok(2)
    );
    assert_eq!(
        block_on_ready(try_timed_async_with(&async_pred, "op", is_5xx, async {
            PendingOnce(false).await;
            Err::<i32, _>(404)
        })),
        Err(404)
    );
    assert_eq!(
        block_on_ready(try_timed_async_with(&async_pred, "op", is_5xx, async {
            PendingOnce(false).await;
            Err::<i32, _>(500)
        })),
        Err(500)
    );
    {
        let waker = noop_waker();
        let mut cx = Context::from_waker(&waker);
        let mut fut = Box::pin(try_timed_async_with(&async_pred, "op", is_5xx, async {
            NeverReady.await;
            Ok::<(), u16>(())
        }));
        assert!(matches!(fut.as_mut().poll(&mut cx), Poll::Pending));
        drop(fut);
    }

    let snap2 = default_timers().snapshot();
    let find2 = |n: &str| snap2.iter().find(|r| r.name == n).unwrap();
    assert_eq!(find2(&sync_pred).calls, 4);
    assert_eq!(find2(&sync_pred).failed, 1);
    assert_eq!(find2(&async_pred).calls, 4);
    assert_eq!(find2(&async_pred).failed, 2);

    assert_eq!(find(&sync_panic).unwrap().calls, 1);
    assert_eq!(find(&sync_panic).unwrap().failed, 1);

    assert_eq!(find(&async_ok).unwrap().calls, 1);
    assert_eq!(find(&async_ok).unwrap().failed, 0);

    assert_eq!(find(&async_err).unwrap().calls, 1);
    assert_eq!(find(&async_err).unwrap().failed, 1);

    assert_eq!(find(&async_cancel).unwrap().calls, 1);
    assert_eq!(find(&async_cancel).unwrap().failed, 1);

    assert_eq!(find(&outer_layer).unwrap().calls, 1);
    assert!(
        find(&inner_layer).is_none(),
        "nested automatic layer must be suppressed"
    );
}
