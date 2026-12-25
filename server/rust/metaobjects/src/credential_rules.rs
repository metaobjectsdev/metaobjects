//! Core model rule — `WARN_CREDENTIAL_BY_VIEW`: advises when a field declares
//! `view.password` without an effective `@secret: true`.
//!
//! Registered under `metaobjects-core-types` so `cargo meta verify` runs it through the
//! model-rules gate. Mirrors TypeScript's `core/field/credential-by-view-rule.ts`.

use std::sync::Arc;

use serde_json::Value;

use crate::model_rules::{ModelRule, ModelRuleContext, ModelRuleFinding, ModelView};
use crate::node::{NodeId, Tree};
use crate::rules_check::Severity;

/// A field declares `view.password` without `@secret: true`.
pub const WARN_CREDENTIAL_BY_VIEW: &str = "WARN_CREDENTIAL_BY_VIEW";

/// The rule id registered under `metaobjects-core-types`.
pub const CREDENTIAL_BY_VIEW_RULE_ID: &str = "credential-by-view";

const TYPE_FIELD: &str = "field";
const TYPE_OBJECT: &str = "object";
const TYPE_VIEW: &str = "view";
const OBJECT_SUBTYPE_VALUE: &str = "value";
const VIEW_SUBTYPE_PASSWORD: &str = "password";
const FIELD_ATTR_SECRET: &str = "secret";

/// Whether `field` carries an effective `@secret: true` (ADR-0039: resolving).
pub fn is_secret(tree: &Tree, field: NodeId) -> bool {
    tree.attr(field, FIELD_ATTR_SECRET).and_then(Value::as_bool) == Some(true)
}

/// Whether `field` is a credential: it carries `@secret: true` or has a `view.password`,
/// declared or inherited. The one definition, shared by the loader and every generator.
pub fn is_credential(tree: &Tree, field: NodeId) -> bool {
    is_secret(tree, field)
        || tree.children(field).iter().any(|&c| {
            let n = tree.node(c);
            n.type_name == TYPE_VIEW && n.sub_type == VIEW_SUBTYPE_PASSWORD
        })
}

fn package_of_key(key: &str) -> &str {
    match key.rfind("::") {
        Some(i) => &key[..i],
        None => "",
    }
}

fn is_own_top_level(model: &ModelView<'_>, top: NodeId) -> bool {
    let key = model.tree.resolution_key(top);
    !model.imported_packages.contains(package_of_key(&key)) && !model.reference_nodes.contains(&key)
}

fn owns_password_view(model: &ModelView<'_>, field: NodeId) -> bool {
    // ADR-0039 sanctioned own: report the declaration once, on the field that declares
    // `view.password`, rather than repeating it on every extending field or subtype.
    model.tree.own_children(field).iter().any(|&c| {
        let n = model.tree.node(c);
        n.type_name == TYPE_VIEW && n.sub_type == VIEW_SUBTYPE_PASSWORD
    })
}

/// A value object goes into an answer whole, so a form view there hides nothing.
fn check_value_member(
    model: &ModelView<'_>,
    value: NodeId,
    field: NodeId,
    out: &mut Vec<ModelRuleFinding>,
) {
    // ADR-0039: both reads resolve — an inherited view or mark counts for the member that is sent.
    let secret = model.tree.attr(field, FIELD_ATTR_SECRET);
    if secret.and_then(Value::as_bool) == Some(true)
        || !model.tree.children(field).iter().any(|&c| {
            let n = model.tree.node(c);
            n.type_name == TYPE_VIEW && n.sub_type == VIEW_SUBTYPE_PASSWORD
        })
    {
        return;
    }
    let (name, object) = (&model.tree.node(field).name, &model.tree.node(value).name);
    out.push(ModelRuleFinding::at_node(
        Severity::Warn,
        WARN_CREDENTIAL_BY_VIEW,
        field,
        format!(
            "field \"{name}\" of value object \"{object}\" uses view.password, but its value IS sent: a value object goes into an answer whole, and view.password only masks the form input. Move the secret to the entity, as a field of its own, and mark it @secret: true."
        ),
    ));
}

fn check_field(model: &ModelView<'_>, field: NodeId, out: &mut Vec<ModelRuleFinding>) {
    if !owns_password_view(model, field) {
        return;
    }
    // ADR-0039: resolving — `@secret: true` inherited via `extends` satisfies the check.
    if model
        .tree
        .attr(field, FIELD_ATTR_SECRET)
        .and_then(Value::as_bool)
        == Some(true)
    {
        return;
    }
    let name = &model.tree.node(field).name;
    out.push(ModelRuleFinding::at_node(
        Severity::Warn,
        WARN_CREDENTIAL_BY_VIEW,
        field,
        format!(
            "field \"{name}\" uses view.password without @secret: true. Marking a credential through a UI view is deprecated and will stop hiding the field at the next major; add @secret: true (or run `meta upgrade --apply`)."
        ),
    ));
}

struct CredentialByViewRule;

impl ModelRule for CredentialByViewRule {
    fn id(&self) -> &str {
        CREDENTIAL_BY_VIEW_RULE_ID
    }

    fn check(
        &self,
        model: &ModelView<'_>,
        _context: &ModelRuleContext,
    ) -> Result<Vec<ModelRuleFinding>, String> {
        let mut out = Vec::new();
        // ADR-0039 sanctioned own: the root has no super chain, and an object's own children are
        // its declared fields (so an inherited field is reported once on its declaring base).
        for &top in model.tree.own_children(model.root) {
            if !is_own_top_level(model, top) {
                continue;
            }
            let kind = model.tree.node(top).type_name.as_str();
            if kind == TYPE_FIELD {
                check_field(model, top, &mut out);
            } else if kind == TYPE_OBJECT {
                let value = model.tree.node(top).sub_type == OBJECT_SUBTYPE_VALUE;
                for &child in model.tree.own_children(top) {
                    if model.tree.node(child).type_name != TYPE_FIELD {
                        continue;
                    }
                    if value {
                        check_value_member(model, top, child, &mut out);
                    } else {
                        check_field(model, child, &mut out);
                    }
                }
            }
        }
        Ok(out)
    }
}

/// The core `credential-by-view` model rule.
pub fn credential_by_view_rule() -> Arc<dyn ModelRule> {
    Arc::new(CredentialByViewRule)
}
