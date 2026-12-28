//! `runRegisteredValidation`: validation derived from the type registry.
//!
//! A reference attribute names another node. A provider declares one either in code
//! (a [`ReferenceDescriptor`] on its type definition: the four core `object`
//! references) or as data (the `ref` facet on the attribute in its definition file,
//! `spec/metamodel-definitions.md`). Both are enforced here, in one walk over a symbol
//! table built once. The reference's per-type imperative `validate` hook is unused by
//! core (an extension point for downstream providers), so the Rust registry has no
//! equivalent; only descriptors and facets are honoured.
//!
//! The symbol table's lookup is the facet's ("How a reference is looked up"): the final
//! segment is typed by the facet, a dotted value walks `System.child` (or
//! `pkg::System.child`) through children by name, and a bare value is looked for in the
//! referrer's own containers, nearest first, before the top level. When the typed
//! lookup finds nothing, an untyped one along the same order tells a value that names
//! the wrong kind of node from one that names nothing. Mirrors the TypeScript
//! `symbol-table.ts` and the C# and Java `SymbolTable`.

use std::collections::HashMap;

use crate::errors::{ERR_BAD_ATTR_VALUE, ERR_REF_UNRESOLVED, ERR_REF_WRONG_KIND, MetaError};
use crate::loader::{owner_candidate_keys, split_child_tail};
use crate::node::{NodeId, PACKAGE_SEP, Tree};
use crate::registry::{ReferenceDescriptor, ReferenceFacet, TypeDefinition, TypeRegistry};
use crate::validate::structure::preorder;
use crate::validate::util::error_at;
use crate::validate::{Ctx, Findings};

pub const ERR_INVALID_RELATIONSHIP: &str = "ERR_INVALID_RELATIONSHIP";
pub const ERR_INVALID_REFERENCE: &str = "ERR_INVALID_REFERENCE";
pub const ERR_UNRESOLVED_OBJECT_REF: &str = "ERR_UNRESOLVED_OBJECT_REF";

const TYPE_OBJECT: &str = "object";
/// ADR-0070's `system` type. Core registers it in 1.4.0; the facet's `sameSystem` check
/// reads it now to find a node's system, its nearest ancestor of this type.
const TYPE_SYSTEM: &str = "system";
/// ADR-0070's `credential` type: an unresolved reference to it says how to declare one.
const TYPE_CREDENTIAL: &str = "credential";
const CHILD_REF_SEP: char = '.';

/// A node's package as the reference resolver sees it: its own, else its file's.
fn effective_package_of(tree: &Tree, id: NodeId) -> &str {
    let n = tree.node(id);
    n.package
        .as_deref()
        .or(n.file_default_package.as_deref())
        .unwrap_or("")
}

/// The node that physically declares `attr` for `node`: `node` itself, or the ancestor
/// along its `extends` chain that wrote it (`node` when none does).
fn declaring_node_for(tree: &Tree, node: NodeId, attr: &str) -> NodeId {
    let mut declarer = Some(node);
    let mut hops = 0;
    // ADR-0039: own: locating the layer that physically declares the attribute.
    while let Some(d) = declarer {
        if tree.own_attr(d, attr).is_some() || hops > tree.len() {
            break;
        }
        hops += 1;
        declarer = tree.node(d).super_node;
    }
    declarer.unwrap_or(node)
}

/// The reference facet of `attr` on a node of `type_name.sub_type`: the type's own
/// attribute schema, else the common attribute's.
pub(crate) fn facet_of<'r>(
    registry: &'r TypeRegistry,
    type_name: &str,
    sub_type: &str,
    attr: &str,
) -> Option<&'r ReferenceFacet> {
    match registry
        .find(type_name, sub_type)
        .and_then(|d| d.attr(attr))
    {
        Some(schema) => schema.reference.as_ref(),
        None => registry.common_attr(attr)?.reference.as_ref(),
    }
}

/// What one reference value names.
pub(crate) enum RefMatch {
    /// The nodes the lookup walked, from the top-level owner to the target (the last
    /// entry). A child inherited through `extends` is reached through the node it was
    /// looked up in, so the path is the address the value used, not the target's
    /// physical parents.
    Found(Vec<NodeId>),
    /// The untyped lookup found this node: the value names the wrong kind of node.
    WrongKind(NodeId),
    /// Nodes of two or more of the facet's listed types share the name at the step that
    /// finds the target: the value resolves to none of them (rule 1).
    Ambiguous(Vec<NodeId>),
    /// Nothing of that name.
    Unresolved,
    /// A `..::` that climbs above the root package.
    OverDrop,
}

/// What `find` returns: the path to the target, or nodes of several listed types that
/// share its name.
enum Hit {
    Path(Vec<NodeId>),
    Ambiguous(Vec<NodeId>),
}

/// What one container yields for a name.
enum Child {
    One(NodeId),
    Ambiguous(Vec<NodeId>),
}

/// Every top-level node by type then resolution key, and by key alone, built once per
/// load (ADR-0042: no short-name fallback).
pub(crate) struct SymbolTable<'t> {
    tree: &'t Tree,
    root: NodeId,
    /// Indexed per type, so a template and an object sharing `pkg::Name` never collide.
    by_type: HashMap<&'t str, HashMap<String, NodeId>>,
    /// Every top-level node of any type: the owner of a dotted path matches by name of
    /// any type, and two of different types under one key are ambiguous.
    by_key: HashMap<String, Vec<NodeId>>,
}

impl<'t> SymbolTable<'t> {
    pub(crate) fn build(tree: &'t Tree, root: NodeId) -> Self {
        let mut by_type: HashMap<&'t str, HashMap<String, NodeId>> = HashMap::new();
        let mut by_key: HashMap<String, Vec<NodeId>> = HashMap::new();
        for &c in tree.children(root).iter() {
            let key = tree.resolution_key(c);
            by_type
                .entry(tree.node(c).type_name.as_str())
                .or_default()
                .insert(key.clone(), c);
            by_key.entry(key).or_default().push(c);
        }
        Self {
            tree,
            root,
            by_type,
            by_key,
        }
    }

    /// The top-level nodes of any type under the first candidate key that has any.
    fn top_level_named(&self, owner: &str, pkg: &str) -> &[NodeId] {
        owner_candidate_keys(owner, pkg)
            .ok()
            .and_then(|keys| keys.iter().find_map(|k| self.by_key.get(k)))
            .map_or(&[], Vec::as_slice)
    }

    /// The children of `parent` named `name`, inherited ones included.
    fn children_named(&self, parent: NodeId, name: &str) -> Vec<NodeId> {
        // ADR-0039: resolving: a child inherited through `extends` is addressable too.
        self.tree
            .children(parent)
            .iter()
            .copied()
            .filter(|&c| self.tree.node(c).name == name)
            .collect()
    }

    /// The first child of `parent` named `name`, of one of `types` when given; with
    /// several listed types, the children of two or more of them sharing the name.
    fn child_named(&self, parent: NodeId, name: &str, types: Option<&[String]>) -> Option<Child> {
        let named = self.children_named(parent, name);
        let Some(types) = types else {
            return named.first().copied().map(Child::One);
        };
        // Names are unique per type within one parent, so each listed type has at most one.
        let hits: Vec<NodeId> = types
            .iter()
            .filter_map(|t| {
                named
                    .iter()
                    .copied()
                    .find(|&c| &self.tree.node(c).type_name == t)
            })
            .collect();
        match hits.as_slice() {
            [] => None,
            [one] => Some(Child::One(*one)),
            _ => Some(Child::Ambiguous(hits)),
        }
    }

    /// A top-level node of one of `types` by ADR-0059 R2 form: the first candidate key
    /// that holds any, ambiguous when it holds nodes of two of them.
    fn resolve_typed(&self, types: &[String], reference: &str, pkg: &str) -> Option<Hit> {
        let keys = owner_candidate_keys(reference, pkg).ok()?;
        for key in &keys {
            let hits: Vec<NodeId> = types
                .iter()
                .filter_map(|t| self.by_type.get(t.as_str())?.get(key).copied())
                .collect();
            match hits.as_slice() {
                [] => {}
                [one] => return Some(Hit::Path(vec![*one])),
                _ => return Some(Hit::Ambiguous(hits)),
            }
        }
        None
    }

    /// The physical containers from the top-level node down to `container`, inclusive.
    fn containers_to(&self, container: NodeId) -> Vec<NodeId> {
        let mut path = Vec::new();
        let mut cur = Some(container);
        while let Some(c) = cur.filter(|&c| c != self.root) {
            path.push(c);
            cur = self.tree.node(c).parent;
        }
        path.reverse();
        path
    }

    /// Look up one reference value under a facet. `referrer` is the node that declares
    /// the attribute and `pkg` its ADR-0059 R3 package.
    pub(crate) fn lookup(
        &self,
        referrer: NodeId,
        value: &str,
        facet: &ReferenceFacet,
        pkg: &str,
    ) -> RefMatch {
        // A `fieldPath` value is `Target.field`: only the top-level `Target` is resolved.
        let reference = if facet.field_path {
            split_child_tail(value).0
        } else {
            value
        };
        if owner_candidate_keys(split_child_tail(reference).0, pkg).is_err() {
            return RefMatch::OverDrop;
        }
        // A `fieldPath` target is top-level: the referrer's containers are not searched.
        let from = (!facet.field_path).then_some(referrer);
        match self.find(from, reference, Some(&facet.target_types), pkg) {
            Some(Hit::Path(path)) => return RefMatch::Found(path),
            Some(Hit::Ambiguous(nodes)) => return RefMatch::Ambiguous(nodes),
            None => {}
        }
        // Rule 6: the untyped lookup, along the same order, only picks the error code.
        match self.find(from, reference, None, pkg) {
            Some(Hit::Path(path)) => RefMatch::WrongKind(path[path.len() - 1]),
            _ => RefMatch::Unresolved,
        }
    }

    /// The path, top-level owner first, to the node `reference` names whose final segment
    /// is of one of `types` (any type when `None`), or the nodes of two or more of `types`
    /// sharing the name at the step that finds it. With no `referrer`, no container is
    /// searched.
    fn find(
        &self,
        referrer: Option<NodeId>,
        reference: &str,
        types: Option<&[String]>,
        pkg: &str,
    ) -> Option<Hit> {
        let (owner, tail) = split_child_tail(reference);
        if tail.is_empty() {
            // Rule 4: a bare value is looked for among the children of each container of
            // the referrer, nearest first, up to and including its top-level node.
            if let Some(referrer) = referrer
                && !owner.contains(PACKAGE_SEP)
            {
                let mut cur = self.tree.node(referrer).parent;
                while let Some(c) = cur.filter(|&c| c != self.root) {
                    match self.child_named(c, owner, types) {
                        Some(Child::One(hit)) => {
                            let mut path = self.containers_to(c);
                            path.push(hit);
                            return Some(Hit::Path(path));
                        }
                        Some(Child::Ambiguous(nodes)) => return Some(Hit::Ambiguous(nodes)),
                        None => {}
                    }
                    cur = self.tree.node(c).parent;
                }
            }
            return match types {
                Some(types) => self.resolve_typed(types, owner, pkg),
                None => self
                    .top_level_named(owner, pkg)
                    .first()
                    .map(|&t| Hit::Path(vec![t])),
            };
        }
        // Rule 3: `Owner.child[.grand]`: the owner by its form, then each segment by name.
        let segments: Vec<&str> = tail[CHILD_REF_SEP.len_utf8()..]
            .split(CHILD_REF_SEP)
            .collect();
        if segments.iter().any(|s| s.is_empty()) {
            return None;
        }
        let [owner_node] = self.top_level_named(owner, pkg) else {
            return None;
        };
        let mut walked = vec![*owner_node];
        // Rule 2: an intermediate segment matches a child by name, of any type; two
        // children sharing the name make the step ambiguous.
        for seg in &segments[..segments.len() - 1] {
            let [next] = self.children_named(walked[walked.len() - 1], seg)[..] else {
                return None;
            };
            walked.push(next);
        }
        // Rule 1: the final segment is typed.
        match self.child_named(
            walked[walked.len() - 1],
            segments[segments.len() - 1],
            types,
        )? {
            Child::One(last) => {
                walked.push(last);
                Some(Hit::Path(walked))
            }
            Child::Ambiguous(nodes) => Some(Hit::Ambiguous(nodes)),
        }
    }
}

/// The node `value`, one value of `from`'s `attr`, names among nodes of `type_name`, looked up
/// as the reference resolver looks it up: from the node that declares the attribute, in its
/// top-level node's package (ADR-0059 R3). `None` when it names nothing of that type, or is
/// ambiguous. The model rules read references with it.
pub(crate) fn resolve_ref_value(
    symbols: &SymbolTable<'_>,
    tree: &Tree,
    from: NodeId,
    attr: &str,
    value: &str,
    type_name: &str,
) -> Option<NodeId> {
    resolve_ref_path(symbols, tree, from, attr, value, &[type_name])
        .and_then(|path| path.last().copied())
        .filter(|&t| tree.node(t).type_name == type_name)
}

/// Resolve `value` (a value of `from`'s `attr`) against `target_types`, returning the lookup path
/// (top-level owner first, target last).
pub(crate) fn resolve_ref_path(
    symbols: &SymbolTable<'_>,
    tree: &Tree,
    from: NodeId,
    attr: &str,
    value: &str,
    target_types: &[&str],
) -> Option<Vec<NodeId>> {
    let declarer = declaring_node_for(tree, from, attr);
    let pkg = effective_package_of(tree, tree.top_level_of(declarer));
    let facet = ReferenceFacet {
        target_types: target_types.iter().map(|s| (*s).to_string()).collect(),
        target_sub_types: None,
        field_path: false,
        same_system: false,
        within: None,
        error_code: None,
        wrong_system_code: None,
    };
    match symbols.lookup(declarer, value, &facet, pkg) {
        RefMatch::Found(path) if !path.is_empty() => Some(path),
        _ => None,
    }
}

/// Same-short-name objects in other packages, to append to an unresolved-object message.
pub(crate) fn did_you_mean_hint(tree: &Tree, root: NodeId, r: &str) -> String {
    let (owner, _) = split_child_tail(r);
    let short = owner.rsplit(PACKAGE_SEP).next().unwrap_or(owner);
    let candidates: Vec<String> = tree
        .children(root)
        .iter()
        .copied()
        .filter(|&c| {
            let n = tree.node(c);
            n.type_name == TYPE_OBJECT && n.name == short
        })
        .map(|c| tree.resolution_key(c))
        .collect();
    if candidates.is_empty() {
        return String::new();
    }
    format!(
        " An object named \"{short}\" exists in: {}. Qualify it with its package (FQN).",
        candidates.join(", ")
    )
}

/// The system of a node: its nearest physical ancestor, or itself, of type `system`.
fn system_of(tree: &Tree, node: NodeId) -> Option<NodeId> {
    let mut cur = Some(node);
    while let Some(n) = cur {
        if tree.node(n).type_name == TYPE_SYSTEM {
            return Some(n);
        }
        cur = tree.node(n).parent;
    }
    None
}

/// An error on `node` under a code a facet names (a provider's own code keeps its
/// spelling in [`MetaError::provider_code`]).
fn facet_error(tree: &Tree, node: NodeId, code: &str, message: String) -> MetaError {
    MetaError::at_provider_code(code, message, tree.node(node).source.clone())
}

/// Enforce one reference attribute on `node`, every value of it when it is a list
/// (`spec/metamodel-definitions.md`, "What the loader checks, in order").
fn check_reference(
    ctx: &Ctx<'_>,
    symbols: &SymbolTable<'_>,
    node: NodeId,
    desc: &ReferenceDescriptor,
    siblings: &[ReferenceDescriptor],
    out: &mut Findings,
) {
    let tree = ctx.tree;
    let facet = &desc.facet;
    // ADR-0039: resolving: a reference attribute may be inherited through extends.
    let values: Vec<&str> = match tree.attr(node, &desc.attr) {
        Some(serde_json::Value::String(s)) => vec![s.as_str()],
        Some(serde_json::Value::Array(items)) => {
            items.iter().filter_map(serde_json::Value::as_str).collect()
        }
        _ => return,
    };
    // ADR-0059 R3 and rule 5: an inherited reference is looked up from the node that
    // physically declares it, in that node's package, not from the inheritor.
    let declarer = declaring_node_for(tree, node, &desc.attr);
    let pkg = effective_package_of(tree, tree.top_level_of(declarer));
    let n = tree.node(node);
    // Qualify the node name with its owning node ("Order.items") so the error is
    // locatable from the message alone.
    let qname = match n.parent.map(|p| tree.node(p).name.as_str()) {
        Some(p) if !p.is_empty() => format!("{p}.{}", n.name),
        _ => n.name.clone(),
    };
    let label = |value: &str| {
        format!(
            "{}.{} \"{qname}\" @{} \"{value}\"",
            n.type_name, n.sub_type, desc.attr
        )
    };
    let article = |t: &str| {
        let an = t.starts_with(['a', 'e', 'i', 'o', 'u', 'A', 'E', 'I', 'O', 'U']);
        format!("{} {t}", if an { "an" } else { "a" })
    };
    let all_types = facet
        .target_types
        .iter()
        .map(|t| article(t))
        .collect::<Vec<_>>()
        .join(" or ");
    let want = match (&facet.target_sub_types, facet.target_types.as_slice()) {
        (None, _) => all_types,
        (Some(subs), [one]) => subs
            .iter()
            .map(|s| article(&format!("{one}.{s}")))
            .collect::<Vec<_>>()
            .join(" or "),
        (Some(subs), _) => format!("{all_types} of subtype {}", subs.join(" or ")),
    };
    let kind_code = |default: &'static str| facet.error_code.as_deref().unwrap_or(default);
    if let Some(within) = &facet.within {
        check_within(
            ctx, symbols, node, facet, within, &values, siblings, &label, &want, out,
        );
        return;
    }
    for value in values.into_iter().filter(|v| !v.is_empty()) {
        // An absent or empty value is the required-attribute pass's job.
        let path = match symbols.lookup(declarer, value, facet, pkg) {
            RefMatch::Found(path) => path,
            RefMatch::OverDrop => {
                out.errors.push(error_at(
                    tree,
                    node,
                    ERR_BAD_ATTR_VALUE,
                    format!(
                        "{} climbs above the root package — each '..::' drops one segment of the declaring package.",
                        label(value)
                    ),
                ));
                continue;
            }
            RefMatch::Ambiguous(nodes) => {
                let names = nodes
                    .iter()
                    .map(|&n| {
                        let n = tree.node(n);
                        format!("{}.{} \"{}\"", n.type_name, n.sub_type, n.name)
                    })
                    .collect::<Vec<_>>()
                    .join(" and ");
                out.errors.push(facet_error(
                    tree,
                    node,
                    kind_code(ERR_REF_UNRESOLVED),
                    format!(
                        "{} is ambiguous: it names both {names}. Rename one of them.",
                        label(value)
                    ),
                ));
                continue;
            }
            miss => {
                // ADR-0042 §5: the did-you-mean hint is object-scoped.
                let hint = if facet.target_types.iter().any(|t| t == TYPE_OBJECT) {
                    did_you_mean_hint(tree, ctx.root, value)
                } else {
                    String::new()
                };
                let (code, message) = match miss {
                    RefMatch::WrongKind(w) => {
                        let w = tree.node(w);
                        (
                            kind_code(ERR_REF_WRONG_KIND),
                            format!(
                                "{} names {}.{} \"{}\", not {want}.{hint}",
                                label(value),
                                w.type_name,
                                w.sub_type,
                                w.name
                            ),
                        )
                    }
                    _ => (
                        kind_code(ERR_REF_UNRESOLVED),
                        format!(
                            "{} does not resolve to {want}.{hint}{}",
                            label(value),
                            credential_hint(&facet.target_types)
                        ),
                    ),
                };
                out.errors.push(facet_error(tree, node, code, message));
                continue;
            }
        };
        let target = tree.node(path[path.len() - 1]);
        // The system the path went through: an inherited child is in the system it was
        // reached through, not the one that physically holds it.
        let theirs = path
            .iter()
            .rev()
            .copied()
            .find(|&p| tree.node(p).type_name == TYPE_SYSTEM);
        let place = theirs.map_or("no system".to_string(), |s| {
            format!("system \"{}\"", tree.resolution_key(s))
        });
        let resolved = format!(
            "{} resolves to {}.{} \"{}\" in {place}",
            label(value),
            target.type_name,
            target.sub_type,
            target.name
        );
        // The typed lookup guarantees the type; only the subtype can still mismatch.
        if let Some(subs) = &facet.target_sub_types
            && !subs.contains(&target.sub_type)
        {
            out.errors.push(facet_error(
                tree,
                node,
                kind_code(ERR_REF_WRONG_KIND),
                format!("{resolved}, not {want}."),
            ));
            continue;
        }
        if facet.same_system {
            let mine = system_of(tree, declarer);
            if mine.is_none() || mine != theirs {
                let from = mine.map_or("a node outside any system".to_string(), |s| {
                    format!("system \"{}\"", tree.resolution_key(s))
                });
                let code = facet
                    .wrong_system_code
                    .as_deref()
                    .unwrap_or(ERR_REF_WRONG_KIND);
                out.errors.push(facet_error(
                    tree,
                    node,
                    code,
                    format!(
                        "{resolved}, but it must be in the same system as the node that declares it, which is in {from}."
                    ),
                ));
            }
        }
    }
}

/// What an unresolved credential reference adds to its message: how to declare the
/// credential. A value from before the credential type (`keys/LARKSPUR_API_KEY`, a key's
/// name in its store) lands here.
fn credential_hint(target_types: &[String]) -> &'static str {
    if !target_types.iter().any(|t| t == TYPE_CREDENTIAL) {
        return "";
    }
    " A credential is a node: declare it as a `credential.secret` child of the system \
     (`name: larkspurApiKey`, with `issuerSystem` or `issuerOrganization` when another party issued it) and name that \
     node here. The name of the key in its store is a setting, `credentials` keyed by the \
     credential's fully qualified name (`key`, `store`), never part of the model."
}

/// A facet with `within`: each value is the bare name of a child of the node the sibling
/// reference attribute `within` resolves to (`spec/metamodel-definitions.md`, "within").
/// When that attribute is absent or does not resolve, its own check reports it and the
/// values here are not checked.
#[allow(clippy::too_many_arguments)]
fn check_within(
    ctx: &Ctx<'_>,
    symbols: &SymbolTable<'_>,
    node: NodeId,
    facet: &ReferenceFacet,
    within: &str,
    values: &[&str],
    siblings: &[ReferenceDescriptor],
    label: &dyn Fn(&str) -> String,
    want: &str,
    out: &mut Findings,
) {
    let tree = ctx.tree;
    let Some(desc) = siblings.iter().find(|d| d.attr == within) else {
        return;
    };
    // ADR-0039: resolving: the scope reference may be inherited.
    let Some(serde_json::Value::String(scope_raw)) = tree.attr(node, within) else {
        return;
    };
    if scope_raw.is_empty() {
        return;
    }
    let scope_declarer = declaring_node_for(tree, node, within);
    let scope_pkg = effective_package_of(tree, tree.top_level_of(scope_declarer));
    let RefMatch::Found(path) = symbols.lookup(scope_declarer, scope_raw, &desc.facet, scope_pkg)
    else {
        return;
    };
    let scope = path[path.len() - 1];
    let s = tree.node(scope);
    let of = format!("{}.{} \"{}\"", s.type_name, s.sub_type, s.name);
    // ADR-0039: resolving: the scope's effective children, inherited ones included.
    let children: Vec<NodeId> = tree.children(scope).iter().copied().collect();
    let declared: Vec<String> = children
        .iter()
        .map(|&c| tree.node(c))
        .filter(|c| facet.target_types.contains(&c.type_name))
        .map(|c| format!("\"{}\"", c.name))
        .collect();
    let code = |default: &'static str| facet.error_code.as_deref().unwrap_or(default).to_string();
    for &value in values.iter().filter(|v| !v.is_empty()) {
        let named: Vec<NodeId> = children
            .iter()
            .copied()
            .filter(|&c| tree.node(c).name == value)
            .collect();
        let typed = named
            .iter()
            .copied()
            .find(|&c| facet.target_types.contains(&tree.node(c).type_name));
        if let Some(t) = typed
            && facet
                .target_sub_types
                .as_ref()
                .is_none_or(|subs| subs.contains(&tree.node(t).sub_type))
        {
            continue;
        }
        if let Some(w) = typed.or(named.first().copied()) {
            let w = tree.node(w);
            out.errors.push(facet_error(
                tree,
                node,
                &code(ERR_REF_WRONG_KIND),
                format!(
                    "{} names {}.{} \"{}\" of {of}, not {want}.",
                    label(value),
                    w.type_name,
                    w.sub_type,
                    w.name
                ),
            ));
            continue;
        }
        let listed = if declared.is_empty() {
            "it declares none".to_string()
        } else {
            format!("it declares {}", declared.join(", "))
        };
        out.errors.push(facet_error(
            tree,
            node,
            &code(ERR_REF_UNRESOLVED),
            format!(
                "{} is not {want} of {of} (@{within}): {listed}.",
                label(value)
            ),
        ));
    }
}

/// The reference descriptors of `def`: those a provider attached in code, then one for
/// every attribute of the type (and every common attribute) whose schema carries the
/// reference facet.
fn descriptors_of(def: &TypeDefinition, registry: &TypeRegistry) -> Vec<ReferenceDescriptor> {
    let mut out = def.references.clone();
    let mut seen: Vec<&str> = Vec::new();
    for attr in def.attributes.iter().chain(registry.common_attrs()) {
        if seen.contains(&attr.name.as_str()) {
            continue;
        }
        seen.push(&attr.name);
        if let Some(facet) = &attr.reference {
            out.push(ReferenceDescriptor {
                attr: attr.name.clone(),
                facet: facet.clone(),
            });
        }
    }
    out
}

/// Run every registered reference descriptor and facet over the tree.
pub fn registered_validation(ctx: &Ctx<'_>, out: &mut Findings) {
    let tree = ctx.tree;
    let symbols = SymbolTable::build(tree, ctx.root);
    let mut defs: HashMap<(&str, &str), Option<Vec<ReferenceDescriptor>>> = HashMap::new();
    for id in preorder(tree, ctx.root) {
        let n = tree.node(id);
        let descriptors = defs
            .entry((n.type_name.as_str(), n.sub_type.as_str()))
            .or_insert_with(|| {
                ctx.registry
                    .find(&n.type_name, &n.sub_type)
                    .map(|def| descriptors_of(def, ctx.registry))
            });
        if let Some(descs) = descriptors {
            for desc in descs.iter() {
                check_reference(ctx, &symbols, id, desc, descs, out);
            }
        }
    }
}

#[cfg(test)]
#[path = "refs_tests.rs"]
mod tests;
