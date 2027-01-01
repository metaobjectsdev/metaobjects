//! The service walk: the operations a package's service crate holds (each stored entity's
//! derived operations, its lifecycle commands, the package's declared operations) with their
//! permission points, moves and stamps. The `service` generator renders it, and the
//! `service-routes` transport mounts the same walk, so the two agree by construction and an
//! owned copy of either keeps calling it.

use std::collections::{BTreeMap, BTreeSet};

use metaobjects::config::{ApiGuardMode, RulesLifecycleCreate, RulesPermissionNames};
use metaobjects::node::{NodeId, Tree};
use metaobjects::rules_names::{OperationKind, RulesNamesOperation};
use metaobjects::validate::util::ObjectIndex;

pub use metaobjects::systems_rules::call_only_apis_of;

use crate::entity::{
    Qualifier, provided_validate_fn_name, referenced_provided_vos, validate_provided_item,
};
use crate::generator::{ERR_NAME_COLLISION, ERR_UNSUPPORTED, GenContext, GenError};
use crate::layers::rules::{
    EntityNames, RULES_SUFFIX, RulesCrate, crud_permission_name, rules_crates_in,
};
use crate::layers::store::{StoredCrate, StoredEntity, stored_crates_in};
use crate::names::{field_ident, pascal, snake, type_ident};
use crate::plan::{FieldPlan, Plan, Presence, ProvidedStructPlan, StructPlan, Ty};
use crate::writer::item;

pub use crate::plan::{CONTRACT_SUFFIX, SERVICE_CRATE, SERVICE_SUFFIX};

const ATTR_INPUT_REF: &str = "inputRef";
const ATTR_OUTPUT_REF: &str = "outputRef";
const ATTR_MANY: &str = "many";
const ATTR_PUBLIC: &str = "public";
const ATTR_PERMISSION: &str = "permission";
const ATTR_AUTO_SET: &str = "autoSet";
const AUTO_SET_ON_UPDATE: &str = "onUpdate";

// ---- the walk --------------------------------------------------------------------------------

/// A transition's derived command on an entity.
pub struct ServiceCommand {
    /// The method: `<transition>_<type>`.
    pub function: String,
    /// The operation name events carry: `<transition><Entity>`.
    pub operation: String,
    pub transition: ServiceMove,
    /// The permission variant it asks about; `None` when the transition is `@public`.
    pub permission: Option<String>,
}

/// One move of a lifecycle, by the rules crate's names.
pub struct ServiceMove {
    pub name: String,
    /// The lifecycle field's wire name and its member on the row.
    pub field: String,
    /// The lifecycle field's name in the model, as the event hook is told it.
    pub model_field: String,
    pub ident: String,
    /// `<rules crate>::<entity>::<field>::Transition::<Variant>`.
    pub path: String,
    /// The `@condition`, as JSON text, when the move has one.
    pub condition: Option<String>,
}

/// One lifecycle of an entity, for the create and update checks.
pub struct ServiceLifecycle {
    pub field: String,
    pub ident: String,
    /// `<rules crate>::<entity>::<field>`, the module holding `INITIAL`.
    pub module: String,
    /// How the create body carries the field.
    pub create: Presence,
    /// Whether the patch carries it.
    pub patch: bool,
}

/// An `@autoSet` timestamp the service stamps (ADR-0045).
pub struct ServiceStamp {
    pub ident: String,
    /// `onUpdate`: stamped by an update as well as a create.
    pub on_update: bool,
    pub local_time: bool,
    /// Whether the create body carries it as an `Option`, and the patch as an `Option<Option>`.
    pub create_optional: bool,
    pub patch_optional: bool,
    pub patch: bool,
}

/// Derived CRUD permission variants on `<rules crate>::Permission` under `api.guard: required`
/// (ADR-0066 Amendment 1 §2).
pub struct ServiceCrudPermissions {
    pub list: String,
    pub get: Option<String>,
    pub create: Option<String>,
    pub update: Option<String>,
    pub delete: Option<String>,
    /// One variant per traversal in `store.traversals`, in the same order: the target's `list`.
    pub traversals: Vec<String>,
}

/// What a member of a [`ModelNames`] table holds.
pub enum ModelHeld {
    Plain,
    /// One object or a list of them, by the table with this name.
    Object(String),
    /// A map whose values are objects of the table with this name.
    Map(String),
}

/// A member whose name differs, or that holds a type with such a member.
pub struct ModelMember {
    pub json_name: String,
    pub model: String,
    pub held: ModelHeld,
}

/// The table that gives one type's JSON its model names (ADR-0079). Only a type that reaches a
/// `@jsonName` has one.
pub struct ModelNames {
    pub name: String,
    pub members: Vec<ModelMember>,
}

/// One stored entity's operations.
pub struct ServiceEntity {
    pub store: StoredEntity,
    /// The table of its rows, when the policy or the event hook is handed one with another name
    /// in JSON.
    pub row_names: Option<String>,
    /// The store crate's module: `<store crate>::<module>`.
    pub store_module: String,
    /// The rules crate's module for the entity, when it has a lifecycle: `<rules crate>::<module>`.
    pub rules_module: Option<String>,
    pub lifecycles: Vec<ServiceLifecycle>,
    pub commands: Vec<ServiceCommand>,
    pub stamps: Vec<ServiceStamp>,
    /// Wire names of non-optional fields (marker nulls are refused for these).
    pub non_null_fields: Vec<String>,
    /// Present when `api.guard: required`: the derived CRUD permission variant per verb.
    pub crud_permissions: Option<ServiceCrudPermissions>,
}

impl ServiceEntity {
    /// Whether the entity is written, not only read.
    pub fn writable(&self) -> bool {
        !self.store.read_only
    }

    /// The entity's part of a hook variant's name: its Rust type's name.
    pub fn variant(&self) -> &str {
        let row = &self.store.row;
        row.rsplit("::").next().unwrap_or(row)
    }
}

/// One declared operation.
pub struct ServiceOperation {
    pub names: RulesNamesOperation,
    /// Full model name of the operation's target entity (or declaring API), for call timers.
    pub owner_key: String,
    /// The method: the name in snake case.
    pub function: String,
    /// The contract's type stem: the name in pascal case.
    pub stem: String,
    /// The index of its target in [`ServicePackage::entities`], when it has one.
    pub target: Option<usize>,
    pub keyed: bool,
    pub has_input: bool,
    /// The table of the input, when the policy is handed one with another name in JSON.
    pub input_names: Option<String>,
    /// The function that validates a `@provided` input, which has no `validate()` of its own.
    pub input_validator: Option<String>,
    /// The input's member that borrows the target's key, and whether it is an `Option`.
    pub input_key: Option<(String, bool)>,
    /// The input's array member that borrows the target's key, and whether it is an `Option`: the
    /// service loads and checks every row it names.
    pub input_key_list: Option<(String, bool)>,
    pub has_output: bool,
    /// The command answers its target's row, as the command left it.
    pub output_is_row: bool,
    pub many: bool,
    pub moves: Vec<ServiceMove>,
    /// The permission variant it asks about; `None` when it is `@public`.
    pub permission: Option<String>,
}

impl ServiceOperation {
    pub fn command(&self) -> bool {
        self.names.kind == OperationKind::Command
    }

    /// Whether the service loads rows of the target: the one the path names, or each one the
    /// input's key list does.
    pub fn loads(&self) -> bool {
        self.keyed || self.input_key_list.is_some()
    }
}

/// One package's service crate.
pub struct ServicePackage {
    pub package: String,
    pub name: String,
    pub model: String,
    pub store: String,
    /// The rules crate, when the package has a lifecycle or an operation.
    pub rules: Option<String>,
    /// The contract crate, when it declares an operation.
    pub contract: Option<String>,
    /// `PurchasingService`.
    pub service: String,
    /// `Purchasing`: the stem of every trait and of the error.
    pub stem: String,
    pub entities: Vec<ServiceEntity>,
    pub operations: Vec<ServiceOperation>,
    /// The tables of `model_names.rs`; empty, and there is no such file.
    pub model_names: Vec<ModelNames>,
    pub has_policy: bool,
    /// `api.guard: required`: derived CRUD methods take `actor` and ask the policy.
    pub guarded: bool,
    pub deps: BTreeSet<String>,
    /// Cargo dependency specifiers for external crates in `deps`.
    pub external_deps: BTreeMap<String, String>,
    /// The validator functions of the operations' `@provided` inputs.
    pub input_validators: Vec<String>,
    pub create_initial: bool,
    /// `api.pagination`: the default page and the largest, when the project sets them.
    pub pagination: Option<(u64, u64)>,
    /// Whether `"timers": { "generate": true }` is enabled for this run.
    pub timers_on: bool,
}

impl ServicePackage {
    /// Whether the package declares operations, whose bodies a `Bodies` trait holds.
    pub fn has_bodies(&self) -> bool {
        !self.operations.is_empty()
    }

    /// The type parameters of the service, in order.
    pub fn params(&self) -> Vec<&'static str> {
        let mut p = vec!["D", "A"];
        if self.has_policy {
            p.push("P");
        }
        if self.has_bodies() {
            p.push("B");
        }
        p.extend(["H", "E"]);
        p
    }

    /// The type parameters of the service, joined: `D, A, H, E`.
    pub fn generics(&self) -> String {
        self.params().join(", ")
    }

    /// The `where` bounds every operation's `impl` block takes.
    pub fn bounds(&self) -> Vec<String> {
        let stem = &self.stem;
        let mut b = vec!["D: meta_service::Db".to_string(), "A: Sync".to_string()];
        if self.has_policy {
            b.push(format!("P: crate::{stem}Policy<A, D::Conn>"));
        }
        if self.has_bodies() {
            b.push(format!("B: crate::{stem}Bodies<A, D::Conn>"));
        }
        b.push(format!("H: crate::{stem}Hooks<A, D::Conn>"));
        b.push(format!("E: crate::{stem}Events<A, D::Conn>"));
        b
    }
}

/// The service type of a package: its last segment in pascal case plus `Service`
/// (`acme::purchasing` is `PurchasingService`); the root package's is `ModelService`.
pub fn service_type_name(package: &str) -> String {
    let last = package.split("::").filter(|s| !s.is_empty()).last();
    format!(
        "{}Service",
        last.map_or("Model".to_string(), |l| type_ident(&pascal(l)))
    )
}

fn unsupported(message: String) -> GenError {
    GenError::new(ERR_UNSUPPORTED, message)
}

/// A point with no `@permission` that is not `@public` asks about a derived name, which
/// `rules.permissions.names: require` refuses.
fn require_declared(
    tree: &Tree,
    require: bool,
    node: NodeId,
    what: &str,
    derived: Option<&String>,
) -> Result<(), GenError> {
    let public = tree.attr(node, ATTR_PUBLIC).and_then(|v| v.as_bool()) == Some(true);
    if require && !public && tree.attr(node, ATTR_PERMISSION).is_none() {
        return Err(unsupported(format!(
            "service: {what} declares no @permission and is not @public, and rules.permissions.names is \"require\"; declare its permission (it would derive {:?})",
            derived.map_or("", |s| s.as_str())
        )));
    }
    Ok(())
}

fn struct_of(plan: &Plan, node: NodeId) -> Option<&StructPlan> {
    plan.structs.iter().find(|s| s.node == node)
}

fn planned_fields(plan: &Plan, node: NodeId) -> Option<(&str, &[FieldPlan])> {
    struct_of(plan, node)
        .map(|s| (s.type_name.as_str(), s.fields.as_slice()))
        .or_else(|| {
            let p = plan.provided_struct_by_node(node)?;
            Some((p.type_name.as_str(), p.fields.as_slice()))
        })
}

fn held_node(plan: &Plan, f: &FieldPlan) -> Option<NodeId> {
    let t = f.ty.type_ref()?;
    plan.provided_struct_of(t)
        .map(|p| p.node)
        .or_else(|| plan.struct_of(t).map(|i| plan.structs[i].node))
}

/// Whether `node`, or a type it holds at any depth, has a member with another name in JSON.
fn renames(plan: &Plan, node: NodeId, seen: &mut BTreeSet<NodeId>) -> bool {
    if !seen.insert(node) {
        return false;
    }
    planned_fields(plan, node).is_some_and(|(_, fields)| {
        fields.iter().any(|f| {
            f.json_name != f.model
                || held_node(plan, f).is_some_and(|held| renames(plan, held, seen))
        })
    })
}

/// The [`ModelNames`] of one service crate, one per type: a type that holds itself refers to its
/// own table.
#[derive(Default)]
struct ModelTables {
    by_node: BTreeMap<NodeId, String>,
    tables: Vec<ModelNames>,
}

impl ModelTables {
    fn of(&mut self, plan: &Plan, node: NodeId) -> Option<String> {
        if let Some(name) = self.by_node.get(&node) {
            return Some(name.clone());
        }
        if !renames(plan, node, &mut BTreeSet::new()) {
            return None;
        }
        let (type_name, fields) = planned_fields(plan, node)?;
        let stem = snake(type_name).to_uppercase();
        let mut name = stem.clone();
        let mut n = 1;
        while self.by_node.values().any(|taken| *taken == name) {
            n += 1;
            name = format!("{stem}_{n}");
        }
        self.by_node.insert(node, name.clone());
        let mut members = Vec::new();
        for f in fields {
            let held = match held_node(plan, f).and_then(|h| self.of(plan, h)) {
                Some(table) if matches!(f.ty, Ty::Map(_)) => ModelHeld::Map(table),
                Some(table) => ModelHeld::Object(table),
                None if f.json_name == f.model => continue,
                None => ModelHeld::Plain,
            };
            members.push(ModelMember {
                json_name: f.json_name.clone(),
                model: f.model.clone(),
                held,
            });
        }
        self.tables.push(ModelNames {
            name: name.clone(),
            members,
        });
        Some(name)
    }
}

fn rewrite_condition_fields(node: &serde_json::Value, s: &StructPlan) -> serde_json::Value {
    let serde_json::Value::Object(map) = node else {
        return node.clone();
    };
    if let Some(name) = map.get("field").and_then(serde_json::Value::as_str)
        && !map.contains_key("value")
    {
        let mut out = map.clone();
        let json_name = s
            .fields
            .iter()
            .find(|f| f.model == name)
            .map(|f| f.json_name.clone())
            .unwrap_or_else(|| name.to_string());
        out.insert("field".to_string(), serde_json::Value::String(json_name));
        return serde_json::Value::Object(out);
    }
    if map.contains_key("value") && !map.contains_key("op") && !map.contains_key("fn") {
        return node.clone();
    }
    let mut out = serde_json::Map::with_capacity(map.len());
    for (k, v) in map {
        let rewritten = match k.as_str() {
            "arg" | "left" | "right" => rewrite_condition_fields(v, s),
            "args" => match v {
                serde_json::Value::Array(items) => serde_json::Value::Array(
                    items
                        .iter()
                        .map(|item| rewrite_condition_fields(item, s))
                        .collect(),
                ),
                other => other.clone(),
            },
            _ => v.clone(),
        };
        out.insert(k.clone(), rewritten);
    }
    serde_json::Value::Object(out)
}

fn moves_of(
    rules: &RulesCrate,
    rules_crate: &str,
    names: &EntityNames,
    s: &StructPlan,
    wanted: &dyn Fn(&str) -> bool,
) -> Vec<ServiceMove> {
    let mut out = Vec::new();
    let _ = rules;
    for l in &names.lifecycles {
        let field_plan = s.fields.iter().find(|f| f.model == l.names.field);
        let ident = field_plan.map_or_else(|| field_ident(&l.names.field), |f| f.ident.clone());
        let field = field_plan.map_or_else(|| l.names.field.clone(), |f| f.json_name.clone());
        for (t, variant) in l.names.transitions.iter().zip(&l.transitions) {
            if !wanted(&t.name) {
                continue;
            }
            out.push(ServiceMove {
                name: t.name.clone(),
                field: field.clone(),
                model_field: l.names.field.clone(),
                ident: ident.clone(),
                path: format!(
                    "{rules_crate}::{}::{}::Transition::{variant}",
                    names.module, l.module
                ),
                condition: t
                    .condition
                    .as_ref()
                    .map(|c| rewrite_condition_fields(c, s).to_string()),
            });
        }
    }
    out
}

/// The service crates of the run, one per package with a stored entity, in crate order.
pub fn service_packages(ctx: &GenContext<'_>) -> Result<Vec<ServicePackage>, GenError> {
    service_packages_in(ctx, &Plan::of(ctx)?)
}

/// [`service_packages`] over a plan the caller already built.
pub fn service_packages_in(
    ctx: &GenContext<'_>,
    plan: &Plan,
) -> Result<Vec<ServicePackage>, GenError> {
    let mut warnings = Vec::new();
    let pkgs = service_packages_in_with_warnings(ctx, plan, &mut warnings)?;
    for w in warnings {
        eprintln!("warning: {w}");
    }
    Ok(pkgs)
}

/// [`service_packages_in`], recording non-fatal warnings (such as skipped call-only APIs) into
/// `warnings` rather than printing directly to stderr.
pub fn service_packages_in_with_warnings(
    ctx: &GenContext<'_>,
    plan: &Plan,
    warnings: &mut Vec<String>,
) -> Result<Vec<ServicePackage>, GenError> {
    let tree = ctx.tree;
    let index = ObjectIndex::build(tree, ctx.root);
    let settings = &ctx.collection.config.rules;
    let require = settings.permission_names == RulesPermissionNames::Require;
    let guarded = ctx.collection.config.api_guard() == Some(ApiGuardMode::Required);
    let rules = rules_crates_in(ctx, plan)?;
    let call_only_list = call_only_apis_of(
        tree,
        ctx.root,
        &ctx.collection.imported_packages,
        ctx.reference_nodes,
    );
    let call_only: BTreeSet<NodeId> = call_only_list.iter().copied().collect();
    for &api in &call_only_list {
        warnings.push(format!(
            "Skipping routes and service for call-only API \"{}\": declared in an imported or library package, called via grant.api, and not in any own app's @provides.",
            tree.resolution_key(api)
        ));
    }

    let mut out = Vec::new();
    for StoredCrate {
        name: store,
        model,
        package,
        entities,
        mut deps,
    } in stored_crates_in(ctx, plan)?
    {
        let rc = rules.get(&model);
        let rules_crate = format!("{model}{RULES_SUFFIX}");
        let mut list = Vec::new();
        for e in entities {
            let s = struct_of(plan, e.node)
                .ok_or_else(|| unsupported(format!("service: {} is not planned", e.object)))?;
            let names = rc.and_then(|r| r.entities.iter().find(|n| n.names.node == e.node));
            let mut lifecycles = Vec::new();
            let mut commands = Vec::new();
            if let (Some(r), Some(n)) = (rc, names) {
                for l in &n.lifecycles {
                    let Some(f) = s.fields.iter().find(|f| f.model == l.names.field) else {
                        continue;
                    };
                    lifecycles.push(ServiceLifecycle {
                        field: f.model.clone(),
                        ident: f.ident.clone(),
                        module: format!("{rules_crate}::{}::{}", n.module, l.module),
                        create: f.create,
                        patch: f.patch,
                    });
                }
                if e.key.is_some() && !e.read_only && !e.append_only {
                    for c in &n.names.commands {
                        let what = format!("transition {}.{}.{}", e.object, c.lifecycle, c.name);
                        let t = n
                            .lifecycles
                            .iter()
                            .flat_map(|l| l.names.transitions.iter())
                            .find(|t| t.name == c.name)
                            .ok_or_else(|| unsupported(format!("service: {what} is not found")))?;
                        require_declared(tree, require, t.node, &what, c.permission.as_ref())?;
                        let m = moves_of(r, &rules_crate, n, s, &|name| name == c.name)
                            .into_iter()
                            .next()
                            .ok_or_else(|| unsupported(format!("service: {what} has no move")))?;
                        commands.push(ServiceCommand {
                            function: format!("{}_{}", snake(&c.name), e.module),
                            operation: format!("{}{}", c.name, e.object),
                            transition: m,
                            permission: c.permission.as_ref().map(|p| r.permission(p).to_string()),
                        });
                    }
                }
            }
            let rules_module = names
                .filter(|n| !n.lifecycles.is_empty())
                .map(|n| format!("{rules_crate}::{}", n.module));
            let stamps = s
                .fields
                .iter()
                .filter_map(|f| {
                    let mode = tree.attr(f.node, ATTR_AUTO_SET)?.as_str()?;
                    (f.create != Presence::Absent).then(|| ServiceStamp {
                        ident: f.ident.clone(),
                        on_update: mode == AUTO_SET_ON_UPDATE,
                        local_time: f.local_time,
                        create_optional: f.create == Presence::Optional,
                        patch_optional: f.optional,
                        patch: f.patch,
                    })
                })
                .collect();
            let crud_permissions = if guarded {
                let r = rc.expect("a guarded stored package has a rules crate");
                let perm = |verb: &str| {
                    r.permission(&crud_permission_name(&package, &e.object, verb))
                        .to_string()
                };
                let keyed = e.key.is_some();
                let writable = !e.read_only;
                let traversals = e
                    .traversals
                    .iter()
                    .map(|t| {
                        r.permission(&crud_permission_name(
                            &t.target_package,
                            &t.target_object,
                            "list",
                        ))
                        .to_string()
                    })
                    .collect();
                Some(ServiceCrudPermissions {
                    list: perm("list"),
                    get: keyed.then(|| perm("get")),
                    create: writable.then(|| perm("create")),
                    update: (writable && keyed && !e.append_only).then(|| perm("update")),
                    delete: (writable && keyed && !e.append_only).then(|| perm("delete")),
                    traversals,
                })
            } else {
                None
            };
            let non_null_fields: Vec<String> = s
                .fields
                .iter()
                .filter(|f| !f.optional)
                .map(|f| f.json_name.clone())
                .collect();
            list.push(ServiceEntity {
                row_names: None,
                stamps,
                rules_module,
                store_module: format!("{store}::{}", e.module),
                store: e,
                lifecycles,
                commands,
                non_null_fields,
                crud_permissions,
            });
        }

        let mut operations = Vec::new();
        let mut provided_inputs = Vec::new();
        let mut tables = ModelTables::default();
        if let Some(r) = rc {
            for o in &r.operations {
                if let Some(api) = tree.node(o.node).parent
                    && call_only.contains(&api)
                {
                    continue;
                }
                let target = match o.target {
                    Some(t) => match list.iter().position(|e| e.store.node == t) {
                        Some(i) => Some(i),
                        // An operation on an entity the service does not cover has no shell.
                        None => continue,
                    },
                    None => None,
                };
                let what = format!("operation {}", o.name);
                require_declared(tree, require, o.node, &what, o.permission.as_ref())?;
                let has_key = target.is_some_and(|i| list[i].store.key.is_some());
                let keyed = o.keyed && has_key;
                let key_list = o.input_key_list_field.as_ref().filter(|_| has_key);
                if !o.transitions.is_empty()
                    && let Some(i) = target
                    && list[i].store.append_only
                {
                    return Err(unsupported(format!(
                        "service: command {} lists @transitions on @appendOnly entity \"{}\": a lifecycle transition updates rows, which an append-only entity refuses (ADR-0074)",
                        o.name, list[i].store.object
                    )));
                }
                if !o.transitions.is_empty() && !keyed && key_list.is_none() {
                    return Err(unsupported(format!(
                        "service: command {} lists @transitions but addresses no row by key, so it has no row to move",
                        o.name
                    )));
                }
                let input = index.ref_target(tree, o.node, ATTR_INPUT_REF);
                let output = index.ref_target(tree, o.node, ATTR_OUTPUT_REF);
                let provided_input = input.and_then(|i| plan.provided_struct_by_node(i));
                provided_inputs.extend(provided_input);
                let input_fields = input
                    .and_then(|i| struct_of(plan, i))
                    .map(|s| &s.fields)
                    .or_else(|| provided_input.map(|p| &p.fields));
                let member = |field: &String| {
                    let f = input_fields?.iter().find(|f| &f.model == field)?;
                    Some((f.ident.clone(), f.optional))
                };
                let input_key = o
                    .input_key_field
                    .as_ref()
                    .filter(|_| keyed)
                    .and_then(member);
                let input_key_list = key_list.and_then(member);
                let command = o.kind == OperationKind::Command;
                let output_is_row =
                    command && target.is_some_and(|i| output == Some(list[i].store.node));
                if let (Some(field), true, Some(i)) = (key_list, output_is_row, target) {
                    let object = &list[i].store.object;
                    return Err(unsupported(format!(
                        "service: command {} acts on every {object} its {field} names and answers one {object} (@outputRef); answer a value object instead",
                        o.name
                    )));
                }
                if let (false, true, Some(i)) = (keyed, output_is_row, target) {
                    let object = &list[i].store.object;
                    return Err(unsupported(format!(
                        "service: command {} addresses no row by key and answers one {object} (@outputRef); give it a key or answer a value object instead",
                        o.name
                    )));
                }
                let moves = match target {
                    Some(i) if command => {
                        let e = &list[i];
                        let names = r.entities.iter().find(|n| n.names.node == e.store.node);
                        match (names, struct_of(plan, e.store.node)) {
                            (Some(n), Some(s)) => moves_of(r, &rules_crate, n, s, &|t| {
                                o.transitions.iter().any(|x| x == t)
                            }),
                            _ => Vec::new(),
                        }
                    }
                    _ => Vec::new(),
                };
                let owner_key = match target {
                    Some(i) => list[i].store.model_name.clone(),
                    None => tree
                        .node(o.node)
                        .parent
                        .map_or_else(|| tree.resolution_key(o.node), |p| tree.resolution_key(p)),
                };
                let input_names = input
                    .filter(|_| o.permission.is_some())
                    .and_then(|i| tables.of(plan, i));
                operations.push(ServiceOperation {
                    input_names,
                    owner_key,
                    function: snake(&o.name),
                    stem: type_ident(&pascal(&o.name)),
                    target,
                    keyed,
                    has_input: input.is_some(),
                    input_validator: provided_input.map(|p| provided_validate_fn_name(plan, p)),
                    input_key,
                    input_key_list,
                    has_output: output.is_some(),
                    output_is_row,
                    many: tree.attr(o.node, ATTR_MANY).and_then(|v| v.as_bool()) == Some(true),
                    moves,
                    permission: o.permission.as_ref().map(|p| r.permission(p).to_string()),
                    names: o.clone(),
                });
            }
        }

        // The event hook is told of every written row; the policy is shown the row a command
        // or a declared operation with a permission loads.
        for (i, e) in list.iter_mut().enumerate() {
            let shown = e.writable()
                || operations
                    .iter()
                    .any(|o| o.target == Some(i) && o.permission.is_some() && o.loads());
            if shown {
                e.row_names = tables.of(plan, e.store.node);
            }
        }

        // Every method of the service shares one namespace.
        let mut seen: BTreeMap<String, String> = BTreeMap::new();
        let mut claim = |f: &str, what: String| -> Result<(), GenError> {
            if let Some(prev) = seen.insert(f.to_string(), what.clone()) {
                return Err(GenError::new(
                    ERR_NAME_COLLISION,
                    format!("service: {prev} and {what} would both be the method {f}"),
                ));
            }
            Ok(())
        };
        for e in &list {
            let m = &e.store.module;
            for verb in entity_verbs(e) {
                claim(&format!("{verb}_{m}"), format!("{} {verb}", e.store.object))?;
            }
            for t in &e.store.traversals {
                claim(
                    &format!("{}_{m}", t.function),
                    format!("{}.{}", e.store.object, t.relation),
                )?;
            }
            for c in &e.commands {
                claim(
                    &c.function,
                    format!("{} command {}", e.store.object, c.transition.name),
                )?;
            }
        }
        for o in &operations {
            claim(&o.function, format!("operation {}", o.names.name))?;
        }

        let has_policy = guarded
            || list
                .iter()
                .any(|e| e.commands.iter().any(|c| c.permission.is_some()))
            || operations.iter().any(|o| o.permission.is_some());
        let has_rules = !list.iter().all(|e| e.lifecycles.is_empty()) || has_policy;
        if has_rules {
            deps.insert(rules_crate.clone());
        }
        let contract = (!operations.is_empty()).then(|| format!("{model}{CONTRACT_SUFFIX}"));
        if let Some(c) = &contract {
            deps.insert(c.clone());
        }
        let contract = contract.map(|c| format!("{c}::operations"));
        deps.insert(store.clone());
        let name = format!("{model}{SERVICE_SUFFIX}");
        let (input_validators, external_crates) =
            provided_validators(plan, &provided_inputs, &name)?;
        let external_deps = plan
            .external_deps
            .iter()
            .filter(|(k, _)| external_crates.contains(*k))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        deps.extend(external_crates);
        let service = service_type_name(&package);
        out.push(ServicePackage {
            name,
            stem: service.trim_end_matches("Service").to_string(),
            service,
            package,
            model,
            store,
            rules: has_rules.then_some(rules_crate),
            contract,
            entities: list,
            operations,
            model_names: tables.tables,
            has_policy,
            guarded,
            deps,
            external_deps,
            input_validators,
            create_initial: settings.lifecycle_create == RulesLifecycleCreate::Initial,
            pagination: ctx
                .collection
                .config
                .api_pagination()
                .map(|p| (u64::from(p.default_limit), u64::from(p.max_limit))),
            timers_on: ctx.collection.config.timers_generate(),
        });
    }
    Ok(out)
}

/// The derived operations of an entity, in order.
pub fn entity_verbs(e: &ServiceEntity) -> Vec<&'static str> {
    let keyed = e.store.key.is_some();
    let mut v = vec!["list"];
    if keyed {
        v.push("get");
    }
    if e.writable() {
        v.push("create");
        if keyed && !e.store.append_only {
            v.extend(["update", "delete"]);
        }
    }
    v
}

/// The validators of the `@provided` value objects `roots` and of every one they reach, for the
/// crate `current`, which is not one of their model crates, with the external crates they name.
fn provided_validators(
    plan: &Plan,
    roots: &[&ProvidedStructPlan],
    current: &str,
) -> Result<(Vec<String>, BTreeSet<String>), GenError> {
    let q = Qualifier::default();
    let mut seen: BTreeSet<NodeId> = BTreeSet::new();
    let mut items = Vec::new();
    let mut crates = BTreeSet::new();
    for &root in roots {
        for p in std::iter::once(root).chain(referenced_provided_vos(plan, &root.fields)) {
            if seen.insert(p.node) {
                items.push(item(|w| validate_provided_item(w, plan, p, current, &q))?);
                crates.insert(p.type_ref.crate_name.clone());
            }
        }
    }
    Ok((items, crates))
}
