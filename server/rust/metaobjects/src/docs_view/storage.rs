//! The docs view's `storage` section: the tables and views the model declares, named by the
//! port's own naming helpers (`docs/features/docs-view.md`, "storage").
//!
//! Model-only, as TypeScript's `buildStorage` (`docs-view/storage.ts`) is when it has no
//! expected schema: a table per concrete object whose primary source is a writable, managed
//! table (abstract bases and sourceless values have none; a TPH subtype shares its base's
//! table and adds its own columns after the base's, nullable; an entity extending a stored
//! entity shares that entity's table and adds none), a view per object whose primary
//! source is a view. The physical facts (SQL type, default, indexes, checks, constraint names,
//! referential actions) are `null` here: only the TypeScript run fills them.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use serde_json::{Value, json};

use super::{ATTR_DESCRIPTION, Build, DOT, TYPE_FIELD, str_attr};
use crate::loader::split_child_tail;
use crate::naming::{
    NamingCtx, primary_rdb_source, resolve_column_name, resolve_flattened_column_name,
    source_effective_kind, source_is_writable, source_physical_name,
};
use crate::node::NodeId;
use crate::parser::TYPE_OBJECT;
use crate::shared_table::shared_table_base;

const TYPE_IDENTITY: &str = "identity";
const TYPE_ORIGIN: &str = "origin";
const TYPE_VALIDATOR: &str = "validator";
const SUBTYPE_PRIMARY: &str = "primary";
const SUBTYPE_REFERENCE: &str = "reference";
const SUBTYPE_REQUIRED: &str = "required";
const SUBTYPE_OBJECT: &str = "object";
const KIND_VIEW: &str = "view";
const ATTR_DISCRIMINATOR: &str = "discriminator";
const ATTR_DISCRIMINATOR_VALUE: &str = "discriminatorValue";
const ATTR_OBJECT_REF: &str = "objectRef";
const ATTR_REQUIRED: &str = "required";
const ATTR_STORAGE: &str = "storage";
const ATTR_SCHEMA: &str = "schema";
const ATTR_UNMANAGED: &str = "unmanaged";
const ATTR_FIELDS: &str = "fields";
const ATTR_GENERATION: &str = "generation";
const ATTR_ENFORCE: &str = "enforce";
const ATTR_REFERENCES: &str = "references";
const STORAGE_FLATTENED: &str = "flattened";
const GENERATION_INCREMENT: &str = "increment";
const GENERATION_UUID: &str = "uuid";

/// A column before its field is linked.
struct RawColumn {
    name: String,
    nullable: bool,
    identity: String,
    description: String,
}

/// The field behind a column: its owner object and the field node.
type Mapping = (NodeId, NodeId);

/// A foreign key, before it is written as JSON.
#[derive(PartialEq, Eq)]
struct Fk {
    columns: Vec<String>,
    ref_table: String,
    ref_columns: Vec<String>,
}

/// JavaScript's string order: by UTF-16 code unit.
fn by_code_unit(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn key(name: &str, schema: &str) -> String {
    if schema.is_empty() {
        name.to_string()
    } else {
        format!("{schema}.{name}")
    }
}

impl Build<'_> {
    fn ctx(&self) -> NamingCtx<'_> {
        NamingCtx::new(self.registry, self.naming)
    }

    fn column_name(&self, field: NodeId) -> String {
        resolve_column_name(self.tree, field, &self.ctx())
            .unwrap_or_else(|_| self.tree.node(field).name.clone())
    }

    /// The column of the object's field `name`, or `name` through the column strategy.
    fn column_of(&self, obj: NodeId, name: &str) -> String {
        match self.find_field(obj, name) {
            Some(f) => self.column_name(f),
            None => self
                .registry
                .apply_column_naming_strategy(name, &self.naming.columns)
                .unwrap_or_else(|_| name.to_string()),
        }
    }

    fn fields_of(&self, obj: NodeId) -> Vec<NodeId> {
        self.tree
            .children(obj)
            .iter()
            .copied()
            .filter(|&c| self.tree.node(c).type_name == TYPE_FIELD)
            .collect()
    }

    fn find_field(&self, obj: NodeId, name: &str) -> Option<NodeId> {
        self.fields_of(obj)
            .into_iter()
            .find(|&f| self.tree.node(f).name == name)
    }

    fn is_required(&self, field: NodeId) -> bool {
        // ADR-0039: resolving. @required and validator.required may be inherited via extends.
        if self.tree.attr(field, ATTR_REQUIRED) == Some(&Value::Bool(true)) {
            return true;
        }
        self.tree.children(field).iter().any(|&c| {
            let n = self.tree.node(c);
            n.type_name == TYPE_VALIDATOR && n.sub_type == SUBTYPE_REQUIRED
        })
    }

    fn is_derived(&self, field: NodeId) -> bool {
        // ADR-0039 own (category 4): origin.* never inherits (ADR-0029).
        self.tree
            .own_children(field)
            .iter()
            .any(|&c| self.tree.node(c).type_name == TYPE_ORIGIN)
    }

    /// The `@discriminator`-bearing ANCESTOR of `entity`.
    fn discriminator_base(&self, entity: NodeId) -> Option<NodeId> {
        let mut seen = vec![entity];
        let mut cur = self.tree.node(entity).super_node;
        while let Some(a) = cur {
            if seen.contains(&a) {
                break;
            }
            seen.push(a);
            // ADR-0039 sanctioned own: an explicit super-resolution walk reads each ancestor's
            // own attr.
            if self
                .tree
                .own_attr(a, ATTR_DISCRIMINATOR)
                .is_some_and(|x| !x.value.is_null())
            {
                return Some(a);
            }
            cur = self.tree.node(a).super_node;
        }
        None
    }

    fn is_tph_subtype(&self, entity: NodeId) -> bool {
        self.tree.attr(entity, ATTR_DISCRIMINATOR_VALUE).is_some()
            && self.discriminator_base(entity).is_some()
    }

    fn tph_concrete_subtypes(&self, base: NodeId, objects: &[NodeId]) -> Vec<NodeId> {
        if self.tree.attr(base, ATTR_DISCRIMINATOR).is_none() {
            return Vec::new();
        }
        objects
            .iter()
            .copied()
            .filter(|&o| {
                !super::is_abstract(self.tree, o)
                    && self.tree.attr(o, ATTR_DISCRIMINATOR_VALUE).is_some()
                    && self.discriminator_base(o) == Some(base)
            })
            .collect()
    }

    fn identity_fields(&self, identity: NodeId) -> Vec<String> {
        match self.tree.attr(identity, ATTR_FIELDS) {
            Some(Value::String(s)) => s
                .split(',')
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .map(str::to_string)
                .collect(),
            Some(Value::Array(items)) => items.iter().map(crate::json::js_display).collect(),
            _ => Vec::new(),
        }
    }

    fn primary_identity(&self, obj: NodeId) -> Option<NodeId> {
        self.tree.children(obj).iter().copied().find(|&c| {
            let n = self.tree.node(c);
            n.type_name == TYPE_IDENTITY && n.sub_type == SUBTYPE_PRIMARY
        })
    }

    fn is_flattened(&self, field: NodeId) -> bool {
        self.tree.node(field).sub_type == SUBTYPE_OBJECT
            && self.tree.attr(field, ATTR_STORAGE).and_then(Value::as_str)
                == Some(STORAGE_FLATTENED)
    }

    /// The object a reference attribute resolved to (`refTarget`): none for a list value.
    fn ref_target(&self, n: NodeId, attr: &str) -> Option<NodeId> {
        if !matches!(self.tree.attr(n, attr), Some(Value::String(_))) {
            return None;
        }
        let target = self.declaring_targets(n, attr).first().copied().flatten()?;
        (self.tree.node(target).type_name == TYPE_OBJECT).then_some(target)
    }

    fn raw_column(&self, field: NodeId, is_pk: bool, generation: &str, name: String) -> RawColumn {
        RawColumn {
            name,
            nullable: !is_pk && !self.is_required(field),
            identity: if is_pk
                && (generation == GENERATION_INCREMENT || generation == GENERATION_UUID)
            {
                generation.to_string()
            } else {
                String::new()
            },
            description: str_attr(self.tree, field, ATTR_DESCRIPTION),
        }
    }

    fn field_columns(&self, field: NodeId, is_pk: bool, generation: &str) -> Vec<RawColumn> {
        if self.is_flattened(field) {
            let Some(target) = self.ref_target(field, ATTR_OBJECT_REF) else {
                return Vec::new();
            };
            return self
                .fields_of(target)
                .into_iter()
                .map(|nested| {
                    let name = resolve_flattened_column_name(self.tree, field, nested, &self.ctx())
                        .unwrap_or_else(|_| self.tree.node(nested).name.clone());
                    self.raw_column(nested, false, "", name)
                })
                .collect();
        }
        vec![self.raw_column(field, is_pk, generation, self.column_name(field))]
    }

    /// The referenced key's columns: an explicit dotted tail on `@references`, else the
    /// target's primary identity (its first field), else `id`.
    fn target_columns(&self, reference: NodeId, target: NodeId) -> Vec<String> {
        let tail = match self.tree.attr(reference, ATTR_REFERENCES) {
            Some(Value::String(raw)) => split_child_tail(raw).1.to_string(),
            _ => String::new(),
        };
        let tail = tail.strip_prefix(DOT).unwrap_or(&tail);
        let mut names: Vec<String> = tail
            .split(',')
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(str::to_string)
            .collect();
        if names.is_empty() {
            let pk = self
                .primary_identity(target)
                .map(|i| self.identity_fields(i))
                .unwrap_or_default();
            names = vec![pk.into_iter().next().unwrap_or_else(|| "id".to_string())];
        }
        names.iter().map(|n| self.column_of(target, n)).collect()
    }

    fn foreign_keys(
        &self,
        entity: NodeId,
        objects: &[NodeId],
        table_of: &HashMap<NodeId, String>,
    ) -> Vec<Fk> {
        let is_ref = |c: NodeId| {
            let n = self.tree.node(c);
            n.type_name == TYPE_IDENTITY && n.sub_type == SUBTYPE_REFERENCE
        };
        let mut refs: Vec<(NodeId, NodeId)> = self
            .tree
            .children(entity)
            .iter()
            .copied()
            .filter(|&c| is_ref(c))
            .map(|c| (entity, c))
            .collect();
        if self.tree.attr(entity, ATTR_DISCRIMINATOR).is_some() {
            let base_names: HashSet<String> = refs
                .iter()
                .map(|&(_, r)| self.tree.node(r).name.clone())
                .collect();
            for sub in self.tph_concrete_subtypes(entity, objects) {
                for &c in self.tree.children(sub).iter() {
                    if is_ref(c) && !base_names.contains(&self.tree.node(c).name) {
                        refs.push((sub, c));
                    }
                }
            }
        }
        let mut fks: Vec<Fk> = Vec::new();
        for (holder, reference) in refs {
            // A logical-only reference is no constraint.
            if self.tree.attr(reference, ATTR_ENFORCE) == Some(&Value::Bool(false)) {
                continue;
            }
            let Some(target) = self.ref_target(reference, ATTR_REFERENCES) else {
                continue;
            };
            let Some(ref_table) = table_of.get(&target).filter(|t| !t.is_empty()) else {
                continue;
            };
            let names = self.identity_fields(reference);
            if names.is_empty() {
                continue;
            }
            let fk = Fk {
                columns: names.iter().map(|n| self.column_of(holder, n)).collect(),
                ref_table: ref_table.clone(),
                ref_columns: self.target_columns(reference, target),
            };
            // Two subtypes may declare the same column: one constraint.
            if !fks.contains(&fk) {
                fks.push(fk);
            }
        }
        fks
    }

    /// The link to `field` as a member of the top-level `owner`: its own row of an inherited
    /// one, or null.
    fn member_link(&self, owner: NodeId, field: NodeId) -> Value {
        let row = self.canonical.get(&owner).and_then(|&top| {
            self.walked[top]
                .children
                .iter()
                .copied()
                .find(|&c| self.walked[c].node == field)
        });
        row.map_or(Value::Null, |w| self.link(w))
    }

    fn object_link(&self, obj: NodeId) -> Value {
        self.link_to(Some(obj), &self.tree.node(obj).name)
    }

    fn schema_of(&self, source: NodeId) -> String {
        str_attr(self.tree, source, ATTR_SCHEMA)
    }

    pub(super) fn storage(&self) -> Value {
        let tree = self.tree;
        let ctx = self.ctx();
        let objects: Vec<NodeId> = tree
            .children(self.root)
            .iter()
            .copied()
            .filter(|&c| tree.node(c).type_name == TYPE_OBJECT)
            .collect();
        let primary = |o: NodeId| primary_rdb_source(tree, o, &ctx).ok().flatten();
        let name_of = |s: NodeId| source_physical_name(tree, s, &ctx).unwrap_or_default();

        // Pass 1: which objects own a table, and which are only a foreign-key target.
        let mut entities: Vec<(NodeId, NodeId)> = Vec::new();
        let mut target_only: Vec<(NodeId, NodeId)> = Vec::new();
        // Objects whose rows live in another object's table: TPH members and table-sharing
        // extensions.
        let mut sharers: Vec<(NodeId, NodeId)> = Vec::new();
        let is_writable_source = |c: NodeId| source_is_writable(tree, c);
        for &obj in &objects {
            let base = self.discriminator_base(obj);
            if let Some(base) = base
                && (super::is_abstract(tree, obj) || self.is_tph_subtype(obj))
            {
                sharers.push((obj, base));
                continue;
            }
            if super::is_abstract(tree, obj) {
                continue;
            }
            if !tree.children(obj).iter().any(|&c| is_writable_source(c)) {
                continue;
            }
            let Some(source) = primary(obj) else {
                continue;
            };
            // ADR-0039 sanctioned own: @unmanaged is read off the object's OWN writable source.
            let own = tree
                .own_children(obj)
                .iter()
                .copied()
                .find(|&c| is_writable_source(c));
            if own.is_some_and(|o| tree.attr(o, ATTR_UNMANAGED) == Some(&Value::Bool(true))) {
                target_only.push((obj, source));
                continue;
            }
            if let Some(owner) = shared_table_base(tree, obj, &ctx) {
                sharers.push((obj, owner));
                continue;
            }
            entities.push((obj, source));
        }
        let mut table_of: HashMap<NodeId, String> = entities
            .iter()
            .chain(target_only.iter())
            .map(|&(o, s)| (o, name_of(s)))
            .collect();
        for &(member, base) in &sharers {
            if let Some(name) = table_of.get(&base).cloned()
                && !table_of.contains_key(&member)
            {
                table_of.insert(member, name);
            }
        }

        // Every object at each storage key, in declaration order.
        let mut at_key: HashMap<String, Vec<NodeId>> = HashMap::new();
        for &obj in &objects {
            if let Some(source) = primary(obj) {
                at_key
                    .entry(key(&name_of(source), &self.schema_of(source)))
                    .or_default()
                    .push(obj);
            }
        }
        // The column to declaring field map: the first writer wins on a shared table.
        let field_of = |k: &str| -> Vec<(String, Mapping)> {
            let mut out: Vec<(String, Mapping)> = Vec::new();
            let mut seen: HashSet<String> = HashSet::new();
            for &obj in at_key.get(k).into_iter().flatten() {
                for field in self.fields_of(obj) {
                    let column = self.column_name(field);
                    if seen.insert(column.clone()) {
                        out.push((column, (obj, field)));
                    }
                }
            }
            out
        };
        let concrete_links = |k: &str| -> Vec<Value> {
            at_key
                .get(k)
                .into_iter()
                .flatten()
                .filter(|&&o| !super::is_abstract(tree, o))
                .map(|&o| self.object_link(o))
                .collect()
        };

        let mut tables: Vec<(String, Value)> = Vec::new();
        let mut keys: HashSet<String> = HashSet::new();
        for &(entity, source) in &entities {
            let identity = self.primary_identity(entity);
            let pk_names = identity
                .map(|i| self.identity_fields(i))
                .unwrap_or_default();
            let generation = identity
                .and_then(|i| tree.attr(i, ATTR_GENERATION))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let mut raw: Vec<RawColumn> = Vec::new();
            for field in self.fields_of(entity) {
                if self.is_derived(field) {
                    continue;
                }
                let is_pk = pk_names.contains(&tree.node(field).name);
                raw.extend(self.field_columns(field, is_pk, if is_pk { &generation } else { "" }));
            }
            if tree.attr(entity, ATTR_DISCRIMINATOR).is_some() {
                let mut existing: HashSet<String> = raw.iter().map(|c| c.name.clone()).collect();
                let base_fields: HashSet<String> = self
                    .fields_of(entity)
                    .iter()
                    .map(|&f| tree.node(f).name.clone())
                    .collect();
                for sub in self.tph_concrete_subtypes(entity, &objects) {
                    for field in self.fields_of(sub) {
                        if base_fields.contains(&tree.node(field).name) || self.is_derived(field) {
                            continue;
                        }
                        let mut col = self.raw_column(field, false, "", self.column_name(field));
                        if existing.contains(&col.name) {
                            continue;
                        }
                        // A row of any other subtype stores NULL here.
                        col.nullable = true;
                        existing.insert(col.name.clone());
                        raw.push(col);
                    }
                }
            }
            let schema = self.schema_of(source);
            let name = name_of(source);
            let k = key(&name, &schema);
            let mapping: HashMap<String, Mapping> = field_of(&k).into_iter().collect();
            let columns: Vec<Value> = raw
                .iter()
                .map(|c| {
                    json!({
                        "name": c.name,
                        "field": mapping
                            .get(&c.name)
                            .map_or(Value::Null, |&(o, f)| self.member_link(o, f)),
                        "nullable": c.nullable,
                        "identity": c.identity,
                        "description": c.description,
                        "sqlType": Value::Null,
                        "default": Value::Null,
                    })
                })
                .collect();
            let fks: Vec<Value> = self
                .foreign_keys(entity, &objects, &table_of)
                .into_iter()
                .map(|f| {
                    json!({
                        "columns": f.columns,
                        "refTable": f.ref_table,
                        "refColumns": f.ref_columns,
                        "name": Value::Null,
                        "onDelete": Value::Null,
                        "onUpdate": Value::Null,
                    })
                })
                .collect();
            tables.push((
                name.clone(),
                json!({
                    "name": name,
                    "schema": schema,
                    "declaredBy": self.object_link(entity),
                    "objects": concrete_links(&k),
                    "description": str_attr(tree, entity, ATTR_DESCRIPTION),
                    "primaryKey": pk_names.iter().map(|n| self.column_of(entity, n)).collect::<Vec<_>>(),
                    "columns": columns,
                    "foreignKeys": fks,
                    "indexes": Value::Null,
                    "checks": Value::Null,
                }),
            ));
            keys.insert(k);
        }

        let mut views: Vec<(String, Value)> = Vec::new();
        for &obj in &objects {
            if super::is_abstract(tree, obj) {
                continue;
            }
            let Some(source) = primary(obj) else {
                continue;
            };
            if source_effective_kind(tree, source) != KIND_VIEW {
                continue;
            }
            let schema = self.schema_of(source);
            let name = name_of(source);
            let k = key(&name, &schema);
            if !keys.insert(k.clone()) {
                continue;
            }
            let columns: Vec<Value> = field_of(&k)
                .into_iter()
                .map(|(n, (o, f))| json!({ "name": n, "field": self.member_link(o, f) }))
                .collect();
            views.push((
                name.clone(),
                json!({
                    "name": name,
                    "schema": schema,
                    "declaredBy": self.object_link(obj),
                    "objects": concrete_links(&k),
                    "columns": columns,
                }),
            ));
        }

        tables.sort_by(|a, b| by_code_unit(&a.0, &b.0));
        views.sort_by(|a, b| by_code_unit(&a.0, &b.0));
        json!({
            "physical": false,
            "dialect": "",
            "tables": tables.into_iter().map(|t| t.1).collect::<Vec<_>>(),
            "views": views.into_iter().map(|t| t.1).collect::<Vec<_>>(),
        })
    }
}
