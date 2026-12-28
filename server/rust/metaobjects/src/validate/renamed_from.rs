//! `@renamedFrom` (ADR-0076): reading the map, and the five load-time checks on it.
//! Mirrors TypeScript `core/renames/renamed-from.ts`, message for message.
//!
//! An old name is one string of dot-joined parts; several are separated by commas. A part
//! that holds a dot or a comma is written in double quotes, with `""` for a double quote.
//!
//! Whether an old column or table is still in a database is NOT a loader question: a
//! migration decides it. The loader checks only what the model alone can answer.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde_json::Value;

use crate::errors::{ERR_BAD_ATTR_VALUE, ERR_RENAMED_FROM_IN_USE, ERR_RENAMED_FROM_OTHER_OWNER};
use crate::naming::{
    NamingCtx, is_rdb_source, resolve_column_name, source_effective_kind, source_physical_name,
    source_role, strip_package,
};
use crate::node::{NodeId, PACKAGE_SEP, Tree};
use crate::registry::{NameFacet, TypeRegistry};
use crate::validate::structure::preorder;
use crate::validate::util::error_at;
use crate::validate::{Ctx, Findings};

/// A map from a kind of name to its old value or values. Legal on every node.
pub const ATTR_RENAMED_FROM: &str = "renamedFrom";
/// The key for the item's own name. Every other key is an attribute whose definition
/// declares `names`.
pub const RENAMED_FROM_KEY_NAME: &str = "name";
/// The schema an old table or column name is written with when the model declares none.
pub const RENAMED_FROM_DEFAULT_SCHEMA: &str = "public";

const TYPE_FIELD: &str = "field";
const TYPE_METADATA: &str = "metadata";
const TYPE_SOURCE: &str = "source";
const ATTR_COLUMN: &str = "column";
const ATTR_SCHEMA: &str = "schema";
const ATTR_TABLE: &str = "table";
const ATTR_VIEW: &str = "view";
const SOURCE_KIND_TABLE: &str = "table";
const SOURCE_KIND_VIEW: &str = "view";
const SOURCE_ROLE_PRIMARY: &str = "primary";

/// The parts of one old name, unquoted: `public.customers.email` is three.
pub type OldName = Vec<String>;

/// One key of a `@renamedFrom` map with every old name its value lists.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenamedFromEntry {
    pub key: String,
    pub old_names: Vec<OldName>,
}

/// Whitespace as the reference's `String.prototype.trim` sees it.
fn is_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

fn trim(s: &str) -> &str {
    s.trim_matches(is_space)
}

/// The old names one value lists, or `None` when the text is not a list of dotted names
/// (an empty part, an unclosed quote, text beside a quoted part).
pub fn parse_old_names(text: &str) -> Option<Vec<OldName>> {
    fn end_part(current: &mut String, quoted: &mut bool, parts: &mut OldName) -> bool {
        let text = std::mem::take(current);
        let part = if std::mem::take(quoted) {
            text.as_str()
        } else {
            trim(&text)
        };
        if part.is_empty() {
            return false;
        }
        parts.push(part.to_string());
        true
    }

    let mut names = Vec::new();
    let mut parts = OldName::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut in_quotes = false;
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if in_quotes {
            // A doubled quote is one quote; a single one closes the part.
            if ch != '"' || chars.next_if_eq(&'"').is_some() {
                current.push(ch);
            } else {
                in_quotes = false;
            }
        } else if ch == '"' {
            if quoted || !trim(&current).is_empty() {
                return None;
            }
            current.clear();
            quoted = true;
            in_quotes = true;
        } else if ch == '.' || ch == ',' {
            if !end_part(&mut current, &mut quoted, &mut parts) {
                return None;
            }
            if ch == ',' {
                names.push(std::mem::take(&mut parts));
            }
        } else if !quoted {
            current.push(ch);
        } else if !is_space(ch) {
            return None;
        }
    }
    if in_quotes || !end_part(&mut current, &mut quoted, &mut parts) {
        return None;
    }
    names.push(parts);
    Some(names)
}

/// An old name as it is written: a part holding a dot, a comma, a quote or outer space is
/// quoted.
pub fn format_old_name<S: AsRef<str>>(parts: &[S]) -> String {
    parts
        .iter()
        .map(|p| {
            let p = p.as_ref();
            if p.contains(['.', ',', '"']) || trim(p) != p {
                format!("\"{}\"", p.replace('"', "\"\""))
            } else {
                p.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join(".")
}

/// The `@renamedFrom` map written ON this node, its pairs in key order.
fn own_map(tree: &Tree, node: NodeId) -> Option<Vec<(&str, &Value)>> {
    // ADR-0039: own — a rename is a fact about the node that declares it. Read through
    // `extends`, one renamed base would claim its old name once for every child.
    let map = tree.own_attr(node, ATTR_RENAMED_FROM)?.value.as_object()?;
    let mut pairs: Vec<(&str, &Value)> = map.iter().map(|(k, v)| (k.as_str(), v)).collect();
    pairs.sort_by_key(|(k, _)| *k);
    Some(pairs)
}

/// The entries written ON this node, in key order. Keys whose value does not parse are
/// left out.
pub fn renamed_from_entries(tree: &Tree, node: NodeId) -> Vec<RenamedFromEntry> {
    own_map(tree, node)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(key, value)| {
            Some(RenamedFromEntry {
                key: key.to_string(),
                old_names: parse_old_names(value.as_str()?)?,
            })
        })
        .collect()
}

/// The old names a node lists under one key.
pub fn old_names_of(tree: &Tree, node: NodeId, key: &str) -> Vec<OldName> {
    renamed_from_entries(tree, node)
        .into_iter()
        .find(|e| e.key == key)
        .map(|e| e.old_names)
        .unwrap_or_default()
}

/// The node's parent, unless the node is written directly under the root (or is the root):
/// such a node's name carries its package.
fn owner_of(tree: &Tree, node: NodeId) -> Option<NodeId> {
    tree.node(node)
        .parent
        .filter(|&p| tree.node(p).type_name != TYPE_METADATA)
}

/// A node's present name in full, as parts: `["acme::crm::Customer", "email"]`.
pub fn present_name_path(tree: &Tree, node: NodeId) -> Vec<String> {
    match owner_of(tree, node) {
        None => vec![tree.resolution_key(node)],
        Some(parent) => {
            let mut path = present_name_path(tree, parent);
            path.push(tree.node(node).name.clone());
            path
        }
    }
}

/// The marked attributes a node may use as a key, with the form each declares.
pub fn name_keys(
    tree: &Tree,
    node: NodeId,
    registry: &TypeRegistry,
) -> BTreeMap<String, NameFacet> {
    let n = tree.node(node);
    let own_type = registry
        .find(&n.type_name, &n.sub_type)
        .map_or(&[][..], |d| d.attributes.as_slice());
    registry
        .common_attrs()
        .iter()
        .chain(own_type)
        .filter_map(|a| Some((a.name.clone(), a.names.clone()?)))
        .collect()
}

/// A resolving read of a non-empty string attribute.
fn string_attr<'t>(tree: &'t Tree, node: NodeId, name: &str) -> Option<&'t str> {
    // ADR-0039: resolving — the item's present value, wherever it is declared.
    tree.attr(node, name)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

fn schema_of(tree: &Tree, source: NodeId) -> String {
    string_attr(tree, source, ATTR_SCHEMA)
        .unwrap_or(RENAMED_FROM_DEFAULT_SCHEMA)
        .to_string()
}

/// The present value of a marked attribute in its full form, or `None` when the model alone
/// does not say (a column of a field on an abstract base: it depends on who extends it).
pub fn present_full_name(
    tree: &Tree,
    node: NodeId,
    key: &str,
    naming: &NamingCtx<'_>,
) -> Option<Vec<String>> {
    let n = tree.node(node);
    if n.type_name == TYPE_FIELD && key == ATTR_COLUMN {
        let parent = n.parent?;
        // ADR-0039: resolving — an inherited source is the object's source too.
        let source = tree
            .children(parent)
            .iter()
            .copied()
            .find(|&c| is_rdb_source(tree, c) && source_role(tree, c) == SOURCE_ROLE_PRIMARY)?;
        if tree.node(parent).is_abstract {
            return None;
        }
        return Some(vec![
            schema_of(tree, source),
            source_physical_name(tree, source, naming).ok()?,
            resolve_column_name(tree, node, naming).ok()?,
        ]);
    }
    if n.type_name == TYPE_SOURCE
        && is_rdb_source(tree, node)
        && (key == ATTR_TABLE || key == ATTR_VIEW)
    {
        let kind = source_effective_kind(tree, node);
        let physical_key = (kind == SOURCE_KIND_TABLE && key == ATTR_TABLE)
            || (kind == SOURCE_KIND_VIEW && key == ATTR_VIEW);
        let name = if physical_key {
            source_physical_name(tree, node, naming).ok()?
        } else {
            string_attr(tree, node, key)?.to_string()
        };
        return (!name.is_empty()).then(|| vec![schema_of(tree, node), name]);
    }
    let value = string_attr(tree, node, key)?;
    Some(
        parse_old_names(value)
            .and_then(|names| names.into_iter().next())
            .unwrap_or_else(|| vec![value.to_string()]),
    )
}

fn label(tree: &Tree, node: NodeId) -> String {
    let n = tree.node(node);
    let head = format!("{}.{}", n.type_name, n.sub_type);
    if !n.name.is_empty() {
        return format!("{head} '{}'", present_name_path(tree, node).join("."));
    }
    // A source is often written without a name: say whose it is.
    match owner_of(tree, node) {
        Some(owner) => format!("{head} of '{}'", present_name_path(tree, owner).join(".")),
        None => head,
    }
}

/// What a caller must write for the `name` key on this node: `pkg::Object.member`.
fn name_form(tree: &Tree, node: NodeId) -> String {
    let depth = present_name_path(tree, node).len();
    format!("pkg::Object{}", ".member".repeat(depth - 1))
}

/// The full name a partial one most likely means: the missing leading parts are the present
/// ones.
fn full_spelling(old: &[String], present: Option<&[String]>, size: usize) -> Option<String> {
    let present = present.filter(|p| p.len() == size && old.len() <= size)?;
    let mut parts: Vec<String> = present[..size - old.len()].to_vec();
    parts.extend_from_slice(old);
    if old.len() == size {
        // Every part is there, so what is missing is the first one's package.
        let first = &present[0];
        let package_end = first.rfind(PACKAGE_SEP)? + PACKAGE_SEP.len();
        parts[0] = format!("{}{}", &first[..package_end], old[0]);
    }
    Some(format_old_name(&parts))
}

/// Every full name an item has or had, as written text: its own names under each of its
/// owner's.
fn all_name_paths(tree: &Tree, node: NodeId) -> Vec<String> {
    let old: Vec<String> = old_names_of(tree, node, RENAMED_FROM_KEY_NAME)
        .into_iter()
        .filter_map(|mut n| n.pop())
        .collect();
    let Some(parent) = owner_of(tree, node) else {
        return std::iter::once(tree.resolution_key(node))
            .chain(old)
            .map(|n| format_old_name(&[n]))
            .collect();
    };
    let names: Vec<String> = std::iter::once(tree.node(node).name.clone())
        .chain(old)
        .map(|n| format_old_name(&[n]))
        .collect();
    all_name_paths(tree, parent)
        .iter()
        .flat_map(|p| names.iter().map(move |n| format!("{p}.{n}")))
        .collect()
}

/// An error code and the text that follows the node's label.
type Failure = (&'static str, String);

/// The first item that claims each old name, by the address of the claim.
type Claims = HashMap<String, NodeId>;

fn claim(
    tree: &Tree,
    node: NodeId,
    address: String,
    key: &str,
    written: &str,
    claims: &mut Claims,
) -> Option<Failure> {
    let first = *claims.entry(address).or_insert(node);
    (first != node).then(|| {
        (
            ERR_RENAMED_FROM_IN_USE,
            format!(
                "key '{key}' names '{written}', which {} claims too. One item had that name: keep one entry.",
                label(tree, first)
            ),
        )
    })
}

fn check_old_name(
    tree: &Tree,
    root: NodeId,
    node: NodeId,
    old: &[String],
    written: &str,
    claims: &mut Claims,
) -> Option<Failure> {
    let old_name = old.last()?;
    let mut owner = String::new();
    let type_name = &tree.node(node).type_name;
    let in_use = match owner_of(tree, node) {
        // ADR-0039: own — the root extends nothing; these are the declared top-level items.
        None => tree
            .own_children(root)
            .iter()
            .any(|&c| tree.node(c).type_name == *type_name && tree.resolution_key(c) == *old_name),
        Some(parent) => {
            if !all_name_paths(tree, parent).contains(&format_old_name(&old[..old.len() - 1])) {
                let mut same_owner = present_name_path(tree, parent);
                same_owner.push(old_name.clone());
                return Some((
                    ERR_RENAMED_FROM_OTHER_OWNER,
                    format!(
                        "key '{RENAMED_FROM_KEY_NAME}' names '{written}', a member of another item. A renamed member stays in its own object: write '{}'. Moving a member to another object is not a rename.",
                        format_old_name(&same_owner)
                    ),
                ));
            }
            owner = format_old_name(&present_name_path(tree, parent));
            // ADR-0039: resolving — an inherited member of that name is in use too.
            tree.children(parent)
                .iter()
                .any(|&c| tree.node(c).type_name == *type_name && tree.node(c).name == *old_name)
        }
    };
    if in_use {
        return Some((
            ERR_RENAMED_FROM_IN_USE,
            format!(
                "key '{RENAMED_FROM_KEY_NAME}' names '{written}', which is in use now. Remove it from the entry."
            ),
        ));
    }
    let address = format!("{RENAMED_FROM_KEY_NAME}\n{type_name}\n{owner}\n{old_name}");
    claim(tree, node, address, RENAMED_FROM_KEY_NAME, written, claims)
}

fn check_old_value(
    tree: &Tree,
    node: NodeId,
    key: &str,
    written: &str,
    present: Option<&[String]>,
    claims: &mut Claims,
) -> Option<Failure> {
    if present.is_some_and(|p| format_old_name(p) == written) {
        return Some((
            ERR_RENAMED_FROM_IN_USE,
            format!(
                "key '{key}' names '{written}', which is this item's present value. Remove it from the entry."
            ),
        ));
    }
    let address = format!("{key}\n{}\n{written}", tree.node(node).type_name);
    claim(tree, node, address, key, written, claims)
}

fn check_node(ctx: &Ctx<'_>, node: NodeId, claims: &mut Claims, out: &mut Findings) {
    let tree = ctx.tree;
    // A value that is not a map is the attribute-schema pass's error already.
    let Some(pairs) = own_map(tree, node) else {
        return;
    };
    let mut fail = |(code, message): Failure| {
        out.errors.push(error_at(
            tree,
            node,
            code,
            format!(
                "{} attribute '@{ATTR_RENAMED_FROM}' {message}",
                label(tree, node)
            ),
        ));
    };
    let bad = |message: String| (ERR_BAD_ATTR_VALUE, message);
    let n = tree.node(node);
    let marked = name_keys(tree, node, ctx.registry);
    let mut legal: Vec<&str> = Vec::new();
    if !n.name.is_empty() && n.type_name != TYPE_METADATA {
        legal.push(RENAMED_FROM_KEY_NAME);
    }
    legal.extend(marked.keys().map(String::as_str));

    for (key, value) in pairs {
        if !legal.contains(&key) {
            let list = if legal.is_empty() {
                "none".to_string()
            } else {
                legal.join(", ")
            };
            fail(bad(format!(
                "has the key '{key}', which is not a name of this item. Legal keys: {list}."
            )));
            continue;
        }
        let Some(value) = value.as_str().filter(|v| !trim(v).is_empty()) else {
            fail(bad(format!(
                "key '{key}' must be one non-empty string. Write several old names in that string, separated by commas."
            )));
            continue;
        };
        let is_name = key == RENAMED_FROM_KEY_NAME;
        let present = if is_name {
            Some(present_name_path(tree, node))
        } else {
            present_full_name(tree, node, key, &ctx.naming)
        };
        let form = match marked.get(key) {
            Some(facet) if !is_name => facet.form.clone(),
            _ => name_form(tree, node),
        };
        let size = form.split('.').count();
        let Some(old_names) = parse_old_names(value) else {
            fail(bad(format!(
                "key '{key}' cannot be read: '{value}'. Write each old name as {form}, separated by commas, with a part that holds a dot or a comma in double quotes."
            )));
            continue;
        };
        for old in &old_names {
            let written = format_old_name(old);
            let needs_package = is_name
                && present.as_ref().is_some_and(|p| p[0].contains(PACKAGE_SEP))
                && !old[0].contains(PACKAGE_SEP);
            if old.len() != size || needs_package {
                let hint = full_spelling(old, present.as_deref(), size)
                    .map(|full| format!(" Write '{full}'."))
                    .unwrap_or_default();
                fail(bad(format!(
                    "key '{key}' must be a full old name, {form}, but is '{written}'.{hint}"
                )));
                continue;
            }
            let failure = if is_name {
                check_old_name(tree, ctx.root, node, old, &written, claims)
            } else {
                check_old_value(tree, node, key, &written, present.as_deref(), claims)
            };
            if let Some(f) = failure {
                fail(f);
            }
        }
    }
}

/// The five checks (ADR-0076), run over every node on the map as written there.
pub fn validate_renamed_from(ctx: &Ctx<'_>, out: &mut Findings) {
    let mut claims = Claims::new();
    for node in preorder(ctx.tree, ctx.root) {
        check_node(ctx, node, &mut claims, out);
    }
}

// ---------------------------------------------------------------------------
// What an old name is called now, for any error that quotes one.
// ---------------------------------------------------------------------------

/// The names in use and the old ones, each old one with what it is called now.
#[derive(Default)]
struct FormerNames {
    /// Old full name, or old name without its package, to the present full name.
    paths: HashMap<String, String>,
    /// A member's old name alone, with the owner's present short name.
    members: Vec<FormerMember>,
    in_use: HashSet<String>,
}

struct FormerMember {
    owner: String,
    old_name: String,
    now: String,
}

fn without_package(full_name: &str) -> String {
    let (head, rest) = full_name.split_at(full_name.find('.').unwrap_or(full_name.len()));
    format!("{}{rest}", strip_package(head))
}

/// The old names of a node itself: the last part of each `name` entry.
fn old_own_names(tree: &Tree, node: NodeId) -> Vec<String> {
    old_names_of(tree, node, RENAMED_FROM_KEY_NAME)
        .into_iter()
        .filter_map(|mut n| n.pop())
        .collect()
}

impl FormerNames {
    /// `names` holds every full name the node has or had, the present one first.
    fn visit(&mut self, tree: &Tree, node: NodeId, names: &[String]) {
        let now = &names[0];
        self.in_use.insert(now.clone());
        self.in_use.insert(without_package(now));
        for old in &names[1..] {
            for key in [old.clone(), without_package(old)] {
                self.paths.entry(key).or_insert_with(|| now.clone());
            }
        }
        // Resolving: a reference may name an inherited member under any object that has it.
        let children: Vec<NodeId> = tree
            .children(node)
            .iter()
            .copied()
            .filter(|&c| !tree.node(c).name.is_empty())
            .collect();
        let present: HashSet<&str> = children
            .iter()
            .map(|&c| tree.node(c).name.as_str())
            .collect();
        for &child in &children {
            let name = tree.node(child).name.as_str();
            let own = old_own_names(tree, child);
            for old_name in &own {
                if !present.contains(old_name.as_str()) {
                    self.members.push(FormerMember {
                        owner: tree.node(node).name.clone(),
                        old_name: old_name.clone(),
                        now: format!("{now}.{name}"),
                    });
                }
            }
            let child_names: Vec<String> = names
                .iter()
                .flat_map(|p| {
                    std::iter::once(name)
                        .chain(own.iter().map(String::as_str))
                        .map(move |n| format!("{p}.{n}"))
                })
                .collect();
            self.visit(tree, child, &child_names);
        }
    }

    /// The renamed item a quoted reference names: itself, or the nearest owner on its path.
    fn renamed_to<'a>(&'a self, reference: &'a str) -> Option<(&'a str, &'a str)> {
        let mut path = reference;
        loop {
            // A name that exists is not an old one, whatever an item elsewhere was called.
            if self.in_use.contains(path) {
                return None;
            }
            if let Some(now) = self.paths.get(path) {
                return Some((path, now));
            }
            path = &path[..path.rfind('.')?];
        }
    }
}

fn is_reference_char(c: u8) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, b'_' | b'$' | b'-')
}

/// The end of the dotted or `::`-joined name starting at `from`, if one starts there.
fn name_end(bytes: &[u8], from: usize) -> Option<usize> {
    let word = |mut i: usize| {
        let start = i;
        while i < bytes.len() && is_reference_char(bytes[i]) {
            i += 1;
        }
        (i > start).then_some(i)
    };
    let mut end = word(from)?;
    loop {
        let after = if bytes[end..].starts_with(PACKAGE_SEP.as_bytes()) {
            end + PACKAGE_SEP.len()
        } else if bytes[end..].starts_with(b".") {
            end + 1
        } else {
            return Some(end);
        };
        match word(after) {
            Some(next) => end = next,
            None => return Some(end),
        }
    }
}

/// The quoted references of a message (`"Customer"`, `'acme::Customer.email'`,
/// `"..::x::Y"`): each with whether it is written relative to a package.
fn quoted_references(message: &str) -> Vec<(bool, &str)> {
    let bytes = message.as_bytes();
    let mut found = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let quote = bytes[i];
        i += 1;
        if quote != b'\'' && quote != b'"' {
            continue;
        }
        let mut start = i;
        loop {
            if bytes[start..].starts_with(b"..::") {
                start += 4;
            } else if bytes[start..].starts_with(PACKAGE_SEP.as_bytes()) {
                start += PACKAGE_SEP.len();
            } else {
                break;
            }
        }
        if let Some(end) = name_end(bytes, start)
            && bytes.get(end) == Some(&quote)
        {
            found.push((start > i, &message[start..end]));
            i = end + 1;
        }
    }
    found
}

/// Gives the sentence to put after a message that quotes a former name. One rule for every
/// check that reports a name it cannot find, so no check has to know about renames.
pub struct FormerNameHints(FormerNames);

/// The former names of a loaded model.
pub fn former_name_hints(tree: &Tree, root: NodeId) -> FormerNameHints {
    let mut former = FormerNames::default();
    for &node in tree.children(root).iter() {
        if tree.node(node).name.is_empty() {
            continue;
        }
        let mut names = vec![tree.resolution_key(node)];
        names.extend(
            old_names_of(tree, node, RENAMED_FROM_KEY_NAME)
                .into_iter()
                .filter_map(|n| n.into_iter().next()),
        );
        former.visit(tree, node, &names);
    }
    FormerNameHints(former)
}

impl FormerNameHints {
    /// The sentence for `message`, or "" when it quotes no former name. A member's old name
    /// written alone counts only when the message also names its owner. A message about
    /// `@renamedFrom` itself gets nothing.
    pub fn hint(&self, message: &str) -> String {
        let former = &self.0;
        if former.paths.is_empty() || message.contains(&format!("@{ATTR_RENAMED_FROM}")) {
            return String::new();
        }
        let words: HashSet<&str> = message
            .split(|c: char| !c.is_ascii() || !is_reference_char(c as u8))
            .collect();
        let mut found: Vec<(String, String)> = Vec::new();
        let mut add = |old: &str, now: &str| {
            if !found.iter().any(|(o, _)| o == old) {
                found.push((old.to_string(), now.to_string()));
            }
        };
        for (relative, name) in quoted_references(message) {
            // A relative reference has no full name of its own: look it up without its package.
            let reference = if relative {
                without_package(name)
            } else {
                name.to_string()
            };
            if let Some((old, now)) = former.renamed_to(&reference) {
                add(old, now);
            } else if !reference.contains('.')
                && !reference.contains(PACKAGE_SEP)
                && let Some(member) = former
                    .members
                    .iter()
                    .find(|m| m.old_name == reference && words.contains(m.owner.as_str()))
            {
                add(&reference, &member.now);
            }
        }
        if found.is_empty() {
            return String::new();
        }
        let mut out = String::new();
        if !message.ends_with(['.', '!', '?']) {
            out.push('.');
        }
        for (old, now) in found {
            out.push_str(&format!(
                " '{old}' is an old name: it was renamed to '{now}'."
            ));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(list: &[&[&str]]) -> Option<Vec<OldName>> {
        Some(
            list.iter()
                .map(|n| n.iter().map(|p| p.to_string()).collect())
                .collect(),
        )
    }

    #[test]
    fn splits_names_at_commas_and_parts_at_dots_dropping_space_round_a_comma() {
        assert_eq!(
            parse_old_names("public.customers.email ,  crm.clients.mail"),
            names(&[
                &["public", "customers", "email"],
                &["crm", "clients", "mail"]
            ])
        );
    }

    #[test]
    fn a_quoted_part_keeps_its_dots_commas_spaces_and_doubled_quotes() {
        assert_eq!(
            parse_old_names(r#"public."a.b, c"."say ""hi""""#),
            names(&[&["public", "a.b, c", r#"say "hi""#]])
        );
    }

    #[test]
    fn refuses_text_that_is_not_a_list_of_dotted_names() {
        for bad in [
            "",
            " ",
            "a,",
            ",a",
            "a..b",
            ".a",
            r#"a."b"#,
            r#"a."b"c"#,
            r#"a.b"c""#,
            r#""""#,
        ] {
            assert_eq!(parse_old_names(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn format_old_name_writes_what_parse_old_names_reads_back() {
        for parts in [["public", "customers"], ["a.b", "c,d"], [r#"q"q"#, " x "]] {
            assert_eq!(parse_old_names(&format_old_name(&parts)), names(&[&parts]));
        }
    }
}
