//! The `requirements` generator: the requirement ledger as `requirements.toon`, for tools.
//! People read the ledger in the explorer (`docs-site`); the human `requirements.md` page is
//! retired.
//!
//! The page is the shared `templates/requirements/requirements.toon.mustache`, rendered over
//! the rows read off the docs view (`metaobjects_codegen::plan`'s docs page builders). A model
//! declaring no `requirement.*` node gets no file. A project's own
//! `templates/requirements/requirements.toon.mustache` wins over the shipped one.

use metaobjects_codegen::generator::{EmittedFile, GenContext, GenError, Generator};
use metaobjects_codegen::plan::{DocsTemplates, requirements_toon_page, view_of};

/// Bump when the emitted text changes shape, so a stored skip key never survives it.
const FORMAT: u32 = 1;

/// Where a project's own templates live, from the project root.
const TEMPLATE_DIR: &str = "templates/requirements";
const TOON_FILE: &str = "requirements.toon";

/// The requirements generator.
#[derive(Debug, Clone, Copy, Default)]
pub struct RequirementsGenerator;

impl Generator for RequirementsGenerator {
    fn name(&self) -> &str {
        "requirements"
    }

    fn identity(&self) -> String {
        format!("requirements:{FORMAT}")
    }

    fn extra_inputs(&self) -> Vec<String> {
        vec![TEMPLATE_DIR.to_string()]
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        let templates = DocsTemplates::new(ctx);
        let page = requirements_toon_page(&view_of(ctx), &templates)?;
        Ok(page
            .map(|text| EmittedFile::new(TOON_FILE, text))
            .into_iter()
            .collect())
    }
}
