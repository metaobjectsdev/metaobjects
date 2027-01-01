//! Cross-port security-test plan (ADR-0066 Amendment 1).
//!
//! Engine, not emit: `security-tests` renders these records into a runnable Rust HTTP test crate,
//! and the shared conformance corpus (`fixtures/security-tests-conformance/`) gates this walk
//! against the TypeScript reference across every port.
//!
//! Rust exception: axum's `Router` exposes no route table at runtime, so Rust sets
//! `include_route_inventory: false` and omits the final `route_inventory` case.

use std::collections::{BTreeMap, BTreeSet};

use metaobjects::collection::Collection;
use metaobjects::config::ApiGuardMode;
use metaobjects::naming::{
    NamingCtx, NamingRegistry, collection_segment, emits_instance_artifacts, is_tph_subtype,
    primary_rdb_source, source_is_read_only, top_level_objects,
};
use metaobjects::node::{NodeId, Tree};
use metaobjects::reference::reference_nodes_of;
use metaobjects::rules_names::{OperationKind, rules_names_of};
use metaobjects::validate::util::ObjectIndex;
use serde_json::{Map, Value, json};

use crate::generator::{ERR_UNSUPPORTED, GenContext, GenError};
use crate::layers::rules::crud_permission_name;
use crate::layers::service::{call_only_apis_of, service_packages_in};
use crate::plan::{Plan, is_served_read};
use crate::sent_secrets::is_credential;

/// Default page ceiling when `api.pagination` is absent in `.metaobjects/config.json`.
pub const DEFAULT_MAX_PAGE_LIMIT: u64 = 1000;

/// Supported CRUD verb names for `expose`.
pub const CRUD_VERBS: &[&str] = &["list", "get", "create", "update", "delete"];
const APPEND_ONLY_VERBS: &[&str] = &["list", "get", "create"];
const TPH_POLYMORPHIC_VERBS: &[&str] = &["list", "get"];

const TYPE_OBJECT: &str = "object";
const TYPE_FIELD: &str = "field";
const TYPE_IDENTITY: &str = "identity";
const TYPE_RELATIONSHIP: &str = "relationship";
const TYPE_BINDING: &str = "binding";
const SUBTYPE_ENTITY: &str = "entity";
const SUBTYPE_PROJECTION: &str = "projection";
const SUBTYPE_REPORT: &str = "report";
const SUBTYPE_PRIMARY: &str = "primary";
const SUBTYPE_REST: &str = "rest";

const ATTR_DISCRIMINATOR: &str = "discriminator";
const ATTR_DISCRIMINATOR_VALUE: &str = "discriminatorValue";
const ATTR_CARDINALITY: &str = "cardinality";
const ATTR_THROUGH: &str = "through";
const ATTR_OBJECT_REF: &str = "objectRef";
const ATTR_INPUT_REF: &str = "inputRef";
const ATTR_FIELDS: &str = "fields";
const ATTR_REQUIRED: &str = "required";
const ATTR_MUTABILITY: &str = "mutability";
const ATTR_FORM_EXCLUDE: &str = "formExclude";
const ATTR_GENERATION: &str = "generation";
const ATTR_AUTO_SET: &str = "autoSet";
const ATTR_STRING_FORMAT: &str = "stringFormat";
const ATTR_VALUES: &str = "values";
const ATTR_METHOD: &str = "method";
const ATTR_PATH: &str = "path";

/// Uppercase HTTP method for a route in the security test plan.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum SecurityHttpMethod {
    Get,
    Post,
    Patch,
    Put,
    Delete,
}

impl SecurityHttpMethod {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Get => "GET",
            Self::Post => "POST",
            Self::Patch => "PATCH",
            Self::Put => "PUT",
            Self::Delete => "DELETE",
        }
    }

    pub const fn rank(self) -> u8 {
        match self {
            Self::Get => 0,
            Self::Post => 1,
            Self::Patch => 2,
            Self::Put => 3,
            Self::Delete => 4,
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.to_ascii_uppercase().as_str() {
            "GET" => Some(Self::Get),
            "POST" => Some(Self::Post),
            "PATCH" => Some(Self::Patch),
            "PUT" => Some(Self::Put),
            "DELETE" => Some(Self::Delete),
            _ => None,
        }
    }
}

/// Kind of generated security test case.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecurityTestCaseKind {
    Unauthenticated,
    Forbidden,
    Granted,
    LimitTooLarge,
    RouteInventory,
}

impl SecurityTestCaseKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unauthenticated => "unauthenticated",
            Self::Forbidden => "forbidden",
            Self::Granted => "granted",
            Self::LimitTooLarge => "limit_too_large",
            Self::RouteInventory => "route_inventory",
        }
    }
}

/// Which route surface to enumerate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SecurityTestSurface {
    /// Canonical cross-port model surface (used by `fixtures/security-tests-conformance/`).
    #[default]
    All,
    /// Exact routes mounted by Rust's `service-routes` axum transport (e.g. composite-key
    /// entities mount only `list` and `create`, without `/{id}`).
    Service,
}

impl SecurityTestSurface {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "all" => Some(Self::All),
            "service" => Some(Self::Service),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Service => "service",
        }
    }
}

/// Options controlling [`security_test_plan`].
#[derive(Debug, Clone)]
pub struct SecurityTestPlanOptions {
    /// API mount prefix (e.g. `"/api"`). Default `""`.
    pub api_prefix: String,
    /// Optional subset of CRUD verbs (`list|get|create|update|delete`).
    pub expose: Option<Vec<String>>,
    /// Route surface to walk.
    pub surface: SecurityTestSurface,
    /// Whether to append the suite-level `route_inventory` case. Rust sets this to `false`
    /// because axum exposes no route table at runtime.
    pub include_route_inventory: bool,
}

impl Default for SecurityTestPlanOptions {
    fn default() -> Self {
        Self {
            api_prefix: String::new(),
            expose: None,
            surface: SecurityTestSurface::All,
            include_route_inventory: false,
        }
    }
}

/// One generated HTTP route in the security test plan.
#[derive(Debug, Clone, PartialEq)]
pub struct SecurityTestRoute {
    pub method: SecurityHttpMethod,
    pub path: String,
    pub permission: Option<String>,
    pub paginated: bool,
    pub read_only_refusal: bool,
    pub entity_name: Option<String>,
    pub sample_params: BTreeMap<String, String>,
    pub sample_body: Option<Value>,
    pub sample_query: BTreeMap<String, String>,
}

/// One test case derived from the model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecurityTestCase {
    pub method: Option<SecurityHttpMethod>,
    pub path: Option<String>,
    pub case: SecurityTestCaseKind,
    pub permission: Option<String>,
    pub limit: Option<u64>,
}

/// Complete security test plan for a model.
#[derive(Debug, Clone, PartialEq)]
pub struct SecurityTestPlan {
    pub guarded: bool,
    pub max_limit: u64,
    pub routes: Vec<SecurityTestRoute>,
    pub cases: Vec<SecurityTestCase>,
}

impl SecurityTestPlan {
    /// Strip Rust renderer hints and serialize to the cross-port conformance JSON shape
    /// (`fixtures/security-tests-conformance/`).
    pub fn to_conformance_json(&self) -> Value {
        let routes: Vec<Value> = self
            .routes
            .iter()
            .map(|r| {
                let mut m = Map::new();
                m.insert("method".to_string(), json!(r.method.as_str()));
                m.insert("path".to_string(), json!(r.path));
                m.insert("permission".to_string(), json!(r.permission));
                m.insert("paginated".to_string(), json!(r.paginated));
                if r.read_only_refusal {
                    m.insert("readOnlyRefusal".to_string(), json!(true));
                }
                Value::Object(m)
            })
            .collect();
        let cases: Vec<Value> = self
            .cases
            .iter()
            .map(|c| {
                let mut m = Map::new();
                m.insert(
                    "method".to_string(),
                    json!(c.method.map(SecurityHttpMethod::as_str)),
                );
                m.insert("path".to_string(), json!(c.path));
                m.insert("case".to_string(), json!(c.case.as_str()));
                m.insert("permission".to_string(), json!(c.permission));
                if let Some(lim) = c.limit {
                    m.insert("limit".to_string(), json!(lim));
                }
                Value::Object(m)
            })
            .collect();
        json!({
            "guarded": self.guarded,
            "maxLimit": self.max_limit,
            "routes": routes,
            "cases": cases,
        })
    }
}

fn normalize_prefix(prefix: &str) -> String {
    let trimmed = prefix.trim_end_matches('/');
    if trimmed.is_empty() {
        String::new()
    } else if trimmed.starts_with('/') {
        trimmed.to_string()
    } else {
        format!("/{trimmed}")
    }
}

fn with_prefix(prefix: &str, path: &str) -> String {
    let clean = if path.starts_with('/') {
        path.to_string()
    } else {
        format!("/{path}")
    };
    format!("{prefix}{clean}")
}

/// Convert `:param` placeholders to canonical `{param}` form.
fn canonical_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    let bytes = path.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b':' && i + 1 < bytes.len() && is_param_start(bytes[i + 1]) {
            out.push('{');
            i += 1;
            while i < bytes.len() && is_param_cont(bytes[i]) {
                out.push(bytes[i] as char);
                i += 1;
            }
            out.push('}');
        } else {
            let ch = path[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn is_param_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

fn is_param_cont(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Extract `{param}` placeholder names from a canonical path, in order.
fn path_params(path: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = path;
    while let Some(open) = rest.find('{') {
        let after = &rest[open + 1..];
        let Some(close) = after.find('}') else {
            break;
        };
        let name = &after[..close];
        if !name.is_empty() {
            out.push(name.to_string());
        }
        rest = &after[close + 1..];
    }
    out
}

fn sample_id_for_subtype(sub_type: Option<&str>, non_destructive: bool) -> String {
    match sub_type {
        Some("uuid") => "00000000-0000-0000-0000-000000000000".to_string(),
        Some("string") => {
            if non_destructive {
                "nonexistent".to_string()
            } else {
                "sample".to_string()
            }
        }
        _ => {
            if non_destructive {
                "999999".to_string()
            } else {
                "1".to_string()
            }
        }
    }
}

fn primary_key_fields(tree: &Tree, obj: NodeId) -> Vec<String> {
    for &c in tree.children(obj).iter() {
        let n = tree.node(c);
        if n.type_name == TYPE_IDENTITY && n.sub_type == SUBTYPE_PRIMARY {
            match tree.attr(c, ATTR_FIELDS) {
                Some(Value::String(s)) => return vec![s.clone()],
                Some(Value::Array(arr)) => {
                    return arr
                        .iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect();
                }
                _ => {}
            }
        }
    }
    Vec::new()
}

fn single_key_field(tree: &Tree, obj: NodeId) -> Option<String> {
    let fields = primary_key_fields(tree, obj);
    if fields.len() == 1 {
        fields.into_iter().next()
    } else {
        None
    }
}

fn field_subtype(tree: &Tree, obj: NodeId, field_name: Option<&str>) -> Option<String> {
    let target = match field_name {
        Some(n) => n.to_string(),
        None => single_key_field(tree, obj)?,
    };
    for &c in tree.children(obj).iter() {
        let n = tree.node(c);
        if n.type_name == TYPE_FIELD && n.name == target {
            return Some(n.sub_type.clone());
        }
    }
    None
}

fn sample_scalar_for_field(tree: &Tree, field: NodeId) -> Value {
    let sub = tree.node(field).sub_type.as_str();
    match sub {
        "string" => match tree.attr(field, ATTR_STRING_FORMAT).and_then(Value::as_str) {
            Some("email") => json!("a@example.com"),
            Some("hostname") => json!("example.com"),
            _ => json!("a"),
        },
        "uri" => json!("https://example.com"),
        "inet" => json!("127.0.0.1"),
        "int" | "long" | "double" | "float" | "currency" => json!(1),
        "decimal" => json!("1.00"),
        "boolean" => json!(true),
        "enum" => {
            let first = tree
                .attr(field, ATTR_VALUES)
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(Value::as_str)
                .unwrap_or("a");
            json!(first)
        }
        "date" => json!("2025-01-01"),
        "time" => json!("12:00:00"),
        "timestamp" => json!("2025-01-01T00:00:00Z"),
        "uuid" => json!("00000000-0000-0000-0000-000000000000"),
        "duration" => json!("PT1S"),
        "object" | "map" => json!({}),
        _ => json!("a"),
    }
}

fn is_generated_primary_field(tree: &Tree, obj: NodeId, field_name: &str) -> bool {
    for &c in tree.children(obj).iter() {
        let n = tree.node(c);
        if n.type_name == TYPE_IDENTITY && n.sub_type == SUBTYPE_PRIMARY {
            let is_generated = tree
                .attr(c, ATTR_GENERATION)
                .and_then(Value::as_str)
                .is_some_and(|g| matches!(g, "increment" | "uuid"));
            if !is_generated {
                continue;
            }
            let fields = primary_key_fields(tree, obj);
            if fields.iter().any(|f| f == field_name) {
                return true;
            }
        }
    }
    false
}

fn is_derived_field(tree: &Tree, field: NodeId) -> bool {
    tree.children(field)
        .iter()
        .any(|&c| tree.node(c).type_name == "origin")
}

/// Minimal valid JSON body for creating (or replacing) an entity: populates every settable
/// `@required` field so transport-layer body validation passes and requests reach the policy check.
fn sample_payload_for_entity(tree: &Tree, obj: NodeId, is_update: bool) -> Value {
    let mut map = Map::new();
    for &c in tree.children(obj).iter() {
        let n = tree.node(c);
        if n.type_name != TYPE_FIELD {
            continue;
        }
        if tree.attr(c, ATTR_REQUIRED).and_then(Value::as_bool) != Some(true) {
            continue;
        }
        if is_generated_primary_field(tree, obj, &n.name)
            || is_credential(tree, c)
            || is_derived_field(tree, c)
        {
            continue;
        }
        if tree.attr(c, ATTR_FORM_EXCLUDE).and_then(Value::as_bool) == Some(true) {
            continue;
        }
        if tree.attr(c, ATTR_AUTO_SET).is_some() {
            continue;
        }
        let mutability = tree.attr(c, ATTR_MUTABILITY).and_then(Value::as_str);
        if mutability == Some("readOnly") || (is_update && mutability == Some("writeOnce")) {
            continue;
        }
        let scalar = sample_scalar_for_field(tree, c);
        let val = if n.is_array && n.sub_type != "map" {
            Value::Array(vec![scalar])
        } else {
            scalar
        };
        map.insert(metaobjects::field_json_name(tree, c).to_string(), val);
    }
    Value::Object(map)
}

fn sample_payload_for_input(tree: &Tree, input: NodeId, exclude_key_field: Option<&str>) -> Value {
    let mut map = Map::new();
    for &c in tree.children(input).iter() {
        let n = tree.node(c);
        if n.type_name != TYPE_FIELD {
            continue;
        }
        if exclude_key_field == Some(n.name.as_str()) {
            continue;
        }
        if tree.attr(c, ATTR_REQUIRED).and_then(Value::as_bool) != Some(true) {
            continue;
        }
        let scalar = sample_scalar_for_field(tree, c);
        let val = if n.is_array && n.sub_type != "map" {
            Value::Array(vec![scalar])
        } else {
            scalar
        };
        map.insert(metaobjects::field_json_name(tree, c).to_string(), val);
    }
    Value::Object(map)
}

fn sample_query_for_input(
    tree: &Tree,
    input: NodeId,
    exclude_key_field: Option<&str>,
) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if let Value::Object(map) = sample_payload_for_input(tree, input, exclude_key_field) {
        for (k, v) in map {
            let s = match v {
                Value::String(s) => s,
                Value::Number(n) => n.to_string(),
                Value::Bool(b) => b.to_string(),
                other => other.to_string(),
            };
            out.insert(k, s);
        }
    }
    out
}

fn verbs_of(fixed: &[&str], expose: Option<&[String]>) -> BTreeSet<String> {
    match expose {
        Some(list) => fixed
            .iter()
            .filter(|v| list.iter().any(|e| e == **v))
            .map(|v| (*v).to_string())
            .collect(),
        None => fixed.iter().map(|v| (*v).to_string()).collect(),
    }
}

fn crud_perm(tree: &Tree, obj: NodeId, verb: &str, guarded: bool) -> Option<String> {
    if !guarded {
        return None;
    }
    let pkg = tree.effective_package(obj);
    let name = &tree.node(obj).name;
    Some(crud_permission_name(&pkg, name, verb))
}

#[allow(clippy::too_many_arguments)]
fn add_crud_routes(
    out: &mut Vec<SecurityTestRoute>,
    tree: &Tree,
    obj: NodeId,
    base_path: &str,
    verbs: &BTreeSet<String>,
    guarded: bool,
    read_only: bool,
    is_report: bool,
    keyed: bool,
) {
    let entity_name = Some(tree.node(obj).name.clone());
    let key_sub = field_subtype(tree, obj, None);
    let sample_id = sample_id_for_subtype(key_sub.as_deref(), false);
    let item_path = format!("{base_path}/{{id}}");
    let mut id_params = BTreeMap::new();
    id_params.insert("id".to_string(), sample_id);

    if read_only {
        out.push(SecurityTestRoute {
            method: SecurityHttpMethod::Get,
            path: base_path.to_string(),
            permission: crud_perm(tree, obj, "list", guarded),
            paginated: !is_report,
            read_only_refusal: false,
            entity_name: entity_name.clone(),
            sample_params: BTreeMap::new(),
            sample_body: None,
            sample_query: BTreeMap::new(),
        });
        out.push(SecurityTestRoute {
            method: SecurityHttpMethod::Post,
            path: base_path.to_string(),
            permission: None,
            paginated: false,
            read_only_refusal: true,
            entity_name: entity_name.clone(),
            sample_params: BTreeMap::new(),
            sample_body: None,
            sample_query: BTreeMap::new(),
        });
        if keyed {
            out.push(SecurityTestRoute {
                method: SecurityHttpMethod::Get,
                path: item_path.clone(),
                permission: crud_perm(tree, obj, "get", guarded),
                paginated: false,
                read_only_refusal: false,
                entity_name: entity_name.clone(),
                sample_params: id_params.clone(),
                sample_body: None,
                sample_query: BTreeMap::new(),
            });
            for method in [
                SecurityHttpMethod::Patch,
                SecurityHttpMethod::Put,
                SecurityHttpMethod::Delete,
            ] {
                out.push(SecurityTestRoute {
                    method,
                    path: item_path.clone(),
                    permission: None,
                    paginated: false,
                    read_only_refusal: true,
                    entity_name: entity_name.clone(),
                    sample_params: id_params.clone(),
                    sample_body: None,
                    sample_query: BTreeMap::new(),
                });
            }
        }
        return;
    }

    if verbs.contains("list") {
        out.push(SecurityTestRoute {
            method: SecurityHttpMethod::Get,
            path: base_path.to_string(),
            permission: crud_perm(tree, obj, "list", guarded),
            paginated: true,
            read_only_refusal: false,
            entity_name: entity_name.clone(),
            sample_params: BTreeMap::new(),
            sample_body: None,
            sample_query: BTreeMap::new(),
        });
    }
    if verbs.contains("create") {
        out.push(SecurityTestRoute {
            method: SecurityHttpMethod::Post,
            path: base_path.to_string(),
            permission: crud_perm(tree, obj, "create", guarded),
            paginated: false,
            read_only_refusal: false,
            entity_name: entity_name.clone(),
            sample_params: BTreeMap::new(),
            sample_body: Some(sample_payload_for_entity(tree, obj, false)),
            sample_query: BTreeMap::new(),
        });
    }
    if keyed && verbs.contains("get") {
        out.push(SecurityTestRoute {
            method: SecurityHttpMethod::Get,
            path: item_path.clone(),
            permission: crud_perm(tree, obj, "get", guarded),
            paginated: false,
            read_only_refusal: false,
            entity_name: entity_name.clone(),
            sample_params: id_params.clone(),
            sample_body: None,
            sample_query: BTreeMap::new(),
        });
    }
    if keyed && verbs.contains("update") {
        for method in [SecurityHttpMethod::Patch, SecurityHttpMethod::Put] {
            out.push(SecurityTestRoute {
                method,
                path: item_path.clone(),
                permission: crud_perm(tree, obj, "update", guarded),
                paginated: false,
                read_only_refusal: false,
                entity_name: entity_name.clone(),
                sample_params: id_params.clone(),
                sample_body: Some(json!({})),
                sample_query: BTreeMap::new(),
            });
        }
    }
    if keyed && verbs.contains("delete") {
        let mut del_params = BTreeMap::new();
        del_params.insert(
            "id".to_string(),
            sample_id_for_subtype(key_sub.as_deref(), true),
        );
        out.push(SecurityTestRoute {
            method: SecurityHttpMethod::Delete,
            path: item_path,
            permission: crud_perm(tree, obj, "delete", guarded),
            paginated: false,
            read_only_refusal: false,
            entity_name,
            sample_params: del_params,
            sample_body: None,
            sample_query: BTreeMap::new(),
        });
    }
}

fn add_m2m_routes(
    out: &mut Vec<SecurityTestRoute>,
    tree: &Tree,
    index: &ObjectIndex,
    source: NodeId,
    base_path: &str,
    guarded: bool,
) {
    let entity_name = Some(tree.node(source).name.clone());
    let key_sub = field_subtype(tree, source, None);
    let sample_id = sample_id_for_subtype(key_sub.as_deref(), false);
    for &c in tree.children(source).iter() {
        let n = tree.node(c);
        if n.type_name != TYPE_RELATIONSHIP {
            continue;
        }
        if tree.attr(c, ATTR_CARDINALITY).and_then(Value::as_str) != Some("many") {
            continue;
        }
        if tree.attr(c, ATTR_THROUGH).is_none() {
            continue;
        }
        let Some(target) = index.ref_target(tree, c, ATTR_OBJECT_REF) else {
            continue;
        };
        let mut params = BTreeMap::new();
        params.insert("id".to_string(), sample_id.clone());
        out.push(SecurityTestRoute {
            method: SecurityHttpMethod::Get,
            path: format!("{base_path}/{{id}}/{}", n.name),
            permission: crud_perm(tree, target, "list", guarded),
            paginated: false,
            read_only_refusal: false,
            entity_name: entity_name.clone(),
            sample_params: params,
            sample_body: None,
            sample_query: BTreeMap::new(),
        });
    }
}

fn is_descendant_of(tree: &Tree, node: NodeId, ancestor: NodeId) -> bool {
    let mut cur = tree.node(node).super_node;
    let mut seen = vec![node];
    while let Some(n) = cur {
        if n == ancestor {
            return true;
        }
        if seen.contains(&n) {
            break;
        }
        seen.push(n);
        cur = tree.node(n).super_node;
    }
    false
}

/// Concrete TPH subtypes descending from `base` with own `@discriminatorValue`, sorted by name.
fn tph_subtypes(tree: &Tree, root: NodeId, base: NodeId) -> Vec<(NodeId, String)> {
    // ADR-0039 sanctioned own: `@discriminator` identifies the hierarchy base itself.
    let has_disc = tree
        .own_attr(base, ATTR_DISCRIMINATOR)
        .and_then(|a| a.value.as_str())
        .is_some_and(|s| !s.is_empty());
    if !has_disc {
        return Vec::new();
    }
    let mut subs = Vec::new();
    for obj in top_level_objects(tree, root) {
        let n = tree.node(obj);
        if n.is_abstract || n.type_name != TYPE_OBJECT || n.sub_type != SUBTYPE_ENTITY {
            continue;
        }
        if obj == base || !is_descendant_of(tree, obj, base) {
            continue;
        }
        // ADR-0039 sanctioned own: `@discriminatorValue` belongs to this concrete subtype.
        let Some(val) = tree
            .own_attr(obj, ATTR_DISCRIMINATOR_VALUE)
            .and_then(|a| a.value.as_str())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        subs.push((obj, val.to_lowercase()));
    }
    subs.sort_by(|(a, _), (b, _)| tree.node(*a).name.cmp(&tree.node(*b).name));
    subs
}

fn add_declared_operation_route(
    out: &mut Vec<SecurityTestRoute>,
    tree: &Tree,
    index: &ObjectIndex,
    op: &metaobjects::rules_names::RulesNamesOperation,
    target_path: Option<&str>,
    prefix: &str,
) {
    let binding = tree.children(op.node).iter().copied().find(|&c| {
        let n = tree.node(c);
        n.type_name == TYPE_BINDING && n.sub_type == SUBTYPE_REST
    });
    let declared_method = binding
        .and_then(|b| tree.attr(b, ATTR_METHOD))
        .and_then(Value::as_str);
    let declared_path = binding
        .and_then(|b| tree.attr(b, ATTR_PATH))
        .and_then(Value::as_str);

    let method = declared_method
        .and_then(SecurityHttpMethod::parse)
        .unwrap_or(match op.kind {
            OperationKind::Query => SecurityHttpMethod::Get,
            OperationKind::Command => SecurityHttpMethod::Post,
        });

    let raw_path = match declared_path {
        Some(p) => with_prefix(prefix, p),
        None => {
            let key_seg = if op.keyed {
                let k = op
                    .input_key_field
                    .clone()
                    .or_else(|| op.target.and_then(|t| single_key_field(tree, t)))
                    .unwrap_or_else(|| "id".to_string());
                Some(format!("{{{k}}}"))
            } else {
                None
            };
            match (target_path, key_seg) {
                (Some(base), Some(k)) => format!("{base}/{k}/{}", op.name),
                (Some(base), None) => format!("{base}/{}", op.name),
                (None, Some(k)) => with_prefix(prefix, &format!("/{k}/{}", op.name)),
                (None, None) => with_prefix(prefix, &format!("/{}", op.name)),
            }
        }
    };
    let path = canonical_path(&raw_path);
    let from_query = matches!(method, SecurityHttpMethod::Get | SecurityHttpMethod::Delete);
    let mut sample_params = BTreeMap::new();
    for param in path_params(&path) {
        let sub = op.target.and_then(|t| field_subtype(tree, t, Some(&param)));
        sample_params.insert(param, sample_id_for_subtype(sub.as_deref(), false));
    }
    let input = index.ref_target(tree, op.node, ATTR_INPUT_REF);
    let sample_body = if !from_query {
        Some(match input {
            Some(inp) => sample_payload_for_input(tree, inp, op.input_key_field.as_deref()),
            None => json!({}),
        })
    } else {
        None
    };
    let sample_query = if from_query {
        input
            .map(|inp| sample_query_for_input(tree, inp, op.input_key_field.as_deref()))
            .unwrap_or_default()
    } else {
        BTreeMap::new()
    };

    out.push(SecurityTestRoute {
        method,
        path,
        permission: op.permission.clone(),
        paginated: false,
        read_only_refusal: false,
        entity_name: op.target.map(|t| tree.node(t).name.clone()),
        sample_params,
        sample_body,
        sample_query,
    });
}

fn compare_code_units(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn finalize_plan(
    raw_routes: Vec<SecurityTestRoute>,
    guarded: bool,
    max_limit: u64,
    include_route_inventory: bool,
) -> SecurityTestPlan {
    let mut seen: BTreeSet<(SecurityHttpMethod, String)> = BTreeSet::new();
    let mut routes: Vec<SecurityTestRoute> = Vec::new();
    for r in raw_routes {
        if seen.insert((r.method, r.path.clone())) {
            routes.push(r);
        }
    }
    routes.sort_by(|a, b| {
        compare_code_units(&a.path, &b.path).then_with(|| a.method.rank().cmp(&b.method.rank()))
    });

    let mut cases = Vec::new();
    for r in &routes {
        if let Some(perm) = &r.permission {
            cases.push(SecurityTestCase {
                method: Some(r.method),
                path: Some(r.path.clone()),
                case: SecurityTestCaseKind::Unauthenticated,
                permission: None,
                limit: None,
            });
            cases.push(SecurityTestCase {
                method: Some(r.method),
                path: Some(r.path.clone()),
                case: SecurityTestCaseKind::Forbidden,
                permission: None,
                limit: None,
            });
            cases.push(SecurityTestCase {
                method: Some(r.method),
                path: Some(r.path.clone()),
                case: SecurityTestCaseKind::Granted,
                permission: Some(perm.clone()),
                limit: None,
            });
        }
        if r.paginated {
            cases.push(SecurityTestCase {
                method: Some(r.method),
                path: Some(r.path.clone()),
                case: SecurityTestCaseKind::LimitTooLarge,
                permission: r.permission.clone(),
                limit: Some(max_limit + 1),
            });
        }
    }
    if include_route_inventory && !routes.is_empty() {
        cases.push(SecurityTestCase {
            method: None,
            path: None,
            case: SecurityTestCaseKind::RouteInventory,
            permission: None,
            limit: None,
        });
    }
    SecurityTestPlan {
        guarded,
        max_limit,
        routes,
        cases,
    }
}

/// Derive the security test plan for `tree` / `root` / `collection`.
///
/// With `opts.surface == SecurityTestSurface::All`, implements the canonical cross-port model
/// surface verified by `fixtures/security-tests-conformance/`.
pub fn security_test_plan(
    tree: &Tree,
    root: NodeId,
    collection: &Collection,
    opts: &SecurityTestPlanOptions,
) -> Result<SecurityTestPlan, GenError> {
    let prefix = normalize_prefix(&opts.api_prefix);
    let guarded = collection.config.api_guard() == Some(ApiGuardMode::Required);
    let max_limit = collection
        .config
        .api_pagination()
        .map(|p| u64::from(p.max_limit))
        .unwrap_or(DEFAULT_MAX_PAGE_LIMIT);
    let index = ObjectIndex::build(tree, root);
    let registry = NamingRegistry::builtin();
    let naming = NamingCtx::new(&registry, &collection.physical_naming);
    let fail = |e: metaobjects::errors::MetaError| GenError::new(ERR_UNSUPPORTED, e.to_string());

    let mut raw_routes = Vec::new();
    let mut entity_paths: BTreeMap<NodeId, String> = BTreeMap::new();

    for obj in top_level_objects(tree, root) {
        let n = tree.node(obj);
        if n.is_abstract || n.type_name != TYPE_OBJECT {
            continue;
        }
        if is_tph_subtype(tree, obj) {
            continue;
        }
        if matches!(n.sub_type.as_str(), SUBTYPE_PROJECTION | SUBTYPE_REPORT) {
            if !is_served_read(tree, obj) {
                continue;
            }
            let seg = collection_segment(tree, obj, &naming).map_err(fail)?;
            let base_path = with_prefix(&prefix, &seg);
            let is_report = n.sub_type == SUBTYPE_REPORT;
            let keyed = !is_report && single_key_field(tree, obj).is_some();
            entity_paths.insert(obj, base_path.clone());
            let verbs = if keyed {
                verbs_of(&["list", "get"], None)
            } else {
                verbs_of(&["list"], None)
            };
            add_crud_routes(
                &mut raw_routes,
                tree,
                obj,
                &base_path,
                &verbs,
                guarded,
                true,
                is_report,
                keyed,
            );
            continue;
        }
        if n.sub_type != SUBTYPE_ENTITY || !emits_instance_artifacts(tree, obj) {
            continue;
        }
        let read_only = primary_rdb_source(tree, obj, &naming)
            .map_err(fail)?
            .is_some_and(|s| source_is_read_only(tree, s));
        if read_only {
            continue;
        }
        let seg = collection_segment(tree, obj, &naming).map_err(fail)?;
        let base_path = with_prefix(&prefix, &seg);
        entity_paths.insert(obj, base_path.clone());

        let subs = tph_subtypes(tree, root, obj);
        let keyed = primary_key_fields(tree, obj).len() <= 1;
        let obj_verbs = if metaobjects::append_only::is_append_only(tree, root, obj) {
            APPEND_ONLY_VERBS
        } else {
            CRUD_VERBS
        };
        let base_verbs = if subs.is_empty() {
            verbs_of(obj_verbs, opts.expose.as_deref())
        } else {
            verbs_of(TPH_POLYMORPHIC_VERBS, opts.expose.as_deref())
        };
        add_crud_routes(
            &mut raw_routes,
            tree,
            obj,
            &base_path,
            &base_verbs,
            guarded,
            false,
            false,
            keyed,
        );
        if keyed {
            add_m2m_routes(&mut raw_routes, tree, &index, obj, &base_path, guarded);
        }

        for (sub_node, segment) in subs {
            let sub_path = format!("{base_path}/{segment}");
            entity_paths.insert(sub_node, sub_path.clone());
            let sub_list = if metaobjects::append_only::is_append_only(tree, root, sub_node) {
                APPEND_ONLY_VERBS
            } else {
                CRUD_VERBS
            };
            let sub_verbs = verbs_of(sub_list, opts.expose.as_deref());
            add_crud_routes(
                &mut raw_routes,
                tree,
                sub_node,
                &sub_path,
                &sub_verbs,
                guarded,
                false,
                false,
                keyed,
            );
            if keyed {
                add_m2m_routes(&mut raw_routes, tree, &index, sub_node, &sub_path, guarded);
            }
        }
    }

    let reference_nodes =
        reference_nodes_of(tree, root, &collection.reference_ids).map_err(fail)?;
    let call_only: BTreeSet<NodeId> =
        call_only_apis_of(tree, root, &collection.imported_packages, &reference_nodes)
            .into_iter()
            .collect();

    for pkg in rules_names_of(tree, root, &index, &collection.config.rules, &|_| true) {
        for e in &pkg.entities {
            if metaobjects::append_only::is_append_only(tree, root, e.node)
                || primary_key_fields(tree, e.node).len() > 1
            {
                continue;
            }
            let Some(base_path) = entity_paths.get(&e.node) else {
                continue;
            };
            let key_sub = field_subtype(tree, e.node, None);
            let sample_id = sample_id_for_subtype(key_sub.as_deref(), false);
            for c in &e.commands {
                let mut params = BTreeMap::new();
                params.insert("id".to_string(), sample_id.clone());
                raw_routes.push(SecurityTestRoute {
                    method: SecurityHttpMethod::Post,
                    path: format!("{base_path}/{{id}}/{}", c.name),
                    permission: c.permission.clone(),
                    paginated: false,
                    read_only_refusal: false,
                    entity_name: Some(e.name.clone()),
                    sample_params: params,
                    sample_body: Some(json!({})),
                    sample_query: BTreeMap::new(),
                });
            }
        }
        for op in &pkg.operations {
            if let Some(api) = tree.node(op.node).parent
                && call_only.contains(&api)
            {
                continue;
            }
            let target_path = match op.target {
                Some(t) => match entity_paths.get(&t) {
                    Some(p) => Some(p.as_str()),
                    None => continue,
                },
                None => None,
            };
            add_declared_operation_route(&mut raw_routes, tree, &index, op, target_path, &prefix);
        }
    }

    Ok(finalize_plan(
        raw_routes,
        guarded,
        max_limit,
        opts.include_route_inventory,
    ))
}

/// Derive the security test plan for a [`GenContext`], honoring `opts.surface` (`Service`
/// matches Rust's `service-routes` axum transport; `All` matches the cross-port model surface).
pub fn security_test_plan_for_ctx(
    ctx: &GenContext<'_>,
    opts: &SecurityTestPlanOptions,
) -> Result<SecurityTestPlan, GenError> {
    if opts.surface == SecurityTestSurface::All {
        return security_test_plan(ctx.tree, ctx.root, ctx.collection, opts);
    }

    let tree = ctx.tree;
    let prefix = normalize_prefix(&opts.api_prefix);
    let guarded = ctx.collection.config.api_guard() == Some(ApiGuardMode::Required);
    let max_limit = ctx
        .collection
        .config
        .api_pagination()
        .map(|p| u64::from(p.max_limit))
        .unwrap_or(DEFAULT_MAX_PAGE_LIMIT);
    let plan = Plan::of(ctx)?;
    let index = ObjectIndex::build(tree, ctx.root);
    let mut raw_routes = Vec::new();

    for svc in service_packages_in(ctx, &plan)? {
        let mut entity_paths: Vec<Option<String>> = Vec::with_capacity(svc.entities.len());
        for e in &svc.entities {
            let Some(s) = plan.structs.iter().find(|s| s.node == e.store.node) else {
                entity_paths.push(None);
                continue;
            };
            let Some(route) = &s.route else {
                entity_paths.push(None);
                continue;
            };
            let base_path = with_prefix(&prefix, &route.path);
            entity_paths.push(Some(base_path.clone()));

            let keyed = e.store.key.is_some();
            let read_only = e.store.read_only;
            let is_report = s.is_report;
            let verbs = if read_only {
                if keyed {
                    verbs_of(&["list", "get"], None)
                } else {
                    verbs_of(&["list"], None)
                }
            } else if e.store.append_only {
                verbs_of(APPEND_ONLY_VERBS, opts.expose.as_deref())
            } else {
                verbs_of(CRUD_VERBS, opts.expose.as_deref())
            };
            add_crud_routes(
                &mut raw_routes,
                tree,
                e.store.node,
                &base_path,
                &verbs,
                guarded,
                read_only,
                is_report,
                keyed,
            );
            if keyed {
                add_m2m_routes(
                    &mut raw_routes,
                    tree,
                    &index,
                    e.store.node,
                    &base_path,
                    guarded,
                );
            }
            let key_sub = field_subtype(tree, e.store.node, None);
            let sample_id = sample_id_for_subtype(key_sub.as_deref(), false);
            for c in &e.commands {
                let mut params = BTreeMap::new();
                params.insert("id".to_string(), sample_id.clone());
                let perm = if c.permission.is_some() {
                    let mut found_t = None;
                    for &f in tree.children(e.store.node).iter() {
                        for &t in tree.children(f).iter() {
                            if tree.node(t).type_name == "transition"
                                && tree.node(t).name == c.transition.name
                            {
                                found_t = Some(t);
                                break;
                            }
                        }
                        if found_t.is_some() {
                            break;
                        }
                    }
                    found_t.and_then(|t| {
                        metaobjects::rules_names::command_permission(tree, e.store.node, t)
                    })
                } else {
                    None
                };
                raw_routes.push(SecurityTestRoute {
                    method: SecurityHttpMethod::Post,
                    path: format!("{base_path}/{{id}}/{}", c.transition.name),
                    permission: perm,
                    paginated: false,
                    read_only_refusal: false,
                    entity_name: Some(e.store.object.clone()),
                    sample_params: params,
                    sample_body: Some(json!({})),
                    sample_query: BTreeMap::new(),
                });
            }
        }
        for op in &svc.operations {
            let target_path = match op.target {
                Some(idx) => match entity_paths.get(idx).and_then(|p| p.as_deref()) {
                    Some(p) => Some(p),
                    None => continue,
                },
                None => None,
            };
            add_declared_operation_route(
                &mut raw_routes,
                tree,
                &index,
                &op.names,
                target_path,
                &prefix,
            );
        }
    }

    Ok(finalize_plan(
        raw_routes,
        guarded,
        max_limit,
        opts.include_route_inventory,
    ))
}
