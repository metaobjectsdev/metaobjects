//! `group_members(tree, object, name)` — effective member names of a group on an object,
//! with ADR-0075 section 3 defaults.
//!
//! ADR-0039: every read is resolving (`Tree::children`, `Tree::attr`).

use std::collections::HashSet;

use serde_json::Value;

use crate::credential_rules::is_credential;
use crate::node::{NodeId, Tree};

pub const TYPE_GROUP: &str = "group";
pub const TYPE_MEMBER: &str = "member";
pub const GROUP_SUBTYPE_MEMBERS: &str = "members";
pub const MEMBER_SUBTYPE_FIELD: &str = "field";

pub const GROUP_NAME_CREATE: &str = "create";
pub const GROUP_NAME_UPDATE: &str = "update";
pub const GROUP_NAME_VIEW: &str = "view";
pub const GROUP_NAME_LIST: &str = "list";

const TYPE_FIELD: &str = "field";
const TYPE_IDENTITY: &str = "identity";
const TYPE_LAYOUT: &str = "layout";
const TYPE_ORIGIN: &str = "origin";
const IDENTITY_SUBTYPE_PRIMARY: &str = "primary";
const LAYOUT_SUBTYPE_DATA_GRID: &str = "dataGrid";

fn is_db_auto_default(tree: &Tree, field: NodeId) -> bool {
    if let Some(s) = tree.attr(field, "dbDefault").and_then(Value::as_str) {
        return s.eq_ignore_ascii_case("CURRENT_TIMESTAMP")
            || s.eq_ignore_ascii_case("NOW")
            || s.eq_ignore_ascii_case("NOW()");
    }
    if tree.node(field).sub_type == "enum" {
        return false;
    }
    let Some(s) = tree.attr(field, "default").and_then(Value::as_str) else {
        return false;
    };
    s.eq_ignore_ascii_case("CURRENT_TIMESTAMP")
        || s.eq_ignore_ascii_case("NOW")
        || s.eq_ignore_ascii_case("NOW()")
}

fn generated_primary_key_fields(tree: &Tree, object: NodeId) -> HashSet<String> {
    let mut out = HashSet::new();
    for &child in tree.children(object).iter() {
        let n = tree.node(child);
        if n.type_name != TYPE_IDENTITY || n.sub_type != IDENTITY_SUBTYPE_PRIMARY {
            continue;
        }
        let Some(generation) = tree.attr(child, "generation").and_then(Value::as_str) else {
            continue;
        };
        if generation.is_empty() || generation == "assigned" {
            continue;
        }
        if let Some(items) = tree.attr(child, "fields").and_then(Value::as_array) {
            for item in items {
                if let Some(name) = item.as_str() {
                    out.insert(name.to_string());
                }
            }
        }
    }
    out
}

fn is_server_set_for_create(tree: &Tree, field: NodeId, generated_pks: &HashSet<String>) -> bool {
    if tree.attr(field, "formExclude").and_then(Value::as_bool) == Some(true) {
        return true;
    }
    if is_credential(tree, field) {
        return true;
    }
    if tree.attr(field, "mutability").and_then(Value::as_str) == Some("readOnly") {
        return true;
    }
    if tree
        .attr(field, "autoSet")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty())
    {
        return true;
    }
    if tree
        .children(field)
        .iter()
        .any(|&c| tree.node(c).type_name == TYPE_ORIGIN)
    {
        return true;
    }
    if generated_pks.contains(&tree.node(field).name) {
        return true;
    }
    is_db_auto_default(tree, field)
}

fn effective_fields(tree: &Tree, object: NodeId) -> Vec<NodeId> {
    tree.children(object)
        .iter()
        .copied()
        .filter(|&c| tree.node(c).type_name == TYPE_FIELD)
        .collect()
}

fn effective_group(tree: &Tree, object: NodeId, name: &str) -> Option<NodeId> {
    tree.children(object).iter().copied().find(|&c| {
        let n = tree.node(c);
        n.type_name == TYPE_GROUP && n.sub_type == GROUP_SUBTYPE_MEMBERS && n.name == name
    })
}

fn data_grid_columns(tree: &Tree, object: NodeId) -> Option<Vec<String>> {
    let grids: Vec<NodeId> = tree
        .children(object)
        .iter()
        .copied()
        .filter(|&c| {
            let n = tree.node(c);
            n.type_name == TYPE_LAYOUT && n.sub_type == LAYOUT_SUBTYPE_DATA_GRID
        })
        .collect();
    let ordered = grids
        .iter()
        .copied()
        .filter(|&g| tree.node(g).name == GROUP_NAME_LIST)
        .chain(
            grids
                .iter()
                .copied()
                .filter(|&g| tree.node(g).name != GROUP_NAME_LIST),
        );
    for grid in ordered {
        if let Some(items) = tree.attr(grid, "columns").and_then(Value::as_array)
            && !items.is_empty()
        {
            return Some(
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect(),
            );
        }
    }
    None
}

/// Return the ordered field names of group `name` on `object`, applying ADR-0075 defaults
/// when no effective `group.members` with that name is declared or inherited.
pub fn group_members(tree: &Tree, object: NodeId, name: &str) -> Vec<String> {
    if let Some(group) = effective_group(tree, object, name) {
        return tree
            .children(group)
            .iter()
            .copied()
            .filter(|&c| {
                let n = tree.node(c);
                n.type_name == TYPE_MEMBER && n.sub_type == MEMBER_SUBTYPE_FIELD
            })
            .map(|c| tree.node(c).name.clone())
            .collect();
    }
    match name {
        GROUP_NAME_UPDATE => group_members(tree, object, GROUP_NAME_CREATE),
        GROUP_NAME_CREATE => {
            let generated_pks = generated_primary_key_fields(tree, object);
            effective_fields(tree, object)
                .into_iter()
                .filter(|&f| !is_server_set_for_create(tree, f, &generated_pks))
                .map(|f| tree.node(f).name.clone())
                .collect()
        }
        GROUP_NAME_VIEW => effective_fields(tree, object)
            .into_iter()
            .map(|f| tree.node(f).name.clone())
            .collect(),
        GROUP_NAME_LIST => data_grid_columns(tree, object).unwrap_or_else(|| {
            effective_fields(tree, object)
                .into_iter()
                .map(|f| tree.node(f).name.clone())
                .collect()
        }),
        _ => Vec::new(),
    }
}
