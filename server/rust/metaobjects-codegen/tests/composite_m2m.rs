//! Shared composite-key M:N fixture (`fixtures/persistence-conformance/composite-m2m/`)
//! generated through the Rust `repository` generator and executed against a real SQLite DB,
//! plus a mismatched-composite-arity test confirming no traversal is emitted.

#[path = "../../test-support/proof.rs"]
mod proof;

mod common;

use common::{Scratch, generate_all, generated_workspace, run_probe};
use metaobjects_codegen::generator::GenContext;
use metaobjects_codegen::layers::store::stored_crates;
use metaobjects_codegen::plan::Plan;
use metaobjects_codegen::project::load_project;

const FIXTURE: &str = "../../../fixtures/persistence-conformance/composite-m2m";

const PROBE_DEPS: &str = "acme_composite = { path = \"../out/acme_composite\" }\n\
    acme_composite_http = { path = \"../out/acme_composite_http\" }\n\
    acme_composite_service = { path = \"../out/acme_composite_service\" }\n\
    acme_composite_store = { path = \"../out/acme_composite_store\" }\n\
    meta_store = { path = \"../out/meta_store\" }\n\
    axum = { version = \"0.8\", default-features = false, features = [\"http1\", \"tokio\"] }\n\
    http-body-util = \"0.1\"\n\
    serde = \"1\"\n\
    serde_json = \"1\"\n\
    sqlx = { version = \"0.8\", default-features = false, features = [\"sqlite\", \"runtime-tokio\"] }\n\
    tokio = { version = \"1\", features = [\"rt\", \"macros\"] }\n\
    tower = { version = \"0.5\", default-features = false, features = [\"util\"] }\n";

const PROBE_MAIN: &str = r##"
use acme_composite_store::{catalog, member};
use axum::body::Body;
use axum::http::Request;
use http_body_util::BodyExt;
use sqlx::Connection;
use tower::ServiceExt;

fn names<T: serde::Serialize>(rows: &[T]) -> Vec<String> {
    let mut out: Vec<String> = rows
        .iter()
        .map(|r| serde_json::to_value(r).unwrap()["name"].as_str().unwrap().to_string())
        .collect();
    out.sort();
    out
}

async fn http_call(app: &axum::Router, method: &str, uri: &str, body: &'static str) -> (u16, String) {
    let req = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status().as_u16();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, String::from_utf8_lossy(&bytes).into_owned())
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let mut c = sqlx::SqliteConnection::connect("sqlite::memory:").await.unwrap();
    sqlx::raw_sql(include_str!("../../schema.sql")).execute(&mut c).await.unwrap();
    sqlx::raw_sql(include_str!("../../seed.sql")).execute(&mut c).await.unwrap();

    let expected: serde_json::Value = serde_json::from_str(include_str!("../../expected.json")).unwrap();
    for case in expected["cases"].as_array().unwrap() {
        let Some(single_id) = case.get("singleId").and_then(|v| v.as_i64()) else {
            continue;
        };
        let entity = case["entity"].as_str().unwrap();
        let relation = case["relation"].as_str().unwrap();
        let got = match (entity, relation) {
            ("Catalog", "courses") => names(&catalog::courses_of(&mut c, single_id, None, None).await.unwrap()),
            ("Catalog", "allocations") => names(&catalog::allocations_of(&mut c, single_id, None, None).await.unwrap()),
            ("Member", "allies") => names(&member::allies_of(&mut c, single_id, None, None).await.unwrap()),
            _ => continue,
        };
        let mut want: Vec<String> = case["expectNames"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        want.sort();
        assert_eq!(got, want, "case {}", case["name"].as_str().unwrap());
    }
    let ida = member::allies_of(&mut c, 1, None, None).await.unwrap();
    assert_eq!(names(&ida), ["Jo"], "a row sharing only the first key column must not match");

    // Three-part primary key entity (Allocation) over generated axum routes on SQLite:
    // list works, single-id routes answer 404, and Catalog(7).allocations matches all 3 columns.
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::raw_sql(include_str!("../../schema.sql")).execute(&pool).await.unwrap();
    sqlx::raw_sql(include_str!("../../seed.sql")).execute(&pool).await.unwrap();
    let app = axum::Router::new().nest(
        "/api",
        acme_composite_http::router(acme_composite_service::CompositeService::<_, ()>::new(pool), ()),
    );
    let (st, body) = http_call(&app, "GET", "/api/allocations", "").await;
    assert_eq!(st, 200, "GET /api/allocations: {body}");
    let rows: Vec<serde_json::Value> = serde_json::from_str(&body).unwrap();
    assert_eq!(names(&rows), ["East", "North", "South"]);
    let (st, body) = http_call(&app, "GET", "/api/catalogs/7/allocations", "").await;
    assert_eq!(st, 200, "GET /api/catalogs/7/allocations: {body}");
    let rel_rows: Vec<serde_json::Value> = serde_json::from_str(&body).unwrap();
    assert_eq!(names(&rel_rows), ["South"]);
    for (method, uri) in [
        ("GET", "/api/allocations/1"),
        ("PATCH", "/api/allocations/1"),
        ("PUT", "/api/allocations/1"),
        ("DELETE", "/api/allocations/1"),
        ("GET", "/api/allocations/1/courses"),
    ] {
        let (st, body) = http_call(&app, method, uri, "{}").await;
        assert_eq!(st, 404, "{method} {uri} expected 404, got {st} ({body})");
    }
    println!("OK");
}
"##;

#[test]
fn composite_m2m_traversals_match_full_keys_on_sqlite() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(FIXTURE);
    let read = |rel: &str| std::fs::read_to_string(dir.join(rel)).unwrap();
    let project = Scratch::project(
        "composite-m2m",
        &[
            (".metaobjects/config.json", r#"{ "schema_version": 1 }"#),
            (
                "metaobjects.config.json",
                r#"{ "generators": ["entity", "rules-names", "contract-types", "repository", "service", "service-routes"] }"#,
            ),
            ("metaobjects/meta.json", &read("meta.json")),
        ],
    );
    let mut opts = metaobjects_codegen::RunOptions::new(project.path());
    opts.out_dir = std::path::PathBuf::from("generated");
    metaobjects_codegen::run(&opts, &metaobjects_codegen::shipped_generators())
        .unwrap_or_else(|e| panic!("gen failed: {e}"));
    let ws = generated_workspace(
        "composite-m2m-run",
        &project,
        Some((PROBE_DEPS, PROBE_MAIN)),
    );
    std::fs::write(ws.path().join("schema.sql"), read("schema.sql")).unwrap();
    std::fs::write(ws.path().join("seed.sql"), read("seed.sql")).unwrap();
    std::fs::write(ws.path().join("expected.json"), read("expected.json")).unwrap();
    let out = run_probe(&ws);
    assert_eq!(out.trim(), "OK");
    proof::prove("persistence-conformance/composite-m2m");
}

#[test]
fn mismatched_composite_arity_omits_traversal() {
    let model = r#"{
      "metadata.root": {
        "package": "acme",
        "children": [
          { "object.entity": { "name": "Owner", "children": [
            { "source.rdb": { "@table": "owners" } },
            { "field.long": { "name": "id" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"] } },
            { "relationship.association": { "name": "items", "@cardinality": "many", "@objectRef": "Item", "@through": "OwnerItem" } }
          ] } },
          { "object.entity": { "name": "Item", "children": [
            { "source.rdb": { "@table": "items" } },
            { "field.long": { "name": "id" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"] } }
          ] } },
          { "object.entity": { "name": "OwnerItem", "children": [
            { "source.rdb": { "@table": "owner_items" } },
            { "field.long": { "name": "ownerId" } },
            { "field.long": { "name": "tenantId" } },
            { "field.long": { "name": "itemId" } },
            { "identity.primary": { "name": "pk", "@fields": ["ownerId", "tenantId", "itemId"] } },
            { "identity.reference": { "name": "owner", "@fields": ["ownerId"], "@references": "Owner" } },
            { "identity.reference": { "name": "item", "@fields": ["tenantId", "itemId"], "@references": "Item" } }
          ] } }
        ]
      }
    }"#;
    let project = Scratch::project(
        "composite-m2m-mismatch",
        &[
            (".metaobjects/config.json", r#"{ "schema_version": 1 }"#),
            ("metaobjects/meta.json", model),
        ],
    );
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
    let plan = Plan::build(ctx.tree, ctx.root, ctx.collection, ctx.reference_nodes)
        .expect("Plan::build succeeds");
    assert!(
        plan.warnings
            .iter()
            .any(|w| w.contains("do not match the key")),
        "expected mismatched composite-arity warning, got {:?}",
        plan.warnings
    );
    let crates = stored_crates(&ctx).expect("stored_crates succeeds");
    let owner = crates
        .iter()
        .flat_map(|c| &c.entities)
        .find(|e| e.object == "Owner")
        .expect("Owner entity present");
    assert!(
        owner.traversals.is_empty(),
        "mismatched composite traversal must be omitted"
    );
}

#[test]
fn mixed_composite_and_mismatched_single_column_reference_warns_and_continues() {
    // Either side may be the 2-column valid reference while the other is a mismatched 1-column
    // reference: both must skip the traversal with a warning and let generation succeed.
    let cases = [
        (
            "mismatched-source",
            r#"{ "identity.reference": { "name": "owner", "@fields": ["ownerId"], "@references": "Owner.id,tenantId" } },
               { "identity.reference": { "name": "item", "@fields": ["itemTenantId", "itemId"], "@references": "Item" } }"#,
        ),
        (
            "mismatched-target",
            r#"{ "identity.reference": { "name": "owner", "@fields": ["ownerId", "ownerTenantId"], "@references": "Owner.id,tenantId" } },
               { "identity.reference": { "name": "item", "@fields": ["itemId"], "@references": "Item" } }"#,
        ),
    ];
    for (label, refs) in cases {
        let model = format!(
            r#"{{
              "metadata.root": {{
                "package": "acme",
                "children": [
                  {{ "object.entity": {{ "name": "Owner", "children": [
                    {{ "source.rdb": {{ "@table": "owners" }} }},
                    {{ "field.long": {{ "name": "id" }} }},
                    {{ "field.long": {{ "name": "tenantId" }} }},
                    {{ "identity.primary": {{ "name": "pk", "@fields": ["id"] }} }},
                    {{ "relationship.association": {{ "name": "items", "@cardinality": "many", "@objectRef": "Item", "@through": "OwnerItem" }} }}
                  ] }} }},
                  {{ "object.entity": {{ "name": "Item", "children": [
                    {{ "source.rdb": {{ "@table": "items" }} }},
                    {{ "field.long": {{ "name": "tenantId" }} }},
                    {{ "field.long": {{ "name": "id" }} }},
                    {{ "identity.primary": {{ "name": "pk", "@fields": ["tenantId", "id"] }} }}
                  ] }} }},
                  {{ "object.entity": {{ "name": "OwnerItem", "children": [
                    {{ "source.rdb": {{ "@table": "owner_items" }} }},
                    {{ "field.long": {{ "name": "ownerId" }} }},
                    {{ "field.long": {{ "name": "ownerTenantId" }} }},
                    {{ "field.long": {{ "name": "itemTenantId" }} }},
                    {{ "field.long": {{ "name": "itemId" }} }},
                    {{ "identity.primary": {{ "name": "pk", "@fields": ["ownerId", "ownerTenantId", "itemTenantId", "itemId"] }} }},
                    {refs}
                  ] }} }}
                ]
              }}
            }}"#
        );
        let project = Scratch::project(
            &format!("composite-m2m-{label}"),
            &[
                (".metaobjects/config.json", r#"{ "schema_version": 1 }"#),
                ("metaobjects/meta.json", &model),
            ],
        );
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
        let plan = Plan::build(ctx.tree, ctx.root, ctx.collection, ctx.reference_nodes)
            .expect("Plan::build succeeds");
        assert!(
            plan.warnings
                .iter()
                .any(|w| w.contains("do not match") || w.contains("does not match")),
            "{label}: expected mismatched-arity warning, got {:?}",
            plan.warnings
        );
        let crates = stored_crates(&ctx).expect("stored_crates must continue after skipping");
        let owner = crates
            .iter()
            .flat_map(|c| &c.entities)
            .find(|e| e.object == "Owner")
            .expect("Owner entity present");
        assert!(
            owner.traversals.is_empty(),
            "{label}: mismatched composite traversal must be omitted"
        );
        generate_all(&project, &[]);
    }
}

#[test]
fn reordered_symmetric_and_paged_composite_traversals_match_on_sqlite() {
    let model = r#"{
      "metadata.root": {
        "package": "acme::reordered",
        "children": [
          { "object.entity": { "name": "Member", "children": [
            { "source.rdb": { "@table": "members" } },
            { "field.long": { "name": "id" } },
            { "field.long": { "name": "tenantId" } },
            { "field.string": { "name": "name" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"] } },
            { "relationship.association": { "name": "allies", "@cardinality": "many", "@objectRef": "Member", "@through": "Alliance", "@symmetric": true } },
            { "relationship.association": { "name": "courses", "@cardinality": "many", "@objectRef": "Course", "@through": "Enrollment" } }
          ] } },
          { "object.entity": { "name": "Course", "children": [
            { "source.rdb": { "@table": "courses" } },
            { "field.long": { "name": "courseId" } },
            { "field.long": { "name": "code" } },
            { "field.string": { "name": "name" } },
            { "identity.primary": { "name": "pk", "@fields": ["courseId"] } },
            { "identity.secondary": { "name": "byCode", "@fields": ["code"] } }
          ] } },
          { "object.entity": { "name": "Enrollment", "children": [
            { "source.rdb": { "@table": "enrollments" } },
            { "field.long": { "name": "memberId" } },
            { "field.long": { "name": "memberTenantId" } },
            { "field.long": { "name": "courseCode" } },
            { "identity.primary": { "name": "pk", "@fields": ["memberId", "memberTenantId", "courseCode"] } },
            { "identity.reference": { "name": "member", "@fields": ["memberId", "memberTenantId"], "@references": "Member.id,tenantId" } },
            { "identity.reference": { "name": "course", "@fields": ["courseCode"], "@references": "Course.code" } }
          ] } },
          { "object.entity": { "name": "Alliance", "children": [
            { "source.rdb": { "@table": "alliances" } },
            { "field.long": { "name": "aId" } },
            { "field.long": { "name": "aTenantId" } },
            { "field.long": { "name": "bTenantId" } },
            { "field.long": { "name": "bId" } },
            { "identity.primary": { "name": "pk", "@fields": ["aId", "aTenantId", "bTenantId", "bId"] } },
            { "identity.reference": { "name": "a", "@fields": ["aId", "aTenantId"], "@references": "Member.id,tenantId" } },
            { "identity.reference": { "name": "b", "@fields": ["bTenantId", "bId"], "@references": "Member.tenantId,id" } }
          ] } }
        ]
      }
    }"#;
    let probe_deps = "acme_reordered = { path = \"../out/acme_reordered\" }\n\
        acme_reordered_store = { path = \"../out/acme_reordered_store\" }\n\
        meta_store = { path = \"../out/meta_store\" }\n\
        serde = \"1\"\n\
        serde_json = \"1\"\n\
        sqlx = { version = \"0.8\", default-features = false, features = [\"sqlite\", \"runtime-tokio\"] }\n\
        tokio = { version = \"1\", features = [\"rt\", \"macros\"] }\n";
    let probe_main = r##"
use acme_reordered_store::member;
use sqlx::Connection;

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let mut c = sqlx::SqliteConnection::connect("sqlite::memory:").await.unwrap();
    sqlx::raw_sql(
        "CREATE TABLE members (id INTEGER PRIMARY KEY, tenant_id INTEGER NOT NULL, name TEXT NOT NULL);
         CREATE TABLE alliances (a_id INTEGER NOT NULL, a_tenant_id INTEGER NOT NULL, b_tenant_id INTEGER NOT NULL, b_id INTEGER NOT NULL);
         INSERT INTO members VALUES (1, 9, 'Ida'), (2, 3, 'Jo'), (3, 2, 'Kim');
         INSERT INTO alliances VALUES (1, 9, 3, 2), (3, 2, 9, 1), (1, 9, 2, 2), (2, 3, 9, 1);
         CREATE TABLE courses (course_id INTEGER PRIMARY KEY, code INTEGER NOT NULL, name TEXT NOT NULL);
         CREATE TABLE enrollments (member_id INTEGER NOT NULL, member_tenant_id INTEGER NOT NULL, course_code INTEGER NOT NULL);
         INSERT INTO courses VALUES (5, 100, 'Algebra'), (6, 101, 'Biology'), (7, 102, 'Chess');
         INSERT INTO enrollments VALUES (1, 9, 101), (1, 9, 100), (1, 3, 102);"
    ).execute(&mut c).await.unwrap();

    let rows = member::allies_of(&mut c, 1, None, None).await.unwrap();
    let mut got: Vec<String> = rows
        .iter()
        .map(|r| serde_json::to_value(r).unwrap()["name"].as_str().unwrap().to_string())
        .collect();
    got.sort();
    assert_eq!(got, vec!["Jo".to_string(), "Kim".to_string()]);

    let page = member::courses_of(&mut c, 1, Some(1), Some(1)).await.unwrap();
    assert_eq!(serde_json::to_value(&page).unwrap()[0]["name"], "Biology");
    assert_eq!(member::courses_of(&mut c, 1, None, None).await.unwrap().len(), 2);
    assert!(member::courses_of(&mut c, 99, None, None).await.unwrap().is_empty());
    println!("OK");
}
"##;
    let project = Scratch::project(
        "composite-m2m-reordered",
        &[
            (".metaobjects/config.json", r#"{ "schema_version": 1 }"#),
            ("metaobjects/meta.json", model),
        ],
    );
    generate_all(&project, &[]);
    let ws = generated_workspace(
        "composite-m2m-reordered-run",
        &project,
        Some((probe_deps, probe_main)),
    );
    let out = run_probe(&ws);
    assert_eq!(out.trim(), "OK");
}
