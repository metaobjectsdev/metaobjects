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
    source_is_read_only, source_is_writable, source_role,
};
use crate::node::{NodeId, Tree};
use crate::parser::TYPE_OBJECT;

const OBJECT_ENTITY: &str = "entity";
const TYPE_FIELD: &str = "field";
const TYPE_IDENTITY: &str = "identity";
const TYPE_INDEX: &str = "index";
const TYPE_ORIGIN: &str = "origin";
const TYPE_RELATIONSHIP: &str = "relationship";
const TYPE_VALIDATOR: &str = "validator";
const SUBTYPE_REFERENCE: &str = "reference";
const ATTR_DISCRIMINATOR: &str = "discriminator";
const ATTR_ENFORCE: &str = "enforce";
const ATTR_ON_DELETE: &str = "onDelete";
const ATTR_ON_UPDATE: &str = "onUpdate";

/// The attributes that shape a column, a key, an index, a foreign key or a check. A redeclared
/// node may differ from the base's in any other attribute and still be the base's column. Every
/// port holds the same list (`fixtures/shared-table-conformance/`).
const STORAGE_ATTRS: &[&str] = &[
    "column",
    "dbColumnType",
    "dbDefault",
    "db.indexed",
    "flattenedColumnPrefix",
    "default",
    "required",
    "maxLength",
    "precision",
    "scale",
    "storage",
    "objectRef",
    "valueType",
    "values",
    "intValueMap",
    "stringValueMap",
    "localTime",
    "lenient",
    "unique",
    "autoSet",
    "fields",
    "constraintName",
    "expr",
    "where",
    "orders",
    "using",
    "generation",
    "sequenceName",
    "sequenceStart",
    "references",
    ATTR_ENFORCE,
    ATTR_ON_DELETE,
    ATTR_ON_UPDATE,
    "dbCheck",
    "min",
    "max",
    "pattern",
    "left",
    "op",
    "right",
    "field",
    "when",
    "equals",
    "condition",
];

/// The entity whose table `obj` shares through `extends`, or `None` when `obj` owns its
/// table, has none, or is part of a single-table hierarchy (whose base owns the table by its
/// own rules). For a chain of extensions it is the entity at the top, the one that owns the
/// table.
///
/// The extension must declare a read-only source of its own, and must store nothing the base's
/// table does not. It may redeclare an inherited field or constraint whose column or constraint
/// stays the base's, for example to give it a view.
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
    // ADR-0039 own read: the question is whether THIS entity declares a view. An inherited one
    // reads the base's rows as the base, so the two would be one object under two names.
    if !tree
        .own_children(obj)
        .iter()
        .any(|&c| source_is_read_only(tree, c))
    {
        return None;
    }
    let address = table_address(tree, obj, ctx)?;
    let owner = bases
        .into_iter()
        .rfind(|&b| table_address(tree, b, ctx).as_ref() == Some(&address))?;
    stores_nothing_else(tree, obj, owner).then_some(owner)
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

fn stores_nothing_else(tree: &Tree, obj: NodeId, base: NodeId) -> bool {
    // ADR-0039: resolving. An inherited node is the base's own and differs in nothing.
    let base_nodes = tree.children(base);
    let inherited: HashSet<NodeId> = base_nodes.iter().copied().collect();
    tree.children(obj)
        .iter()
        .all(|&c| inherited.contains(&c) || is_stored_by(tree, c, &base_nodes))
}

fn is_stored_by(tree: &Tree, id: NodeId, base_nodes: &[NodeId]) -> bool {
    let n = tree.node(id);
    let mut same = base_nodes
        .iter()
        .copied()
        .filter(|&b| tree.node(b).type_name == n.type_name);
    if n.type_name == TYPE_VALIDATOR {
        // A validator may be unnamed, so it is matched by what it checks.
        return same.any(|b| stores_the_same(tree, id, b));
    }
    let Some(counterpart) = same.find(|&b| tree.node(b).name == n.name) else {
        return !is_stored(tree, id);
    };
    // A redeclared relationship always counts: its subtype alone decides a default delete action.
    if n.type_name != TYPE_RELATIONSHIP && !is_stored(tree, id) && !is_stored(tree, counterpart) {
        return true;
    }
    stores_the_same(tree, id, counterpart)
        && tree.resolved_is_array(id) == tree.resolved_is_array(counterpart)
        && is_derived(tree, id) == is_derived(tree, counterpart)
        && same_validators(tree, id, counterpart)
}

fn is_derived(tree: &Tree, node: NodeId) -> bool {
    tree.children(node)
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
        // Navigation only, unless it sets the foreign key's action.
        TYPE_RELATIONSHIP => {
            tree.attr(id, ATTR_ON_DELETE).is_some() || tree.attr(id, ATTR_ON_UPDATE).is_some()
        }
        _ => false,
    }
}

fn stores_the_same(tree: &Tree, a: NodeId, b: NodeId) -> bool {
    tree.node(a).sub_type == tree.node(b).sub_type
        && STORAGE_ATTRS
            .iter()
            .all(|name| tree.attr(a, name) == tree.attr(b, name))
}

fn same_validators(tree: &Tree, a: NodeId, b: NodeId) -> bool {
    let validators = |id: NodeId| -> Vec<NodeId> {
        tree.children(id)
            .iter()
            .copied()
            .filter(|&c| tree.node(c).type_name == TYPE_VALIDATOR)
            .collect()
    };
    let (xs, ys) = (validators(a), validators(b));
    xs.iter()
        .all(|&x| ys.iter().any(|&y| stores_the_same(tree, x, y)))
        && ys
            .iter()
            .all(|&y| xs.iter().any(|&x| stores_the_same(tree, x, y)))
}
