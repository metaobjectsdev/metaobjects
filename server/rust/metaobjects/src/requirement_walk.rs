//! Requirement test identities, claim resolution and ledger walk (ADR-0057).
//!
//! Ported 1:1 from the TypeScript reference (`requirement-walk.ts`) and pinned cross-port
//! by `fixtures/requirement-test-identity-conformance/`.

use std::collections::{BTreeMap, BTreeSet};

use indexmap::IndexMap;
use serde_json::Value;

use crate::node::{NodeId, PACKAGE_SEP, Tree};
use crate::sha256::sha256_hex;

pub const TYPE_REQUIREMENT: &str = "requirement";
pub const REQUIREMENT_SUBTYPE_FUNCTIONAL: &str = "functional";
pub const REQUIREMENT_SUBTYPE_ARCHITECTURAL: &str = "architectural";

pub const REQUIREMENT_ATTR_LEVEL: &str = "level";
pub const REQUIREMENT_ATTR_STATUS: &str = "status";
pub const REQUIREMENT_ATTR_STATEMENT: &str = "statement";
pub const REQUIREMENT_ATTR_COUNTEREXAMPLE: &str = "counterexample";
pub const REQUIREMENT_ATTR_IMPLEMENTED_BY: &str = "implementedBy";
pub const REQUIREMENT_ATTR_DISPOSITION: &str = "disposition";
pub const REQUIREMENT_ATTR_TRACKED_BY: &str = "trackedBy";
pub const REQUIREMENT_ATTR_SUPERSEDED_BY: &str = "supersededBy";

pub const REQUIREMENT_STATUS_PLANNED: &str = "planned";
pub const REQUIREMENT_STATUS_LIVE: &str = "live";
pub const REQUIREMENT_STATUS_PARTIAL: &str = "partial";
pub const REQUIREMENT_STATUS_RETIRED: &str = "retired";
pub const REQUIREMENT_STATUSES: &[&str] = &[
    REQUIREMENT_STATUS_PLANNED,
    REQUIREMENT_STATUS_LIVE,
    REQUIREMENT_STATUS_PARTIAL,
    REQUIREMENT_STATUS_RETIRED,
];
pub const REQUIREMENT_STATUSES_REQUIRING_LIVE_NODES: &[&str] =
    &[REQUIREMENT_STATUS_LIVE, REQUIREMENT_STATUS_PARTIAL];
pub const REQUIREMENT_STATUSES_OUTSTANDING: &[&str] =
    &[REQUIREMENT_STATUS_PLANNED, REQUIREMENT_STATUS_PARTIAL];

pub const REQUIREMENT_DISPOSITION_ACCEPTED: &str = "accepted";
pub const REQUIREMENT_DISPOSITION_DEFERRED: &str = "deferred";

pub const REQUIREMENT_MIN_LEVEL: i64 = 1;
pub const REQUIREMENT_MAX_LEVEL: i64 = 5;
pub const REQUIREMENT_LEVEL_SOLUTION: i64 = 1;
pub const REQUIREMENT_LEVEL_SERVICE: i64 = 3;
pub const REQUIREMENT_LINK_FLOOR_LEVEL: i64 = 4;
pub const REQUIREMENT_LEVEL_MEMBER: i64 = 5;

pub const NO_UNIT: &str = "*";
const DIGEST_VERSION: &str = "requirement-digest/v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RequirementTestGrain {
    Concern,
    Member,
}

impl RequirementTestGrain {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "concern" => Ok(Self::Concern),
            "member" => Ok(Self::Member),
            other => Err(format!(
                "unknown requirement-test grain \"{other}\": expected \"concern\" or \"member\"."
            )),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequirementAddress {
    pub node: NodeId,
    pub path: String,
    pub package: String,
}

impl RequirementAddress {
    pub fn fqn(&self) -> String {
        address_of(&self.package, &self.path)
    }
}

/// Qualified address: `<package>::<path>`, or `<path>` when `package` is empty.
pub fn address_of(package: &str, path: &str) -> String {
    if package.is_empty() {
        path.to_string()
    } else {
        format!("{package}{PACKAGE_SEP}{path}")
    }
}

/// Effective package for a requirement node (ADR-0059 D3/D10): walk up the parent chain
/// to the nearest enclosing non-root node with a declared `package`, else take the top-level
/// ancestor's `file_default_package`, else `""`.
pub fn effective_requirement_package(tree: &Tree, id: NodeId) -> String {
    let mut cur = id;
    loop {
        let node = tree.node(cur);
        if let Some(pkg) = node.package.as_deref().filter(|p| !p.is_empty()) {
            return pkg.to_string();
        }
        match node.parent {
            Some(parent) if tree.node(parent).parent.is_some() => {
                cur = parent;
            }
            _ => {
                return node.file_default_package.clone().unwrap_or_default();
            }
        }
    }
}

/// Every `requirement.*` node in walk order, each with its dotted path and effective package.
pub fn collect_addressed_requirements(tree: &Tree, root: NodeId) -> Vec<RequirementAddress> {
    fn walk(tree: &Tree, id: NodeId, prefix: &str, out: &mut Vec<RequirementAddress>) {
        for &child in tree.children(id).iter() {
            let node = tree.node(child);
            let is_req = node.type_name == TYPE_REQUIREMENT;
            let path = if !is_req {
                prefix.to_string()
            } else if prefix.is_empty() {
                node.name.clone()
            } else {
                format!("{prefix}.{}", node.name)
            };
            if is_req {
                out.push(RequirementAddress {
                    node: child,
                    path: path.clone(),
                    package: effective_requirement_package(tree, child),
                });
            }
            walk(tree, child, &path, out);
        }
    }
    let mut out = Vec::new();
    walk(tree, root, "", &mut out);
    out
}

pub fn req_level(tree: &Tree, node: NodeId) -> Option<i64> {
    tree.attr(node, REQUIREMENT_ATTR_LEVEL)
        .and_then(Value::as_i64)
}

pub fn req_status(tree: &Tree, node: NodeId) -> Option<&str> {
    tree.attr(node, REQUIREMENT_ATTR_STATUS)
        .and_then(Value::as_str)
}

pub fn req_disposition(tree: &Tree, node: NodeId) -> Option<&str> {
    tree.attr(node, REQUIREMENT_ATTR_DISPOSITION)
        .and_then(Value::as_str)
}

pub fn req_superseded_by(tree: &Tree, node: NodeId) -> Option<&str> {
    tree.attr(node, REQUIREMENT_ATTR_SUPERSEDED_BY)
        .and_then(Value::as_str)
}

pub fn req_string_list(tree: &Tree, node: NodeId, attr_name: &str) -> Vec<String> {
    match tree.attr(node, attr_name) {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
        Some(Value::String(s)) => vec![s.clone()],
        _ => Vec::new(),
    }
}

pub fn req_implemented_by(tree: &Tree, node: NodeId) -> Vec<String> {
    req_string_list(tree, node, REQUIREMENT_ATTR_IMPLEMENTED_BY)
}

pub fn req_tracked_by(tree: &Tree, node: NodeId) -> Vec<String> {
    req_string_list(tree, node, REQUIREMENT_ATTR_TRACKED_BY)
}

pub fn req_requires_live_nodes(tree: &Tree, node: NodeId) -> bool {
    req_status(tree, node).is_some_and(|s| REQUIREMENT_STATUSES_REQUIRING_LIVE_NODES.contains(&s))
}

pub fn req_has_outstanding_work(tree: &Tree, node: NodeId) -> bool {
    req_status(tree, node).is_some_and(|s| REQUIREMENT_STATUSES_OUTSTANDING.contains(&s))
}

pub fn req_may_reference_model(tree: &Tree, node: NodeId) -> bool {
    match req_level(tree, node) {
        None => tree.node(node).sub_type == REQUIREMENT_SUBTYPE_ARCHITECTURAL,
        Some(level) => level >= REQUIREMENT_LINK_FLOOR_LEVEL,
    }
}

/// Split a reference into `(owner, member_segments)` after the last `::`.
pub fn split_member_ref(r: &str) -> (&str, Vec<&str>) {
    let tail_start = r.rfind(PACKAGE_SEP).map_or(0, |i| i + PACKAGE_SEP.len());
    let Some(rel_dot) = r[tail_start..].find('.') else {
        return (r, Vec::new());
    };
    let dot = tail_start + rel_dot;
    let owner = &r[..dot];
    let rest = &r[dot + 1..];
    (owner, rest.split('.').collect())
}

/// Resolve a root-level non-requirement target by FQN or package-local / unpackaged bare name.
pub fn resolve_claim_target(
    tree: &Tree,
    root: NodeId,
    owner: &str,
    referrer_pkg: &str,
) -> Option<NodeId> {
    let candidates: Vec<NodeId> = tree
        .children(root)
        .iter()
        .copied()
        .filter(|&c| tree.node(c).type_name != TYPE_REQUIREMENT)
        .collect();

    if owner.contains(PACKAGE_SEP) {
        return candidates
            .into_iter()
            .find(|&c| tree.resolution_key(c) == owner);
    }

    // Prefer objects first (matching resolveObjectRef), then non-object root nodes.
    let resolve_in = |pool: &[NodeId]| -> Option<NodeId> {
        if !referrer_pkg.is_empty() {
            let local_key = format!("{referrer_pkg}{PACKAGE_SEP}{owner}");
            let local: Vec<NodeId> = pool
                .iter()
                .copied()
                .filter(|&c| tree.resolution_key(c) == local_key)
                .collect();
            if local.len() == 1 {
                return Some(local[0]);
            }
            if local.len() > 1 {
                return None;
            }
        }
        let bare: Vec<NodeId> = pool
            .iter()
            .copied()
            .filter(|&c| tree.resolution_key(c) == owner)
            .collect();
        if bare.len() == 1 { Some(bare[0]) } else { None }
    };

    let objects: Vec<NodeId> = candidates
        .iter()
        .copied()
        .filter(|&c| tree.node(c).type_name == crate::parser::TYPE_OBJECT)
        .collect();
    if let Some(found) = resolve_in(&objects) {
        return Some(found);
    }
    let others: Vec<NodeId> = candidates
        .into_iter()
        .filter(|&c| tree.node(c).type_name != crate::parser::TYPE_OBJECT)
        .collect();
    resolve_in(&others)
}

/// Resolve a member path under `owner` through its resolving children.
pub fn resolve_member(tree: &Tree, owner: NodeId, path: &[&str]) -> Option<NodeId> {
    let mut current = owner;
    for &segment in path {
        let next = tree
            .children(current)
            .iter()
            .copied()
            .find(|&c| tree.node(c).name == segment)?;
        current = next;
    }
    Some(current)
}

/// Resolve a full `@implementedBy` reference (object or dotted member).
pub fn resolve_claim(tree: &Tree, root: NodeId, r: &str, referrer_pkg: &str) -> Option<NodeId> {
    let (owner, path) = split_member_ref(r);
    let target = resolve_claim_target(tree, root, owner, referrer_pkg)?;
    if path.is_empty() {
        Some(target)
    } else {
        resolve_member(tree, target, &path)
    }
}

pub fn concern_of(tree: &Tree, node: NodeId) -> String {
    let n = tree.node(node);
    format!("{}.{}", n.type_name, n.sub_type)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequirementView {
    pub sub_type: String,
    pub level: Option<i64>,
    pub status: Option<String>,
    pub path: String,
    pub package: String,
    pub implemented_by_types: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedClaim {
    pub r: String,
    pub node: NodeId,
    pub concern: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WalkedRequirement {
    pub node: NodeId,
    pub view: RequirementView,
    pub targets: Vec<ResolvedClaim>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequirementTestIdentity {
    pub package: String,
    pub path: String,
    pub unit: String,
    pub id: String,
    pub witness_key: String,
    pub status: Option<String>,
    pub skip: Option<String>,
    pub digest: String,
}

pub fn default_requirement_test_filter(view: &RequirementView) -> bool {
    view.sub_type == REQUIREMENT_SUBTYPE_FUNCTIONAL
        && view.level.unwrap_or(0) >= REQUIREMENT_LINK_FLOOR_LEVEL
}

pub fn walk_requirements(
    tree: &Tree,
    root: NodeId,
    in_ledger: Option<&dyn Fn(&str) -> bool>,
) -> Vec<WalkedRequirement> {
    let mut out = Vec::new();
    for item in collect_addressed_requirements(tree, root) {
        if let Some(pred) = in_ledger
            && !pred(&item.fqn())
        {
            continue;
        }
        out.push(walk_one_requirement(tree, root, &item));
    }
    out
}

pub fn walk_one_requirement(
    tree: &Tree,
    root: NodeId,
    item: &RequirementAddress,
) -> WalkedRequirement {
    let mut targets = Vec::new();
    for r in req_implemented_by(tree, item.node) {
        if let Some(target) = resolve_claim(tree, root, &r, &item.package) {
            let concern = concern_of(tree, target);
            targets.push(ResolvedClaim {
                r,
                node: target,
                concern,
            });
        }
    }
    let mut concerns = Vec::new();
    for t in &targets {
        if !concerns.contains(&t.concern) {
            concerns.push(t.concern.clone());
        }
    }
    let node = tree.node(item.node);
    WalkedRequirement {
        node: item.node,
        view: RequirementView {
            sub_type: node.sub_type.clone(),
            level: req_level(tree, item.node),
            status: req_status(tree, item.node).map(str::to_string),
            path: item.path.clone(),
            package: item.package.clone(),
            implemented_by_types: concerns,
        },
        targets,
    }
}

pub fn requirement_test_units(
    walked: &WalkedRequirement,
    grain: RequirementTestGrain,
) -> IndexMap<String, Vec<ResolvedClaim>> {
    let mut units: IndexMap<String, Vec<ResolvedClaim>> = IndexMap::new();
    for t in &walked.targets {
        let key = match grain {
            RequirementTestGrain::Member => t.r.clone(),
            RequirementTestGrain::Concern => t.concern.clone(),
        };
        match grain {
            RequirementTestGrain::Member => {
                units.entry(key).or_insert_with(|| vec![t.clone()]);
            }
            RequirementTestGrain::Concern => {
                units.entry(key).or_default().push(t.clone());
            }
        }
    }
    if units.is_empty() {
        units.insert(NO_UNIT.to_string(), Vec::new());
    }
    units
}

fn mangle(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_sep = false;
    for ch in s.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            in_sep = false;
        } else if !in_sep {
            out.push('_');
            in_sep = true;
        }
    }
    out
}

pub fn witness_key_of(qualified_address: &str, unit: &str) -> String {
    let base = format!("req_{}", mangle(qualified_address));
    if unit == NO_UNIT {
        base
    } else {
        format!("{base}__{}", mangle(unit))
    }
}

fn digest_field(name: &str, value: &str) -> String {
    format!("{name} {}\n{value}\n", value.len())
}

fn normalize_prose(value: Option<&str>) -> String {
    match value {
        None => String::new(),
        Some(s) => s.replace("\r\n", "\n").replace('\r', "\n"),
    }
}

/// SHA-256 hex digest of a requirement's contract fields (`requirement-digest/v1`).
pub fn requirement_digest(tree: &Tree, node: NodeId) -> String {
    let n = tree.node(node);
    let statement = normalize_prose(
        tree.attr(node, REQUIREMENT_ATTR_STATEMENT)
            .and_then(Value::as_str),
    );
    let counterexample = normalize_prose(
        tree.attr(node, REQUIREMENT_ATTR_COUNTEREXAMPLE)
            .and_then(Value::as_str),
    );
    let level = req_level(tree, node)
        .map(|l| l.to_string())
        .unwrap_or_default();
    let status = req_status(tree, node).unwrap_or_default();
    let refs = req_implemented_by(tree, node);

    let mut payload = String::new();
    payload.push_str(DIGEST_VERSION);
    payload.push('\n');
    payload.push_str(&digest_field("subType", &n.sub_type));
    payload.push_str(&digest_field("level", &level));
    payload.push_str(&digest_field("status", status));
    payload.push_str(&digest_field("statement", &statement));
    payload.push_str(&digest_field("counterexample", &counterexample));
    payload.push_str(&format!("implementedBy {}\n", refs.len()));
    for r in &refs {
        payload.push_str(&digest_field("ref", r));
    }
    sha256_hex(payload.as_bytes())
}

pub fn requirement_test_identity(
    tree: &Tree,
    walked: &WalkedRequirement,
    unit: &str,
) -> RequirementTestIdentity {
    let view = &walked.view;
    let address = address_of(&view.package, &view.path);
    let skip = view
        .status
        .as_deref()
        .filter(|s| !REQUIREMENT_STATUSES_REQUIRING_LIVE_NODES.contains(s))
        .map(str::to_string);
    RequirementTestIdentity {
        package: view.package.clone(),
        path: view.path.clone(),
        unit: unit.to_string(),
        id: format!("{address} [{unit}]"),
        witness_key: witness_key_of(&address, unit),
        status: view.status.clone(),
        skip,
        digest: requirement_digest(tree, walked.node),
    }
}

/// Compare two UTF-8 strings in UTF-16 code-unit order (matching JS/Java/C#/Python corpus order).
pub fn cmp_utf16(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

pub fn requirement_test_identities(
    tree: &Tree,
    root: NodeId,
    grain: RequirementTestGrain,
    filter: Option<&dyn Fn(&RequirementView) -> bool>,
    in_ledger: Option<&dyn Fn(&str) -> bool>,
) -> Vec<RequirementTestIdentity> {
    let mut out = Vec::new();
    for walked in walk_requirements(tree, root, in_ledger) {
        let keep = match filter {
            Some(f) => f(&walked.view),
            None => default_requirement_test_filter(&walked.view),
        };
        if !keep {
            continue;
        }
        for unit in requirement_test_units(&walked, grain).keys() {
            out.push(requirement_test_identity(tree, &walked, unit));
        }
    }
    out.sort_by(|a, b| cmp_utf16(&a.id, &b.id));
    out
}

/// Pairs of ids sharing one witness key, sorted in UTF-16 code-unit order.
pub fn witness_key_collisions(tests: &[RequirementTestIdentity]) -> Vec<(String, String)> {
    let mut by_key: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    for t in tests {
        by_key.entry(&t.witness_key).or_default().insert(&t.id);
    }
    let mut pairs = Vec::new();
    for ids in by_key.values() {
        let mut list: Vec<&str> = ids.iter().copied().collect();
        list.sort_by(|a, b| cmp_utf16(a, b));
        for i in 0..list.len() {
            for j in (i + 1)..list.len() {
                pairs.push((list[i].to_string(), list[j].to_string()));
            }
        }
    }
    pairs.sort_by(|a, b| cmp_utf16(&a.0, &b.0).then_with(|| cmp_utf16(&a.1, &b.1)));
    pairs
}
