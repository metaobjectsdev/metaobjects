//! The dependency gate (FR-023): the resolution arm of the shared
//! `fixtures/dependency-conformance/cases.json`, ledger included. Each case resolves the
//! same file set (or fails with the same code) as every other port, and, when it asks,
//! loads to the same imported, selected and migrate-governed sets, the same load error, the
//! same requirement ledger and the same rules findings.
//!
//! The check arm (`expectCheck`, `cargo meta verify --deps`) runs the same cases through
//! `check_dependencies`: one status per declared dependency. The ledger arm reads through
//! `metaobjects::requirement_check::scan_requirements`, the same scan `cargo meta verify` runs.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use metaobjects::collection::{Collection, resolve_collection};
use metaobjects::config::load_config;
use metaobjects::dependencies::{read_lock, refuse_unowned_packages};
use metaobjects::dependency_check::check_dependencies;
use metaobjects::loader::{LoadResult, Loader};
use metaobjects::naming::NamingRegistry;
use metaobjects::parser::TYPE_OBJECT;
use metaobjects::providers::default_registry;
use metaobjects::requirement_check::{RequirementScanOptions, scan_requirements};
use metaobjects::requirement_walk::REQUIREMENT_ATTR_STATUS;
use metaobjects::rules_check::check_rules;
use metaobjects::validate::util::ObjectIndex;
use serde_json::Value;

fn corpus_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/dependency-conformance")
}

/// A fresh directory under `$DEV_SCRATCH` (RAM) or the system temp dir, removed on drop.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        static N: AtomicU32 = AtomicU32::new(0);
        let base = std::env::var_os("DEV_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let dir = base.join(format!(
            "mo-dependency-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn write(p: &Path, bytes: &[u8]) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, bytes).unwrap();
}

/// Lay the case out under `root`; returns the directory resolution runs from.
fn materialize(root: &Path, case: &Value) -> PathBuf {
    for (rel, content) in case["tree"].as_object().unwrap() {
        write(&root.join(rel), content.as_str().unwrap().as_bytes());
    }
    if let Some(files) = case.get("treeFiles").and_then(Value::as_object) {
        for (rel, corpus_rel) in files {
            // Copied byte for byte: the lock pins the artifact's hash.
            let bytes = std::fs::read(corpus_dir().join(corpus_rel.as_str().unwrap())).unwrap();
            write(&root.join(rel), &bytes);
        }
    }
    let from = root.join(
        case.get("resolveFrom")
            .and_then(Value::as_str)
            .unwrap_or("."),
    );
    std::fs::create_dir_all(&from).unwrap();
    if !case["config"].is_null() {
        let text = serde_json::to_string_pretty(&case["config"]).unwrap();
        write(&from.join(".metaobjects/config.json"), text.as_bytes());
    }
    if let Some(lock) = case.get("lock") {
        let text = serde_json::to_string_pretty(lock).unwrap();
        write(&from.join(".metaobjects/deps.lock.json"), text.as_bytes());
    }
    from
}

fn load(collection: &Collection) -> LoadResult {
    let mut registry = default_registry().expect("the built-in providers compose");
    registry.seal();
    let (sources, read_errors) = collection.read_sources();
    assert!(read_errors.is_empty(), "{read_errors:?}");
    Loader::new(&registry)
        .naming(
            NamingRegistry::builtin(),
            collection.physical_naming.clone(),
        )
        .load_sources(&sources)
}

fn strings(v: &Value) -> BTreeSet<String> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|s| s.as_str().unwrap().to_string())
        .collect()
}

/// Every loaded top-level object's resolution key: the set the corpus's
/// `expectImported` / `expectSelected` / `expectMigrateGoverned` are exhaustive over.
fn top_level_objects(result: &LoadResult) -> Vec<String> {
    // ADR-0039 sanctioned own: the metadata root has no super chain, so its own children
    // are its top-level nodes.
    result
        .tree
        .own_children(result.root)
        .iter()
        .filter(|&&id| result.tree.node(id).type_name == TYPE_OBJECT)
        .map(|&id| result.tree.resolution_key(id))
        .collect()
}

fn clean_load(collection: &Collection) -> Result<LoadResult, String> {
    let (sources, read_errors) = collection.read_sources();
    if let Some(e) = read_errors.first() {
        return Err(format!("read failed: {} {}", e.code, e.message));
    }
    refuse_unowned_packages(&sources, &collection.resolved_dependencies)
        .map_err(|e| format!("refused: {} {}", e.code, e.message))?;
    let result = load(collection);
    if let Some(e) = result.errors.first() {
        return Err(format!("the model did not load: {} {}", e.code, e.message));
    }
    Ok(result)
}

fn check_set(
    what: &str,
    case: &Value,
    key: &str,
    objects: &[String],
    keep: impl Fn(&str) -> bool,
) -> Result<(), String> {
    let Some(expected) = case.get(key) else {
        return Ok(());
    };
    let actual: BTreeSet<String> = objects.iter().filter(|f| keep(f)).cloned().collect();
    let expected = strings(expected);
    if actual != expected {
        return Err(format!("{what} {actual:?} != expected {expected:?}"));
    }
    Ok(())
}

/// Run one case; `Err` describes how it diverged.
fn run_case(case: &Value) -> Result<(), String> {
    let scratch = Scratch::new();
    let root = scratch.0.clone();
    let from = materialize(&root, case);
    let resolved = resolve_collection(&from, Some(&from), &NamingRegistry::builtin());

    if let Some(code) = case.get("expectError").and_then(Value::as_str) {
        return match resolved {
            Err(e) if e.code == code => Ok(()),
            Err(e) => Err(format!("failed with {} not {code}: {}", e.code, e.message)),
            Ok(_) => Err(format!("resolved, expected {code}")),
        };
    }
    let Some(expect_files) = case.get("expectFiles") else {
        return Err("the case has neither expectFiles nor expectError".into());
    };
    let collection = resolved.map_err(|e| format!("unexpected error: {} {}", e.code, e.message))?;
    let actual: Vec<String> = collection
        .files
        .iter()
        .map(|f| {
            f.strip_prefix(&root)
                .unwrap_or_else(|_| panic!("{} is outside the case root", f.display()))
                .to_string_lossy()
                .replace('\\', "/")
        })
        .collect();
    let expected = strings(expect_files);
    let set: BTreeSet<String> = actual.iter().cloned().collect();
    if set != expected || actual.len() != expected.len() {
        return Err(format!("files {actual:?} != expected {expected:?}"));
    }

    let needs_load = ["expectImported", "expectSelected", "expectMigrateGoverned"]
        .iter()
        .any(|k| case.get(*k).is_some());
    if needs_load {
        let result = clean_load(&collection)?;
        let objects = top_level_objects(&result);
        check_set("imported", case, "expectImported", &objects, |f| {
            collection.imported(f)
        })?;
        check_set("selected", case, "expectSelected", &objects, |f| {
            collection.in_scope(f)
        })?;
        check_set(
            "migrate-governed",
            case,
            "expectMigrateGoverned",
            &objects,
            |f| collection.in_migrate_scope(f),
        )?;
    }

    if let Some(expected) = case.get("expectLedger") {
        let result = clean_load(&collection)?;
        let in_ledger = |f: &str| collection.in_ledger(f);
        let imported = |f: &str| collection.imported(f);
        let scan = scan_requirements(
            &result.tree,
            result.root,
            &RequirementScanOptions {
                in_ledger: Some(&in_ledger),
                imported: Some(&imported),
                ..RequirementScanOptions::default()
            },
        );
        let actual: BTreeMap<String, String> = scan
            .addressed
            .iter()
            .map(|a| {
                let status = result
                    .tree
                    .attr(a.node, REQUIREMENT_ATTR_STATUS)
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                (a.fqn(), status)
            })
            .collect();
        let expected: BTreeMap<String, String> = expected
            .as_object()
            .unwrap()
            .iter()
            .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string()))
            .collect();
        if actual != expected {
            return Err(format!("ledger {actual:?} != expected {expected:?}"));
        }
        if scan.addressed.len() != expected.len() {
            return Err(format!(
                "{} ledger requirements, a duplicate address collapsed",
                scan.addressed.len()
            ));
        }
        let measured = case
            .get("expectCoverageMeasured")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if scan.measure_coverage != measured {
            return Err(format!(
                "coverage measured {} != expected {measured}",
                scan.measure_coverage
            ));
        }
    }

    // The rules arm (ADR-0066): the permission-name check judges only what the project owns, so
    // a dependency's operation or derived command is never reported.
    if let Some(expected) = case.get("expectRules").and_then(Value::as_array) {
        let result = clean_load(&collection)?;
        let objects = ObjectIndex::build(&result.tree, result.root);
        let rules = check_rules(
            &result.tree,
            result.root,
            &objects,
            &collection.config.rules,
        );
        let mut actual: Vec<[String; 4]> = rules
            .diagnostics
            .iter()
            .map(|d| {
                [
                    d.severity.as_str().to_string(),
                    d.code.to_string(),
                    d.path.clone(),
                    d.message.clone(),
                ]
            })
            .collect();
        let mut expected: Vec<[String; 4]> = expected
            .iter()
            .map(|d| {
                ["severity", "code", "path", "message"].map(|k| d[k].as_str().unwrap().to_string())
            })
            .collect();
        actual.sort();
        expected.sort();
        if actual != expected {
            return Err(format!("rules {actual:?} != expected {expected:?}"));
        }
    }

    if let Some(code) = case.get("expectLoadError").and_then(Value::as_str) {
        let (sources, read_errors) = collection.read_sources();
        assert!(read_errors.is_empty(), "{read_errors:?}");
        // Ownership refusal runs BEFORE merge: an unmarked local declaration in a dependency's
        // package fails with ERR_DEPENDENCY_PACKAGE_NOT_OWNED rather than merging or hitting
        // ERR_MERGE_CONFLICT.
        let (got, files) =
            match refuse_unowned_packages(&sources, &collection.resolved_dependencies) {
                Err(e) => (e.code, e.source.files().to_vec()),
                Ok(()) => {
                    let result = load(&collection);
                    match result.errors.first() {
                        Some(e) => (e.code, e.source.files().to_vec()),
                        None => return Err(format!("loaded clean, expected {code}")),
                    }
                }
            };
        if got != code {
            return Err(format!("load failed with {got}, expected {code}"));
        }
        if let Some(expected) = case.get("expectErrorFiles") {
            let expected: Vec<String> = expected
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_string())
                .collect();
            if files.first() != expected.first() {
                return Err(format!("the error names {files:?}, expected {expected:?}"));
            }
        }
    }
    Ok(())
}

#[test]
fn every_resolution_case_resolves_and_loads_as_in_every_port() {
    let text = std::fs::read_to_string(corpus_dir().join("cases.json")).unwrap();
    let corpus: Value = serde_json::from_str(&text).unwrap();
    let cases: Vec<&Value> = corpus["cases"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c.get("expectCheck").is_none())
        .collect();
    // The corpus README counts 44 resolution cases, 7 of them with a ledger arm, 1
    // with a rules arm and 3 with a codegen arm: a silently shrunk corpus is a failed gate, not a pass.
    assert_eq!(cases.len(), 44, "the resolution arm's case count");
    assert_eq!(
        cases
            .iter()
            .filter(|c| c.get("expectLedger").is_some())
            .count(),
        7,
        "the ledger arm's case count"
    );
    assert_eq!(
        cases
            .iter()
            .filter(|c| c.get("expectRules").is_some())
            .count(),
        1,
        "the rules arm's case count"
    );
    let failures: Vec<String> = cases
        .iter()
        .filter_map(|case| {
            let name = case["name"].as_str().unwrap();
            let result = run_case(case);
            // A codegen arm is not run here: such a case is only partly asserted.
            let codegen_arm =
                case.get("expectGenerated").is_some() || case.get("expectGenerateError").is_some();
            if result.is_ok() && !codegen_arm {
                proof::prove(&format!("dependency-conformance/cases#{name}"));
            }
            result.err().map(|e| format!("{name}: {e}"))
        })
        .collect();
    assert!(
        failures.is_empty(),
        "{} of {} cases diverged:\n{}",
        failures.len(),
        cases.len(),
        failures.join("\n")
    );
}

/// Run one check-arm case; `Err` describes how it diverged.
fn run_check_case(case: &Value) -> Result<(), String> {
    let scratch = Scratch::new();
    let from = materialize(&scratch.0, case);
    let config = load_config(&from.join(".metaobjects"), &NamingRegistry::builtin())
        .map_err(|e| format!("the config did not load: {} {}", e.code, e.message))?;
    let lock =
        read_lock(&from).map_err(|e| format!("the lock did not read: {} {}", e.code, e.message))?;
    let results = check_dependencies(&from, &config.config.dependencies, lock.as_ref());
    let actual: BTreeMap<String, String> = results
        .iter()
        .map(|r| (r.name.clone(), r.status.as_str().to_string()))
        .collect();
    let expected: BTreeMap<String, String> = case["expectCheck"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string()))
        .collect();
    if actual != expected || results.len() != expected.len() {
        return Err(format!("check {actual:?} != expected {expected:?}"));
    }
    // An unresolved result says why; a current or drifted one does not.
    for r in &results {
        if r.detail.is_some() != (r.status.as_str() == "unresolved") {
            return Err(format!(
                "{}: detail {:?} beside {}",
                r.name,
                r.detail,
                r.status.as_str()
            ));
        }
    }
    Ok(())
}

#[test]
fn every_check_case_reports_each_dependency_as_in_every_port() {
    let text = std::fs::read_to_string(corpus_dir().join("cases.json")).unwrap();
    let corpus: Value = serde_json::from_str(&text).unwrap();
    let cases: Vec<&Value> = corpus["cases"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c.get("expectCheck").is_some())
        .collect();
    // The check arm has 11 cases: a silently shrunk corpus is a failed gate, not a pass.
    assert_eq!(cases.len(), 11, "the check arm's case count");
    let failures: Vec<String> = cases
        .iter()
        .filter_map(|case| {
            let name = case["name"].as_str().unwrap();
            let result = run_check_case(case);
            if result.is_ok() {
                proof::prove(&format!("dependency-conformance/cases#{name}"));
            }
            result.err().map(|e| format!("{name}: {e}"))
        })
        .collect();
    assert!(
        failures.is_empty(),
        "{} of {} cases diverged:\n{}",
        failures.len(),
        cases.len(),
        failures.join("\n")
    );
}
