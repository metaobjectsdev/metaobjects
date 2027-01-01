//! The systems vocabulary's model rules (ADR-0070 Amendment 5; round 2 design section 4.2):
//! whole-model checks over core vocabulary that `cargo meta verify` runs and the loader never
//! does. The systems provider registers them, so every project that loads the core providers
//! runs them; a model that declares no system finds nothing.
//!
//! ```text
//! apis       An API declared in this repository's own sources has exactly one
//!            provider: no app's @provides names it, or two do. Runs only when the
//!            own sources declare a system, so a model that uses the declared-API
//!            vocabulary without systems (ADR-0066) is unchanged.        ERR_API_NO_PROVIDER
//!                                                                       ERR_API_TWO_PROVIDERS
//!            An eventing or batch API an own app provides is carried by
//!            exactly one resource of that app's system (@carries). A system
//!            that declares no resource is known only by its contract, and is
//!            not judged.                                                ERR_API_NOT_CARRIED
//! extracts   The extract chain of a job with @extracts: its role (or a group it
//!            belongs to through @memberOf) holds a grant on the resource (and
//!            schema) the extracted object's source names; a materialized view it
//!            extracts is one its role may refresh (maintain: true, or access:
//!            owner); every field an export of an API the job provides promises
//!            is on the extracted object, with the same subtype and array-ness.
//!                                                                       ERR_EXTRACT_NOT_GRANTED
//!                                                                       WARN_MATVIEW_NEVER_REFRESHED
//!                                                                       ERR_EXTRACT_SHAPE_MISMATCH
//! schedules  A scheduled job's cron line can keep the promise of each export and
//!            import of a batch API it provides: it runs in every calendar period
//!            of the @frequency (UTC; a week starts on Monday), and, for an export
//!            with @availableBy, at or before that time within the period.
//!                                                                       ERR_SCHEDULE_BREAKS_PROMISE
//! security   A browser or device client (app.client) holds no direct resource
//!            grant (database, bucket, cache, queue, stream, document, search),
//!            directly or through a @memberOf group.                     ERR_CLIENT_STORE_GRANT
//!            A running service (app.service) does not run as a role holding
//!            grant.rdb @access: owner (advisory; keep owner on migrations).
//!                                                                       WARN_SERVICE_RUNS_AS_OWNER
//!            A declared credential is not presented by two or more distinct
//!            roles of the system (advisory).                            WARN_CREDENTIAL_SHARED
//!            A grant.api on an API with more than one operation lists the
//!            operations it needs in @operations rather than granting all of
//!            them (advisory).                                           WARN_GRANT_ALL_OPERATIONS
//! ```
//!
//! "Own sources" is every top-level node whose package no dependency owns and that no
//! reference source alone declares ([`ModelView::imported_packages`] and
//! [`ModelView::reference_nodes`]). A dependency's nodes are its owner's to check.
//!
//! TypeScript is the reference (`server/typescript/packages/metadata/src/core/systems/systems-rules.ts`);
//! this port reports the same codes, severities, nodes and message text, as C#, Java and Python
//! do. The adopted-key advisory of the same design section reads deployments, so it is a
//! delivery-pack rule in TypeScript, not one of these. Every read resolves (ADR-0039).

use std::sync::Arc;

use indexmap::IndexMap;
use serde_json::Value;

use crate::model_rules::{ModelRule, ModelRuleContext, ModelRuleFinding, ModelView};
use crate::node::{NodeId, Tree};
use crate::rules_check::Severity;
use crate::systems_cron::{Cron, read_cron};
use crate::validate::refs::{SymbolTable, resolve_ref_path, resolve_ref_value};
use crate::validate::rules::available_by_matches;

// ---- codes and rule ids ------------------------------------------------------------------

/// An API declared in the own sources that no app provides.
pub const ERR_API_NO_PROVIDER: &str = "ERR_API_NO_PROVIDER";
/// An API declared in the own sources that two or more apps provide.
pub const ERR_API_TWO_PROVIDERS: &str = "ERR_API_TWO_PROVIDERS";
/// An eventing or batch API an own app provides that no resource, or several, of its system carry.
pub const ERR_API_NOT_CARRIED: &str = "ERR_API_NOT_CARRIED";
/// A job extracts an object from a resource its role holds no grant on.
pub const ERR_EXTRACT_NOT_GRANTED: &str = "ERR_EXTRACT_NOT_GRANTED";
/// A job extracts a materialized view its role may not refresh.
pub const WARN_MATVIEW_NEVER_REFRESHED: &str = "WARN_MATVIEW_NEVER_REFRESHED";
/// An export of an API a job provides promises a field the extracted object lacks or types otherwise.
pub const ERR_EXTRACT_SHAPE_MISMATCH: &str = "ERR_EXTRACT_SHAPE_MISMATCH";
/// A job's schedule cannot keep the frequency or the time an export or import of its API promises.
pub const ERR_SCHEDULE_BREAKS_PROMISE: &str = "ERR_SCHEDULE_BREAKS_PROMISE";
/// An `app.client` runs as a role that holds a grant on a backing resource (database, bucket, cache, etc.).
pub const ERR_CLIENT_STORE_GRANT: &str = "ERR_CLIENT_STORE_GRANT";
/// An `app.service` runs as a role that holds `grant.rdb @access: owner`.
pub const WARN_SERVICE_RUNS_AS_OWNER: &str = "WARN_SERVICE_RUNS_AS_OWNER";
/// A declared credential is presented by two or more distinct roles of its system.
pub const WARN_CREDENTIAL_SHARED: &str = "WARN_CREDENTIAL_SHARED";
/// A `grant.api` omits `@operations` on an API that declares more than one operation.
pub const WARN_GRANT_ALL_OPERATIONS: &str = "WARN_GRANT_ALL_OPERATIONS";
/// A job declares a trigger (@onMessages, @onEvents or @onFiles) without the grant that lets its role consume or read the target.
pub const ERR_TRIGGER_NOT_GRANTED: &str = "ERR_TRIGGER_NOT_GRANTED";

pub const SYSTEMS_RULE_APIS: &str = "apis";
pub const SYSTEMS_RULE_EXTRACTS: &str = "extracts";
pub const SYSTEMS_RULE_SCHEDULES: &str = "schedules";
pub const SYSTEMS_RULE_SECURITY: &str = "security";
pub const SYSTEMS_RULE_TRIGGERS: &str = "triggers";

// ---- vocabulary the rules read -----------------------------------------------------------

pub const TYPE_SYSTEM: &str = "system";
pub const SYSTEM_SUBTYPE_SOFTWARE: &str = "software";
pub const TYPE_APP: &str = "app";
pub const TYPE_RESOURCE: &str = "resource";
const TYPE_ROLE: &str = "role";
const TYPE_CREDENTIAL: &str = "credential";
const TYPE_GRANT: &str = "grant";
const TYPE_API: &str = "api";
const TYPE_OPERATION: &str = "operation";
const TYPE_OBJECT: &str = "object";
const TYPE_FIELD: &str = "field";
const TYPE_SOURCE: &str = "source";

const APP_SUBTYPE_SERVICE: &str = "service";
const APP_SUBTYPE_CLIENT: &str = "client";
pub const APP_SUBTYPE_JOB: &str = "job";
const GRANT_SUBTYPE_RDB: &str = "rdb";
const GRANT_SUBTYPE_OBJECT_STORE: &str = "objectStore";
const GRANT_SUBTYPE_QUEUE: &str = "queue";
const GRANT_SUBTYPE_STREAM: &str = "stream";
const GRANT_SUBTYPE_API: &str = "api";
const API_SUBTYPE_OPERATIONAL: &str = "operational";
const API_SUBTYPE_EVENTING: &str = "eventing";
const API_SUBTYPE_BATCH: &str = "batch";
const OPERATION_SUBTYPE_EXPORT: &str = "export";
const OPERATION_SUBTYPE_IMPORT: &str = "import";
const SOURCE_SUBTYPE_RDB: &str = "rdb";
const SOURCE_KIND_MATERIALIZED_VIEW: &str = "materializedView";

/// The role an app runs as.
const APP_ATTR_RUNS_AS: &str = "runsAs";
/// The APIs an app serves.
const APP_ATTR_PROVIDES: &str = "provides";
/// A job's five-field cron line, in the zone of `@timeZone` (UTC when absent).
pub const APP_ATTR_SCHEDULE: &str = "schedule";
/// The IANA time zone a job's `@schedule` is read in; absent means UTC.
pub const APP_ATTR_TIME_ZONE: &str = "timeZone";
/// The default time zone of a scheduled job when `@timeZone` is absent.
pub const UTC_TIME_ZONE: &str = "UTC";
/// The queues of the job's own system whose messages start it.
const APP_ATTR_ON_MESSAGES: &str = "onMessages";
/// The events whose arrival starts the job.
const APP_ATTR_ON_EVENTS: &str = "onEvents";
/// The object stores of the job's own system whose new files start it.
const APP_ATTR_ON_FILES: &str = "onFiles";
/// The object a job reads to write its exports.
const APP_ATTR_EXTRACTS: &str = "extracts";
/// The eventing or batch APIs a resource carries.
const RESOURCE_ATTR_CARRIES: &str = "carries";
/// The groups a role belongs to.
const ROLE_ATTR_MEMBER_OF: &str = "memberOf";
/// The declared credential a role presents.
const ROLE_ATTR_CREDENTIAL: &str = "credential";
const GRANT_ATTR_RESOURCE: &str = "resource";
const GRANT_ATTR_ACCESS: &str = "access";
const GRANT_ACCESS_OWNER: &str = "owner";
const GRANT_ACCESS_READ: &str = "read";
const GRANT_ACCESS_READ_WRITE: &str = "readWrite";
const GRANT_ACCESS_MANAGE: &str = "manage";
const GRANT_ACCESS_CONSUME: &str = "consume";
const GRANT_ATTR_SCHEMA: &str = "schema";
const GRANT_ATTR_MAINTAIN: &str = "maintain";
const GRANT_ATTR_API: &str = "api";
const GRANT_ATTR_OPERATIONS: &str = "operations";
const GRANT_ATTR_CREDENTIAL: &str = "credential";
const SOURCE_ATTR_RESOURCE: &str = "resource";
const SOURCE_ATTR_SCHEMA: &str = "schema";
const SOURCE_ATTR_KIND: &str = "kind";
const OPERATION_ATTR_OUTPUT_REF: &str = "outputRef";
const OPERATION_ATTR_FREQUENCY: &str = "frequency";
const OPERATION_ATTR_AVAILABLE_BY: &str = "availableBy";

const FREQUENCY_HOURLY: &str = "hourly";
const FREQUENCY_DAILY: &str = "daily";
const FREQUENCY_WEEKLY: &str = "weekly";
const FREQUENCY_MONTHLY: &str = "monthly";
const FREQUENCIES: [&str; 4] = [
    FREQUENCY_HOURLY,
    FREQUENCY_DAILY,
    FREQUENCY_WEEKLY,
    FREQUENCY_MONTHLY,
];

/// Every `api.operational` in `root` that this project only calls, never serves:
/// (1) declared in an imported dependency or a shipped library package,
/// (2) no app in own sources names it in `@provides`, AND
/// (3) at least one app in own sources runs as a role holding `grant.api` on it
/// (directly or via `@memberOf` groups).
pub fn call_only_apis_of(
    tree: &Tree,
    root: NodeId,
    imported_packages: &std::collections::BTreeSet<String>,
    reference_nodes: &std::collections::BTreeSet<String>,
) -> Vec<NodeId> {
    let lib_pkgs = crate::library::library_packages();
    fn package_of_key(key: &str) -> &str {
        key.rsplit_once("::").map_or("", |(pkg, _)| pkg)
    }
    let is_own = |node: NodeId| {
        let key = tree.resolution_key(node);
        !imported_packages.contains(package_of_key(&key)) && !reference_nodes.contains(&key)
    };
    let ref_list = |node: NodeId, attr: &str| -> Vec<&str> {
        match tree.attr(node, attr) {
            Some(Value::String(s)) if !s.is_empty() => vec![s.as_str()],
            Some(Value::Array(items)) => items
                .iter()
                .filter_map(Value::as_str)
                .filter(|s| !s.is_empty())
                .collect(),
            _ => Vec::new(),
        }
    };

    let top_nodes = tree.own_children(root);
    let own_systems: Vec<NodeId> = top_nodes
        .iter()
        .copied()
        .filter(|&n| tree.node(n).type_name == TYPE_SYSTEM && is_own(n))
        .collect();
    if own_systems.is_empty() {
        return Vec::new();
    }

    let symbols = SymbolTable::build(tree, root);
    let mut provided = std::collections::BTreeSet::new();
    let mut called = std::collections::BTreeSet::new();

    for system in own_systems {
        for &app in tree.children(system).iter() {
            if tree.node(app).type_name != TYPE_APP {
                continue;
            }
            for r in ref_list(app, APP_ATTR_PROVIDES) {
                if let Some(api) =
                    resolve_ref_value(&symbols, tree, app, APP_ATTR_PROVIDES, r, TYPE_API)
                {
                    provided.insert(api);
                }
            }
            for role_ref in ref_list(app, APP_ATTR_RUNS_AS) {
                let Some(role) =
                    resolve_ref_value(&symbols, tree, app, APP_ATTR_RUNS_AS, role_ref, TYPE_ROLE)
                else {
                    continue;
                };
                let mut stack = vec![role];
                let mut seen_roles = std::collections::BTreeSet::new();
                while let Some(cur) = stack.pop() {
                    if !seen_roles.insert(cur) {
                        continue;
                    }
                    for &child in tree.children(cur).iter() {
                        let cn = tree.node(child);
                        if cn.type_name == TYPE_GRANT && cn.sub_type == GRANT_SUBTYPE_API {
                            for api_ref in ref_list(child, GRANT_ATTR_API) {
                                if let Some(api) = resolve_ref_value(
                                    &symbols,
                                    tree,
                                    child,
                                    GRANT_ATTR_API,
                                    api_ref,
                                    TYPE_API,
                                ) {
                                    called.insert(api);
                                }
                            }
                        }
                    }
                    for grp_ref in ref_list(cur, ROLE_ATTR_MEMBER_OF) {
                        if let Some(grp) = resolve_ref_value(
                            &symbols,
                            tree,
                            cur,
                            ROLE_ATTR_MEMBER_OF,
                            grp_ref,
                            TYPE_ROLE,
                        ) {
                            stack.push(grp);
                        }
                    }
                }
            }
        }
    }

    top_nodes
        .iter()
        .copied()
        .filter(|&n| {
            let node = tree.node(n);
            if node.type_name != TYPE_API || node.sub_type != API_SUBTYPE_OPERATIONAL {
                return false;
            }
            let external_pkg = !is_own(n) || lib_pkgs.contains(&tree.effective_package(n));
            external_pkg && called.contains(&n) && !provided.contains(&n)
        })
        .collect()
}

// ---- reading the model -------------------------------------------------------------------

/// What every rule reads: the model and one symbol table over it.
struct Reader<'a> {
    model: &'a ModelView<'a>,
    tree: &'a Tree,
    symbols: SymbolTable<'a>,
}

impl<'a> Reader<'a> {
    fn new(model: &'a ModelView<'a>) -> Self {
        Self {
            model,
            tree: model.tree,
            symbols: SymbolTable::build(model.tree, model.root),
        }
    }

    fn type_of(&self, id: NodeId) -> &str {
        &self.tree.node(id).type_name
    }

    fn sub_type_of(&self, id: NodeId) -> &str {
        &self.tree.node(id).sub_type
    }

    /// The string entries of a string or string-array attribute (absent: none).
    fn ref_list(&self, node: NodeId, attr: &str) -> Vec<&'a str> {
        // ADR-0039: resolving, so an inherited value counts.
        match self.tree.attr(node, attr) {
            Some(Value::String(s)) if !s.is_empty() => vec![s.as_str()],
            Some(Value::Array(items)) => items.iter().filter_map(Value::as_str).collect(),
            _ => Vec::new(),
        }
    }

    fn string_attr(&self, node: NodeId, attr: &str) -> Option<&'a str> {
        match self.tree.attr(node, attr) {
            Some(Value::String(s)) if !s.is_empty() => Some(s.as_str()),
            _ => None,
        }
    }

    fn resolve(
        &self,
        from: NodeId,
        attr: &str,
        reference: &str,
        type_name: &str,
    ) -> Option<NodeId> {
        resolve_ref_value(&self.symbols, self.tree, from, attr, reference, type_name)
    }

    fn resolve_first(&self, from: NodeId, attr: &str, type_name: &str) -> Option<NodeId> {
        let refs = self.ref_list(from, attr);
        self.resolve(from, attr, refs.first()?, type_name)
    }

    /// Every value of `attr` on `from` that resolves to a node of `type_name`, in order, each once.
    fn resolve_all(&self, from: NodeId, attr: &str, type_name: &str) -> Vec<NodeId> {
        let mut out = Vec::new();
        for reference in self.ref_list(from, attr) {
            if let Some(node) = self.resolve(from, attr, reference, type_name)
                && !out.contains(&node)
            {
                out.push(node);
            }
        }
        out
    }

    fn is_own(&self, node: NodeId) -> bool {
        self.model.is_own_top_level(self.tree.top_level_of(node))
    }

    fn top_level(&self) -> &'a [NodeId] {
        // ADR-0039 sanctioned own: the metadata root has no super chain, so its own children
        // are its nodes.
        self.tree.own_children(self.model.root)
    }

    fn systems(&self) -> Vec<NodeId> {
        self.top_level()
            .iter()
            .copied()
            .filter(|&n| self.type_of(n) == TYPE_SYSTEM)
            .collect()
    }

    fn members_of(&self, system: NodeId, type_name: &str) -> Vec<NodeId> {
        // ADR-0039: resolving, the system's effective members.
        self.tree
            .children(system)
            .iter()
            .copied()
            .filter(|&c| self.type_of(c) == type_name)
            .collect()
    }

    /// The effective children of `node` of `type_name`.
    fn children_of(&self, node: NodeId, type_name: &str) -> Vec<NodeId> {
        self.members_of(node, type_name)
    }

    fn key(&self, node: NodeId) -> String {
        self.tree.resolution_key(node)
    }

    /// How a node is named in a message: `pkg::System.child` under a system, else its
    /// resolution key.
    fn address(&self, node: NodeId) -> String {
        let top = self.tree.top_level_of(node);
        if node == top {
            self.key(top)
        } else {
            format!("{}.{}", self.key(top), self.tree.node(node).name)
        }
    }

    fn kind(&self, node: NodeId) -> String {
        format!("{}.{}", self.type_of(node), self.sub_type_of(node))
    }

    /// The jobs of the own systems, in load order.
    fn own_jobs(&self) -> Vec<NodeId> {
        self.systems()
            .into_iter()
            .filter(|&s| self.is_own(s))
            .flat_map(|s| self.members_of(s, TYPE_APP))
            .filter(|&app| self.sub_type_of(app) == APP_SUBTYPE_JOB)
            .collect()
    }
}

fn error(code: &str, node: NodeId, message: String) -> ModelRuleFinding {
    ModelRuleFinding::at_node(Severity::Error, code, node, message)
}

// ---- apis --------------------------------------------------------------------------------

/// The apps of the whole model that provide each API, in load order.
fn providers_by_api(r: &Reader<'_>) -> IndexMap<NodeId, Vec<NodeId>> {
    let mut out: IndexMap<NodeId, Vec<NodeId>> = IndexMap::new();
    for system in r.systems() {
        for app in r.members_of(system, TYPE_APP) {
            for api in r.resolve_all(app, APP_ATTR_PROVIDES, TYPE_API) {
                out.entry(api).or_default().push(app);
            }
        }
    }
    out
}

fn carrier_words(sub_type: &str) -> &'static str {
    if sub_type == API_SUBTYPE_BATCH {
        "the resource.objectStore its files sit in"
    } else {
        "the resource.stream or resource.queue its events travel on"
    }
}

fn join_addresses(r: &Reader<'_>, nodes: &[NodeId]) -> String {
    nodes
        .iter()
        .map(|&n| r.address(n))
        .collect::<Vec<_>>()
        .join(", ")
}

pub fn apis_findings(model: &ModelView<'_>) -> Vec<ModelRuleFinding> {
    let r = Reader::new(model);
    let mut out = Vec::new();
    if !r.systems().into_iter().any(|s| r.is_own(s)) {
        return out;
    }
    let providers = providers_by_api(&r);
    for &api in r.top_level() {
        if r.type_of(api) != TYPE_API || !r.is_own(api) {
            continue;
        }
        let apps = providers.get(&api).map_or(&[][..], Vec::as_slice);
        if apps.is_empty() {
            out.push(error(
                ERR_API_NO_PROVIDER,
                api,
                format!(
                    "{} \"{}\" has no provider: no app names it in @{APP_ATTR_PROVIDES}. Add it to the @{APP_ATTR_PROVIDES} of the app that serves it.",
                    r.kind(api),
                    r.key(api)
                ),
            ));
        } else if apps.len() > 1 {
            out.push(error(
                ERR_API_TWO_PROVIDERS,
                api,
                format!(
                    "{} \"{}\" has {} providers ({}); an API has one. Remove it from the @{APP_ATTR_PROVIDES} of all but one.",
                    r.kind(api),
                    r.key(api),
                    apps.len(),
                    join_addresses(&r, apps)
                ),
            ));
        }
    }
    for system in r.systems() {
        if !r.is_own(system) {
            continue;
        }
        let resources = r.members_of(system, TYPE_RESOURCE);
        // A system that declares no resource is known only by its contract (a stub written for
        // a party that publishes no metadata): where it keeps its files and events is not
        // modelled.
        if resources.is_empty() {
            continue;
        }
        for app in r.members_of(system, TYPE_APP) {
            for api in r.resolve_all(app, APP_ATTR_PROVIDES, TYPE_API) {
                let sub = r.sub_type_of(api);
                if sub != API_SUBTYPE_EVENTING && sub != API_SUBTYPE_BATCH {
                    continue;
                }
                let carriers: Vec<NodeId> = resources
                    .iter()
                    .copied()
                    .filter(|&res| {
                        r.resolve_all(res, RESOURCE_ATTR_CARRIES, TYPE_API)
                            .contains(&api)
                    })
                    .collect();
                if carriers.len() == 1 {
                    continue;
                }
                let said = if carriers.is_empty() {
                    format!(
                        "no resource of system \"{}\" carries it. Name it in the @{RESOURCE_ATTR_CARRIES} of {}.",
                        r.key(system),
                        carrier_words(sub)
                    )
                } else {
                    format!(
                        "{} resources of system \"{}\" carry it ({}); one carries it. Remove it from the @{RESOURCE_ATTR_CARRIES} of all but one.",
                        carriers.len(),
                        r.key(system),
                        join_addresses(&r, &carriers)
                    )
                };
                out.push(error(
                    ERR_API_NOT_CARRIED,
                    app,
                    format!(
                        "app \"{}\" provides {} \"{}\", and {said}",
                        r.address(app),
                        r.kind(api),
                        r.key(api)
                    ),
                ));
            }
        }
    }
    out
}

// ---- extracts ----------------------------------------------------------------------------

/// The first source of `obj` that names a resource, with that resource.
fn source_resource(r: &Reader<'_>, obj: NodeId) -> Option<(NodeId, NodeId)> {
    // ADR-0039: resolving, the object's effective sources.
    r.children_of(obj, TYPE_SOURCE)
        .into_iter()
        .find_map(|source| {
            r.resolve_first(source, SOURCE_ATTR_RESOURCE, TYPE_RESOURCE)
                .map(|resource| (source, resource))
        })
}

/// `role` and every group it belongs to, directly or through other groups, each once.
fn roles_held_by(r: &Reader<'_>, role: NodeId, seen: &mut Vec<NodeId>) {
    if seen.contains(&role) {
        return;
    }
    seen.push(role);
    for group in r.resolve_all(role, ROLE_ATTR_MEMBER_OF, TYPE_ROLE) {
        roles_held_by(r, group, seen);
    }
}

/// The grants of `role` (and of its groups) on `resource` that cover `source`'s schema (a
/// grant with no schema covers every one).
fn grants_covering(r: &Reader<'_>, role: NodeId, resource: NodeId, source: NodeId) -> Vec<NodeId> {
    let schema = r.string_attr(source, SOURCE_ATTR_SCHEMA);
    let mut roles = Vec::new();
    roles_held_by(r, role, &mut roles);
    let mut out = Vec::new();
    for held in roles {
        // ADR-0039: resolving, the grants each role effectively holds.
        for g in r.children_of(held, TYPE_GRANT) {
            if r.sub_type_of(g) == GRANT_SUBTYPE_API {
                continue;
            }
            if r.resolve_first(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE) != Some(resource) {
                continue;
            }
            if r.sub_type_of(g) == GRANT_SUBTYPE_RDB
                && let Some(granted) = r.string_attr(g, GRANT_ATTR_SCHEMA)
                && Some(granted) != schema
            {
                continue;
            }
            out.push(g);
        }
    }
    out
}

/// A field's shape, for comparison and messages: its subtype, with `[]` when it is an array.
fn shape(r: &Reader<'_>, field: NodeId) -> String {
    let array = if r.tree.resolved_is_array(field) {
        "[]"
    } else {
        ""
    };
    format!("{}{array}", r.sub_type_of(field))
}

fn fields_by_name<'a>(r: &Reader<'a>, obj: NodeId) -> IndexMap<&'a str, NodeId> {
    // ADR-0039: resolving, so inherited fields count.
    let mut out = IndexMap::new();
    for f in r.children_of(obj, TYPE_FIELD) {
        out.insert(r.tree.node(f).name.as_str(), f);
    }
    out
}

fn check_grant_and_refresh(
    r: &Reader<'_>,
    job: NodeId,
    obj: NodeId,
    out: &mut Vec<ModelRuleFinding>,
) {
    let Some(role) = r.resolve_first(job, APP_ATTR_RUNS_AS, TYPE_ROLE) else {
        return;
    };
    let Some((source, resource)) = source_resource(r, obj) else {
        return;
    };
    let grants = grants_covering(r, role, resource, source);
    let schema = r.string_attr(source, SOURCE_ATTR_SCHEMA);
    let where_ = format!(
        "resource \"{}\"{}",
        r.address(resource),
        schema.map_or_else(String::new, |s| format!(" (schema {s})"))
    );
    if grants.is_empty() {
        out.push(error(
            ERR_EXTRACT_NOT_GRANTED,
            job,
            format!(
                "job \"{}\" extracts \"{}\" from {where_}, and its role \"{}\" holds no grant on it. Add a grant.{} on it to role \"{}\".",
                r.address(job),
                r.key(obj),
                r.address(role),
                r.sub_type_of(resource),
                r.address(role)
            ),
        ));
        return;
    }
    if r.sub_type_of(source) != SOURCE_SUBTYPE_RDB
        || r.string_attr(source, SOURCE_ATTR_KIND) != Some(SOURCE_KIND_MATERIALIZED_VIEW)
    {
        return;
    }
    let refreshes = grants.iter().any(|&g| {
        r.tree.attr(g, GRANT_ATTR_MAINTAIN) == Some(&Value::Bool(true))
            || r.tree.attr(g, GRANT_ATTR_ACCESS).and_then(Value::as_str) == Some(GRANT_ACCESS_OWNER)
    });
    if !refreshes {
        out.push(ModelRuleFinding::at_node(
            Severity::Warn,
            WARN_MATVIEW_NEVER_REFRESHED,
            job,
            format!(
                "job \"{}\" extracts the materialized view \"{}\", and its role \"{}\" may not refresh it (no grant on {where_} with @{GRANT_ATTR_MAINTAIN}: true or @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_OWNER}), so the job reads it as last refreshed. Add @{GRANT_ATTR_MAINTAIN}: true to the grant if the job should refresh it first.",
                r.address(job),
                r.key(obj),
                r.address(role)
            ),
        ));
    }
}

fn check_shapes(r: &Reader<'_>, job: NodeId, obj: NodeId, out: &mut Vec<ModelRuleFinding>) {
    let have = fields_by_name(r, obj);
    for api in r.resolve_all(job, APP_ATTR_PROVIDES, TYPE_API) {
        if r.sub_type_of(api) != API_SUBTYPE_BATCH {
            continue;
        }
        // ADR-0039: resolving, the API's effective operations.
        for op in r.children_of(api, TYPE_OPERATION) {
            if r.sub_type_of(op) != OPERATION_SUBTYPE_EXPORT {
                continue;
            }
            let Some(promised) = r.resolve_first(op, OPERATION_ATTR_OUTPUT_REF, TYPE_OBJECT) else {
                continue;
            };
            for (name, want) in fields_by_name(r, promised) {
                let got = have.get(name).copied();
                if got.is_some_and(|g| shape(r, g) == shape(r, want)) {
                    continue;
                }
                let has = match got {
                    None => "has no such field".to_string(),
                    Some(g) => format!("has it as {}", shape(r, g)),
                };
                out.push(error(
                    ERR_EXTRACT_SHAPE_MISMATCH,
                    job,
                    format!(
                        "job \"{}\" extracts \"{}\" for export \"{}.{}\", which promises field \"{name}\" ({}); \"{}\" {has}.",
                        r.address(job),
                        r.key(obj),
                        r.key(api),
                        r.tree.node(op).name,
                        shape(r, want),
                        r.key(obj)
                    ),
                ));
            }
        }
    }
}

pub fn extracts_findings(model: &ModelView<'_>) -> Vec<ModelRuleFinding> {
    let r = Reader::new(model);
    let mut out = Vec::new();
    for job in r.own_jobs() {
        let Some(obj) = r.resolve_first(job, APP_ATTR_EXTRACTS, TYPE_OBJECT) else {
            continue;
        };
        check_grant_and_refresh(&r, job, obj, &mut out);
        check_shapes(&r, job, obj, &mut out);
    }
    out
}

// ---- schedules ---------------------------------------------------------------------------

/// One day of the span every period is judged over: two whole years from 2027-01-01, one of
/// them a leap year, so every weekday falls on every date and every month length occurs.
#[derive(Debug, Clone, Copy)]
struct Day {
    month: u32,
    /// Day of the month, from 1.
    date: u32,
    /// 1 (Monday) to 7 (Sunday).
    weekday: u32,
    /// Days in this day's month.
    month_length: u32,
}

const SPAN_FIRST_YEAR: u32 = 2027;
const SPAN_YEARS: u32 = 2;
/// 2027-01-01 is a Friday.
const SPAN_FIRST_WEEKDAY: u32 = 5;
const WEEKDAY_NAMES: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

fn days_in_month(year: u32, month: u32) -> u32 {
    match month {
        2 if (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400) => {
            29
        }
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

fn span() -> Vec<Day> {
    let mut out = Vec::new();
    let mut weekday = SPAN_FIRST_WEEKDAY;
    for year in SPAN_FIRST_YEAR..SPAN_FIRST_YEAR + SPAN_YEARS {
        for month in 1..=12 {
            let month_length = days_in_month(year, month);
            for date in 1..=month_length {
                out.push(Day {
                    month,
                    date,
                    weekday,
                    month_length,
                });
                weekday = weekday % 7 + 1;
            }
        }
    }
    out
}

/// One stretch of one day (an index into the span), in minutes from midnight, both ends
/// included.
#[derive(Debug, Clone, Copy)]
struct Stretch {
    day: usize,
    from: u32,
    to: u32,
}

/// Whether the cron runs on `day`: both day fields restricted means either may match (cron's rule).
fn runs_on_day(c: &Cron, day: &Day) -> bool {
    if c.month.as_ref().is_some_and(|m| !m.contains(&day.month)) {
        return false;
    }
    let by_date = c.day.as_ref().is_none_or(|d| d.contains(&day.date));
    let by_weekday = c.weekday.as_ref().is_none_or(|w| w.contains(&day.weekday));
    if c.day.is_some() && c.weekday.is_some() {
        by_date || by_weekday
    } else {
        by_date && by_weekday
    }
}

fn runs_within(c: &Cron, days: &[Day], s: &Stretch) -> bool {
    if !runs_on_day(c, &days[s.day]) {
        return false;
    }
    for h in s.from / 60..=s.to / 60 {
        if c.hour.as_ref().is_some_and(|hours| !hours.contains(&h)) {
            continue;
        }
        let in_stretch = |m: u32| (s.from..=s.to).contains(&(h * 60 + m));
        let any = match &c.minute {
            None => (0..60).any(in_stretch),
            Some(minutes) => minutes.iter().copied().any(in_stretch),
        };
        if any {
            return true;
        }
    }
    false
}

/// `HH:MM` as minutes from midnight (already in its form, so 0 on anything else).
fn minutes_of(hhmm: &str) -> u32 {
    let (h, m) = hhmm.split_once(':').unwrap_or(("0", "0"));
    h.parse::<u32>().unwrap_or(0) * 60 + m.parse::<u32>().unwrap_or(0)
}

fn full_days(first: usize, count: usize) -> Vec<Stretch> {
    (0..count)
        .map(|i| Stretch {
            day: first + i,
            from: 0,
            to: 1439,
        })
        .collect()
}

/// The windows of a period that ends `offset` whole days in, then up to `by_minutes` on the
/// next day.
fn window_by(first: usize, offset: usize, by_minutes: u32) -> Vec<Stretch> {
    let mut w = full_days(first, offset);
    w.push(Stretch {
        day: first + offset,
        from: 0,
        to: by_minutes,
    });
    w
}

/// Each period of `frequency` in the span, as the stretches a run must fall in: the whole
/// period, or, with `by`, the period's start up to that time. Hourly and daily windows lie in
/// one day; weekly and monthly ones may cover several.
fn windows(days: &[Day], frequency: &str, by: Option<&str>) -> Vec<Vec<Stretch>> {
    let mut out = Vec::new();
    for (i, day) in days.iter().enumerate() {
        match frequency {
            FREQUENCY_HOURLY => {
                let minute = by.map_or(59, |b| b[1..].parse::<u32>().unwrap_or(0));
                for h in 0..24 {
                    out.push(vec![Stretch {
                        day: i,
                        from: h * 60,
                        to: h * 60 + minute,
                    }]);
                }
            }
            FREQUENCY_DAILY => out.push(vec![Stretch {
                day: i,
                from: 0,
                to: by.map_or(1439, minutes_of),
            }]),
            FREQUENCY_WEEKLY => {
                if day.weekday == 1 && i + 7 <= days.len() {
                    out.push(match by.and_then(|b| b.split_once(' ')) {
                        None => full_days(i, 7),
                        Some((name, hhmm)) => {
                            let offset = WEEKDAY_NAMES.iter().position(|n| *n == name).unwrap_or(0);
                            window_by(i, offset, minutes_of(hhmm))
                        }
                    });
                }
            }
            FREQUENCY_MONTHLY => {
                if day.date == 1 {
                    out.push(match by.and_then(|b| b.split_once(' ')) {
                        None => full_days(i, day.month_length as usize),
                        Some((dom, hhmm)) => {
                            let offset = dom.parse::<usize>().unwrap_or(1).saturating_sub(1);
                            window_by(i, offset, minutes_of(hhmm))
                        }
                    });
                }
            }
            _ => {}
        }
    }
    out
}

fn period(frequency: &str) -> &'static str {
    match frequency {
        FREQUENCY_HOURLY => "hour",
        FREQUENCY_DAILY => "day",
        FREQUENCY_WEEKLY => "week (Monday to Sunday, UTC)",
        _ => "month",
    }
}

/// Why `cron` cannot keep `frequency` (by `by`), or `None` when it can.
fn breach(cron: &Cron, days: &[Day], frequency: &str, by: Option<&str>) -> Option<String> {
    let keeps = |windows: Vec<Vec<Stretch>>| {
        windows
            .iter()
            .all(|w| w.iter().any(|s| runs_within(cron, days, s)))
    };
    if !keeps(windows(days, frequency, None)) {
        return Some(format!("it does not run every {}", period(frequency)));
    }
    if let Some(by) = by
        && !keeps(windows(days, frequency, Some(by)))
    {
        return Some(format!(
            "it does not run by {by} every {}",
            period(frequency)
        ));
    }
    None
}

pub fn schedules_findings(model: &ModelView<'_>) -> Vec<ModelRuleFinding> {
    let r = Reader::new(model);
    let mut out = Vec::new();
    let mut days: Option<Vec<Day>> = None;
    for job in r.own_jobs() {
        let Some(schedule) = r.string_attr(job, APP_ATTR_SCHEDULE) else {
            continue;
        };
        // A schedule with no one meaning is not judged: the platform packs refuse it with the
        // reason.
        let Ok(cron) = read_cron(schedule) else {
            continue;
        };
        let zone = r.string_attr(job, APP_ATTR_TIME_ZONE);
        // An export's @availableBy is a UTC time and is not judged against a schedule in another
        // zone (ADR-0070).
        let utc = zone.is_none() || zone == Some(UTC_TIME_ZONE);
        for api in r.resolve_all(job, APP_ATTR_PROVIDES, TYPE_API) {
            if r.sub_type_of(api) != API_SUBTYPE_BATCH {
                continue;
            }
            // ADR-0039: resolving, the API's effective operations.
            for op in r.children_of(api, TYPE_OPERATION) {
                let sub = r.sub_type_of(op);
                if sub != OPERATION_SUBTYPE_EXPORT && sub != OPERATION_SUBTYPE_IMPORT {
                    continue;
                }
                let Some(frequency) = r
                    .string_attr(op, OPERATION_ATTR_FREQUENCY)
                    .filter(|f| FREQUENCIES.contains(f))
                else {
                    continue;
                };
                // A malformed @availableBy is the loader's to refuse; here it is read only in
                // its own form.
                let by = if utc && sub == OPERATION_SUBTYPE_EXPORT {
                    r.string_attr(op, OPERATION_ATTR_AVAILABLE_BY)
                        .filter(|b| available_by_matches(frequency, b))
                } else {
                    None
                };
                let days = days.get_or_insert_with(span);
                let Some(why) = breach(&cron, days, frequency, by) else {
                    continue;
                };
                let op_name = &r.tree.node(op).name;
                let promise = if sub == OPERATION_SUBTYPE_EXPORT {
                    format!(
                        "export \"{}.{op_name}\" promises a file {frequency}{}",
                        r.key(api),
                        by.map_or_else(String::new, |b| format!(", by {b} UTC"))
                    )
                } else {
                    format!(
                        "import \"{}.{op_name}\" expects a file {frequency}",
                        r.key(api)
                    )
                };
                out.push(error(
                    ERR_SCHEDULE_BREAKS_PROMISE,
                    job,
                    format!(
                        "job \"{}\" runs on \"{schedule}\", and {promise}: {why}. Change the schedule or the promise.",
                        r.address(job)
                    ),
                ));
            }
        }
    }
    out
}

// ---- security ----------------------------------------------------------------------------

/// Every grant (resolving, ADR-0039) held by `role` or any group it belongs to via `@memberOf`.
fn held_grants(r: &Reader<'_>, role: NodeId) -> Vec<NodeId> {
    let mut roles = Vec::new();
    roles_held_by(r, role, &mut roles);
    roles
        .into_iter()
        .flat_map(|held| r.children_of(held, TYPE_GRANT))
        .collect()
}

/// Distinct declared credentials `role` presents directly (`role @credential`) or on any grant (`grant.* @credential`).
fn presented_credentials(r: &Reader<'_>, role: NodeId) -> Vec<NodeId> {
    let mut out = Vec::new();
    let mut add = |cred: Option<NodeId>| {
        if let Some(c) = cred
            && !out.contains(&c)
        {
            out.push(c);
        }
    };
    add(r.resolve_first(role, ROLE_ATTR_CREDENTIAL, TYPE_CREDENTIAL));
    // ADR-0039: resolving, the grants the role effectively holds.
    for g in r.children_of(role, TYPE_GRANT) {
        add(r.resolve_first(g, GRANT_ATTR_CREDENTIAL, TYPE_CREDENTIAL));
    }
    out
}

pub fn security_findings(model: &ModelView<'_>) -> Vec<ModelRuleFinding> {
    let r = Reader::new(model);
    let mut out = Vec::new();
    for system in r.systems() {
        if !r.is_own(system) {
            continue;
        }
        let apps = r.members_of(system, TYPE_APP);
        let roles = r.members_of(system, TYPE_ROLE);

        // 1. A browser/device client must not hold a direct grant on a backing resource.
        for &app in &apps {
            if r.sub_type_of(app) != APP_SUBTYPE_CLIENT {
                continue;
            }
            let Some(role) = r.resolve_first(app, APP_ATTR_RUNS_AS, TYPE_ROLE) else {
                continue;
            };
            for g in held_grants(&r, role) {
                if r.sub_type_of(g) == GRANT_SUBTYPE_API {
                    continue;
                }
                let Some(resource) = r.resolve_first(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE) else {
                    continue;
                };
                out.push(error(
                    ERR_CLIENT_STORE_GRANT,
                    app,
                    format!(
                        "client app \"{}\" runs as role \"{}\", which holds a {} on resource \"{}\". A browser or device client cannot safely hold a store credential; remove the resource grant and call a service API with grant.api instead.",
                        r.address(app),
                        r.address(role),
                        r.kind(g),
                        r.address(resource)
                    ),
                ));
            }
        }

        // 2. A long-running service should not run as a schema owner.
        for &app in &apps {
            if r.sub_type_of(app) != APP_SUBTYPE_SERVICE {
                continue;
            }
            let Some(role) = r.resolve_first(app, APP_ATTR_RUNS_AS, TYPE_ROLE) else {
                continue;
            };
            for g in held_grants(&r, role) {
                if r.sub_type_of(g) != GRANT_SUBTYPE_RDB
                    || r.tree.attr(g, GRANT_ATTR_ACCESS).and_then(Value::as_str)
                        != Some(GRANT_ACCESS_OWNER)
                {
                    continue;
                }
                let Some(resource) = r.resolve_first(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE) else {
                    continue;
                };
                let schema = r.string_attr(g, GRANT_ATTR_SCHEMA);
                let where_ = format!(
                    "resource \"{}\"{}",
                    r.address(resource),
                    schema.map_or_else(String::new, |s| format!(" (schema {s})"))
                );
                out.push(ModelRuleFinding::at_node(
                    Severity::Warn,
                    WARN_SERVICE_RUNS_AS_OWNER,
                    app,
                    format!(
                        "service \"{}\" runs as role \"{}\", which holds @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_OWNER} on {where_}. A running service should hold readWrite or read; keep @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_OWNER} on a separate migration role.",
                        r.address(app),
                        r.address(role)
                    ),
                ));
            }
        }

        // 3. A declared credential shared by two or more distinct roles.
        let mut holders_by_cred: IndexMap<NodeId, Vec<NodeId>> = IndexMap::new();
        for &role in &roles {
            for cred in presented_credentials(&r, role) {
                holders_by_cred.entry(cred).or_default().push(role);
            }
        }
        for cred in r.members_of(system, TYPE_CREDENTIAL) {
            let holders = holders_by_cred.get(&cred).map_or(&[][..], Vec::as_slice);
            if holders.len() <= 1 {
                continue;
            }
            out.push(ModelRuleFinding::at_node(
                Severity::Warn,
                WARN_CREDENTIAL_SHARED,
                cred,
                format!(
                    "credential \"{}\" is shared by {} roles ({}). Give each identity its own credential so one can be rotated or revoked without affecting the others.",
                    r.address(cred),
                    holders.len(),
                    join_addresses(&r, holders)
                ),
            ));
        }

        // 4. A grant.api omitting @operations on an API with more than one operation.
        for &role in &roles {
            // ADR-0039: resolving, the grants the role effectively holds.
            for g in r.children_of(role, TYPE_GRANT) {
                if r.sub_type_of(g) != GRANT_SUBTYPE_API {
                    continue;
                }
                if !r.ref_list(g, GRANT_ATTR_OPERATIONS).is_empty() {
                    continue;
                }
                let Some(api) = r.resolve_first(g, GRANT_ATTR_API, TYPE_API) else {
                    continue;
                };
                // ADR-0039: resolving, the API's effective operations.
                let ops = r.children_of(api, TYPE_OPERATION);
                if ops.len() <= 1 {
                    continue;
                }
                out.push(ModelRuleFinding::at_node(
                    Severity::Warn,
                    WARN_GRANT_ALL_OPERATIONS,
                    role,
                    format!(
                        "role \"{}\" holds a grant.api on \"{}\" with no @{GRANT_ATTR_OPERATIONS}, granting all {} operations. List the operations this role needs in @{GRANT_ATTR_OPERATIONS}.",
                        r.address(role),
                        r.key(api),
                        ops.len()
                    ),
                ));
            }
        }
    }
    out
}

// ---- triggers ----------------------------------------------------------------------------

const OBJECT_STORE_READ_ACCESSES: [&str; 3] = [
    GRANT_ACCESS_READ,
    GRANT_ACCESS_READ_WRITE,
    GRANT_ACCESS_MANAGE,
];

fn resolve_on_events(r: &Reader<'_>, job: NodeId) -> Vec<(NodeId, NodeId)> {
    let mut out = Vec::new();
    for reference in r.ref_list(job, APP_ATTR_ON_EVENTS) {
        let Some(path) = resolve_ref_path(
            &r.symbols,
            r.tree,
            job,
            APP_ATTR_ON_EVENTS,
            reference,
            &[TYPE_OPERATION],
        ) else {
            continue;
        };
        if path.len() < 2 {
            continue;
        }
        let api = path[path.len() - 2];
        let ev = path[path.len() - 1];
        if r.type_of(api) != TYPE_API || r.type_of(ev) != TYPE_OPERATION {
            continue;
        }
        if !out.contains(&(api, ev)) {
            out.push((api, ev));
        }
    }
    out
}

pub fn triggers_findings(model: &ModelView<'_>) -> Vec<ModelRuleFinding> {
    let r = Reader::new(model);
    let mut out = Vec::new();
    for job in r.own_jobs() {
        let queues = r.resolve_all(job, APP_ATTR_ON_MESSAGES, TYPE_RESOURCE);
        let events = resolve_on_events(&r, job);
        let stores = r.resolve_all(job, APP_ATTR_ON_FILES, TYPE_RESOURCE);
        if queues.is_empty() && events.is_empty() && stores.is_empty() {
            continue;
        }

        let role = r.resolve_first(job, APP_ATTR_RUNS_AS, TYPE_ROLE);
        let grants = role.map_or_else(Vec::new, |rl| held_grants(&r, rl));

        for queue in queues {
            let allowed = grants.iter().any(|&g| {
                r.sub_type_of(g) == GRANT_SUBTYPE_QUEUE
                    && r.resolve_first(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE) == Some(queue)
                    && r.string_attr(g, GRANT_ATTR_ACCESS) == Some(GRANT_ACCESS_CONSUME)
            });
            if allowed {
                continue;
            }
            let message = match role {
                None => format!(
                    "job \"{}\" triggers on queue \"{}\" (@{APP_ATTR_ON_MESSAGES}), and declares no @{APP_ATTR_RUNS_AS} role to consume it. Give the job a @{APP_ATTR_RUNS_AS} role holding grant.queue @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_CONSUME} on \"{}\".",
                    r.address(job),
                    r.address(queue),
                    r.address(queue),
                ),
                Some(rl) => format!(
                    "job \"{}\" triggers on queue \"{}\" (@{APP_ATTR_ON_MESSAGES}), and its role \"{}\" holds no grant.queue with @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_CONSUME} on it. Add grant.queue @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_CONSUME} on \"{}\" to role \"{}\".",
                    r.address(job),
                    r.address(queue),
                    r.address(rl),
                    r.address(queue),
                    r.address(rl),
                ),
            };
            out.push(error(ERR_TRIGGER_NOT_GRANTED, job, message));
        }

        for (api, ev) in events {
            let ev_name = r.tree.node(ev).name.as_str();
            let event_address = format!("{}.{ev_name}", r.key(api));
            let via_api = grants.iter().any(|&g| {
                if r.sub_type_of(g) != GRANT_SUBTYPE_API {
                    return false;
                }
                if r.resolve_first(g, GRANT_ATTR_API, TYPE_API) != Some(api) {
                    return false;
                }
                let ops = r.ref_list(g, GRANT_ATTR_OPERATIONS);
                ops.is_empty() || ops.contains(&ev_name)
            });
            let via_carrier = grants.iter().any(|&g| {
                let sub = r.sub_type_of(g);
                if sub != GRANT_SUBTYPE_STREAM && sub != GRANT_SUBTYPE_QUEUE {
                    return false;
                }
                if r.string_attr(g, GRANT_ATTR_ACCESS) != Some(GRANT_ACCESS_CONSUME) {
                    return false;
                }
                r.resolve_first(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE)
                    .is_some_and(|res| {
                        r.resolve_all(res, RESOURCE_ATTR_CARRIES, TYPE_API)
                            .contains(&api)
                    })
            });
            if via_api || via_carrier {
                continue;
            }
            let message = match role {
                None => format!(
                    "job \"{}\" triggers on event \"{event_address}\" (@{APP_ATTR_ON_EVENTS}), and declares no @{APP_ATTR_RUNS_AS} role to consume it. Give the job a @{APP_ATTR_RUNS_AS} role holding a grant.api covering \"{event_address}\" or a consuming grant.stream / grant.queue on the resource carrying \"{}\".",
                    r.address(job),
                    r.key(api),
                ),
                Some(rl) => format!(
                    "job \"{}\" triggers on event \"{event_address}\" (@{APP_ATTR_ON_EVENTS}), and its role \"{}\" holds no grant that consumes it. Add a grant.api covering \"{event_address}\" (or a grant.stream / grant.queue with @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_CONSUME} on its carrying resource) to role \"{}\".",
                    r.address(job),
                    r.address(rl),
                    r.address(rl),
                ),
            };
            out.push(error(ERR_TRIGGER_NOT_GRANTED, job, message));
        }

        for store in stores {
            let allowed = grants.iter().any(|&g| {
                r.sub_type_of(g) == GRANT_SUBTYPE_OBJECT_STORE
                    && r.resolve_first(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE) == Some(store)
                    && r.string_attr(g, GRANT_ATTR_ACCESS)
                        .is_some_and(|a| OBJECT_STORE_READ_ACCESSES.contains(&a))
            });
            if allowed {
                continue;
            }
            let message = match role {
                None => format!(
                    "job \"{}\" triggers on object store \"{}\" (@{APP_ATTR_ON_FILES}), and declares no @{APP_ATTR_RUNS_AS} role to read it. Give the job a @{APP_ATTR_RUNS_AS} role holding grant.objectStore with read access on \"{}\".",
                    r.address(job),
                    r.address(store),
                    r.address(store),
                ),
                Some(rl) => format!(
                    "job \"{}\" triggers on object store \"{}\" (@{APP_ATTR_ON_FILES}), and its role \"{}\" holds no grant.objectStore with read access ({}) on it. Add a reading grant.objectStore on \"{}\" to role \"{}\".",
                    r.address(job),
                    r.address(store),
                    r.address(rl),
                    OBJECT_STORE_READ_ACCESSES.join(", "),
                    r.address(store),
                    r.address(rl),
                ),
            };
            out.push(error(ERR_TRIGGER_NOT_GRANTED, job, message));
        }
    }
    out
}

// ---- the rules the systems provider registers, in order ----------------------------------

struct SystemsRule {
    id: &'static str,
    check: fn(&ModelView<'_>) -> Vec<ModelRuleFinding>,
}

impl ModelRule for SystemsRule {
    fn id(&self) -> &str {
        self.id
    }

    fn check(
        &self,
        model: &ModelView<'_>,
        _context: &ModelRuleContext,
    ) -> Result<Vec<ModelRuleFinding>, String> {
        Ok((self.check)(model))
    }
}

/// The systems provider's rules, in registration order: `apis`, `extracts`, `schedules`, `security`, `triggers`.
pub fn systems_rules() -> Vec<Arc<dyn ModelRule>> {
    vec![
        Arc::new(SystemsRule {
            id: SYSTEMS_RULE_APIS,
            check: apis_findings,
        }),
        Arc::new(SystemsRule {
            id: SYSTEMS_RULE_EXTRACTS,
            check: extracts_findings,
        }),
        Arc::new(SystemsRule {
            id: SYSTEMS_RULE_SCHEDULES,
            check: schedules_findings,
        }),
        Arc::new(SystemsRule {
            id: SYSTEMS_RULE_SECURITY,
            check: security_findings,
        }),
        Arc::new(SystemsRule {
            id: SYSTEMS_RULE_TRIGGERS,
            check: triggers_findings,
        }),
    ]
}
