//! Proves opt-in Rust call timers (`"timers": { "generate": true }`):
//! - Absent or `false` generates byte-identical output across every crate.
//! - Enabled wires timers into routes, services, and stores; each call is timed once at the
//!   outermost layer; refusals < 500 (including constraints) are calls and not failures; 5xx
//!   failures and cancelled futures count as failures; hand-written `timed`/`timed_async` share
//!   the same registry.
//! - Ejected copies of `repository`, `service`, and `service-routes` still compile.

mod common;
#[path = "../../test-support/proof.rs"]
mod proof;

use std::collections::BTreeMap;
use std::path::PathBuf;

use common::{
    Scratch, assert_builds, assert_formatted, generate_all, generated_workspace, run_probe,
    shop_files,
};
use metaobjects_codegen::eject::{EngineSource, eject};
use metaobjects_codegen::generator::GenContext;
use metaobjects_codegen::generator_list::GENERATOR_LIST_FILE;
use metaobjects_codegen::project::load_project;

fn generate_map(files: &[(&str, &str)]) -> BTreeMap<String, String> {
    let project = Scratch::project("timers-byte-id", files);
    let loaded = load_project(project.path(), None, false).expect("model loads");
    let ctx = GenContext {
        tree: &loaded.result.tree,
        root: loaded.result.root,
        entities: &[],
        collection: &loaded.collection,
        reference_nodes: &loaded.reference_nodes,
        generated_files: None,
        provided_packages: None,
        registry: &loaded.registry,
    };
    common::crate_generators()
        .iter()
        .flat_map(|g| {
            g.generate(&ctx)
                .unwrap_or_else(|e| panic!("{} failed: {e}", g.name()))
        })
        .map(|f| (f.path, f.content))
        .collect()
}

#[test]
fn timers_absent_empty_and_false_produce_byte_identical_output() {
    let mut absent_files = shop_files();
    absent_files.push((".metaobjects/config.json", r#"{ "schema_version": 1 }"#));
    let absent = generate_map(&absent_files);

    let mut empty_files = shop_files();
    empty_files.push((
        ".metaobjects/config.json",
        r#"{ "schema_version": 1, "timers": {} }"#,
    ));
    let empty = generate_map(&empty_files);

    let mut false_files = shop_files();
    false_files.push((
        ".metaobjects/config.json",
        r#"{ "schema_version": 1, "timers": { "generate": false } }"#,
    ));
    let false_map = generate_map(&false_files);

    assert_eq!(
        absent, empty,
        "timers: {{}} must be byte-identical to absent"
    );
    assert_eq!(
        absent, false_map,
        "timers.generate: false must be byte-identical to absent"
    );
    assert!(
        !absent["meta_http/src/lib.rs"].contains("metaobjects::timers"),
        "off output must not mention timers"
    );
    assert!(
        !absent["meta_service/src/lib.rs"].contains("metaobjects::timers"),
        "off output must not mention timers"
    );
    assert!(
        !absent["meta_store/src/lib.rs"].contains("metaobjects::timers"),
        "off output must not mention timers"
    );
}

const MODEL: &str = r#"{ "metadata.root": { "package": "acme::tasks", "children": [
  { "object.entity": { "name": "Task", "children": [
    { "source.rdb": { "@table": "tasks" } },
    { "field.long": { "name": "id" } },
    { "field.string": { "name": "title", "@required": true, "@filterable": true } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
  ] } }
] } }"#;

const CONFIG_TIMERS_ON: &str = r#"{
  "schema_version": 1,
  "api": { "guard": "open" },
  "timers": { "generate": true }
}"#;

const PROBE_DEPS: &str = r#"
acme_tasks = { path = "../out/acme_tasks" }
acme_tasks_store = { path = "../out/acme_tasks_store" }
acme_tasks_service = { path = "../out/acme_tasks_service" }
acme_tasks_http = { path = "../out/acme_tasks_http" }
meta_http = { path = "../out/meta_http" }
meta_store = { path = "../out/meta_store" }
metaobjects = "1.3"
axum = { version = "0.8", default-features = false, features = ["http1", "tokio"] }
serde_json = "1"
sqlx = { version = "0.8", default-features = false, features = ["runtime-tokio", "sqlite"] }
tokio = { version = "1", features = ["rt", "macros", "net"] }
"#;

const PROBE_HELPERS: &str = r##"
use metaobjects::timers::default_timers;
use serde_json::{Value, json};
use sqlx::sqlite::SqlitePoolOptions;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

async fn send(addr: &str, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
    let body = body.map(|b| b.to_string()).unwrap_or_default();
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: test\r\nConnection: close\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    let mut stream = TcpStream::connect(addr).await.unwrap();
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut raw = String::new();
    stream.read_to_string(&mut raw).await.unwrap();
    let (head, rest) = raw.split_once("\r\n\r\n").unwrap();
    let status = head.split(' ').nth(1).unwrap().parse().unwrap();
    (status, serde_json::from_str(rest).unwrap_or(Value::Null))
}

fn find(name: &str, kind: &str) -> Option<(u64, u64)> {
    default_timers()
        .snapshot()
        .into_iter()
        .find(|r| r.name == name && r.kind == kind)
        .map(|r| (r.calls, r.failed))
}
"##;

const PROBE_MAIN: &str = r##"
use acme_tasks::TaskCreate;
use acme_tasks_service::TasksService;
use metaobjects::timers::{timed, timed_async};

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .min_connections(1)
        .idle_timeout(None)
        .max_lifetime(None)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::raw_sql(
        r#"
        CREATE TABLE "tasks" (
            "id" INTEGER PRIMARY KEY NOT NULL,
            "title" TEXT NOT NULL UNIQUE
        );
        CREATE TRIGGER "fail_trigger" BEFORE INSERT ON "tasks"
        WHEN NEW."title" = 'explode'
        BEGIN
            SELECT RAISE(ABORT, 'app trigger failure');
        END;
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();

    let svc = TasksService::<_, ()>::new(pool.clone());
    let app = axum::Router::new().nest("/api", acme_tasks_http::router(svc, ()));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    // 1. HTTP create -> timed ONCE (not in http + service + store).
    let (st, created) =
        send(&addr, "POST", "/api/tasks", Some(json!({ "title": "first" }))).await;
    assert_eq!(st, 201, "{created}");
    let id = created["id"].as_i64().unwrap();
    assert_eq!(find("acme::tasks::Task", "create"), Some((1, 0)));

    // 2. HTTP 409 unique constraint -> counted as call, NOT failure.
    let (st, dup) =
        send(&addr, "POST", "/api/tasks", Some(json!({ "title": "first" }))).await;
    assert_eq!(st, 409, "{dup}");
    assert_eq!(find("acme::tasks::Task", "create"), Some((2, 0)));

    // 3. HTTP 400 validation / unknown fields -> counted as call, NOT failure.
    let (st, _) = send(&addr, "POST", "/api/tasks", Some(json!({ "extra": 1 }))).await;
    assert_eq!(st, 400);
    assert_eq!(find("acme::tasks::Task", "create"), Some((3, 0)));

    // 4. HTTP 500 user trigger -> counted as call AND failure.
    let (st, _) =
        send(&addr, "POST", "/api/tasks", Some(json!({ "title": "explode" }))).await;
    assert_eq!(st, 500);
    assert_eq!(find("acme::tasks::Task", "create"), Some((4, 1)));

    // 5. HTTP list with withCount -> timed ONCE (list + count inside store suppressed).
    let (st, _) = send(&addr, "GET", "/api/tasks?withCount=true", None).await;
    assert_eq!(st, 200);
    assert_eq!(find("acme::tasks::Task", "list"), Some((1, 0)));
    assert_eq!(find("acme::tasks::Task", "count"), None);

    // 6. HTTP 404 get -> counted as call, NOT failure.
    let (st, _) = send(&addr, "GET", "/api/tasks/9999", None).await;
    assert_eq!(st, 404);
    assert_eq!(find("acme::tasks::Task", "get"), Some((1, 0)));

    // 7. Direct service call (no HTTP) -> timed ONCE at service layer (store suppressed).
    let direct_svc = TasksService::<_, ()>::new(pool.clone());
    let row = direct_svc.get_task(id).await.unwrap();
    assert_eq!(row.title, "first");
    assert_eq!(find("acme::tasks::Task", "get"), Some((2, 0)));
    // Direct service unique constraint -> call, NOT failure.
    assert!(
        direct_svc
            .create_task(None, TaskCreate { title: "first".into() })
            .await
            .is_err()
    );
    assert_eq!(find("acme::tasks::Task", "create"), Some((5, 1)));

    // 8. Direct store call (no service) -> timed ONCE at store layer.
    let mut conn = pool.acquire().await.unwrap();
    let count = acme_tasks_store::task::count(&mut *conn, None).await.unwrap();
    assert_eq!(count, 1);
    assert_eq!(find("acme::tasks::Task", "count"), Some((1, 0)));

    // 9. Hand-written sync and async helpers share the same default_timers() registry.
    assert_eq!(timed("acme::tasks::Task", "priceCheck", || 42), 42);
    assert_eq!(
        timed_async("acme::tasks::Task", "priceCheck", async { 99 }).await,
        99
    );
    assert_eq!(find("acme::tasks::Task", "priceCheck"), Some((2, 0)));
}
"##;

#[test]
fn timers_enabled_wires_routes_services_and_stores_with_single_layer_timing() {
    let gen_list = common::crate_generator_list();
    let project = Scratch::project(
        "timers-on",
        &[
            ("metaobjects/meta.json", MODEL),
            (".metaobjects/config.json", CONFIG_TIMERS_ON),
            (GENERATOR_LIST_FILE, gen_list.as_str()),
        ],
    );
    generate_all(&project, &[]);
    let ws = generated_workspace(
        "timers-on-ws",
        &project,
        Some((PROBE_DEPS, &format!("{PROBE_HELPERS}{PROBE_MAIN}"))),
    );
    assert_formatted(&ws);
    assert_builds(&ws, "timers-on");
    let _ = run_probe(&ws);
    proof::prove("own/timers-data-access");
}

#[test]
fn ejected_repository_service_and_service_routes_compile() {
    let project = Scratch::project(
        "timers-eject",
        &[
            ("metaobjects/meta.json", MODEL),
            (".metaobjects/config.json", CONFIG_TIMERS_ON),
        ],
    );
    let rust_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .canonicalize()
        .unwrap();
    let names = vec![
        "repository".to_string(),
        "service".to_string(),
        "service-routes".to_string(),
    ];
    eject(
        project.path(),
        &names,
        false,
        &EngineSource::Path(rust_root),
    )
    .expect("eject succeeds");
    let check = common::cargo(&project.path().join("codegen"), &["check", "-q"]);
    assert!(
        check.status.success(),
        "ejected generators failed to compile:\n{}",
        String::from_utf8_lossy(&check.stderr)
    );
}

const RULES_MODEL: &str = r#"{ "metadata.root": { "package": "acme::flow", "children": [
  { "object.value": { "name": "Summary", "children": [
    { "field.int": { "name": "count", "@required": true } }
  ] } },
  { "object.entity": { "name": "Ticket", "children": [
    { "source.rdb": { "@table": "tickets" } },
    { "field.long": { "name": "id" } },
    { "field.string": { "name": "title", "@required": true } },
    { "field.enum": { "name": "status", "@required": true, "@values": ["open", "closed"], "@default": "open", "children": [
      { "transition.action": { "name": "close", "@from": ["open"], "@to": "closed", "@public": true } }
    ] } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
  ] } },
  { "api.operational": { "name": "FlowApi", "children": [
    { "operation.query": { "name": "summary", "@outputRef": "Summary", "@public": true, "children": [
      { "binding.rest": { "@method": "GET", "@path": "/tickets/summary" } }
    ] } }
  ] } }
] } }"#;

const RULES_PROBE_DEPS: &str = r#"
acme_flow = { path = "../out/acme_flow" }
acme_flow_service = { path = "../out/acme_flow_service" }
acme_flow_http = { path = "../out/acme_flow_http" }
meta_store = { path = "../out/meta_store" }
metaobjects = "1.3"
axum = { version = "0.8", default-features = false, features = ["http1", "tokio"] }
serde_json = "1"
sqlx = { version = "0.8", default-features = false, features = ["runtime-tokio", "sqlite"] }
tokio = { version = "1", features = ["rt", "macros", "net"] }
"#;

const RULES_PROBE_MAIN: &str = r##"
use acme_flow_service::{Cx, FlowBodies, FlowService, ServiceError, SummaryAnswer};

struct Bodies;

impl<A: Send + Sync, C: meta_store::Conn + ?Sized> FlowBodies<A, C> for Bodies {
    fn summary<'a>(
        &'a self,
        _cx: Cx<'a, A, C>,
    ) -> impl std::future::Future<Output = SummaryAnswer> + Send + 'a {
        async { Ok(acme_flow::Summary { count: 7 }) }
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .min_connections(1)
        .idle_timeout(None)
        .max_lifetime(None)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::raw_sql(
        r#"
        CREATE TABLE "tickets" (
            "id" INTEGER PRIMARY KEY NOT NULL,
            "title" TEXT NOT NULL,
            "status" TEXT NOT NULL DEFAULT 'open'
        );
        INSERT INTO "tickets" ("id", "title") VALUES (1, 'over http'), (2, 'direct');
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();

    let svc = FlowService::<_, (), _>::new(pool.clone(), Bodies);
    let app = axum::Router::new().nest("/api", acme_flow_http::router(svc, ()));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let (st, closed) = send(&addr, "POST", "/api/tickets/1/close", None).await;
    assert_eq!(st, 200, "{closed}");
    assert_eq!(find("acme::flow::Ticket", "close"), Some((1, 0)));
    let (st, refused) = send(&addr, "POST", "/api/tickets/1/close", None).await;
    assert_eq!(st, 409, "{refused}");
    assert_eq!(find("acme::flow::Ticket", "close"), Some((2, 0)));

    let (st, summary) = send(&addr, "GET", "/api/tickets/summary", None).await;
    assert_eq!(st, 200, "{summary}");
    assert_eq!(find("acme::flow::FlowApi", "summary"), Some((1, 0)));

    let direct = FlowService::<_, (), _>::new(pool.clone(), Bodies);
    direct.close_ticket(None, 2).await.unwrap();
    assert_eq!(find("acme::flow::Ticket", "close"), Some((3, 0)));
    assert!(matches!(
        direct.close_ticket(None, 2).await,
        Err(ServiceError::InvalidTransition)
    ));
    assert_eq!(find("acme::flow::Ticket", "close"), Some((4, 0)));

    assert_eq!(direct.summary(None).await.unwrap().count, 7);
    assert_eq!(find("acme::flow::FlowApi", "summary"), Some((2, 0)));

    assert_eq!(find("acme::flow::Ticket", "get"), None);
    assert_eq!(find("acme::flow::Ticket", "transition"), None);
}
"##;

#[test]
fn timers_enabled_times_lifecycle_transitions_and_declared_operations() {
    let gen_list = common::crate_generator_list();
    let project = Scratch::project(
        "timers-rules",
        &[
            ("metaobjects/meta.json", RULES_MODEL),
            (".metaobjects/config.json", CONFIG_TIMERS_ON),
            (GENERATOR_LIST_FILE, gen_list.as_str()),
        ],
    );
    generate_all(&project, &[]);
    let ws = generated_workspace(
        "timers-rules-ws",
        &project,
        Some((
            RULES_PROBE_DEPS,
            &format!("{PROBE_HELPERS}{RULES_PROBE_MAIN}"),
        )),
    );
    assert_formatted(&ws);
    assert_builds(&ws, "timers-rules");
    let _ = run_probe(&ws);
}
