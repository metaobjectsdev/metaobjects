//! Which entity's table an extending entity stores its rows in.
//!
//! An entity that extends a stored entity and adds only a read-only source has no table of
//! its own: its rows are the base's rows, read through one more view. Repeating the base's
//! `source.rdb` says the same thing. Both spellings are one table with two objects on it,
//! which is not the same as two unrelated objects that resolve to one name.

use std::collections::HashSet;

use serde_json::Value;

use crate::naming::{
    NamingCtx, ROLE_PRIMARY, is_abstract, primary_rdb_source, source_address_key,
    source_is_writable, source_role,
};
use crate::node::{NodeId, Tree};
use crate::parser::TYPE_OBJECT;

const OBJECT_ENTITY: &str = "entity";
const TYPE_FIELD: &str = "field";
const TYPE_IDENTITY: &str = "identity";
const TYPE_INDEX: &str = "index";
const TYPE_ORIGIN: &str = "origin";
const TYPE_VALIDATOR: &str = "validator";
const SUBTYPE_REFERENCE: &str = "reference";
const ATTR_DISCRIMINATOR: &str = "discriminator";
const ATTR_ENFORCE: &str = "enforce";

/// The entity whose table `obj` shares through `extends`, or `None` when `obj` owns its
/// table, has none, or is part of a single-table hierarchy (whose base owns the table by its
/// own rules). For a chain of extensions it is the entity at the top, the one that owns the
/// table.
///
/// An extension that declares something the base's table would have to store (a field that is
/// not derived, a key, an index, an enforced reference, a validator), new or redeclared, does
/// not share it: the table belongs to the base, so the declaration belongs there too.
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
    adds_nothing_stored(tree, obj, owner).then_some(owner)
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

fn adds_nothing_stored(tree: &Tree, obj: NodeId, base: NodeId) -> bool {
    // Only the inherited node itself is already stored: a redeclaration may shape the column
    // or constraint differently.
    let inherited: HashSet<NodeId> = tree.children(base).iter().copied().collect();
    tree.children(obj)
        .iter()
        .copied()
        .filter(|&c| is_stored(tree, c))
        .all(|c| inherited.contains(&c))
}

fn is_derived(tree: &Tree, field: NodeId) -> bool {
    tree.children(field)
        .iter()
        .any(|&c| tree.node(c).type_name == TYPE_ORIGIN)
}

/// A node the table carries as a column, a key, an index, a foreign key or a check.
fn is_stored(tree: &Tree, id: NodeId) -> bool {
    let n = tree.node(id);
    match n.type_name.as_str() {
        TYPE_FIELD => !is_derived(tree, id),
        TYPE_INDEX | TYPE_VALIDATOR => true,
        TYPE_IDENTITY => {
            !(n.sub_type == SUBTYPE_REFERENCE
                && tree.attr(id, ATTR_ENFORCE) == Some(&Value::Bool(false)))
        }
        _ => false,
    }
}
