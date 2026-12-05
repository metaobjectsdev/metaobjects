//! The one requirement-gate advisory the Rust port computes: `WARN_REQUIREMENT_LEDGER_EMPTY`.
//!
//! The port has no requirement gate yet (RS-V2), so this is not the gate. It is the absent
//! ledger advisory alone, with the condition and message of the TypeScript reference
//! (`checkRequirements`, `writableProjectEntities`), gated by the shared corpus
//! `fixtures/requirement-check-conformance/ledger-empty-*`.

use crate::config::{RulesSettings, VerifyRequirementsMissing};
use crate::dependencies::Ledger;
use crate::library::library_packages;
use crate::naming::source_is_writable;
use crate::node::{NodeId, Tree};
use crate::parser::TYPE_OBJECT;
use crate::rules_check::{Diagnostic, Severity};

pub const WARN_REQUIREMENT_LEDGER_EMPTY: &str = "WARN_REQUIREMENT_LEDGER_EMPTY";

const SUB_ENTITY: &str = "entity";

/// How many entities the project owns that store data: concrete `object.entity` root
/// children the project generates (`in_scope`), outside every shipped library's package,
/// with a writable `source.rdb` among their resolving children (inherited counts, ADR-0039).
pub fn writable_project_entities(
    tree: &Tree,
    root: NodeId,
    in_scope: impl Fn(&str) -> bool,
) -> usize {
    let libraries = library_packages();
    tree.children(root)
        .iter()
        .filter(|&&e| {
            let n = tree.node(e);
            n.type_name == TYPE_OBJECT
                && n.sub_type == SUB_ENTITY
                && !n.is_abstract
                && !libraries.contains(&tree.effective_package(e))
                && in_scope(&tree.resolution_key(e))
                && tree
                    .children(e)
                    .iter()
                    .any(|&c| source_is_writable(tree, c))
        })
        .count()
}

/// The absent-ledger advisory: `Some` (always `warn`, no path) when the setting is not
/// `off`, coverage is not measured (no requirement of the project's own) and at least one
/// writable project entity exists.
pub fn ledger_empty_diagnostic(
    tree: &Tree,
    root: NodeId,
    settings: &RulesSettings,
    ledger: &Ledger,
    in_scope: impl Fn(&str) -> bool,
) -> Option<Diagnostic> {
    if settings.requirements_missing == VerifyRequirementsMissing::Off || ledger.measure_coverage {
        return None;
    }
    let n = writable_project_entities(tree, root, in_scope);
    if n == 0 {
        return None;
    }
    let noun = if n == 1 { "entity" } else { "entities" };
    Some(Diagnostic {
        severity: Severity::Warn,
        code: WARN_REQUIREMENT_LEDGER_EMPTY,
        path: String::new(),
        message: format!(
            "{n} writable {noun} and no requirement of the project's own, so nothing records what the software is for. Declare a requirement.functional for each feature, or set \"verify\": {{ \"requirements\": {{ \"missing\": \"off\" }} }} in .metaobjects/config.json."
        ),
    })
}
