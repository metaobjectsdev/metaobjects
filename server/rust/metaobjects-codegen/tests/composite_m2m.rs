//! Shared composite-key M:N fixture (`fixtures/persistence-conformance/composite-m2m/`)
//! generated through the Rust `repository` generator and executed against a real SQLite DB,
//! plus a mismatched-composite-arity test confirming no traversal is emitted.

mod common;

use common::{Scratch, generate_all, generated_workspace, run_probe};
use metaobjects_codegen::generator::GenContext;
use metaobjects_codegen::layers::store::stored_crates;
use metaobjects_codegen::project::load_project;

const FIXTURE: &str = "../../../fixtures/persistence-conformance/composite-m2m";

const PROBE_DEPS: &str = "acme_composite = { path = \"../out/acme_composite\" }\n\
    acme_composite_store = { path = \"../out/acme_composite_store\" }\n\
    meta_store = { path = \"../out/meta_store\" }\n\
    serde = \"1\"\n\
    serde_json = \"1\"\n\
    sqlx = { version = \"0.8\", default-features = false, features = [\"sqlite\", \"runtime-tokio\"] }\n\
    tokio = { version = \"1\", features = [\"rt\", \"macros\"] }\n";

const PROBE_MAIN: &str = r##"
use acme_composite_store::{catalog, member};
use sqlx::Connection;

fn names<T: serde::Serialize>(rows: &[T]) -> Vec<String> {
    let mut out: Vec<String> = rows
        .iter()
        .map(|r| serde_json::to_value(r).unwrap()["name"].as_str().unwrap().to_string())
        .collect();
    out.sort();
    out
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
            ("metaobjects/meta.json", &read("meta.json")),
        ],
    );
    generate_all(&project, &[]);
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
