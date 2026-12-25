//! ERR_PROMPT_PAYLOAD_CREDENTIAL: a `template.prompt`'s payload may not reach a credential field.
//!
//! A port of the TypeScript reference (`loader/prompt-payload-credential.ts`). A prompt sends its
//! payload to an LLM, so a credential anywhere in the payload is a credential sent out. The reach
//! is typed links only, never a name or the prompt text:
//!
//! - the payload's effective fields (inherited ones too);
//! - the objects a `field.object` / `field.map` holds, at any depth;
//! - the field a value is COPIED from: `origin.passthrough @from`, `origin.first @of`, and
//!   `origin.aggregate` `min` / `max` / `collect` (and `sum` of a currency). A whole object is
//!   copied member by member, by name.
//!
//! `origin.computed` and `origin.function` are not followed: `isNotNull(passwordHash)` is a fact
//! about a secret, not the secret. Nor is an `avg`, a `count` or another `sum`.

use std::collections::HashSet;

use serde_json::Value;

use super::util::{ObjectIndex, field_named};
use crate::credential_rules::{is_credential, is_secret};
use crate::loader::split_child_tail;
use crate::node::{NodeId, Tree};

const TYPE_FIELD: &str = "field";
const TYPE_ORIGIN: &str = "origin";
const OBJECT_SUBTYPE_VALUE: &str = "value";
const FIELD_SUBTYPE_OBJECT: &str = "object";
const FIELD_SUBTYPE_MAP: &str = "map";
const FIELD_SUBTYPE_CURRENCY: &str = "currency";
const ORIGIN_PASSTHROUGH: &str = "passthrough";
const ORIGIN_FIRST: &str = "first";
const ORIGIN_AGGREGATE: &str = "aggregate";
const ATTR_OBJECT_REF: &str = "objectRef";
const ATTR_FROM: &str = "from";
const ATTR_OF: &str = "of";
const ATTR_AGG: &str = "agg";
const AGG_MIN: &str = "min";
const AGG_MAX: &str = "max";
const AGG_SUM: &str = "sum";
const AGG_COLLECT: &str = "collect";

/// A field as one object has it; `embedding` when it is a member of a flattened value object.
#[derive(Clone, Copy)]
struct FieldOn {
    owner: NodeId,
    field: NodeId,
    embedding: Option<NodeId>,
}

/// A credential a payload reaches: the payload path that carries it, and the `Object.field` it is.
pub struct ReachedCredential {
    pub path: String,
    pub credential: String,
}

/// The credentials `payload` reaches, in declaration order, each payload path once.
pub fn credentials_reached_by(
    tree: &Tree,
    index: &ObjectIndex,
    payload: NodeId,
) -> Vec<ReachedCredential> {
    let mut walk = Walk {
        tree,
        index,
        reached: Vec::new(),
        seen: HashSet::new(),
    };
    walk.object(payload, None, "");
    walk.reached
}

struct Walk<'a> {
    tree: &'a Tree,
    index: &'a ObjectIndex,
    reached: Vec<ReachedCredential>,
    seen: HashSet<(NodeId, Option<NodeId>)>,
}

impl Walk<'_> {
    /// Walk `owner`'s fields; `copied` is the object its members are copied from by name, when
    /// there is one.
    fn object(&mut self, owner: NodeId, copied: Option<NodeId>, prefix: &str) {
        if !self.seen.insert((owner, copied)) {
            return;
        }
        for field in self.children_of(owner, TYPE_FIELD) {
            let name = &self.tree.node(field).name;
            let path = format!("{prefix}{name}");
            let mut starts = vec![FieldOn {
                owner,
                field,
                embedding: None,
            }];
            if let Some(from) = copied {
                starts.extend(field_named(self.tree, from, name).map(|field| FieldOn {
                    owner: from,
                    field,
                    embedding: None,
                }));
            }
            let sources = self.value_sources(starts);
            if let Some(credential) = sources.iter().find_map(|&s| self.credential_name(s)) {
                if !self.reached.iter().any(|r| r.path == path) {
                    self.reached.push(ReachedCredential { path, credential });
                }
                continue;
            }
            let Some(nested) = self.held_object(field) else {
                continue;
            };
            let prefix = format!("{path}.");
            self.object(nested, None, &prefix);
            for source in sources {
                let held = self.held_object(source.field);
                let objects = held.into_iter().chain(self.collected_objects(source.field));
                for object in objects.filter(|&o| o != nested).collect::<Vec<_>>() {
                    self.object(nested, Some(object), &prefix);
                }
            }
        }
    }

    /// `Object.field` when the field is a credential where it sits.
    fn credential_name(&self, at: FieldOn) -> Option<String> {
        let owner = self.tree.node(at.owner);
        let name = |f: NodeId| format!("{}.{}", owner.name, self.tree.node(f).name);
        // A flattened value object's members are columns of the owning row, so its mark covers them.
        if let Some(e) = at.embedding.filter(|&e| is_credential(self.tree, e)) {
            return Some(name(e));
        }
        let marked = if owner.sub_type == OBJECT_SUBTYPE_VALUE {
            self.is_value_member_credential(at.field)
        } else {
            is_credential(self.tree, at.field)
        };
        marked.then(|| name(at.field))
    }

    /// `view.password` on a value object's member only masks a form input
    /// (WARN_CREDENTIAL_BY_VIEW says so); `@secret` marks it, and so does a credential it
    /// `extends` from outside a value object.
    fn is_value_member_credential(&self, field: NodeId) -> bool {
        is_secret(self.tree, field)
            || self.tree.super_chain(field).into_iter().any(|at| {
                let parent = self.tree.node(at).parent;
                parent.is_none_or(|p| self.tree.node(p).sub_type != OBJECT_SUBTYPE_VALUE)
                    && is_credential(self.tree, at)
            })
    }

    /// `out`, then every field its values are copied from, however many origins away.
    fn value_sources(&self, mut out: Vec<FieldOn>) -> Vec<FieldOn> {
        // `out` grows while it is walked; a field already in it is not added again, so a cycle ends.
        let mut i = 0;
        while i < out.len() {
            for origin in self.children_of(out[i].field, TYPE_ORIGIN) {
                if let Some(s) = self.copied_field(origin)
                    && !out.iter().any(|o| o.field == s.field && o.owner == s.owner)
                {
                    out.push(s);
                }
            }
            i += 1;
        }
        out
    }

    /// The field an origin copies its value from; none when it derives a new value.
    fn copied_field(&self, origin: NodeId) -> Option<FieldOn> {
        match self.tree.node(origin).sub_type.as_str() {
            ORIGIN_PASSTHROUGH => self.field_at(origin, ATTR_FROM),
            ORIGIN_FIRST => self.field_at(origin, ATTR_OF),
            ORIGIN_AGGREGATE => {
                let source = self.field_at(origin, ATTR_OF)?;
                let copies = match self.text(origin, ATTR_AGG)? {
                    AGG_MIN | AGG_MAX | AGG_COLLECT => true,
                    AGG_SUM => self.tree.node(source.field).sub_type == FIELD_SUBTYPE_CURRENCY,
                    _ => false,
                };
                copies.then_some(source)
            }
            _ => None,
        }
    }

    /// The `Entity.field` an origin attribute names; none when it does not resolve (the origin
    /// pass reports that).
    fn field_at(&self, origin: NodeId, attr: &str) -> Option<FieldOn> {
        let (_, tail) = split_child_tail(self.text(origin, attr)?);
        let path = tail.strip_prefix('.')?;
        let owner = self.index.ref_target(self.tree, origin, attr)?;
        if let Some(field) = field_named(self.tree, owner, path) {
            return Some(FieldOn {
                owner,
                field,
                embedding: None,
            });
        }
        let (embedding, field) = self.index.flattened_member(self.tree, owner, path)?;
        Some(FieldOn {
            owner,
            field,
            embedding: Some(embedding),
        })
    }

    /// The entity whose rows a whole-object `collect` (no `@of`) copies into the field's value object.
    fn collected_objects(&self, field: NodeId) -> Vec<NodeId> {
        self.children_of(field, TYPE_ORIGIN)
            .into_iter()
            .filter(|&o| {
                self.tree.node(o).sub_type == ORIGIN_AGGREGATE
                    && self.text(o, ATTR_AGG) == Some(AGG_COLLECT)
                    && self.tree.attr(o, ATTR_OF).is_none()
            })
            .filter_map(|o| self.index.origin_filter_entity(self.tree, o))
            .collect()
    }

    /// The object a `field.object` / `field.map` holds.
    fn held_object(&self, field: NodeId) -> Option<NodeId> {
        matches!(
            self.tree.node(field).sub_type.as_str(),
            FIELD_SUBTYPE_OBJECT | FIELD_SUBTYPE_MAP
        )
        .then(|| self.index.ref_target(self.tree, field, ATTR_OBJECT_REF))
        .flatten()
    }

    // ADR-0039: both reads resolve. A payload field that `extends` a derived field takes its origin.
    fn text(&self, node: NodeId, attr: &str) -> Option<&str> {
        self.tree.attr(node, attr).and_then(Value::as_str)
    }

    fn children_of(&self, node: NodeId, type_name: &str) -> Vec<NodeId> {
        self.tree
            .children(node)
            .iter()
            .copied()
            .filter(|&c| self.tree.node(c).type_name == type_name)
            .collect()
    }
}
