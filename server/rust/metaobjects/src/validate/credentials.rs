//! ADR-0070 Amendment 3: the rules on a `credential` that no reference facet states.
//!
//! A port of the TypeScript reference (`loader/credential-validation.ts`). Every port
//! implements the same rules with the same message text; the `error-credential-*` fixtures
//! under `fixtures/conformance/` are the contract.
//!
//!  C1  ERR_BAD_ATTR_VALUE   a credential sets both `@issuerSystem` and `@issuerOrganization`
//!  C2  ERR_BAD_ATTR_VALUE   `@maxAge` is not an unsigned ISO 8601 duration (`P365D`, `P1Y`, `PT12H`)

use crate::errors::{ERR_BAD_ATTR_VALUE, MetaError};
use crate::validate::field_expr::is_iso_duration;
use crate::validate::{Ctx, Findings};

const TYPE_SYSTEM: &str = "system";
const TYPE_CREDENTIAL: &str = "credential";
const ATTR_ISSUER_SYSTEM: &str = "issuerSystem";
const ATTR_ISSUER_ORGANIZATION: &str = "issuerOrganization";
const ATTR_MAX_AGE: &str = "maxAge";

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
