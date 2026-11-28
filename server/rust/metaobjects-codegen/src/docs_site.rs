//! `docs-site`: the model explorer, one browser app over the project's docs view, written with
//! no Node on the path (the Rust side of TypeScript's `docsSiteFile()`, `output: "app"`, and of
//! the JVM's `DocsSiteGenerator`; every port writes the same bytes).
//!
//! It builds the docs view from the model this run loaded ([`metaobjects::docs_view::build`]),
//! lists the files generated for each node (`generatedBy` and `sourceNode`, from
//! [`GenContext::generated_files`]: this run's, and the ones the hash manifest records outside
//! it), and writes, under `site/` (the `subDir` option; `""` writes at the output root):
//!
//! ```text
//! index.html, assets/explorer-app.js,          the app: the same bytes in every port, from the
//! assets/cytoscape.min.js,                     repository's explorer-app/ (synced into this
//! assets/3d-force-graph.min.js                 crate by scripts/sync-explorer-app.sh)
//! assets/explorer.css, assets/explorer.js      the theme, or the project's owned copy
//! explorer-model.js                            the docs view, the prompt texts, the title, the
//!                                              footer and any owned templates, as one script
//! explorer-stamp.js                            the model's hash, which the open app polls
//! explorer.json                                the docs view itself, byte for byte
//! ```
//!
//! The engine runs it after every other generator ([`Generator::reads_run_output`]), so a write
//! run and `verify` list the same files. Outside a run it lists what the hash manifest records.
//!
//! Options: `subDir` (default `site`); `title` (default: the project directory's name); `stamp`
//! (footer text, default none, so the site depends on the model alone); `prompts` (a directory,
//! relative to the project, holding prompt `.mustache` sources outside the metadata directories
//! and `templates/`); `verifyFile` (a `verify --format json` payload whose requirement rows the
//! explorer shows); `routesFile` (the routes the application mounts, `[{ node, method, path }]`
//! with `node` a resolution key).
//!
//! The site builder is engine, not an ejectable generator (the shared registry's `docs-site`
//! exemption): what an adopter changes is the theme. A project that owns it has its
//! `codegen/docs-site/assets/explorer.css`, `assets/explorer.js` and
//! `templates/explorer-*.mustache` used in place of the shipped ones.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use metaobjects::collection::Collection;
use metaobjects::docs_view;
use metaobjects::node::{NodeId, Tree};
use serde_json::Value;

use crate::generator::{EmittedFile, GenContext, GenError, Generator, Options, unknown_options};
use crate::hashes::HashManifest;
use crate::sha256::sha256_hex;

/// Bump when the emitted text changes shape, so a stored skip key never survives it.
const FORMAT: u32 = 1;
/// The failure of this generator.
const ERR_DOCS_SITE: &str = "ERR_DOCS_SITE";

const NAME: &str = "docs-site";
const OPTION_SUB_DIR: &str = "subDir";
const OPTION_TITLE: &str = "title";
const OPTION_STAMP: &str = "stamp";
const OPTION_PROMPTS: &str = "prompts";
const OPTION_VERIFY_FILE: &str = "verifyFile";
const OPTION_ROUTES_FILE: &str = "routesFile";
const OPTIONS: &[&str] = &[
    OPTION_SUB_DIR,
    OPTION_TITLE,
    OPTION_STAMP,
    OPTION_PROMPTS,
    OPTION_VERIFY_FILE,
    OPTION_ROUTES_FILE,
];

/// The default sub-directory of the output the site is written under.
pub const DEFAULT_SUB_DIR: &str = "site";
/// Where an owned explorer theme lives, under the project (TypeScript's `OWNED_DOCS_SITE_DIR`).
pub const OWNED_DOCS_SITE_DIR: &str = "codegen/docs-site";
/// The project's templates directory, searched for prompt sources.
const TEMPLATES_DIR: &str = "templates";
/// The gen-state directory, under the project, whose manifest lists files outside a run.
const GEN_STATE_DIR: &str = ".metaobjects/.gen-state";
/// The title when the project directory has no name.
const DEFAULT_TITLE: &str = "Metadata";
/// The attribute naming a prompt's text.
const ATTR_TEXT_REF: &str = "textRef";
const MUSTACHE: &str = ".mustache";

/// The data files the app reads, beside its shell.
pub const MODEL_FILE: &str = "explorer-model.js";
pub const STAMP_FILE: &str = "explorer-stamp.js";
pub const VIEW_FILE: &str = "explorer.json";

const ASSETS: &str = "assets/";

/// The app's files and this crate's copy of each (`explorer-app/`, synced from the repository
/// root's): every port ships the same bytes (TypeScript's `EXPLORER_APP_FILES`).
pub const APP_FILES: &[(&str, &str)] = &[
    ("index.html", include_str!("../explorer-app/index.html")),
    (
        "assets/explorer-app.js",
        include_str!("../explorer-app/assets/explorer-app.js"),
    ),
    (
        "assets/explorer.css",
        include_str!("../explorer-app/assets/explorer.css"),
    ),
    (
        "assets/explorer.js",
        include_str!("../explorer-app/assets/explorer.js"),
    ),
    (
        "assets/cytoscape.min.js",
        include_str!("../explorer-app/assets/cytoscape.min.js"),
    ),
    (
        "assets/3d-force-graph.min.js",
        include_str!("../explorer-app/assets/3d-force-graph.min.js"),
    ),
];

/// The theme pair a project may own (`assets/` under the owned docs-site directory).
pub const THEME_ASSETS: &[&str] = &["explorer.css", "explorer.js"];

/// The templates an owned theme may replace; the app uses an owned one in place of its own.
pub const TEMPLATE_NAMES: &[&str] = &[
    "explorer-head.mustache",
    "explorer-foot.mustache",
    "explorer-card.mustache",
    "explorer-overview.html.mustache",
    "explorer-map.html.mustache",
    "explorer-object.html.mustache",
    "explorer-node.html.mustache",
    "explorer-prompt.html.mustache",
    "explorer-prompts.html.mustache",
    "explorer-requirements.html.mustache",
    "explorer-requirement.html.mustache",
    "explorer-matrix.html.mustache",
    "explorer-trace.html.mustache",
    "explorer-gaps.html.mustache",
    "explorer-api.html.mustache",
    "explorer-model.html.mustache",
    "explorer-package.html.mustache",
];

/// The docs-site generator, as shipped (no options).
#[derive(Debug, Clone, Copy, Default)]
pub struct DocsSiteGenerator;

/// The generator as a project configured it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DocsSite {
    pub sub_dir: Option<String>,
    pub title: Option<String>,
    pub stamp: Option<String>,
    pub prompts: Option<String>,
    pub verify_file: Option<String>,
    pub routes_file: Option<String>,
}

impl Generator for DocsSiteGenerator {
    fn name(&self) -> &str {
        NAME
    }

    fn identity(&self) -> String {
        DocsSite::default().identity()
    }

    fn extra_inputs(&self) -> Vec<String> {
        DocsSite::default().extra_inputs()
    }

    fn reads_run_output(&self) -> bool {
        true
    }

    fn model_inputs(&self, tree: &Tree, root: NodeId, collection: &Collection) -> Vec<PathBuf> {
        DocsSite::default().model_inputs(tree, root, collection)
    }

    fn configure(&self, options: &Options) -> Result<Box<dyn Generator>, GenError> {
        Ok(Box::new(DocsSite::from_options(options)?))
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        DocsSite::default().generate(ctx)
    }
}

impl Generator for DocsSite {
    fn name(&self) -> &str {
        NAME
    }

    fn identity(&self) -> String {
        format!("{NAME}:{FORMAT}:{self:?}")
    }

    /// The owned theme, `templates/`, the prompts directory and the verify and routes files are
    /// read beside the model (ADR-0064), and so is each prompt text the model names
    /// ([`Generator::model_inputs`]): editing one regenerates. The hash manifest is not an
    /// input here: the whole-run skip already re-runs when a recorded file changes or goes.
    fn extra_inputs(&self) -> Vec<String> {
        let mut inputs = vec![OWNED_DOCS_SITE_DIR.to_string(), TEMPLATES_DIR.to_string()];
        inputs.extend(self.prompts.clone());
        inputs.extend(self.verify_file.clone());
        inputs.extend(self.routes_file.clone());
        inputs
    }

    fn reads_run_output(&self) -> bool {
        true
    }

    /// Every path a prompt's `@textRef` may be read from, in every directory searched.
    fn model_inputs(&self, tree: &Tree, root: NodeId, collection: &Collection) -> Vec<PathBuf> {
        let dirs = self.prompt_dirs(collection);
        let mut files = BTreeSet::new();
        let mut stack = vec![root];
        while let Some(id) = stack.pop() {
            if let Some(r) = tree.attr(id, ATTR_TEXT_REF).and_then(Value::as_str) {
                files.extend(prompt_candidates(r, &dirs).into_iter().flatten());
            }
            stack.extend(tree.children(id).iter().copied());
        }
        files.into_iter().collect()
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        let project = &ctx.collection.config_dir;
        let verify = self
            .verify_file
            .as_deref()
            .map(|f| read_json(&project.join(f)))
            .transpose()?;
        let routes = self
            .routes_file
            .as_deref()
            .map(|f| read_json(&project.join(f)))
            .transpose()?;
        let recorded;
        let files = match ctx.generated_files {
            Some(f) => Some(f),
            None => {
                let m = HashManifest::load(&project.join(GEN_STATE_DIR));
                recorded = m.existed().then(|| m.entries().clone());
                recorded.as_ref()
            }
        };
        let manifest = files.map(|f| Value::Object(f.clone()));
        let view = docs_view::build_with_naming(
            ctx.tree,
            ctx.root,
            verify.as_ref(),
            manifest.as_ref(),
            routes.as_ref(),
            &metaobjects::naming::NamingRegistry::builtin(),
            &ctx.collection.physical_naming,
        );
        let owned = project.join(OWNED_DOCS_SITE_DIR);
        let title = self.title.clone().unwrap_or_else(|| {
            project.file_name().map_or_else(
                || DEFAULT_TITLE.to_string(),
                |n| n.to_string_lossy().into_owned(),
            )
        });
        let texts = read_prompt_texts(&view, &self.prompt_dirs(ctx.collection));
        let site = emit(&SiteInput {
            view: &view,
            title: &title,
            footer: self.stamp.as_deref().unwrap_or_default(),
            texts: &texts,
            assets_dir: Some(owned.join("assets")).filter(|d| d.is_dir()),
            templates_dir: Some(owned.join(TEMPLATES_DIR)).filter(|d| d.is_dir()),
        })?;
        let prefix = match self.sub_dir.as_deref().unwrap_or(DEFAULT_SUB_DIR) {
            "" => String::new(),
            dir => format!("{dir}/"),
        };
        Ok(site
            .into_iter()
            .map(|(path, text)| EmittedFile::new(format!("{prefix}{path}"), text))
            .collect())
    }
}

impl DocsSite {
    /// The generator from a project's options for it.
    pub fn from_options(options: &Options) -> Result<Self, GenError> {
        if options.keys().any(|k| !OPTIONS.contains(&k.as_str())) {
            return Err(unknown_options(NAME, options, OPTIONS));
        }
        let text = |key: &str| -> Result<Option<String>, GenError> {
            match options.get(key) {
                None => Ok(None),
                Some(Value::String(s)) => Ok(Some(s.clone())),
                Some(other) => Err(GenError::new(
                    ERR_DOCS_SITE,
                    format!("the generator {NAME} takes \"{key}\" as a string, got {other}"),
                )),
            }
        };
        Ok(Self {
            sub_dir: text(OPTION_SUB_DIR)?.map(|s| s.trim_end_matches('/').to_string()),
            title: text(OPTION_TITLE)?,
            stamp: text(OPTION_STAMP)?,
            prompts: text(OPTION_PROMPTS)?,
            verify_file: text(OPTION_VERIFY_FILE)?,
            routes_file: text(OPTION_ROUTES_FILE)?,
        })
    }

    /// Where prompt `.mustache` sources are looked for: the directories the model was loaded
    /// from, the project's `templates/` and the `prompts` directory, each once.
    fn prompt_dirs(&self, collection: &Collection) -> Vec<PathBuf> {
        let project = &collection.config_dir;
        let mut dirs: Vec<PathBuf> = Vec::new();
        let mut add = |d: PathBuf| {
            if d.is_dir() && !dirs.contains(&d) {
                dirs.push(d);
            }
        };
        for root in &collection.source_roots {
            add(if root.is_dir() {
                root.clone()
            } else {
                root.parent().map(Path::to_path_buf).unwrap_or_default()
            });
        }
        add(project.join(TEMPLATES_DIR));
        if let Some(p) = &self.prompts {
            add(project.join(p));
        }
        dirs
    }
}

fn read_json(path: &Path) -> Result<Value, GenError> {
    let text = std::fs::read_to_string(path).map_err(|e| {
        GenError::new(
            ERR_DOCS_SITE,
            format!("{NAME}: could not read {}: {e}", path.display()),
        )
    })?;
    serde_json::from_str(&text).map_err(|e| {
        GenError::new(
            ERR_DOCS_SITE,
            format!("{NAME}: {} is not JSON: {e}", path.display()),
        )
    })
}

/// What the site is built from.
pub struct SiteInput<'a> {
    /// The docs view ([`docs_view::build`]).
    pub view: &'a Value,
    /// The project's name, as the header and the home page print it.
    pub title: &'a str,
    /// Printed in every footer; `""` for none.
    pub footer: &'a str,
    /// Prompt text by template node id.
    pub texts: &'a BTreeMap<String, String>,
    /// An owned theme directory (holding `explorer.css`, `explorer.js`).
    pub assets_dir: Option<PathBuf>,
    /// An owned templates directory.
    pub templates_dir: Option<PathBuf>,
}

/// Every file of the site, site-relative, in write order.
pub fn emit(input: &SiteInput<'_>) -> Result<Vec<(String, String)>, GenError> {
    let mut files: Vec<(String, String)> = Vec::new();
    for (path, text) in APP_FILES {
        let theme = path
            .strip_prefix(ASSETS)
            .is_some_and(|a| THEME_ASSETS.contains(&a));
        if !theme {
            files.push(((*path).to_string(), (*text).to_string()));
        }
    }
    for asset in THEME_ASSETS {
        let path = format!("{ASSETS}{asset}");
        let text = match read_if_present(input.assets_dir.as_deref(), asset)? {
            Some(owned) => owned,
            None => app_file(&path).to_string(),
        };
        files.push((path, text));
    }
    let mut templates = BTreeMap::new();
    for name in TEMPLATE_NAMES {
        if let Some(owned) = read_if_present(input.templates_dir.as_deref(), name)? {
            templates.insert((*name).to_string(), owned);
        }
    }
    let (script, stamp) = model_script(
        input.title,
        input.footer,
        input.texts,
        &templates,
        input.view,
    );
    files.push((MODEL_FILE.to_string(), script));
    files.push((STAMP_FILE.to_string(), docs_view::stamp_script(&stamp)));
    files.push((VIEW_FILE.to_string(), docs_view::serialize(input.view)));
    Ok(files)
}

/// This crate's copy of an app file.
fn app_file(path: &str) -> &'static str {
    APP_FILES
        .iter()
        .find(|(p, _)| *p == path)
        .map(|(_, t)| *t)
        .unwrap_or_default()
}

fn read_if_present(dir: Option<&Path>, name: &str) -> Result<Option<String>, GenError> {
    let Some(p) = dir.map(|d| d.join(name)).filter(|p| p.is_file()) else {
        return Ok(None);
    };
    std::fs::read_to_string(&p).map(Some).map_err(|e| {
        GenError::new(
            ERR_DOCS_SITE,
            format!("{NAME}: could not read {}: {e}", p.display()),
        )
    })
}

/// The app's data script and the stamp it carries: the first 16 hex digits of the SHA-256 of
/// the payload ([`docs_view::model_payload`]). The same bytes as TypeScript's
/// `explorerModelScript`.
pub fn model_script(
    title: &str,
    footer: &str,
    texts: &BTreeMap<String, String>,
    templates: &BTreeMap<String, String>,
    view: &Value,
) -> (String, String) {
    let payload = docs_view::model_payload(title, footer, texts, templates, view);
    let stamp = sha256_hex(payload.as_bytes())[..16].to_string();
    (docs_view::model_script(&stamp, &payload), stamp)
}

/// Each prompt's `.mustache` text from the directories its `@textRef` resolves in, by template
/// node id. A ref that is absolute or climbs out with `..` is not read, so a model cannot pull
/// an arbitrary file into a published page.
pub fn read_prompt_texts(view: &Value, dirs: &[PathBuf]) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for n in view["nodes"].as_array().into_iter().flatten() {
        let mut text_ref = None;
        for a in n["attrs"].as_array().into_iter().flatten() {
            if a["name"] == ATTR_TEXT_REF
                && let Some(v) = a["value"].as_str()
            {
                text_ref = Some(v);
            }
        }
        let Some(candidates) = text_ref.and_then(|r| prompt_candidates(r, dirs)) else {
            continue;
        };
        for p in candidates {
            if let Ok(text) = std::fs::read_to_string(&p) {
                if let Some(id) = n["id"].as_str() {
                    out.insert(id.to_string(), text);
                }
                break;
            }
        }
    }
    out
}

/// Where a `@textRef` is looked for, in search order: `<dir>/<ref>.mustache` for each of
/// `dirs`. `None` for a ref that is absolute or climbs out with `..`, which is never read.
fn prompt_candidates(r: &str, dirs: &[PathBuf]) -> Option<Vec<PathBuf>> {
    let segments: Vec<&str> = r.split(['/', '\\']).collect();
    let unsafe_ref = Path::new(r).is_absolute()
        || r.starts_with('/')
        || r.starts_with('\\')
        || segments.iter().any(|s| s.is_empty() || *s == "..");
    if unsafe_ref {
        return None;
    }
    Some(
        dirs.iter()
            .map(|d| {
                let mut p = d.clone();
                for (i, s) in segments.iter().enumerate() {
                    if i == segments.len() - 1 {
                        p.push(format!("{s}{MUSTACHE}"));
                    } else {
                        p.push(s);
                    }
                }
                p
            })
            .collect(),
    )
}
