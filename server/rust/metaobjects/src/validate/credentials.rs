//! ADR-0070 Amendment 3: the rules on a `credential` that no reference facet states.
//!
//! A port of the TypeScript reference (`loader/credential-validation.ts`). Every port
//! implements the same rules with the same message text; the `error-credential-*` fixtures
//! under `fixtures/conformance/` are the contract.
//!
//!  C1  ERR_BAD_ATTR_VALUE   a credential sets both `@issuerSystem` and `@issuerOrganization`
//!  C2  ERR_BAD_ATTR_VALUE   `@maxAge` is not an unsigned ISO 8601 duration (`P365D`, `P1Y`, `PT12H`)

use serde_json::Value;

use crate::errors::{ERR_BAD_ATTR_VALUE, ERR_TOKEN_NOT_HELD_BY_SYSTEM, MetaError};
use crate::validate::field_expr::is_iso_duration;
use crate::validate::refs::{SymbolTable, resolve_ref_path};
use crate::validate::{Ctx, Findings};

const TYPE_ORGANIZATION: &str = "organization";
const TYPE_SYSTEM: &str = "system";
const TYPE_CREDENTIAL: &str = "credential";
const TYPE_ROLE: &str = "role";
const ROLE_SUBTYPE_SERVICE: &str = "service";
const ROLE_SUBTYPE_TOKEN: &str = "token";
const ATTR_ISSUER_SYSTEM: &str = "issuerSystem";
const ATTR_ISSUER_ORGANIZATION: &str = "issuerOrganization";
const ATTR_MAX_AGE: &str = "maxAge";
const ATTR_HOLDS: &str = "holds";
const ATTR_HELD_BY: &str = "heldBy";

pub fn validate_credentials(ctx: &Ctx<'_>, f: &mut Findings) {
    let tree = ctx.tree;
    for &system in tree.children(ctx.root).iter() {
        if tree.node(system).type_name != TYPE_SYSTEM {
            continue;
        }
        for &credential in tree.children(system).iter() {
            let node = tree.node(credential);
            if node.type_name != TYPE_CREDENTIAL {
                continue;
            }
            let label = format!(
                "credential.{} \"{}.{}\"",
                node.sub_type,
                tree.node(system).name,
                node.name
            );
            if tree.attr(credential, ATTR_ISSUER_SYSTEM).is_some()
                && tree.attr(credential, ATTR_ISSUER_ORGANIZATION).is_some()
            {
                f.errors.push(MetaError::at(
                    ERR_BAD_ATTR_VALUE,
                    format!(
                        "{label} sets both @{ATTR_ISSUER_SYSTEM} and @{ATTR_ISSUER_ORGANIZATION}; a credential has one issuer, so remove one."
                    ),
                    node.source.clone(),
                ));
            }
            if let Some(max_age) = tree.attr(credential, ATTR_MAX_AGE) {
                let ok = max_age
                    .as_str()
                    .is_some_and(|s| s.starts_with('P') && is_iso_duration(s));
                if !ok {
                    let shown = max_age
                        .as_str()
                        .map_or_else(|| max_age.to_string(), str::to_string);
                    f.errors.push(MetaError::at(
                        ERR_BAD_ATTR_VALUE,
                        format!(
                            "{label} attribute '@{ATTR_MAX_AGE}' has value '{shown}', which is not an ISO 8601 duration (for example P365D, P1Y or PT12H)."
                        ),
                        node.source.clone(),
                    ));
                }
            }
        }
    }
}

/// ADR-0070 Amendment 9: a `role.service` may list a `role.token` in `@holds` only when that
/// token's `@heldBy` names the service role's system.
pub fn validate_token_holds(ctx: &Ctx<'_>, f: &mut Findings) {
    let tree = ctx.tree;
    let mut symbols: Option<SymbolTable<'_>> = None;
    for &system in tree.children(ctx.root).iter() {
        if tree.node(system).type_name != TYPE_SYSTEM {
            continue;
        }
        for &role in tree.children(system).iter() {
            let role_node = tree.node(role);
            if role_node.type_name != TYPE_ROLE || role_node.sub_type != ROLE_SUBTYPE_SERVICE {
                continue;
            }
            let refs: Vec<&str> = match tree.attr(role, ATTR_HOLDS) {
                Some(Value::String(s)) if !s.is_empty() => vec![s.as_str()],
                Some(Value::Array(items)) => items
                    .iter()
                    .filter_map(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .collect(),
                _ => Vec::new(),
            };
            if refs.is_empty() {
                continue;
            }
            let syms = symbols.get_or_insert_with(|| SymbolTable::build(tree, ctx.root));
            for reference in refs {
                let Some(path) =
                    resolve_ref_path(syms, tree, role, ATTR_HOLDS, reference, &[TYPE_ROLE])
                else {
                    continue;
                };
                let token = *path.last().unwrap();
                let token_node = tree.node(token);
                if token_node.type_name != TYPE_ROLE || token_node.sub_type != ROLE_SUBTYPE_TOKEN {
                    continue;
                }
                let token_address = format!("{}.{}", tree.resolution_key(path[0]), token_node.name);
                let held_by_node = tree
                    .attr(token, ATTR_HELD_BY)
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .and_then(|raw| {
                        resolve_ref_path(
                            syms,
                            tree,
                            token,
                            ATTR_HELD_BY,
                            raw,
                            &[TYPE_ORGANIZATION, TYPE_SYSTEM],
                        )
                    })
                    .and_then(|p| p.last().copied());
                if held_by_node == Some(system) {
                    continue;
                }
                let sys_key = tree.resolution_key(system);
                let message = match held_by_node {
                    None => format!(
                        "role.service \"{}.{}\" @{ATTR_HOLDS} \"{token_address}\", which declares no @{ATTR_HELD_BY}; a role may hold a token only when the token's @{ATTR_HELD_BY} names its system \"{sys_key}\".",
                        tree.node(system).name,
                        role_node.name,
                    ),
                    Some(holder) => {
                        let holder_node = tree.node(holder);
                        format!(
                            "role.service \"{}.{}\" @{ATTR_HOLDS} \"{token_address}\", whose @{ATTR_HELD_BY} is \"{}\" ({}.{}), not system \"{sys_key}\"; the owner of the token decides which system may hold it.",
                            tree.node(system).name,
                            role_node.name,
                            tree.resolution_key(holder),
                            holder_node.type_name,
                            holder_node.sub_type,
                        )
                    }
                };
                f.errors.push(MetaError::at(
                    ERR_TOKEN_NOT_HELD_BY_SYSTEM,
                    message,
                    role_node.source.clone(),
                ));
            }
        }
    }
}
