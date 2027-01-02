//! Cross-port requirement-check conformance corpus — `fixtures/requirement-check-conformance/`.
//!
//! Runs EVERY case in the shared corpus strictly, compares diagnostics as an unordered multiset
//! and compares the summary object against `expected.json`.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};

use metaobjects::config::{VerifyRequirementsVerified, parse_config};
use metaobjects::library::library_sources;
use metaobjects::loader::Loader;
use metaobjects::naming::NamingRegistry;
use metaobjects::providers::{
    CORE_TYPES_ID, Provider, apply_provider_definition, compose_registry, core_providers,
};
use metaobjects::requirement_check::{
    RequirementScanOptions, RequirementSummary, check_requirements, scan_requirements,
    summarise_requirements,
};
use metaobjects::requirement_results::read_junit_results;

const OPTION_KEYS: &[&str] = &[
    "libraries",
    "providers",
    "requireImplementers",
    "results",
    "requireVerified",
    "imported",
    "verify",
];

const SAME_INPUT_AS: &[(&str, &str)] = &[
    ("require-implementers", "nothing-implements-subtree"),
    ("results-require-verified", "results-failed-skipped-missing"),
    (
        "results-verified-config-required",
        "results-failed-skipped-missing",
    ),
    ("level-one-exact", "level-one-too-many"),
];

fn corpus() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/requirement-check-conformance")
}

fn case_names() -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(corpus())
        .unwrap()
        .map(|e| e.unwrap())
        .filter(|e| e.path().is_dir())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

fn input_files_map(case: &Path) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for entry in std::fs::read_dir(case.join("input")).unwrap() {
        let p = entry.unwrap().path();
        if p.is_file() {
            out.insert(
                p.file_name().unwrap().to_string_lossy().into_owned(),
                std::fs::read_to_string(&p).unwrap(),
            );
        }
    }
    out
}

fn estate_links_provider() -> Provider {
    Provider::new(
        "estate-links",
        &[CORE_TYPES_ID, "metaobjects-requirements"],
        "Test-only estate links provider for requirement-check conformance.",
        |r| {
            let def = json!({
                "provider": "estate-links",
                "types": [
                    {
                        "type": "constant",
                        "subType": "int",
                        "description": "Test-only integer constant node.",
                        "children": [
                            { "type": "attr", "subType": "int", "name": "literal", "min": 1, "max": 1 }
                        ]
                    },
                    {
                        "type": "tool",
                        "subType": "command",
                        "description": "Test-only tool node that links onto requirements.",
                        "children": [
                            {
                                "type": "attr",
                                "subType": "string",
                                "name": "claims",
                                "isArray": true,
                                "min": 0,
                                "max": 1,
                                "ref": { "targetType": "requirement" }
                            }
                        ]
                    }
                ],
                "extends": [
                    {
                        "type": "metadata",
                        "subType": "root",
                        "children": [
                            { "type": "constant", "subType": "*", "name": "*", "min": 0, "max": null },
                            { "type": "tool", "subType": "*", "name": "*", "min": 0, "max": null }
                        ]
                    },
                    {
                        "type": "requirement",
                        "subType": "functional",
                        "children": [
                            {
                                "type": "attr",
                                "subType": "string",
                                "name": "dependsOnValue",
                                "isArray": true,
                                "min": 0,
                                "max": 1,
                                "ref": { "targetType": "constant" }
                            },
                            {
                                "type": "attr",
                                "subType": "string",
                                "name": "relatesTo",
                                "min": 0,
                                "max": 1,
                                "ref": { "targetType": "requirement" }
                            }
                        ]
                    },
                    {
                        "type": "requirement",
                        "subType": "architectural",
                        "children": [
                            {
                                "type": "attr",
                                "subType": "string",
                                "name": "dependsOnValue",
                                "isArray": true,
                                "min": 0,
                                "max": 1,
                                "ref": { "targetType": "constant" }
                            },
                            {
                                "type": "attr",
                                "subType": "string",
                                "name": "relatesTo",
                                "min": 0,
                                "max": 1,
                                "ref": { "targetType": "requirement" }
                            }
                        ]
                    }
                ]
            });
            apply_provider_definition(r, &def)
        },
    )
}

fn summary_to_json(summary: Option<&RequirementSummary>) -> Value {
    let Some(s) = summary else {
        return Value::Null;
    };
    let mut obj = Map::new();
    obj.insert("total".into(), json!(s.total));
    obj.insert("functional".into(), json!(s.functional));
    obj.insert("architectural".into(), json!(s.architectural));
    let by_status: Map<String, Value> = s
        .by_status
        .iter()
        .map(|(k, v)| (k.clone(), json!(v)))
        .collect();
    obj.insert("byStatus".into(), Value::Object(by_status));
    obj.insert("undecided".into(), json!(s.undecided));
    obj.insert("deferredUntracked".into(), json!(s.deferred_untracked));
    obj.insert("liveLinked".into(), json!(s.live_linked));
    obj.insert(
        "verificationMeasured".into(),
        json!(s.verification_measured),
    );
    obj.insert("untouchedStubs".into(), json!(s.untouched_stubs));
    if let (Some(c), Some(t)) = (s.entities_claimed, s.entities_total) {
        obj.insert("entitiesClaimed".into(), json!(c));
        obj.insert("entitiesTotal".into(), json!(t));
    }
    if let Some(v) = s.live_verified {
        obj.insert("liveVerified".into(), json!(v));
    }
    if let Some(v) = s.live_not_verified {
        obj.insert("liveNotVerified".into(), json!(v));
    }
    if let Some(v) = s.live_failed {
        obj.insert("liveFailed".into(), json!(v));
    }
    if let Some(v) = s.live_skipped {
        obj.insert("liveSkipped".into(), json!(v));
    }
    if let Some(v) = s.live_missing {
        obj.insert("liveMissing".into(), json!(v));
    }
    Value::Object(obj)
}

fn diag_rows(diags: &[Value]) -> Vec<String> {
    let mut rows: Vec<String> = diags
        .iter()
        .map(|d| {
            format!(
                "{} | {} | {} | {}",
                d["severity"].as_str().unwrap_or(""),
                d["code"].as_str().unwrap_or(""),
                d.get("path").and_then(Value::as_str).unwrap_or(""),
                d["message"].as_str().unwrap_or("")
            )
        })
        .collect();
    rows.sort();
    rows
}

#[test]
fn every_case_on_disk_is_documented_in_the_readme() {
    let readme = std::fs::read_to_string(corpus().join("README.md")).unwrap();
    let start = readme.find("\n## Cases\n").unwrap();
    let tail = &readme[start + 1..];
    let section = match tail[1..].find("\n## ") {
        Some(end) => &tail[..end + 1],
        None => tail,
    };
    let mut documented = Vec::new();
    for line in section.lines() {
        if let Some(rest) = line.strip_prefix("| `")
            && let Some(end) = rest.find("` |")
        {
            documented.push(rest[..end].to_string());
        }
    }
    documented.sort();
    assert_eq!(case_names(), documented);
}

#[test]
fn all_requirement_check_conformance_cases_match() {
    let names = case_names();
    assert!(!names.is_empty());

    for name in names {
        let case = corpus().join(&name);
        if let Some((_, twin)) = SAME_INPUT_AS.iter().find(|(k, _)| *k == name.as_str()) {
            assert_eq!(
                input_files_map(&case),
                input_files_map(&corpus().join(twin)),
                "{name} input must match {twin}"
            );
        }

        let options: Value = std::fs::read_to_string(case.join("options.json"))
            .map(|t| serde_json::from_str(&t).unwrap())
            .unwrap_or_else(|_| json!({}));
        let opts_obj = options.as_object().unwrap();
        let allowed: BTreeSet<&str> = OPTION_KEYS.iter().copied().collect();
        for k in opts_obj.keys() {
            assert!(allowed.contains(k.as_str()), "{name}: unknown option '{k}'");
        }

        let libraries: Vec<String> = opts_obj
            .get("libraries")
            .and_then(Value::as_array)
            .map(|a| a.iter().map(|v| v.as_str().unwrap().to_string()).collect())
            .unwrap_or_default();
        let provider_ids: Vec<String> = opts_obj
            .get("providers")
            .and_then(Value::as_array)
            .map(|a| a.iter().map(|v| v.as_str().unwrap().to_string()).collect())
            .unwrap_or_default();
        let result_files: Vec<String> = opts_obj
            .get("results")
            .and_then(Value::as_array)
            .map(|a| a.iter().map(|v| v.as_str().unwrap().to_string()).collect())
            .unwrap_or_default();
        let imported_packages: Vec<String> = opts_obj
            .get("imported")
            .and_then(Value::as_array)
            .map(|a| a.iter().map(|v| v.as_str().unwrap().to_string()).collect())
            .unwrap_or_default();
        let imported = |fqn: &str| {
            imported_packages.iter().any(|p| {
                fqn.strip_prefix(p.as_str())
                    .is_some_and(|r| r.starts_with("::"))
            })
        };
        let require_implementers = opts_obj
            .get("requireImplementers")
            .map(|v| v.as_bool().expect("requireImplementers must be bool"))
            .unwrap_or(false);
        let require_verified_opt = opts_obj
            .get("requireVerified")
            .map(|v| v.as_bool().expect("requireVerified must be bool"))
            .unwrap_or(false);

        let mut providers = core_providers();
        for pid in &provider_ids {
            match pid.as_str() {
                "estate-links" => providers.push(estate_links_provider()),
                other => panic!("{name}: unknown test provider '{other}'"),
            }
        }
        let mut registry = compose_registry(&providers).expect("providers compose");
        registry.seal();

        let mut sources = library_sources(&libraries);
        for (fname, content) in input_files_map(&case) {
            sources.push((
                case.join("input")
                    .join(fname)
                    .to_string_lossy()
                    .into_owned(),
                content,
            ));
        }
        let loaded = Loader::new(&registry).load_sources(&sources);
        assert!(
            loaded.errors.is_empty(),
            "{name}: expected clean strict load, got: {:?}",
            loaded.errors
        );

        let mut config = json!({ "schema_version": 1 });
        if let Some(v) = opts_obj.get("verify") {
            config["verify"] = v.clone();
        }
        let settings = parse_config(&config, "options.json", &NamingRegistry::builtin())
            .expect("options.json verify block parses")
            .config
            .rules;

        let test_results = if result_files.is_empty() {
            None
        } else {
            Some(read_junit_results(&result_files, Some(&case)).expect("valid JUnit XML"))
        };
        let require_verified = require_verified_opt
            || settings.requirements_verified == VerifyRequirementsVerified::Required;

        let scan = scan_requirements(
            &loaded.tree,
            loaded.root,
            &RequirementScanOptions {
                require_implementers,
                test_results: test_results.as_ref(),
                require_verified,
                imported: Some(&imported),
                ..RequirementScanOptions::of(&settings)
            },
        );
        let actual_diags: Vec<Value> = check_requirements(&loaded.tree, loaded.root, &scan, None)
            .into_iter()
            .map(|d| {
                let mut m = Map::new();
                m.insert("severity".into(), json!(d.severity.as_str()));
                m.insert("code".into(), json!(d.code));
                if let Some(p) = d.path {
                    m.insert("path".into(), json!(p));
                }
                m.insert("message".into(), json!(d.message));
                Value::Object(m)
            })
            .collect();
        let actual_summary = summary_to_json(
            summarise_requirements(&loaded.tree, loaded.root, &scan, None).as_ref(),
        );

        let expected: Value =
            serde_json::from_str(&std::fs::read_to_string(case.join("expected.json")).unwrap())
                .unwrap();
        assert_eq!(
            diag_rows(&actual_diags),
            diag_rows(expected["diagnostics"].as_array().unwrap()),
            "{name}: diagnostics mismatch"
        );
        assert_eq!(
            actual_summary, expected["summary"],
            "{name}: summary mismatch"
        );
        proof::prove(&format!("requirement-check-conformance/{name}"));
    }
}
