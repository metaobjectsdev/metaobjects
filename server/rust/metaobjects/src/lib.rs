//! MetaObjects for Rust.
//!
//! The metamodel registry, the JSON and YAML loader, project and source
//! resolution (the `.metaobjects/config.json` reader, the library sources),
//! naming, and the canonical serializer. The
//! behaviour is defined by the shared conformance corpora that every port runs;
//! ADR-0065 records how this port differs from the other five.

/// The version requirement generated crates ask for when they use runtime helpers from this crate.
pub const REQUIREMENT: &str = concat!(
    env!("CARGO_PKG_VERSION_MAJOR"),
    ".",
    env!("CARGO_PKG_VERSION_MINOR")
);

pub mod append_only;
pub mod collection;
pub mod config;
pub mod credential_rules;
pub mod default_expression;
pub mod dependencies;
pub mod dependency_check;
pub mod docs_view;
pub mod errors;
pub mod field_input;
pub(crate) mod group_entry_resolver;
pub mod groups;
pub mod json;
pub mod library;
pub mod loader;
pub mod manifest;
pub mod meta_endpoint;
pub mod metamodel_docs;
pub mod model_rules;
pub mod naming;
pub mod node;
pub mod parser;
pub mod places;
pub mod providers;
pub mod reference;
pub mod registry;
pub mod renames_check;
pub mod report_shape;
pub mod requirement_check;
pub mod requirement_results;
pub mod requirement_walk;
pub mod rules_check;
pub mod rules_names;
pub mod scope;
pub mod serializer;
pub mod sha256;
pub mod shared_model;
pub mod shared_table;
pub mod source;
pub mod sources;
pub mod systems_cron;
pub mod systems_rules;
pub mod timers;
pub mod timers_endpoint;
pub mod timing;
pub mod validate;
pub mod yaml;

pub use errors::MetaError;
pub use groups::{
    GroupViewActionKind, GroupViewEntry, GroupViewEntryKind, group_settable_fields, group_views,
};
pub use loader::{LoadResult, Loader};
pub use naming::field_json_name;
pub use node::{Attr, Node, NodeId, Tree};
pub use places::{ScreenArrow, ScreenMap, ScreenPlace, screen_map};
pub use providers::{Provider, compose_registry, core_providers, default_registry};
pub use registry::{NameFacet, TypeRegistry};
pub use validate::renamed_from::{
    FormerNameHints, OldName, RenamedFromEntry, format_old_name, former_name_hints, name_keys,
    old_names_of, parse_old_names, present_full_name, present_name_path, renamed_from_entries,
};
