//! The `shared-model` generator: a publisher's flattened shared-model artifact and the
//! manifest that pins it (FR-023 §4.3), the pair a consumer's `meta deps sync` copies into its
//! own repository and verifies.
//!
//! Writes two files at the output root: `<name>.metaobjects.json` (one canonical-JSON
//! `metadata.root` document holding the selected top-level nodes) and `metaobjects.pkg.json`
//! (the manifest: name, version, `metamodelVersion`, the artifact's file name and sha256, and
//! the sorted packages and nodes). The selection, the closure check and both files' bytes are
//! `metaobjects::shared_model`'s; this generator decides only which files may contribute and
//! which version is published, which is why an owned copy changes those and nothing a consumer
//! checks. The bytes are pinned by `fixtures/shared-model-conformance` and identical in every
//! port.
//!
//! Opt-in: it runs only when the project's generator list names it, with its options:
//!
//! ```json
//! { "generators": [{ "name": "shared-model", "options": { "name": "acme-common", "include": ["acme::common::**"] } }] }
//! ```
//!
//! - `name` (required): the dependency key a consumer syncs under, and the artifact's basename.
//! - `include` (required): scope patterns (`acme::platform::**`) of the top-level nodes to
//!   publish. `exclude` is applied after it. `template.*` is never published.
//! - `requirements` (default `false`): also publish the selected `requirement.*` nodes, so a
//!   consumer can inherit them.
//! - `files`: which of the project's own metadata files may contribute, relative to the
//!   project root. Default: every metadata file of the project (a dependency's artifact is
//!   never one).
//! - `version`: the published version. Default: the nearest `Cargo.toml` `[package]` (or
//!   `[workspace.package]`) version, or `package.json` version, at or above the project root.
//!
//! The files load on their own, as a consumer loads the artifact, so a file that extends a
//! shipped library's node cannot be among them: name the files that stand alone in `files`. A
//! selection that cannot be published (empty, not closed under references, or needing
//! vocabulary a consumer's toolchain does not ship) fails the run naming why.

use std::path::{Path, PathBuf};

use metaobjects::providers::default_registry;
use metaobjects::shared_model::{SharedModelInput, build_shared_model, render_shared_model_files};
use metaobjects_codegen::generator::{
    EmittedFile, GenContext, GenError, Generator, Options, unknown_options,
};
use serde_json::Value;

/// Bump when the emitted text changes shape, so a stored skip key never survives it.
const FORMAT: u32 = 1;
const NAME: &str = "shared-model";
/// The failure of this generator.
const ERR_SHARED_MODEL: &str = "ERR_SHARED_MODEL";

const OPTION_NAME: &str = "name";
const OPTION_INCLUDE: &str = "include";
const OPTION_EXCLUDE: &str = "exclude";
const OPTION_REQUIREMENTS: &str = "requirements";
const OPTION_FILES: &str = "files";
const OPTION_VERSION: &str = "version";
const OPTIONS: &[&str] = &[
    OPTION_NAME,
    OPTION_INCLUDE,
    OPTION_EXCLUDE,
    OPTION_REQUIREMENTS,
    OPTION_FILES,
    OPTION_VERSION,
];

const CARGO_MANIFEST: &str = "Cargo.toml";
const PACKAGE_JSON: &str = "package.json";

/// The shared-model generator, before a project configures it: running it is an error.
#[derive(Debug, Clone, Copy, Default)]
pub struct SharedModelGenerator;

/// The generator as a project configured it.
#[derive(Debug, Clone)]
pub struct ConfiguredSharedModel {
    model_name: String,
    include: Vec<String>,
    exclude: Vec<String>,
    requirements: bool,
    files: Option<Vec<String>>,
    version: Option<String>,
}

fn fail(message: impl Into<String>) -> GenError {
    GenError::new(ERR_SHARED_MODEL, message)
}

fn string_list(options: &Options, key: &str) -> Result<Option<Vec<String>>, GenError> {
    match options.get(key) {
        None => Ok(None),
        Some(Value::Array(items)) => items
            .iter()
            .map(|v| {
                v.as_str().map(str::to_string).ok_or_else(|| {
                    fail(format!(
                        "the generator {NAME} takes \"{key}\" as a list of strings, got {v}"
                    ))
                })
            })
            .collect::<Result<Vec<_>, _>>()
            .map(Some),
        Some(other) => Err(fail(format!(
            "the generator {NAME} takes \"{key}\" as a list of strings, got {other}"
        ))),
    }
}

fn string_option(options: &Options, key: &str) -> Result<Option<String>, GenError> {
    match options.get(key) {
        None => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(other) => Err(fail(format!(
            "the generator {NAME} takes \"{key}\" as a string, got {other}"
        ))),
    }
}

impl Generator for SharedModelGenerator {
    fn name(&self) -> &str {
        NAME
    }

    fn identity(&self) -> String {
        format!("{NAME}:{FORMAT}")
    }

    fn configure(&self, options: &Options) -> Result<Box<dyn Generator>, GenError> {
        if options.keys().any(|k| !OPTIONS.contains(&k.as_str())) {
            return Err(unknown_options(NAME, options, OPTIONS));
        }
        let model_name = string_option(options, OPTION_NAME)?
            .filter(|s| !s.is_empty())
            .ok_or_else(|| fail(format!("the generator {NAME} needs \"{OPTION_NAME}\", the dependency key a consumer syncs under")))?;
        let include = string_list(options, OPTION_INCLUDE)?
            .filter(|l| !l.is_empty())
            .ok_or_else(|| fail(format!("the generator {NAME} needs \"{OPTION_INCLUDE}\", the scope patterns of the nodes to publish")))?;
        let requirements = match options.get(OPTION_REQUIREMENTS) {
            None => false,
            Some(Value::Bool(b)) => *b,
            Some(other) => {
                return Err(fail(format!(
                    "the generator {NAME} takes \"{OPTION_REQUIREMENTS}\" as a boolean, got {other}"
                )));
            }
        };
        Ok(Box::new(ConfiguredSharedModel {
            model_name,
            include,
            exclude: string_list(options, OPTION_EXCLUDE)?.unwrap_or_default(),
            requirements,
            files: string_list(options, OPTION_FILES)?,
            version: string_option(options, OPTION_VERSION)?,
        }))
    }

    fn generate(&self, _ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        Err(fail(format!(
            "the generator {NAME} needs the options \"{OPTION_NAME}\" and \"{OPTION_INCLUDE}\" \
             on its entry in the project's generator list"
        )))
    }
}

/// A static `version = "..."` in the `[package]` (or `[workspace.package]`) table of a
/// `Cargo.toml`, or `None` (no such table, or `version.workspace = true`). `[package]` wins.
pub fn cargo_version(text: &str) -> Option<String> {
    let mut in_table = false;
    let mut found: Option<(u8, String)> = None;
    let mut rank = 0u8;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            let header = line.split('#').next().unwrap_or(line).trim_end();
            let table = header.strip_prefix('[').and_then(|h| h.strip_suffix(']'));
            rank = match table.map(str::trim) {
                Some("package") => 2,
                Some("workspace.package") => 1,
                _ => 0,
            };
            in_table = rank > 0;
            continue;
        }
        if !in_table {
            continue;
        }
        let Some(rest) = line.strip_prefix("version") else {
            continue;
        };
        let Some(value) = rest.trim_start().strip_prefix('=') else {
            continue;
        };
        let value = value.trim();
        let quoted = value
            .strip_prefix('"')
            .and_then(|v| v.split('"').next())
            .or_else(|| value.strip_prefix('\'').and_then(|v| v.split('\'').next()));
        if let Some(v) = quoted
            && found.as_ref().is_none_or(|(r, _)| *r < rank)
        {
            found = Some((rank, v.to_string()));
        }
    }
    found.map(|(_, v)| v)
}

/// `(version, file it came from)` for the nearest `Cargo.toml` or `package.json` version
/// walking up from `start`; `None` when there is none.
fn nearest_version(start: &Path) -> Option<(String, PathBuf)> {
    for dir in start.ancestors() {
        let cargo = dir.join(CARGO_MANIFEST);
        if let Some(v) = std::fs::read_to_string(&cargo)
            .ok()
            .as_deref()
            .and_then(cargo_version)
        {
            return Some((v, cargo));
        }
        let package = dir.join(PACKAGE_JSON);
        if let Some(v) = std::fs::read_to_string(&package)
            .ok()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|j| {
                j.get(OPTION_VERSION)
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
        {
            return Some((v, package));
        }
    }
    None
}

impl ConfiguredSharedModel {
    fn files(&self, project_root: &Path, own_files: &[PathBuf]) -> Vec<PathBuf> {
        match &self.files {
            Some(files) => files.iter().map(|f| project_root.join(f)).collect(),
            None => own_files.to_vec(),
        }
    }
}

impl Generator for ConfiguredSharedModel {
    fn name(&self) -> &str {
        NAME
    }

    fn identity(&self) -> String {
        format!(
            "{NAME}:{FORMAT}:{}:{:?}:{:?}:{}:{:?}:{:?}",
            self.model_name,
            self.include,
            self.exclude,
            self.requirements,
            self.files,
            self.version
        )
    }

    /// The version comes from a manifest at or above the project root when no `version` is
    /// given, and that file can lie outside the project, where no skip key can hash it: a run
    /// that publishes with an inferred version is never skipped (ADR-0064 section 3).
    fn cacheable(&self) -> bool {
        self.version.is_some()
    }

    /// The configured `files`, project-relative. The project's own files (the default) are
    /// the model's inputs already.
    fn extra_inputs(&self) -> Vec<String> {
        self.files.clone().unwrap_or_default()
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        let project_root = &ctx.collection.config_dir;
        let files = self.files(project_root, &ctx.collection.own_files);
        if files.is_empty() {
            return Err(fail(format!(
                "{NAME}(\"{}\"): no source files to load; pass option \"{OPTION_FILES}\" or \
                 declare the project's metadata sources",
                self.model_name
            )));
        }
        let mut sources = Vec::with_capacity(files.len());
        for f in &files {
            let text = std::fs::read_to_string(f).map_err(|e| {
                fail(format!(
                    "{NAME}(\"{}\"): reading {}: {e}",
                    self.model_name,
                    f.display()
                ))
            })?;
            sources.push((f.to_string_lossy().into_owned(), text));
        }
        let registry = default_registry().map_err(|e| fail(e.to_string()))?;
        let model = build_shared_model(
            &SharedModelInput {
                name: self.model_name.clone(),
                sources,
                include: self.include.clone(),
                exclude: self.exclude.clone(),
                requirements: self.requirements,
            },
            &registry,
        )
        .map_err(|e| fail(e.message))?;
        // Resolved after the selection passed every check, so a model that cannot be
        // published says so before a missing version does.
        let version = match &self.version {
            Some(v) => v.clone(),
            None => nearest_version(project_root).map(|(v, _)| v).ok_or_else(|| {
                fail(format!(
                    "{NAME}(\"{}\"): no version available; pass option \"{OPTION_VERSION}\", or run \
                     in a project with a {CARGO_MANIFEST} or {PACKAGE_JSON} version at or above the \
                     project root",
                    self.model_name
                ))
            })?,
        };
        let rendered = render_shared_model_files(&model, &version);
        Ok(vec![
            EmittedFile::new(rendered.artifact.0, rendered.artifact.1),
            EmittedFile::new(rendered.manifest.0, rendered.manifest.1),
        ])
    }
}
