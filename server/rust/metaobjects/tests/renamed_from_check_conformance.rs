//! The `@renamedFrom` advisories corpus (`fixtures/renamed-from-check-conformance/`): each
//! case loads `input/` strictly, reads `options.json` (the `rules` and `api` blocks and the
//! named test `providers`, optional), runs the check and compares the diagnostics as a
//! multiset with `expected.json`.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use metaobjects::config::{ApiGuardMode, parse_config};
use metaobjects::loader::Loader;
use metaobjects::naming::{NamingCtx, NamingRegistry};
use metaobjects::providers::{Provider, default_registry, registry_with};
use metaobjects::renames_check::{RenamesCheckOptions, check_renames};
use metaobjects::validate::util::ObjectIndex;

mod marked_name;
use marked_name::register_marked_name;

fn corpus() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/renamed-from-check-conformance")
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

fn run(case: &Path) -> Value {
    let mut config = json!({ "schema_version": 1 });
    let mut providers: Vec<Provider> = Vec::new();
    if let Ok(text) = std::fs::read_to_string(case.join("options.json")) {
        let options: Value = serde_json::from_str(&text).unwrap();
        for (k, v) in options.as_object().unwrap() {
            if k != "providers" {
                config[k] = v.clone();
                continue;
            }
            for id in v.as_array().unwrap() {
                assert_eq!(id, "example-marked-name", "{}", case.display());
                providers.push(Provider::new(
                    "example-marked-name",
                    &["metaobjects-core-types"],
                    "",
                    register_marked_name,
                ));
            }
        }
    }
    let mut registry = if providers.is_empty() {
        default_registry()
    } else {
        registry_with(&providers)
    }
    .expect("the providers compose");
    registry.seal();

    let mut files = Vec::new();
    input_files(&case.join("input"), &mut files);
    let sources: Vec<(String, String)> = files
        .iter()
        .map(|f| {
            (
                f.to_string_lossy().into_owned(),
                std::fs::read_to_string(f).unwrap(),
            )
        })
        .collect();
    let loaded = Loader::new(&registry).strict(true).load_sources(&sources);
    assert!(
        loaded.errors.is_empty(),
        "{}: the input must load clean: {:?}",
        case.display(),
        loaded.errors
    );

    let naming = NamingRegistry::builtin();
    let config = parse_config(&config, "options.json", &naming)
        .expect("options.json is a valid config fragment")
        .config;
    let objects = ObjectIndex::build(&loaded.tree, loaded.root);
    let physical = config.physical_naming();
    let found = check_renames(
        &loaded.tree,
        loaded.root,
        &objects,
        &RenamesCheckOptions {
            rules: &config.rules,
            guard_required: config.api_guard() == Some(ApiGuardMode::Required),
            naming: NamingCtx::new(&naming, &physical),
        },
    );
    found
        .iter()
        .map(|d| {
            json!({
                "severity": d.severity.as_str(),
                "code": d.code,
                "path": d.path,
                "message": d.message,
            })
        })
        .collect()
}

fn sorted(diagnostics: &Value) -> Vec<String> {
    let mut v: Vec<String> = diagnostics
        .as_array()
        .unwrap()
        .iter()
        .map(Value::to_string)
        .collect();
    v.sort();
    v
}

fn case_names() -> BTreeSet<String> {
    std::fs::read_dir(corpus())
        .unwrap()
        .map(|e| e.unwrap())
        .filter(|e| e.path().is_dir())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect()
}

#[test]
fn the_readme_table_and_the_directories_name_the_same_cases() {
    let readme = std::fs::read_to_string(corpus().join("README.md")).unwrap();
    let table: BTreeSet<String> = readme
        .split_once("## Cases")
        .expect("the README has a Cases table")
        .1
        .lines()
        .filter_map(|l| l.strip_prefix("| `"))
        .filter_map(|l| l.split_once('`'))
        .map(|(name, _)| name.to_string())
        .collect();
    assert_eq!(table, case_names());
}

#[test]
fn every_renamed_from_check_case_reports_what_the_corpus_expects() {
    let cases = case_names();
    assert!(
        cases.len() >= 13,
        "the corpus has 13 cases; found {}",
        cases.len()
    );
    let mut failures = Vec::new();
    for name in &cases {
        let case = corpus().join(name);
        let expected: Value =
            serde_json::from_str(&std::fs::read_to_string(case.join("expected.json")).unwrap())
                .unwrap();
        let actual = run(&case);
        if sorted(&actual) != sorted(&expected["diagnostics"]) {
            failures.push(format!(
                "{name}: diagnostics differ\n  expected: {:#?}\n  actual:   {:#?}",
                sorted(&expected["diagnostics"]),
                sorted(&actual)
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
    for name in &cases {
        proof::prove(&format!("renamed-from-check-conformance/{name}"));
    }
}
