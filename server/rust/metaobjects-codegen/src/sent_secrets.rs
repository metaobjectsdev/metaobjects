//! What a generated answer carries of the model's credentials: which members it leaves out, and
//! which answers cannot be generated.
//!
//! A row of an entity, a projection or a report leaves its own credentials out. An object inside
//! a row, and a value object an operation answers, is sent whole, so a `@secret` member there has
//! nowhere to be left out: the generator that would send it refuses.

use std::collections::HashSet;

use metaobjects::node::{NodeId, Tree};
use metaobjects::validate::util::ObjectIndex;
use serde_json::Value;

use crate::generator::{ERR_SECRET_SENT, GenError};
use crate::names::literal;
use crate::plan::{FieldPlan, Plan};
use crate::writer::CodeWriter;

const TYPE_FIELD: &str = "field";
const TYPE_VIEW: &str = "view";
const SUB_VALUE: &str = "value";
const SUB_OBJECT: &str = "object";
const SUB_MAP: &str = "map";
const VIEW_PASSWORD: &str = "password";
const ATTR_SECRET: &str = "secret";
const ATTR_OBJECT_REF: &str = "objectRef";

fn is_secret(tree: &Tree, field: NodeId) -> bool {
    tree.attr(field, ATTR_SECRET).and_then(Value::as_bool) == Some(true)
}

/// Whether `field` is a credential: it carries `@secret: true` or has a `view.password`.
pub fn is_credential(tree: &Tree, field: NodeId) -> bool {
    is_secret(tree, field)
        || tree.children(field).iter().any(|&c| {
            let n = tree.node(c);
            n.type_name == TYPE_VIEW && n.sub_type == VIEW_PASSWORD
        })
}

fn fields(tree: &Tree, object: NodeId) -> Vec<NodeId> {
    tree.children(object)
        .iter()
        .copied()
        .filter(|&c| tree.node(c).type_name == TYPE_FIELD)
        .collect()
}

/// `Debug, ` for a struct's derive list, or nothing when a member is a credential: then
/// [`debug_impl`] writes it.
pub fn debug_derive(members: &[&FieldPlan]) -> &'static str {
    if members.iter().any(|f| f.credential) {
        ""
    } else {
        "Debug, "
    }
}

/// The `Debug` of a struct with a credential: every other member, so a logged value never carries
/// the credential. Writes nothing for a struct that has none.
pub fn debug_impl(w: &mut CodeWriter, name: &str, members: &[&FieldPlan]) {
    if !debug_derive(members).is_empty() {
        return;
    }
    w.blank();
    w.doc("Leaves the credentials out.");
    w.block(format!("impl std::fmt::Debug for {name} {{"), |w| {
        w.block(
            "fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {",
            |w| {
                w.line(format!("let mut out = f.debug_struct({});", literal(name)));
                for f in members.iter().filter(|f| !f.credential) {
                    let line =
                        format!("out.field({}, &self.{});", literal(f.bare_ident()), f.ident);
                    if !w.fits(&line) {
                        w.line("#[rustfmt::skip]");
                    }
                    w.line(line);
                }
                w.line("out.finish_non_exhaustive()");
            },
        );
    });
}

/// The wire names an answer of `object` leaves out. A value object is sent whole.
pub fn hidden(tree: &Tree, plan: &Plan, object: NodeId) -> Vec<String> {
    if tree.node(object).sub_type == SUB_VALUE {
        return Vec::new();
    }
    // The plan's members where it has them: a report's columns are not fields of its node.
    if let Some(s) = plan.structs.iter().find(|s| s.node == object) {
        return s
            .fields
            .iter()
            .filter(|f| f.credential)
            .map(|f| f.wire.clone())
            .collect();
    }
    fields(tree, object)
        .into_iter()
        .filter(|&f| is_credential(tree, f))
        .map(|f| tree.node(f).name.clone())
        .collect()
}

/// Refuse an answer of `object` that would send a `@secret` member; `subject` names the answer.
pub fn refuse(
    tree: &Tree,
    index: &ObjectIndex,
    plan: &Plan,
    subject: &str,
    object: NodeId,
) -> Result<(), GenError> {
    let whole = tree.node(object).sub_type == SUB_VALUE;
    let hidden = hidden(tree, plan, object);
    let sent = fields(tree, object)
        .into_iter()
        .filter(|&f| !hidden.contains(&tree.node(f).name))
        .collect();
    let mut walk = Walk {
        tree,
        index,
        subject,
        // An entity is not marked: held inside itself, it is sent whole there.
        seen: whole.then_some(object).into_iter().collect(),
    };
    walk.members(object, sent, &tree.node(object).name, whole)
}

struct Walk<'a> {
    tree: &'a Tree,
    index: &'a ObjectIndex,
    subject: &'a str,
    seen: HashSet<NodeId>,
}

impl Walk<'_> {
    fn members(
        &mut self,
        owner: NodeId,
        sent: Vec<NodeId>,
        path: &str,
        whole: bool,
    ) -> Result<(), GenError> {
        for f in sent {
            let n = self.tree.node(f);
            let path = format!("{path}.{}", n.name);
            if whole && is_secret(self.tree, f) {
                return Err(GenError::new(
                    ERR_SECRET_SENT,
                    format!(
                        "{} would send the @secret member \"{}\" of \"{}\" ({path}): an object inside an answer, or a value object, is sent whole. Move the secret to the entity, as a field of its own, where the generated routes leave it out.",
                        self.subject,
                        n.name,
                        self.tree.node(owner).name
                    ),
                ));
            }
            if !matches!(n.sub_type.as_str(), SUB_OBJECT | SUB_MAP) {
                continue;
            }
            let Some(target) = self.index.ref_target(self.tree, f, ATTR_OBJECT_REF) else {
                continue;
            };
            if self.seen.insert(target) {
                self.members(target, fields(self.tree, target), &path, true)?;
            }
        }
        Ok(())
    }
}
