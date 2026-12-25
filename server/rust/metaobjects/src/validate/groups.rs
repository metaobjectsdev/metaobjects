//! Load-time validation for `group.views` (ADR-0075).
//!
//! Runs once after `extends` is resolved, on effective nodes read through resolving
//! accessors (ADR-0039), with the same codes, source locations and wording as every port.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::errors::{
    ERR_GROUP_EXTENDS_CYCLE, ERR_GROUP_EXTENDS_NOT_GROUP, ERR_GROUP_NESTING_CYCLE,
    ERR_GROUP_VIEW_AMBIGUOUS, ERR_GROUP_VIEW_UNRESOLVED, MetaError,
};
use crate::group_entry_resolver::{
    ObjectGroupEntryScope, build_scope, resolve_relation_section_action_candidates,
};
use crate::groups::{GROUP_ATTR_VIEWS, GROUP_SUBTYPE_VIEWS, TYPE_GROUP};
use crate::node::{NodeId, Tree};
use crate::report_shape::report_shape;
use crate::validate::util::ObjectIndex;
use crate::validate::{Ctx, Env, Findings};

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
    env: &Env<'_>,
    field_map: &HashMap<String, Option<NodeId>>,
    scope: &ObjectGroupEntryScope,
    entry: &str,
) -> Vec<String> {
    let tree = env.tree;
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
    candidates.extend(resolve_relation_section_action_candidates(
        env, scope, entry,
    ));
    candidates
}

fn validate_nesting_cycles(
    env: &Env<'_>,
    obj: NodeId,
    field_map: &HashMap<String, Option<NodeId>>,
    scope: &ObjectGroupEntryScope,
    broken_group_ids: &HashSet<NodeId>,
    findings: &mut Findings,
) {
    let tree = env.tree;
    let effective_groups: Vec<NodeId> = tree
        .children(obj)
        .iter()
        .copied()
        .filter(|&c| is_views_group(tree, c) && !broken_group_ids.contains(&c))
        .collect();
    if effective_groups.is_empty() {
        return;
    }

    struct NestState {
        state: HashMap<NodeId, u8>,
        path: Vec<NodeId>,
        index_in_path: HashMap<NodeId, usize>,
        reported_in_cycle: HashSet<NodeId>,
    }

    #[allow(clippy::too_many_arguments)]
    fn dfs(
        env: &Env<'_>,
        obj: NodeId,
        group: NodeId,
        field_map: &HashMap<String, Option<NodeId>>,
        scope: &ObjectGroupEntryScope,
        broken_group_ids: &HashSet<NodeId>,
        st: &mut NestState,
        findings: &mut Findings,
    ) {
        let tree = env.tree;
        st.state.insert(group, 1);
        st.index_in_path.insert(group, st.path.len());
        st.path.push(group);

        for entry in effective_views(tree, group) {
            if entry.contains('.') {
                continue;
            }
            if resolve_entry_candidates(env, field_map, scope, &entry).len() != 1 {
                continue;
            }
            let Some(&target) = scope.section_groups.get(&entry) else {
                continue;
            };
            if broken_group_ids.contains(&target) {
                continue;
            }
            let target_state = st.state.get(&target).copied().unwrap_or(0);
            if target_state == 1 {
                let start_idx = st.index_in_path[&target];
                let mut cycle = st.path[start_idx..].to_vec();
                cycle.push(target);
                let start = cycle[0];
                if !st.reported_in_cycle.contains(&start) {
                    for &node in &cycle {
                        st.reported_in_cycle.insert(node);
                    }
                    let all_inherited = cycle[..cycle.len() - 1]
                        .iter()
                        .all(|&n| tree.node(n).parent != Some(obj));
                    if !all_inherited {
                        let obj_name = &tree.node(obj).name;
                        let chain = cycle
                            .iter()
                            .map(|&n| format!("{obj_name}.{}", tree.node(n).name))
                            .collect::<Vec<_>>()
                            .join(" -> ");
                        let err_source = if tree.node(start).parent == Some(obj) {
                            tree.node(start).source.clone()
                        } else {
                            tree.node(obj).source.clone()
                        };
                        findings.errors.push(MetaError::at(
                            ERR_GROUP_NESTING_CYCLE,
                            format!(
                                "group \"{}\" on \"{obj_name}\" has a nesting cycle: {chain}",
                                tree.node(start).name
                            ),
                            err_source,
                        ));
                    }
                }
            } else if target_state == 0 {
                dfs(
                    env,
                    obj,
                    target,
                    field_map,
                    scope,
                    broken_group_ids,
                    st,
                    findings,
                );
            }
        }

        st.path.pop();
        st.index_in_path.remove(&group);
        st.state.insert(group, 2);
    }

    let mut st = NestState {
        state: HashMap::new(),
        path: Vec::new(),
        index_in_path: HashMap::new(),
        reported_in_cycle: HashSet::new(),
    };
    for g in effective_groups {
        if st.state.get(&g).copied().unwrap_or(0) == 0 {
            dfs(
                env,
                obj,
                g,
                field_map,
                scope,
                broken_group_ids,
                &mut st,
                findings,
            );
        }
    }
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
    let env = ctx.env();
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

    // Pass 2 & Pass 3: Entry resolution and nesting-cycle checks on effective `group.views` (ADR-0039).
    for &obj in objects {
        let Some(field_map) = effective_field_map(tree, ctx.objects, obj) else {
            continue;
        };
        let scope = build_scope(&env, ctx.root, obj);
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
            let base_scope = if is_inherited {
                group_parent.map(|p| build_scope(&env, ctx.root, p))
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
                let candidates = resolve_entry_candidates(&env, &field_map, &scope, entry);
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
                        && let (Some(bfm), Some(bs)) = (&base_field_map, &base_scope)
                        && resolve_entry_candidates(&env, bfm, bs, entry).is_empty()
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
                             which does not resolve — an entry must name a field, \"<field>.<view>\", \
                             relationship, \"<relationship>.<group>\", group or action of \"{obj_name}\""
                        ),
                        err_source.clone(),
                    ));
                } else if candidates.len() > 1 {
                    if is_inherited
                        && let (Some(bfm), Some(bs)) = (&base_field_map, &base_scope)
                        && resolve_entry_candidates(&env, bfm, bs, entry).len() > 1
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

        validate_nesting_cycles(&env, obj, &field_map, &scope, &broken_group_ids, findings);
    }
}
