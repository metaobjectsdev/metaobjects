//! End-to-end proving tests for the Rust `security-tests` generator.
//!
//! Generates the full Rust stack (`entity`, `rules-names`, `contract-types`, `repository`,
//! `service`, `service-routes`, `security-tests`) into a scratch Cargo workspace, verifies
//! `rustfmt --check`, `cargo check`, and lockfile pinning (`tests/gen-check.lock`), and runs
//! the generated `meta_security_tests` suite over `tower::ServiceExt::oneshot` against the real
//! generated axum router on in-memory SQLite:
//!   1. Green on `fixtures/api-contract-conformance/guarded/` with zero seed data.
//!   2. Red when the policy ignores the actor (fails the 401 unauthenticated check).
//!   3. Red when the policy grants every authenticated actor (fails the 403 forbidden check).
//!   4. Green on `fixtures/security-tests-conformance/operations-and-rules/` (covering `@public`,
//!      `@permission`, derived lifecycle commands, `@inputRef`, and custom `maxLimit: 100`).

mod common;

use std::path::{Path, PathBuf};

use common::{Scratch, assert_builds, assert_formatted, assert_pinned, cargo, generated_workspace};
use metaobjects_codegen::{RunOptions, run, shipped_generators};

const GUARDED_SCHEMA: &str = r#"CREATE TABLE "items" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "priceCents" INTEGER NOT NULL
);
CREATE TABLE "tags" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL
);
CREATE TABLE "item_tags" (
    "itemId" INTEGER NOT NULL REFERENCES "items" ("id"),
    "tagId" INTEGER NOT NULL REFERENCES "tags" ("id"),
    PRIMARY KEY ("itemId", "tagId")
);
CREATE TABLE "assets" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "pages" INTEGER,
    "durationSec" INTEGER
);
CREATE VIEW "v_item_summary" AS
    SELECT "id", "name", "priceCents" FROM "items";
CREATE VIEW "v_category_totals" AS
    SELECT "category", COUNT("id") AS "items", SUM("priceCents") AS "totalPriceCents"
    FROM "items" GROUP BY "category";
"#;

const OPS_SCHEMA: &str = r#"CREATE TABLE "shipments" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "trackingNumber" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft'
);
INSERT INTO "shipments" ("id", "trackingNumber", "destination", "status")
    VALUES (1, 'TRK-1', 'Berlin', 'draft');
"#;

fn fixture_file(rel: &str) -> String {
    let p = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures")
        .join(rel);
    std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("read {}: {e}", p.display()))
}

fn generate_guarded_stack(project: &Scratch, api_prefix: &str) {
    let config = format!(
        r#"{{ "generators": ["entity", "rules-names", "contract-types", "repository", "service", "service-routes", {{ "name": "security-tests", "options": {{ "apiPrefix": {api_prefix:?} }} }}] }}"#
    );
    project.write("metaobjects.config.json", &config);
    let mut opts = RunOptions::new(project.path());
    opts.out_dir = PathBuf::from("generated");
    run(&opts, &shipped_generators()).unwrap_or_else(|e| panic!("gen failed: {e}"));
}

#[test]
fn guarded_security_tests_prove_401_403_granted_and_limit_over_axum() {
    let project = Scratch::project(
        "sec-tests-guarded",
        &[
            (
                ".metaobjects/config.json",
                &fixture_file("api-contract-conformance/guarded/.metaobjects/config.json"),
            ),
            (
                "metaobjects/meta.json",
                &fixture_file("api-contract-conformance/guarded/meta.json"),
            ),
        ],
    );
    generate_guarded_stack(&project, "/api");

    let deps = r#"
acme_catalog = { path = "../out/acme_catalog" }
acme_catalog_rules = { path = "../out/acme_catalog_rules" }
acme_catalog_store = { path = "../out/acme_catalog_store" }
acme_catalog_service = { path = "../out/acme_catalog_service" }
acme_catalog_http = { path = "../out/acme_catalog_http" }
meta_http = { path = "../out/meta_http" }
meta_security_tests = { path = "../out/meta_security_tests" }
axum = { version = "0.8", default-features = false }
serde_json = "1"
sqlx = { version = "0.8", default-features = false, features = ["sqlite", "runtime-tokio"] }
tokio = { version = "1", features = ["macros", "rt"] }
"#;

    let probe_main = format!(
        r##"
use sqlx::sqlite::SqlitePoolOptions;

const SCHEMA: &str = {schema:?};

#[derive(Clone)]
struct Actor {{
    grants: Vec<String>,
}}

fn header(h: &axum::http::HeaderMap, name: &str) -> String {{
    h.get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string()
}}

fn read_actor(h: &axum::http::HeaderMap) -> Option<Actor> {{
    if header(h, "x-actor").is_empty() {{
        return None;
    }}
    let grants = header(h, "x-grants")
        .split(',')
        .map(str::trim)
        .filter(|g| !g.is_empty())
        .map(str::to_string)
        .collect();
    Some(Actor {{ grants }})
}}

#[derive(Clone, Copy)]
enum PolicyMode {{
    Strict,
    IgnoreActor,
    AllowAnyActor,
}}

struct TestPolicy(PolicyMode);

impl acme_catalog_service::CatalogPolicy<Actor, sqlx::SqliteConnection> for TestPolicy {{
    async fn allows<'a>(
        &'a self,
        permission: acme_catalog_rules::Permission,
        actor: Option<&'a Actor>,
        _row: Option<&'a serde_json::Value>,
        _input: Option<&'a serde_json::Value>,
        _conn: &'a mut sqlx::SqliteConnection,
    ) -> Result<bool, acme_catalog_service::CatalogError> {{
        match self.0 {{
            PolicyMode::Strict => Ok(actor.is_some_and(|a| a.grants.iter().any(|g| g == permission.name()))),
            PolicyMode::IgnoreActor => Ok(true),
            PolicyMode::AllowAnyActor => Ok(actor.is_some()),
        }}
    }}
}}

struct Harness {{
    pool: sqlx::SqlitePool,
    mode: PolicyMode,
}}

impl meta_security_tests::SecurityHarness for Harness {{
    fn router(&self) -> axum::Router {{
        let service = acme_catalog_service::CatalogService::new(self.pool.clone(), TestPolicy(self.mode));
        axum::Router::new().nest(
            "/api",
            acme_catalog_http::router(service, meta_http::ActorFn(read_actor)),
        )
    }}

    fn headers(&self, grants: Option<&[&str]>) -> Vec<(String, String)> {{
        match grants {{
            None => Vec::new(),
            Some(list) => vec![
                ("x-actor".to_string(), "tester".to_string()),
                ("x-grants".to_string(), list.join(",")),
            ],
        }}
    }}
}}

async fn make_pool() -> sqlx::SqlitePool {{
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::raw_sql(SCHEMA).execute(&pool).await.unwrap();
    pool
}}

fn main() {{}}

#[cfg(test)]
mod tests {{
    use super::*;

    #[tokio::test]
    async fn strict_policy_passes_entire_generated_security_suite() {{
        let harness = Harness {{ pool: make_pool().await, mode: PolicyMode::Strict }};
        meta_security_tests::run_all(&harness).await;
    }}

    #[tokio::test]
    #[should_panic(expected = "expected 401")]
    async fn open_policy_fails_unauthenticated_401_check() {{
        let harness = Harness {{ pool: make_pool().await, mode: PolicyMode::IgnoreActor }};
        meta_security_tests::run_all(&harness).await;
    }}

    #[tokio::test]
    #[should_panic(expected = "expected 403")]
    async fn allow_any_actor_policy_fails_forbidden_403_check() {{
        let harness = Harness {{ pool: make_pool().await, mode: PolicyMode::AllowAnyActor }};
        meta_security_tests::run_all(&harness).await;
    }}
}}
"##,
        schema = GUARDED_SCHEMA
    );

    let ws = generated_workspace("sec-tests-guarded", &project, Some((deps, &probe_main)));
    assert_formatted(&ws);
    assert_builds(&ws, "guarded security-tests");
    assert_pinned(&ws);

    let out = cargo(ws.path(), &["test", "-p", "probe", "--", "--nocapture"]);
    assert!(
        out.status.success(),
        "generated security-tests failed:\n{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
}

#[test]
fn operations_and_rules_security_tests_prove_public_commands_and_custom_limit() {
    let project = Scratch::project(
        "sec-tests-ops",
        &[
            (
                ".metaobjects/config.json",
                &fixture_file(
                    "security-tests-conformance/operations-and-rules/.metaobjects/config.json",
                ),
            ),
            (
                "metaobjects/meta.json",
                &fixture_file("security-tests-conformance/operations-and-rules/meta.json"),
            ),
        ],
    );
    generate_guarded_stack(&project, "/api");

    let deps = r#"
acme_shipping = { path = "../out/acme_shipping" }
acme_shipping_contract = { path = "../out/acme_shipping_contract" }
acme_shipping_rules = { path = "../out/acme_shipping_rules" }
acme_shipping_store = { path = "../out/acme_shipping_store" }
acme_shipping_service = { path = "../out/acme_shipping_service" }
acme_shipping_http = { path = "../out/acme_shipping_http" }
meta_contract = { path = "../out/meta_contract" }
meta_http = { path = "../out/meta_http" }
meta_service = { path = "../out/meta_service" }
meta_store = { path = "../out/meta_store" }
meta_security_tests = { path = "../out/meta_security_tests" }
axum = { version = "0.8", default-features = false }
serde_json = "1"
sqlx = { version = "0.8", default-features = false, features = ["sqlite", "runtime-tokio"] }
tokio = { version = "1", features = ["macros", "rt"] }
"#;

    let probe_main = format!(
        r##"
use sqlx::sqlite::SqlitePoolOptions;

const SCHEMA: &str = {schema:?};

#[derive(Clone)]
struct Actor {{
    grants: Vec<String>,
}}

fn header(h: &axum::http::HeaderMap, name: &str) -> String {{
    h.get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string()
}}

fn read_actor(h: &axum::http::HeaderMap) -> Option<Actor> {{
    if header(h, "x-actor").is_empty() {{
        return None;
    }}
    let grants = header(h, "x-grants")
        .split(',')
        .map(str::trim)
        .filter(|g| !g.is_empty())
        .map(str::to_string)
        .collect();
    Some(Actor {{ grants }})
}}

struct Grants;

impl acme_shipping_service::ShippingPolicy<Actor, sqlx::SqliteConnection> for Grants {{
    async fn allows<'a>(
        &'a self,
        permission: acme_shipping_rules::Permission,
        actor: Option<&'a Actor>,
        _row: Option<&'a serde_json::Value>,
        _input: Option<&'a serde_json::Value>,
        _conn: &'a mut sqlx::SqliteConnection,
    ) -> Result<bool, acme_shipping_service::ShippingError> {{
        Ok(actor.is_some_and(|a| a.grants.iter().any(|g| g == permission.name())))
    }}
}}

struct Bodies;

impl acme_shipping_service::ShippingBodies<Actor, sqlx::SqliteConnection> for Bodies {{
    async fn track<'a>(
        &'a self,
        _input: &'a acme_shipping::TrackInput,
        cx: meta_service::Cx<'a, Actor, sqlx::SqliteConnection>,
    ) -> Result<acme_shipping::Shipment, meta_service::BodyError<meta_contract::NoBusinessError>> {{
        acme_shipping_store::shipment::get(cx.conn, 1)
            .await
            .map_err(meta_service::BodyError::from)?
            .ok_or_else(|| meta_service::BodyError::from(meta_service::ServiceError::NotFound))
    }}

    async fn book_shipment<'a>(
        &'a self,
        _input: &'a acme_shipping::BookInput,
        _cx: meta_service::Cx<'a, Actor, sqlx::SqliteConnection>,
    ) -> Result<acme_shipping::BookingReceipt, meta_service::BodyError<meta_contract::NoBusinessError>> {{
        Ok(acme_shipping::BookingReceipt {{
            tracking_number: "TRK-NEW".to_string(),
        }})
    }}

    async fn cancel_shipment<'a>(
        &'a self,
        _input: &'a acme_shipping::CancelInput,
        _row: &'a acme_shipping::Shipment,
        _cx: meta_service::Cx<'a, Actor, sqlx::SqliteConnection>,
    ) -> Result<acme_shipping_service::CancelShipmentMove, meta_service::BodyError<meta_contract::NoBusinessError>> {{
        Ok(acme_shipping_service::CancelShipmentMove::Cancel)
    }}

    async fn my_shipments<'a>(
        &'a self,
        _query: &'a meta_store::Query,
        _cx: meta_service::Cx<'a, Actor, sqlx::SqliteConnection>,
    ) -> Result<Vec<acme_shipping::Shipment>, meta_service::BodyError<meta_contract::NoBusinessError>> {{
        Ok(Vec::new())
    }}
}}

struct Harness {{
    pool: sqlx::SqlitePool,
}}

impl meta_security_tests::SecurityHarness for Harness {{
    fn router(&self) -> axum::Router {{
        let service = acme_shipping_service::ShippingService::new(self.pool.clone(), Grants, Bodies);
        axum::Router::new().nest(
            "/api",
            acme_shipping_http::router(service, meta_http::ActorFn(read_actor)),
        )
    }}

    fn headers(&self, grants: Option<&[&str]>) -> Vec<(String, String)> {{
        match grants {{
            None => Vec::new(),
            Some(list) => vec![
                ("x-actor".to_string(), "tester".to_string()),
                ("x-grants".to_string(), list.join(",")),
            ],
        }}
    }}
}}

fn main() {{}}

#[cfg(test)]
mod tests {{
    use super::*;

    #[tokio::test]
    async fn operations_and_rules_suite_passes() {{
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(SCHEMA).execute(&pool).await.unwrap();
        let harness = Harness {{ pool }};
        meta_security_tests::run_all(&harness).await;
    }}
}}
"##,
        schema = OPS_SCHEMA
    );

    let ws = generated_workspace("sec-tests-ops", &project, Some((deps, &probe_main)));
    let fmt = std::process::Command::new("rustfmt")
        .args(["--check", "--edition", "2021", "src/lib.rs"])
        .current_dir(ws.path().join("out/meta_security_tests"))
        .output()
        .expect("rustfmt runs");
    assert!(
        fmt.status.success(),
        "meta_security_tests is not rustfmt-clean:\n{}{}",
        String::from_utf8_lossy(&fmt.stdout),
        String::from_utf8_lossy(&fmt.stderr)
    );
    assert_builds(&ws, "operations-and-rules security-tests");
    assert_pinned(&ws);

    let out = cargo(ws.path(), &["test", "-p", "probe", "--", "--nocapture"]);
    assert!(
        out.status.success(),
        "operations-and-rules security-tests failed:\n{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
}
