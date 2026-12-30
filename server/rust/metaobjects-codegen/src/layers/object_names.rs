//! The object-names walk: which objects of the model get names, what each one's module and
//! constants are called, and what they hold. The `names` generator renders it, so an owned copy
//! of that generator changes the file's shape and keeps calling this walk.
//!
//! Which objects, the same set in every port:
//!
//! - every concrete object, whether or not a table holds it;
//! - an abstract object only when a stored object extends it: that is the one way code reaches
//!   its columns. Any other abstract object is named only through the objects that extend it.
//!
//! What each holds:
//!
//! - its type, subtype, name, full name and field names, always;
//! - its physical names, when it declares or inherits a primary `source.rdb` (#248: a stored
//!   object is one with a source, never one of a particular subtype). A report counts when its
//!   source is a view, the one kind that is read;
//! - its columns and no table, when it has no source but a stored object extends it.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use metaobjects::naming::{
    NamingCtx, NamingRegistry, is_rdb_source, primary_rdb_source, resolve_column_name,
    resolve_flattened_column_name, source_effective_kind, source_is_read_only, source_is_writable,
    source_physical_name, source_role,
};
use metaobjects::node::{NodeId, Tree};
use metaobjects::report_shape::report_shape;
use metaobjects::validate::util::ObjectIndex;

use crate::generator::{ERR_NAME_COLLISION, ERR_UNSUPPORTED, GenContext, GenError};
use crate::names::{crate_name, field_ident, module_name, snake, type_ident};
use crate::plan::{Plan, is_served_read};

/// What a package's names crate is called after its model crate: `acme_shop_names`.
pub const NAMES_SUFFIX: &str = "_names";

const TYPE_OBJECT: &str = "object";
const TYPE_FIELD: &str = "field";
const TYPE_IDENTITY: &str = "identity";
const TYPE_INDEX: &str = "index";
const TYPE_ORIGIN: &str = "origin";
const TYPE_SOURCE: &str = "source";
const OBJECT_ENTITY: &str = "entity";
const OBJECT_REPORT: &str = "report";
const FIELD_OBJECT: &str = "object";
const ATTR_STORAGE: &str = "storage";
const STORAGE_FLATTENED: &str = "flattened";
const ATTR_OBJECT_REF: &str = "objectRef";
const ATTR_SCHEMA: &str = "schema";
const ROLE_PRIMARY: &str = "primary";
const PACKAGE_SEP: &str = "::";

/// One package's names crate.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NamesCrate {
    pub package: String,
    /// Its objects, by module name.
    pub objects: Vec<ObjectNames>,
}

/// One object's names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObjectNames {
    pub node: NodeId,
    /// Its module, the one the model crate gives its type: `shipment`.
    pub module: String,
    pub sub_type: String,
    /// Its short name, unique inside its package: `Shipment`.
    pub name: String,
    /// Its package and name, unique in the whole model: `acme::shipping::Shipment`.
    pub full_name: String,
    /// The physical name (and declared schema) of each source, the primary one first. Empty
    /// when no table holds the object.
    pub sources: Vec<NameConst>,
    /// Each field's name in the model, by constant.
    pub fields: Vec<NameConst>,
    /// Each column's name in the database, by constant.
    pub columns: Vec<NameConst>,
}

/// One constant: `SHIPPED_AT`, `"shipped_at"`, and the node it names, for messages.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NameConst {
    pub ident: String,
    pub value: String,
    pub of: String,
}

/// The constant's name for a model name: `trackingNumber` becomes `TRACKING_NUMBER`.
pub fn const_ident(name: &str) -> String {
    field_ident(name).trim_start_matches("r#").to_uppercase()
}

fn unsupported(e: impl std::fmt::Display) -> GenError {
    GenError::new(ERR_UNSUPPORTED, e.to_string())
}

fn has_primary_source(tree: &Tree, obj: NodeId) -> bool {
    tree.children(obj)
        .iter()
        .any(|&c| is_rdb_source(tree, c) && source_role(tree, c) == ROLE_PRIMARY)
}

/// Whether `obj` declares anything a names module carries. ADR-0039 sanctioned own: the
/// question is what this node declares, not what it can see.
fn declares_names(tree: &Tree, obj: NodeId) -> bool {
    tree.own_children(obj).iter().any(|&c| {
        matches!(
            tree.node(c).type_name.as_str(),
            TYPE_FIELD | TYPE_IDENTITY | TYPE_INDEX
        )
    })
}

/// A stored entity that reads through a view of its own, so its derived fields are columns.
fn is_write_through(tree: &Tree, obj: NodeId) -> bool {
    // ADR-0039 sanctioned own: a read view describes the object that declares it.
    tree.own_children(obj)
        .iter()
        .any(|&c| tree.node(c).type_name == TYPE_SOURCE && source_is_read_only(tree, c))
        && tree
            .children(obj)
            .iter()
            .any(|&c| tree.node(c).type_name == TYPE_SOURCE && source_is_writable(tree, c))
}

/// The objects that `stored` ones extend and that have something to name.
fn stored_ancestors(tree: &Tree, stored: impl IntoIterator<Item = NodeId>) -> HashSet<NodeId> {
    let mut seen = HashSet::new();
    let mut out = HashSet::new();
    for id in stored {
        let mut cur = tree.node(id).super_node;
        while let Some(up) = cur.filter(|&up| seen.insert(up)) {
            if declares_names(tree, up) || has_primary_source(tree, up) {
                out.insert(up);
            }
            cur = tree.node(up).super_node;
        }
    }
    out
}

/// Add `c` to `list`, or refuse two different nodes that take one constant's name.
fn push(list: &mut Vec<NameConst>, c: NameConst, object: &str) -> Result<(), GenError> {
    if let Some(first) = list.iter().find(|k| k.ident == c.ident) {
        if first.value == c.value && first.of == c.of {
            return Ok(());
        }
        return Err(GenError::new(
            ERR_NAME_COLLISION,
            format!(
                "names: {object}: {} and {} both become the constant {}; rename one",
                first.of, c.of, c.ident
            ),
        ));
    }
    list.push(c);
    Ok(())
}

/// The physical names of `obj`'s sources: the primary one's under its kind (`TABLE`, `VIEW`),
/// any other's with its role in front (`REPLICA_VIEW`).
fn source_names(
    tree: &Tree,
    obj: NodeId,
    naming: &NamingCtx<'_>,
    object: &str,
) -> Result<Vec<NameConst>, GenError> {
    // Two primaries at different addresses are refused here, as everywhere else.
    let primary = primary_rdb_source(tree, obj, naming).map_err(unsupported)?;
    let mut others: Vec<NodeId> = tree
        .children(obj)
        .iter()
        .copied()
        .filter(|&c| is_rdb_source(tree, c) && source_role(tree, c) != ROLE_PRIMARY)
        .collect();
    others.sort_by_key(|&c| source_role(tree, c).to_string());
    let mut out = Vec::new();
    for source in primary.into_iter().chain(others) {
        let role = source_role(tree, source);
        let prefix = if role == ROLE_PRIMARY {
            String::new()
        } else {
            format!("{}_", const_ident(role))
        };
        let kind = source_effective_kind(tree, source);
        let value = source_physical_name(tree, source, naming).map_err(unsupported)?;
        // The same words the physical-name attributes use: `@table`, `@view`, `@proc`, ...
        let word = match kind {
            "storedProc" => "proc",
            "tableFunction" => "function",
            other => other,
        };
        push(
            &mut out,
            NameConst {
                ident: format!("{prefix}{}", const_ident(word)),
                of: format!("the {role} source {value:?}"),
                value,
            },
            object,
        )?;
        // Declared only: an absent @schema means the dialect's default.
        if let Some(schema) = tree
            .attr(source, ATTR_SCHEMA)
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            push(
                &mut out,
                NameConst {
                    ident: format!("{prefix}SCHEMA"),
                    value: schema.to_string(),
                    of: format!("the schema {schema:?} of the {role} source"),
                },
                object,
            )?;
        }
    }
    Ok(out)
}

/// How much of an object the database holds.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Form {
    /// A table, a view or a routine.
    Stored,
    /// Columns of the tables that extend it.
    Fragment,
    Unstored,
}

fn object_names(
    tree: &Tree,
    index: &ObjectIndex,
    naming: &NamingCtx<'_>,
    obj: NodeId,
    form: Form,
) -> Result<ObjectNames, GenError> {
    let n = tree.node(obj);
    let full_name = tree.resolution_key(obj);
    let mut out = ObjectNames {
        node: obj,
        module: module_name(&type_ident(&n.name)),
        sub_type: n.sub_type.clone(),
        name: n.name.clone(),
        full_name: full_name.clone(),
        sources: Vec::new(),
        fields: Vec::new(),
        columns: Vec::new(),
    };
    if form == Form::Stored {
        out.sources = source_names(tree, obj, naming, &full_name)?;
    }
    let named = |name: &str, path: &str, value: String| NameConst {
        ident: const_ident(name),
        value,
        of: format!("field {path:?}"),
    };

    // A report declares no field: its fields are derived, and each column is a field's name
    // cased by the project's rule.
    if n.sub_type == OBJECT_REPORT {
        for f in report_shape(tree, index, obj).map_err(unsupported)?.fields {
            push(
                &mut out.fields,
                named(&f.name, &f.name, f.name.clone()),
                &full_name,
            )?;
            if form != Form::Unstored {
                let column = naming
                    .registry
                    .apply_column_naming_strategy(&f.name, &naming.naming.columns)
                    .map_err(unsupported)?;
                push(
                    &mut out.columns,
                    named(&f.name, &f.name, column),
                    &full_name,
                )?;
            }
        }
        sort(&mut out);
        return Ok(out);
    }

    // A derived field of an object read from its table is no column, and neither is one of a
    // base its tables extend.
    let derived_is_column = match form {
        Form::Stored => {
            is_write_through(tree, obj)
                || !primary_rdb_source(tree, obj, naming)
                    .map_err(unsupported)?
                    .is_some_and(|s| source_is_writable(tree, s))
        }
        Form::Fragment => n.sub_type != OBJECT_ENTITY,
        Form::Unstored => false,
    };
    // ADR-0039: resolving, so an inherited field and an inherited @column are both here.
    for &field in tree.children(obj).iter() {
        let f = tree.node(field);
        if f.type_name != TYPE_FIELD {
            continue;
        }
        push(
            &mut out.fields,
            named(&f.name, &f.name, f.name.clone()),
            &full_name,
        )?;
        let derived = tree
            .children(field)
            .iter()
            .any(|&c| tree.node(c).type_name == TYPE_ORIGIN);
        if form == Form::Unstored || (derived && !derived_is_column) {
            continue;
        }
        let flattened = f.sub_type == FIELD_OBJECT
            && tree.attr(field, ATTR_STORAGE).and_then(|v| v.as_str()) == Some(STORAGE_FLATTENED);
        if !flattened {
            let column = resolve_column_name(tree, field, naming).map_err(unsupported)?;
            push(
                &mut out.columns,
                named(&f.name, &f.name, column),
                &full_name,
            )?;
            continue;
        }
        // A flattened value object has no column of its own: each of its members has one.
        let Some(target) = index.ref_target(tree, field, ATTR_OBJECT_REF) else {
            continue;
        };
        for &member in tree.children(target).iter() {
            let m = tree.node(member);
            if m.type_name != TYPE_FIELD {
                continue;
            }
            let column =
                resolve_flattened_column_name(tree, field, member, naming).map_err(unsupported)?;
            push(
                &mut out.columns,
                named(
                    &format!("{}_{}", snake(&f.name), snake(&m.name)),
                    &format!("{}.{}", f.name, m.name),
                    column,
                ),
                &full_name,
            )?;
        }
    }
    sort(&mut out);
    Ok(out)
}

/// By constant name, so the text depends on the model and not on declaration order.
fn sort(o: &mut ObjectNames) {
    o.fields.sort_by(|a, b| a.ident.cmp(&b.ident));
    o.columns.sort_by(|a, b| a.ident.cmp(&b.ident));
}

/// The names crates this run writes, by crate name. A run limited to some objects writes the
/// whole crate of each package that holds one of them.
pub fn names_crates_in(
    ctx: &GenContext<'_>,
    plan: &Plan,
) -> Result<BTreeMap<String, NamesCrate>, GenError> {
    let tree = ctx.tree;
    let registry = NamingRegistry::builtin();
    let naming = NamingCtx::new(&registry, &ctx.collection.physical_naming);
    let index = ObjectIndex::build(tree, ctx.root);
    // An imported value object the model crates carry is in the plan, so its names are here too.
    let planned: HashSet<NodeId> = plan.structs.iter().map(|s| s.node).collect();
    let objects: Vec<NodeId> = tree
        .own_children(ctx.root)
        .iter()
        .copied()
        .filter(|&id| {
            let key = tree.resolution_key(id);
            tree.node(id).type_name == TYPE_OBJECT
                && !ctx.reference_nodes.contains(&key)
                && (ctx.collection.in_scope(&key) || planned.contains(&id))
        })
        .collect();
    let stored = |id: NodeId| {
        has_primary_source(tree, id)
            && (tree.node(id).sub_type != OBJECT_REPORT || is_served_read(tree, id))
    };
    let ancestors = stored_ancestors(
        tree,
        objects
            .iter()
            .copied()
            .filter(|&id| !tree.node(id).is_abstract && stored(id)),
    );

    let mut picked: BTreeSet<String> = BTreeSet::new();
    let mut unknown: BTreeSet<&str> = ctx.entities.iter().map(String::as_str).collect();
    let mut out: BTreeMap<String, NamesCrate> = BTreeMap::new();
    for id in objects {
        let form = if stored(id) {
            Form::Stored
        } else if ancestors.contains(&id) {
            Form::Fragment
        } else {
            Form::Unstored
        };
        if tree.node(id).is_abstract && !ancestors.contains(&id) {
            continue;
        }
        let package = tree.effective_package(id);
        let name = format!("{}{NAMES_SUFFIX}", crate_name(&package));
        if plan.crates.contains_key(&name) {
            return Err(GenError::new(
                ERR_NAME_COLLISION,
                format!("the names crate of {package:?} and a model crate are both {name}"),
            ));
        }
        let o = object_names(tree, &index, &naming, id, form)?;
        for asked in ctx.entities.iter().filter(|e| names_object(e, &o)) {
            unknown.remove(asked.as_str());
            picked.insert(name.clone());
        }
        let c = out.entry(name.clone()).or_insert_with(|| NamesCrate {
            package: package.clone(),
            objects: Vec::new(),
        });
        if c.package != package {
            return Err(GenError::new(
                ERR_NAME_COLLISION,
                format!(
                    "the packages '{}' and '{package}' both become the crate {name}",
                    c.package
                ),
            ));
        }
        if let Some(first) = c.objects.iter().find(|k| k.module == o.module) {
            return Err(GenError::new(
                ERR_NAME_COLLISION,
                format!(
                    "names: {} and {} both become the module {} of the crate {name}; rename one",
                    first.full_name, o.full_name, o.module
                ),
            ));
        }
        c.objects.push(o);
    }
    if let Some(name) = unknown.first() {
        return Err(unsupported(format!("no object named {name}")));
    }
    if !ctx.entities.is_empty() {
        out.retain(|name, _| picked.contains(name));
    }
    for c in out.values_mut() {
        c.objects.sort_by(|a, b| a.module.cmp(&b.module));
    }
    Ok(out)
}

/// Whether `asked`, from the command line, names `o`: its full name, its short name, or
/// `::Name` for an object of no package.
fn names_object(asked: &str, o: &ObjectNames) -> bool {
    match asked.strip_prefix(PACKAGE_SEP) {
        Some(key) => o.full_name == key,
        None => o.full_name == asked || o.name == asked,
    }
}
