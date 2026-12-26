//! This project's own metamodel vocabulary: the types and attributes its metadata may use
//! beside the built-in ones. This file is yours.
//!
//! `cargo meta gen` and `cargo meta verify` compose every provider `providers()` returns
//! after the built-in ones, for every load. The definition below is empty, so it changes
//! nothing until you add a word to it. A new root type and an attribute that links to it:
//!
//! ```json
//! "types": [{
//!   "type": "constant", "subType": "number", "parents": ["metadata.root"],
//!   "description": "A named number the business owns.",
//!   "children": [{ "type": "attr", "subType": "string", "name": "amount", "max": 1,
//!                  "description": "The number." }]
//! }],
//! "extends": [
//!   { "type": "metadata", "subType": "root",
//!     "children": [{ "type": "constant", "subType": "*", "name": "*" }] },
//!   { "type": "requirement", "subType": "functional",
//!     "children": [{ "type": "attr", "subType": "string", "name": "usesConstant", "max": 1,
//!                    "description": "The constant this requirement states.",
//!                    "ref": { "targetType": "constant" } }] }
//! ]
//! ```
//!
//! With the `ref`, a link to a constant that does not exist (`ERR_REF_UNRESOLVED`) or to
//! something that is not one (`ERR_REF_WRONG_KIND`) is refused when the model loads.

use metaobjects::errors::MetaError;
use metaobjects::providers::{Provider, apply_provider_definition};
use metaobjects::registry::TypeRegistry;
use serde_json::json;

/// Every provider this project adds.
pub fn providers() -> Vec<Provider> {
    vec![Provider::new(
        "project-vocabulary",
        &["metaobjects-core-types", "metaobjects-requirements"],
        "This project's own types and attributes.",
        register,
    )]
}

fn register(registry: &mut TypeRegistry) -> Result<(), MetaError> {
    apply_provider_definition(
        registry,
        &json!({
            "provider": "project-vocabulary",
            "types": [],
            "extends": []
        }),
    )
}
