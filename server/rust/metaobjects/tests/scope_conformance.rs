//! The scope-pattern grammar against the shared `fixtures/scope-conformance/cases.json`:
//! every `(fqn, scope)` pair matches as in every other port. The dependency resolver reads
//! `migrate.scope` through this matcher.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::path::PathBuf;

use metaobjects::scope::{compile_scope, matches_scope};
use serde_json::Value;

fn patterns(scope: &Value, key: &str) -> Option<Vec<String>> {
    scope
        .get(key)
        .and_then(Value::as_array)
        .map(|a| a.iter().map(|v| v.as_str().unwrap().to_string()).collect())
}

#[test]
fn every_scope_case_matches_as_in_every_port() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/scope-conformance/cases.json");
    let corpus: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let cases = corpus["cases"].as_array().unwrap();
    assert!(!cases.is_empty(), "the corpus has no cases");
    let mut failures = Vec::new();
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let include = patterns(&case["scope"], "include");
        let exclude = patterns(&case["scope"], "exclude");
        let scope = compile_scope(include.as_deref(), exclude.as_deref())
            .unwrap_or_else(|e| panic!("{name}: {e}"));
        let before = failures.len();
        for e in case["expect"].as_array().unwrap() {
            let fqn = e["fqn"].as_str().unwrap();
            let expected = e["matches"].as_bool().unwrap();
            if matches_scope(fqn, &scope) != expected {
                failures.push(format!("{name}: {fqn} should match: {expected}"));
            }
        }
        if failures.len() == before {
            proof::prove(&format!("scope-conformance/cases#{name}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
