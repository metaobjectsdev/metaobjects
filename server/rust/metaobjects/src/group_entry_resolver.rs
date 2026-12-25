//! Resolution helpers for relationship, `relationship.group`, nested section group, and
//! action entries in `group.views @views` (ADR-0075 build 5).
//!
//! Mirrors TypeScript `presentation/screens/group-entry-resolver.ts`.
//! Kept in its own module/functions so sibling entry kinds (such as `place`) merge cleanly.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::groups::{
    BUILT_IN_GROUP_ACTIONS, GROUP_NAME_CREATE, GROUP_NAME_UPDATE, GROUP_SUBTYPE_VIEWS,
    GroupViewActionKind, GroupViewEntryKind, TYPE_GROUP,
};
use crate::node::{NodeId, Tree};
use crate::rules_check::operation_target;
use crate::validate::Env;
use crate::validate::rules::{entity_lineage, entity_transitions, resolve_object_on, string_list};

const TYPE_API: &str = "api";
const TYPE_OBJECT: &str = "object";
const TYPE_OPERATION: &str = "operation";
const TYPE_RELATIONSHIP: &str = "relationship";
const API_SUBTYPE_OPERATIONAL: &str = "operational";
const OPERATION_SUBTYPE_COMMAND: &str = "command";
const OBJECT_SUBTYPE_ENTITY: &str = "entity";
const ATTR_OBJECT_REF: &str = "objectRef";
const ATTR_TRANSITIONS: &str = "transitions";

pub(crate) struct ObjectGroupEntryScope {
    pub relationships: HashMap<String, NodeId>,
    pub section_groups: HashMap<String, NodeId>,
    pub transitions: HashMap<String, NodeId>,
    pub commands: HashMap<String, Vec<NodeId>>,
    pub has_built_in_actions: bool,
}

pub(crate) enum ResolvedExtendedEntry {
    Relationship(NodeId),
    RelationshipGroup {
        relationship: NodeId,
        target_group: NodeId,
    },
    Section(NodeId),
    Action {
        action: Option<NodeId>,
        action_kind: GroupViewActionKind,
    },
}

pub(crate) fn is_views_group(tree: &Tree, id: NodeId) -> bool {
    let n = tree.node(id);
    n.type_name == TYPE_GROUP && n.sub_type == GROUP_SUBTYPE_VIEWS
}

pub(crate) fn root_of(tree: &Tree, id: NodeId) -> NodeId {
    let mut cur = id;
    while let Some(p) = tree.node(cur).parent {
        cur = p;
    }
    cur
}

pub(crate) fn resolve_relationship_target_group(
    env: &Env<'_>,
    rel: NodeId,
    group_name: &str,
) -> Option<NodeId> {
    let obj_ref = env
        .tree
        .attr(rel, ATTR_OBJECT_REF)
        .and_then(Value::as_str)?;
    if obj_ref.is_empty() {
        return None;
    }
    let target = resolve_object_on(env, rel, obj_ref)?;
    if env.tree.node(target).type_name != TYPE_OBJECT {
        return None;
    }
    env.tree
        .children(target)
        .iter()
        .copied()
        .find(|&c| is_views_group(env.tree, c) && env.tree.node(c).name == group_name)
}

pub(crate) fn build_scope(env: &Env<'_>, root: NodeId, obj: NodeId) -> ObjectGroupEntryScope {
    let tree = env.tree;
    let is_entity = tree.node(obj).sub_type == OBJECT_SUBTYPE_ENTITY;
    let mut relationships = HashMap::new();
    let mut section_groups = HashMap::new();

    // ADR-0039: resolving — inherited relationships and groups belong to the object.
    for &child in tree.children(obj).iter() {
        let cn = tree.node(child);
        if cn.type_name == TYPE_RELATIONSHIP {
            relationships.insert(cn.name.clone(), child);
        } else if is_views_group(tree, child) {
            if is_entity && (cn.name == GROUP_NAME_CREATE || cn.name == GROUP_NAME_UPDATE) {
                continue;
            }
            section_groups.insert(cn.name.clone(), child);
        }
    }

    let mut transitions = HashMap::new();
    let mut commands: HashMap<String, Vec<NodeId>> = HashMap::new();

    if is_entity {
        let lineage = entity_lineage(tree, obj);
        let mut claimed_same_name: HashSet<String> = HashSet::new();
        let mut seen_pkg_cmd: HashSet<(String, String)> = HashSet::new();

        for &top in tree.own_children(root) {
            let tn = tree.node(top);
            if tn.type_name != TYPE_API || tn.sub_type != API_SUBTYPE_OPERATIONAL {
                continue;
            }
            let api_pkg = tree.effective_package(top);
            for &op in tree.children(top).iter() {
                let opn = tree.node(op);
                if opn.type_name != TYPE_OPERATION || opn.sub_type != OPERATION_SUBTYPE_COMMAND {
                    continue;
                }
                let Some(target) = operation_target(env, op) else {
                    continue;
                };
                if !lineage.contains(&target) {
                    continue;
                }
                if !seen_pkg_cmd.insert((api_pkg.clone(), opn.name.clone())) {
                    continue;
                }
                commands.entry(opn.name.clone()).or_default().push(op);
                for t_name in string_list(tree, op, ATTR_TRANSITIONS) {
                    if t_name == opn.name {
                        claimed_same_name.insert(t_name.to_string());
                    }
                }
            }
        }

        for t in entity_transitions(tree, obj) {
            let t_name = &tree.node(t).name;
            if claimed_same_name.contains(t_name) {
                continue;
            }
            transitions.insert(t_name.clone(), t);
        }
    }

    ObjectGroupEntryScope {
        relationships,
        section_groups,
        transitions,
        commands,
        has_built_in_actions: is_entity,
    }
}

pub(crate) fn resolve_relation_section_action_candidates(
    env: &Env<'_>,
    scope: &ObjectGroupEntryScope,
    entry: &str,
) -> Vec<String> {
    let mut candidates = Vec::new();
    if entry.is_empty() {
        return candidates;
    }

    if let Some(dot_idx) = entry.find('.') {
        let rel_name = &entry[..dot_idx];
        let group_name = &entry[dot_idx + 1..];
        if !rel_name.is_empty()
            && !group_name.is_empty()
            && !group_name.contains('.')
            && let Some(&rel) = scope.relationships.get(rel_name)
            && resolve_relationship_target_group(env, rel, group_name).is_some()
        {
            candidates.push(format!("relationship group \"{rel_name}.{group_name}\""));
        }
    } else {
        if scope.relationships.contains_key(entry) {
            candidates.push(format!("relationship \"{entry}\""));
        }
        if scope.section_groups.contains_key(entry) {
            candidates.push(format!("group \"{entry}\""));
        }
        if scope.has_built_in_actions && BUILT_IN_GROUP_ACTIONS.contains(&entry) {
            candidates.push(format!("action \"{entry}\""));
        }
        if scope.transitions.contains_key(entry) {
            candidates.push(format!("transition \"{entry}\""));
        }
        if let Some(cmds) = scope.commands.get(entry) {
            for _ in cmds {
                candidates.push(format!("command \"{entry}\""));
            }
        }
    }
    candidates
}

pub(crate) fn resolve_relation_section_action_target(
    env: &Env<'_>,
    scope: &ObjectGroupEntryScope,
    entry: &str,
) -> Option<ResolvedExtendedEntry> {
    if entry.is_empty() {
        return None;
    }

    if let Some(dot_idx) = entry.find('.') {
        let rel_name = &entry[..dot_idx];
        let group_name = &entry[dot_idx + 1..];
        if rel_name.is_empty() || group_name.is_empty() || group_name.contains('.') {
            return None;
        }
        let &rel = scope.relationships.get(rel_name)?;
        let target_group = resolve_relationship_target_group(env, rel, group_name)?;
        return Some(ResolvedExtendedEntry::RelationshipGroup {
            relationship: rel,
            target_group,
        });
    }

    if let Some(&rel) = scope.relationships.get(entry) {
        return Some(ResolvedExtendedEntry::Relationship(rel));
    }
    if let Some(&section) = scope.section_groups.get(entry) {
        return Some(ResolvedExtendedEntry::Section(section));
    }
    if scope.has_built_in_actions && BUILT_IN_GROUP_ACTIONS.contains(&entry) {
        return Some(ResolvedExtendedEntry::Action {
            action: None,
            action_kind: GroupViewActionKind::Builtin,
        });
    }
    if let Some(&t) = scope.transitions.get(entry) {
        return Some(ResolvedExtendedEntry::Action {
            action: Some(t),
            action_kind: GroupViewActionKind::Transition,
        });
    }
    if let Some(cmds) = scope.commands.get(entry)
        && let Some(&op) = cmds.first()
    {
        return Some(ResolvedExtendedEntry::Action {
            action: Some(op),
            action_kind: GroupViewActionKind::Command,
        });
    }
    None
}

#[allow(dead_code)]
pub(crate) fn _entry_kind_marker() -> GroupViewEntryKind {
    GroupViewEntryKind::Field
}
