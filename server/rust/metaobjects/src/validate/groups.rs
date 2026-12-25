//! Load-time validation for `group.members` and `member.field` (ADR-0075).
//!
//! Runs once after `extends` is resolved, on effective members, with the same codes,
//! source locations and wording as every other port.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::errors::{
    ERR_GROUP_EXTENDS_CYCLE, ERR_GROUP_EXTENDS_NOT_GROUP, ERR_GROUP_MEMBER_FORM_EXCLUDED,
    ERR_GROUP_MEMBER_UNRESOLVED, MetaError,
};
use crate::groups::{
    GROUP_NAME_CREATE, GROUP_NAME_UPDATE, GROUP_SUBTYPE_MEMBERS, MEMBER_SUBTYPE_FIELD, TYPE_GROUP,
    TYPE_MEMBER,
};
use crate::node::{NodeId, Tree};
use crate::report_shape::report_shape;
use crate::validate::util::ObjectIndex;
use crate::validate::{Ctx, Findings};

const TYPE_FIELD: &str = "field";
const OBJECT_SUBTYPE_REPORT: &str = "report";
const FIELD_ATTR_FORM_EXCLUDE: &str = "formExclude";

fn is_members_group(tree: &Tree, id: NodeId) -> bool {
    let n = tree.node(id);
    n.type_name == TYPE_GROUP && n.sub_type == GROUP_SUBTYPE_MEMBERS
}

fn is_field_member(tree: &Tree, id: NodeId) -> bool {
    let n = tree.node(id);
    n.type_name == TYPE_MEMBER && n.sub_type == MEMBER_SUBTYPE_FIELD
}

fn owner_name(tree: &Tree, id: NodeId) -> &str {
    tree.node(id)
        .parent
        .map(|p| tree.node(p).name.as_str())
        .unwrap_or("")
}

fn effective_field_map(
    tree: &Tree,
    objects: &ObjectIndex,
    obj: NodeId,
) -> Option<HashMap<String, Option<NodeId>>> {
    if tree.node(obj).sub_type == OBJECT_SUBTYPE_REPORT {
        let shape = report_shape(tree, objects, obj).ok()?;
        let mut map = HashMap::with_capacity(shape.fields.len());
        for f in shape.fields {
            map.insert(f.name, None);
        }
        return Some(map);
    }
    // ADR-0039: resolving — inherited fields belong to the object.
    let mut map = HashMap::new();
    for &child in tree.children(obj).iter() {
        if tree.node(child).type_name == TYPE_FIELD {
            map.insert(tree.node(child).name.clone(), Some(child));
        }
    }
    Some(map)
}

fn find_super_cycle(tree: &Tree, group: NodeId) -> (Vec<NodeId>, bool) {
    let mut path = vec![group];
    let mut index_by_id: HashMap<NodeId, usize> = HashMap::new();
    index_by_id.insert(group, 0);
    let mut cur = tree.node(group).super_node;
    while let Some(node) = cur {
        if tree.node(node).type_name != TYPE_GROUP {
            return (Vec::new(), true);
        }
        if let Some(&existing) = index_by_id.get(&node) {
            let mut cycle = path[existing..].to_vec();
            cycle.push(node);
            return (cycle, false);
        }
        index_by_id.insert(node, path.len());
        path.push(node);
        cur = tree.node(node).super_node;
    }
    (Vec::new(), false)
}

pub fn validate_groups(ctx: &Ctx<'_>, findings: &mut Findings) {
    let tree = ctx.tree;
    let objects = ctx.objects.objects();
    let mut reported_cycle_ids: HashSet<NodeId> = HashSet::new();
    let mut broken_group_ids: HashSet<NodeId> = HashSet::new();

    // Pass 1: Checks 2 & 3 on declared groups before reading effective members.
    for &obj in objects {
        // ADR-0039 sanctioned own: inspect each declared group once at its declaration site.
        for &child in tree.own_children(obj) {
            if !is_members_group(tree, child) {
                continue;
            }
            if let Some(sup) = tree.node(child).super_node
                && tree.node(sup).type_name != TYPE_GROUP
            {
                broken_group_ids.insert(child);
                let (g, o, s) = (tree.node(child), tree.node(obj), tree.node(sup));
                findings.errors.push(MetaError::at(
                    ERR_GROUP_EXTENDS_NOT_GROUP,
                    format!(
                        "group \"{}\" on \"{}\" extends {}.{} \"{}\", which is not a group — a group may only extend another group.",
                        g.name, o.name, s.type_name, s.sub_type, s.name
                    ),
                    g.source.clone(),
                ));
                continue;
            }
            let (cycle, bad_target) = find_super_cycle(tree, child);
            if bad_target {
                broken_group_ids.insert(child);
                continue;
            }
            if !cycle.is_empty() {
                broken_group_ids.insert(child);
                let start = cycle[0];
                if !reported_cycle_ids.contains(&start) {
                    for &n in &cycle {
                        reported_cycle_ids.insert(n);
                    }
                    let chain = cycle
                        .iter()
                        .map(|&n| format!("{}.{}", owner_name(tree, n), tree.node(n).name))
                        .collect::<Vec<_>>()
                        .join(" -> ");
                    let s = tree.node(start);
                    findings.errors.push(MetaError::at(
                        ERR_GROUP_EXTENDS_CYCLE,
                        format!(
                            "group \"{}\" on \"{}\" has an extends cycle: {chain}",
                            s.name,
                            owner_name(tree, start)
                        ),
                        s.source.clone(),
                    ));
                }
            }
        }
    }

    // Pass 2: Checks 1 & 4 on effective members of valid groups.
    for &obj in objects {
        let Some(field_map) = effective_field_map(tree, ctx.objects, obj) else {
            continue;
        };
        let obj_name = &tree.node(obj).name;

        // ADR-0039 sanctioned own: declared groups on this object (members are read resolving).
        for &group in tree.own_children(obj) {
            if !is_members_group(tree, group) || broken_group_ids.contains(&group) {
                continue;
            }
            let g_node = tree.node(group);
            let check_form_exclude =
                g_node.name == GROUP_NAME_CREATE || g_node.name == GROUP_NAME_UPDATE;
            // ADR-0039: resolving — inspect effective members of the group.
            for &member in tree.children(group).iter() {
                if !is_field_member(tree, member) {
                    continue;
                }
                let m_node = tree.node(member);
                let member_source = if m_node.parent == Some(group) {
                    m_node.source.clone()
                } else {
                    g_node.source.clone()
                };
                let Some(field_opt) = field_map.get(&m_node.name) else {
                    findings.errors.push(MetaError::at(
                        ERR_GROUP_MEMBER_UNRESOLVED,
                        format!(
                            "group \"{}\" on \"{}\" names member \"{}\", which is not a field of \"{}\"",
                            g_node.name, obj_name, m_node.name, obj_name
                        ),
                        member_source,
                    ));
                    continue;
                };
                if check_form_exclude
                    && let Some(field) = *field_opt
                    && tree
                        .attr(field, FIELD_ATTR_FORM_EXCLUDE)
                        .and_then(Value::as_bool)
                        == Some(true)
                {
                    findings.errors.push(MetaError::at(
                        ERR_GROUP_MEMBER_FORM_EXCLUDED,
                        format!(
                            "group \"{}\" on \"{}\" includes field \"{}\", which has @formExclude: true — remove the member from the group or drop @formExclude",
                            g_node.name, obj_name, m_node.name
                        ),
                        member_source,
                    ));
                }
            }
        }

        // Check 4 edge case: inherited create/update group where this child newly sets @formExclude.
        for &group in tree.children(obj).iter() {
            if !is_members_group(tree, group)
                || tree.node(group).parent == Some(obj)
                || broken_group_ids.contains(&group)
            {
                continue;
            }
            let g_node = tree.node(group);
            if g_node.name != GROUP_NAME_CREATE && g_node.name != GROUP_NAME_UPDATE {
                continue;
            }
            let base_fields = g_node
                .parent
                .and_then(|p| effective_field_map(tree, ctx.objects, p));
            for &member in tree.children(group).iter() {
                if !is_field_member(tree, member) {
                    continue;
                }
                let m_name = &tree.node(member).name;
                let Some(Some(field)) = field_map.get(m_name) else {
                    continue;
                };
                if tree
                    .attr(*field, FIELD_ATTR_FORM_EXCLUDE)
                    .and_then(Value::as_bool)
                    != Some(true)
                {
                    continue;
                }
                if let Some(Some(Some(base_field))) =
                    base_fields.as_ref().map(|bf| bf.get(m_name))
                    && tree
                        .attr(*base_field, FIELD_ATTR_FORM_EXCLUDE)
                        .and_then(Value::as_bool)
                        == Some(true)
                {
                    continue;
                }
                findings.errors.push(MetaError::at(
                    ERR_GROUP_MEMBER_FORM_EXCLUDED,
                    format!(
                        "group \"{}\" on \"{}\" includes field \"{}\", which has @formExclude: true — remove the member from the group or drop @formExclude",
                        g_node.name, obj_name, m_name
                    ),
                    tree.node(*field).source.clone(),
                ));
            }
        }
    }
}
