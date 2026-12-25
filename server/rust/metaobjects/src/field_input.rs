//! Which fields take caller input on create and on update?
//!
//! One rule across all six languages (`fixtures/field-input-conformance/`): a field takes input
//! only when the request accepts it. Mirrors TypeScript's `core/field/takes-input.ts`.

use serde_json::Value;

use crate::node::{NodeId, Tree};

const TYPE_OBJECT: &str = "object";
const TYPE_IDENTITY: &str = "identity";
const TYPE_ORIGIN: &str = "origin";
const SUB_PROJECTION: &str = "projection";
const SUB_PRIMARY: &str = "primary";
const A_AUTO_SET: &str = "autoSet";
const A_MUTABILITY: &str = "mutability";
const A_FIELDS: &str = "fields";
const A_GENERATION: &str = "generation";

/// Which write request a caller is building input for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputMode {
    Create,
    Update,
}

/// True when `field` takes caller input in `mode`, using `field`'s parent as its owning object.
pub fn takes_input(tree: &Tree, field: NodeId, mode: InputMode) -> bool {
    takes_input_on(tree, tree.node(field).parent, field, mode)
}

/// True when `field` takes caller input in `mode` in the context of `owner` (pass `Some(obj)`
/// when checking an inherited field on a subtype that may declare its own `identity.primary`
/// or projection kind).
pub fn takes_input_on(tree: &Tree, owner: Option<NodeId>, field: NodeId, mode: InputMode) -> bool {
    if let Some(host) = owner {
        let hn = tree.node(host);
        if hn.type_name == TYPE_OBJECT && hn.sub_type == SUB_PROJECTION {
            return false;
        }
    }

    // ADR-0039 own (category 4): origin.* never inherits (ADR-0029).
    if tree
        .own_children(field)
        .iter()
        .any(|&c| tree.node(c).type_name == TYPE_ORIGIN)
    {
        return false;
    }

    // ADR-0039: resolving — @autoSet and @mutability inherit through extends.
    if matches!(
        tree.attr(field, A_AUTO_SET).and_then(Value::as_str),
        Some("onCreate" | "onUpdate")
    ) {
        return false;
    }

    match tree.attr(field, A_MUTABILITY).and_then(Value::as_str) {
        Some("readOnly") => return false,
        Some("writeOnce") if mode == InputMode::Update => return false,
        _ => {}
    }

    if let Some(host) = owner
        && tree.node(host).type_name == TYPE_OBJECT
    {
        let fname = tree.node(field).name.as_str();
        let primary = tree.children(host).iter().copied().find(|&c| {
            let n = tree.node(c);
            n.type_name == TYPE_IDENTITY && n.sub_type == SUB_PRIMARY
        });
        if let Some(pk) = primary
            && identity_contains_field(tree, pk, fname)
        {
            let generation = tree.attr(pk, A_GENERATION).and_then(Value::as_str);
            if matches!(generation, Some("increment" | "uuid")) {
                return false;
            }
            // An assigned primary key is supplied on create only; the URL names the row on update.
            if mode == InputMode::Update {
                return false;
            }
        }
    }

    true
}

fn identity_contains_field(tree: &Tree, identity: NodeId, name: &str) -> bool {
    match tree.attr(identity, A_FIELDS) {
        Some(Value::String(s)) => s == name,
        Some(Value::Array(items)) => items.iter().any(|v| v.as_str() == Some(name)),
        _ => false,
    }
}
