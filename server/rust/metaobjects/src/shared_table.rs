//! Which entity's table an extending entity stores its rows in.
//!
//! An entity that extends a stored entity and adds only a read-only source has no table of
//! its own: its rows are the base's rows, read through one more view. Repeating the base's
//! `source.rdb` says the same thing. Both spellings are one table with two objects on it,
//! which is not the same as two unrelated objects that resolve to one name.

use std::collections::HashSet;

use serde_json::Value;

use crate::naming::{
    NamingCtx, ROLE_PRIMARY, is_abstract, primary_rdb_source, resolve_column_name,
    source_address_key, source_is_writable, source_role,
};
use crate::node::{NodeId, Tree};
use crate::parser::TYPE_OBJECT;

const OBJECT_ENTITY: &str = "entity";
const TYPE_FIELD: &str = "field";
const TYPE_IDENTITY: &str = "identity";
const TYPE_INDEX: &str = "index";
const TYPE_ORIGIN: &str = "origin";
const SUBTYPE_REFERENCE: &str = "reference";
const ATTR_DISCRIMINATOR: &str = "discriminator";
const ATTR_ENFORCE: &str = "enforce";
const ATTR_FIELDS: &str = "fields";

/// The entity whose table `obj` shares through `extends`, or `None` when `obj` owns its
/// table, has none, or is part of a single-table hierarchy (whose base owns the table by its
/// own rules). For a chain of extensions it is the entity at the top, the one that owns the
/// table.
///
/// An extension that adds something the base's table would have to store (a field that is not
/// derived, an index, an enforced reference) does not share it: the table belongs to the
/// base, so the addition belongs there too.
pub fn shared_table_base(tree: &Tree, obj: NodeId, ctx: &NamingCtx<'_>) -> Option<NodeId> {
    if !is_stored_entity_candidate(tree, obj) {
        return None;
    }
    // Only an entity extending a concrete entity can share; check before reading any source.
    let mut bases = Vec::new();
    let mut seen = vec![obj];
    let mut cur = tree.node(obj).super_node;
    while let Some(a) = cur.filter(|a| !seen.contains(a)) {
        seen.push(a);
        if is_stored_entity_candidate(tree, a) {
            bases.push(a);
        }
        cur = tree.node(a).super_node;
    }
    if bases.is_empty() || tree.attr(obj, ATTR_DISCRIMINATOR).is_some() {
        return None;
    }
    let address = table_address(tree, obj, ctx)?;
    let owner = bases
        .into_iter()
        .rfind(|&b| table_address(tree, b, ctx).as_ref() == Some(&address))?;
    adds_nothing_stored(tree, obj, owner, ctx).then_some(owner)
}

fn is_stored_entity_candidate(tree: &Tree, id: NodeId) -> bool {
    let n = tree.node(id);
    n.type_name == TYPE_OBJECT && n.sub_type == OBJECT_ENTITY && !is_abstract(tree, id)
}

fn table_address(tree: &Tree, obj: NodeId, ctx: &NamingCtx<'_>) -> Option<String> {
    // ADR-0039: resolving. The table may be the inherited one.
    if !tree
        .children(obj)
        .iter()
        .any(|&c| source_is_writable(tree, c) && source_role(tree, c) == ROLE_PRIMARY)
    {
        return None;
    }
    let source = primary_rdb_source(tree, obj, ctx).ok().flatten()?;
    source_address_key(tree, source, ctx).ok()
}

fn adds_nothing_stored(tree: &Tree, obj: NodeId, base: NodeId, ctx: &NamingCtx<'_>) -> bool {
    // By name and column: a field moved to another column is not stored in the base's table.
    let columns = |o: NodeId| -> HashSet<String> {
        tree.children(o)
            .iter()
            .copied()
            .filter(|&f| tree.node(f).type_name == TYPE_FIELD && !is_derived(tree, f))
            .map(|f| {
                let name = &tree.node(f).name;
                let column = resolve_column_name(tree, f, ctx).unwrap_or_else(|_| name.clone());
                format!("{name}|{column}")
            })
            .collect()
    };
    let constraints = |o: NodeId| -> HashSet<String> {
        tree.children(o)
            .iter()
            .copied()
            .filter(|&c| is_constraint(tree, c))
            .map(|c| constraint_key(tree, c))
            .collect()
    };
    columns(obj).is_subset(&columns(base)) && constraints(obj).is_subset(&constraints(base))
}

fn is_derived(tree: &Tree, field: NodeId) -> bool {
    tree.children(field)
        .iter()
        .any(|&c| tree.node(c).type_name == TYPE_ORIGIN)
}

/// A node the table carries as a key, an index or a foreign key.
fn is_constraint(tree: &Tree, id: NodeId) -> bool {
    let n = tree.node(id);
    n.type_name == TYPE_INDEX
        || (n.type_name == TYPE_IDENTITY
            && !(n.sub_type == SUBTYPE_REFERENCE
                && tree.attr(id, ATTR_ENFORCE) == Some(&Value::Bool(false))))
}

fn constraint_key(tree: &Tree, id: NodeId) -> String {
    let n = tree.node(id);
    let fields = match tree.attr(id, ATTR_FIELDS) {
        Some(Value::Array(items)) => items.iter().map(crate::json::js_display).collect(),
        Some(v) => vec![crate::json::js_display(v)],
        None => vec![String::new()],
    };
    format!("{}|{}|{}", n.type_name, n.sub_type, fields.join("|"))
}
