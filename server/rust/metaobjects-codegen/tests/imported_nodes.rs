//! Metadata dependencies (FR-023): a dependency's snapshot loads and resolves, and the
//! generators emit nothing for what it exports unless `scope.include` names its package.

mod common;
#[path = "../../test-support/proof.rs"]
mod proof;

use std::path::PathBuf;

use common::Scratch;
use metaobjects_codegen::generator::GenContext;
use metaobjects_codegen::project::load_project;
use metaobjects_codegen::{EntityGenerator, Generator};

/// The corpus's pinned publisher artifact (`acme::common`: `Address`, `Audited`, `Customer`)
/// and the hash its lock records.
const ARTIFACT: &str = "artifacts/acme-common-v1.json";
const INTEGRITY: &str = "sha256-10fbf886e22faceca32c56e5e647c3ff1c82f503e638cba3bd3aa9390f7c409d";
const SNAPSHOT: &str = ".metaobjects/deps/acme-common/acme-common.metaobjects.json";

const OWN: &str = r#"{ "metadata.root": { "package": "app", "children": [
  { "object.entity": { "name": "Order", "children": [
    { "field.long": { "name": "id" } },
    { "identity.primary": { "name": "pk", "@fields": ["id"] } }
  ] } }
] } }"#;

const LOCAL_IN_THEIR_PACKAGE: &str = r#"{ "metadata.root": { "package": "acme::common", "children": [
  { "object.value": { "name": "Note", "children": [ { "field.string": { "name": "text" } } ] } }
] } }"#;

fn artifact() -> String {
    let dir =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/dependency-conformance");
    std::fs::read_to_string(dir.join(ARTIFACT)).expect("the corpus artifact")
}

fn config(scope_include: Option<&[&str]>) -> String {
    let mut config = serde_json::json!({
        "schema_version": 1,
        "sources": [{ "path": "model" }],
        "dependencies": [{ "name": "acme-common", "path": "../acme-common/metaobjects" }]
    });
    if let Some(include) = scope_include {
        config["scope"] = serde_json::json!({ "include": include });
    }
    config.to_string()
}

fn lock() -> String {
    serde_json::json!({
        "schema_version": 1,
        "dependencies": { "acme-common": {
            "version": "1.0.0", "metamodelVersion": "1.0",
            "resolvedFrom": { "path": "../acme-common/metaobjects" },
            "artifact": "acme-common.metaobjects.json",
            "integrity": INTEGRITY,
            "packages": ["acme::common"],
            "nodes": ["acme::common::Address", "acme::common::Audited", "acme::common::Customer"]
        } }
    })
    .to_string()
}

fn entities(project: &Scratch) -> String {
    let loaded = load_project(project.path(), None, false).expect("the model loads clean");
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
    let files = EntityGenerator.generate(&ctx).expect("generates");
    files.iter().map(|f| f.content.as_str()).collect()
}

#[test]
fn an_imported_entity_is_loaded_and_not_generated() {
    let (config, lock, artifact) = (config(None), lock(), artifact());
    let project = Scratch::project(
        "imported",
        &[
            (".metaobjects/config.json", &config),
            (".metaobjects/deps.lock.json", &lock),
            (SNAPSHOT, &artifact),
            ("model/meta.app.json", OWN),
        ],
    );
    let all = entities(&project);
    assert!(all.contains("Order"), "the project's own entity is emitted");
    assert!(
        !all.contains("Customer") && !all.contains("Address"),
        "the dependency's objects are not emitted:\n{all}"
    );
}

#[test]
fn a_scope_include_naming_the_package_generates_its_objects() {
    let (config, lock, artifact) = (
        config(Some(&["app::**", "acme::common::**"])),
        lock(),
        artifact(),
    );
    let project = Scratch::project(
        "imported-included",
        &[
            (".metaobjects/config.json", &config),
            (".metaobjects/deps.lock.json", &lock),
            (SNAPSHOT, &artifact),
            ("model/meta.app.json", OWN),
        ],
    );
    let all = entities(&project);
    assert!(all.contains("Order") && all.contains("Customer"), "{all}");
}

#[test]
fn a_new_node_in_a_dependency_package_is_refused_on_load() {
    let (config, lock, artifact) = (config(None), lock(), artifact());
    let project = Scratch::project(
        "imported-unowned",
        &[
            (".metaobjects/config.json", &config),
            (".metaobjects/deps.lock.json", &lock),
            (SNAPSHOT, &artifact),
            ("model/meta.ext.json", LOCAL_IN_THEIR_PACKAGE),
        ],
    );
    let errors = load_project(project.path(), None, false).expect_err("refused");
    assert_eq!(errors[0].code, "ERR_DEPENDENCY_PACKAGE_NOT_OWNED");
}

#[test]
fn a_declared_dependency_with_no_lock_is_stale() {
    let (config, artifact) = (config(None), artifact());
    let project = Scratch::project(
        "imported-no-lock",
        &[
            (".metaobjects/config.json", &config),
            (SNAPSHOT, &artifact),
            ("model/meta.app.json", OWN),
        ],
    );
    let errors = load_project(project.path(), None, false).expect_err("stale");
    assert_eq!(errors[0].code, "ERR_DEPENDENCY_SNAPSHOT_STALE");
}

fn corpus_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/dependency-conformance")
}

fn corpus_case(name: &str) -> serde_json::Value {
    let text = std::fs::read_to_string(corpus_dir().join("cases.json")).expect("cases.json");
    let root: serde_json::Value = serde_json::from_str(&text).expect("valid json");
    root["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"].as_str() == Some(name))
        .unwrap_or_else(|| panic!("corpus case missing: {name}"))
        .clone()
}

fn materialize_case(tag: &str, case: &serde_json::Value) -> Scratch {
    let s = Scratch::new(tag);
    for (rel, content) in case["tree"].as_object().unwrap() {
        s.write(rel, content.as_str().unwrap());
    }
    if let Some(files) = case.get("treeFiles").and_then(|v| v.as_object()) {
        for (rel, corpus_rel) in files {
            let bytes = std::fs::read(corpus_dir().join(corpus_rel.as_str().unwrap())).unwrap();
            let dest = s.path().join(rel);
            std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
            std::fs::write(dest, bytes).unwrap();
        }
    }
    s.write(".metaobjects/config.json", &case["config"].to_string());
    s.write(".metaobjects/deps.lock.json", &case["lock"].to_string());
    s
}

fn short_name(fqn: &str) -> &str {
    fqn.rsplit("::").next().unwrap_or(fqn)
}

fn collect_rs_files(dir: &std::path::Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_rs_files(&path, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
            out.push(path);
        }
    }
}

fn assert_case_generates_and_builds(tag: &str, name: &str) {
    let case = corpus_case(name);
    let project = materialize_case(tag, &case);
    let mut opts = metaobjects_codegen::RunOptions::new(project.path());
    opts.out_dir = PathBuf::from("generated");
    let gens: Vec<Box<dyn Generator>> = vec![Box::new(EntityGenerator)];
    metaobjects_codegen::run(&opts, &gens).expect("generation succeeds");

    let gen_dir = project.path().join("generated");
    let mut rs_files = Vec::new();
    collect_rs_files(&gen_dir, &mut rs_files);
    rs_files.sort();
    assert!(!rs_files.is_empty(), "expected generated Rust files");

    let mut all = String::new();
    for path in &rs_files {
        let rel = path.strip_prefix(&gen_dir).unwrap().display();
        let text = std::fs::read_to_string(path).unwrap();
        all.push_str(&format!("{rel}\n{text}\n"));
    }
    for want in case["expectGenerated"].as_array().unwrap() {
        let ty = short_name(want.as_str().unwrap());
        assert!(
            all.contains(&format!("pub struct {ty}")) || all.contains(&format!("pub enum {ty}")),
            "{ty} should be generated:\n{all}"
        );
    }
    if let Some(absent) = case.get("expectNotGenerated").and_then(|v| v.as_array()) {
        for item in absent {
            let ty = short_name(item.as_str().unwrap());
            assert!(!all.contains(ty), "{ty} should not be generated:\n{all}");
        }
    }

    let ws = common::generated_workspace(tag, &project, None);
    common::assert_builds(&ws, name);
    // The load half of the case is asserted by the loader crate's dependency runner.
    proof::prove(&format!("dependency-conformance/cases#{name}"));
}

#[test]
fn a_reached_dependency_value_object_is_generated_and_compiles() {
    assert_case_generates_and_builds(
        "dep-vo-default",
        "a-dependency-value-object-an-own-entity-reaches-is-generated",
    );
}

#[test]
fn naming_the_package_in_scope_include_still_generates_all_of_it() {
    assert_case_generates_and_builds(
        "dep-vo-include",
        "a-scope-include-naming-the-package-still-generates-all-of-it",
    );
}

#[test]
fn a_reached_dependency_value_object_that_scope_excludes_stops_generation() {
    let name = "a-reached-dependency-value-object-that-scope-excludes-stops-generation";
    let case = corpus_case(name);
    let project = materialize_case("dep-vo-exclude", &case);
    let mut opts = metaobjects_codegen::RunOptions::new(project.path());
    opts.out_dir = PathBuf::from("generated");
    let gens: Vec<Box<dyn Generator>> = vec![Box::new(EntityGenerator)];
    let err = metaobjects_codegen::run(&opts, &gens)
        .expect_err("generation should stop when scope.exclude rules out a reached value object");
    let msg = err.to_string();
    for (_, part) in case["expectGenerateError"].as_object().unwrap() {
        let needle = part.as_str().unwrap();
        assert!(
            msg.contains(needle),
            "expected {needle:?} in error message:\n{msg}"
        );
    }
    let mut rs_files = Vec::new();
    collect_rs_files(&project.path().join("generated"), &mut rs_files);
    assert!(
        rs_files.is_empty(),
        "nothing should be written when generation stops; saw {rs_files:?}"
    );
    proof::prove(&format!("dependency-conformance/cases#{name}"));
}
