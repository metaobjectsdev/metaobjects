//! The one rule for a field's starting value: `@dbDefault` holds a SQL expression the database
//! works out, `@default` holds a plain value.
//!
//! Before `@dbDefault` existed, a few `@default` spellings meant an expression. They still do,
//! from the exact list below, compared whole and without case: `Untitled()` is text. The list is
//! the same in every port (`fixtures/default-expression-conformance/`), draws the advisory
//! `WARN_DEFAULT_IS_EXPRESSION` from `verify`, and is rewritten by `meta upgrade --apply`.
//!
//! TypeScript is the reference
//! (`server/typescript/packages/metadata/src/persistence/db/default-expression.ts`).

use serde_json::Value;

use crate::json::js_display;
use crate::model_rules::{ModelRule, ModelRuleContext, ModelRuleFinding, ModelView};
use crate::node::{NodeId, Tree};
use crate::rules_check::Severity;
use crate::validate::util::error_at;
use crate::validate::{Ctx, Findings};

const TYPE_OBJECT: &str = "object";
const TYPE_FIELD: &str = "field";
const SUB_ENUM: &str = "enum";
const A_DEFAULT: &str = "default";
const A_DB_DEFAULT: &str = "dbDefault";
/// The one spelling that is not itself SQL.
const BARE_NOW: &str = "now";
const NOW_CALL: &str = "now()";

/// A field resolves both `@default` and `@dbDefault`.
pub const ERR_DEFAULT_AND_DB_DEFAULT: &str = "ERR_DEFAULT_AND_DB_DEFAULT";
/// A `@default` holds one of the old database-expression spellings.
pub const WARN_DEFAULT_IS_EXPRESSION: &str = "WARN_DEFAULT_IS_EXPRESSION";
/// The rule id registered under `metaobjects-db`.
pub const DEFAULT_IS_EXPRESSION_RULE_ID: &str = "default-is-expression";

/// The `@default` spellings still read as a database expression, lower case.
pub const DATABASE_DEFAULT_SPELLINGS: &[&str] = &[
    BARE_NOW,
    NOW_CALL,
    "current_timestamp",
    "current_date",
    "current_time",
    "gen_random_uuid()",
];

/// The SQL a `@default` value means when it is one of the old spellings: the value as written,
/// except that bare `now` becomes `now()`.
pub fn database_default_spelling(value: &Value) -> Option<&str> {
    let text = value.as_str()?;
    if !DATABASE_DEFAULT_SPELLINGS
        .iter()
        .any(|s| s.eq_ignore_ascii_case(text))
    {
        return None;
    }
    Some(if text.eq_ignore_ascii_case(BARE_NOW) {
        NOW_CALL
    } else {
        text
    })
}

/// The SQL expression the database works out for `field`, or `None`. An enum's `@default` names
/// a member, so only its `@dbDefault` counts.
pub fn database_default_expression(tree: &Tree, field: NodeId) -> Option<&str> {
    if let Some(declared) = tree.attr(field, A_DB_DEFAULT).and_then(Value::as_str) {
        return Some(declared);
    }
    if tree.node(field).sub_type == SUB_ENUM {
        return None;
    }
    database_default_spelling(tree.attr(field, A_DEFAULT)?)
}

/// The plain value `field` starts at, or `None` when it has none or the database works it out.
pub fn plain_default(tree: &Tree, field: NodeId) -> Option<&Value> {
    if database_default_expression(tree, field).is_some() {
        return None;
    }
    tree.attr(field, A_DEFAULT)
}

/// Whether a create may leave `field` out because it starts at something.
pub fn has_starting_value(tree: &Tree, field: NodeId) -> bool {
    tree.attr(field, A_DB_DEFAULT).is_some() || tree.attr(field, A_DEFAULT).is_some()
}

/// Loader pass: a blank `@dbDefault`, and a field with both kinds of starting value.
pub(crate) fn validate_db_default(ctx: &Ctx<'_>, f: &mut Findings) {
    fn visit(ctx: &Ctx<'_>, f: &mut Findings, id: NodeId, owner: Option<&str>) {
        let tree = ctx.tree;
        let n = tree.node(id);
        if n.type_name == TYPE_FIELD {
            let label = format!(
                "{}.{} \"{}{}\"",
                n.type_name,
                n.sub_type,
                owner.map_or(String::new(), |o| format!("{o}.")),
                n.name
            );
            // ADR-0039 sanctioned own: reported on the field that writes the attribute.
            let own_db = tree.own_attr(id, A_DB_DEFAULT);
            let blank = own_db
                .and_then(|a| a.value.as_str())
                .is_some_and(|s| s.trim().is_empty());
            if blank {
                f.errors.push(error_at(tree, id, crate::errors::ERR_BAD_ATTR_VALUE, format!(
                    "{label} sets a blank @dbDefault. Write the SQL expression the database works out, or remove it.")));
            } else if (own_db.is_some() || tree.own_attr(id, A_DEFAULT).is_some())
                && tree.attr(id, A_DB_DEFAULT).is_some()
                && tree.attr(id, A_DEFAULT).is_some()
            {
                f.errors.push(error_at(tree, id, ERR_DEFAULT_AND_DB_DEFAULT, format!(
                    "{label} sets both @default and @dbDefault, itself or through extends; a field has one starting value. Keep @default for a plain value, or @dbDefault for a SQL expression.")));
            }
        }
        let next = if n.type_name == TYPE_OBJECT || n.type_name == TYPE_FIELD {
            Some(n.name.as_str())
        } else {
            owner
        };
        for &c in tree.own_children(id) {
            visit(ctx, f, c, next);
        }
    }
    for &c in ctx.tree.own_children(ctx.root) {
        visit(ctx, f, c, None);
    }
}

fn check_field(tree: &Tree, owner: Option<&str>, field: NodeId, out: &mut Vec<ModelRuleFinding>) {
    let n = tree.node(field);
    if n.sub_type == SUB_ENUM {
        return;
    }
    // ADR-0039 sanctioned own: reported once, on the field that declares the value.
    let Some(value) = tree.own_attr(field, A_DEFAULT).map(|a| &a.value) else {
        return;
    };
    let Some(expression) = database_default_spelling(value) else {
        return;
    };
    out.push(ModelRuleFinding::at_node(
        Severity::Warn,
        WARN_DEFAULT_IS_EXPRESSION,
        field,
        format!(
            "field \"{}{}\" sets @default: \"{}\", which is read as a database expression. @default is for a plain value; write @dbDefault: \"{expression}\" (or run `meta upgrade --apply`).",
            owner.map_or(String::new(), |o| format!("{o}.")),
            n.name,
            js_display(value),
        ),
    ));
}

/// Advises when `@default` holds a database expression that belongs in `@dbDefault`.
pub struct DefaultIsExpressionRule;

impl ModelRule for DefaultIsExpressionRule {
    fn id(&self) -> &str {
        DEFAULT_IS_EXPRESSION_RULE_ID
    }

    fn check(
        &self,
        model: &ModelView<'_>,
        _context: &ModelRuleContext,
    ) -> Result<Vec<ModelRuleFinding>, String> {
        let tree = model.tree;
        let mut out = Vec::new();
        // ADR-0039 sanctioned own: the root has no super chain, and an inherited field is
        // reported once, on the base that declares it.
        for &top in tree.own_children(model.root) {
            if !model.is_own_top_level(top) {
                continue;
            }
            let t = tree.node(top);
            if t.type_name == TYPE_FIELD {
                check_field(tree, None, top, &mut out);
                continue;
            }
            for &c in tree.own_children(top) {
                if tree.node(c).type_name == TYPE_FIELD {
                    check_field(tree, Some(&t.name), c, &mut out);
                }
            }
        }
        Ok(out)
    }
}
