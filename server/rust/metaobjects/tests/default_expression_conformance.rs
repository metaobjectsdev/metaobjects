//! The shared corpus `fixtures/default-expression-conformance/`: which field defaults are plain
//! values, which are SQL expressions the database works out, and which old spellings draw the
//! advisory.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::collections::BTreeSet;
use std::path::PathBuf;

use metaobjects::LoadResult;
use metaobjects::default_expression::{
    DATABASE_DEFAULT_SPELLINGS, DEFAULT_IS_EXPRESSION_RULE_ID, database_default_expression,
    has_starting_value, plain_default,
};
use metaobjects::loader::Loader;
use metaobjects::model_rules::{ModelRuleContext, ModelView};
use metaobjects::node::NodeId;
use metaobjects::providers::default_registry;
use serde_json::Value;

fn read(name: &str) -> String {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/default-expression-conformance");
    std::fs::read_to_string(dir.join(name)).unwrap()
}

fn expected() -> Value {
    serde_json::from_str(&read("expected.json")).unwrap()
}

fn load() -> LoadResult {
    let registry = default_registry().expect("the built-in providers compose");
    let r = Loader::new(&registry)
        .strict(true)
        .load_sources(&[("model.json".to_string(), read("model.json"))]);
    assert!(r.errors.is_empty(), "{:?}", r.errors);
    r
}

fn sample_field(r: &LoadResult, name: &str) -> NodeId {
    let sample = *r
        .tree
        .own_children(r.root)
        .iter()
        .find(|&&n| r.tree.node(n).name == "Sample")
        .unwrap();
    *r.tree
        .children(sample)
        .iter()
        .find(|&&n| r.tree.node(n).type_name == "field" && r.tree.node(n).name == name)
        .unwrap_or_else(|| panic!("no field {name}"))
}

#[test]
fn the_list_is_the_shared_one() {
    assert_eq!(
        expected()["spellings"],
        serde_json::json!(DATABASE_DEFAULT_SPELLINGS)
    );
    proof::prove_together("default-expression-conformance/expected", 3);
}

#[test]
fn every_field_reads_as_the_corpus_says() {
    let r = load();
    let rows = expected();
    let rows = rows["fields"].as_array().unwrap();
    assert!(!rows.is_empty());
    for row in rows {
        let name = row["field"].as_str().unwrap();
        let f = sample_field(&r, name);
        let got = serde_json::json!({
            "field": name,
            "expression": database_default_expression(&r.tree, f),
            "plain": plain_default(&r.tree, f),
            "startingValue": has_starting_value(&r.tree, f),
        });
        assert_eq!(&got, row);
    }
    proof::prove_together("default-expression-conformance/expected", 3);
}

#[test]
fn the_advisory_names_each_old_spelling() {
    let r = load();
    let none = BTreeSet::new();
    let view = ModelView {
        tree: &r.tree,
        root: r.root,
        imported_packages: &none,
        reference_nodes: &none,
    };
    let rule = r
        .model_rules
        .iter()
        .find(|m| m.rule.id() == DEFAULT_IS_EXPRESSION_RULE_ID)
        .expect("the db provider registers it");
    let found = rule
        .rule
        .check(&view, &ModelRuleContext::default())
        .unwrap();
    let want = expected();
    let messages: Vec<&str> = found.iter().map(|f| f.message.as_str()).collect();
    let wanted: Vec<&str> = want["advisories"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["message"].as_str().unwrap())
        .collect();
    assert_eq!(messages, wanted);
    assert!(
        found
            .iter()
            .all(|f| f.code == want["advisoryCode"].as_str().unwrap())
    );
    proof::prove_together("default-expression-conformance/expected", 3);
}
