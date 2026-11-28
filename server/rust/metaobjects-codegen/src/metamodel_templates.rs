//! The shipped templates of the `metamodel-docs`, `requirements` and `agent-docs` generators: the shared `templates/metamodel/`
//! Mustache set every port renders, synced into this crate by `scripts/sync-doc-templates.sh`
//! and embedded here, so an ejected copy of the generator (which cannot `include_str!` them
//! from its own directory) reads them through [`shipped_template`].

use std::collections::BTreeMap;

const INDEX: &str = include_str!("../templates/metamodel/index.md.mustache");
const PROVIDERS: &str = include_str!("../templates/metamodel/providers.md.mustache");
const TYPE_PAGE: &str = include_str!("../templates/metamodel/type-page.md.mustache");
const REQUIREMENTS_MD: &str = include_str!("../templates/requirements/requirements.md.mustache");
const REQUIREMENTS_TOON: &str =
    include_str!("../templates/requirements/requirements.toon.mustache");
const AGENT_REQUIREMENTS: &str = include_str!("../templates/agent/requirements.md.mustache");
const AGENT_SCHEMA: &str = include_str!("../templates/agent/schema.md.mustache");
const PROVIDER_DESCRIPTIONS: &str =
    include_str!("../templates/metamodel/provider-descriptions.json");

/// The shipped template of a ref such as `metamodel/index.md`.
pub fn shipped_template(reference: &str) -> Option<&'static str> {
    match reference {
        "metamodel/index.md" => Some(INDEX),
        "metamodel/providers.md" => Some(PROVIDERS),
        "metamodel/type-page.md" => Some(TYPE_PAGE),
        "requirements/requirements.md" => Some(REQUIREMENTS_MD),
        "requirements/requirements.toon" => Some(REQUIREMENTS_TOON),
        "agent/requirements.md" => Some(AGENT_REQUIREMENTS),
        "agent/schema.md" => Some(AGENT_SCHEMA),
        _ => None,
    }
}

/// Each provider's one-line description, by provider id.
pub fn shipped_provider_descriptions() -> BTreeMap<String, String> {
    let doc: serde_json::Value = serde_json::from_str(PROVIDER_DESCRIPTIONS)
        .expect("provider-descriptions.json is valid JSON");
    doc.as_object()
        .into_iter()
        .flatten()
        .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
        .collect()
}
