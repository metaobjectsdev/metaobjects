//! `group_views(tree, object, name)` — flat effective view entries of a group on an object,
//! opening nested sections in place, with ADR-0075 section 3.3 defaults.
//!
//! ADR-0039: every read is resolving (`Tree::children`, `Tree::attr`).

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::credential_rules::is_credential;
use crate::field_input::InputMode;
use crate::group_entry_resolver::{
    ObjectGroupEntryScope, ResolvedExtendedEntry, build_scope,
    resolve_relation_section_action_target, root_of,
};
use crate::node::{NodeId, Tree};
use crate::report_shape::report_shape;
use crate::validate::Env;
use crate::validate::util::ObjectIndex;

pub const TYPE_GROUP: &str = "group";
pub const GROUP_SUBTYPE_VIEWS: &str = "views";
pub const GROUP_ATTR_VIEWS: &str = "views";
pub const ACTION_ATTR_CONFIRM: &str = "confirm";

pub const GROUP_NAME_LIST: &str = "list";
pub const GROUP_NAME_VIEW: &str = "view";
pub const GROUP_NAME_CREATE: &str = "create";
pub const GROUP_NAME_UPDATE: &str = "update";
pub const GROUP_NAME_CHOICE: &str = "choice";

pub const BUILT_IN_GROUP_ACTIONS: &[&str] = &[GROUP_NAME_CREATE, GROUP_NAME_UPDATE, "delete"];

const TYPE_FIELD: &str = "field";
const TYPE_IDENTITY: &str = "identity";
const TYPE_LAYOUT: &str = "layout";
const TYPE_ORIGIN: &str = "origin";
const TYPE_VALIDATOR: &str = "validator";
const TYPE_VIEW: &str = "view";
const FIELD_SUBTYPE_STRING: &str = "string";
const OBJECT_SUBTYPE_PROJECTION: &str = "projection";
const OBJECT_SUBTYPE_REPORT: &str = "report";
const VALIDATOR_SUBTYPE_REQUIRED: &str = "required";
const IDENTITY_SUBTYPE_PRIMARY: &str = "primary";
const LAYOUT_SUBTYPE_DATA_GRID: &str = "dataGrid";

/// What kind of target a flattened entry of `group_views` resolved to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GroupViewEntryKind {
    Field,
    Relationship,
    RelationshipGroup,
    Action,
    Unresolved,
}

/// Which kind of action a `GroupViewEntryKind::Action` entry resolved to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GroupViewActionKind {
    Builtin,
    Transition,
    Command,
}

/// One resolved entry of a view group (`group_views(tree, object, name)`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupViewEntry {
    pub text: String,
    pub kind: GroupViewEntryKind,
    pub field: Option<NodeId>,
    pub view: Option<NodeId>,
    pub relationship: Option<NodeId>,
    pub target_group: Option<NodeId>,
    pub action: Option<NodeId>,
    pub action_kind: Option<GroupViewActionKind>,
    pub section: Option<NodeId>,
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

fn make_field_entry(
    text: String,
    field: Option<NodeId>,
    view: Option<NodeId>,
    section: Option<NodeId>,
) -> GroupViewEntry {
    GroupViewEntry {
        text,
        kind: GroupViewEntryKind::Field,
        field,
        view,
        relationship: None,
        target_group: None,
        action: None,
        action_kind: None,
        section,
    }
}

fn make_unresolved_entry(text: String, section: Option<NodeId>) -> GroupViewEntry {
    GroupViewEntry {
        text,
        kind: GroupViewEntryKind::Unresolved,
        field: None,
        view: None,
        relationship: None,
        target_group: None,
        action: None,
        action_kind: None,
        section,
    }
}

fn field_default_entry(tree: &Tree, field: NodeId) -> GroupViewEntry {
    make_field_entry(
        tree.node(field).name.clone(),
        Some(field),
        default_view_for_field(tree, field),
        None,
    )
}

fn report_field_names(
    tree: &Tree,
    objects: &ObjectIndex,
    object: NodeId,
) -> Option<HashSet<String>> {
    if tree.node(object).sub_type != OBJECT_SUBTYPE_REPORT {
        return None;
    }
    let shape = report_shape(tree, objects, object).ok()?;
    Some(shape.fields.into_iter().map(|f| f.name).collect())
}

fn resolve_field_entry(
    tree: &Tree,
    field_map: &HashMap<String, NodeId>,
    report_fields: Option<&HashSet<String>>,
    text: &str,
    section: Option<NodeId>,
) -> Option<GroupViewEntry> {
    if let Some(dot_idx) = text.find('.') {
        let field_name = &text[..dot_idx];
        let view_name = &text[dot_idx + 1..];
        if field_name.is_empty() || view_name.is_empty() || view_name.contains('.') {
            return None;
        }
        let &field = field_map.get(field_name)?;
        let view = tree.children(field).iter().copied().find(|&c| {
            let n = tree.node(c);
            n.type_name == TYPE_VIEW && n.name == view_name
        })?;
        return Some(make_field_entry(
            text.to_string(),
            Some(field),
            Some(view),
            section,
        ));
    }
    if let Some(&field) = field_map.get(text) {
        return Some(make_field_entry(
            text.to_string(),
            Some(field),
            default_view_for_field(tree, field),
            section,
        ));
    }
    if report_fields.is_some_and(|rf| rf.contains(text)) {
        return Some(make_field_entry(text.to_string(), None, None, section));
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn expand_group_entries(
    env: &Env<'_>,
    group: NodeId,
    field_map: &HashMap<String, NodeId>,
    report_fields: Option<&HashSet<String>>,
    scope: &ObjectGroupEntryScope,
    section: Option<NodeId>,
    visiting: &mut HashSet<NodeId>,
    out: &mut Vec<GroupViewEntry>,
) {
    let Some(items) = env
        .tree
        .attr(group, GROUP_ATTR_VIEWS)
        .and_then(Value::as_array)
    else {
        return;
    };
    let entries: Vec<String> = items
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect();
    for text in entries {
        if let Some(fe) = resolve_field_entry(env.tree, field_map, report_fields, &text, section) {
            out.push(fe);
            continue;
        }
        if let Some(extended) = resolve_relation_section_action_target(env, scope, &text) {
            match extended {
                ResolvedExtendedEntry::Section(sec) => {
                    if visiting.insert(sec) {
                        expand_group_entries(
                            env,
                            sec,
                            field_map,
                            report_fields,
                            scope,
                            Some(sec),
                            visiting,
                            out,
                        );
                        visiting.remove(&sec);
                    }
                }
                ResolvedExtendedEntry::Relationship(rel) => out.push(GroupViewEntry {
                    text,
                    kind: GroupViewEntryKind::Relationship,
                    field: None,
                    view: None,
                    relationship: Some(rel),
                    target_group: None,
                    action: None,
                    action_kind: None,
                    section,
                }),
                ResolvedExtendedEntry::RelationshipGroup {
                    relationship,
                    target_group,
                } => out.push(GroupViewEntry {
                    text,
                    kind: GroupViewEntryKind::RelationshipGroup,
                    field: None,
                    view: None,
                    relationship: Some(relationship),
                    target_group: Some(target_group),
                    action: None,
                    action_kind: None,
                    section,
                }),
                ResolvedExtendedEntry::Action {
                    action,
                    action_kind,
                } => out.push(GroupViewEntry {
                    text,
                    kind: GroupViewEntryKind::Action,
                    field: None,
                    view: None,
                    relationship: None,
                    target_group: None,
                    action,
                    action_kind: Some(action_kind),
                    section,
                }),
            }
            continue;
        }
        out.push(make_unresolved_entry(text, section));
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

/// Return the flat ordered view entries of group `name` on `object`, opening nested sections
/// in place and applying ADR-0075 defaults when no effective `group.views` with that name is
/// declared or inherited.
pub fn group_views(tree: &Tree, object: NodeId, name: &str) -> Vec<GroupViewEntry> {
    let fields = effective_fields(tree, object);
    let field_map: HashMap<String, NodeId> = fields
        .iter()
        .map(|&f| (tree.node(f).name.clone(), f))
        .collect();
    let root = root_of(tree, object);
    let objects = ObjectIndex::build(tree, root);
    let env = Env {
        tree,
        objects: &objects,
    };
    let report_fields = report_field_names(tree, &objects, object);

    if let Some(group) = effective_group(tree, object, name) {
        let scope = build_scope(&env, root, object);
        let mut out = Vec::new();
        let mut visiting = HashSet::new();
        visiting.insert(group);
        expand_group_entries(
            &env,
            group,
            &field_map,
            report_fields.as_ref(),
            &scope,
            None,
            &mut visiting,
            &mut out,
        );
        return out;
    }

    match name {
        GROUP_NAME_LIST => {
            if let Some(cols) = data_grid_columns(tree, object) {
                cols.iter()
                    .map(|col| {
                        resolve_field_entry(tree, &field_map, report_fields.as_ref(), col, None)
                            .unwrap_or_else(|| make_unresolved_entry(col.clone(), None))
                    })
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

/// Return the distinct settable fields of `object`'s `create` or `update` group, counting
/// fields inside nested sections and excluding non-field and non-settable entries (ADR-0075 §3.3).
pub fn group_settable_fields(tree: &Tree, object: NodeId, mode: InputMode) -> Vec<NodeId> {
    let sub = tree.node(object).sub_type.as_str();
    if sub == OBJECT_SUBTYPE_PROJECTION || sub == OBJECT_SUBTYPE_REPORT {
        return Vec::new();
    }
    let is_update = mode == InputMode::Update;
    let group_name = if is_update {
        GROUP_NAME_UPDATE
    } else {
        GROUP_NAME_CREATE
    };
    let generated_pks = generated_primary_key_fields(tree, object);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for entry in group_views(tree, object, group_name) {
        if entry.kind != GroupViewEntryKind::Field {
            continue;
        }
        let Some(field) = entry.field else {
            continue;
        };
        if !seen.insert(tree.node(field).name.clone()) {
            continue;
        }
        if !is_settable(tree, field, &generated_pks, is_update) {
            continue;
        }
        out.push(field);
    }
    out
}
