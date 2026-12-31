//! The rules arms of the Quillhaven systems corpus
//! (`fixtures/systems-conformance/quillhaven/`, ADR-0070 Amendment 5): arm 4 (each repository,
//! loaded from its own root, raises no model-rule finding and no business-rules gate finding,
//! the gate run under the repository's own `rules` and `verify` settings from its
//! `.metaobjects/config.json`) and the `"stage": "verify"` and `"stage": "rules"` cases of
//! arm 5 (one change to a scratch copy of one repository; the load is clean and the model
//! rules, or for a `"rules"` case the business-rules gate under the repository's settings,
//! report exactly `expectFindings`, as `(severity, code, path)`).
//!
//! The publish, reader and packages arms and the `"load"` cases are the corpus's own runner's,
//! which this port does not have yet (F1-rs); they are not run here. Mirrors the TypeScript
//! reference (`systems-conformance.test.ts`); the corpus README is the contract.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::path::{Path, PathBuf};

use saphyr::{LoadableYamlNode, Scalar, Yaml};
use serde_json::Value;

use metaobjects::rules_check::check_rules;
use metaobjects::validate::util::ObjectIndex;
use metaobjects_codegen::engine::model_rules_of;
use metaobjects_codegen::project::{LoadedProject, load_project};

const STAGE_LOAD: &str = "load";
const STAGE_VERIFY: &str = "verify";
const STAGE_RULES: &str = "rules";

fn corpus() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/systems-conformance/quillhaven")
}

fn cases() -> Vec<Value> {
    let text = std::fs::read_to_string(corpus().join("cases.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    doc["cases"].as_array().unwrap().clone()
}

fn repo_names() -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(corpus().join("repos"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.is_dir())
        .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

type Finding = (String, String, String);

fn load(repo_dir: &Path) -> LoadedProject {
    load_project(repo_dir, Some(repo_dir), true).unwrap_or_else(|errors| {
        panic!(
            "{}: the repository must load clean: {}",
            repo_dir.display(),
            errors
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join("; ")
        )
    })
}

/// Every finding of every registered model rule, as `(severity, code, path)`.
fn findings(repo_dir: &Path) -> Vec<Finding> {
    model_rules_of(&load(repo_dir))
        .diagnostics
        .into_iter()
        .map(|d| {
            (
                d.severity.as_str().to_string(),
                d.code,
                d.path.unwrap_or_default(),
            )
        })
        .collect()
}

/// Every finding of the business-rules gate, under the repository's own `rules` and `verify`
/// settings (read from its `.metaobjects/config.json` by the project loader).
fn rules_findings(repo_dir: &Path) -> Vec<Finding> {
    let loaded = load(repo_dir);
    let result = &loaded.result;
    let objects = ObjectIndex::build(&result.tree, result.root);
    check_rules(
        &result.tree,
        result.root,
        &objects,
        &loaded.collection.config.rules,
    )
    .diagnostics
    .into_iter()
    .map(|d| (d.severity.as_str().to_string(), d.code.to_string(), d.path))
    .collect()
}

// ---- scratch copies -----------------------------------------------------------------------

/// A scratch directory, removed when dropped.
struct Scratch(PathBuf);

impl Scratch {
    fn new(tag: &str) -> Self {
        let base = std::env::var_os("DEV_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let dir = base.join(format!("mo-systems-rules-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn copy_tree(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let path = entry.unwrap().path();
        let target = to.join(path.file_name().unwrap());
        if path.is_dir() {
            copy_tree(&path, &target);
        } else {
            std::fs::copy(&path, &target).unwrap();
        }
    }
}

// ---- case application ---------------------------------------------------------------------

fn json_of(y: &Yaml) -> Value {
    match y {
        Yaml::Value(Scalar::Null) => Value::Null,
        Yaml::Value(Scalar::Boolean(b)) => Value::Bool(*b),
        Yaml::Value(Scalar::Integer(i)) => Value::from(*i),
        Yaml::Value(Scalar::FloatingPoint(f)) => Value::from(f.into_inner()),
        Yaml::Value(Scalar::String(s)) => Value::String(s.to_string()),
        Yaml::Sequence(items) => Value::Array(items.iter().map(json_of).collect()),
        Yaml::Mapping(map) => Value::Object(
            map.iter()
                .map(|(k, v)| {
                    let key = match json_of(k) {
                        Value::String(s) => s,
                        other => other.to_string(),
                    };
                    (key, json_of(v))
                })
                .collect(),
        ),
        other => panic!("a corpus document holds no {other:?}"),
    }
}

/// The one `{ key: body }` of a child entry.
fn entry_of(entry: &Value) -> (&str, &Value) {
    let map = entry.as_object().expect("a child entry is an object");
    assert_eq!(map.len(), 1, "a child entry has one key");
    let (k, v) = map.iter().next().unwrap();
    (k.as_str(), v)
}

/// The index, within `children`, of the child one step names.
fn step_index(children: &[Value], step: &str) -> Option<usize> {
    if let Some((key, n)) = step.split_once('#') {
        let n: usize = n.parse().unwrap();
        return children
            .iter()
            .enumerate()
            .filter(|(_, e)| entry_of(e).0 == key)
            .nth(n)
            .map(|(i, _)| i);
    }
    let (key, name) = step.split_once(':').unwrap();
    children.iter().position(|e| {
        let (k, body) = entry_of(e);
        k == key && body.get("name").and_then(Value::as_str) == Some(name)
    })
}

fn children_mut(body: &mut Value) -> &mut Vec<Value> {
    let map = body.as_object_mut().unwrap();
    map.entry("children")
        .or_insert_with(|| Value::Array(Vec::new()))
        .as_array_mut()
        .unwrap()
}

/// The list holding the node `path` names, and its index there.
fn locate<'d>(doc: &'d mut Value, path: &[Value]) -> (&'d mut Vec<Value>, usize) {
    let mut children = children_mut(&mut doc["metadata"]);
    let (last, init) = path
        .split_last()
        .expect("a node path names at least one step");
    for step in init {
        let step = step.as_str().unwrap();
        let at = step_index(children, step)
            .unwrap_or_else(|| panic!("no node at step \"{step}\" of {path:?}"));
        let entry = children[at].as_object_mut().unwrap();
        let body = entry.values_mut().next().unwrap();
        children = children_mut(body);
    }
    let step = last.as_str().unwrap();
    let at = step_index(children, step)
        .unwrap_or_else(|| panic!("no node at step \"{step}\" of {path:?}"));
    (children, at)
}

fn body_mut(list: &mut [Value], at: usize) -> &mut serde_json::Map<String, Value> {
    list[at]
        .as_object_mut()
        .unwrap()
        .values_mut()
        .next()
        .unwrap()
        .as_object_mut()
        .unwrap()
}

fn edit_file(repo: &Path, file: &str, edit: impl FnOnce(&mut Value)) {
    let path = repo.join(file);
    let text = std::fs::read_to_string(&path).unwrap();
    let docs = Yaml::load_from_str(&text).unwrap_or_else(|e| panic!("{path:?}: {e}"));
    let mut doc = json_of(&docs[0]);
    edit(&mut doc);
    // Written back as JSON text, which every YAML reader accepts (the corpus README).
    std::fs::write(&path, serde_json::to_string_pretty(&doc).unwrap()).unwrap();
}

fn apply(repo: &Path, change: &Value) {
    let op = change["op"].as_str().unwrap();
    let file = change["file"].as_str().unwrap_or("");
    let node = || change["node"].as_array().unwrap().clone();
    match op {
        "set" => edit_file(repo, file, |d| {
            let (list, at) = locate(d, &node());
            body_mut(list, at).insert(
                change["attr"].as_str().unwrap().to_string(),
                change["value"].clone(),
            );
        }),
        "unset" => edit_file(repo, file, |d| {
            let (list, at) = locate(d, &node());
            let attr = change["attr"].as_str().unwrap();
            assert!(
                body_mut(list, at).shift_remove(attr).is_some(),
                "no \"{attr}\" to unset"
            );
        }),
        "addChild" => edit_file(repo, file, |d| {
            let (list, at) = locate(d, &node());
            let body = list[at]
                .as_object_mut()
                .unwrap()
                .values_mut()
                .next()
                .unwrap();
            children_mut(body).push(change["child"].clone());
        }),
        "removeNode" => edit_file(repo, file, |d| {
            let (list, at) = locate(d, &node());
            list.remove(at);
        }),
        "deleteFile" => std::fs::remove_file(repo.join(file)).unwrap(),
        // addDependency is a load-stage change (it needs the publish arm's lock entry); no
        // verify case uses it.
        other => {
            panic!("a verify case uses change op \"{other}\", which this runner does not apply")
        }
    }
}

// ---- the arms -----------------------------------------------------------------------------

#[test]
fn the_corpus_has_repositories_and_verify_cases_and_every_stage_is_known() {
    assert_eq!(repo_names().len(), 6);
    let cases = cases();
    for c in &cases {
        let stage = c["stage"].as_str().unwrap();
        assert!(
            stage == STAGE_LOAD || stage == STAGE_VERIFY || stage == STAGE_RULES,
            "{}: unknown stage \"{stage}\"",
            c["name"]
        );
    }
    assert!(cases.iter().any(|c| c["stage"] == STAGE_VERIFY));
}

fn base_findings(repo: &str) -> Vec<Finding> {
    let text = std::fs::read_to_string(corpus().join("expected/base-findings.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    doc[repo]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            (
                e["severity"].as_str().unwrap().to_string(),
                e["code"].as_str().unwrap().to_string(),
                e.get("path")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            )
        })
        .collect()
}

#[test]
fn rules_each_repository_raises_no_error_and_matches_expected_base_findings() {
    for repo in repo_names() {
        let dir = corpus().join("repos").join(&repo);
        let got = findings(&dir);
        assert!(
            got.iter().all(|f| f.0 != "error"),
            "{repo}: expected no error: {got:?}"
        );
        assert_eq!(got, base_findings(&repo), "{repo}: model rules");
        let got = rules_findings(&dir);
        assert!(got.is_empty(), "{repo}: rules gate: {got:?}");
        proof::prove(&format!("systems-conformance/quillhaven/repos/{repo}"));
    }
}

#[test]
fn verify_cases() {
    let mut failures = Vec::new();
    let mut ran = 0;
    for case in cases() {
        let stage = case["stage"].as_str().unwrap();
        if stage != STAGE_VERIFY && stage != STAGE_RULES {
            continue;
        }
        let name = case["name"].as_str().unwrap();
        if let Some(gap) = case.get("knownGap") {
            eprintln!("skipping {name}, a known gap: {gap}");
            continue;
        }
        let scratch = Scratch::new(name);
        let repos = scratch.0.join("repos");
        copy_tree(&corpus().join("repos"), &repos);
        let repo = repos.join(case["repo"].as_str().unwrap());
        for change in case["changes"].as_array().unwrap() {
            apply(&repo, change);
        }
        let before = failures.len();
        let got = if stage == STAGE_RULES {
            rules_findings(&repo)
        } else {
            findings(&repo)
        };
        if let Some(code) = case.get("expectError").and_then(Value::as_str)
            && !got.iter().any(|g| g.1 == code)
        {
            failures.push(format!("{name}: no {code} in {got:?}"));
        }
        let wanted: Vec<Finding> = case["expectFindings"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| {
                (
                    e["severity"].as_str().unwrap().to_string(),
                    e["code"].as_str().unwrap().to_string(),
                    e.get("path")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                )
            })
            .collect();
        if got != wanted {
            failures.push(format!(
                "{name}:\n  expected {wanted:?}\n  got      {got:?}"
            ));
        }
        if failures.len() == before {
            proof::prove(&format!("systems-conformance/quillhaven/cases#{name}"));
        }
        ran += 1;
    }
    assert_eq!(
        ran, 29,
        "the corpus holds 27 verify cases and 2 rules cases"
    );
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
