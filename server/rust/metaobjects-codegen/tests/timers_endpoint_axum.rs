//! End-to-end axum HTTP conformance proof for `meta_http::timers_router` / `timers_router_with`:
//! generates a real project with `"libraries": ["timers"]` (with `timers.generate` off), verifies
//! `rustfmt`, compiles the generated `meta_http` crate, boots an axum server on loopback TCP, and
//! runs all shared cases in `fixtures/timers-endpoint-conformance/cases.json` plus key, prefix,
//! non-GET, and non-resetting read checks over real HTTP.

#[path = "../../test-support/proof.rs"]
mod proof;

mod common;

use std::path::PathBuf;

use common::{
    Scratch, assert_formatted, crate_generator_list, generate_all, generated_workspace, run_probe,
};
use metaobjects_codegen::generator_list::GENERATOR_LIST_FILE;

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .expect("repo root")
}

const MODEL: &str = r#"{ "metadata.root": { "package": "acme::tasks", "children": [
  { "object.entity": { "name": "Task", "children": [
    { "source.rdb": { "@table": "tasks" } },
    { "field.long": { "name": "id" } },
    { "field.string": { "name": "title", "@required": true } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
  ] } }
] } }"#;

const CONFIG_LIBRARY_ONLY: &str = r#"{
  "schema_version": 1,
  "libraries": ["timers"],
  "timers": { "generate": false }
}"#;

const PROBE_DEPS: &str = r#"
meta_http = { path = "../out/meta_http" }
metaobjects = "1.3"
axum = { version = "0.8", default-features = false, features = ["http1", "tokio"] }
serde_json = "1"
tokio = { version = "1", features = ["rt", "macros", "net", "io-util"] }
"#;

#[test]
fn generated_axum_timers_router_matches_all_shared_cases_and_key_rules() {
    let cases_path = repo_root().join("fixtures/timers-endpoint-conformance/cases.json");
    let gens = crate_generator_list();
    let project = Scratch::project(
        "timers-endpoint-axum",
        &[
            ("metaobjects/meta.json", MODEL),
            (".metaobjects/config.json", CONFIG_LIBRARY_ONLY),
            (GENERATOR_LIST_FILE, &gens),
        ],
    );
    generate_all(&project, &[]);

    let probe_src = format!(
        r##"
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{{AtomicI64, Ordering}};
use metaobjects::timers::TimerRegistry;
use metaobjects::timers_endpoint::{{KnownTimer, create_timers_guard_with, parse_query}};
use serde_json::Value;
use tokio::io::{{AsyncReadExt, AsyncWriteExt}};
use tokio::net::{{TcpListener, TcpStream}};

fn parse_iso_ms(s: &str) -> i64 {{
    parse_query(&format!("changedSince={{s}}"), 0)
        .unwrap()
        .changed_since_ms
        .unwrap()
}}

async fn serve(app: axum::Router) -> SocketAddr {{
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {{
        axum::serve(listener, app).await.unwrap();
    }});
    addr
}}

async fn send(
    addr: SocketAddr,
    method: &str,
    path: &str,
    auth: Option<&str>,
    accept: Option<&str>,
) -> (u16, HashMap<String, String>, String) {{
    let mut s = TcpStream::connect(addr).await.unwrap();
    let mut req = format!("{{method}} {{path}} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n");
    if let Some(a) = auth {{
        req.push_str(&format!("Authorization: {{a}}\r\n"));
    }}
    if let Some(acc) = accept {{
        req.push_str(&format!("Accept: {{acc}}\r\n"));
    }}
    req.push_str("\r\n");
    s.write_all(req.as_bytes()).await.unwrap();
    let mut raw = Vec::new();
    s.read_to_end(&mut raw).await.unwrap();
    let text = String::from_utf8(raw).unwrap();
    let (head, body) = text.split_once("\r\n\r\n").unwrap();
    let mut lines = head.lines();
    let status: u16 = lines.next().unwrap().split_whitespace().nth(1).unwrap().parse().unwrap();
    let mut headers = HashMap::new();
    for line in lines {{
        if let Some((k, v)) = line.split_once(':') {{
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }}
    }}
    (status, headers, body.to_string())
}}

#[tokio::main(flavor = "current_thread")]
async fn main() {{
    let raw = std::fs::read_to_string({cases_path:?}).unwrap();
    let root: Value = serde_json::from_str(&raw).unwrap();
    let started_at = parse_iso_ms(root["startedAt"].as_str().unwrap());
    let now_ms = parse_iso_ms(root["now"].as_str().unwrap());
    let copy_id = root["copyId"].as_str().unwrap().to_string();
    let key_env = root["keyEnv"].as_str().unwrap();
    let key = root["key"].as_str().unwrap().to_string();

    let clock = Arc::new(AtomicI64::new(started_at));
    let clock_reader = Arc::clone(&clock);
    let reg = Arc::new(TimerRegistry::with_options(10_000, move || clock_reader.load(Ordering::Relaxed)));
    for rec in root["recorded"].as_array().unwrap() {{
        let at = parse_iso_ms(rec["at"].as_str().unwrap());
        clock.store(at, Ordering::Relaxed);
        reg.record(
            rec["name"].as_str().unwrap(),
            rec["kind"].as_str().unwrap(),
            rec["durationMs"].as_f64().unwrap(),
            rec["failed"].as_bool().unwrap(),
        );
    }}
    let known: Vec<KnownTimer> = root["known"]
        .as_array()
        .unwrap()
        .iter()
        .map(|k| KnownTimer {{
            name: k["name"].as_str().unwrap().to_string(),
            kind: k["kind"].as_str().unwrap().to_string(),
        }})
        .collect();

    let key_clone = key.clone();
    let key_env_s = key_env.to_string();
    let guard = create_timers_guard_with(key_env, move |k| (k == key_env_s).then(|| key_clone.clone()));
    let unset_guard = create_timers_guard_with(key_env, |_| None);

    let addr = serve(meta_http::timers_router_with(
        guard,
        "",
        Some(reg.clone()),
        known.clone(),
        Some(copy_id.clone()),
        Some(Arc::new(move || now_ms)),
    ))
    .await;
    let unset_addr = serve(meta_http::timers_router_with(
        unset_guard,
        "",
        Some(reg.clone()),
        known.clone(),
        Some(copy_id.clone()),
        Some(Arc::new(move || now_ms)),
    ))
    .await;

    let (u_status, u_hdrs, u_body) = send(addr, "GET", "/no-such-route", None, None).await;
    assert_eq!(u_status, 404);

    let cases = root["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 35);
    let assert_rows = |name: &str, exp_json: &[Value], actual: &[Value]| {{
        assert_eq!(actual.len(), exp_json.len(), "{{name}}");
        for (i, (a, e)) in actual.iter().zip(exp_json).enumerate() {{
            assert_eq!(a["name"], e["name"], "{{name}}[{{i}}]");
            assert_eq!(a["kind"], e["kind"], "{{name}}[{{i}}]");
            assert_eq!(a["calls"], e["calls"], "{{name}}[{{i}}]");
            assert_eq!(a["failed"], e["failed"], "{{name}}[{{i}}]");
            assert_eq!(a["totalMs"], e["totalMs"], "{{name}}[{{i}}]");
            assert_eq!(a["maxMs"], e["maxMs"], "{{name}}[{{i}}]");
            for f in ["p50Ms", "p95Ms"] {{
                let ev = e[f].as_f64().unwrap();
                let av = a[f].as_f64().unwrap();
                assert!((av - ev).abs() / ev.max(1.0) < 0.09, "{{name}}[{{i}}].{{f}}");
            }}
        }}
    }};
    for c in cases {{
        let name = c["name"].as_str().unwrap();
        let query = c["query"].as_str().unwrap();
        let accept = c["accept"].as_str();
        let auth = c["authorization"].as_str();
        let unset = c["unsetKey"].as_bool().unwrap_or(false);
        let expect = &c["expect"];
        let exp_status = expect["status"].as_u64().unwrap() as u16;
        let path = if query.is_empty() {{ "/timers".to_string() }} else {{ format!("/timers?{{query}}") }};
        let target = if unset {{ unset_addr }} else {{ addr }};
        let (status, hdrs, body) = send(target, "GET", &path, auth, accept).await;
        assert_eq!(status, exp_status, "{{name}}: body={{body}}");
        if exp_status == 404 {{
            assert_eq!(body, u_body, "{{name}}: 404 body must match unknown route");
            assert_eq!(hdrs.get("content-type"), u_hdrs.get("content-type"), "{{name}}: 404 content-type");
            assert!(!hdrs.contains_key("cache-control"), "{{name}}: 404 must not send Cache-Control");
        }}
        if let Some(exp_ct) = expect["contentType"].as_str() {{
            assert_eq!(hdrs.get("content-type").map(String::as_str), Some(exp_ct), "{{name}}");
            assert_eq!(hdrs.get("cache-control").map(String::as_str), Some("no-store"), "{{name}}");
        }}
        if let Some(exp_text) = expect["text"].as_str() {{
            assert_eq!(body, exp_text, "{{name}}");
        }}
        if let Some(exp_json) = expect["json"].as_array() {{
            let actual: Vec<Value> = serde_json::from_str(&body).unwrap();
            assert_rows(name, exp_json, &actual);
        }}
        if let Some(exp_env) = expect["envelope"].as_object() {{
            let actual: Value = serde_json::from_str(&body).unwrap();
            let obj = actual.as_object().unwrap();
            assert_eq!(obj.len(), 3, "{{name}} envelope keys");
            assert_eq!(obj["startedAt"], exp_env["startedAt"], "{{name}}.startedAt");
            assert_eq!(obj["copyId"], exp_env["copyId"], "{{name}}.copyId");
            assert_rows(name, exp_env["rows"].as_array().unwrap(), obj["rows"].as_array().unwrap());
        }}
        if let Some(exp_err) = expect.get("error") {{
            assert_eq!(hdrs.get("cache-control").map(String::as_str), Some("no-store"), "{{name}}");
            let actual: Value = serde_json::from_str(&body).unwrap();
            assert_eq!(&actual, exp_err, "{{name}}");
        }}
    }}

    // Non-GET probe returns identical empty 404 (never 405 leaking route existence)
    let (p_status, p_hdrs, p_body) = send(addr, "POST", "/timers", Some(&format!("Bearer {{key}}")), None).await;
    assert_eq!(p_status, 404);
    assert_eq!(p_body, u_body);
    assert_eq!(p_hdrs.get("content-type"), u_hdrs.get("content-type"));
    assert!(!p_hdrs.contains_key("cache-control"));

    // Prefix normalization ("/", "/api/", "/api") + non-resetting consecutive reads
    for (prefix, path) in [("/", "/timers"), ("/api/", "/api/timers"), ("/api", "/api/timers")] {{
        let g = create_timers_guard_with("K", |_| Some("s".into()));
        let p_addr = serve(meta_http::timers_router_with(
            g,
            prefix,
            Some(reg.clone()),
            vec![],
            Some("abcd".into()),
            Some(Arc::new(move || now_ms)),
        ))
        .await;
        let (s1, _, b1) = send(p_addr, "GET", path, Some("Bearer s"), Some("application/json")).await;
        let (s2, _, b2) = send(p_addr, "GET", path, Some("Bearer s"), Some("application/json")).await;
        assert_eq!(s1, 200, "prefix={{prefix}}");
        assert_eq!(s2, 200, "prefix={{prefix}}");
        assert_eq!(b1, b2, "reading must never reset counters");
    }}

    // Default env-var mount `timers_router`: unset env var registers no route
    let env_addr = serve(meta_http::timers_router("METAOBJECTS_UNSET_TIMERS_KEY_TEST", "")).await;
    let (es, _, eb) = send(env_addr, "GET", "/timers", Some("Bearer anything"), None).await;
    assert_eq!(es, 404);
    assert_eq!(eb, u_body);
}}
"##
    );

    let ws = generated_workspace(
        "timers-endpoint-axum-ws",
        &project,
        Some((PROBE_DEPS, &probe_src)),
    );
    assert_formatted(&ws);
    run_probe(&ws);
    let text = std::fs::read_to_string(&cases_path).unwrap();
    let file: serde_json::Value = serde_json::from_str(&text).unwrap();
    for case in file["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        proof::prove(&format!("timers-endpoint-conformance/cases#{name}"));
    }
}

#[test]
fn timers_library_without_entities_emits_no_meta_http_or_dangling_deps() {
    let gens = crate_generator_list();
    let project = Scratch::project(
        "timers-lib-no-entities",
        &[
            (
                "metaobjects/meta.json",
                r#"{ "metadata.root": { "package": "acme::empty", "children": [] } }"#,
            ),
            (".metaobjects/config.json", CONFIG_LIBRARY_ONLY),
            (GENERATOR_LIST_FILE, &gens),
        ],
    );
    generate_all(&project, &[]);

    let out = project.path().join("generated");
    assert!(
        !out.join("meta_http").exists(),
        "meta_http must not be emitted when the project has no generated routes"
    );
    if out.is_dir() {
        for entry in std::fs::read_dir(&out).unwrap() {
            let dir = entry.unwrap().path();
            let manifest = dir.join("Cargo.toml");
            if manifest.is_file() {
                let text = std::fs::read_to_string(&manifest).unwrap();
                for dep in ["../meta_service", "../meta_store"] {
                    if text.contains(dep) {
                        let target = dir.join(dep).join("Cargo.toml");
                        assert!(
                            target.is_file(),
                            "{} has dangling path dependency {dep}",
                            manifest.display()
                        );
                    }
                }
            }
        }
    }
}
