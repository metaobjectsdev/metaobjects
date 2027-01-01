//! ADR-0074: `@appendOnly` on `object.entity` in Rust codegen and model rules.
//!
//! Drives `fixtures/codegen-noop/append-only/` (`without/` vs `with/`), plus TPH shared-table,
//! inherited `@appendOnly`, and `append-only-cascade-delete`.

#[path = "../../test-support/proof.rs"]
mod proof;

mod common;

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use common::{Scratch, assert_builds, generate_all, generated_workspace};
use metaobjects::append_only::{
    WARN_APPEND_ONLY_CASCADE_DELETE, append_only_cascade_delete_rule, is_append_only,
};
use metaobjects::loader::Loader;
use metaobjects::model_rules::{ModelRuleContext, ModelView};
use metaobjects::providers::{compose_registry, core_providers};
use metaobjects::rules_check::Severity;
use metaobjects_codegen::generator_list::GENERATOR_LIST_FILE;

fn fixture_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/codegen-noop/append-only")
}

fn read_tree(dir: &Path) -> BTreeMap<String, String> {
    fn walk(base: &Path, cur: &Path, out: &mut BTreeMap<String, String>) {
        if !cur.exists() {
            return;
        }
        for entry in std::fs::read_dir(cur).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            if path.is_dir() {
                walk(base, &path, out);
            } else if path.is_file() {
                let rel = path
                    .strip_prefix(base)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                if let Ok(text) = std::fs::read_to_string(&path) {
                    out.insert(rel, text);
                }
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, dir, &mut out);
    out
}

#[test]
fn codegen_noop_fixture_keeps_note_byte_identical_and_drops_entry_update_and_delete() {
    let dir = fixture_dir();
    let without_meta = std::fs::read_to_string(dir.join("without/meta.ledger.json")).unwrap();
    let with_meta = std::fs::read_to_string(dir.join("with/meta.ledger.json")).unwrap();
    let gen_list = common::crate_generator_list();

    let p_off = Scratch::project(
        "append-only-without",
        &[
            ("metaobjects/meta.ledger.json", &without_meta),
            (GENERATOR_LIST_FILE, &gen_list),
        ],
    );
    let p_on = Scratch::project(
        "append-only-with",
        &[
            ("metaobjects/meta.ledger.json", &with_meta),
            (GENERATOR_LIST_FILE, &gen_list),
        ],
    );
    generate_all(&p_off, &[]);
    generate_all(&p_on, &[]);

    let off = read_tree(&p_off.path().join("generated"));
    let on = read_tree(&p_on.path().join("generated"));

    // Every per-entity file for Note (without @appendOnly) is byte-identical.
    // (In the unguarded fixture, Entry owns the package's only transition, so dropping Entry's
    // transition drops the package-level `P: LedgerPolicy` type parameter on `LedgerService`.)
    for (rel, content) in &off {
        if rel.contains("note") && !rel.ends_with("_service/src/note.rs") {
            assert_eq!(on.get(rel), Some(content), "Note file drifted: {rel}");
        }
    }
    // With `api.guard: required`, the package's `LedgerService` keeps `P` in both runs, so
    // `note.rs` in the service crate is byte-identical too.
    let guard_cfg = r#"{ "schema_version": 1, "api": { "guard": "required" } }"#;
    let pg_off = Scratch::project(
        "append-only-guard-without",
        &[
            (".metaobjects/config.json", guard_cfg),
            ("metaobjects/meta.ledger.json", &without_meta),
            (GENERATOR_LIST_FILE, &gen_list),
        ],
    );
    let pg_on = Scratch::project(
        "append-only-guard-with",
        &[
            (".metaobjects/config.json", guard_cfg),
            ("metaobjects/meta.ledger.json", &with_meta),
            (GENERATOR_LIST_FILE, &gen_list),
        ],
    );
    generate_all(&pg_off, &[]);
    generate_all(&pg_on, &[]);
    let g_off = read_tree(&pg_off.path().join("generated"));
    let g_on = read_tree(&pg_on.path().join("generated"));
    for (rel, content) in &g_off {
        if rel.contains("note") {
            assert_eq!(
                g_on.get(rel),
                Some(content),
                "Guarded Note file drifted: {rel}"
            );
        }
    }

    // Entry store drops update and delete, keeps create.
    let store = on
        .iter()
        .find(|(k, _)| k.ends_with("_store/src/entry.rs"))
        .map(|(_, v)| v.as_str())
        .expect("entry store file");
    assert!(store.contains("pub async fn create<"), "{store}");
    assert!(!store.contains("pub async fn update"), "{store}");
    assert!(!store.contains("pub async fn delete"), "{store}");

    // Entry service drops update_entry and delete_entry, keeps create_entry.
    let svc = on
        .iter()
        .find(|(k, _)| k.ends_with("_service/src/entry.rs"))
        .map(|(_, v)| v.as_str())
        .expect("entry service file");
    assert!(svc.contains("pub async fn create_entry("), "{svc}");
    assert!(!svc.contains("pub async fn update_entry("), "{svc}");
    assert!(!svc.contains("pub async fn delete_entry("), "{svc}");

    // Entry HTTP routes mount method_not_allowed for PATCH/PUT/DELETE.
    let http = on
        .iter()
        .find(|(k, _)| k.ends_with("_http/src/lib.rs"))
        .map(|(_, v)| v.as_str())
        .expect("http lib.rs");
    assert!(http.contains("meta_http::method_not_allowed"), "{http}");
    assert!(!http.contains("update_entry"), "{http}");
    assert!(!http.contains("delete_entry"), "{http}");

    // Entry client drops update and delete, keeps create.
    let client = on
        .iter()
        .find(|(k, _)| k.ends_with("_client/src/entry.rs"))
        .map(|(_, v)| v.as_str())
        .expect("entry client file");
    assert!(client.contains("pub async fn create("), "{client}");
    assert!(!client.contains("pub async fn update("), "{client}");
    assert!(!client.contains("pub async fn delete("), "{client}");

    // Entry CLI commands drop Update and Delete, keep Create.
    let cli = on
        .iter()
        .find(|(k, _)| k.ends_with("_cli/src/entry.rs"))
        .map(|(_, v)| v.as_str())
        .expect("entry cli file");
    assert!(cli.contains("Create {"), "{cli}");
    assert!(!cli.contains("Update {"), "{cli}");
    assert!(!cli.contains("Delete {"), "{cli}");

    // The entire generated workspace compiles cleanly with @appendOnly active.
    let ws = generated_workspace("append-only-with-ws", &p_on, None);
    assert_builds(&ws, "the append-only workspace");
    proof::prove("codegen-noop/append-only");
}

#[test]
fn shared_table_tph_and_cascade_delete_rule() {
    let registry = compose_registry(&core_providers()).unwrap();
    let model = r#"{
      "metadata.root": { "package": "acme", "children": [
        { "object.entity": { "name": "BaseEvent", "@discriminator": "kind", "children": [
          { "source.rdb": { "@table": "events" } },
          { "field.long": { "name": "id" } },
          { "field.enum": { "name": "kind", "@required": true, "@values": ["LOGIN", "LOGOUT"] } },
          { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
        ] } },
        { "object.entity": { "name": "Login", "extends": "BaseEvent", "@discriminatorValue": "LOGIN", "@appendOnly": true, "children": [
          { "field.string": { "name": "actor", "@required": true } }
        ] } },
        { "object.entity": { "name": "Logout", "extends": "BaseEvent", "@discriminatorValue": "LOGOUT", "children": [
          { "field.string": { "name": "reason" } }
        ] } },
        { "object.entity": { "name": "Account", "children": [
          { "field.long": { "name": "id" } },
          { "identity.primary": { "name": "pk", "@fields": ["id"] } },
          { "relationship.composition": { "name": "logins", "@objectRef": "Login", "@cardinality": "many" } }
        ] } }
      ] }
    }"#;
    let loaded = Loader::new(&registry)
        .strict(true)
        .load_sources(&[("meta.events.json".to_string(), model.to_string())]);
    assert!(loaded.errors.is_empty(), "{:?}", loaded.errors);

    let find = |name: &str| {
        loaded
            .tree
            .own_children(loaded.root)
            .iter()
            .copied()
            .find(|&id| loaded.tree.node(id).name == name)
            .unwrap()
    };
    assert!(is_append_only(&loaded.tree, loaded.root, find("BaseEvent")));
    assert!(is_append_only(&loaded.tree, loaded.root, find("Login")));
    assert!(is_append_only(&loaded.tree, loaded.root, find("Logout")));
    assert!(!is_append_only(&loaded.tree, loaded.root, find("Account")));

    let none = BTreeSet::new();
    let view = ModelView {
        tree: &loaded.tree,
        root: loaded.root,
        imported_packages: &none,
        reference_nodes: &none,
    };
    let findings = append_only_cascade_delete_rule()
        .check(&view, &ModelRuleContext::default())
        .unwrap();
    assert_eq!(findings.len(), 1);
    assert_eq!(findings[0].severity, Severity::Warn);
    assert_eq!(findings[0].code, WARN_APPEND_ONLY_CASCADE_DELETE);
}

#[test]
fn an_extension_with_only_a_replica_view_shares_its_bases_table() {
    let registry = compose_registry(&core_providers()).unwrap();
    let word = r#""@appendOnly": true, "#;
    for table in [r#""@table": "orders", "#, ""] {
        for on_base in [true, false] {
            let (base, extension) = if on_base { (word, "") } else { ("", word) };
            let model = format!(
                r#"{{ "metadata.root": {{ "package": "acme", "children": [
                {{ "object.entity": {{ "name": "Order", {base}"children": [
                  {{ "source.rdb": {{ {table}"name": "store" }} }},
                  {{ "field.long": {{ "name": "id" }} }},
                  {{ "identity.primary": {{ "name": "pk", "@fields": ["id"], "@generation": "increment" }} }}
                ] }} }},
                {{ "object.entity": {{ "name": "OrderListing", "extends": "Order", {extension}"children": [
                  {{ "source.rdb": {{ "name": "listing", "@role": "replica", "@kind": "view", "@view": "v_order_listing" }} }}
                ] }} }}
              ] }} }}"#
            );
            let loaded = Loader::new(&registry)
                .strict(true)
                .load_sources(&[("meta.orders.json".to_string(), model)]);
            assert!(loaded.errors.is_empty(), "{:?}", loaded.errors);
            for &id in loaded.tree.own_children(loaded.root) {
                assert!(
                    is_append_only(&loaded.tree, loaded.root, id),
                    "{} (word on the base: {on_base}, table: {table:?})",
                    loaded.tree.node(id).name
                );
            }
        }
    }
}
