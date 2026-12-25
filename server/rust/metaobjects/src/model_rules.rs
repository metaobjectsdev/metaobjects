//! Model rules: whole-model checks a provider registers (round 2 call 16(a)).
//!
//! A per-node validator sees one node and can only fail the load. Some checks need the whole
//! model at once (an API nothing carries, an extract chain whose shapes disagree) and some
//! findings are advice, not errors. A model rule is that check: a provider registers it beside
//! its vocabulary ([`TypeRegistry::register_model_rule`]), `cargo meta verify` runs it once over
//! the loaded model and reports each finding at its severity. The loader never runs it, so a
//! rule can never make a model fail to load.
//!
//! The registry keeps each rule with the provider whose turn registered it, the loader copies
//! the list onto [`LoadResult::model_rules`](crate::loader::LoadResult), and
//! [`check_model_rules`] runs it. The shared case format is `fixtures/model-rules-conformance/`.
//!
//! TypeScript is the reference (`server/typescript/packages/metadata/src/model-rules.ts` and
//! `server/typescript/packages/cli/src/lib/model-rules-check.ts`); the codes, the summary and the
//! hook's own diagnostic message are the same text. A Rust rule cannot return a finding of a
//! third severity (its type has two), so of the reference's two failures only "threw" occurs
//! here: a rule that returns `Err`, or panics.
//!
//! [`TypeRegistry::register_model_rule`]: crate::registry::TypeRegistry::register_model_rule

use std::collections::BTreeSet;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;

use serde_json::Value;

use crate::dependencies::package_of_resolution_key;
use crate::node::{NodeId, Tree};
use crate::rules_check::{Severity, rules_address};

/// The hook's own diagnostic: a rule threw (returned `Err`, or panicked).
pub const ERR_MODEL_RULE_FAILED: &str = "ERR_MODEL_RULE_FAILED";

/// What a finding is about: a node (reported at its package-qualified dotted address), a path
/// that is not a node (a settings key), or neither.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FindingAt {
    Node(NodeId),
    Path(String),
    Nothing,
}

/// One finding of a model rule. `code` is `ERR_<NAME>` or `WARN_<NAME>`, upper case; a `WARN_`
/// code may be reported at [`Severity::Error`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelRuleFinding {
    pub severity: Severity,
    pub code: String,
    pub message: String,
    pub at: FindingAt,
}

impl ModelRuleFinding {
    /// A finding about `node`.
    pub fn at_node(severity: Severity, code: &str, node: NodeId, message: String) -> Self {
        Self {
            severity,
            code: code.to_string(),
            message,
            at: FindingAt::Node(node),
        }
    }
}

/// The loaded model a rule reads: the tree, its root, and what tells the repository's own
/// nodes from the ones it only reads.
#[derive(Debug, Clone, Copy)]
pub struct ModelView<'a> {
    pub tree: &'a Tree,
    pub root: NodeId,
    /// The packages this project's dependencies own (FR-023): their nodes load and resolve,
    /// and are their owner's to check.
    pub imported_packages: &'a BTreeSet<String>,
    /// The resolution keys of the top-level nodes only reference sources declare.
    pub reference_nodes: &'a BTreeSet<String>,
}

impl ModelView<'_> {
    /// Whether a top-level node is the repository's own: its package is owned by no
    /// dependency, and it is not declared only in reference sources.
    pub fn is_own_top_level(&self, top: NodeId) -> bool {
        let key = self.tree.resolution_key(top);
        !self
            .imported_packages
            .contains(package_of_resolution_key(&key))
            && !self.reference_nodes.contains(&key)
    }
}

/// What a rule may read beside the model. TypeScript passes the project's deploy settings
/// (`.metaobjects/settings.json`, ADR-0070), which only TypeScript reads; this port passes
/// none, so a rule here never sees settings.
#[derive(Debug, Clone, Default)]
pub struct ModelRuleContext {
    pub settings: Option<Value>,
}

/// A whole-model check. `check` runs once per `verify`, over the loaded model. An `Err` is the
/// rule failing (the reference's "threw"); its message is reported in `ERR_MODEL_RULE_FAILED`.
pub trait ModelRule: Send + Sync {
    /// Names the rule in the runner's own diagnostics. Unique within its provider.
    fn id(&self) -> &str;
    fn check(
        &self,
        model: &ModelView<'_>,
        context: &ModelRuleContext,
    ) -> Result<Vec<ModelRuleFinding>, String>;
}

/// A rule as the registry keeps it: with the provider whose turn registered it (`None` outside
/// any provider's turn, a hand-built registry).
#[derive(Clone)]
pub struct RegisteredModelRule {
    pub rule: Arc<dyn ModelRule>,
    pub provider_id: Option<String>,
}

impl std::fmt::Debug for RegisteredModelRule {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RegisteredModelRule")
            .field("rule", &self.rule.id())
            .field("provider_id", &self.provider_id)
            .finish()
    }
}

/// One reported finding: the rule's, or the hook's own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelRuleDiagnostic {
    pub severity: Severity,
    pub code: String,
    /// The node's package-qualified dotted address, or the finding's own path; `None` for a
    /// finding about neither.
    pub path: Option<String>,
    pub message: String,
}

/// What `verify` prints on every run that has a rule to run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ModelRulesSummary {
    /// Rules run.
    pub rules: usize,
    /// Providers that registered them; a rule registered outside a provider counts as none.
    pub providers: usize,
}

/// The model-rules gate's result. `summary` is `None` when no rule is registered.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ModelRulesCheckResult {
    pub diagnostics: Vec<ModelRuleDiagnostic>,
    pub summary: Option<ModelRulesSummary>,
}

impl ModelRulesCheckResult {
    pub fn errors(&self) -> impl Iterator<Item = &ModelRuleDiagnostic> {
        self.diagnostics
            .iter()
            .filter(|d| d.severity == Severity::Error)
    }
}

/// How a registered rule is named in a diagnostic about the rule itself.
fn rule_name(r: &RegisteredModelRule) -> String {
    match &r.provider_id {
        None => format!("\"{}\"", r.rule.id()),
        Some(p) => format!("\"{}\" of provider \"{p}\"", r.rule.id()),
    }
}

/// A panic's message, as far as it has one.
fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_string()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "a panic with no message".to_string()
    }
}

/// Run each registered rule once over `model`, in registration order, and report its findings
/// at the two severities every other gate uses. A rule that fails (returns `Err`, or panics)
/// becomes one `ERR_MODEL_RULE_FAILED`, with no path; its findings are dropped and the
/// remaining rules still run.
pub fn check_model_rules(
    model: &ModelView<'_>,
    registered: &[RegisteredModelRule],
    context: &ModelRuleContext,
) -> ModelRulesCheckResult {
    if registered.is_empty() {
        return ModelRulesCheckResult::default();
    }
    let mut diagnostics = Vec::new();
    for r in registered {
        let ran = catch_unwind(AssertUnwindSafe(|| r.rule.check(model, context)));
        let why = match ran {
            Ok(Ok(findings)) => {
                diagnostics.extend(findings.into_iter().map(|f| ModelRuleDiagnostic {
                    severity: f.severity,
                    path: match f.at {
                        FindingAt::Node(n) => Some(rules_address(model.tree, n)),
                        FindingAt::Path(p) if !p.is_empty() => Some(p),
                        FindingAt::Path(_) | FindingAt::Nothing => None,
                    },
                    code: f.code,
                    message: f.message,
                }));
                continue;
            }
            Ok(Err(message)) => message,
            Err(payload) => panic_message(payload.as_ref()),
        };
        diagnostics.push(ModelRuleDiagnostic {
            severity: Severity::Error,
            code: ERR_MODEL_RULE_FAILED.to_string(),
            path: None,
            message: format!(
                "model rule {} threw: {why}. Its findings are not reported; fix the rule or leave its provider out.",
                rule_name(r)
            ),
        });
    }
    let providers: BTreeSet<&str> = registered
        .iter()
        .filter_map(|r| r.provider_id.as_deref())
        .collect();
    ModelRulesCheckResult {
        diagnostics,
        summary: Some(ModelRulesSummary {
            rules: registered.len(),
            providers: providers.len(),
        }),
    }
}
