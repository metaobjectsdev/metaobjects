//! Relationship validation: the M:N slim-vocabulary rules (`validateRelationships`),
//! `@cardinality: one` reference resolution (`validateOneSideReferenceResolution`) and
//! junction pairing (`validateM2MJunctionPairing`), in the reference's order.
//!
//! References are read as bound targets: the package a reference resolves in is that of
//! the top-level node that physically declares the attribute (ADR-0059 R3/R7), so an
//! inherited reference keeps the meaning it had where it was written.

use std::collections::HashSet;

use serde_json::Value;

use super::refs::did_you_mean_hint;
use super::util::{ObjectIndex, error_at};
use super::{Ctx, Findings};
use crate::errors::{ERR_BAD_ATTR_VALUE, MetaError};
use crate::loader::{resolved_source, split_child_tail};
use crate::naming::{source_is_read_only, source_is_writable};
use crate::node::{NodeId, Tree};

pub const ERR_INVALID_RELATIONSHIP: &str = "ERR_INVALID_RELATIONSHIP";

const TYPE_OBJECT: &str = "object";
const TYPE_IDENTITY: &str = "identity";
const TYPE_RELATIONSHIP: &str = "relationship";
const SUB_ENTITY: &str = "entity";
const SUB_REFERENCE: &str = "reference";
const ATTR_THROUGH: &str = "through";
const ATTR_SOURCE_REF_FIELD: &str = "sourceRefField";
const ATTR_SYMMETRIC: &str = "symmetric";
const ATTR_CARDINALITY: &str = "cardinality";
const ATTR_OBJECT_REF: &str = "objectRef";
const ATTR_REFERENCES: &str = "references";
const ATTR_FIELDS: &str = "fields";
const CARDINALITY_ONE: &str = "one";
const CARDINALITY_MANY: &str = "many";
/// Suffixes stripped from a candidate's name/FK field when building pairing keys, in order.
const PAIRING_SUFFIXES: &[&str] = &["reference", "ref", "id", "key"];

fn str_attr<'a>(tree: &'a Tree, id: NodeId, name: &str) -> Option<&'a str> {
    tree.attr(id, name).and_then(Value::as_str)
}

fn nonempty_attr<'a>(tree: &'a Tree, id: NodeId, name: &str) -> Option<&'a str> {
    str_attr(tree, id, name).filter(|s| !s.is_empty())
}

/// The root's top-level objects, in order.
fn objects(tree: &Tree, root: NodeId) -> impl Iterator<Item = NodeId> + '_ {
    tree.own_children(root)
        .iter()
        .copied()
        .filter(|&c| tree.node(c).type_name == TYPE_OBJECT)
}

/// An object's effective relationships.
fn relationships(tree: &Tree, obj: NodeId) -> Vec<NodeId> {
    tree.children(obj)
        .iter()
        .copied()
        .filter(|&c| tree.node(c).type_name == TYPE_RELATIONSHIP)
        .collect()
}

/// An object's effective `identity.reference` children.
fn reference_identities(tree: &Tree, obj: NodeId) -> Vec<NodeId> {
    tree.children(obj)
        .iter()
        .copied()
        .filter(|&c| {
            let n = tree.node(c);
            n.type_name == TYPE_IDENTITY && n.sub_type == SUB_REFERENCE
        })
        .collect()
}

/// The `@fields` of an identity, as written (non-strings dropped; scalar strings split on `,`).
fn identity_fields(tree: &Tree, id: NodeId) -> Vec<&str> {
    match tree.attr(id, ATTR_FIELDS) {
        Some(Value::Array(items)) => items.iter().filter_map(Value::as_str).collect(),
        Some(Value::String(s)) => s
            .split(',')
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .collect(),
        _ => Vec::new(),
    }
}

/// Outcome of matching `@sourceRefField` against candidate references.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceRefFieldMatch {
    Matched(NodeId),
    Ambiguous(usize),
    None,
}

/// Pick one candidate reference by `@sourceRefField`:
/// (1) candidates whose FIRST column is `declared`: exactly one -> take it;
/// (2) otherwise candidates that have `declared` as ANY column: exactly one -> take it;
/// (3) otherwise `Ambiguous(count)` or `None`.
pub fn match_reference_by_source_ref_field(
    tree: &Tree,
    candidates: &[NodeId],
    declared: &str,
) -> SourceRefFieldMatch {
    let first: Vec<NodeId> = candidates
        .iter()
        .copied()
        .filter(|&c| fk_field(tree, c) == Some(declared))
        .collect();
    if first.len() == 1 {
        return SourceRefFieldMatch::Matched(first[0]);
    }
    let any: Vec<NodeId> = candidates
        .iter()
        .copied()
        .filter(|&c| identity_fields(tree, c).contains(&declared))
        .collect();
    match any.len() {
        1 => SourceRefFieldMatch::Matched(any[0]),
        n if n > 1 => SourceRefFieldMatch::Ambiguous(n),
        _ => SourceRefFieldMatch::None,
    }
}

/// The FK column a reference is anchored on (its first field).
fn fk_field(tree: &Tree, r: NodeId) -> Option<&str> {
    identity_fields(tree, r).first().copied()
}

fn parent_of(tree: &Tree, rel: NodeId) -> NodeId {
    tree.node(rel).parent.unwrap_or(rel)
}

fn rel_label(tree: &Tree, entity: NodeId, rel: NodeId) -> String {
    format!("{}.{}", tree.node(entity).name, tree.node(rel).name)
}

/// `validateRelationships`: rule (d) M:N-only attributes on a non-M:N relationship,
/// then (b) symmetric xor sourceRefField, (a) symmetric is self-join-only, (c) the
/// junction is one entity declaring exactly two references. Each declaration is checked
/// once, against the entity that declares it.
pub fn validate_relationships(ctx: &Ctx<'_>, out: &mut Findings) {
    let tree = ctx.tree;
    let objs = ctx.objects;
    let mut checked: HashSet<NodeId> = HashSet::new();
    for obj in objects(tree, ctx.root) {
        for rel in relationships(tree, obj) {
            if !checked.insert(rel) {
                continue;
            }
            check_relationship(tree, objs, rel, out);
        }
    }
}

fn check_relationship(tree: &Tree, objs: &ObjectIndex, rel: NodeId, out: &mut Findings) {
    let declaring = parent_of(tree, rel);
    let referrer_pkg = tree.effective_package(declaring);
    let label = rel_label(tree, declaring, rel);
    // ADR-0039: resolving: a relationship may inherit its M:N attributes via extends.
    let through = nonempty_attr(tree, rel, ATTR_THROUGH);
    let source_ref_field = nonempty_attr(tree, rel, ATTR_SOURCE_REF_FIELD);
    let symmetric = tree.attr(rel, ATTR_SYMMETRIC) == Some(&Value::Bool(true));
    let cardinality = str_attr(tree, rel, ATTR_CARDINALITY);
    let object_ref = tree.attr(rel, ATTR_OBJECT_REF);
    let is_m2m = through.is_some() && cardinality == Some(CARDINALITY_MANY);

    if !is_m2m {
        if through.is_some() {
            out.errors.push(error_at(
                tree,
                rel,
                ERR_INVALID_RELATIONSHIP,
                format!("relationship \"{label}\" sets @{ATTR_THROUGH} but is not a M:N relationship (requires @{ATTR_CARDINALITY}: \"{CARDINALITY_MANY}\")."),
            ));
        }
        if source_ref_field.is_some() && cardinality != Some(CARDINALITY_ONE) {
            out.errors.push(error_at(
                tree,
                rel,
                ERR_INVALID_RELATIONSHIP,
                format!("relationship \"{label}\" sets @{ATTR_SOURCE_REF_FIELD} but is neither a M:N relationship (requires @{ATTR_THROUGH} with @{ATTR_CARDINALITY}: \"{CARDINALITY_MANY}\") nor a @{ATTR_CARDINALITY}: \"{CARDINALITY_ONE}\" relationship."),
            ));
        }
        if symmetric {
            out.errors.push(error_at(
                tree,
                rel,
                ERR_INVALID_RELATIONSHIP,
                format!(
                    "relationship \"{label}\" sets @{ATTR_SYMMETRIC} but is not a M:N relationship."
                ),
            ));
        }
        return;
    }
    let through = through.unwrap_or_default();

    if symmetric && source_ref_field.is_some() {
        out.errors.push(error_at(
            tree,
            rel,
            ERR_BAD_ATTR_VALUE,
            format!("relationship \"{label}\" sets both @{ATTR_SYMMETRIC} and @{ATTR_SOURCE_REF_FIELD}; they are mutually exclusive."),
        ));
    }

    // ADR-0042: compare node identity, never stripped short names.
    let is_self_join = object_ref
        .and_then(Value::as_str)
        .is_some_and(|r| objs.resolve(split_child_tail(r).0, &referrer_pkg) == Some(declaring));
    if symmetric && !is_self_join {
        let shown = object_ref.and_then(Value::as_str).unwrap_or("undefined");
        out.errors.push(error_at(
            tree,
            rel,
            ERR_BAD_ATTR_VALUE,
            format!("relationship \"{label}\" sets @{ATTR_SYMMETRIC} but @{ATTR_OBJECT_REF} \"{shown}\" is not the declaring entity \"{}\"; @{ATTR_SYMMETRIC} is self-join-only.", tree.node(declaring).name),
        ));
    }

    let Some(junction) = objs.resolve(split_child_tail(through).0, &referrer_pkg) else {
        let source = resolved_source(
            &tree.node(rel).source,
            format!("{}::{}", tree.node(declaring).fqn(), tree.node(rel).name),
            through.to_string(),
        );
        out.errors.push(MetaError::at(
            ERR_INVALID_RELATIONSHIP,
            format!(
                "relationship \"{label}\" @{ATTR_THROUGH} \"{through}\" does not resolve to an entity.{}",
                did_you_mean_hint(tree, ctx_root(tree, rel), through)
            ),
            source,
        ));
        return;
    };
    let jn = tree.node(junction);
    if jn.sub_type != SUB_ENTITY {
        out.errors.push(error_at(
            tree,
            rel,
            ERR_INVALID_RELATIONSHIP,
            format!("relationship \"{label}\" @{ATTR_THROUGH} \"{through}\" resolves to {}.{}, not an entity — a junction is a persisted join table and must be object.entity.", jn.type_name, jn.sub_type),
        ));
        return;
    }
    let refs = reference_identities(tree, junction);
    if refs.len() != 2 {
        out.errors.push(error_at(
            tree,
            rel,
            ERR_INVALID_RELATIONSHIP,
            format!("relationship \"{label}\" @{ATTR_THROUGH} \"{through}\" must declare exactly two identity.reference children (one per FK side); found {}.", refs.len()),
        ));
        return;
    }
    if let Some(declared) = source_ref_field {
        match match_reference_by_source_ref_field(tree, &refs, declared) {
            SourceRefFieldMatch::Matched(_) => {}
            SourceRefFieldMatch::Ambiguous(_) => {
                out.errors.push(error_at(
                    tree,
                    rel,
                    ERR_INVALID_RELATIONSHIP,
                    format!(
                        "relationship \"{label}\" @{ATTR_SOURCE_REF_FIELD} \"{declared}\" matches multiple identity.reference nodes on junction \"{through}\" and cannot tell them apart. Candidates: {}. Name a column only one of them has.",
                        format_candidates(tree, &refs)
                    ),
                ));
            }
            SourceRefFieldMatch::None => {
                out.errors.push(error_at(
                    tree,
                    rel,
                    ERR_INVALID_RELATIONSHIP,
                    format!(
                        "relationship \"{label}\" @{ATTR_SOURCE_REF_FIELD} \"{declared}\" does not match any identity.reference FK field on junction \"{through}\". Candidates: {}. Name a column only one of them has.",
                        format_candidates(tree, &refs)
                    ),
                ));
            }
        }
    }
}

/// The root node: the top of any node's parent chain.
fn ctx_root(tree: &Tree, mut id: NodeId) -> NodeId {
    while let Some(p) = tree.node(id).parent {
        id = p;
    }
    id
}

fn strip_one_suffix(value: &str) -> &str {
    for suffix in PAIRING_SUFFIXES {
        if value.len() > suffix.len() && value.ends_with(suffix) {
            return &value[..value.len() - suffix.len()];
        }
    }
    value
}

fn pairs_with_fields(tree: &Tree, r: NodeId, fields: &[&str], wanted: &str) -> bool {
    let hits = |v: &str| {
        if v.is_empty() {
            return false;
        }
        let lower = v.to_lowercase();
        lower == wanted || strip_one_suffix(&lower) == wanted
    };
    hits(&tree.node(r).name) || fields.iter().copied().any(hits)
}

/// Resolve which `identity.reference` on `holder` targeting `target` a `@cardinality: one`
/// relationship navigates through:
///   1. exactly one candidate -> that one
///   2. `@sourceRefField` declared -> unique first-column match, else unique any-column match
///      (short-circuits; never falls through to name pairing)
///   3. name pairing -> unique match on name + first column, else unique match on name + any column
///   4. otherwise -> `None`
pub fn resolve_relationship_reference(
    tree: &Tree,
    objs: &ObjectIndex,
    holder: NodeId,
    relationship_name: &str,
    target: NodeId,
    source_ref_field: Option<&str>,
) -> Option<NodeId> {
    let candidates: Vec<NodeId> = reference_identities(tree, holder)
        .into_iter()
        .filter(|&r| fk_field(tree, r).is_some())
        .filter(|&r| objs.ref_target(tree, r, ATTR_REFERENCES) == Some(target))
        .collect();
    resolve_from_candidates(tree, &candidates, relationship_name, source_ref_field)
}

fn resolve_from_candidates(
    tree: &Tree,
    candidates: &[NodeId],
    relationship_name: &str,
    source_ref_field: Option<&str>,
) -> Option<NodeId> {
    match candidates {
        [] => return None,
        [only] => return Some(*only),
        _ => {}
    }
    if let Some(declared) = source_ref_field.filter(|s| !s.is_empty()) {
        return match match_reference_by_source_ref_field(tree, candidates, declared) {
            SourceRefFieldMatch::Matched(r) => Some(r),
            SourceRefFieldMatch::Ambiguous(_) | SourceRefFieldMatch::None => None,
        };
    }
    let wanted = relationship_name.to_lowercase();
    let paired_first: Vec<NodeId> = candidates
        .iter()
        .copied()
        .filter(|&c| {
            let fields = identity_fields(tree, c);
            let first = if fields.is_empty() {
                &[][..]
            } else {
                &fields[..1]
            };
            pairs_with_fields(tree, c, first, &wanted)
        })
        .collect();
    if paired_first.len() == 1 {
        return Some(paired_first[0]);
    }
    let paired_any: Vec<NodeId> = candidates
        .iter()
        .copied()
        .filter(|&c| {
            let fields = identity_fields(tree, c);
            pairs_with_fields(tree, c, &fields, &wanted)
        })
        .collect();
    (paired_any.len() == 1).then(|| paired_any[0])
}

/// `name(fkField)`, or `name(fieldA, fieldB)` for a composite reference.
fn format_candidates(tree: &Tree, candidates: &[NodeId]) -> String {
    candidates
        .iter()
        .map(|&c| {
            format!(
                "{}({})",
                tree.node(c).name,
                identity_fields(tree, c).join(", ")
            )
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// Rule (e): a `@cardinality: one` relationship must resolve to exactly one
/// `identity.reference` of the entity (ADR-0029 section 5; #368). Checked against the
/// effective entity, so an inherited relationship made ambiguous by a subtype's second
/// reference is caught.
pub fn validate_one_side_reference_resolution(ctx: &Ctx<'_>, out: &mut Findings) {
    let tree = ctx.tree;
    let objs = ctx.objects;
    for obj in objects(tree, ctx.root) {
        let mut refs: Option<Vec<NodeId>> = None;
        for rel in relationships(tree, obj) {
            // ADR-0039: resolving: @cardinality/@objectRef may be inherited.
            if str_attr(tree, rel, ATTR_CARDINALITY) != Some(CARDINALITY_ONE) {
                continue;
            }
            let Some(object_ref) = nonempty_attr(tree, rel, ATTR_OBJECT_REF) else {
                continue;
            };
            // ADR-0059 R7: match by the bound target; an unresolved one has its own pass.
            let Some(target) = objs.ref_target(tree, rel, ATTR_OBJECT_REF) else {
                continue;
            };
            let refs = refs.get_or_insert_with(|| reference_identities(tree, obj));
            let candidates: Vec<NodeId> = refs
                .iter()
                .copied()
                .filter(|&r| fk_field(tree, r).is_some())
                .filter(|&r| objs.ref_target(tree, r, ATTR_REFERENCES) == Some(target))
                .collect();
            let name = &tree.node(obj).name;
            let rel_name = &tree.node(rel).name;
            if let Some(declared) = nonempty_attr(tree, rel, ATTR_SOURCE_REF_FIELD) {
                match match_reference_by_source_ref_field(tree, &candidates, declared) {
                    SourceRefFieldMatch::Matched(_) => continue,
                    SourceRefFieldMatch::Ambiguous(count) => {
                        out.errors.push(error_at(
                            tree,
                            rel,
                            ERR_INVALID_RELATIONSHIP,
                            format!(
                                "relationship \"{name}.{rel_name}\" sets @{ATTR_SOURCE_REF_FIELD} \"{declared}\", which matches {count} identity.reference nodes targeting \"{object_ref}\" and cannot tell them apart. Candidates: {}. Name a column only one of them has.",
                                format_candidates(tree, &candidates)
                            ),
                        ));
                    }
                    SourceRefFieldMatch::None => {
                        let suffix = if candidates.len() > 1 {
                            " Name a column only one of them has."
                        } else {
                            ""
                        };
                        out.errors.push(error_at(
                            tree,
                            rel,
                            ERR_INVALID_RELATIONSHIP,
                            format!(
                                "relationship \"{name}.{rel_name}\" sets @{ATTR_SOURCE_REF_FIELD} \"{declared}\", which names no identity.reference targeting \"{object_ref}\". Candidates: {}.{}",
                                format_candidates(tree, &candidates),
                                suffix
                            ),
                        ));
                    }
                }
                continue;
            }
            if candidates.len() <= 1 {
                continue;
            }
            if resolve_from_candidates(tree, &candidates, rel_name, None).is_some() {
                continue;
            }
            out.errors.push(error_at(
                tree,
                rel,
                ERR_INVALID_RELATIONSHIP,
                format!("relationship \"{name}.{rel_name}\" is ambiguous: \"{name}\" declares {} identity.reference nodes targeting \"{object_ref}\" and the relationship name does not pair with exactly one. Candidates: {}. Set @{ATTR_SOURCE_REF_FIELD} to the FK field this relationship navigates.", candidates.len(), format_candidates(tree, &candidates)),
            ));
        }
    }
}

/// A projection: its own sources include a read-only one, and it has no writable one.
fn is_projection_object(tree: &Tree, obj: NodeId) -> bool {
    // ADR-0039: own: projection-ness is the object's OWN declared source @kind; an entity's
    // writable table may be the one it inherits.
    let own = tree.own_children(obj);
    let is_entity = tree.node(obj).sub_type == SUB_ENTITY;
    own.iter().any(|&c| source_is_read_only(tree, c))
        && !own.iter().any(|&c| source_is_writable(tree, c))
        && !(is_entity
            && tree
                .children(obj)
                .iter()
                .any(|&c| source_is_writable(tree, c)))
}

/// The junction shape faults rule (d) already reports, so rule (f) stays silent on them.
fn junction_shape_owned_by_rule_d(
    tree: &Tree,
    objs: &ObjectIndex,
    rel: NodeId,
    referrer_pkg: &str,
) -> bool {
    let Some(through) = nonempty_attr(tree, rel, ATTR_THROUGH) else {
        return true;
    };
    let Some(junction) = objs.resolve(split_child_tail(through).0, referrer_pkg) else {
        return true;
    };
    if tree.node(junction).sub_type != SUB_ENTITY {
        return true;
    }
    let refs = reference_identities(tree, junction);
    if refs.len() != 2 {
        return true;
    }
    if let Some(declared) = nonempty_attr(tree, rel, ATTR_SOURCE_REF_FIELD) {
        return !matches!(
            match_reference_by_source_ref_field(tree, &refs, declared),
            SourceRefFieldMatch::Matched(_)
        );
    }
    false
}

/// The junction of a many-to-many relationship and its two foreign-key fields, as
/// `deriveM2MFields` derives them from the junction's two `identity.reference` children.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct M2mFields {
    /// The junction (`@through`) entity.
    pub junction: NodeId,
    /// The junction field that holds the navigating entity's key.
    pub source_field: String,
    /// The junction field that holds the target's key.
    pub target_field: String,
    /// An undirected self-join (`@symmetric`): a junction row relates each side to the other,
    /// so the two fields are interchangeable.
    pub symmetric: bool,
}

/// The junction of a many-to-many relationship and its two `identity.reference` children.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct M2mReferences {
    pub junction: NodeId,
    pub source_ref: NodeId,
    pub target_ref: NodeId,
    pub symmetric: bool,
}

/// Pair every `@fields` entry of `r` by position with the referenced field (explicit
/// `@references: "Entity.a,b"`, else the target's primary identity), or `None` on arity mismatch.
pub fn reference_key_pairs(
    tree: &Tree,
    objs: &ObjectIndex,
    r: NodeId,
) -> Option<Vec<(String, String)>> {
    let fields = identity_fields(tree, r);
    let raw = str_attr(tree, r, ATTR_REFERENCES)?;
    let mut key: Vec<String> = raw
        .split_once('.')
        .map(|(_, s)| {
            s.split(',')
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if key.is_empty()
        && let Some(bound) = objs.ref_target(tree, r, ATTR_REFERENCES)
        && let Some(&pk) = tree.children(bound).iter().find(|&&c| {
            tree.node(c).type_name == TYPE_IDENTITY && tree.node(c).sub_type == "primary"
        })
    {
        key = identity_fields(tree, pk)
            .into_iter()
            .map(str::to_string)
            .collect();
    }
    if fields.is_empty() || fields.len() != key.len() {
        return None;
    }
    Some(
        fields
            .into_iter()
            .zip(key)
            .map(|(f, t)| (f.to_string(), t))
            .collect(),
    )
}

/// Every column pair of a composite reference, or `Ok(None)` for a one-column reference.
pub fn composite_key_pairs(
    tree: &Tree,
    objs: &ObjectIndex,
    holder: NodeId,
    r: NodeId,
) -> Result<Option<Vec<(String, String)>>, String> {
    let fields = identity_fields(tree, r);
    if fields.len() < 2 {
        return Ok(None);
    }
    reference_key_pairs(tree, objs, r).map(Some).ok_or_else(|| {
        format!(
            "identity.reference \"{}\" on \"{}\" has {} @fields ({}), which do not match the key of \"{}\" one for one. Name the referenced fields: @references: \"<Entity>.<field>,<field>\".",
            tree.node(r).name, tree.node(holder).name, fields.len(), fields.join(", "), str_attr(tree, r, ATTR_REFERENCES).unwrap_or_default(),
        )
    })
}

pub fn derive_m2m_fields(
    tree: &Tree,
    objs: &ObjectIndex,
    rel: NodeId,
    source: NodeId,
) -> Result<M2mFields, String> {
    let refs = derive_m2m_references(tree, objs, rel, source)?;
    Ok(M2mFields {
        junction: refs.junction,
        source_field: fk_field(tree, refs.source_ref)
            .unwrap_or_default()
            .to_string(),
        target_field: fk_field(tree, refs.target_ref)
            .unwrap_or_default()
            .to_string(),
        symmetric: refs.symmetric,
    })
}

/// Derive the junction and its two `identity.reference` nodes for an M:N relationship.
pub fn derive_m2m_references(
    tree: &Tree,
    objs: &ObjectIndex,
    rel: NodeId,
    source: NodeId,
) -> Result<M2mReferences, String> {
    let make = |junction, source_ref, target_ref, symmetric| M2mReferences {
        junction,
        source_ref,
        target_ref,
        symmetric,
    };
    let declaring = parent_of(tree, rel);
    let declaring = if tree.node(declaring).type_name == TYPE_OBJECT {
        declaring
    } else {
        source
    };
    let label = rel_label(tree, declaring, rel);
    let Some(through) = str_attr(tree, rel, ATTR_THROUGH) else {
        return Err(format!("relationship \"{label}\" has no @through"));
    };
    let Some(junction) = objs.ref_target(tree, rel, ATTR_THROUGH) else {
        return Err(format!(
            "relationship \"{label}\" @through \"{through}\" does not resolve to an entity"
        ));
    };
    let Some(target_name) = str_attr(tree, rel, ATTR_OBJECT_REF) else {
        return Err(format!(
            "relationship \"{label}\" is missing @objectRef (the M:N target)"
        ));
    };
    let refs = reference_identities(tree, junction);
    if refs.len() != 2 {
        return Err(format!(
            "junction \"{through}\" for relationship \"{label}\" must declare exactly two identity.reference children (found {})",
            refs.len()
        ));
    }
    let is_subject = |e: Option<NodeId>| e.is_some_and(|e| e == declaring || e == source);
    let target_node = objs.ref_target(tree, rel, ATTR_OBJECT_REF);
    let is_self_join = match target_node {
        Some(t) => is_subject(Some(t)),
        None => {
            let short = target_name.rsplit("::").next().unwrap_or(target_name);
            short == tree.node(declaring).name || short == tree.node(source).name
        }
    };
    let ref_entity = |r: NodeId| objs.ref_target(tree, r, ATTR_REFERENCES);
    if !is_self_join {
        let source_ref = refs.iter().copied().find(|&r| is_subject(ref_entity(r)));
        let target_ref =
            target_node.and_then(|t| refs.iter().copied().find(|&r| ref_entity(r) == Some(t)));
        let has_fk = |r: Option<NodeId>| r.is_some_and(|r| fk_field(tree, r).is_some());
        if !has_fk(source_ref) || !has_fk(target_ref) {
            let mut subjects = vec![tree.node(declaring).name.as_str()];
            if declaring != source && tree.node(declaring).name != tree.node(source).name {
                subjects.push(tree.node(source).name.as_str());
            }
            let subject = subjects
                .iter()
                .map(|n| format!("\"{n}\""))
                .collect::<Vec<_>>()
                .join(" or ");
            let short = target_name.rsplit("::").next().unwrap_or(target_name);
            return Err(format!(
                "junction \"{through}\" for relationship \"{label}\" must declare one identity.reference to {subject} and one to \"{short}\""
            ));
        }
        let (Some(s), Some(t)) = (source_ref, target_ref) else {
            unreachable!("both references have a foreign-key field")
        };
        return Ok(make(junction, s, t, false));
    }
    if tree.attr(rel, ATTR_SYMMETRIC) == Some(&Value::Bool(true)) {
        if refs.iter().any(|&r| fk_field(tree, r).is_none()) {
            return Err(format!(
                "symmetric junction \"{through}\" for \"{label}\" has a reference with no @fields"
            ));
        }
        return Ok(make(junction, refs[0], refs[1], true));
    }
    let Some(declared) = nonempty_attr(tree, rel, ATTR_SOURCE_REF_FIELD) else {
        return Err(format!(
            "self-join relationship \"{label}\" through \"{through}\" is ambiguous: set @sourceRefField (directed) or @symmetric (undirected)"
        ));
    };
    let source_ref = match match_reference_by_source_ref_field(tree, &refs, declared) {
        SourceRefFieldMatch::Matched(r) => r,
        SourceRefFieldMatch::Ambiguous(_) => {
            return Err(format!(
                "@sourceRefField \"{declared}\" on \"{label}\" matches both identity.reference nodes on junction \"{through}\" and cannot tell them apart. Candidates: {}. Name a column only one of them has.",
                format_candidates(tree, &refs)
            ));
        }
        SourceRefFieldMatch::None => {
            return Err(format!(
                "@sourceRefField \"{declared}\" on \"{label}\" does not match any identity.reference FK field on junction \"{through}\". Candidates: {}.",
                format_candidates(tree, &refs)
            ));
        }
    };
    match refs.iter().copied().find(|&r| r != source_ref) {
        Some(t) if fk_field(tree, t).is_some() => Ok(make(junction, source_ref, t, false)),
        _ => Err(format!(
            "junction \"{through}\" for \"{label}\" has no distinct target-side reference"
        )),
    }
}

/// Rule (f): a M:N junction must pair: one reference resolving to the navigating entity,
/// one to the `@objectRef` target. Scope mirrors codegen: each concrete, non-projection
/// object against its effective relationships, not deduped by declaration.
pub fn validate_m2m_junction_pairing(ctx: &Ctx<'_>, out: &mut Findings) {
    let tree = ctx.tree;
    let objs = ctx.objects;
    for obj in objects(tree, ctx.root) {
        if tree.node(obj).is_abstract || is_projection_object(tree, obj) {
            continue;
        }
        for rel in relationships(tree, obj) {
            // A non-text @through is reported by the attribute checks, not here.
            if str_attr(tree, rel, ATTR_CARDINALITY) != Some(CARDINALITY_MANY)
                || str_attr(tree, rel, ATTR_THROUGH).is_none()
            {
                continue;
            }
            let Err(message) = derive_m2m_fields(tree, objs, rel, obj) else {
                continue;
            };
            let declaring = parent_of(tree, rel);
            let referrer_pkg = tree.effective_package(declaring);
            if junction_shape_owned_by_rule_d(tree, objs, rel, &referrer_pkg) {
                continue;
            }
            let name = &tree.node(obj).name;
            out.errors.push(error_at(
                tree,
                rel,
                ERR_INVALID_RELATIONSHIP,
                format!("relationship \"{name}.{}\" cannot be resolved through its @{ATTR_THROUGH} junction: {message}. Without a reference to \"{name}\" the junction rows cannot be filtered to this entity, so no traversal is derivable.", tree.node(rel).name),
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_code_is_in_the_shared_catalogue() {
        let raw = include_str!("../../data/ERROR-CODES.json");
        let doc: serde_json::Value = serde_json::from_str(raw).unwrap();
        let codes = doc["codes"].as_object().unwrap();
        for code in [ERR_INVALID_RELATIONSHIP, ERR_BAD_ATTR_VALUE] {
            assert!(
                codes.contains_key(code),
                "{code} is not in ERROR-CODES.json"
            );
        }
    }

    #[test]
    fn suffix_stripping_keeps_the_whole_word() {
        assert_eq!(strip_one_suffix("hometeamref"), "hometeam");
        assert_eq!(strip_one_suffix("ref"), "ref");
        assert_eq!(strip_one_suffix("teamid"), "team");
        assert_eq!(strip_one_suffix("team"), "team");
    }
}
