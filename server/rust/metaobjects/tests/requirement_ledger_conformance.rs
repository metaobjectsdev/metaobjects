//! The absent-ledger advisory of the requirement-gate corpus
//! (`fixtures/requirement-check-conformance/`). The Rust port has no requirement gate yet
//! (RS-V2), so this runs only the cases that pin `WARN_REQUIREMENT_LEDGER_EMPTY`
//! (`ledger-empty-*`, and `no-requirements`, which has no writable entity) and compares only
//! that code's diagnostics with `expected.json`. `options.json`'s `libraries` and `verify`
//! keys are applied as the shared README says: `verify` goes through the config reader.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use metaobjects::config::parse_config;
use metaobjects::dependencies::requirement_ledger;
use metaobjects::library::library_sources;
use metaobjects::loader::Loader;
use metaobjects::naming::NamingRegistry;
use metaobjects::providers::default_registry;
use metaobjects::requirement_check::{WARN_REQUIREMENT_LEDGER_EMPTY, ledger_empty_diagnostic};

const CASES: &[&str] = &[
    "ledger-empty-writable-entities",
    "ledger-empty-off",
    "ledger-empty-file",
    "ledger-empty-library-only",
    "no-requirements",
];

fn corpus() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/requirement-check-conformance")
}

fn input_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let mut entries: Vec<_> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    entries.sort();
    for p in entries {
        if p.is_dir() {
            input_files(&p, out);
        } else if p.extension().is_some_and(|e| e == "yaml" || e == "json") {
            out.push(p);
        }
    }
}

fn actual(case: &Path) -> Vec<Value> {
    let options: Value = std::fs::read_to_string(case.join("options.json"))
        .map(|t| serde_json::from_str(&t).unwrap())
        .unwrap_or_else(|_| json!({}));
    let libraries: Vec<String> = options
        .get("libraries")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(|v| v.as_str().unwrap().to_string()).collect())
        .unwrap_or_default();

    let mut registry = default_registry().expect("the built-in providers compose");
    registry.seal();
    let mut files = Vec::new();
    input_files(&case.join("input"), &mut files);
    let mut sources = library_sources(&libraries);
    for f in &files {
        sources.push((
            f.to_string_lossy().into_owned(),
            std::fs::read_to_string(f).unwrap(),
        ));
    }
    let loaded = Loader::new(&registry).load_sources(&sources);
    assert!(
        loaded.errors.is_empty(),
        "{}: must load clean: {:?}",
        case.display(),
        loaded.errors
    );

    let mut config = json!({ "schema_version": 1 });
    if let Some(v) = options.get("verify") {
        config["verify"] = v.clone();
    }
    let settings = parse_config(&config, "options.json", &NamingRegistry::builtin())
        .expect("options.json `verify` is a valid config block")
        .config
        .rules;

    // No dependency: every requirement is the project's or a library's own.
    let ledger = requirement_ledger(&loaded.tree, loaded.root, |_| true, |_| false);
    ledger_empty_diagnostic(&loaded.tree, loaded.root, &settings, &ledger, |_| true)
        .into_iter()
        .map(|d| {
            assert!(d.path.is_empty(), "the advisory has no path");
            json!({"severity": d.severity.as_str(), "code": d.code, "message": d.message})
        })
        .collect()
}

#[test]
fn the_ledger_empty_cases_match_the_shared_corpus() {
    for name in CASES {
        let case = corpus().join(name);
        let expected: Value =
            serde_json::from_str(&std::fs::read_to_string(case.join("expected.json")).unwrap())
                .unwrap();
        let want: Vec<Value> = expected["diagnostics"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|d| d["code"] == WARN_REQUIREMENT_LEDGER_EMPTY)
            .cloned()
            .collect();
        assert_eq!(actual(&case), want, "{name}");
    }
}
