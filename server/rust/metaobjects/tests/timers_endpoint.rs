//! Shared conformance and edge-case tests for `metaobjects::timers_endpoint` (`GET /timers`).

#[path = "../../test-support/proof.rs"]
mod proof;

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};

use metaobjects::timers::TimerRegistry;
use metaobjects::timers_endpoint::{
    DEFAULT_TIMERS_TOP, KnownTimer, TimersHttpOutcome, TimersQueryOptions, TimersResponseFormat,
    create_timers_guard_with, evaluate_timers_request, format_timers_envelope,
    negotiate_timers_format, parse_query, query_timers, wants_timers_json,
};
use serde_json::Value;

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .expect("repo root")
}

fn parse_iso_ms(s: &str) -> i64 {
    parse_query(&format!("changedSince={s}"), 0)
        .expect("valid iso fixture timestamp")
        .changed_since_ms
        .expect("timestamp ms")
}

#[test]
fn rust_timers_endpoint_matches_every_shared_conformance_case() {
    let fixture_path = repo_root().join("fixtures/timers-endpoint-conformance/cases.json");
    let raw = std::fs::read_to_string(&fixture_path).expect("read cases.json");
    let root: Value = serde_json::from_str(&raw).expect("parse cases.json");

    let started_at = parse_iso_ms(root["startedAt"].as_str().unwrap());
    let now_ms = parse_iso_ms(root["now"].as_str().unwrap());
    let copy_id = root["copyId"].as_str().unwrap();
    let key_env = root["keyEnv"].as_str().unwrap();
    let key = root["key"].as_str().unwrap();

    let clock = Arc::new(AtomicI64::new(started_at));
    let clock_reader = Arc::clone(&clock);
    let reg = TimerRegistry::with_options(10_000, move || clock_reader.load(Ordering::Relaxed));
    for rec in root["recorded"].as_array().unwrap() {
        let at = parse_iso_ms(rec["at"].as_str().unwrap());
        clock.store(at, Ordering::Relaxed);
        reg.record(
            rec["name"].as_str().unwrap(),
            rec["kind"].as_str().unwrap(),
            rec["durationMs"].as_f64().unwrap(),
            rec["failed"].as_bool().unwrap(),
        );
    }
    let known: Vec<KnownTimer> = root["known"]
        .as_array()
        .unwrap()
        .iter()
        .map(|k| KnownTimer {
            name: k["name"].as_str().unwrap().to_string(),
            kind: k["kind"].as_str().unwrap().to_string(),
        })
        .collect();
    let opts = TimersQueryOptions {
        registry: Some(&reg),
        known: &known,
        copy_id: Some(copy_id),
        now_ms: Some(now_ms),
    };

    let guard = create_timers_guard_with(key_env, |k| (k == key_env).then(|| key.to_string()));
    let unset_guard = create_timers_guard_with(key_env, |_| None);
    assert!(guard.enabled());
    assert!(!unset_guard.enabled());

    let cases = root["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 35, "expected all 35 shared conformance cases");

    let assert_rows = |name: &str, exp_json: &[Value], actual: &[Value]| {
        assert_eq!(actual.len(), exp_json.len(), "{name}");
        for (i, (a, e)) in actual.iter().zip(exp_json).enumerate() {
            assert_eq!(a["name"], e["name"], "{name}[{i}].name");
            assert_eq!(a["kind"], e["kind"], "{name}[{i}].kind");
            assert_eq!(a["calls"], e["calls"], "{name}[{i}].calls");
            assert_eq!(a["failed"], e["failed"], "{name}[{i}].failed");
            assert_eq!(a["totalMs"], e["totalMs"], "{name}[{i}].totalMs");
            assert_eq!(a["maxMs"], e["maxMs"], "{name}[{i}].maxMs");
            for f in ["p50Ms", "p95Ms"] {
                let ev = e[f].as_f64().unwrap();
                let av = a[f].as_f64().unwrap();
                assert!(
                    (av - ev).abs() / ev.max(1.0) < 0.09,
                    "{name}[{i}].{f}: actual {av} vs expected {ev}"
                );
            }
        }
    };

    for c in cases {
        let name = c["name"].as_str().unwrap();
        let query = c["query"].as_str().unwrap();
        let accept = c["accept"].as_str();
        let auth = c["authorization"].as_str();
        let unset = c["unsetKey"].as_bool().unwrap_or(false);
        let expect = &c["expect"];
        let expected_status = expect["status"].as_u64().unwrap();

        let auths: Vec<&str> = auth.into_iter().collect();
        let active_guard = if unset { &unset_guard } else { &guard };
        let outcome = evaluate_timers_request(active_guard, &auths, query, accept, &opts);

        match expected_status {
            404 => assert_eq!(outcome, TimersHttpOutcome::NotFound, "{name}"),
            400 => {
                let TimersHttpOutcome::BadRequest { body } = outcome else {
                    panic!("{name}: expected 400, got {outcome:?}");
                };
                let actual: Value = serde_json::from_str(&body).expect("400 json");
                assert_eq!(actual, expect["error"], "{name}");
            }
            200 => {
                let TimersHttpOutcome::Ok { content_type, body } = outcome else {
                    panic!("{name}: expected 200, got {outcome:?}");
                };
                assert_eq!(
                    content_type,
                    expect["contentType"].as_str().unwrap(),
                    "{name}"
                );
                if let Some(exp_text) = expect["text"].as_str() {
                    assert_eq!(body, exp_text, "{name}");
                }
                if let Some(exp_json) = expect["json"].as_array() {
                    let actual: Vec<Value> = serde_json::from_str(&body).expect("200 json");
                    assert_rows(name, exp_json, &actual);
                }
                if let Some(exp_env) = expect["envelope"].as_object() {
                    let actual: Value = serde_json::from_str(&body).expect("200 envelope json");
                    let obj = actual.as_object().expect("envelope object");
                    assert_eq!(obj.len(), 3, "{name} envelope keys");
                    assert_eq!(obj["startedAt"], exp_env["startedAt"], "{name}.startedAt");
                    assert_eq!(obj["copyId"], exp_env["copyId"], "{name}.copyId");
                    assert_rows(
                        name,
                        exp_env["rows"].as_array().unwrap(),
                        obj["rows"].as_array().unwrap(),
                    );
                }
            }
            other => panic!("unexpected status {other}"),
        }
        proof::prove(&format!("timers-endpoint-conformance/cases#{name}"));
    }
}

#[test]
fn guard_edge_cases_and_never_exposes_key() {
    let secret = "super-secret-timers-key-99";
    let empty = create_timers_guard_with("TIMERS_KEY", |_| Some(String::new()));
    assert!(!empty.enabled());
    assert!(!empty.verify_key(Some("")));

    let blank_name = create_timers_guard_with("   ", |_| Some(secret.into()));
    assert!(!blank_name.enabled());

    let guard = create_timers_guard_with("TIMERS_KEY", |k| {
        (k == "TIMERS_KEY").then(|| secret.to_string())
    });
    assert!(guard.enabled());
    assert!(guard.verify_key(Some(secret)));
    assert!(!guard.verify_key(Some("wrong")));
    assert!(!guard.verify_key(Some(&format!("{secret}x"))));
    assert!(!guard.verify_key(None));

    assert!(guard.verify_header(Some(&format!("Bearer {secret}"))));
    assert!(guard.verify_header(Some(&format!("bearer\t{secret}"))));
    assert!(!guard.verify_header(Some(&format!("Bearer {secret}\n"))));
    assert!(!guard.verify_header(Some(&format!("Basic {secret}"))));
    assert!(!guard.verify_header(Some(secret)));
    assert!(!guard.verify_headers(&[&format!("Bearer {secret}"), &format!("Bearer {secret}")]));

    let dbg = format!("{guard:?}");
    assert!(!dbg.contains(secret), "Debug leaked key: {dbg}");
}

#[test]
fn query_grammar_strictness_default_top_and_non_resetting_reads() {
    for bad_q in [
        "slowerThanMs=5%0A",
        "minCalls=5%0A",
        "top=5%0A",
        "changedSince=13:57%0A",
        "changedSince=2026-12-27T13:55:00Z%0A",
        "changedSince=1%D9%A3:57",
        "changedSince=202%D9%A6-12-27",
        "slowerThanMs=01",
        "top=01",
        "top=2147483648",
    ] {
        let err = parse_query(bad_q, 0).expect_err(bad_q);
        assert_eq!(err.error, "invalid_filter_value", "{bad_q}");
    }

    // Midnight UTC wraparound for HH:MM
    let now = parse_iso_ms("2026-12-27T00:05:00Z");
    let q = parse_query("changedSince=23:55", now).expect("clock wraparound");
    assert_eq!(
        q.changed_since_ms,
        Some(parse_iso_ms("2026-12-26T23:55:00Z"))
    );

    // Default top=50 ordered by total time descending; reads never reset counters
    let reg = TimerRegistry::new();
    for i in 1..=60u64 {
        reg.record(&format!("acme::m::Op{i:02}"), "run", (i * 10) as f64, false);
    }
    let parsed = parse_query("", 0).unwrap();
    assert_eq!(parsed.top, DEFAULT_TIMERS_TOP);
    let opts = TimersQueryOptions {
        registry: Some(&reg),
        known: &[KnownTimer {
            name: "acme::m::Unused".into(),
            kind: "list".into(),
        }],
        copy_id: Some("abcd"),
        now_ms: Some(now),
    };
    let r1 = query_timers(&parsed, &opts);
    let r2 = query_timers(&parsed, &opts);
    assert_eq!(r1.rows.len(), DEFAULT_TIMERS_TOP);
    assert_eq!(r1.rows[0].name, "acme::m::Op60");
    assert_eq!(r1.rows[49].name, "acme::m::Op11");
    assert_eq!(r1.rows, r2.rows);
}

#[test]
fn accept_parameters_with_multibyte_text_are_ignored() {
    for accept in ["application/json; €=1", "application/json; aé"] {
        assert!(wants_timers_json(Some(accept)), "{accept}");
        assert_eq!(
            negotiate_timers_format(Some(accept)),
            TimersResponseFormat::Json,
            "{accept}"
        );
    }
    assert_eq!(
        negotiate_timers_format(Some("application/vnd.metaobjects.timers+json; €=1")),
        TimersResponseFormat::Envelope
    );
    assert_eq!(
        negotiate_timers_format(Some(
            "application/vnd.metaobjects.timers+json, application/json"
        )),
        TimersResponseFormat::Envelope
    );
    assert_eq!(
        negotiate_timers_format(Some("application/vnd.metaobjects.timers+json, text/plain")),
        TimersResponseFormat::Envelope
    );
    assert_eq!(
        negotiate_timers_format(Some(
            "application/vnd.metaobjects.timers+json;q=0, application/json;q=0.5"
        )),
        TimersResponseFormat::Json
    );
}

#[test]
fn envelope_formats_started_at_to_the_second() {
    let start_ms = parse_iso_ms("2026-12-27T12:04:37.987Z");
    let reg = TimerRegistry::with_options(10_000, move || start_ms);
    let parsed = parse_query("", start_ms).unwrap();
    let opts = TimersQueryOptions {
        registry: Some(&reg),
        known: &[],
        copy_id: Some("7c1e"),
        now_ms: Some(start_ms),
    };
    let qr = query_timers(&parsed, &opts);
    let v: Value = serde_json::from_str(&format_timers_envelope(&qr)).unwrap();
    assert_eq!(
        v,
        serde_json::json!({
            "startedAt": "2026-12-27T12:04:37Z",
            "copyId": "7c1e",
            "rows": []
        })
    );
}
