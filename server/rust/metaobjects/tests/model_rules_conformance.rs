//! Cross-port model-rules conformance corpus (`fixtures/model-rules-conformance/`, round 2 call
//! 16(a)): the `verify` hook that runs the whole-model rules a provider registers.
//!
//! The cases ship no code: they name rules from the README's probe catalogue, which this runner
//! implements. Each case is loaded strict, with one provider per probe id composed after the
//! bundled providers, and only the rules the case names are run (the README, "The bundled
//! providers": the systems provider's rules are set aside). Diagnostics compare in order. A
//! mismatch here is a bug in THIS port's hook, never in the fixture, and a committed
//! `expected.json` is never edited to make this port pass.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{Value, json};

use metaobjects::append_only::append_only_cascade_delete_rule;
use metaobjects::loader::Loader;
use metaobjects::model_rules::{
    FindingAt, ModelRule, ModelRuleContext, ModelRuleFinding, ModelRulesCheckResult, ModelView,
    check_model_rules,
};
use metaobjects::node::{NodeId, Tree};
use metaobjects::providers::{compose_registry, core_providers};
use metaobjects::rules_check::Severity;

fn corpus() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/model-rules-conformance")
}

// ---- the README's probe catalogue ---------------------------------------------------------

struct Probe {
    id: String,
}

fn objects(tree: &Tree, root: NodeId) -> Vec<NodeId> {
    // ADR-0039 sanctioned own: the metadata root has no super chain.
    tree.own_children(root)
        .iter()
        .copied()
        .filter(|&n| tree.node(n).type_name == "object")
        .collect()
}

fn lower_case(model: &ModelView<'_>, severity: Severity) -> Vec<ModelRuleFinding> {
    objects(model.tree, model.root)
        .into_iter()
        .filter(|&o| {
            model
                .tree
                .node(o)
                .name
                .starts_with(|c: char| c.is_ascii_lowercase())
        })
        .map(|o| {
            ModelRuleFinding::at_node(
                severity,
                "WARN_PROBE_OBJECT_NAME_CASE",
                o,
                format!(
                    "object \"{}\" starts with a lower-case letter",
                    model.tree.node(o).name
                ),
            )
        })
        .collect()
}

impl ModelRule for Probe {
    fn id(&self) -> &str {
        &self.id
    }

    fn check(
        &self,
        model: &ModelView<'_>,
        _context: &ModelRuleContext,
    ) -> Result<Vec<ModelRuleFinding>, String> {
        let tree = model.tree;
        Ok(match self.id.as_str() {
            "none" => Vec::new(),
            "objects-without-fields" => objects(tree, model.root)
                .into_iter()
                // ADR-0039: resolving, so inherited fields count.
                .filter(|&o| {
                    !tree
                        .children(o)
                        .iter()
                        .any(|&c| tree.node(c).type_name == "field")
                })
                .map(|o| {
                    ModelRuleFinding::at_node(
                        Severity::Error,
                        "ERR_PROBE_OBJECT_NO_FIELDS",
                        o,
                        format!("object \"{}\" declares no field", tree.node(o).name),
                    )
                })
                .collect(),
            "lower-case-objects" => lower_case(model, Severity::Warn),
            "lower-case-objects-promoted" => lower_case(model, Severity::Error),
            "settings-path" => vec![ModelRuleFinding {
                severity: Severity::Warn,
                code: "WARN_PROBE_SETTING".to_string(),
                message: "the probe setting is read".to_string(),
                at: FindingAt::Path("settings.probe".to_string()),
            }],
            "throws" => return Err("probe failure".to_string()),
            other => panic!("the probe catalogue has no rule \"{other}\""),
        })
    }
}

// ---- running a case -----------------------------------------------------------------------

fn input_files(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "yaml" || e == "json"))
        .collect();
    files.sort();
    files
}

fn run(case: &Path) -> ModelRulesCheckResult {
    let options: Value =
        serde_json::from_str(&std::fs::read_to_string(case.join("options.json")).unwrap()).unwrap();
    let wanted: Vec<(String, String)> = options["rules"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            (
                r["provider"].as_str().unwrap().to_string(),
                r["rule"].as_str().unwrap().to_string(),
            )
        })
        .collect();

    let mut registry = compose_registry(&core_providers()).expect("the core providers compose");
    // The bundled providers' rules (the systems rules) are set aside: the case judges its own.
    let bundled = registry.model_rules().len();
    // One provider per distinct id, in order of first appearance, each registering its rules
    // during its own turn.
    let mut providers: Vec<&str> = Vec::new();
    for (provider, _) in &wanted {
        if !providers.contains(&provider.as_str()) {
            providers.push(provider);
        }
    }
    for provider in providers {
        registry
            .run_as_provider(provider, |r| {
                wanted
                    .iter()
                    .filter(|(p, _)| p == provider)
                    .try_for_each(|(_, rule)| {
                        r.register_model_rule(Arc::new(Probe { id: rule.clone() }))
                    })
            })
            .expect("a probe rule registers");
    }
    registry.seal();

    let sources: Vec<(String, String)> = input_files(&case.join("input"))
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
    let none = BTreeSet::new();
    let view = ModelView {
        tree: &loaded.tree,
        root: loaded.root,
        imported_packages: &none,
        reference_nodes: &none,
    };
    check_model_rules(
        &view,
        &loaded.model_rules[bundled..],
        &ModelRuleContext::default(),
    )
}

fn as_json(result: &ModelRulesCheckResult) -> Value {
    json!({
        "diagnostics": result.diagnostics.iter().map(|d| {
            let mut o = json!({
                "severity": d.severity.as_str(),
                "code": d.code,
                "message": d.message,
            });
            if let Some(path) = &d.path {
                o["path"] = json!(path);
            }
            o
        }).collect::<Vec<_>>(),
        "summary": result.summary.map(|s| json!({ "rules": s.rules, "providers": s.providers })),
    })
}

#[test]
fn model_rules_conformance() {
    let mut cases: Vec<PathBuf> = std::fs::read_dir(corpus())
        .expect("fixtures/model-rules-conformance exists")
        .map(|e| e.unwrap().path())
        .filter(|p| p.is_dir())
        .collect();
    cases.sort();
    assert_eq!(cases.len(), 6, "the corpus README lists six cases");
    let mut failures = Vec::new();
    for case in &cases {
        let expected: Value =
            serde_json::from_str(&std::fs::read_to_string(case.join("expected.json")).unwrap())
                .unwrap();
        let got = as_json(&run(case));
        if got != expected {
            failures.push(format!(
                "{}:\n  expected {expected}\n  got      {got}",
                case.file_name().unwrap().to_string_lossy()
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
    for case in &cases {
        let name = case.file_name().unwrap().to_string_lossy();
        proof::prove(&format!("model-rules-conformance/{name}"));
    }
}

#[test]
fn the_bundled_providers_register_their_rules_in_order() {
    let registry = compose_registry(&core_providers()).unwrap();
    let ids: Vec<(&str, Option<&str>)> = registry
        .model_rules()
        .iter()
        .map(|r| (r.rule.id(), r.provider_id.as_deref()))
        .collect();
    let core = Some("metaobjects-core-types");
    let systems = Some("metaobjects-systems-core");
    assert_eq!(
        ids,
        [
            ("credential-by-view", core),
            ("append-only-cascade-delete", core),
            ("default-is-expression", Some("metaobjects-db")),
            ("apis", systems),
            ("extracts", systems),
            ("schedules", systems),
            ("security", systems),
            ("triggers", systems),
        ]
    );
}

#[test]
fn a_sealed_registry_refuses_a_model_rule() {
    let mut registry = compose_registry(&core_providers()).unwrap();
    registry.seal();
    let err = registry
        .register_model_rule(Arc::new(Probe {
            id: "none".to_string(),
        }))
        .unwrap_err();
    assert_eq!(err.code_name(), "ERR_REGISTRY_SEALED");
}

/// A rule that panics is reported like one that returned `Err`, and the next rule still runs.
#[test]
fn a_panicking_rule_is_reported_and_the_next_rule_runs() {
    struct Panics;
    impl ModelRule for Panics {
        fn id(&self) -> &str {
            "panics"
        }
        fn check(
            &self,
            _model: &ModelView<'_>,
            _context: &ModelRuleContext,
        ) -> Result<Vec<ModelRuleFinding>, String> {
            panic!("probe panic")
        }
    }
    let mut registry = compose_registry(&core_providers()).unwrap();
    let bundled = registry.model_rules().len();
    registry
        .run_as_provider("probe-a", |r| r.register_model_rule(Arc::new(Panics)))
        .unwrap();
    // Registered outside any provider's turn: named with no provider clause.
    registry
        .register_model_rule(Arc::new(Probe {
            id: "throws".to_string(),
        }))
        .unwrap();
    let tree_owner = Loader::new(&registry).load_sources(&[]);
    let none = BTreeSet::new();
    let view = ModelView {
        tree: &tree_owner.tree,
        root: tree_owner.root,
        imported_packages: &none,
        reference_nodes: &none,
    };
    let result = check_model_rules(
        &view,
        &registry.model_rules()[bundled..],
        &ModelRuleContext::default(),
    );
    let messages: Vec<&str> = result
        .diagnostics
        .iter()
        .map(|d| d.message.as_str())
        .collect();
    assert_eq!(
        messages,
        [
            "model rule \"panics\" of provider \"probe-a\" threw: probe panic. Its findings are not reported; fix the rule or leave its provider out.",
            "model rule \"throws\" threw: probe failure. Its findings are not reported; fix the rule or leave its provider out.",
        ]
    );
    assert_eq!(result.summary.map(|s| (s.rules, s.providers)), Some((2, 1)));
}

#[test]
fn credential_by_view_rule_advises_on_view_password_without_secret() {
    let registry = compose_registry(&core_providers()).unwrap();
    let model = r#"{
      "metadata.root": { "package": "acme::auth", "children": [
        { "field.string": { "name": "LegacyPw", "abstract": true, "children": [ { "view.password": {} } ] } },
        { "field.string": { "name": "SecretBase", "abstract": true, "@secret": true } },
        { "object.entity": { "name": "Account", "children": [
          { "field.long": { "name": "id" } },
          { "field.string": { "name": "legacyDirect", "children": [ { "view.password": {} } ] } },
          { "field.string": { "name": "legacyInherited", "extends": "LegacyPw" } },
          { "field.string": { "name": "migrated", "@secret": true, "children": [ { "view.password": {} } ] } },
          { "field.string": { "name": "inheritedSecret", "extends": "SecretBase", "children": [ { "view.password": {} } ] } },
          { "field.string": { "name": "secretOnly", "@secret": true } },
          { "identity.primary": { "name": "pk", "@fields": ["id"] } }
        ] } }
      ] }
    }"#;
    let loaded = Loader::new(&registry)
        .strict(true)
        .load_sources(&[("meta.auth.json".to_string(), model.to_string())]);
    assert!(loaded.errors.is_empty(), "{:?}", loaded.errors);
    let none = BTreeSet::new();
    let view = ModelView {
        tree: &loaded.tree,
        root: loaded.root,
        imported_packages: &none,
        reference_nodes: &none,
    };
    let result = check_model_rules(&view, &loaded.model_rules, &ModelRuleContext::default());
    let paths: Vec<(&str, &str, Option<&str>)> = result
        .diagnostics
        .iter()
        .map(|d| (d.severity.as_str(), d.code.as_str(), d.path.as_deref()))
        .collect();
    assert_eq!(
        paths,
        vec![
            (
                "warn",
                "WARN_CREDENTIAL_BY_VIEW",
                Some("acme::auth::LegacyPw")
            ),
            (
                "warn",
                "WARN_CREDENTIAL_BY_VIEW",
                Some("acme::auth::Account.legacyDirect")
            ),
        ]
    );
    assert!(
        result.diagnostics[1]
            .message
            .contains("view.password without @secret: true")
    );
}

#[test]
fn the_append_only_cascade_delete_rule_flags_exactly_the_shared_cases() {
    let shared: Value = serde_json::from_str(
        &std::fs::read_to_string(corpus().join("append-only-cascade-delete.json")).unwrap(),
    )
    .unwrap();
    let registry = compose_registry(&core_providers()).unwrap();
    let loaded = Loader::new(&registry).strict(true).load_sources(&[(
        "meta.append-only.json".to_string(),
        shared["model"].to_string(),
    )]);
    assert!(loaded.errors.is_empty(), "{:?}", loaded.errors);
    let none = BTreeSet::new();
    let view = ModelView {
        tree: &loaded.tree,
        root: loaded.root,
        imported_packages: &none,
        reference_nodes: &none,
    };
    let mut got: Vec<String> = append_only_cascade_delete_rule()
        .check(&view, &ModelRuleContext::default())
        .unwrap()
        .into_iter()
        .map(|f| match &f.at {
            FindingAt::Node(id) => {
                let node = loaded.tree.node(*id);
                let owner = loaded.tree.node(node.parent.unwrap());
                format!("{}.{}", owner.name, node.name)
            }
            FindingAt::Path(p) => p.rsplit("::").next().unwrap_or(p).to_string(),
            FindingAt::Nothing => panic!("the finding has neither node nor path"),
        })
        .collect();
    got.sort();
    assert_eq!(json!(got), shared["findings"]);
}
