//! Places, `@opens` resolution, group `@views` place-entry fallback, and the screen map accessor
//! (`screen_map(tree)`). Mirrors TypeScript `presentation/screens/places.ts`.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::groups::{
    GROUP_ATTR_VIEWS, GROUP_NAME_CHOICE, GROUP_NAME_CREATE, GROUP_NAME_LIST, GROUP_NAME_UPDATE,
    GROUP_NAME_VIEW, GROUP_SUBTYPE_VIEWS, TYPE_GROUP, group_views,
};
use crate::loader::{owner_candidate_keys, split_child_tail};
use crate::node::{NodeId, PACKAGE_SEP, Tree};
use crate::report_shape::report_shape;
use crate::rules_check::operation_target;
use crate::validate::Env;
use crate::validate::rules::{
    derive_operation_target, entity_lineage, entity_transitions, operation_is_keyed,
    projection_base_entity,
};
use crate::validate::util::ObjectIndex;

pub const TYPE_PLACE: &str = "place";
pub const PLACE_SUBTYPE_PAGE: &str = "page";
pub const PLACE_ATTR_OPENS: &str = "opens";

const TYPE_API: &str = "api";
const TYPE_FIELD: &str = "field";
const TYPE_IDENTITY: &str = "identity";
const TYPE_OBJECT: &str = "object";
const TYPE_OPERATION: &str = "operation";
const TYPE_ORIGIN: &str = "origin";
const TYPE_RELATIONSHIP: &str = "relationship";
const TYPE_SOURCE: &str = "source";

const OBJECT_SUBTYPE_ENTITY: &str = "entity";
const OBJECT_SUBTYPE_PROJECTION: &str = "projection";
const OBJECT_SUBTYPE_REPORT: &str = "report";
const OPERATION_SUBTYPE_COMMAND: &str = "command";
const VIEW_SUBTYPE_HOTLINK: &str = "hotlink";
const IDENTITY_SUBTYPE_PRIMARY: &str = "primary";
const IDENTITY_SUBTYPE_REFERENCE: &str = "reference";
const ORIGIN_SUBTYPE_PASSTHROUGH: &str = "passthrough";

const ENTITY_SCREEN_GROUP_NAMES: &[&str] = &[
    GROUP_NAME_LIST,
    GROUP_NAME_VIEW,
    GROUP_NAME_CREATE,
    GROUP_NAME_UPDATE,
];
const PROJECTION_SCREEN_GROUP_NAMES: &[&str] = &[GROUP_NAME_LIST, GROUP_NAME_VIEW];
const STANDARD_GROUP_NAMES: &[&str] = &[
    GROUP_NAME_LIST,
    GROUP_NAME_VIEW,
    GROUP_NAME_CREATE,
    GROUP_NAME_UPDATE,
    GROUP_NAME_CHOICE,
];
const BUILTIN_OBJECT_ACTIONS: &[&str] = &["create", "update", "delete"];

/// One place on the screen map.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScreenPlace {
    pub name: String,
    pub kind: String,
    pub title: Option<String>,
    pub parent: Option<String>,
    pub object: Option<String>,
    pub group: Option<String>,
}

/// One directed move between two places on the screen map.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScreenArrow {
    pub from: String,
    pub to: String,
    pub kind: String,
}

/// The complete screen map of a loaded model, in canonical fixed order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScreenMap {
    pub places: Vec<ScreenPlace>,
    pub arrows: Vec<ScreenArrow>,
}

pub(crate) fn is_views_group(tree: &Tree, id: NodeId) -> bool {
    let n = tree.node(id);
    n.type_name == TYPE_GROUP && n.sub_type == GROUP_SUBTYPE_VIEWS
}

pub(crate) fn is_place_page(tree: &Tree, id: NodeId) -> bool {
    let n = tree.node(id);
    n.type_name == TYPE_PLACE && n.sub_type == PLACE_SUBTYPE_PAGE
}

pub(crate) fn str_attr<'a>(tree: &'a Tree, id: NodeId, attr: &str) -> Option<&'a str> {
    tree.attr(id, attr)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

pub(crate) fn raw_str_attr<'a>(tree: &'a Tree, id: NodeId, attr: &str) -> Option<&'a str> {
    tree.attr(id, attr).and_then(Value::as_str)
}

pub(crate) fn str_array_attr(tree: &Tree, id: NodeId, attr: &str) -> Vec<String> {
    match tree.attr(id, attr) {
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
        Some(Value::String(s)) => vec![s.clone()],
        _ => Vec::new(),
    }
}

fn top_level_node_of(tree: &Tree, mut node: NodeId) -> NodeId {
    while let Some(parent) = tree.node(node).parent {
        if tree.node(parent).parent.is_none() {
            break;
        }
        node = parent;
    }
    node
}

fn effective_package_of(tree: &Tree, node: NodeId) -> String {
    let n = tree.node(node);
    n.package
        .as_deref()
        .or(n.file_default_package.as_deref())
        .unwrap_or("")
        .to_string()
}

/// Whether `obj` is a drawn object (concrete entity or projection with an effective store).
pub fn is_drawn_object(tree: &Tree, obj: NodeId) -> bool {
    let n = tree.node(obj);
    if n.type_name != TYPE_OBJECT {
        return false;
    }
    if n.sub_type != OBJECT_SUBTYPE_ENTITY && n.sub_type != OBJECT_SUBTYPE_PROJECTION {
        return false;
    }
    if n.is_abstract {
        return false;
    }
    tree.children(obj)
        .iter()
        .any(|&c| tree.node(c).type_name == TYPE_SOURCE)
}

fn allowed_base_screen_kinds(sub_type: &str) -> &'static [&'static str] {
    match sub_type {
        OBJECT_SUBTYPE_ENTITY => ENTITY_SCREEN_GROUP_NAMES,
        OBJECT_SUBTYPE_PROJECTION => PROJECTION_SCREEN_GROUP_NAMES,
        _ => &[],
    }
}

fn extra_screen_group_kind(
    tree: &Tree,
    group: NodeId,
    allowed: &[&'static str],
) -> Option<&'static str> {
    if STANDARD_GROUP_NAMES.contains(&tree.node(group).name.as_str()) {
        return None;
    }
    let mut visited = HashSet::new();
    visited.insert(group);
    let mut cur = tree.node(group).super_node;
    while let Some(node) = cur {
        if !visited.insert(node) {
            break;
        }
        let n = tree.node(node);
        if n.type_name != TYPE_GROUP {
            return None;
        }
        if let Some(&k) = allowed.iter().find(|&&k| k == n.name) {
            return Some(k);
        }
        cur = n.super_node;
    }
    None
}

#[derive(Debug, Clone)]
pub(crate) struct DerivedPlaceInfo {
    pub group_name: String,
    pub screen_kind: &'static str,
    pub place_name: String,
    pub group_node: Option<NodeId>,
}

#[derive(Debug, Clone)]
pub(crate) struct WrittenPlaceInfo {
    pub node: NodeId,
    pub name: String,
    pub parent_name: Option<String>,
    pub top_level: NodeId,
    pub pkg: String,
}

pub(crate) struct PlaceIndex<'a> {
    pub tree: &'a Tree,
    pub objects: &'a ObjectIndex,
    pub drawn_objects: Vec<NodeId>,
    pub object_qualifier: HashMap<NodeId, String>,
    pub derived_by_object: HashMap<NodeId, Vec<DerivedPlaceInfo>>,
    pub written_places: Vec<WrittenPlaceInfo>,
    pub written_by_node: HashMap<NodeId, usize>,
    pub top_level_written_by_key: HashMap<String, usize>,
    pub commands: Vec<NodeId>,
}

pub(crate) fn build_place_index<'a>(
    tree: &'a Tree,
    root: NodeId,
    objects: &'a ObjectIndex,
) -> PlaceIndex<'a> {
    let top_level = tree.own_children(root);
    let drawn_objects: Vec<NodeId> = objects
        .objects()
        .iter()
        .copied()
        .filter(|&o| is_drawn_object(tree, o))
        .collect();

    let mut obj_name_counts: HashMap<&str, usize> = HashMap::new();
    for &obj in &drawn_objects {
        *obj_name_counts
            .entry(tree.node(obj).name.as_str())
            .or_insert(0) += 1;
    }
    let mut object_qualifier = HashMap::new();
    for &obj in &drawn_objects {
        let name = tree.node(obj).name.as_str();
        let qual = if obj_name_counts.get(name).copied().unwrap_or(0) > 1 {
            tree.resolution_key(obj)
        } else {
            name.to_string()
        };
        object_qualifier.insert(obj, qual);
    }

    let mut derived_by_object = HashMap::new();
    for &obj in &drawn_objects {
        let qualifier = &object_qualifier[&obj];
        let base_kinds = allowed_base_screen_kinds(&tree.node(obj).sub_type);
        let eff_groups: Vec<NodeId> = tree
            .children(obj)
            .iter()
            .copied()
            .filter(|&c| is_views_group(tree, c))
            .collect();
        let group_by_name: HashMap<&str, NodeId> = eff_groups
            .iter()
            .map(|&g| (tree.node(g).name.as_str(), g))
            .collect();

        let mut list = Vec::new();
        for &k in base_kinds {
            list.push(DerivedPlaceInfo {
                group_name: k.to_string(),
                screen_kind: k,
                place_name: format!("{qualifier}.{k}"),
                group_node: group_by_name.get(k).copied(),
            });
        }
        for &g in &eff_groups {
            if let Some(extra_kind) = extra_screen_group_kind(tree, g, base_kinds) {
                let gn = tree.node(g).name.clone();
                list.push(DerivedPlaceInfo {
                    place_name: format!("{qualifier}.{gn}"),
                    group_name: gn,
                    screen_kind: extra_kind,
                    group_node: Some(g),
                });
            }
        }
        derived_by_object.insert(obj, list);
    }

    let top_places: Vec<NodeId> = top_level
        .iter()
        .copied()
        .filter(|&c| is_place_page(tree, c))
        .collect();
    let mut top_place_name_counts: HashMap<&str, usize> = HashMap::new();
    for &p in &top_places {
        *top_place_name_counts
            .entry(tree.node(p).name.as_str())
            .or_insert(0) += 1;
    }

    let mut written_places = Vec::new();
    let mut written_by_node = HashMap::new();
    let mut top_level_written_by_key = HashMap::new();

    #[allow(clippy::too_many_arguments)]
    fn collect_place(
        tree: &Tree,
        node: NodeId,
        parent_name: Option<String>,
        top_node: NodeId,
        pkg: &str,
        top_place_name_counts: &HashMap<&str, usize>,
        written_places: &mut Vec<WrittenPlaceInfo>,
        written_by_node: &mut HashMap<NodeId, usize>,
        top_level_written_by_key: &mut HashMap<String, usize>,
    ) {
        let short = tree.node(node).name.as_str();
        let name = if parent_name.is_none()
            && top_place_name_counts.get(short).copied().unwrap_or(0) > 1
        {
            tree.resolution_key(node)
        } else {
            short.to_string()
        };
        let idx = written_places.len();
        written_places.push(WrittenPlaceInfo {
            node,
            name: name.clone(),
            parent_name: parent_name.clone(),
            top_level: top_node,
            pkg: pkg.to_string(),
        });
        written_by_node.insert(node, idx);
        if parent_name.is_none() {
            top_level_written_by_key.insert(tree.resolution_key(node), idx);
        }
        for &child in tree.own_children(node) {
            if is_place_page(tree, child) {
                collect_place(
                    tree,
                    child,
                    Some(name.clone()),
                    top_node,
                    pkg,
                    top_place_name_counts,
                    written_places,
                    written_by_node,
                    top_level_written_by_key,
                );
            }
        }
    }

    for &p in &top_places {
        let pkg = effective_package_of(tree, p);
        collect_place(
            tree,
            p,
            None,
            p,
            &pkg,
            &top_place_name_counts,
            &mut written_places,
            &mut written_by_node,
            &mut top_level_written_by_key,
        );
    }

    let mut commands = Vec::new();
    for &child in top_level {
        if tree.node(child).type_name != TYPE_API {
            continue;
        }
        for &op in tree.own_children(child) {
            let n = tree.node(op);
            if n.type_name == TYPE_OPERATION && n.sub_type == OPERATION_SUBTYPE_COMMAND {
                commands.push(op);
            }
        }
    }

    PlaceIndex {
        tree,
        objects,
        drawn_objects,
        object_qualifier,
        derived_by_object,
        written_places,
        written_by_node,
        top_level_written_by_key,
        commands,
    }
}

pub(crate) fn resolve_written_place<'a>(
    index: &'a PlaceIndex<'_>,
    reference: &str,
    referrer_node: NodeId,
) -> Option<&'a WrittenPlaceInfo> {
    if reference.is_empty() {
        return None;
    }
    let (_, tail) = split_child_tail(reference);
    if !tail.is_empty() {
        return None;
    }

    let referrer_top = top_level_node_of(index.tree, referrer_node);
    let referrer_pkg = effective_package_of(index.tree, referrer_top);

    if reference.contains(PACKAGE_SEP) {
        let keys = owner_candidate_keys(reference, &referrer_pkg).ok()?;
        for k in keys {
            if let Some(&idx) = index.top_level_written_by_key.get(&k) {
                return Some(&index.written_places[idx]);
            }
        }
        return None;
    }

    if is_place_page(index.tree, referrer_top)
        && let Some(local_step) = index.written_places.iter().find(|p| {
            p.parent_name.is_some()
                && p.top_level == referrer_top
                && index.tree.node(p.node).name == reference
        })
    {
        return Some(local_step);
    }

    let bare_keys = owner_candidate_keys(reference, &referrer_pkg).ok()?;
    for k in bare_keys {
        if let Some(&idx) = index.top_level_written_by_key.get(&k) {
            return Some(&index.written_places[idx]);
        }
    }

    if !referrer_pkg.is_empty()
        && let Some(same_pkg) = index.written_places.iter().find(|p| {
            p.parent_name.is_some()
                && p.pkg == referrer_pkg
                && index.tree.node(p.node).name == reference
        })
    {
        return Some(same_pkg);
    }

    index.written_places.iter().find(|p| {
        p.parent_name.is_some() && p.pkg.is_empty() && index.tree.node(p.node).name == reference
    })
}

#[derive(Debug, Clone)]
pub(crate) enum PlaceResolution {
    Ok(String),
    OkAbstractTemplate,
    Abstract(String),
    NoStore(String),
    NoGroup(String, String),
    Missing,
}

fn resolve_derived_place(
    index: &PlaceIndex<'_>,
    reference: &str,
    referrer_node: NodeId,
) -> PlaceResolution {
    let (owner, tail) = split_child_tail(reference);
    let Some(group_name) = tail.strip_prefix('.') else {
        return PlaceResolution::Missing;
    };
    if group_name.is_empty() || group_name.contains('.') {
        return PlaceResolution::Missing;
    }
    let referrer_pkg = effective_package_of(index.tree, top_level_node_of(index.tree, referrer_node));
    let Some(obj) = index.objects.resolve(owner, &referrer_pkg) else {
        return PlaceResolution::Missing;
    };
    let obj_name = index.tree.node(obj).name.clone();
    if index.tree.node(obj).is_abstract {
        return PlaceResolution::Abstract(obj_name);
    }
    if !is_drawn_object(index.tree, obj) {
        return PlaceResolution::NoStore(obj_name);
    }
    if let Some(derived) = index.derived_by_object.get(&obj)
        && let Some(hit) = derived.iter().find(|d| d.group_name == group_name)
    {
        return PlaceResolution::Ok(hit.place_name.clone());
    }
    PlaceResolution::NoGroup(obj_name, group_name.to_string())
}

fn short_form_matches_abstract_object(tree: &Tree, obj: NodeId, group_name: &str) -> bool {
    let base_kinds = allowed_base_screen_kinds(&tree.node(obj).sub_type);
    if base_kinds.is_empty() {
        return false;
    }
    if base_kinds.contains(&group_name) {
        return true;
    }
    for &child in tree.children(obj).iter() {
        if is_views_group(tree, child)
            && tree.node(child).name == group_name
            && extra_screen_group_kind(tree, child, base_kinds).is_some()
        {
            return true;
        }
    }
    false
}

pub(crate) fn resolve_opens_target(
    index: &PlaceIndex<'_>,
    reference: &str,
    referrer_node: NodeId,
    short_form_owner: Option<NodeId>,
) -> PlaceResolution {
    if reference.is_empty() {
        return PlaceResolution::Missing;
    }
    let (_, tail) = split_child_tail(reference);
    if !tail.is_empty() {
        return resolve_derived_place(index, reference, referrer_node);
    }

    if let Some(owner) = short_form_owner
        && !reference.contains(PACKAGE_SEP)
    {
        if is_drawn_object(index.tree, owner) {
            if let Some(derived) = index.derived_by_object.get(&owner)
                && let Some(hit) = derived.iter().find(|d| d.group_name == reference)
            {
                return PlaceResolution::Ok(hit.place_name.clone());
            }
        } else if index.tree.node(owner).is_abstract
            && short_form_matches_abstract_object(index.tree, owner, reference)
        {
            return PlaceResolution::OkAbstractTemplate;
        }
    }

    if let Some(written) = resolve_written_place(index, reference, referrer_node) {
        return PlaceResolution::Ok(written.name.clone());
    }
    PlaceResolution::Missing
}

pub(crate) fn format_unresolved_message(
    carrier: &str,
    target: &str,
    res: &PlaceResolution,
) -> String {
    match res {
        PlaceResolution::Abstract(obj) => format!(
            "{carrier} opens \"{target}\", which does not resolve — \"{obj}\" is abstract and has no places"
        ),
        PlaceResolution::NoStore(obj) => format!(
            "{carrier} opens \"{target}\", which does not resolve — \"{obj}\" has no store and has no places"
        ),
        PlaceResolution::NoGroup(obj, g) => format!(
            "{carrier} opens \"{target}\", which does not resolve — \"{obj}\" has no place \"{g}\""
        ),
        _ => format!("{carrier} opens \"{target}\", which does not resolve to any place"),
    }
}

fn object_has_own_named_member(index: &PlaceIndex<'_>, obj: NodeId, entry: &str) -> bool {
    if BUILTIN_OBJECT_ACTIONS.contains(&entry) {
        return true;
    }
    let tree = index.tree;
    if tree.node(obj).sub_type == OBJECT_SUBTYPE_REPORT
        && let Ok(shape) = report_shape(tree, index.objects, obj)
        && shape.fields.iter().any(|f| f.name == entry)
    {
        return true;
    }

    for &child in tree.children(obj).iter() {
        let cn = tree.node(child);
        if (cn.type_name == TYPE_FIELD
            || cn.type_name == TYPE_RELATIONSHIP
            || cn.type_name == TYPE_GROUP)
            && cn.name == entry
        {
            return true;
        }
    }

    if tree.node(obj).sub_type == OBJECT_SUBTYPE_ENTITY {
        for tr in entity_transitions(tree, obj) {
            if tree.node(tr).name == entry {
                return true;
            }
        }
        let lineage = entity_lineage(tree, obj);
        let env = Env {
            tree,
            objects: index.objects,
        };
        for &op in &index.commands {
            if tree.node(op).name != entry {
                continue;
            }
            if let Some(target) = operation_target(&env, op)
                && lineage.contains(&target)
            {
                return true;
            }
        }
    }

    false
}

/// Dedicated resolver for a place name written as an entry of a group's `@views`.
/// Looked up only when the owning object has no field, relationship, group or action of that name.
pub(crate) fn resolve_group_place_entry(
    tree: &Tree,
    root: NodeId,
    objects: &ObjectIndex,
    obj: NodeId,
    entry: &str,
) -> Option<NodeId> {
    if entry.is_empty() || entry.contains('.') {
        return None;
    }
    let index = build_place_index(tree, root, objects);
    if object_has_own_named_member(&index, obj, entry) {
        return None;
    }
    resolve_written_place(&index, entry, obj).map(|w| w.node)
}

fn primary_key_fields(tree: &Tree, obj: NodeId) -> Vec<String> {
    for &child in tree.children(obj).iter() {
        let n = tree.node(child);
        if n.type_name == TYPE_IDENTITY && n.sub_type == IDENTITY_SUBTYPE_PRIMARY {
            return str_array_attr(tree, child, "fields");
        }
    }
    Vec::new()
}

fn resolve_object_on(index: &PlaceIndex<'_>, node: NodeId, reference: &str) -> Option<NodeId> {
    let (owner, _) = split_child_tail(reference);
    let pkg = effective_package_of(index.tree, top_level_node_of(index.tree, node));
    index.objects.resolve(owner, &pkg)
}

fn derived_hotlink_target(
    index: &PlaceIndex<'_>,
    obj: NodeId,
    field: NodeId,
    self_view_place: &str,
) -> Option<String> {
    let tree = index.tree;
    let field_name = &tree.node(field).name;
    if primary_key_fields(tree, obj).iter().any(|f| f == field_name) {
        return Some(self_view_place.to_string());
    }

    for &child in tree.children(obj).iter() {
        let n = tree.node(child);
        if n.type_name != TYPE_IDENTITY || n.sub_type != IDENTITY_SUBTYPE_REFERENCE {
            continue;
        }
        if !str_array_attr(tree, child, "fields")
            .iter()
            .any(|f| f == field_name)
        {
            continue;
        }
        let Some(ref_str) = str_attr(tree, child, "references") else {
            continue;
        };
        if let Some(target_obj) = resolve_object_on(index, child, ref_str)
            && is_drawn_object(tree, target_obj)
        {
            return Some(format!(
                "{}.{GROUP_NAME_VIEW}",
                index.object_qualifier[&target_obj]
            ));
        }
    }

    let env = Env {
        tree,
        objects: index.objects,
    };
    for &child in tree.children(field).iter() {
        let n = tree.node(child);
        if n.type_name != TYPE_ORIGIN || n.sub_type != ORIGIN_SUBTYPE_PASSTHROUGH {
            continue;
        }
        let Some(from_ref) = str_attr(tree, child, "from") else {
            continue;
        };
        let Some(target_obj) = resolve_object_on(index, child, from_ref) else {
            continue;
        };
        if !is_drawn_object(tree, target_obj) {
            continue;
        }
        let has_via = str_attr(tree, child, "via").is_some();
        if has_via {
            return Some(format!(
                "{}.{GROUP_NAME_VIEW}",
                index.object_qualifier[&target_obj]
            ));
        }
        let base_of_proj = if tree.node(obj).sub_type == OBJECT_SUBTYPE_PROJECTION {
            projection_base_entity(&env, obj)
        } else {
            None
        };
        if target_obj != obj && Some(target_obj) != base_of_proj {
            return Some(format!(
                "{}.{GROUP_NAME_VIEW}",
                index.object_qualifier[&target_obj]
            ));
        }
    }

    None
}

/// Return the complete screen map (places and arrows, free and written) in canonical fixed order.
pub fn screen_map(tree: &Tree, root: NodeId) -> ScreenMap {
    let objects = ObjectIndex::build(tree, root);
    let index = build_place_index(tree, root, &objects);
    let env = Env {
        tree,
        objects: &objects,
    };

    let mut places: Vec<ScreenPlace> = Vec::new();
    let mut arrow_set: HashMap<(String, String, String), ScreenArrow> = HashMap::new();

    let mut add_arrow = |from: &str, to: &str, kind: &str| {
        if from == to {
            return;
        }
        let key = (from.to_string(), to.to_string(), kind.to_string());
        arrow_set.entry(key).or_insert_with(|| ScreenArrow {
            from: from.to_string(),
            to: to.to_string(),
            kind: kind.to_string(),
        });
    };

    for wp in &index.written_places {
        places.push(ScreenPlace {
            name: wp.name.clone(),
            kind: if wp.parent_name.is_none() {
                "page".to_string()
            } else {
                "step".to_string()
            },
            title: str_attr(tree, wp.node, "title").map(str::to_string),
            parent: wp.parent_name.clone(),
            object: None,
            group: None,
        });

        if let Some(&first_step) = tree
            .own_children(wp.node)
            .iter()
            .find(|&&c| is_place_page(tree, c))
            && let Some(&step_idx) = index.written_by_node.get(&first_step)
        {
            add_arrow(&wp.name, &index.written_places[step_idx].name, "free");
        }

        for target in str_array_attr(tree, wp.node, PLACE_ATTR_OPENS) {
            if let PlaceResolution::Ok(place_name) =
                resolve_opens_target(&index, &target, wp.node, None)
            {
                add_arrow(&wp.name, &place_name, "written");
            }
        }
    }

    for &obj in &index.drawn_objects {
        let qualifier = &index.object_qualifier[&obj];
        let derived = &index.derived_by_object[&obj];
        let list_place = format!("{qualifier}.{GROUP_NAME_LIST}");
        let view_place = format!("{qualifier}.{GROUP_NAME_VIEW}");
        let create_place = format!("{qualifier}.{GROUP_NAME_CREATE}");
        let update_place = format!("{qualifier}.{GROUP_NAME_UPDATE}");
        let is_entity = tree.node(obj).sub_type == OBJECT_SUBTYPE_ENTITY;

        let mut eff_rels: HashMap<&str, NodeId> = HashMap::new();
        let mut eff_fields: HashSet<&str> = HashSet::new();
        for &child in tree.children(obj).iter() {
            let cn = tree.node(child);
            if cn.type_name == TYPE_RELATIONSHIP {
                eff_rels.insert(cn.name.as_str(), child);
            } else if cn.type_name == TYPE_FIELD {
                eff_fields.insert(cn.name.as_str());
            }
        }

        for dp in derived {
            places.push(ScreenPlace {
                name: dp.place_name.clone(),
                kind: dp.screen_kind.to_string(),
                title: dp
                    .group_node
                    .and_then(|g| str_attr(tree, g, "title"))
                    .map(str::to_string),
                parent: None,
                object: Some(qualifier.clone()),
                group: Some(dp.group_name.clone()),
            });

            if dp.screen_kind == GROUP_NAME_LIST {
                add_arrow(&dp.place_name, &view_place, "free");
                if is_entity {
                    add_arrow(&dp.place_name, &create_place, "free");
                }
            } else if dp.screen_kind == GROUP_NAME_VIEW && is_entity {
                add_arrow(&dp.place_name, &update_place, "free");
                add_arrow(&dp.place_name, &list_place, "free");
            } else if (dp.screen_kind == GROUP_NAME_CREATE || dp.screen_kind == GROUP_NAME_UPDATE)
                && is_entity
            {
                add_arrow(&dp.place_name, &view_place, "free");
            }

            if dp.screen_kind == GROUP_NAME_LIST || dp.screen_kind == GROUP_NAME_VIEW {
                for entry in group_views(tree, obj, &dp.group_name) {
                    let Some(view) = entry.view else {
                        continue;
                    };
                    if tree.node(view).sub_type != VIEW_SUBTYPE_HOTLINK {
                        continue;
                    }
                    if let Some(explicit_opens) = str_attr(tree, view, PLACE_ATTR_OPENS) {
                        if let PlaceResolution::Ok(place_name) =
                            resolve_opens_target(&index, explicit_opens, view, Some(obj))
                        {
                            add_arrow(&dp.place_name, &place_name, "written");
                        }
                    } else if let Some(field) = entry.field
                        && let Some(derived_target) =
                            derived_hotlink_target(&index, obj, field, &view_place)
                    {
                        add_arrow(&dp.place_name, &derived_target, "free");
                    }
                }
            }

            if let Some(group_node) = dp.group_node {
                for raw_entry in str_array_attr(tree, group_node, GROUP_ATTR_VIEWS) {
                    let dot_idx = raw_entry.find('.');
                    let head = match dot_idx {
                        Some(i) => &raw_entry[..i],
                        None => raw_entry.as_str(),
                    };
                    if !eff_fields.contains(head)
                        && let Some(&rel) = eff_rels.get(head)
                    {
                        if let Some(target_ref) = str_attr(tree, rel, "objectRef")
                            && let Some(target_obj) = resolve_object_on(&index, rel, target_ref)
                            && is_drawn_object(tree, target_obj)
                        {
                            let target_qual = &index.object_qualifier[&target_obj];
                            let is_one = str_attr(tree, rel, "cardinality") == Some("one");
                            if !is_one {
                                add_arrow(
                                    &dp.place_name,
                                    &format!("{target_qual}.{GROUP_NAME_VIEW}"),
                                    "free",
                                );
                                add_arrow(
                                    &dp.place_name,
                                    &format!("{target_qual}.{GROUP_NAME_LIST}"),
                                    "free",
                                );
                            } else if dp.screen_kind != GROUP_NAME_CREATE
                                && dp.screen_kind != GROUP_NAME_UPDATE
                            {
                                add_arrow(
                                    &dp.place_name,
                                    &format!("{target_qual}.{GROUP_NAME_VIEW}"),
                                    "free",
                                );
                            }
                        }
                    } else if dot_idx.is_none()
                        && !object_has_own_named_member(&index, obj, &raw_entry)
                        && let Some(written) = resolve_written_place(&index, &raw_entry, obj)
                    {
                        add_arrow(&dp.place_name, &written.name, "written");
                    }
                }
            }
        }

        if is_entity {
            for tr in entity_transitions(tree, obj) {
                let Some(opens) = str_attr(tree, tr, PLACE_ATTR_OPENS) else {
                    continue;
                };
                let PlaceResolution::Ok(place_name) =
                    resolve_opens_target(&index, opens, tr, None)
                else {
                    continue;
                };
                let tr_name = &tree.node(tr).name;
                for dp in derived {
                    let named_in_group = dp
                        .group_node
                        .is_some_and(|g| str_array_attr(tree, g, GROUP_ATTR_VIEWS).contains(tr_name));
                    if dp.screen_kind == GROUP_NAME_VIEW || named_in_group {
                        add_arrow(&dp.place_name, &place_name, "written");
                    }
                }
            }

            let lineage = entity_lineage(tree, obj);
            for &op in &index.commands {
                let Some(opens) = str_attr(tree, op, PLACE_ATTR_OPENS) else {
                    continue;
                };
                let Some(target) = operation_target(&env, op) else {
                    continue;
                };
                if !lineage.contains(&target) {
                    continue;
                }
                let PlaceResolution::Ok(place_name) =
                    resolve_opens_target(&index, opens, op, None)
                else {
                    continue;
                };
                let derived_target = derive_operation_target(&env, op);
                let default_kind = if operation_is_keyed(&env, op, derived_target) {
                    GROUP_NAME_VIEW
                } else {
                    GROUP_NAME_LIST
                };
                let op_name = &tree.node(op).name;
                for dp in derived {
                    let named_in_group = dp
                        .group_node
                        .is_some_and(|g| str_array_attr(tree, g, GROUP_ATTR_VIEWS).contains(op_name));
                    if dp.screen_kind == default_kind || named_in_group {
                        add_arrow(&dp.place_name, &place_name, "written");
                    }
                }
            }
        }
    }

    places.sort_by(|a, b| a.name.cmp(&b.name));
    let mut arrows: Vec<ScreenArrow> = arrow_set.into_values().collect();
    arrows.sort_by(|a, b| {
        a.from
            .cmp(&b.from)
            .then_with(|| a.to.cmp(&b.to))
            .then_with(|| a.kind.cmp(&b.kind))
    });

    ScreenMap { places, arrows }
}
