//! Append-only objects (ADR-0074): an `object.entity` carrying `@appendOnly: true`.
//!
//! Inherited via `extends` like any attribute (ADR-0039 resolving accessor), and objects that
//! share one table (a TPH hierarchy or two entities mapping to the same primary `source.rdb`
//! table) are append-only together. Also defines the core model rule
//! `append-only-cascade-delete` (`WARN_APPEND_ONLY_CASCADE_DELETE`).

use std::collections::HashSet;
use std::sync::Arc;

use serde_json::Value;

use crate::model_rules::{FindingAt, ModelRule, ModelRuleContext, ModelRuleFinding, ModelView};
use crate::naming::{
    NamingCtx, NamingRegistry, PhysicalNaming, primary_rdb_source, resolve_table_name,
    resolve_table_schema, source_is_read_only,
};
use crate::node::{NodeId, Tree};
use crate::rules_check::{Severity, rules_address};
use crate::validate::util::ObjectIndex;

/// A relationship or reference delete rule would cascade-delete rows of an `@appendOnly` entity.
pub const WARN_APPEND_ONLY_CASCADE_DELETE: &str = "WARN_APPEND_ONLY_CASCADE_DELETE";

/// The rule id registered under `metaobjects-core-types`.
pub const APPEND_ONLY_CASCADE_DELETE_RULE_ID: &str = "append-only-cascade-delete";

const TYPE_OBJECT: &str = "object";
const TYPE_RELATIONSHIP: &str = "relationship";
const TYPE_IDENTITY: &str = "identity";
const OBJECT_SUBTYPE_ENTITY: &str = "entity";
const RELATIONSHIP_SUBTYPE_COMPOSITION: &str = "composition";
const RELATIONSHIP_SUBTYPE_AGGREGATION: &str = "aggregation";
const RELATIONSHIP_SUBTYPE_ASSOCIATION: &str = "association";
const IDENTITY_SUBTYPE_REFERENCE: &str = "reference";

const ATTR_APPEND_ONLY: &str = "appendOnly";
const ATTR_DISCRIMINATOR: &str = "discriminator";
const ATTR_RESOURCE: &str = "resource";
const ATTR_ON_DELETE: &str = "onDelete";
const ATTR_OBJECT_REF: &str = "objectRef";
const ATTR_REFERENCES: &str = "references";
const ATTR_ENFORCE: &str = "enforce";
const ATTR_FIELDS: &str = "fields";
const ATTR_SOURCE_REF_FIELD: &str = "sourceRefField";
const ATTR_CARDINALITY: &str = "cardinality";
const ATTR_THROUGH: &str = "through";
const REFERENTIAL_ACTION_CASCADE: &str = "cascade";
const PAIRING_SUFFIXES: [&str; 4] = ["reference", "ref", "id", "key"];

fn has_append_only_attr(tree: &Tree, obj: NodeId) -> bool {
    // ADR-0039: resolving — inherited `@appendOnly: true` counts.
    tree.attr(obj, ATTR_APPEND_ONLY).and_then(Value::as_bool) == Some(true)
}

fn storage_level(tree: &Tree, obj: NodeId) -> NodeId {
    // ADR-0039 sanctioned own: `@discriminator` identifies the hierarchy level owning the table.
    let mut cur = Some(obj);
    let mut visited = Vec::new();
    while let Some(id) = cur {
        if visited.contains(&id) {
            break;
        }
        visited.push(id);
        if tree
            .own_attr(id, ATTR_DISCRIMINATOR)
            .and_then(|a| a.value.as_str())
            .is_some_and(|s| !s.is_empty())
        {
            return id;
        }
        cur = tree.node(id).super_node;
    }
    obj
}

fn is_tph_level(tree: &Tree, obj: NodeId) -> bool {
    let level = storage_level(tree, obj);
    tree.own_attr(level, ATTR_DISCRIMINATOR)
        .and_then(|a| a.value.as_str())
        .is_some_and(|s| !s.is_empty())
}

fn primary_table_key(tree: &Tree, obj: NodeId) -> Option<(String, String, String)> {
    let registry = NamingRegistry::builtin();
    let physical = PhysicalNaming::default();
    let naming = NamingCtx::new(&registry, &physical);
    let src = primary_rdb_source(tree, obj, &naming).ok().flatten()?;
    if source_is_read_only(tree, src) {
        return None;
    }
    let resource = tree
        .attr(src, ATTR_RESOURCE)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let schema = resolve_table_schema(tree, obj, &naming)
        .ok()
        .flatten()
        .unwrap_or_default();
    let table = resolve_table_name(tree, obj, &naming).ok()?;
    if table.is_empty() {
        return None;
    }
    Some((resource, schema, table))
}

/// True for an `object.entity` carrying `@appendOnly: true` (directly or via `extends`), or
/// sharing a table with one (TPH hierarchy or same primary `source.rdb` table).
pub fn is_append_only(tree: &Tree, root: NodeId, obj: NodeId) -> bool {
    let n = tree.node(obj);
    if n.type_name != TYPE_OBJECT || n.sub_type != OBJECT_SUBTYPE_ENTITY {
        return false;
    }
    if has_append_only_attr(tree, obj) {
        return true;
    }
    let obj_tph = is_tph_level(tree, obj).then(|| storage_level(tree, obj));
    let obj_table = (!n.is_abstract)
        .then(|| primary_table_key(tree, obj))
        .flatten();
    if obj_tph.is_none() && obj_table.is_none() {
        return false;
    }
    for &top in tree.own_children(root) {
        let tn = tree.node(top);
        if tn.type_name != TYPE_OBJECT || tn.sub_type != OBJECT_SUBTYPE_ENTITY {
            continue;
        }
        if !has_append_only_attr(tree, top) {
            continue;
        }
        if let Some(level) = obj_tph
            && is_tph_level(tree, top)
            && storage_level(tree, top) == level
        {
            return true;
        }
        if let Some(ref key) = obj_table
            && !tn.is_abstract
            && primary_table_key(tree, top).as_ref() == Some(key)
        {
            return true;
        }
    }
    false
}

fn package_of_key(key: &str) -> &str {
    match key.rfind("::") {
        Some(i) => &key[..i],
        None => "",
    }
}

fn is_own_top_level(model: &ModelView<'_>, top: NodeId) -> bool {
    let key = model.tree.resolution_key(top);
    !model.imported_packages.contains(package_of_key(&key)) && !model.reference_nodes.contains(&key)
}

fn effective_references(tree: &Tree, obj: NodeId) -> Vec<NodeId> {
    // ADR-0039: resolving — inherited `identity.reference` declarations count on concrete entities.
    tree.children(obj)
        .iter()
        .copied()
        .filter(|&c| {
            let n = tree.node(c);
            n.type_name == TYPE_IDENTITY && n.sub_type == IDENTITY_SUBTYPE_REFERENCE
        })
        .collect()
}

fn effective_relationships(tree: &Tree, obj: NodeId) -> Vec<NodeId> {
    // ADR-0039: resolving — inherited `relationship.*` declarations count on concrete entities.
    tree.children(obj)
        .iter()
        .copied()
        .filter(|&c| tree.node(c).type_name == TYPE_RELATIONSHIP)
        .collect()
}

fn all_references_to(
    tree: &Tree,
    index: &ObjectIndex,
    child: NodeId,
    parent: NodeId,
) -> Vec<NodeId> {
    effective_references(tree, child)
        .into_iter()
        .filter(|&c| index.ref_target(tree, c, ATTR_REFERENCES) == Some(parent))
        .collect()
}

fn enforced_references_to(
    tree: &Tree,
    index: &ObjectIndex,
    child: NodeId,
    parent: NodeId,
) -> Vec<NodeId> {
    all_references_to(tree, index, child, parent)
        .into_iter()
        .filter(|&c| tree.attr(c, ATTR_ENFORCE).and_then(Value::as_bool) != Some(false))
        .collect()
}

fn effective_on_delete(tree: &Tree, rel: NodeId) -> Option<&str> {
    if let Some(explicit) = tree
        .attr(rel, ATTR_ON_DELETE)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        return Some(explicit);
    }
    match tree.node(rel).sub_type.as_str() {
        RELATIONSHIP_SUBTYPE_COMPOSITION => Some(REFERENTIAL_ACTION_CASCADE),
        RELATIONSHIP_SUBTYPE_AGGREGATION => Some("set-null"),
        RELATIONSHIP_SUBTYPE_ASSOCIATION => Some("restrict"),
        _ => None,
    }
}

fn ref_fk_field(tree: &Tree, reference: NodeId) -> Option<String> {
    match tree.attr(reference, ATTR_FIELDS)? {
        Value::Array(arr) => arr
            .iter()
            .filter_map(Value::as_str)
            .find(|s| !s.is_empty())
            .map(ToString::to_string),
        Value::String(s) => s
            .split(',')
            .map(str::trim)
            .find(|p| !p.is_empty())
            .map(ToString::to_string),
        _ => None,
    }
}

fn strip_one_suffix(value: &str) -> &str {
    for suffix in PAIRING_SUFFIXES {
        if value.len() > suffix.len() && value.ends_with(suffix) {
            return &value[..value.len() - suffix.len()];
        }
    }
    value
}

fn reference_pairing_keys(tree: &Tree, reference: NodeId) -> HashSet<String> {
    let mut keys = HashSet::new();
    let mut add = |val: &str| {
        if val.is_empty() {
            return;
        }
        let lower = val.to_lowercase();
        let stripped = strip_one_suffix(&lower).to_string();
        keys.insert(lower);
        keys.insert(stripped);
    };
    add(&tree.node(reference).name);
    if let Some(fk) = ref_fk_field(tree, reference) {
        add(&fk);
    }
    keys
}

fn resolve_relationship_reference(
    tree: &Tree,
    index: &ObjectIndex,
    holder: NodeId,
    relationship_name: &str,
    target_entity: NodeId,
    source_ref_field: Option<&str>,
) -> Option<NodeId> {
    let candidates: Vec<NodeId> = effective_references(tree, holder)
        .into_iter()
        .filter(|&r| {
            ref_fk_field(tree, r).is_some()
                && index.ref_target(tree, r, ATTR_REFERENCES) == Some(target_entity)
        })
        .collect();
    if candidates.is_empty() {
        return None;
    }
    if candidates.len() == 1 {
        return Some(candidates[0]);
    }
    if let Some(srf) = source_ref_field.filter(|s| !s.is_empty()) {
        return candidates
            .into_iter()
            .find(|&c| ref_fk_field(tree, c).as_deref() == Some(srf));
    }
    let wanted = relationship_name.to_lowercase();
    let paired: Vec<NodeId> = candidates
        .into_iter()
        .filter(|&c| reference_pairing_keys(tree, c).contains(&wanted))
        .collect();
    (paired.len() == 1).then(|| paired[0])
}

fn find_sibling_relationship(
    tree: &Tree,
    index: &ObjectIndex,
    child: NodeId,
    reference: NodeId,
    parent: NodeId,
) -> Option<NodeId> {
    effective_relationships(tree, child).into_iter().find(|&r| {
        if tree.attr(r, ATTR_THROUGH).is_some() {
            return false;
        }
        if index.ref_target(tree, r, ATTR_OBJECT_REF) != Some(parent) {
            return false;
        }
        let srf = tree.attr(r, ATTR_SOURCE_REF_FIELD).and_then(Value::as_str);
        resolve_relationship_reference(tree, index, child, &tree.node(r).name, parent, srf)
            == Some(reference)
    })
}

fn find_reverse_relationship(
    tree: &Tree,
    index: &ObjectIndex,
    child: NodeId,
    reference: NodeId,
    parent: NodeId,
) -> Option<NodeId> {
    let enforced = enforced_references_to(tree, index, child, parent);
    if enforced.len() != 1 || enforced[0] != reference {
        return None;
    }
    let reverse: Vec<NodeId> = effective_relationships(tree, parent)
        .into_iter()
        .filter(|&r| {
            tree.attr(r, ATTR_THROUGH).is_none()
                && index.ref_target(tree, r, ATTR_OBJECT_REF) == Some(child)
        })
        .collect();
    (reverse.len() == 1).then(|| reverse[0])
}

fn has_non_through_relationship_to(
    tree: &Tree,
    index: &ObjectIndex,
    owner: NodeId,
    target: NodeId,
) -> bool {
    effective_relationships(tree, owner).into_iter().any(|r| {
        tree.attr(r, ATTR_THROUGH).is_none()
            && index.ref_target(tree, r, ATTR_OBJECT_REF) == Some(target)
    })
}

fn finding_for(tree: &Tree, owner: NodeId, member: NodeId, message: String) -> ModelRuleFinding {
    if tree.node(member).parent == Some(owner) {
        ModelRuleFinding::at_node(
            Severity::Warn,
            WARN_APPEND_ONLY_CASCADE_DELETE,
            member,
            message,
        )
    } else {
        ModelRuleFinding {
            severity: Severity::Warn,
            code: WARN_APPEND_ONLY_CASCADE_DELETE.to_string(),
            message,
            at: FindingAt::Path(format!(
                "{}.{}",
                rules_address(tree, owner),
                tree.node(member).name
            )),
        }
    }
}

fn check_enforced_reference(
    tree: &Tree,
    index: &ObjectIndex,
    child: NodeId,
    reference: NodeId,
    out: &mut Vec<ModelRuleFinding>,
) {
    if tree.attr(reference, ATTR_ENFORCE).and_then(Value::as_bool) == Some(false) {
        return;
    }

    let child_name = &tree.node(child).name;

    // Tier 1: explicit `@onDelete` directly on the `identity.reference` governs.
    if let Some(ref_on_delete) = tree
        .attr(reference, ATTR_ON_DELETE)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        if ref_on_delete == REFERENTIAL_ACTION_CASCADE {
            let target_name = index
                .ref_target(tree, reference, ATTR_REFERENCES)
                .map(|t| tree.node(t).name.as_str())
                .or_else(|| {
                    tree.attr(reference, ATTR_REFERENCES)
                        .and_then(Value::as_str)
                })
                .unwrap_or("");
            out.push(finding_for(
                tree,
                child,
                reference,
                format!(
                    "reference \"{}\" on append-only entity \"{child_name}\" sets @onDelete: cascade to \"{target_name}\", which would delete rows of \"{child_name}\" when a \"{target_name}\" is deleted. Set @onDelete: restrict (or no-action) instead.",
                    tree.node(reference).name
                ),
            ));
        }
        return;
    }

    let Some(parent) = index.ref_target(tree, reference, ATTR_REFERENCES) else {
        return;
    };
    if tree.node(parent).type_name != TYPE_OBJECT
        || tree.node(parent).sub_type != OBJECT_SUBTYPE_ENTITY
    {
        return;
    }
    let parent_name = &tree.node(parent).name;

    // Tier 2: correlated sibling relationship on `child` governs over any parent-side relationship.
    if let Some(sibling) = find_sibling_relationship(tree, index, child, reference, parent) {
        if effective_on_delete(tree, sibling) == Some(REFERENTIAL_ACTION_CASCADE) {
            out.push(finding_for(
                tree,
                child,
                sibling,
                format!(
                    "relationship \"{}\" on append-only entity \"{child_name}\" has delete rule \"cascade\" to \"{parent_name}\", which would delete rows of \"{child_name}\" when a \"{parent_name}\" is deleted. Set @onDelete: restrict (or no-action) instead.",
                    tree.node(sibling).name
                ),
            ));
        }
        return;
    }

    // Tier 3: correlated reverse relationship on `parent`.
    if let Some(reverse) = find_reverse_relationship(tree, index, child, reference, parent)
        && effective_on_delete(tree, reverse) == Some(REFERENTIAL_ACTION_CASCADE)
    {
        out.push(finding_for(
            tree,
            parent,
            reverse,
            format!(
                "relationship \"{}\" on \"{parent_name}\" has delete rule \"cascade\" targeting append-only entity \"{child_name}\", which would delete rows of \"{child_name}\" when a \"{parent_name}\" is deleted. Set @onDelete: restrict (or no-action) instead.",
                tree.node(reverse).name
            ),
        ));
    }
}

fn check_conceptual_relationship(
    tree: &Tree,
    root: NodeId,
    index: &ObjectIndex,
    owner: NodeId,
    rel: NodeId,
    out: &mut Vec<ModelRuleFinding>,
) {
    // M:N relationships delegate FKs to the junction entity's own references.
    if tree.attr(rel, ATTR_THROUGH).is_some() {
        return;
    }
    if effective_on_delete(tree, rel) != Some(REFERENTIAL_ACTION_CASCADE) {
        return;
    }
    let Some(target) = index.ref_target(tree, rel, ATTR_OBJECT_REF) else {
        return;
    };
    let target_node = tree.node(target);
    if target_node.type_name != TYPE_OBJECT
        || target_node.sub_type != OBJECT_SUBTYPE_ENTITY
        || target_node.is_abstract
    {
        return;
    }

    // Pairs with any `identity.reference` are governed solely by the FK pass above.
    if !all_references_to(tree, index, owner, target).is_empty()
        || !all_references_to(tree, index, target, owner).is_empty()
    {
        return;
    }

    let card = tree
        .attr(rel, ATTR_CARDINALITY)
        .and_then(Value::as_str)
        .map(str::to_lowercase);
    let to_one = matches!(card.as_deref(), Some("one" | "many-to-one" | "one-to-one"));
    let to_many = matches!(card.as_deref(), Some("many" | "one-to-many"));
    let owner_name = &tree.node(owner).name;
    let target_name = &target_node.name;

    if (to_many || !to_one) && is_append_only(tree, root, target) {
        if has_non_through_relationship_to(tree, index, target, owner) {
            return;
        }
        out.push(finding_for(
            tree,
            owner,
            rel,
            format!(
                "relationship \"{}\" on \"{owner_name}\" has delete rule \"cascade\" targeting append-only entity \"{target_name}\", which would delete rows of \"{target_name}\" when a \"{owner_name}\" is deleted. Set @onDelete: restrict (or no-action) instead.",
                tree.node(rel).name
            ),
        ));
        return;
    }

    if to_one && is_append_only(tree, root, owner) {
        out.push(finding_for(
            tree,
            owner,
            rel,
            format!(
                "relationship \"{}\" on append-only entity \"{owner_name}\" has delete rule \"cascade\" to \"{target_name}\", which would delete rows of \"{owner_name}\" when a \"{target_name}\" is deleted. Set @onDelete: restrict (or no-action) instead.",
                tree.node(rel).name
            ),
        ));
    }
}

struct AppendOnlyCascadeDeleteRule;

impl ModelRule for AppendOnlyCascadeDeleteRule {
    fn id(&self) -> &str {
        APPEND_ONLY_CASCADE_DELETE_RULE_ID
    }

    fn check(
        &self,
        model: &ModelView<'_>,
        _context: &ModelRuleContext,
    ) -> Result<Vec<ModelRuleFinding>, String> {
        let mut out = Vec::new();
        let tree = model.tree;
        let root = model.root;
        let index = ObjectIndex::build(tree, root);

        // ADR-0039: concrete entities hold tables; walk their effective (resolving) references and relationships.
        for &top in tree.own_children(root) {
            if !is_own_top_level(model, top) {
                continue;
            }
            let tn = tree.node(top);
            if tn.type_name != TYPE_OBJECT || tn.sub_type != OBJECT_SUBTYPE_ENTITY || tn.is_abstract
            {
                continue;
            }
            if is_append_only(tree, root, top) {
                for reference in effective_references(tree, top) {
                    check_enforced_reference(tree, &index, top, reference, &mut out);
                }
            }
            for rel in effective_relationships(tree, top) {
                check_conceptual_relationship(tree, root, &index, top, rel, &mut out);
            }
        }
        Ok(out)
    }
}

/// The core `append-only-cascade-delete` model rule.
pub fn append_only_cascade_delete_rule() -> Arc<dyn ModelRule> {
    Arc::new(AppendOnlyCascadeDeleteRule)
}
