//! What a `@renamedFrom` entry (ADR-0076) means for the things MetaObjects cannot rename.
//!
//! `meta migrate` renames the relational names. Everything else an old name reaches outside
//! the repo keeps it: a topic, a key inside stored JSON, a permission somebody was granted.
//! `cargo meta verify` says so, from the model alone, and never fails a build.
//!
//! A port of the TypeScript reference (`cli/src/lib/renames-check.ts`): the codes, paths and
//! message text are the contract, held by `fixtures/renamed-from-check-conformance/`.

use crate::config::RulesSettings;
use crate::naming::{
    NamingCtx, is_rdb_source, package_of_resolution_key, resolve_column_name,
    resolve_flattened_column_name, source_is_writable, source_role, strip_package,
};
use crate::node::{NodeId, Tree};
use crate::parser::{TYPE_FIELD, TYPE_OBJECT};
use crate::rules_check::{
    Diagnostic, Severity, claimed_transitions, command_entities, derived_permission_name,
    derives_command, needs_permission_name, operations,
};
use crate::rules_names::{command_permission, operation_permission};
use crate::validate::Env;
use crate::validate::renamed_from::{
    RENAMED_FROM_KEY_NAME, old_names_of, present_full_name, present_name_path, renamed_from_entries,
};
use crate::validate::rules::{entity_transitions, str_attr};
use crate::validate::util::ObjectIndex;

pub const WARN_RENAMED_FROM_NOT_APPLIED: &str = "WARN_RENAMED_FROM_NOT_APPLIED";
pub const WARN_RENAMED_FROM_STORED_JSON: &str = "WARN_RENAMED_FROM_STORED_JSON";
pub const WARN_RENAMED_FROM_PERMISSION: &str = "WARN_RENAMED_FROM_PERMISSION";

const TYPE_ORIGIN: &str = "origin";
const TYPE_SOURCE: &str = "source";
const SUBTYPE_DOCUMENT: &str = "document";
const SUBTYPE_SEARCH: &str = "search";
const ROLE_PRIMARY: &str = "primary";
const ATTR_COLUMN: &str = "column";
const ATTR_TABLE: &str = "table";
const ATTR_VIEW: &str = "view";
const ATTR_OBJECT_REF: &str = "objectRef";
const ATTR_STORAGE: &str = "storage";
const STORAGE_FLATTENED: &str = "flattened";

/// The keys `meta migrate` renames, as (type, attribute) of a relational item.
const MIGRATED_KEYS: [(&str, &str); 3] = [
    (TYPE_FIELD, ATTR_COLUMN),
    (TYPE_SOURCE, ATTR_TABLE),
    (TYPE_SOURCE, ATTR_VIEW),
];

/// Stands for each of list, get, create, update and delete: one message for the five names.
const EVERY_VERB: &str = "<verb>";

/// What the check reads besides the model.
pub struct RenamesCheckOptions<'a> {
    pub rules: &'a RulesSettings,
    /// `api.guard` is `required`.
    pub guard_required: bool,
    pub naming: NamingCtx<'a>,
}

struct Check<'a> {
    tree: &'a Tree,
    root: NodeId,
    objects: &'a ObjectIndex,
    options: &'a RenamesCheckOptions<'a>,
    found: Vec<Diagnostic>,
}

/// Every advisory for the model's `@renamedFrom` entries, in model order within each code.
pub fn check_renames(
    tree: &Tree,
    root: NodeId,
    objects: &ObjectIndex,
    options: &RenamesCheckOptions<'_>,
) -> Vec<Diagnostic> {
    let mut check = Check {
        tree,
        root,
        objects,
        options,
        found: Vec::new(),
    };
    check.not_applied(root);
    check.stored_json();
    check.moved_permissions();
    check.found
}

/// `"a"`, or `"a" or "b"`: the old names of one entry, each written once.
fn either_of<S: AsRef<str>>(names: &[S]) -> String {
    let mut once: Vec<&str> = Vec::new();
    for name in names.iter().map(AsRef::as_ref) {
        if !once.contains(&name) {
            once.push(name);
        }
    }
    let quoted: Vec<String> = once.iter().map(|n| format!("\"{n}\"")).collect();
    quoted.join(" or ")
}

/// The names an item was known by before its rename, or its present one when it was not
/// renamed.
fn before(former: Vec<String>, present: &str) -> Vec<String> {
    if former.is_empty() {
        vec![present.to_string()]
    } else {
        former
    }
}

impl Check<'_> {
    fn warn(&mut self, code: &'static str, path: String, message: String) {
        self.found.push(Diagnostic {
            severity: Severity::Warn,
            code,
            path,
            message,
        });
    }

    /// A node's address: its own when it has a name, else its owner's (a source is often
    /// unnamed).
    fn address_of(&self, node: NodeId) -> String {
        let n = self.tree.node(node);
        let named = match n.parent {
            Some(parent) if n.name.is_empty() => parent,
            _ => node,
        };
        present_name_path(self.tree, named).join(".")
    }

    fn former_simple_names(&self, node: NodeId) -> Vec<String> {
        // An entry that differs only in its owner leaves the item's own name as it was.
        old_names_of(self.tree, node, RENAMED_FROM_KEY_NAME)
            .into_iter()
            .filter_map(|mut n| n.pop())
            .filter(|n| *n != self.tree.node(node).name)
            .collect()
    }

    // -- a marked attribute whose store no tool here changes

    fn not_applied(&mut self, node: NodeId) {
        let tree = self.tree;
        let n = tree.node(node);
        for entry in renamed_from_entries(tree, node) {
            let key = entry.key.as_str();
            if key == RENAMED_FROM_KEY_NAME || MIGRATED_KEYS.contains(&(n.type_name.as_str(), key))
            {
                continue;
            }
            let old: Vec<String> = entry.old_names.iter().map(|o| o.join(".")).collect();
            let now = present_full_name(tree, node, key, &self.options.naming)
                .map(|p| format!(" to \"{}\"", p.join(".")))
                .unwrap_or_default();
            let kind = format!("{}.{}", n.type_name, n.sub_type);
            let article = if kind.starts_with(['a', 'e', 'i', 'o', 'u']) {
                "an"
            } else {
                "a"
            };
            let address = self.address_of(node);
            let message = format!(
                "{address} @{key} was renamed from {}{now}. MetaObjects has no tool that renames \
                 {article} {kind} @{key}. Nothing was changed.",
                either_of(&old),
            );
            self.warn(WARN_RENAMED_FROM_NOT_APPLIED, address, message);
        }
        // ADR-0039: own — an entry belongs to the node that declares it, and each is visited
        // once.
        for &child in tree.own_children(node).iter() {
            self.not_applied(child);
        }
    }

    // -- stored JSON and documents, keyed by field name

    /// The value object a field holds, or `None` for a field that holds a plain value.
    fn held_object(&self, field: NodeId) -> Option<NodeId> {
        self.objects
            .ref_target(self.tree, field, ATTR_OBJECT_REF)
            .filter(|&t| self.tree.node(t).type_name == TYPE_OBJECT)
    }

    fn children_of_type(&self, node: NodeId, type_name: &str) -> Vec<NodeId> {
        // ADR-0039: resolving — an inherited field or source counts too.
        self.tree
            .children(node)
            .iter()
            .copied()
            .filter(|&c| self.tree.node(c).type_name == type_name)
            .collect()
    }

    /// `schema.table` of the one table an object is written to, or `None` when it has none.
    fn table_of(&self, sources: &[NodeId]) -> Option<String> {
        let source = sources.iter().copied().find(|&s| {
            source_is_writable(self.tree, s) && source_role(self.tree, s) == ROLE_PRIMARY
        })?;
        present_full_name(self.tree, source, ATTR_TABLE, &self.options.naming).map(|p| p.join("."))
    }

    /// Record `place` against every renamed field reached through `object`.
    fn keys_in(
        &self,
        object: NodeId,
        place: &str,
        seen: &mut Vec<NodeId>,
        places: &mut Vec<(NodeId, Vec<String>)>,
    ) {
        if seen.contains(&object) {
            return;
        }
        seen.push(object);
        for field in self.children_of_type(object, TYPE_FIELD) {
            if !self.former_simple_names(field).is_empty() {
                match places.iter_mut().find(|(f, _)| *f == field) {
                    Some((_, at)) if at.iter().any(|p| p == place) => {}
                    Some((_, at)) => at.push(place.to_string()),
                    None => places.push((field, vec![place.to_string()])),
                }
            }
            if let Some(held) = self.held_object(field) {
                self.keys_in(held, place, seen, places);
            }
        }
    }

    fn stored_json(&mut self) {
        let tree = self.tree;
        let naming = &self.options.naming;
        // The renamed fields in the order they are met, each with every place that stores it.
        let mut places: Vec<(NodeId, Vec<String>)> = Vec::new();
        for object in self.children_of_type(self.root, TYPE_OBJECT) {
            if tree.node(object).is_abstract {
                continue;
            }
            let sources = self.children_of_type(object, TYPE_SOURCE);
            for &s in &sources {
                let sub = tree.node(s).sub_type.as_str();
                if sub == SUBTYPE_DOCUMENT || sub == SUBTYPE_SEARCH {
                    let place = format!("{} (source.{sub})", tree.resolution_key(object));
                    self.keys_in(object, &place, &mut Vec::new(), &mut places);
                }
            }
            let Some(table) = self.table_of(&sources) else {
                continue;
            };
            for field in self.children_of_type(object, TYPE_FIELD) {
                let Some(held) = self.held_object(field) else {
                    continue;
                };
                // A field an `origin` fills is read, never stored.
                if !self.children_of_type(field, TYPE_ORIGIN).is_empty() {
                    continue;
                }
                // ADR-0039: resolving — @storage may be inherited through `extends`.
                if str_attr(tree, field, ATTR_STORAGE) != Some(STORAGE_FLATTENED) {
                    if let Ok(column) = resolve_column_name(tree, field, naming) {
                        let place = format!("{table}.{column}");
                        self.keys_in(held, &place, &mut Vec::new(), &mut places);
                    }
                    continue;
                }
                // Each member of a flattened object is a column of its own, which
                // `meta migrate` renames; only a member holding an object is stored as JSON.
                for member in self.children_of_type(held, TYPE_FIELD) {
                    let Some(inner) = self.held_object(member) else {
                        continue;
                    };
                    if let Ok(column) = resolve_flattened_column_name(tree, field, member, naming) {
                        let place = format!("{table}.{column}");
                        self.keys_in(inner, &place, &mut Vec::new(), &mut places);
                    }
                }
            }
        }

        for (field, at) in places {
            let address = self.address_of(field);
            let message = format!(
                "{address} was renamed from {} to \"{}\". What is already stored keeps the old \
                 key, in: {}. MetaObjects does not rewrite stored data; rewrite those keys \
                 yourself.",
                either_of(&self.former_simple_names(field)),
                tree.node(field).name,
                at.join(", "),
            );
            self.warn(WARN_RENAMED_FROM_STORED_JSON, address, message);
        }
    }

    // -- permission names built from the names in the model

    /// The permission names `owner` (a root-level item) gave before, for the paths under it.
    fn former_permissions(
        &self,
        owner: NodeId,
        paths: impl Fn(&str) -> Vec<String>,
        now: &str,
    ) -> Vec<String> {
        let owners = old_names_of(self.tree, owner, RENAMED_FROM_KEY_NAME)
            .into_iter()
            .filter_map(|n| n.into_iter().next())
            .collect();
        let present = present_name_path(self.tree, owner);
        let mut names: Vec<String> = Vec::new();
        for fqn in before(owners, &present[0]) {
            let pkg = package_of_resolution_key(&fqn);
            for path in paths(strip_package(&fqn)) {
                let name = if pkg.is_empty() {
                    path
                } else {
                    format!("{pkg}.{path}")
                };
                if name != now && !names.contains(&name) {
                    names.push(name);
                }
            }
        }
        names
    }

    fn moved(&mut self, path: String, now: &str, former: &[String], keep: &str) {
        if former.is_empty() {
            return;
        }
        let message = format!(
            "{path} now asks for permission \"{now}\", which was {} before the rename. Grant the \
             new name to everybody who holds the old one{keep}.",
            either_of(former),
        );
        self.warn(WARN_RENAMED_FROM_PERMISSION, path, message);
    }

    fn moved_permissions(&mut self) {
        const OR_DECLARE: &str = ", or keep the old one with @permission";
        let tree = self.tree;
        let env = Env {
            tree,
            objects: self.objects,
        };

        for op in operations(tree, self.root) {
            let (Some(now), Some(api)) = (operation_permission(tree, op), tree.node(op).parent)
            else {
                continue;
            };
            if !needs_permission_name(tree, op) {
                continue;
            }
            let names = before(self.former_simple_names(op), &tree.node(op).name);
            let former = self.former_permissions(api, |_| names.clone(), &now);
            self.moved(self.address_of(op), &now, &former, OR_DECLARE);
        }

        let claimed = claimed_transitions(&env, self.root);
        for entity in command_entities(tree, self.root) {
            for t in entity_transitions(tree, entity) {
                if !derives_command(tree, &claimed, self.options.rules, entity, t)
                    || !needs_permission_name(tree, t)
                {
                    continue;
                }
                let Some(now) = command_permission(tree, entity, t) else {
                    continue;
                };
                let names = before(self.former_simple_names(t), &tree.node(t).name);
                let paths = |owner: &str| names.iter().map(|n| format!("{owner}.{n}")).collect();
                let former = self.former_permissions(entity, paths, &now);
                // Named by the concrete entity: a transition on a shared base gives each of
                // them its own.
                let mut path = vec![tree.resolution_key(entity)];
                path.extend(present_name_path(tree, t).into_iter().skip(1));
                self.moved(path.join("."), &now, &former, OR_DECLARE);
            }
        }

        if !self.options.guard_required {
            return;
        }
        for object in self.children_of_type(self.root, TYPE_OBJECT) {
            let n = tree.node(object);
            // ADR-0039: resolving — an inherited source makes the object relational too.
            if n.is_abstract
                || !tree
                    .children(object)
                    .iter()
                    .any(|&c| is_rdb_source(tree, c))
            {
                continue;
            }
            let verbs = |name: &str| vec![format!("{name}.{EVERY_VERB}")];
            let now = derived_permission_name(tree, object, &format!("{}.{EVERY_VERB}", n.name));
            let former = self.former_permissions(object, verbs, &now);
            self.moved(tree.resolution_key(object), &now, &former, "");
        }
    }
}
