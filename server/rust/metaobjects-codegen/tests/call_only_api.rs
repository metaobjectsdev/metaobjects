//! Shared conformance gate for call-only API skipping in Rust service & service-routes
//! codegen (`fixtures/call-only-api-conformance/cases.json`).

mod common;
#[path = "../../test-support/proof.rs"]
mod proof;

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use common::Scratch;
use metaobjects::loader::Loader;
use metaobjects::providers::core_providers;
use metaobjects::registry::TypeRegistry;
use metaobjects_codegen::generator::GenContext;
use metaobjects_codegen::layers::service::{call_only_apis_of, service_packages_in_with_warnings};
use metaobjects_codegen::plan::Plan;
use metaobjects_codegen::project::load_project;
use serde_json::Value;

fn corpus_dir() -> PathBuf {
    let mut cur = Path::new(env!("CARGO_MANIFEST_DIR"));
    loop {
        let candidate = cur.join("fixtures/call-only-api-conformance");
        if candidate.is_dir() {
            return candidate;
        }
        cur = cur
            .parent()
            .expect("could not locate fixtures/call-only-api-conformance");
    }
}

fn load_files(paths: &[PathBuf]) -> (metaobjects::node::Tree, metaobjects::node::NodeId) {
    let mut reg = TypeRegistry::new();
    for p in core_providers() {
        (p.register)(&mut reg).unwrap();
    }
    let sources: Vec<(String, String)> = paths
        .iter()
        .map(|p| {
            (
                p.to_string_lossy().to_string(),
                std::fs::read_to_string(p).unwrap(),
            )
        })
        .collect();
    let res = Loader::new(&reg).strict(true).load_sources(&sources);
    assert!(
        res.errors.is_empty(),
        "expected clean load, got: {:?}",
        res.errors
    );
    (res.tree, res.root)
}

#[test]
fn shared_call_only_api_conformance_corpus() {
    let corpus = corpus_dir();
    let doc: Value =
        serde_json::from_str(&std::fs::read_to_string(corpus.join("cases.json")).unwrap()).unwrap();
    let cases = doc["cases"].as_array().unwrap();
    assert!(cases.len() >= 3);

    for c in cases {
        let name = c["name"].as_str().unwrap();
        let files: Vec<PathBuf> = c["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| corpus.join(v.as_str().unwrap()))
            .collect();
        let imported: BTreeSet<String> = c["importedPackages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        let mut expected_skipped: Vec<String> = c["expectedSkippedApis"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        expected_skipped.sort();

        let (tree, root) = load_files(&files);
        let refs = BTreeSet::new();
        let mut actual_skipped: Vec<String> = call_only_apis_of(&tree, root, &imported, &refs)
            .into_iter()
            .map(|id| tree.resolution_key(id))
            .collect();
        actual_skipped.sort();
        assert_eq!(actual_skipped, expected_skipped, "{name}: skipped APIs");
    }
    proof::prove("call-only-api-conformance");
}

#[test]
fn service_packages_skips_call_only_api_with_warning_and_keeps_provided_and_own() {
    let vendor_src = r#"{
      "metadata.root": {
        "package": "vendor::chat",
        "children": [
          { "object.entity": { "name": "ChatLog", "children": [
            { "field.uuid": { "name": "id" } },
            { "field.string": { "name": "body" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"] } },
            { "source.rdb": { "name": "tbl", "@table": "chat_log" } }
          ] } },
          { "object.value": { "name": "ChatIn", "children": [
            { "field.string": { "name": "prompt", "@required": true } }
          ] } },
          { "api.operational": { "name": "VendorChatApi", "children": [
            { "operation.command": { "name": "chatCompletion", "@inputRef": "ChatIn", "@public": true, "children": [
              { "binding.rest": { "name": "http", "@method": "POST", "@path": "/chat/completions" } }
            ] } }
          ] } }
        ]
      }
    }"#;
    let app_src = r#"{
      "metadata.root": {
        "package": "acme::app",
        "children": [
          { "object.entity": { "name": "Note", "children": [
            { "field.uuid": { "name": "id" } },
            { "field.string": { "name": "title" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"] } },
            { "source.rdb": { "name": "tbl", "@table": "note" } }
          ] } },
          { "api.operational": { "name": "OwnApi", "children": [
            { "operation.query": { "name": "ping", "@public": true, "children": [
              { "binding.rest": { "name": "http", "@method": "GET", "@path": "/ping" } }
            ] } }
          ] } },
          { "system.software": { "name": "MyApp", "children": [
            { "role.service": { "name": "webRole", "children": [
              { "grant.api": { "name": "callVendor", "@api": "vendor::chat::VendorChatApi" } },
              { "grant.api": { "name": "callOwn", "@api": "OwnApi" } }
            ] } },
            { "app.service": { "name": "web", "@runsAs": "webRole" } }
          ] } }
        ]
      }
    }"#;
    let scratch = Scratch::project(
        "call-only-service",
        &[
            (
                ".metaobjects/config.json",
                r#"{ "schema_version": 1, "scope": { "include": ["vendor::chat", "acme::app"] } }"#,
            ),
            ("metaobjects/meta.vendor.json", vendor_src),
            ("metaobjects/meta.app.json", app_src),
        ],
    );
    let mut loaded = load_project(scratch.path(), None, true).unwrap();
    loaded
        .collection
        .imported_packages
        .insert("vendor::chat".to_string());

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
    let plan = Plan::of(&ctx).unwrap();
    let mut warnings = Vec::new();
    let pkgs = service_packages_in_with_warnings(&ctx, &plan, &mut warnings).unwrap();
    let op_names: Vec<String> = pkgs
        .iter()
        .flat_map(|p| p.operations.iter().map(|o| o.names.name.clone()))
        .collect();
    assert!(
        !op_names.contains(&"chatCompletion".to_string()),
        "call-only op must be skipped: {op_names:?}"
    );
    assert!(
        op_names.contains(&"ping".to_string()),
        "own API op must stay: {op_names:?}"
    );
    assert_eq!(warnings.len(), 1, "expected 1 warning, got: {warnings:?}");
    assert!(
        warnings[0].contains("vendor::chat::VendorChatApi") && warnings[0].contains("grant.api"),
        "warning must name API and reason: {}",
        warnings[0]
    );
}
