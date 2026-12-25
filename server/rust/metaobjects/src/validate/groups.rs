//! Load-time validation for `group.views` (ADR-0075).
//!
//! Runs once after `extends` is resolved, on effective nodes read through resolving
//! accessors (ADR-0039), with the same codes, source locations and wording as every port.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::errors::{
    ERR_GROUP_EXTENDS_CYCLE, ERR_GROUP_EXTENDS_NOT_GROUP, ERR_GROUP_VIEW_AMBIGUOUS,
    ERR_GROUP_VIEW_UNRESOLVED, MetaError,
};
use crate::groups::{GROUP_ATTR_VIEWS, GROUP_SUBTYPE_VIEWS, TYPE_GROUP};
use crate::node::{NodeId, Tree};
use crate::report_shape::report_shape;
use crate::validate::util::ObjectIndex;
use crate::validate::{Ctx, Findings};

const TYPE_FIELD: &str = "field";
const TYPE_VIEW: &str = "view";
const OBJECT_SUBTYPE_REPORT: &str = "report";

fn is_views_group(tree: &Tree, id: NodeId) -> bool {
    let n = tree.node(id);
    n.type_name == TYPE_GROUP && n.sub_type == GROUP_SUBTYPE_VIEWS
}

fn owner_name(tree: &Tree, id: NodeId) -> &str {
    tree.node(id)
        .parent
        .map(|p| tree.node(p).name.as_str())
        .unwrap_or("")
}

fn effective_views(tree: &Tree, group: NodeId) -> Vec<String> {
    let Some(items) = tree.attr(group, GROUP_ATTR_VIEWS).and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect()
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

fn resolve_entry_candidates(
    tree: &Tree,
    field_map: &HashMap<String, Option<NodeId>>,
    entry: &str,
) -> Vec<String> {
    let mut candidates = Vec::new();
    if entry.is_empty() {
        return candidates;
    }
    if let Some(dot_idx) = entry.find('.') {
        let field_name = &entry[..dot_idx];
        let view_name = &entry[dot_idx + 1..];
        if !field_name.is_empty()
            && !view_name.is_empty()
            && !view_name.contains('.')
            && let Some(Some(field_id)) = field_map.get(field_name)
        {
            // ADR-0039: resolving — views inherited via object or field `extends` belong to the field.
            for &child in tree.children(*field_id).iter() {
                let cn = tree.node(child);
                if cn.type_name == TYPE_VIEW && cn.name == view_name {
                    candidates.push(format!("view \"{field_name}.{view_name}\""));
                }
            }
        }
    } else if field_map.contains_key(entry) {
        candidates.push(format!("field \"{entry}\""));
    }
    candidates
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

    // Pass 1: Checks on declared group `extends` before reading effective `@views`.
    for &obj in objects {
        // ADR-0039 sanctioned own: inspect each declared group once at its declaration site.
        for &child in tree.own_children(obj) {
            if !is_views_group(tree, child) {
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
                    for &node in &cycle {
                        reported_cycle_ids.insert(node);
                    }
                    let chain = cycle
                        .iter()
                        .map(|&n| format!("{}.{}", owner_name(tree, n), tree.node(n).name))
                        .collect::<Vec<_>>()
                        .join(" -> ");
                    findings.errors.push(MetaError::at(
                        ERR_GROUP_EXTENDS_CYCLE,
                        format!(
                            "group \"{}\" on \"{}\" has an extends cycle: {chain}",
                            tree.node(start).name,
                            owner_name(tree, start)
                        ),
                        tree.node(start).source.clone(),
                    ));
                }
            }
        }
    }

    // Pass 2: Entry resolution on effective `group.views` and effective `@views` (ADR-0039).
    for &obj in objects {
        let Some(field_map) = effective_field_map(tree, ctx.objects, obj) else {
            continue;
        };
        let obj_name = &tree.node(obj).name;

        for &group in tree.children(obj).iter() {
            if !is_views_group(tree, group) || broken_group_ids.contains(&group) {
                continue;
            }
            let entries = effective_views(tree, group);
            if entries.is_empty() {
                continue;
            }
            let group_parent = tree.node(group).parent;
            let is_inherited = group_parent != Some(obj);
            let base_field_map = if is_inherited {
                group_parent.and_then(|p| effective_field_map(tree, ctx.objects, p))
            } else {
                None
            };
            let err_source = if is_inherited {
                tree.node(obj).source.clone()
            } else {
                tree.node(group).source.clone()
            };
            let group_name = &tree.node(group).name;

            for entry in &entries {
                let candidates = resolve_entry_candidates(tree, &field_map, entry);
                if candidates.is_empty() {
                    if crate::places::resolve_group_place_entry(
                        tree,
                        ctx.root,
                        ctx.objects,
                        obj,
                        entry,
                    )
                    .is_some()
                    {
                        continue;
                    }
                    if is_inherited
                        && let Some(ref bfm) = base_field_map
                        && resolve_entry_candidates(tree, bfm, entry).is_empty()
                        && group_parent.is_some_and(|p| {
                            crate::places::resolve_group_place_entry(
                                tree,
                                ctx.root,
                                ctx.objects,
                                p,
                                entry,
                            )
                            .is_none()
                        })
                    {
                        continue;
                    }
                    findings.errors.push(MetaError::at(
                        ERR_GROUP_VIEW_UNRESOLVED,
                        format!(
                            "group \"{group_name}\" on \"{obj_name}\" names view entry \"{entry}\", \
                             which does not resolve — an entry must name a field of \"{obj_name}\" \
                             or a \"<field>.<view>\" declared on one of its fields"
                        ),
                        err_source.clone(),
                    ));
                } else if candidates.len() > 1 {
                    if is_inherited
                        && let Some(ref bfm) = base_field_map
                        && resolve_entry_candidates(tree, bfm, entry).len() > 1
                    {
                        continue;
                    }
                    findings.errors.push(MetaError::at(
                        ERR_GROUP_VIEW_AMBIGUOUS,
                        format!(
                            "group \"{group_name}\" on \"{obj_name}\" names view entry \"{entry}\", \
                             which is ambiguous ({})",
                            candidates.join(", ")
                        ),
                        err_source.clone(),
                    ));
                }
            }
        }
    }
}
