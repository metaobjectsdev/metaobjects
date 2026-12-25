//! Append-only objects (ADR-0074): an `object.entity` carrying `@appendOnly: true`.
//!
//! Inherited via `extends` like any attribute (ADR-0039 resolving accessor), and objects that
//! share one table (a TPH hierarchy or two entities mapping to the same primary `source.rdb`
//! table) are append-only together. Also defines the core model rule
//! `append-only-cascade-delete` (`WARN_APPEND_ONLY_CASCADE_DELETE`).

use std::sync::Arc;

use serde_json::Value;

use crate::model_rules::{ModelRule, ModelRuleContext, ModelRuleFinding, ModelView};
use crate::naming::{
    NamingCtx, NamingRegistry, PhysicalNaming, primary_rdb_source, resolve_table_name,
    resolve_table_schema, source_is_read_only,
};
use crate::node::{NodeId, Tree};
use crate::rules_check::Severity;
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
const IDENTITY_SUBTYPE_REFERENCE: &str = "reference";

const ATTR_APPEND_ONLY: &str = "appendOnly";
const ATTR_DISCRIMINATOR: &str = "discriminator";
const ATTR_RESOURCE: &str = "resource";
const ATTR_ON_DELETE: &str = "onDelete";
const ATTR_OBJECT_REF: &str = "objectRef";
const ATTR_REFERENCES: &str = "references";
const ATTR_ENFORCE: &str = "enforce";
const ATTR_CARDINALITY: &str = "cardinality";
const ATTR_THROUGH: &str = "through";
const REFERENTIAL_ACTION_CASCADE: &str = "cascade";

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

fn references_to(
    tree: &Tree,
    index: &ObjectIndex,
    child: NodeId,
    parent: NodeId,
) -> Vec<NodeId> {
    // ADR-0039: resolving, an inherited `identity.reference` is a foreign key too.
    tree.children(child)
        .iter()
        .copied()
        .filter(|&c| {
            let n = tree.node(c);
            n.type_name == TYPE_IDENTITY
                && n.sub_type == IDENTITY_SUBTYPE_REFERENCE
                && tree.attr(c, ATTR_ENFORCE).and_then(Value::as_bool) != Some(false)
                && index.ref_target(tree, c, ATTR_REFERENCES) == Some(parent)
        })
        .collect()
}

/// True when every enforced FK from `child` to `parent` overrides `@onDelete` away from cascade.
fn overridden_away_from_cascade(
    tree: &Tree,
    index: &ObjectIndex,
    child: NodeId,
    parent: NodeId,
) -> bool {
    let refs = references_to(tree, index, child, parent);
    !refs.is_empty()
        && refs.iter().all(|&r| {
            tree.attr(r, ATTR_ON_DELETE)
                .and_then(Value::as_str)
                .is_some_and(|a| !a.is_empty() && a != REFERENTIAL_ACTION_CASCADE)
        })
}

fn check_relationship(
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
    let n = tree.node(rel);
    let explicit = tree
        .attr(rel, ATTR_ON_DELETE)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let effective = explicit.or((n.sub_type == RELATIONSHIP_SUBTYPE_COMPOSITION)
        .then_some(REFERENTIAL_ACTION_CASCADE));
    if effective != Some(REFERENTIAL_ACTION_CASCADE) {
        return;
    }
    let Some(target) = index.ref_target(tree, rel, ATTR_OBJECT_REF) else {
        return;
    };
    if tree.node(target).sub_type != OBJECT_SUBTYPE_ENTITY {
        return;
    }

    let card = tree
        .attr(rel, ATTR_CARDINALITY)
        .and_then(Value::as_str)
        .map(str::to_lowercase);
    let to_one = matches!(card.as_deref(), Some("one" | "many-to-one" | "one-to-one"));
    let to_many = matches!(card.as_deref(), Some("many" | "one-to-many"));
    let owner_holds_fk = !references_to(tree, index, owner, target).is_empty();
    let target_holds_fk = !references_to(tree, index, target, owner).is_empty();
    let owner_name = &tree.node(owner).name;
    let target_name = &tree.node(target).name;

    // Parent-side relationship: deleting `owner` would cascade-delete rows of append-only `target`.
    let parent_to_child =
        to_many || (target_holds_fk && !owner_holds_fk) || (!to_one && !owner_holds_fk);
    if parent_to_child
        && is_append_only(tree, root, target)
        && !overridden_away_from_cascade(tree, index, target, owner)
    {
        out.push(ModelRuleFinding::at_node(
            Severity::Warn,
            WARN_APPEND_ONLY_CASCADE_DELETE,
            rel,
            format!(
                "relationship \"{}\" on \"{owner_name}\" has delete rule \"cascade\" targeting append-only entity \"{target_name}\", which would delete rows of \"{target_name}\" when a \"{owner_name}\" is deleted. Set @onDelete: restrict (or no-action) instead.",
                n.name
            ),
        ));
        return;
    }

    // Child-side relationship: deleting `target` would cascade-delete rows of append-only `owner`.
    let child_to_parent =
        (to_one && (!target_holds_fk || owner_holds_fk)) || (owner_holds_fk && !to_many);
    if child_to_parent
        && is_append_only(tree, root, owner)
        && !overridden_away_from_cascade(tree, index, owner, target)
    {
        out.push(ModelRuleFinding::at_node(
            Severity::Warn,
            WARN_APPEND_ONLY_CASCADE_DELETE,
            rel,
            format!(
                "relationship \"{}\" on append-only entity \"{owner_name}\" has delete rule \"cascade\" to \"{target_name}\", which would delete rows of \"{owner_name}\" when a \"{target_name}\" is deleted. Set @onDelete: restrict (or no-action) instead.",
                n.name
            ),
        ));
    }
}

fn check_reference(
    tree: &Tree,
    index: &ObjectIndex,
    owner: NodeId,
    reference: NodeId,
    out: &mut Vec<ModelRuleFinding>,
) {
    if tree.attr(reference, ATTR_ENFORCE).and_then(Value::as_bool) == Some(false)
        || tree.attr(reference, ATTR_ON_DELETE).and_then(Value::as_str)
            != Some(REFERENTIAL_ACTION_CASCADE)
    {
        return;
    }
    let target_name = index
        .ref_target(tree, reference, ATTR_REFERENCES)
        .map(|t| tree.node(t).name.as_str())
        .or_else(|| {
            tree.attr(reference, ATTR_REFERENCES)
                .and_then(Value::as_str)
        })
        .unwrap_or("");
    let owner_name = &tree.node(owner).name;
    out.push(ModelRuleFinding::at_node(
        Severity::Warn,
        WARN_APPEND_ONLY_CASCADE_DELETE,
        reference,
        format!(
            "reference \"{}\" on append-only entity \"{owner_name}\" sets @onDelete: cascade to \"{target_name}\", which would delete rows of \"{owner_name}\" when a \"{target_name}\" is deleted. Set @onDelete: restrict (or no-action) instead.",
            tree.node(reference).name
        ),
    ));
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

        // ADR-0039 sanctioned own: report each relationship / reference once on its declaring object.
        for &top in tree.own_children(root) {
            if !is_own_top_level(model, top) {
                continue;
            }
            let tn = tree.node(top);
            if tn.type_name != TYPE_OBJECT || tn.sub_type != OBJECT_SUBTYPE_ENTITY {
                continue;
            }
            let owner_append_only = is_append_only(tree, root, top);

            for &child in tree.own_children(top) {
                let cn = tree.node(child);
                if cn.type_name == TYPE_RELATIONSHIP {
                    check_relationship(tree, root, &index, top, child, &mut out);
                } else if owner_append_only
                    && cn.type_name == TYPE_IDENTITY
                    && cn.sub_type == IDENTITY_SUBTYPE_REFERENCE
                {
                    check_reference(tree, &index, top, child, &mut out);
                }
            }
        }
        Ok(out)
    }
}

/// The core `append-only-cascade-delete` model rule.
pub fn append_only_cascade_delete_rule() -> Arc<dyn ModelRule> {
    Arc::new(AppendOnlyCascadeDeleteRule)
}
