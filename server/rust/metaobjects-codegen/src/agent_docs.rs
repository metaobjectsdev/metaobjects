//! The `agent-docs` generator: pages written for a coding agent working in the project.
//!
//! In Rust it writes two pages under `agent/`: `agent/requirements.md` (the node index, the
//! statements and the embedded ledger, read before adding a capability) and `agent/schema.md`
//! (the MODEL-ONLY schema page: the tables, columns, keys, views, relationships and enums the
//! model declares, read before touching persistence; no SQL type, default, index, check or
//! constraint name, which only the TypeScript page, written from the expected schema, carries).
//! `agent/ui.md` stays TypeScript-only.
//!
//! Each page is a shared Mustache template (`templates/agent/`, `templates/requirements/`)
//! fed the data the docs page builders read off the docs view, pinned by
//! `fixtures/docs-page-conformance/`. A page with nothing to describe is no file. A project's
//! own same-named template wins over the shipped one.

use metaobjects_codegen::generator::{
    EmittedFile, GenContext, GenError, Generator, Options, unknown_options,
};
use metaobjects_codegen::plan::{
    DocsTemplates, agent_requirements_page, agent_schema_page, has_migrate, view_of,
};

/// Bump when the emitted text changes shape, so a stored skip key never survives it.
const FORMAT: u32 = 1;

const DEFAULT_DIR: &str = "agent";
const OPTION_SUB_DIR: &str = "subDir";
const ERR_AGENT_DOCS: &str = "ERR_AGENT_DOCS";
/// What the pages read besides the model: the templates, and `migrate.dialect` of the config.
const INPUTS: [&str; 3] = [
    "templates/agent",
    "templates/requirements",
    ".metaobjects/config.json",
];

/// The agent-docs generator.
#[derive(Debug, Clone, Copy, Default)]
pub struct AgentDocsGenerator;

/// The generator as a project configured it (`{"name": "agent-docs", "options": {"subDir": ""}}`).
#[derive(Debug, Clone)]
pub struct ConfiguredAgentDocs {
    dir: String,
}

impl Generator for AgentDocsGenerator {
    fn name(&self) -> &str {
        "agent-docs"
    }

    fn identity(&self) -> String {
        format!("agent-docs:{FORMAT}:{DEFAULT_DIR}")
    }

    fn extra_inputs(&self) -> Vec<String> {
        INPUTS.iter().map(ToString::to_string).collect()
    }

    fn configure(&self, options: &Options) -> Result<Box<dyn Generator>, GenError> {
        if options.keys().any(|k| k != OPTION_SUB_DIR) {
            return Err(unknown_options(self.name(), options, &[OPTION_SUB_DIR]));
        }
        let dir = match options.get(OPTION_SUB_DIR) {
            None => DEFAULT_DIR.to_string(),
            Some(serde_json::Value::String(s)) => s.trim_matches('/').to_string(),
            Some(other) => {
                return Err(GenError::new(
                    ERR_AGENT_DOCS,
                    format!(
                        "the generator agent-docs takes \"{OPTION_SUB_DIR}\" as a string, got {other}"
                    ),
                ));
            }
        };
        Ok(Box::new(ConfiguredAgentDocs { dir }))
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        pages_under(DEFAULT_DIR, ctx)
    }
}

impl Generator for ConfiguredAgentDocs {
    fn name(&self) -> &str {
        "agent-docs"
    }

    fn identity(&self) -> String {
        format!("agent-docs:{FORMAT}:{}", self.dir)
    }

    fn extra_inputs(&self) -> Vec<String> {
        INPUTS.iter().map(ToString::to_string).collect()
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        pages_under(&self.dir, ctx)
    }
}

/// Every page that has something to describe, under `dir` of the output (`""` for its root).
fn pages_under(dir: &str, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
    let at = |name: &str| {
        if dir.is_empty() {
            name.to_string()
        } else {
            format!("{dir}/{name}")
        }
    };
    let view = view_of(ctx);
    let templates = DocsTemplates::new(ctx);
    let mut files = Vec::new();
    let path = at("schema.md");
    if let Some(page) = agent_schema_page(
        &view,
        has_migrate(ctx),
        ctx.reference_nodes,
        &templates,
        &path,
    )? {
        files.push(EmittedFile::new(path, page));
    }
    let path = at("requirements.md");
    if let Some(page) = agent_requirements_page(&view, &templates, &path)? {
        files.push(EmittedFile::new(path, page));
    }
    Ok(files)
}
