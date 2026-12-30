//! The rules-names walk in Rust names: each package's lifecycles, states, operations,
//! permissions and business errors, as the `rules-names` generator writes them and the
//! `service` generator calls them.

use std::collections::{BTreeMap, BTreeSet};

use metaobjects::config::ApiGuardMode;
use metaobjects::rules_names::{
    RulesNamesEntity, RulesNamesLifecycle, RulesNamesOperation, RulesNamesPackage,
    SystemJobSchedule, SystemJobsGroup, SystemResource, SystemResourcesGroup, rules_names_of,
    system_jobs_of, system_resources_of,
};
use metaobjects::validate::util::ObjectIndex;

use crate::generator::{ERR_NAME_COLLISION, ERR_UNSUPPORTED, GenContext, GenError};
use crate::layers::object_names::const_ident;
use crate::layers::store::stored_crates_in;
use crate::names::{crate_name, module_name, pascal, type_ident};
use crate::plan::{EnumPlan, Plan, Ty};

/// The suffix of the rules crate of a package: `shop`'s names are in `shop_rules`.
pub const RULES_SUFFIX: &str = "_rules";

/// One lifecycle, with the Rust names of its state type and states.
pub struct LifecycleNames {
    pub names: RulesNamesLifecycle,
    /// The lifecycle's module in its entity's: the field in snake case.
    pub module: String,
    /// The model's enum for the field: `acme_shop::OrderStatus`.
    pub state_type: String,
    /// Each state's variant, by the state's wire symbol.
    pub variants: BTreeMap<String, String>,
    /// Each transition's variant, in model order.
    pub transitions: Vec<String>,
}

/// One entity of a rules crate.
pub struct EntityNames {
    pub names: RulesNamesEntity,
    /// The entity's module: its name in snake case.
    pub module: String,
    pub lifecycles: Vec<LifecycleNames>,
    /// Each command's variant, in model order.
    pub commands: Vec<String>,
}

/// One system's scheduled jobs in a rules crate.
pub struct SystemJobsNames {
    pub system: String,
    /// The module/file stem: `<system_snake>_jobs`.
    pub module: String,
    /// The enum type name: `<System>Jobs`.
    pub enum_name: String,
    /// Each scheduled job with its Rust enum variant, in model order.
    pub jobs: Vec<(SystemJobSchedule, String)>,
}

/// One system's resources in a rules crate.
pub struct SystemResourcesNames {
    pub system: String,
    /// The module/file stem: `<system_snake>_resources`.
    pub module: String,
    /// Each resource with the stem of its constants (`DROPS`), in model order.
    pub resources: Vec<(SystemResource, String)>,
}

/// One package's rules crate.
pub struct RulesCrate {
    /// The package (`acme::shop`), or `""` for a model with none.
    pub package: String,
    /// The model crate that holds the state enums, when an entity has a lifecycle.
    pub model_crate: Option<String>,
    pub entities: Vec<EntityNames>,
    pub operations: Vec<RulesNamesOperation>,
    /// Each operation's variant, in model order.
    pub operation_variants: Vec<String>,
    /// Each permission's dotted name with its variant, sorted by name.
    pub permissions: Vec<(String, String)>,
    /// Each business error's code with its variant, sorted by code.
    pub errors: Vec<(String, String)>,
    /// Each own `system.software` of this package with at least one scheduled job.
    pub systems: Vec<SystemJobsNames>,
    /// Each own `system.software` of this package with at least one resource.
    pub resources: Vec<SystemResourcesNames>,
}

impl RulesCrate {
    /// Whether this crate carries any lifecycle, operation, permission or error rules.
    pub fn has_rules(&self) -> bool {
        !self.entities.is_empty()
            || !self.operations.is_empty()
            || !self.permissions.is_empty()
            || !self.errors.is_empty()
    }
    /// The variant of the permission `name`.
    pub fn permission(&self, name: &str) -> &str {
        self.permissions
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
            .expect("every permission a point asks about is in the package's list")
    }

    /// The variant of the business error `code`.
    pub fn error(&self, code: &str) -> &str {
        self.errors
            .iter()
            .find(|(c, _)| c == code)
            .map(|(_, v)| v.as_str())
            .expect("every business error a command declares is in the package's list")
    }
}

/// The derived CRUD permission name for `object` in `package` (`<package>.<Object>.<verb>`,
/// or `<Object>.<verb>` when there is no package; ADR-0066 Amendment 1 §2).
pub fn crud_permission_name(package: &str, object: &str, verb: &str) -> String {
    if package.is_empty() {
        format!("{object}.{verb}")
    } else {
        format!("{package}.{object}.{verb}")
    }
}

/// Every package's rules crate, keyed by its model crate name. Includes packages that declare
/// a lifecycle or an operation, and under `api.guard: required` every package with a stored
/// object so its derived CRUD permission points have variants on `Permission`.
pub fn rules_crates_in(
    ctx: &GenContext<'_>,
    plan: &Plan,
) -> Result<BTreeMap<String, RulesCrate>, GenError> {
    let index = ObjectIndex::build(ctx.tree, ctx.root);
    let settings = &ctx.collection.config.rules;
    let mut by_crate: BTreeMap<String, RulesNamesPackage> = BTreeMap::new();
    for pkg in rules_names_of(ctx.tree, ctx.root, &index, settings, &|_| true) {
        by_crate.insert(crate_name(&pkg.package), pkg);
    }
    if ctx.collection.config.api_guard() == Some(ApiGuardMode::Required) {
        for stored in stored_crates_in(ctx, plan)? {
            let entry = by_crate
                .entry(stored.model)
                .or_insert_with(|| RulesNamesPackage {
                    package: stored.package.clone(),
                    entities: Vec::new(),
                    operations: Vec::new(),
                    permissions: Vec::new(),
                    errors: Vec::new(),
                });
            let mut perms: BTreeSet<String> = entry.permissions.iter().cloned().collect();
            for e in &stored.entities {
                perms.insert(crud_permission_name(&stored.package, &e.object, "list"));
                if e.key.is_some() {
                    perms.insert(crud_permission_name(&stored.package, &e.object, "get"));
                }
                if !e.read_only {
                    perms.insert(crud_permission_name(&stored.package, &e.object, "create"));
                    if e.key.is_some() && !e.append_only {
                        perms.insert(crud_permission_name(&stored.package, &e.object, "update"));
                        perms.insert(crud_permission_name(&stored.package, &e.object, "delete"));
                    }
                }
                for t in &e.traversals {
                    perms.insert(crud_permission_name(
                        &t.target_package,
                        &t.target_object,
                        "list",
                    ));
                }
            }
            entry.permissions = perms.into_iter().collect();
        }
    }
    let in_scope = |key: &str| !ctx.reference_nodes.contains(key) && ctx.collection.in_scope(key);
    let mut crate_for = |package: &str| {
        let model = crate_name(package);
        by_crate
            .entry(model.clone())
            .or_insert_with(|| RulesNamesPackage {
                package: package.to_string(),
                entities: Vec::new(),
                operations: Vec::new(),
                permissions: Vec::new(),
                errors: Vec::new(),
            });
        model
    };
    let mut jobs_by_crate: BTreeMap<String, Vec<SystemJobsGroup>> = BTreeMap::new();
    for sys in system_jobs_of(ctx.tree, ctx.root, &in_scope) {
        let model = crate_for(&sys.package);
        jobs_by_crate.entry(model).or_default().push(sys);
    }
    let mut resources_by_crate: BTreeMap<String, Vec<SystemResourcesGroup>> = BTreeMap::new();
    for sys in system_resources_of(ctx.tree, ctx.root, &in_scope) {
        let model = crate_for(&sys.package);
        resources_by_crate.entry(model).or_default().push(sys);
    }
    let mut out = BTreeMap::new();
    for (model, pkg) in by_crate {
        let jobs = jobs_by_crate.remove(&model).unwrap_or_default();
        let resources = resources_by_crate.remove(&model).unwrap_or_default();
        out.insert(model, crate_of(plan, pkg, jobs, resources)?);
    }
    Ok(out)
}

/// `acme.shop.Order.submit` becomes `AcmeShopOrderSubmit`: each dotted (or `::`) segment in
/// pascal case.
pub fn permission_variant(name: &str) -> String {
    let joined: String = name
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|s| !s.is_empty())
        .map(pascal)
        .collect();
    type_ident(&joined)
}

/// Each name's variant, refusing two names that would take one.
fn variants<'a>(
    what: &str,
    names: impl IntoIterator<Item = &'a str>,
    to_variant: impl Fn(&str) -> String,
) -> Result<Vec<(String, String)>, GenError> {
    let mut seen: BTreeMap<String, String> = BTreeMap::new();
    let mut out = Vec::new();
    for name in names {
        let v = to_variant(name);
        if let Some(other) = seen.insert(v.clone(), name.to_string()) {
            if other != name {
                return Err(GenError::new(
                    ERR_NAME_COLLISION,
                    format!("{what} {other:?} and {name:?} would both be the Rust variant {v}"),
                ));
            }
            continue;
        }
        out.push((name.to_string(), v));
    }
    Ok(out)
}

fn variant_list<'a>(
    what: &str,
    names: impl IntoIterator<Item = &'a str>,
) -> Result<Vec<String>, GenError> {
    Ok(variants(what, names, type_ident)?
        .into_iter()
        .map(|(_, v)| v)
        .collect())
}

/// The model's enum for the lifecycle field `field` of the planned entity `entity`.
fn state_enum<'p>(
    plan: &'p Plan,
    entity: &RulesNamesEntity,
    field: &str,
) -> Result<(String, &'p str, &'p EnumPlan), GenError> {
    let what = format!("{}.{field}", entity.name);
    let s = plan
        .structs
        .iter()
        .find(|s| s.node == entity.node)
        .ok_or_else(|| GenError::new(ERR_UNSUPPORTED, format!("{what}: no planned entity")))?;
    let Some(Ty::Ref(r)) = s.fields.iter().find(|f| f.wire == field).map(|f| &f.ty) else {
        return Err(GenError::new(
            ERR_UNSUPPORTED,
            format!("{what} is a lifecycle the entity generator does not plan as an enum"),
        ));
    };
    let owner = plan.crates.get(&r.crate_name);
    let found = s
        .enums
        .iter()
        .find(|e| e.type_name == r.type_name)
        .or_else(|| {
            owner.and_then(|c| {
                c.shared_enums
                    .iter()
                    .map(|(_, e)| e)
                    .find(|e| e.type_name == r.type_name)
            })
        });
    match found {
        Some(e) => Ok((r.crate_name.clone(), r.type_name.as_str(), e)),
        None => Err(GenError::new(
            ERR_UNSUPPORTED,
            format!("{what}: the enum {} is not planned", r.type_name),
        )),
    }
}

/// The constants a node's name starts: its own, its kind and its full name.
const CONST_SUFFIXES: [&str; 3] = ["NAME", "KIND", "FULL_NAME"];

/// Each name's constant stem (`DROPS`), refusing two names that would write one constant.
fn constants<'a>(
    what: &str,
    names: impl IntoIterator<Item = &'a str>,
) -> Result<Vec<String>, GenError> {
    let mut taken: BTreeMap<String, &str> = BTreeMap::new();
    let mut stems = Vec::new();
    for name in names {
        let stem = const_ident(name);
        for suffix in CONST_SUFFIXES {
            let ident = format!("{stem}_{suffix}");
            if let Some(other) = taken.insert(ident.clone(), name) {
                return Err(GenError::new(
                    ERR_NAME_COLLISION,
                    format!("{what} {other:?} and {name:?} would both write the constant {ident}"),
                ));
            }
        }
        stems.push(stem);
    }
    Ok(stems)
}

/// The module `<system>_<suffix>`, refused when the crate already has a module of that name.
fn claim_module(
    modules: &mut BTreeSet<String>,
    package: &str,
    system: &str,
    suffix: &str,
) -> Result<String, GenError> {
    let module = format!("{}_{suffix}", module_name(system));
    if modules.insert(module.clone()) {
        return Ok(module);
    }
    Err(GenError::new(
        ERR_NAME_COLLISION,
        format!("two items of {package:?} would both be the module {module}"),
    ))
}

pub fn crate_of(
    plan: &Plan,
    pkg: RulesNamesPackage,
    job_groups: Vec<SystemJobsGroup>,
    resource_groups: Vec<SystemResourcesGroup>,
) -> Result<RulesCrate, GenError> {
    let mut model_crate = None;
    let mut entities = Vec::new();
    let mut modules: BTreeSet<String> = BTreeSet::new();
    for e in pkg.entities {
        // An abstract entity has no type of its own; its concrete descendants carry its
        // lifecycles.
        if !plan.structs.iter().any(|s| s.node == e.node) {
            continue;
        }
        let module = module_name(&e.name);
        if !modules.insert(module.clone()) {
            return Err(GenError::new(
                ERR_NAME_COLLISION,
                format!(
                    "two entities of {:?} would both be the module {module}",
                    pkg.package
                ),
            ));
        }
        let mut lifecycles = Vec::new();
        for l in &e.lifecycles {
            let (krate, type_name, plan_enum) = state_enum(plan, &e, &l.field)?;
            model_crate = Some(krate.clone());
            let variants = plan_enum
                .members
                .iter()
                .map(|m| (m.wire.clone(), m.variant.clone()))
                .collect();
            lifecycles.push(LifecycleNames {
                module: module_name(&l.field),
                state_type: format!("{krate}::{type_name}"),
                variants,
                transitions: variant_list(
                    "the transitions",
                    l.transitions.iter().map(|t| t.name.as_str()),
                )?,
                names: l.clone(),
            });
        }
        let commands = variant_list("the commands", e.commands.iter().map(|c| c.name.as_str()))?;
        entities.push(EntityNames {
            module,
            lifecycles,
            commands,
            names: e,
        });
    }
    let operation_variants = variant_list(
        "the operations",
        pkg.operations.iter().map(|o| o.name.as_str()),
    )?;
    let permissions = variants(
        "the permissions",
        pkg.permissions.iter().map(String::as_str),
        permission_variant,
    )?;
    let errors = variants(
        "the business errors",
        pkg.errors.iter().map(String::as_str),
        type_ident,
    )?;
    let mut systems = Vec::new();
    for sys in job_groups {
        let module = claim_module(&mut modules, &pkg.package, &sys.system, "jobs")?;
        let enum_name = format!("{}Jobs", type_ident(&sys.system));
        let job_variants = variant_list(
            &format!("the jobs of system {:?}", sys.system),
            sys.jobs.iter().map(|j| j.name.as_str()),
        )?;
        constants("the jobs", sys.jobs.iter().map(|j| j.name.as_str()))?;
        let jobs = sys.jobs.into_iter().zip(job_variants).collect();
        systems.push(SystemJobsNames {
            system: sys.system,
            module,
            enum_name,
            jobs,
        });
    }
    let mut resources = Vec::new();
    for sys in resource_groups {
        let module = claim_module(&mut modules, &pkg.package, &sys.system, "resources")?;
        let stems = constants(
            &format!("the resources of system {:?}", sys.system),
            sys.resources.iter().map(|r| r.name.as_str()),
        )?;
        resources.push(SystemResourcesNames {
            system: sys.system,
            module,
            resources: sys.resources.into_iter().zip(stems).collect(),
        });
    }
    Ok(RulesCrate {
        package: pkg.package,
        model_crate,
        entities,
        operations: pkg.operations,
        operation_variants,
        permissions,
        errors,
        systems,
        resources,
    })
}
