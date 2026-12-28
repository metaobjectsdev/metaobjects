//! Proves a delete stopped by `ON DELETE RESTRICT` answers `409 constraint_violation`
//! (`foreign_key`) in a generated Rust app on real SQLite and PostgreSQL, while an app's own
//! trigger error still answers `500 internal`.

mod common;

use std::process::Command;

use common::{
    Scratch, assert_builds, assert_formatted, assert_pinned, generate_all, generated_workspace,
};
use metaobjects_codegen::generator_list::GENERATOR_LIST_FILE;

const MODEL: &str = r#"{ "metadata.root": { "package": "restrict_demo", "children": [
  { "object.entity": { "name": "Parent", "children": [
    { "source.rdb": { "@table": "parents" } },
    { "field.long": { "name": "id" } },
    { "field.string": { "name": "name", "@required": true } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
  ] } }
] } }"#;

const CONFIG: &str = r#"{ "schema_version": 1, "api": { "guard": "open" } }"#;

const PROBE_DEPS: &str = r#"
restrict_demo = { path = "../out/restrict_demo" }
restrict_demo_service = { path = "../out/restrict_demo_service" }
restrict_demo_http = { path = "../out/restrict_demo_http" }
meta_http = { path = "../out/meta_http" }
axum = { version = "0.8", default-features = false, features = ["http1", "tokio"] }
serde_json = "1"
sqlx = { version = "0.8", default-features = false, features = ["runtime-tokio", "sqlite", "postgres"] }
tokio = { version = "1", features = ["rt", "macros", "net"] }
"#;

const PROBE_MAIN: &str = r##"
use restrict_demo_service::RestrictDemoService;
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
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

async fn serve(app: axum::Router) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    addr
}

async fn test_sqlite() {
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
        PRAGMA foreign_keys = ON;
        CREATE TABLE "parents" (
            "id" INTEGER PRIMARY KEY NOT NULL,
            "name" TEXT NOT NULL
        );
        CREATE TABLE "children" (
            "id" INTEGER PRIMARY KEY NOT NULL,
            "parent_id" INTEGER NOT NULL REFERENCES "parents"("id") ON DELETE RESTRICT
        );
        CREATE TRIGGER "block_protected_delete" BEFORE DELETE ON "parents"
        WHEN OLD."name" = 'trigger-blocked'
        BEGIN
            SELECT RAISE(ABORT, 'app trigger 23001: FOREIGN KEY constraint failed in app');
        END;
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    let app = axum::Router::new().nest(
        "/api",
        restrict_demo_http::router(RestrictDemoService::<_, ()>::new(pool.clone()), ()),
    );
    let addr = serve(app).await;

    let (st, p1) = send(&addr, "POST", "/api/parents", Some(json!({ "name": "has-child" }))).await;
    assert_eq!(st, 201, "{p1}");
    let id1 = p1["id"].as_i64().unwrap();
    sqlx::query(r#"INSERT INTO "children" ("parent_id") VALUES (?)"#)
        .bind(id1)
        .execute(&pool)
        .await
        .unwrap();

    let (st, body) = send(&addr, "DELETE", &format!("/api/parents/{id1}"), None).await;
    assert_eq!(st, 409, "SQLite ON DELETE RESTRICT must answer 409: {body}");
    assert_eq!(body, json!({ "error": "constraint_violation", "constraint": "foreign_key" }));

    let (st, p2) =
        send(&addr, "POST", "/api/parents", Some(json!({ "name": "trigger-blocked" }))).await;
    assert_eq!(st, 201, "{p2}");
    let id2 = p2["id"].as_i64().unwrap();
    let (st, body) = send(&addr, "DELETE", &format!("/api/parents/{id2}"), None).await;
    assert_eq!(st, 500, "SQLite user trigger must answer 500: {body}");
    assert_eq!(body, json!({ "error": "internal" }));
}

async fn test_postgres(url: &str) {
    let pool = PgPoolOptions::new().max_connections(4).connect(url).await.unwrap();
    sqlx::raw_sql(
        r#"
        DROP TABLE IF EXISTS "children";
        DROP TABLE IF EXISTS "parents";
        CREATE TABLE "parents" (
            "id" BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            "name" TEXT NOT NULL
        );
        CREATE TABLE "children" (
            "id" BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            "parent_id" BIGINT NOT NULL REFERENCES "parents"("id") ON DELETE RESTRICT
        );
        CREATE OR REPLACE FUNCTION block_protected_delete() RETURNS trigger AS $$
        BEGIN
            IF OLD."name" = 'trigger-blocked' THEN
                RAISE EXCEPTION 'app trigger: cannot delete protected parent';
            END IF;
            RETURN OLD;
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER trg_block_protected_delete
            BEFORE DELETE ON "parents"
            FOR EACH ROW EXECUTE FUNCTION block_protected_delete();
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();
    let app = axum::Router::new().nest(
        "/api",
        restrict_demo_http::router(RestrictDemoService::<_, ()>::new(pool.clone()), ()),
    );
    let addr = serve(app).await;

    let (st, p1) = send(&addr, "POST", "/api/parents", Some(json!({ "name": "has-child" }))).await;
    assert_eq!(st, 201, "{p1}");
    let id1 = p1["id"].as_i64().unwrap();
    sqlx::query(r#"INSERT INTO "children" ("parent_id") VALUES ($1)"#)
        .bind(id1)
        .execute(&pool)
        .await
        .unwrap();

    let (st, body) = send(&addr, "DELETE", &format!("/api/parents/{id1}"), None).await;
    assert_eq!(st, 409, "Postgres ON DELETE RESTRICT must answer 409: {body}");
    assert_eq!(body, json!({ "error": "constraint_violation", "constraint": "foreign_key" }));

    let (st, p2) =
        send(&addr, "POST", "/api/parents", Some(json!({ "name": "trigger-blocked" }))).await;
    assert_eq!(st, 201, "{p2}");
    let id2 = p2["id"].as_i64().unwrap();
    let (st, body) = send(&addr, "DELETE", &format!("/api/parents/{id2}"), None).await;
    assert_eq!(st, 500, "Postgres user trigger must answer 500: {body}");
    assert_eq!(body, json!({ "error": "internal" }));
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    test_sqlite().await;
    if let Ok(url) = std::env::var("PG_URL") {
        test_postgres(&url).await;
    }
}
"##;

fn start_postgres() -> Option<(String, String)> {
    let docker = |args: &[&str]| -> Option<String> {
        let out = Command::new("docker").args(args).output().ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
    };
    docker(&["info", "--format", "{{.ServerVersion}}"])?;
    let image = std::env::var("MO_RUST_PG_IMAGE").unwrap_or_else(|_| "postgres:18-alpine".into());
    let id = docker(&[
        "run",
        "-d",
        "--rm",
        "--label",
        "dev.metaobjects.rust-restrict-test=1",
        "--tmpfs",
        "/var/lib/postgresql:rw,size=1g",
        "-e",
        "POSTGRES_PASSWORD=test",
        "-p",
        "127.0.0.1::5432",
        &image,
        "-c",
        "fsync=off",
        "-c",
        "synchronous_commit=off",
        "-c",
        "full_page_writes=off",
    ])
    .expect("docker started postgres");
    let port = docker(&["port", &id, "5432/tcp"])
        .expect("published port")
        .lines()
        .next()
        .unwrap()
        .rsplit(':')
        .next()
        .unwrap()
        .to_string();
    let started = std::time::Instant::now();
    while docker(&[
        "exec",
        &id,
        "pg_isready",
        "-q",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
    ])
    .is_none()
    {
        if started.elapsed() >= std::time::Duration::from_secs(90) {
            let _ = Command::new("docker")
                .args(["rm", "-f", "-v", &id])
                .output();
            panic!("Postgres did not come up");
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    Some((
        id,
        format!("postgres://postgres:test@127.0.0.1:{port}/postgres"),
    ))
}

#[test]
fn restrict_delete_answers_409_and_user_trigger_stays_500_on_sqlite_and_postgres() {
    let gen_list = common::crate_generator_list();
    let project = Scratch::project(
        "restrict-constraint",
        &[
            ("metaobjects/meta.json", MODEL),
            (".metaobjects/config.json", CONFIG),
            (GENERATOR_LIST_FILE, gen_list.as_str()),
        ],
    );
    generate_all(&project, &[]);
    let ws = generated_workspace(
        "restrict-constraint-ws",
        &project,
        Some((PROBE_DEPS, PROBE_MAIN)),
    );
    assert_formatted(&ws);
    assert_builds(&ws, "restrict-constraint");
    assert_pinned(&ws);

    let pg = start_postgres();
    struct Guard(Option<String>);
    impl Drop for Guard {
        fn drop(&mut self) {
            if let Some(id) = self.0.take() {
                let _ = Command::new("docker")
                    .args(["rm", "-f", "-v", &id])
                    .output();
            }
        }
    }
    let _guard = Guard(pg.as_ref().map(|(id, _)| id.clone()));
    let mut cmd = Command::new(std::env::var_os("CARGO").unwrap_or_else(|| "cargo".into()));
    cmd.args(["run", "-q", "-p", "probe"])
        .current_dir(ws.path())
        .env("CARGO_TARGET_DIR", common::target_dir())
        .env_remove("CARGO_ENCODED_RUSTFLAGS");
    if let Some((_, ref url)) = pg {
        cmd.env("PG_URL", url);
    } else {
        eprintln!("docker unavailable; ran SQLite RESTRICT test only");
    }
    let out = cmd.output().expect("probe runs");
    assert!(
        out.status.success(),
        "restrict probe failed:\n{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
}
