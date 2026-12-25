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
            if tree.node(top).type_name != TYPE_OBJECT {
                continue;
            }
            let owner_name = &tree.node(top).name;
            let owner_append_only = is_append_only(tree, root, top);

            for &child in tree.own_children(top) {
                let cn = tree.node(child);
                if cn.type_name == TYPE_RELATIONSHIP {
                    let explicit = tree.attr(child, ATTR_ON_DELETE).and_then(Value::as_str);
                    let effective = match explicit {
                        Some(v) => Some(v),
                        None if cn.sub_type == RELATIONSHIP_SUBTYPE_COMPOSITION => {
                            Some(REFERENTIAL_ACTION_CASCADE)
                        }
                        None => None,
                    };
                    if effective != Some(REFERENTIAL_ACTION_CASCADE) {
                        continue;
                    }
                    let Some(target) = index.ref_target(tree, child, ATTR_OBJECT_REF) else {
                        continue;
                    };
                    if !is_append_only(tree, root, target) {
                        continue;
                    }
                    let target_name = &tree.node(target).name;
                    let why = if explicit.is_some() {
                        "declares @onDelete: \"cascade\""
                    } else {
                        "is a relationship.composition (default @onDelete: \"cascade\")"
                    };
                    out.push(ModelRuleFinding::at_node(
                        Severity::Warn,
                        WARN_APPEND_ONLY_CASCADE_DELETE,
                        child,
                        format!(
                            "relationship \"{}\" on \"{owner_name}\" {why} targeting @appendOnly entity \"{target_name}\"; deleting a parent row would cascade-delete append-only rows. Set @onDelete: \"restrict\" or \"setNull\" (or use relationship.association).",
                            cn.name
                        ),
                    ));
                } else if cn.type_name == TYPE_IDENTITY
                    && cn.sub_type == IDENTITY_SUBTYPE_REFERENCE
                    && owner_append_only
                {
                    if tree.attr(child, ATTR_ON_DELETE).and_then(Value::as_str)
                        != Some(REFERENTIAL_ACTION_CASCADE)
                    {
                        continue;
                    }
                    let target = tree
                        .attr(child, ATTR_REFERENCES)
                        .and_then(Value::as_str)
                        .unwrap_or("its parent");
                    out.push(ModelRuleFinding::at_node(
                        Severity::Warn,
                        WARN_APPEND_ONLY_CASCADE_DELETE,
                        child,
                        format!(
                            "identity.reference \"{}\" on @appendOnly entity \"{owner_name}\" declares @onDelete: \"cascade\" to \"{target}\"; deleting a parent row would cascade-delete append-only rows. Set @onDelete: \"restrict\" or \"setNull\".",
                            cn.name
                        ),
                    ));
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
