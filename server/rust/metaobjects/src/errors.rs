//! Error codes shared by every port, and the error type this crate returns.
//!
//! The codes are the cross-port contract in `fixtures/conformance/ERROR-CODES.json`;
//! a test in this module fails if one used here is missing from that file. The test
//! reads the byte-identical copy at `data/ERROR-CODES.json`, which the parity test holds
//! to the fixture.

use std::fmt;
use std::sync::OnceLock;

use crate::source::ErrorSource;

pub const ERR_MALFORMED_JSON: &str = "ERR_MALFORMED_JSON";
pub const ERR_TOP_LEVEL_NOT_OBJECT: &str = "ERR_TOP_LEVEL_NOT_OBJECT";
/// The document's top-level wrapper key is a registered type other than `metadata` / `metadata.root`.
pub const ERR_ROOT_NOT_METADATA: &str = "ERR_ROOT_NOT_METADATA";
pub const ERR_UNKNOWN_TYPE: &str = "ERR_UNKNOWN_TYPE";
pub const ERR_UNKNOWN_SUBTYPE: &str = "ERR_UNKNOWN_SUBTYPE";
pub const ERR_MISSING_SUBTYPE: &str = "ERR_MISSING_SUBTYPE";
pub const ERR_ABSTRACT_SUBTYPE_AUTHORED: &str = "ERR_ABSTRACT_SUBTYPE_AUTHORED";
pub const ERR_CHILD_NOT_OBJECT: &str = "ERR_CHILD_NOT_OBJECT";
pub const ERR_UNKNOWN_ATTR: &str = "ERR_UNKNOWN_ATTR";
pub const ERR_RESERVED_ATTR: &str = "ERR_RESERVED_ATTR";
pub const ERR_BAD_ATTR_VALUE: &str = "ERR_BAD_ATTR_VALUE";
pub const ERR_MISSING_REQUIRED_ATTR: &str = "ERR_MISSING_REQUIRED_ATTR";
pub const ERR_CHILD_NOT_ALLOWED: &str = "ERR_CHILD_NOT_ALLOWED";
pub const ERR_UNRESOLVED_SUPER: &str = "ERR_UNRESOLVED_SUPER";
pub const ERR_EXTENDS_TARGET_MISMATCH: &str = "ERR_EXTENDS_TARGET_MISMATCH";
pub const ERR_REGISTRY_SEALED: &str = "ERR_REGISTRY_SEALED";
pub const ERR_EXTEND_REQUIRED_ATTR: &str = "ERR_EXTEND_REQUIRED_ATTR";
pub const ERR_PROVIDER_ATTR_CONFLICT: &str = "ERR_PROVIDER_ATTR_CONFLICT";
pub const ERR_PROVIDER_ATTR_SHADOW: &str = "ERR_PROVIDER_ATTR_SHADOW";
pub const ERR_PROVIDER_DUPLICATE_ID: &str = "ERR_PROVIDER_DUPLICATE_ID";
pub const ERR_PROVIDER_MISSING_DEPENDENCY: &str = "ERR_PROVIDER_MISSING_DEPENDENCY";
pub const ERR_PROVIDER_DEPENDENCY_CYCLE: &str = "ERR_PROVIDER_DEPENDENCY_CYCLE";
pub const ERR_OVERLAY_NO_TARGET: &str = "ERR_OVERLAY_NO_TARGET";
pub const ERR_MERGE_CONFLICT: &str = "ERR_MERGE_CONFLICT";
pub const WARN_DUPLICATE_DECLARATION: &str = "WARN_DUPLICATE_DECLARATION";
/// The code of a warning that carries only a message: the string-list channel every
/// port's loader wraps at its boundary.
pub const WARN_LEGACY: &str = "WARN_LEGACY";

pub const ERR_MALFORMED_YAML: &str = "ERR_MALFORMED_YAML";
pub const ERR_YAML_COERCION: &str = "ERR_YAML_COERCION";
pub const ERR_SOURCE_UNRESOLVED: &str = "ERR_SOURCE_UNRESOLVED";
pub const ERR_SOURCE_KIND_UNSUPPORTED: &str = "ERR_SOURCE_KIND_UNSUPPORTED";
pub const ERR_COLLECTION_NOT_FOUND: &str = "ERR_COLLECTION_NOT_FOUND";
pub const ERR_COLLECTION_NAME_COLLISION: &str = "ERR_COLLECTION_NAME_COLLISION";
pub const ERR_UNKNOWN_LIBRARY: &str = "ERR_UNKNOWN_LIBRARY";
/// A scope pattern (`scope`, `migrate.scope`, `requirements.inherit`) that does not parse.
pub const ERR_SCOPE_PATTERN_INVALID: &str = "ERR_SCOPE_PATTERN_INVALID";
/// The committed dependency snapshot and its lock disagree, or one of them is missing.
pub const ERR_DEPENDENCY_SNAPSHOT_STALE: &str = "ERR_DEPENDENCY_SNAPSHOT_STALE";
/// A dependency published against a different metamodel major.
pub const ERR_DEPENDENCY_METAMODEL_INCOMPATIBLE: &str = "ERR_DEPENDENCY_METAMODEL_INCOMPATIBLE";
/// Two dependencies export the same fully-qualified node.
pub const ERR_DEPENDENCY_NODE_COLLISION: &str = "ERR_DEPENDENCY_NODE_COLLISION";
/// A local top-level node without `overlay: true` is declared into a package a dependency owns.
pub const ERR_DEPENDENCY_PACKAGE_NOT_OWNED: &str = "ERR_DEPENDENCY_PACKAGE_NOT_OWNED";
/// A publisher's `metaobjects.pkg.json` fails its schema, or names a missing or
/// hash-mismatched artifact.
pub const ERR_DEPENDENCY_MANIFEST_INVALID: &str = "ERR_DEPENDENCY_MANIFEST_INVALID";
/// `verify --deps` found a dependency drifted from, or not comparable with, its lock.
pub const ERR_DEPENDENCY_UPSTREAM_DRIFT: &str = "ERR_DEPENDENCY_UPSTREAM_DRIFT";
/// A `template.*` declared only in reference sources.
pub const ERR_REFERENCE_SOURCE_TEMPLATE: &str = "ERR_REFERENCE_SOURCE_TEMPLATE";
/// The reference facet's default code for a value that names no node
/// (`spec/metamodel-definitions.md`).
pub const ERR_REF_UNRESOLVED: &str = "ERR_REF_UNRESOLVED";
/// The reference facet's default code for a value that names a node of the wrong type
/// or subtype.
pub const ERR_REF_WRONG_KIND: &str = "ERR_REF_WRONG_KIND";
/// ADR-0070: two children of one system share a type and a name but not a subtype.
pub const ERR_DUPLICATE_NAME: &str = "ERR_DUPLICATE_NAME";
/// ADR-0070: a grant names a resource of another system than its role's.
pub const ERR_GRANT_CROSSES_SYSTEM: &str = "ERR_GRANT_CROSSES_SYSTEM";
/// ADR-0070: an app's `@runsAs` names a role of another system than its own.
pub const ERR_RUNSAS_OTHER_SYSTEM: &str = "ERR_RUNSAS_OTHER_SYSTEM";
/// ADR-0070: a role's or grant's `@credential` names a credential of another system.
pub const ERR_CREDENTIAL_OTHER_SYSTEM: &str = "ERR_CREDENTIAL_OTHER_SYSTEM";
/// ADR-0070: a `grant.api @operations` entry is not an operation of the API in `@api`.
pub const ERR_GRANT_OPERATION_UNKNOWN: &str = "ERR_GRANT_OPERATION_UNKNOWN";
/// ADR-0075: a `group.views @views` entry does not resolve to an effective field or `field.view`.
pub const ERR_GROUP_VIEW_UNRESOLVED: &str = "ERR_GROUP_VIEW_UNRESOLVED";
/// ADR-0075: a `group.views @views` entry matches more than one target on the owning object.
pub const ERR_GROUP_VIEW_AMBIGUOUS: &str = "ERR_GROUP_VIEW_AMBIGUOUS";
/// ADR-0075: a `group.views` extends a node that is not a group.
pub const ERR_GROUP_EXTENDS_NOT_GROUP: &str = "ERR_GROUP_EXTENDS_NOT_GROUP";
/// ADR-0075: a `group.views` has an extends cycle.
pub const ERR_GROUP_EXTENDS_CYCLE: &str = "ERR_GROUP_EXTENDS_CYCLE";
/// ADR-0070 Amendment 9: an `app.job`'s `@onMessages` or `@onFiles` names another system's resource.
pub const ERR_TRIGGER_OTHER_SYSTEM: &str = "ERR_TRIGGER_OTHER_SYSTEM";
/// ADR-0070 Amendment 9: a `role.service`'s `@holds` names a token whose `@heldBy` does not name its system.
pub const ERR_TOKEN_NOT_HELD_BY_SYSTEM: &str = "ERR_TOKEN_NOT_HELD_BY_SYSTEM";
/// ADR-0075: section entries in `group.views @views` form a nesting cycle.
pub const ERR_GROUP_NESTING_CYCLE: &str = "ERR_GROUP_NESTING_CYCLE";
/// Screens flows: an `@opens` attribute names no place, or a place of an object that is not drawn.
pub const ERR_PLACE_UNRESOLVED: &str = "ERR_PLACE_UNRESOLVED";

/// ADR-0076: a `@renamedFrom` old name is in use now, or two items claim it.
pub const ERR_RENAMED_FROM_IN_USE: &str = "ERR_RENAMED_FROM_IN_USE";
/// ADR-0076: a member's `@renamedFrom` old name is a member of another item.
pub const ERR_RENAMED_FROM_OTHER_OWNER: &str = "ERR_RENAMED_FROM_OTHER_OWNER";

/// The code reported for a failure that carries none (a programming error in a
/// provider definition, say).
pub const ERR_UNKNOWN: &str = "ERR_UNKNOWN";

/// Every shared code this crate can report.
pub const ALL_CODES: &[&str] = &[
    ERR_MALFORMED_JSON,
    ERR_TOP_LEVEL_NOT_OBJECT,
    ERR_ROOT_NOT_METADATA,
    ERR_UNKNOWN_TYPE,
    ERR_UNKNOWN_SUBTYPE,
    ERR_MISSING_SUBTYPE,
    ERR_ABSTRACT_SUBTYPE_AUTHORED,
    ERR_CHILD_NOT_OBJECT,
    ERR_UNKNOWN_ATTR,
    ERR_RESERVED_ATTR,
    ERR_BAD_ATTR_VALUE,
    ERR_MISSING_REQUIRED_ATTR,
    ERR_CHILD_NOT_ALLOWED,
    ERR_UNRESOLVED_SUPER,
    ERR_EXTENDS_TARGET_MISMATCH,
    ERR_REGISTRY_SEALED,
    ERR_EXTEND_REQUIRED_ATTR,
    ERR_PROVIDER_ATTR_CONFLICT,
    ERR_PROVIDER_ATTR_SHADOW,
    ERR_PROVIDER_DUPLICATE_ID,
    ERR_PROVIDER_MISSING_DEPENDENCY,
    ERR_PROVIDER_DEPENDENCY_CYCLE,
    ERR_OVERLAY_NO_TARGET,
    ERR_MALFORMED_YAML,
    ERR_YAML_COERCION,
    ERR_SOURCE_UNRESOLVED,
    ERR_SOURCE_KIND_UNSUPPORTED,
    ERR_COLLECTION_NOT_FOUND,
    ERR_COLLECTION_NAME_COLLISION,
    ERR_UNKNOWN_LIBRARY,
    ERR_SCOPE_PATTERN_INVALID,
    ERR_DEPENDENCY_SNAPSHOT_STALE,
    ERR_DEPENDENCY_METAMODEL_INCOMPATIBLE,
    ERR_DEPENDENCY_NODE_COLLISION,
    ERR_DEPENDENCY_PACKAGE_NOT_OWNED,
    ERR_DEPENDENCY_MANIFEST_INVALID,
    ERR_DEPENDENCY_UPSTREAM_DRIFT,
    ERR_REFERENCE_SOURCE_TEMPLATE,
    ERR_REF_UNRESOLVED,
    ERR_REF_WRONG_KIND,
    ERR_DUPLICATE_NAME,
    ERR_GRANT_CROSSES_SYSTEM,
    ERR_RUNSAS_OTHER_SYSTEM,
    ERR_CREDENTIAL_OTHER_SYSTEM,
    ERR_GRANT_OPERATION_UNKNOWN,
    ERR_GROUP_VIEW_UNRESOLVED,
    ERR_GROUP_VIEW_AMBIGUOUS,
    ERR_GROUP_EXTENDS_NOT_GROUP,
    ERR_GROUP_EXTENDS_CYCLE,
    ERR_TRIGGER_OTHER_SYSTEM,
    ERR_TOKEN_NOT_HELD_BY_SYSTEM,
    ERR_GROUP_NESTING_CYCLE,
    ERR_PLACE_UNRESOLVED,
    ERR_RENAMED_FROM_IN_USE,
    ERR_RENAMED_FROM_OTHER_OWNER,
    ERR_UNKNOWN,
];

/// A failure with a shared error code, a message for people, and where it happened.
#[derive(Debug, Clone, PartialEq)]
pub struct MetaError {
    pub code: &'static str,
    pub message: String,
    /// Boxed so a `Result<_, MetaError>` stays small on the happy path.
    pub source: Box<ErrorSource>,
    /// A loader code a provider named that this crate does not know (a reference facet's
    /// `errorCode` or `wrongSystemCode`, such as `ERR_GRANT_CROSSES_SYSTEM`). `code` is then
    /// [`ERR_UNKNOWN`]. `None` for a code this crate knows.
    pub provider_code: Option<String>,
}

impl MetaError {
    /// An error raised while building the registry: it has no document location.
    pub fn code(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            source: Box::new(ErrorSource::Code),
            provider_code: None,
        }
    }

    /// An `ERR_UNKNOWN` with no source: a registry or provider definition problem.
    pub fn unknown(message: impl Into<String>) -> Self {
        Self::code(ERR_UNKNOWN, message)
    }

    /// An error located in a document.
    pub fn at(code: &'static str, message: impl Into<String>, source: ErrorSource) -> Self {
        Self {
            code,
            message: message.into(),
            source: Box::new(source),
            provider_code: None,
        }
    }

    /// An error located in a document, under a code a provider named: a code in the shared
    /// catalogue (`ERROR-CODES.json`) is used as is; any other keeps its spelling in
    /// [`MetaError::provider_code`] and reports [`ERR_UNKNOWN`].
    pub fn at_provider_code(code: &str, message: impl Into<String>, source: ErrorSource) -> Self {
        let known = catalogue_code(code);
        let mut e = Self::at(known.unwrap_or(ERR_UNKNOWN), message, source);
        if known.is_none() {
            e.provider_code = Some(code.to_string());
        }
        e
    }

    /// The code as its provider spelled it: [`MetaError::provider_code`] when set, else
    /// [`MetaError::code`].
    pub fn code_name(&self) -> &str {
        self.provider_code.as_deref().unwrap_or(self.code)
    }
}

/// `code` as the `&'static str` the shared catalogue spells it, or `None` when the
/// catalogue does not list it. The catalogue is the embedded `data/ERROR-CODES.json`.
fn catalogue_code(code: &str) -> Option<&'static str> {
    static CODES: OnceLock<Vec<&'static str>> = OnceLock::new();
    CODES
        .get_or_init(|| {
            let doc: serde_json::Value =
                serde_json::from_str(include_str!("../data/ERROR-CODES.json"))
                    .expect("data/ERROR-CODES.json is valid JSON");
            doc["codes"]
                .as_object()
                .map(|codes| {
                    codes
                        .keys()
                        // Built once per process: the catalogue's keys live as long as it.
                        .map(|k| &*Box::leak(k.clone().into_boxed_str()))
                        .collect()
                })
                .unwrap_or_default()
        })
        .iter()
        .copied()
        .find(|c| *c == code)
}

impl fmt::Display for MetaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code_name(), self.message)
    }
}

impl std::error::Error for MetaError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_code_is_in_the_shared_catalogue() {
        let raw = include_str!("../data/ERROR-CODES.json");
        let doc: serde_json::Value = serde_json::from_str(raw).unwrap();
        let codes = doc["codes"].as_object().unwrap();
        for code in ALL_CODES {
            assert!(
                codes.contains_key(*code),
                "{code} is not in ERROR-CODES.json"
            );
        }
    }
}
