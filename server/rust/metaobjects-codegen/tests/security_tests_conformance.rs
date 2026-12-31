//! Cross-port security-tests conformance runner (`fixtures/security-tests-conformance/`).
//!
//! Rust exception (see `fixtures/security-tests-conformance/README.md`): axum's `Router`
//! exposes no route table at runtime, so Rust omits the final `route_inventory` case and asserts
//! `guarded`, `maxLimit`, `routes`, and all preceding `cases` match `expected.json` identically.

#[path = "../../test-support/proof.rs"]
mod proof;

mod common;

use std::path::{Path, PathBuf};

use common::Scratch;
use metaobjects_codegen::layers::security_tests::{
    SecurityTestPlanOptions, SecurityTestSurface, security_test_plan,
};
use metaobjects_codegen::project::load_project;
use serde_json::Value;

fn corpus_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/security-tests-conformance")
}

#[test]
fn security_tests_conformance_corpus_matches_reference() {
    let dir = corpus_dir();
    let mut cases: Vec<String> = std::fs::read_dir(&dir)
        .expect("read fixtures/security-tests-conformance")
        .filter_map(|e| {
            let e = e.ok()?;
            e.file_type()
                .ok()?
                .is_dir()
                .then(|| e.file_name().to_string_lossy().into_owned())
        })
        .collect();
    cases.sort();
    assert!(
        cases.len() >= 5,
        "expected at least 5 conformance cases, got {cases:?}"
    );

    for name in cases {
        let case_dir = dir.join(&name);
        let meta_text = std::fs::read_to_string(case_dir.join("meta.json")).unwrap();
        let cfg_path = case_dir.join(".metaobjects/config.json");
        let project = if cfg_path.is_file() {
            let cfg_text = std::fs::read_to_string(&cfg_path).unwrap();
            Scratch::project(
                &format!("sec-conf-{name}"),
                &[
                    (".metaobjects/config.json", &cfg_text),
                    ("metaobjects/meta.json", &meta_text),
                ],
            )
        } else {
            Scratch::project(
                &format!("sec-conf-{name}"),
                &[("metaobjects/meta.json", &meta_text)],
            )
        };

        let loaded = load_project(project.path(), None, true)
            .unwrap_or_else(|errs| panic!("{name}: strict load errors: {errs:?}"));

        let opts_path = case_dir.join("options.json");
        let (api_prefix, expose) = if opts_path.is_file() {
            let text = std::fs::read_to_string(&opts_path).unwrap();
            let v: Value = serde_json::from_str(&text)
                .unwrap_or_else(|e| panic!("{name}: parse options.json: {e}"));
            let prefix = v
                .get("apiPrefix")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let expose = v.get("expose").and_then(Value::as_array).map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(str::to_string))
                    .collect()
            });
            (prefix, expose)
        } else {
            (String::new(), None)
        };

        let plan = security_test_plan(
            &loaded.result.tree,
            loaded.result.root,
            &loaded.collection,
            &SecurityTestPlanOptions {
                api_prefix,
                expose,
                surface: SecurityTestSurface::All,
                include_route_inventory: false,
            },
        )
        .unwrap_or_else(|e| panic!("{name}: security_test_plan failed: {e}"));

        let actual = plan.to_conformance_json();
        let expected_text = std::fs::read_to_string(case_dir.join("expected.json")).unwrap();
        let mut expected: Value = serde_json::from_str(&expected_text)
            .unwrap_or_else(|e| panic!("{name}: parse expected.json: {e}"));
        let pinned = expected["cases"].as_array().map(Vec::len);
        // Rust omits the final `route_inventory` case because axum exposes no route table.
        if let Some(arr) = expected.get_mut("cases").and_then(Value::as_array_mut) {
            arr.retain(|c| c.get("case").and_then(Value::as_str) != Some("route_inventory"));
        }

        assert_eq!(actual, expected, "conformance mismatch on case `{name}`");
        // A case the line above dropped something from is only partly asserted.
        if expected["cases"].as_array().map(Vec::len) == pinned {
            proof::prove(&format!("security-tests-conformance/{name}"));
        }
    }
}
