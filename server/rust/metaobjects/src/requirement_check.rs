//! The requirement (capability) gate (`cargo meta verify`, ADR-0057 + Amendment 2).
//!
//! Ported 1:1 from the TypeScript reference (`requirement-check.ts`) and pinned cross-port
//! by `fixtures/requirement-check-conformance/`.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use serde_json::Value;

use crate::config::{RulesSettings, VerifyRequirementsLevels, VerifyRequirementsMissing};
use crate::library::library_packages;
use crate::naming::source_is_writable;
use crate::node::{NodeId, PACKAGE_SEP, Tree};
use crate::parser::TYPE_OBJECT;
use crate::requirement_results::{TestOutcome, merge_test_outcome};
use crate::requirement_walk::{
    REQUIREMENT_ATTR_LEVEL, REQUIREMENT_DISPOSITION_ACCEPTED, REQUIREMENT_DISPOSITION_DEFERRED,
    REQUIREMENT_LEVEL_MEMBER, REQUIREMENT_LEVEL_SERVICE, REQUIREMENT_LEVEL_SOLUTION,
    REQUIREMENT_LINK_FLOOR_LEVEL, REQUIREMENT_MAX_LEVEL, REQUIREMENT_MIN_LEVEL,
    REQUIREMENT_STATUS_LIVE, REQUIREMENT_STATUS_PLANNED, REQUIREMENT_STATUS_RETIRED,
    REQUIREMENT_STATUSES, REQUIREMENT_SUBTYPE_ARCHITECTURAL, RequirementAddress,
    RequirementTestGrain, RequirementTestIdentity, TYPE_REQUIREMENT, cmp_utf16,
    collect_addressed_requirements, req_disposition, req_has_outstanding_work, req_implemented_by,
    req_level, req_may_reference_model, req_requires_live_nodes, req_status, req_superseded_by,
    req_tracked_by, requirement_test_identity, requirement_test_units, resolve_claim,
    resolve_claim_target, resolve_member, split_member_ref, walk_one_requirement,
};
use crate::rules_check::Severity;
use crate::validate::refs::did_you_mean_hint;
use crate::validate::renamed_from::former_name_hints;

pub const ERR_REQUIREMENT_LINK_ABOVE_FLOOR: &str = "ERR_REQUIREMENT_LINK_ABOVE_FLOOR";
pub const ERR_REQUIREMENT_DANGLING_REF: &str = "ERR_REQUIREMENT_DANGLING_REF";
pub const ERR_REQUIREMENT_BAD_LEVEL: &str = "ERR_REQUIREMENT_BAD_LEVEL";
pub const ERR_REQUIREMENT_LEVEL_NESTING: &str = "ERR_REQUIREMENT_LEVEL_NESTING";
pub const ERR_REQUIREMENT_NO_LEVEL: &str = "ERR_REQUIREMENT_NO_LEVEL";
pub const ERR_REQUIREMENT_NO_LEVEL_ONE: &str = "ERR_REQUIREMENT_NO_LEVEL_ONE";
pub const ERR_REQUIREMENT_L5_WITHOUT_L4: &str = "ERR_REQUIREMENT_L5_WITHOUT_L4";
pub const ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE: &str = "ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE";
pub const ERR_REQUIREMENT_UNANSWERED: &str = "ERR_REQUIREMENT_UNANSWERED";
pub const ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS: &str = "ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS";
pub const WARN_REQUIREMENT_OBJECT_UNCLAIMED: &str = "WARN_REQUIREMENT_OBJECT_UNCLAIMED";
pub const WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE: &str =
    "WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE";
pub const WARN_REQUIREMENT_DEFERRED_UNTRACKED: &str = "WARN_REQUIREMENT_DEFERRED_UNTRACKED";
pub const WARN_REQUIREMENT_NOTHING_IMPLEMENTS: &str = "WARN_REQUIREMENT_NOTHING_IMPLEMENTS";
pub const WARN_REQUIREMENT_LIVE_NOT_VERIFIED: &str = "WARN_REQUIREMENT_LIVE_NOT_VERIFIED";
pub const WARN_REQUIREMENT_LEDGER_EMPTY: &str = "WARN_REQUIREMENT_LEDGER_EMPTY";

const SUB_ENTITY: &str = "entity";
const ATTR_NOTES: &str = "notes";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequirementDiagnostic {
    pub severity: Severity,
    pub code: &'static str,
    pub path: Option<String>,
    pub message: String,
}

/// One printed line, as `verify` and `gen` both print it, with no command prefix.
impl std::fmt::Display for RequirementDiagnostic {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.path {
            Some(path) => write!(f, "  {} [{path}]: {}", self.code, self.message),
            None => write!(f, "  {}: {}", self.code, self.message),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VerificationStatus {
    Verified,
    Failed,
    Skipped,
    Missing,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerificationState {
    pub status: VerificationStatus,
    pub ids: Vec<String>,
    /// Each witness key that could not count, with the other requirements that share it.
    pub shared_keys: Vec<(String, Vec<String>)>,
}

struct GrainIdentities {
    concern: Vec<RequirementTestIdentity>,
    member: Vec<RequirementTestIdentity>,
}

pub struct RequirementScanOptions<'a> {
    pub measure_coverage: Option<bool>,
    pub require_implementers: bool,
    pub requirements_missing: VerifyRequirementsMissing,
    pub levels: VerifyRequirementsLevels,
    pub level_one: Option<u64>,
    pub answered: &'a [String],
    pub test_results: Option<&'a BTreeMap<String, TestOutcome>>,
    pub require_verified: bool,
    pub in_ledger: Option<&'a dyn Fn(&str) -> bool>,
    pub imported: Option<&'a dyn Fn(&str) -> bool>,
}

impl Default for RequirementScanOptions<'_> {
    fn default() -> Self {
        Self {
            measure_coverage: None,
            require_implementers: false,
            requirements_missing: VerifyRequirementsMissing::Warn,
            levels: VerifyRequirementsLevels::Optional,
            level_one: None,
            answered: &[],
            test_results: None,
            require_verified: false,
            in_ledger: None,
            imported: None,
        }
    }
}

impl<'a> RequirementScanOptions<'a> {
    /// The options a project's settings decide, as every reader of them starts: `verify` and
    /// `gen`. One place, so a new setting reaches both.
    pub fn of(settings: &'a RulesSettings) -> Self {
        Self {
            requirements_missing: settings.requirements_missing,
            levels: settings.requirements_levels,
            level_one: settings.requirements_level_one,
            answered: &settings.requirements_answered,
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone)]
pub struct RequirementScan {
    pub addressed: Vec<RequirementAddress>,
    pub claimed_objects: BTreeSet<String>,
    pub measure_coverage: bool,
    pub require_implementers: bool,
    pub requirements_missing: VerifyRequirementsMissing,
    pub levels: VerifyRequirementsLevels,
    pub level_one: Option<u64>,
    pub answered: Vec<String>,
    /// The addressed requirements that are the PROJECT's own: not a shipped library's and not
    /// a dependency's. The level settings look at these only.
    pub project_owned: HashSet<NodeId>,
    pub estate_links: HashMap<NodeId, usize>,
    pub has_test_results: bool,
    pub require_verified: bool,
    pub verification_by_req: HashMap<NodeId, VerificationState>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequirementSummary {
    pub total: usize,
    pub functional: usize,
    pub architectural: usize,
    pub by_status: BTreeMap<String, usize>,
    pub undecided: usize,
    pub deferred_untracked: usize,
    pub live_linked: usize,
    pub verification_measured: bool,
    pub untouched_stubs: usize,
    pub live_verified: Option<usize>,
    pub live_not_verified: Option<usize>,
    pub live_failed: Option<usize>,
    pub live_skipped: Option<usize>,
    pub live_missing: Option<usize>,
    pub entities_claimed: Option<usize>,
    pub entities_total: Option<usize>,
}

#[derive(Debug, Clone, Default)]
pub struct RequirementCheckResult {
    pub summary: Option<RequirementSummary>,
    pub diagnostics: Vec<RequirementDiagnostic>,
    pub metadata_files: usize,
    pub dependency_count: usize,
    pub results_error: Option<String>,
}

impl RequirementCheckResult {
    pub fn errors(&self) -> impl Iterator<Item = &RequirementDiagnostic> {
        self.diagnostics
            .iter()
            .filter(|d| d.severity == Severity::Error)
    }

    pub fn has_errors(&self) -> bool {
        self.results_error.is_some() || self.errors().next().is_some()
    }
}

/// How many entities the project owns that store data: concrete `object.entity` root
/// children the project generates (`in_scope`), outside every shipped library's package,
/// with a writable `source.rdb` among their resolving children (inherited counts, ADR-0039).
pub fn writable_project_entities(
    tree: &Tree,
    root: NodeId,
    in_scope: impl Fn(&str) -> bool,
) -> usize {
    let libraries = library_packages();
    tree.children(root)
        .iter()
        .filter(|&&e| {
            let n = tree.node(e);
            n.type_name == TYPE_OBJECT
                && n.sub_type == SUB_ENTITY
                && !n.is_abstract
                && !libraries.contains(&tree.effective_package(e))
                && in_scope(&tree.resolution_key(e))
                && tree
                    .children(e)
                    .iter()
                    .any(|&c| source_is_writable(tree, c))
        })
        .count()
}

pub fn is_verifiable_live_requirement(tree: &Tree, node: NodeId) -> bool {
    tree.node(node).sub_type != REQUIREMENT_SUBTYPE_ARCHITECTURAL
        && req_status(tree, node) == Some(REQUIREMENT_STATUS_LIVE)
        && req_level(tree, node).is_some_and(|l| l >= REQUIREMENT_LINK_FLOOR_LEVEL)
}

fn collect_estate_typed_link_counts(tree: &Tree, root: NodeId) -> HashMap<NodeId, usize> {
    fn walk(tree: &Tree, root: NodeId, id: NodeId, counts: &mut HashMap<NodeId, usize>) {
        if id != root {
            let source_is_req = tree.node(id).type_name == TYPE_REQUIREMENT;
            let mut seen_attrs: HashSet<&str> = HashSet::new();
            for cur in tree.super_chain(id) {
                // ADR-0039: own — walking the super chain to implement resolving attribute lookup.
                for (attr_name, attr) in tree.own_attrs(cur) {
                    if !seen_attrs.insert(attr_name.as_str()) {
                        continue;
                    }
                    let Some(targets) = attr.resolved_targets.as_ref() else {
                        continue;
                    };
                    for target_opt in targets {
                        let Some(target) = target_opt else {
                            continue;
                        };
                        let target_is_req = tree.node(*target).type_name == TYPE_REQUIREMENT;
                        if source_is_req && !target_is_req {
                            *counts.entry(id).or_insert(0) += 1;
                        } else if !source_is_req && target_is_req {
                            *counts.entry(*target).or_insert(0) += 1;
                        }
                    }
                }
            }
        }
        for &child in tree.children(id).iter() {
            walk(tree, root, child, counts);
        }
    }
    let mut counts = HashMap::new();
    walk(tree, root, root, &mut counts);
    counts
}

fn subtypes_of(tree: &Tree, root: NodeId, ancestor: NodeId) -> Vec<String> {
    let mut out = Vec::new();
    for &cand in tree.children(root).iter() {
        if tree.node(cand).type_name != TYPE_OBJECT || cand == ancestor {
            continue;
        }
        let chain = tree.super_chain(cand);
        if chain.iter().skip(1).any(|&s| s == ancestor) {
            out.push(tree.resolution_key(cand));
        }
    }
    out
}

fn claimed_object_keys(
    tree: &Tree,
    root: NodeId,
    addressed: &[RequirementAddress],
) -> BTreeSet<String> {
    let mut claimed = BTreeSet::new();
    for item in addressed {
        if req_status(tree, item.node) == Some(REQUIREMENT_STATUS_PLANNED) {
            continue;
        }
        let architectural = tree.node(item.node).sub_type == REQUIREMENT_SUBTYPE_ARCHITECTURAL;
        for r in req_implemented_by(tree, item.node) {
            let (owner, path) = split_member_ref(&r);
            let Some(node) = resolve_claim_target(tree, root, owner, &item.package) else {
                continue;
            };
            if !path.is_empty() && resolve_member(tree, node, &path).is_none() {
                continue;
            }
            claimed.insert(tree.resolution_key(node));
            if architectural {
                for sub in subtypes_of(tree, root, node) {
                    claimed.insert(sub);
                }
            }
        }
    }
    claimed
}

/// The requirements the project wrote itself. Object coverage is measured when there is one,
/// and the level settings look at these only, so a library or a dependency never fails a
/// project for its own shape.
fn project_owned(
    addressed: &[RequirementAddress],
    imported: Option<&dyn Fn(&str) -> bool>,
) -> HashSet<NodeId> {
    let lib_pkgs = library_packages();
    addressed
        .iter()
        .filter(|item| {
            !lib_pkgs.contains(&item.package) && !imported.is_some_and(|pred| pred(&item.fqn()))
        })
        .map(|item| item.node)
        .collect()
}

/// What `verify.requirements.levels: required` refuses about one requirement: no level, no
/// level 1 above it, a functional level 5 with no level 4 directly above it. A requirement with
/// no level has nothing to place, so it gets that one error; a functional one already has
/// `ERR_REQUIREMENT_BAD_LEVEL` for it, as has a level outside 1 to 5.
///
/// Nesting is checked on every run (`ERR_REQUIREMENT_LEVEL_NESTING`), so a requirement with a
/// requirement above it is placed when its own top entry is: only the top entry is asked.
fn place_errors(tree: &Tree, req: NodeId) -> Vec<(&'static str, String)> {
    let node = tree.node(req);
    let functional = node.sub_type != REQUIREMENT_SUBTYPE_ARCHITECTURAL;
    if tree.attr(req, REQUIREMENT_ATTR_LEVEL).is_none() {
        return if functional {
            Vec::new()
        } else {
            vec![(
                ERR_REQUIREMENT_NO_LEVEL,
                "has no level. This project sets verify.requirements.levels to \"required\": nest it under the quality it belongs to and give it a level below its parent.".to_string(),
            )]
        };
    }
    let Some(level) = req_level(tree, req)
        .filter(|l| (REQUIREMENT_MIN_LEVEL..=REQUIREMENT_MAX_LEVEL).contains(l))
    else {
        return Vec::new();
    };

    let mut out = Vec::new();
    let parent = node
        .parent
        .filter(|&p| tree.node(p).type_name == TYPE_REQUIREMENT);
    if parent.is_none() && level > REQUIREMENT_LEVEL_SOLUTION {
        out.push((
            ERR_REQUIREMENT_NO_LEVEL_ONE,
            format!(
                "is level {level} and has no parent. Nest it under the level {REQUIREMENT_LEVEL_SOLUTION} it belongs to."
            ),
        ));
    }
    if functional
        && level == REQUIREMENT_LEVEL_MEMBER
        && parent.and_then(|p| req_level(tree, p)) != Some(REQUIREMENT_LINK_FLOOR_LEVEL)
    {
        out.push((
            ERR_REQUIREMENT_L5_WITHOUT_L4,
            "says how something works, but no level 4 above it says what. Nest it under the level 4 it explains, or make it level 4 if it is a feature of its own.".to_string(),
        ));
    }
    out
}

/// Why a default from a package in `verify.requirements.answered` has no answer yet, or `None`
/// when it has one. It reads THAT there is an answer, never whether the answer is true.
/// `deferred` is an answer (an untracked one keeps its own warning), and so is `retired`.
fn unanswered_message(
    tree: &Tree,
    req: NodeId,
    estate_links: &HashMap<NodeId, usize>,
) -> Option<&'static str> {
    let has_notes = tree
        .attr(req, ATTR_NOTES)
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    if req_has_outstanding_work(tree, req) {
        return match req_disposition(tree, req) {
            None => Some(
                "nobody has answered this default. Set status live with the claim that makes it true, or disposition deferred with a ticket, or, when it does not apply, disposition accepted with the reason in notes.",
            ),
            Some(REQUIREMENT_DISPOSITION_ACCEPTED) if !has_notes => Some(
                "is accepted without a reason. Say in notes why this default does not apply here, or why the gap stays open.",
            ),
            Some(_) => None,
        };
    }
    (req_status(tree, req) == Some(REQUIREMENT_STATUS_LIVE)
        && !has_notes
        && !subtree_has_typed_link(tree, req, estate_links))
    .then_some(
        "is live, and nothing says what makes it true. Nest the claim that makes it true under it, with its implementedBy, or name the tool or the person that checks it in notes.",
    )
}

/// The two findings about the ledger as a whole: a listed package it does not hold, and more
/// functional level 1s than the project declares.
fn ledger_errors(tree: &Tree, scan: &RequirementScan) -> Vec<RequirementDiagnostic> {
    let error = |code, message| RequirementDiagnostic {
        severity: Severity::Error,
        code,
        path: None,
        message,
    };
    let mut out = Vec::new();
    for (i, pkg) in scan.answered.iter().enumerate() {
        if scan.answered[..i].contains(pkg) || scan.addressed.iter().any(|r| r.package == *pkg) {
            continue;
        }
        out.push(error(
            ERR_REQUIREMENT_UNANSWERED,
            format!(
                "verify.requirements.answered lists package '{pkg}', and this project's ledger holds no requirement of it. Check the name and that the package is loaded; a dependency's package must also be named in requirements.inherit."
            ),
        ));
    }
    if let Some(declared) = scan.level_one {
        let mut paths: Vec<&str> = scan
            .addressed
            .iter()
            .filter(|r| {
                scan.project_owned.contains(&r.node)
                    && tree.node(r.node).sub_type != REQUIREMENT_SUBTYPE_ARCHITECTURAL
                    && req_level(tree, r.node) == Some(REQUIREMENT_LEVEL_SOLUTION)
                    && req_status(tree, r.node) != Some(REQUIREMENT_STATUS_RETIRED)
            })
            .map(|r| r.path.as_str())
            .collect();
        if paths.len() as u64 > declared {
            paths.sort_by(|a, b| cmp_utf16(a, b));
            out.push(error(
                ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE,
                format!(
                    "{} functional requirements at level {REQUIREMENT_LEVEL_SOLUTION}, and this project declares {declared} (verify.requirements.levelOne): {}. Move what belongs under another one to level 2, or raise the number if the application has more.",
                    paths.len(),
                    paths.join(", ")
                ),
            ));
        }
    }
    out
}

fn identities_by_grain(tree: &Tree, root: NodeId, item: &RequirementAddress) -> GrainIdentities {
    let walked = walk_one_requirement(tree, root, item);
    let of = |grain| -> Vec<RequirementTestIdentity> {
        requirement_test_units(&walked, grain)
            .keys()
            .map(|unit| requirement_test_identity(tree, &walked, unit))
            .collect()
    };
    GrainIdentities {
        concern: of(RequirementTestGrain::Concern),
        member: of(RequirementTestGrain::Member),
    }
}

/// Verification state of every live L4/L5 functional requirement in `addressed`.
fn verification_states(
    tree: &Tree,
    root: NodeId,
    addressed: &[RequirementAddress],
    test_results: &BTreeMap<String, TestOutcome>,
) -> HashMap<NodeId, VerificationState> {
    let walked: Vec<_> = addressed
        .iter()
        .map(|item| (item, item.fqn(), identities_by_grain(tree, root, item)))
        .collect();
    let mut key_owners: HashMap<&str, BTreeSet<&str>> = HashMap::new();
    for (_, fqn, grains) in &walked {
        for identity in grains.concern.iter().chain(&grains.member) {
            key_owners
                .entry(&identity.witness_key)
                .or_default()
                .insert(fqn);
        }
    }
    walked
        .iter()
        .filter(|(item, _, _)| is_verifiable_live_requirement(tree, item.node))
        .map(|(item, fqn, grains)| {
            let state = evaluate_requirement_results(fqn, grains, test_results, &key_owners);
            (item.node, state)
        })
        .collect()
}

fn evaluate_requirement_results(
    fqn: &str,
    grains: &GrainIdentities,
    test_results: &BTreeMap<String, TestOutcome>,
    key_owners: &HashMap<&str, BTreeSet<&str>>,
) -> VerificationState {
    let is_shared = |identity: &RequirementTestIdentity| {
        key_owners
            .get(identity.witness_key.as_str())
            .is_some_and(|owners| owners.len() > 1)
    };
    let outcome_of = |identity: &RequirementTestIdentity| {
        let by_id = test_results.get(&identity.id).copied();
        match test_results.get(&identity.witness_key) {
            Some(&by_key) if !is_shared(identity) => Some(merge_test_outcome(by_id, by_key)),
            _ => by_id,
        }
    };
    let passes = |set: &[RequirementTestIdentity]| {
        set.iter()
            .all(|identity| outcome_of(identity) == Some(TestOutcome::Passed))
    };
    if passes(&grains.concern) || passes(&grains.member) {
        return VerificationState {
            status: VerificationStatus::Verified,
            ids: Vec::new(),
            shared_keys: Vec::new(),
        };
    }

    let report_member = grains.member.iter().any(|i| outcome_of(i).is_some())
        && grains.concern.iter().all(|i| outcome_of(i).is_none());
    let mut reported: Vec<&RequirementTestIdentity> = if report_member {
        grains.member.iter().collect()
    } else {
        grains.concern.iter().collect()
    };
    reported.sort_by(|a, b| cmp_utf16(&a.id, &b.id));

    let mut failed_ids = Vec::new();
    let mut skipped_ids = Vec::new();
    let mut missing_ids = Vec::new();
    let mut shared_keys: Vec<(String, Vec<String>)> = Vec::new();
    for identity in reported {
        if is_shared(identity)
            && !test_results.contains_key(&identity.id)
            && shared_keys
                .iter()
                .all(|(key, _)| *key != identity.witness_key)
        {
            let mut others: Vec<String> = key_owners[identity.witness_key.as_str()]
                .iter()
                .filter(|&&owner| owner != fqn)
                .map(|owner| owner.to_string())
                .collect();
            others.sort_by(|a, b| cmp_utf16(a, b));
            shared_keys.push((identity.witness_key.clone(), others));
        }
        match outcome_of(identity) {
            Some(TestOutcome::Passed) => {}
            Some(TestOutcome::Failed) => failed_ids.push(identity.id.clone()),
            Some(TestOutcome::Skipped) => skipped_ids.push(identity.id.clone()),
            None => missing_ids.push(identity.id.clone()),
        }
    }
    let (status, ids) = if !failed_ids.is_empty() {
        (VerificationStatus::Failed, failed_ids)
    } else if !skipped_ids.is_empty() {
        (VerificationStatus::Skipped, skipped_ids)
    } else {
        (VerificationStatus::Missing, missing_ids)
    };
    VerificationState {
        status,
        ids,
        shared_keys,
    }
}

pub fn scan_requirements(
    tree: &Tree,
    root: NodeId,
    opts: &RequirementScanOptions<'_>,
) -> RequirementScan {
    let addressed: Vec<RequirementAddress> = collect_addressed_requirements(tree, root)
        .into_iter()
        .filter(|item| opts.in_ledger.is_none_or(|pred| pred(&item.fqn())))
        .collect();
    let claimed_objects = claimed_object_keys(tree, root, &addressed);
    let project_owned = project_owned(&addressed, opts.imported);
    let measure_coverage = opts.measure_coverage.unwrap_or(!project_owned.is_empty());
    let estate_links = collect_estate_typed_link_counts(tree, root);
    let verification_by_req = opts
        .test_results
        .map(|results| verification_states(tree, root, &addressed, results))
        .unwrap_or_default();
    RequirementScan {
        addressed,
        claimed_objects,
        measure_coverage,
        require_implementers: opts.require_implementers,
        requirements_missing: opts.requirements_missing,
        levels: opts.levels,
        level_one: opts.level_one,
        answered: opts.answered.to_vec(),
        project_owned,
        estate_links,
        has_test_results: opts.test_results.is_some(),
        require_verified: opts.require_verified,
        verification_by_req,
    }
}

fn coverable_entities(
    tree: &Tree,
    root: NodeId,
    coverable: Option<&dyn Fn(&str) -> bool>,
) -> Vec<NodeId> {
    tree.children(root)
        .iter()
        .copied()
        .filter(|&n| {
            let node = tree.node(n);
            node.type_name == TYPE_OBJECT
                && node.sub_type == SUB_ENTITY
                && !node.is_abstract
                && coverable.is_none_or(|pred| pred(&tree.resolution_key(n)))
        })
        .collect()
}

fn subtree_has_typed_link(tree: &Tree, req: NodeId, estate_links: &HashMap<NodeId, usize>) -> bool {
    if !req_implemented_by(tree, req).is_empty() || estate_links.get(&req).copied().unwrap_or(0) > 0
    {
        return true;
    }
    tree.children(req).iter().any(|&c| {
        tree.node(c).type_name == TYPE_REQUIREMENT && subtree_has_typed_link(tree, c, estate_links)
    })
}

fn is_cleanly_linked(
    tree: &Tree,
    root: NodeId,
    item: &RequirementAddress,
    estate_links: &HashMap<NodeId, usize>,
) -> bool {
    let refs = req_implemented_by(tree, item.node);
    let estate_count = estate_links.get(&item.node).copied().unwrap_or(0);
    if refs.is_empty() && estate_count == 0 {
        return false;
    }
    refs.iter()
        .all(|r| resolve_claim(tree, root, r, &item.package).is_some())
}

fn missing_member_hint(tree: &Tree, obj: NodeId, path: &[&str]) -> String {
    let mut found = 0;
    while found + 1 < path.len() && resolve_member(tree, obj, &path[..=found]).is_some() {
        found += 1;
    }
    let mut parent = tree.resolution_key(obj);
    for seg in &path[..found] {
        parent.push('.');
        parent.push_str(seg);
    }
    format!(" '{parent}' has no member '{}'.", path[found])
}

fn resolve_requirement_ref(
    addressed: &[RequirementAddress],
    r: &str,
    referrer_pkg: &str,
) -> Option<NodeId> {
    let mut keyed: HashMap<String, NodeId> = HashMap::new();
    for item in addressed {
        if !item.package.is_empty() {
            keyed.insert(item.fqn(), item.node);
        }
        keyed.entry(item.path.clone()).or_insert(item.node);
    }
    if let Some(&exact) = keyed.get(r) {
        return Some(exact);
    }
    if !referrer_pkg.is_empty() {
        let local = format!("{referrer_pkg}{PACKAGE_SEP}{r}");
        if let Some(&found) = keyed.get(&local) {
            return Some(found);
        }
    }
    None
}

fn show_level_value(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => "undefined".to_string(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
    }
}

pub fn check_requirements(
    tree: &Tree,
    root: NodeId,
    scan: &RequirementScan,
    coverable: Option<&dyn Fn(&str) -> bool>,
) -> Vec<RequirementDiagnostic> {
    let mut out = Vec::new();

    if !scan.measure_coverage && scan.requirements_missing != VerifyRequirementsMissing::Off {
        let n = writable_project_entities(tree, root, |key| coverable.is_none_or(|pred| pred(key)));
        if n > 0 {
            let noun = if n == 1 { "entity" } else { "entities" };
            out.push(RequirementDiagnostic {
                severity: Severity::Warn,
                code: WARN_REQUIREMENT_LEDGER_EMPTY,
                path: None,
                message: format!(
                    "{n} writable {noun} and no requirement of the project's own, so nothing records what the software is for. Declare a requirement.functional for each feature, or set \"verify\": {{ \"requirements\": {{ \"missing\": \"off\" }} }} in .metaobjects/config.json."
                ),
            });
        }
    }
    // Before the early return: a listed package that is not in the ledger is refused, above all
    // when no requirement loaded at all.
    out.extend(ledger_errors(tree, scan));
    if scan.addressed.is_empty() {
        return out;
    }

    let former = former_name_hints(tree, root);
    for item in &scan.addressed {
        let req = item.node;
        let req_path = item.path.clone();
        let node = tree.node(req);
        let architectural = node.sub_type == REQUIREMENT_SUBTYPE_ARCHITECTURAL;
        let raw_level = tree.attr(req, REQUIREMENT_ATTR_LEVEL);
        let level = req_level(tree, req);
        let refs = req_implemented_by(tree, req);

        // -- level rules
        let levelled = raw_level.is_some();
        if !architectural || levelled {
            let bad = match level {
                None => true,
                Some(l) => !(REQUIREMENT_MIN_LEVEL..=REQUIREMENT_MAX_LEVEL).contains(&l),
            };
            if bad {
                let extra = if architectural {
                    " On an architectural requirement the level is optional — omit it for a flat policy."
                } else {
                    ""
                };
                out.push(RequirementDiagnostic {
                    severity: Severity::Error,
                    code: ERR_REQUIREMENT_BAD_LEVEL,
                    path: Some(req_path.clone()),
                    message: format!(
                        "level must be an integer {REQUIREMENT_MIN_LEVEL}-{REQUIREMENT_MAX_LEVEL} (got {}). L1 solution, L2 segment (app/library), L3 service, L4 what it does, L5 how it does it.{extra}",
                        show_level_value(raw_level)
                    ),
                });
            }
            if let Some(parent_id) = node.parent
                && tree.node(parent_id).type_name == TYPE_REQUIREMENT
                && let (Some(pl), Some(l)) = (req_level(tree, parent_id), level)
                && l <= pl
            {
                out.push(RequirementDiagnostic {
                    severity: Severity::Error,
                    code: ERR_REQUIREMENT_LEVEL_NESTING,
                    path: Some(req_path.clone()),
                    message: format!(
                        "nested under \"{}\" (level {pl}) but declares level {l}. Nesting is the hierarchy — a child sits strictly below its parent.",
                        tree.node(parent_id).name
                    ),
                });
            }
        }

        // -- a place in the tree (verify.requirements.levels: required)
        if scan.levels == VerifyRequirementsLevels::Required && scan.project_owned.contains(&req) {
            for (code, message) in place_errors(tree, req) {
                out.push(RequirementDiagnostic {
                    severity: Severity::Error,
                    code,
                    path: Some(req_path.clone()),
                    message,
                });
            }
        }

        // -- an answer to every default (verify.requirements.answered)
        if architectural
            && level.is_none_or(|l| l >= REQUIREMENT_LEVEL_SERVICE)
            && scan.answered.contains(&item.package)
            && let Some(message) = unanswered_message(tree, req, &scan.estate_links)
        {
            out.push(RequirementDiagnostic {
                severity: Severity::Error,
                code: ERR_REQUIREMENT_UNANSWERED,
                path: Some(req_path.clone()),
                message: message.to_string(),
            });
        }

        // -- link boundary
        if !refs.is_empty() && !req_may_reference_model(tree, req) {
            out.push(RequirementDiagnostic {
                severity: Severity::Error,
                code: ERR_REQUIREMENT_LINK_ABOVE_FLOOR,
                path: Some(req_path),
                message: format!(
                    "'implementedBy' is legal at L{REQUIREMENT_LINK_FLOOR_LEVEL} and L{REQUIREMENT_MAX_LEVEL} only. L1-L3 are organisational and never reference the model — move the links to a nested L{REQUIREMENT_LINK_FLOOR_LEVEL} child."
                ),
            });
            continue;
        }

        let status_str = req_status(tree, req).unwrap_or("undefined");
        for r in &refs {
            let (owner, path) = split_member_ref(r);
            let target = resolve_claim_target(tree, root, owner, &item.package);
            let is_object_ref = path.is_empty();

            let resolved =
                target.is_some_and(|t| is_object_ref || resolve_member(tree, t, &path).is_some());
            if !resolved && req_requires_live_nodes(tree, req) {
                // A name the model says was renamed has one answer, so it replaces the guesses.
                let renamed = former.hint(&format!("'{r}'."));
                let hint = match target {
                    _ if !renamed.is_empty() => renamed,
                    None => did_you_mean_hint(tree, root, owner),
                    Some(t) => missing_member_hint(tree, t, &path),
                };
                out.push(RequirementDiagnostic {
                    severity: Severity::Error,
                    code: ERR_REQUIREMENT_DANGLING_REF,
                    path: Some(req_path.clone()),
                    message: format!(
                        "'{r}' does not resolve in the loaded model (status '{status_str}' — the model moved and the requirement is stale).{hint}"
                    ),
                });
            }
        }

        // -- @supersededBy
        if let Some(superseded) = req_superseded_by(tree, req)
            && resolve_requirement_ref(&scan.addressed, superseded, &item.package).is_none()
        {
            out.push(RequirementDiagnostic {
                severity: Severity::Error,
                code: ERR_REQUIREMENT_DANGLING_REF,
                path: Some(req_path.clone()),
                message: format!(
                    "@supersededBy '{superseded}' does not name a requirement in the loaded ledger. It must name the requirement that REPLACED this one — if nothing did, drop the attribute and let `notes` carry why the capability went."
                ),
            });
        }

        // -- architectural universality; in a package `answered` lists, the answer decides
        let live = req_requires_live_nodes(tree, req);
        if architectural
            && live
            && refs.is_empty()
            && req_may_reference_model(tree, req)
            && !scan.answered.contains(&item.package)
        {
            out.push(RequirementDiagnostic {
                severity: Severity::Error,
                code: ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS,
                path: Some(req_path.clone()),
                message: format!(
                    "architectural requirement is '{status_str}' but nothing implements it. Its check is universality — a claim set of zero means the policy is declared and unapplied."
                ),
            });
        }

        // -- disposition
        let disposition = req_disposition(tree, req);
        if let Some(disp) = disposition
            && !req_has_outstanding_work(tree, req)
        {
            out.push(RequirementDiagnostic {
                severity: Severity::Warn,
                code: WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE,
                path: Some(req_path.clone()),
                message: format!(
                    "carries @disposition '{disp}' but its status is '{status_str}', which has no outstanding work to decide about. A disposition is meaningful on 'planned' and 'partial' only — on any other status the decision IS the status."
                ),
            });
        }

        // -- functional existence (subtree-scoped, counts @implementedBy and estate ref links)
        if !architectural && live && !subtree_has_typed_link(tree, req, &scan.estate_links) {
            out.push(RequirementDiagnostic {
                severity: if scan.require_implementers {
                    Severity::Error
                } else {
                    Severity::Warn
                },
                code: WARN_REQUIREMENT_NOTHING_IMPLEMENTS,
                path: Some(req_path.clone()),
                message: format!(
                    "is '{status_str}' but neither it nor anything nested under it has a typed link. A functional requirement's check is existence — a subtree with no typed link is connected to nothing in the model."
                ),
            });
        }

        // -- test-result verification for live L4/L5 functional requirements
        if is_verifiable_live_requirement(tree, req) {
            if scan.has_test_results {
                if let Some(state) = scan.verification_by_req.get(&req)
                    && state.status != VerificationStatus::Verified
                {
                    let ids_text: Vec<String> =
                        state.ids.iter().map(|i| format!("'{i}'")).collect();
                    let reason = match state.status {
                        VerificationStatus::Failed => format!("failed ({})", ids_text.join(", ")),
                        VerificationStatus::Skipped => {
                            format!("was skipped ({})", ids_text.join(", "))
                        }
                        _ => format!("is not in the results ({})", ids_text.join(", ")),
                    };
                    let shared: String = state
                        .shared_keys
                        .iter()
                        .map(|(key, others)| {
                            let names: Vec<String> =
                                others.iter().map(|o| format!("'{o}'")).collect();
                            format!(
                                " Witness key '{key}' is shared with {}, so only the full id counts.",
                                names.join(", ")
                            )
                        })
                        .collect();
                    out.push(RequirementDiagnostic {
                        severity: if scan.require_verified {
                            Severity::Error
                        } else {
                            Severity::Warn
                        },
                        code: WARN_REQUIREMENT_LIVE_NOT_VERIFIED,
                        path: Some(req_path.clone()),
                        message: format!("is 'live' but its requirement test {reason}.{shared}"),
                    });
                }
            } else if scan.require_verified {
                out.push(RequirementDiagnostic {
                    severity: Severity::Error,
                    code: WARN_REQUIREMENT_LIVE_NOT_VERIFIED,
                    path: Some(req_path.clone()),
                    message: "is 'live' and verification is required, but no test results file was supplied.".to_string(),
                });
            }
        }

        if disposition == Some(REQUIREMENT_DISPOSITION_DEFERRED)
            && req_tracked_by(tree, req).is_empty()
        {
            out.push(RequirementDiagnostic {
                severity: Severity::Warn,
                code: WARN_REQUIREMENT_DEFERRED_UNTRACKED,
                path: Some(req_path),
                message: "is deferred but names no @trackedBy issue. Deferring without a ticket is how a known gap becomes an unknown one — nothing will raise it again.".to_string(),
            });
        }
    }

    // -- object coverage
    if scan.measure_coverage {
        for ent in coverable_entities(tree, root, coverable) {
            let key = tree.resolution_key(ent);
            if !scan.claimed_objects.contains(&key) {
                out.push(RequirementDiagnostic {
                    severity: Severity::Warn,
                    code: WARN_REQUIREMENT_OBJECT_UNCLAIMED,
                    path: None,
                    message: format!(
                        "no requirement claims '{key}'. Add it to an L{REQUIREMENT_LINK_FLOOR_LEVEL} requirement's 'implementedBy'."
                    ),
                });
            }
        }
    }

    out
}

pub fn summarise_requirements(
    tree: &Tree,
    root: NodeId,
    scan: &RequirementScan,
    coverable: Option<&dyn Fn(&str) -> bool>,
) -> Option<RequirementSummary> {
    if scan.addressed.is_empty() {
        return None;
    }

    let mut roll_up_ancestors: HashSet<String> = HashSet::new();
    for item in &scan.addressed {
        if !req_has_outstanding_work(tree, item.node) {
            continue;
        }
        let segments: Vec<&str> = item.path.split('.').collect();
        for i in 1..segments.len() {
            roll_up_ancestors.insert(segments[..i].join("."));
        }
    }

    let mut functional = 0;
    let mut architectural = 0;
    let mut undecided = 0;
    let mut deferred_untracked = 0;
    let mut live_linked = 0;
    let mut live_verified = 0;
    let mut live_not_verified = 0;
    let mut live_failed = 0;
    let mut live_skipped = 0;
    let mut live_missing = 0;
    let mut by_status: BTreeMap<String, usize> = BTreeMap::new();

    for item in &scan.addressed {
        let req = item.node;
        if tree.node(req).sub_type == REQUIREMENT_SUBTYPE_ARCHITECTURAL {
            architectural += 1;
        } else {
            functional += 1;
        }
        let status = req_status(tree, req);
        if let Some(s) = status {
            *by_status.entry(s.to_string()).or_insert(0) += 1;
        }
        if req_has_outstanding_work(tree, req)
            && req_disposition(tree, req).is_none()
            && !roll_up_ancestors.contains(&item.path)
        {
            undecided += 1;
        }
        if req_disposition(tree, req) == Some(REQUIREMENT_DISPOSITION_DEFERRED)
            && req_tracked_by(tree, req).is_empty()
        {
            deferred_untracked += 1;
        }
        if status == Some(REQUIREMENT_STATUS_LIVE)
            && is_cleanly_linked(tree, root, item, &scan.estate_links)
        {
            live_linked += 1;
        }
        if scan.has_test_results && is_verifiable_live_requirement(tree, req) {
            match scan.verification_by_req.get(&req).map(|s| s.status) {
                Some(VerificationStatus::Verified) => live_verified += 1,
                Some(VerificationStatus::Failed) => {
                    live_not_verified += 1;
                    live_failed += 1;
                }
                Some(VerificationStatus::Skipped) => {
                    live_not_verified += 1;
                    live_skipped += 1;
                }
                _ => {
                    live_not_verified += 1;
                    live_missing += 1;
                }
            }
        }
    }

    let (entities_claimed, entities_total) = if scan.measure_coverage {
        let entities = coverable_entities(tree, root, coverable);
        let claimed = entities
            .iter()
            .filter(|&&e| scan.claimed_objects.contains(&tree.resolution_key(e)))
            .count();
        (Some(claimed), Some(entities.len()))
    } else {
        (None, None)
    };

    Some(RequirementSummary {
        total: scan.addressed.len(),
        functional,
        architectural,
        by_status,
        undecided,
        deferred_untracked,
        live_linked,
        verification_measured: scan.has_test_results,
        untouched_stubs: 0,
        live_verified: scan.has_test_results.then_some(live_verified),
        live_not_verified: scan.has_test_results.then_some(live_not_verified),
        live_failed: scan.has_test_results.then_some(live_failed),
        live_skipped: scan.has_test_results.then_some(live_skipped),
        live_missing: scan.has_test_results.then_some(live_missing),
        entities_claimed,
        entities_total,
    })
}

/// Format the one-line requirements summary printed on every `verify` run.
pub fn format_requirement_summary(
    prefix: &str,
    s: &RequirementSummary,
    metadata_files: usize,
    dependency_count: usize,
) -> String {
    let mut parts = Vec::new();
    for &status in REQUIREMENT_STATUSES {
        let n = s.by_status.get(status).copied().unwrap_or(0);
        if n == 0 {
            continue;
        }
        if status != REQUIREMENT_STATUS_LIVE {
            parts.push(format!("{n} {status}"));
            continue;
        }
        let mut details = vec![format!("{} linked", s.live_linked)];
        if s.verification_measured {
            details.push(format!("{} verified", s.live_verified.unwrap_or(0)));
            let not_verified = s.live_not_verified.unwrap_or(0);
            if not_verified > 0 {
                let mut breakdown = Vec::new();
                if s.live_failed.unwrap_or(0) > 0 {
                    breakdown.push(format!("{} failed", s.live_failed.unwrap_or(0)));
                }
                if s.live_skipped.unwrap_or(0) > 0 {
                    breakdown.push(format!("{} skipped", s.live_skipped.unwrap_or(0)));
                }
                if s.live_missing.unwrap_or(0) > 0 {
                    breakdown.push(format!("{} not in results", s.live_missing.unwrap_or(0)));
                }
                details.push(format!(
                    "{not_verified} not verified ({})",
                    breakdown.join(", ")
                ));
            }
        } else {
            details.push("verified: not measured".to_string());
        }
        parts.push(format!("{n} live: {}", details.join(", ")));
    }

    let coverage = match (s.entities_claimed, s.entities_total) {
        (Some(claimed), Some(total)) => {
            let from_deps = if dependency_count > 0 {
                format!(", {dependency_count} from dependencies.")
            } else {
                ".".to_string()
            };
            format!(
                "{claimed}/{total} entities claimed, counted over {metadata_files} metadata file(s){from_deps}"
            )
        }
        _ => "coverage: not measured (no project-authored requirements).".to_string(),
    };
    format!(
        "{prefix} {} entries ({} functional, {} architectural) — {}; {coverage}",
        s.total,
        s.functional,
        s.architectural,
        parts.join(", ")
    )
}
