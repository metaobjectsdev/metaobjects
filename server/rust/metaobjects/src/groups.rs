//! `group_views(tree, object, name)` — effective view entries of a group on an object,
//! with ADR-0075 section 3.3 defaults.
//!
//! ADR-0039: every read is resolving (`Tree::children`, `Tree::attr`).

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::credential_rules::is_credential;
use crate::node::{NodeId, Tree};

pub const TYPE_GROUP: &str = "group";
pub const GROUP_SUBTYPE_VIEWS: &str = "views";
pub const GROUP_ATTR_VIEWS: &str = "views";

pub const GROUP_NAME_LIST: &str = "list";
pub const GROUP_NAME_VIEW: &str = "view";
pub const GROUP_NAME_CREATE: &str = "create";
pub const GROUP_NAME_UPDATE: &str = "update";
pub const GROUP_NAME_CHOICE: &str = "choice";

const TYPE_FIELD: &str = "field";
const TYPE_IDENTITY: &str = "identity";
const TYPE_LAYOUT: &str = "layout";
const TYPE_ORIGIN: &str = "origin";
const TYPE_VALIDATOR: &str = "validator";
const TYPE_VIEW: &str = "view";
const FIELD_SUBTYPE_STRING: &str = "string";
const VALIDATOR_SUBTYPE_REQUIRED: &str = "required";
const IDENTITY_SUBTYPE_PRIMARY: &str = "primary";
const LAYOUT_SUBTYPE_DATA_GRID: &str = "dataGrid";

/// One resolved entry of a view group (`group_views(tree, object, name)`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupViewEntry {
    pub text: String,
    pub field: Option<NodeId>,
    pub view: Option<NodeId>,
}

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

fn primary_key_field_names(tree: &Tree, object: NodeId) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for &child in tree.children(object).iter() {
        let n = tree.node(child);
        if n.type_name != TYPE_IDENTITY || n.sub_type != IDENTITY_SUBTYPE_PRIMARY {
            continue;
        }
        if let Some(items) = tree.attr(child, "fields").and_then(Value::as_array) {
            for item in items {
                if let Some(name) = item.as_str()
                    && seen.insert(name.to_string())
                {
                    out.push(name.to_string());
                }
            }
        }
    }
    out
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

fn is_settable(
    tree: &Tree,
    field: NodeId,
    generated_pks: &HashSet<String>,
    is_update: bool,
) -> bool {
    if tree.attr(field, "formExclude").and_then(Value::as_bool) == Some(true) {
        return false;
    }
    if is_credential(tree, field) {
        return false;
    }
    match tree.attr(field, "mutability").and_then(Value::as_str) {
        Some("readOnly") => return false,
        Some("writeOnce") if is_update => return false,
        _ => {}
    }
    if tree
        .attr(field, "autoSet")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty())
    {
        return false;
    }
    if tree
        .children(field)
        .iter()
        .any(|&c| tree.node(c).type_name == TYPE_ORIGIN)
    {
        return false;
    }
    if generated_pks.contains(&tree.node(field).name) {
        return false;
    }
    !is_db_auto_default(tree, field)
}

fn is_field_required(tree: &Tree, field: NodeId) -> bool {
    if tree.attr(field, "required").and_then(Value::as_bool) == Some(true) {
        return true;
    }
    tree.children(field).iter().any(|&c| {
        let n = tree.node(c);
        n.type_name == TYPE_VALIDATOR && n.sub_type == VALIDATOR_SUBTYPE_REQUIRED
    })
}

fn is_text_field_for_choice(tree: &Tree, field: NodeId) -> bool {
    let n = tree.node(field);
    n.sub_type == FIELD_SUBTYPE_STRING && !n.is_array && !is_credential(tree, field)
}

fn effective_fields(tree: &Tree, object: NodeId) -> Vec<NodeId> {
    tree.children(object)
        .iter()
        .copied()
        .filter(|&c| tree.node(c).type_name == TYPE_FIELD)
        .collect()
}

fn default_view_for_field(tree: &Tree, field: NodeId) -> Option<NodeId> {
    tree.children(field)
        .iter()
        .copied()
        .find(|&c| tree.node(c).type_name == TYPE_VIEW)
}

fn field_default_entry(tree: &Tree, field: NodeId) -> GroupViewEntry {
    GroupViewEntry {
        text: tree.node(field).name.clone(),
        field: Some(field),
        view: default_view_for_field(tree, field),
    }
}

fn resolve_entry(tree: &Tree, field_map: &HashMap<String, NodeId>, text: &str) -> GroupViewEntry {
    if let Some(dot_idx) = text.find('.') {
        let field_name = &text[..dot_idx];
        let view_name = &text[dot_idx + 1..];
        if field_name.is_empty() || view_name.is_empty() || view_name.contains('.') {
            return GroupViewEntry {
                text: text.to_string(),
                field: None,
                view: None,
            };
        }
        let Some(&field) = field_map.get(field_name) else {
            return GroupViewEntry {
                text: text.to_string(),
                field: None,
                view: None,
            };
        };
        let view = tree.children(field).iter().copied().find(|&c| {
            let n = tree.node(c);
            n.type_name == TYPE_VIEW && n.name == view_name
        });
        return GroupViewEntry {
            text: text.to_string(),
            field: Some(field),
            view,
        };
    }
    let field = field_map.get(text).copied();
    let view = field.and_then(|f| default_view_for_field(tree, f));
    GroupViewEntry {
        text: text.to_string(),
        field,
        view,
    }
}

fn effective_group(tree: &Tree, object: NodeId, name: &str) -> Option<NodeId> {
    tree.children(object).iter().copied().find(|&c| {
        let n = tree.node(c);
        n.type_name == TYPE_GROUP && n.sub_type == GROUP_SUBTYPE_VIEWS && n.name == name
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

/// Return the ordered view entries of group `name` on `object`, applying ADR-0075 defaults
/// when no effective `group.views` with that name is declared or inherited.
pub fn group_views(tree: &Tree, object: NodeId, name: &str) -> Vec<GroupViewEntry> {
    let fields = effective_fields(tree, object);
    let field_map: HashMap<String, NodeId> = fields
        .iter()
        .map(|&f| (tree.node(f).name.clone(), f))
        .collect();

    if let Some(group) = effective_group(tree, object, name) {
        let Some(items) = tree.attr(group, GROUP_ATTR_VIEWS).and_then(Value::as_array) else {
            return Vec::new();
        };
        return items
            .iter()
            .filter_map(Value::as_str)
            .map(|entry| resolve_entry(tree, &field_map, entry))
            .collect();
    }

    match name {
        GROUP_NAME_LIST => {
            if let Some(cols) = data_grid_columns(tree, object) {
                cols.iter()
                    .map(|col| resolve_entry(tree, &field_map, col))
                    .collect()
            } else {
                fields
                    .into_iter()
                    .map(|f| field_default_entry(tree, f))
                    .collect()
            }
        }
        GROUP_NAME_VIEW => fields
            .into_iter()
            .map(|f| field_default_entry(tree, f))
            .collect(),
        GROUP_NAME_CREATE => {
            let generated_pks = generated_primary_key_fields(tree, object);
            fields
                .into_iter()
                .filter(|&f| is_settable(tree, f, &generated_pks, false))
                .map(|f| field_default_entry(tree, f))
                .collect()
        }
        GROUP_NAME_UPDATE => {
            let generated_pks = generated_primary_key_fields(tree, object);
            fields
                .into_iter()
                .filter(|&f| is_settable(tree, f, &generated_pks, true))
                .map(|f| field_default_entry(tree, f))
                .collect()
        }
        GROUP_NAME_CHOICE => {
            if let Some(&req_text) = fields
                .iter()
                .find(|&&f| is_text_field_for_choice(tree, f) && is_field_required(tree, f))
            {
                return vec![field_default_entry(tree, req_text)];
            }
            if let Some(&first_text) = fields.iter().find(|&&f| is_text_field_for_choice(tree, f)) {
                return vec![field_default_entry(tree, first_text)];
            }
            let mut pk_entries = Vec::new();
            for pk_name in primary_key_field_names(tree, object) {
                if let Some(&f) = field_map.get(&pk_name) {
                    pk_entries.push(field_default_entry(tree, f));
                }
            }
            pk_entries
        }
        _ => Vec::new(),
    }
}
