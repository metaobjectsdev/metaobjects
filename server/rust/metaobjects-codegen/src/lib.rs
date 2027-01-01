//! MetaObjects code generation for Rust.
//!
//! The run engine ([`engine`]) loads a project, decides whether anything changed
//! ([`fingerprint`], ADR-0064), renders through [`generator::Generator`]s, and writes only the
//! files whose bytes changed, keeping one hash manifest ([`hashes`]) that it saves once per
//! run. Each shipped code generator writes one crate per metadata package (ADR-0065): [`entity`]
//! (serde structs, enums, value objects and the bodies a caller sends, with `validate()`),
//! [`object_names`] (the names of every object, as constants), [`rules_names`] and [`contract_types`] (the rules layers 0 and 1, ADR-0067), [`repository`]
//! (data access over `sqlx` for each stored entity), [`service`] (the service layer over it:
//! transactions, permission points, lifecycles and declared operations), [`service_routes`]
//! (an `axum` REST transport over that service), [`client`] (a
//! typed HTTP client for the REST API the model implies), [`commands`] (command-line commands
//! over that client) and the prompt tier ([`render_helper`], [`output_parser`],
//! [`output_prompt`]). [`shared_model`] writes no crate: it publishes the FR-023 artifact a
//! consumer's `meta deps sync` copies. [`eject`] copies a generator into the project to own
//! (ADR-0034), and [`plan`] is the read model the code generators share.

// The shipped generators name the engine by its crate name, never `crate::`, so the one text
// compiles here and as a project's owned copy (`cargo meta eject`).
extern crate self as metaobjects_codegen;

pub mod agent_docs;
pub mod client;
pub mod commands;
pub mod contract_types;
pub mod docs_pages;
pub mod docs_site;
pub mod edit_note;
pub mod eject;
pub mod emitted;
pub mod engine;
pub mod entity;
pub mod fingerprint;
pub mod generator;
pub mod generator_list;
pub mod hashes;
pub mod inbound;
pub mod layers;
pub mod metamodel_docs;
pub mod metamodel_templates;
pub mod names;
pub mod object_names;
pub mod output_parser;
pub mod output_prompt;
pub mod plan;
pub mod port_gaps;
pub mod project;
// The text `eject --provider` copies, compiled here so a copy that no longer builds fails
// this crate's own tests first.
#[cfg(test)]
#[allow(dead_code)]
mod provider_starter;
pub mod render_helper;
pub mod repository;
pub mod requirement_tests;
pub mod requirements_docs;
pub mod rules_names;
pub mod security_tests;
pub mod sent_secrets;
pub mod service;
pub mod service_routes;
pub mod sha256;
pub mod shared_model;
pub mod writer;

pub use agent_docs::AgentDocsGenerator;
pub use client::ClientGenerator;
pub use commands::CommandsGenerator;
pub use contract_types::ContractTypesGenerator;
pub use docs_site::DocsSiteGenerator;
pub use edit_note::{GENERATED_EDIT_NOTE, RETIRED_EDIT_NOTES};
pub use engine::{
    Change, ChangeKind, ExtraFile, FileCounts, Outcome, Refusal, RunError, RunOptions, RunReport,
    VerifyReport, run, verify,
};
pub use entity::EntityGenerator;
pub use generator::{EmittedFile, GenContext, GenError, Generator};
pub use metamodel_docs::MetamodelDocsGenerator;
/// The prompt render crate the `render-helper` generator checks templates with, so an owned
/// copy of it names `metaobjects_codegen::render` and needs no dependency of its own.
pub use metaobjects_render as render;
pub use object_names::ObjectNamesGenerator;
pub use output_parser::OutputParserGenerator;
pub use output_prompt::OutputPromptGenerator;
pub use render_helper::{RenderHelperGenerator, TemplateCheck, check_templates};
pub use repository::RepositoryGenerator;
pub use requirement_tests::{ConfiguredRequirementTests, RequirementTestsGenerator};
pub use requirements_docs::RequirementsGenerator;
pub use rules_names::RulesNamesGenerator;
pub use security_tests::{ConfiguredSecurityTests, SecurityTestsGenerator};
pub use service::ServiceGenerator;
pub use service_routes::ServiceRoutesGenerator;
pub use shared_model::SharedModelGenerator;

/// The generators `cargo meta gen` runs when the project owns none, in the order they run.
pub fn shipped_generators() -> Vec<Box<dyn Generator>> {
    vec![
        Box::new(EntityGenerator),
        Box::new(ObjectNamesGenerator),
        Box::new(RulesNamesGenerator),
        Box::new(ContractTypesGenerator),
        Box::new(RepositoryGenerator),
        Box::new(ServiceGenerator),
        Box::new(ServiceRoutesGenerator),
        Box::new(ClientGenerator),
        Box::new(CommandsGenerator),
        Box::new(RenderHelperGenerator),
        Box::new(OutputParserGenerator),
        Box::new(OutputPromptGenerator),
        Box::new(RequirementTestsGenerator),
        Box::new(SecurityTestsGenerator),
        Box::new(SharedModelGenerator),
        Box::new(MetamodelDocsGenerator),
        Box::new(RequirementsGenerator),
        Box::new(AgentDocsGenerator),
        Box::new(DocsSiteGenerator),
    ]
}
