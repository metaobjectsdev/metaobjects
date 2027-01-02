//! The run engine: load, plan, skip, render, write.
//!
//! One run is five stages, each timed the way a load is (`LoadTimings`, no thresholds):
//!
//! | stage    | what it does |
//! |----------|--------------|
//! | `load`   | resolve the project, read its files, load and validate the model |
//! | `plan`   | hash the model and every input into the skip key; read the manifest |
//! | `skip`   | when the key matches the stored one, check every recorded file still has the bytes the last run left |
//! | `render` | run the generators (in memory) |
//! | `write`  | write only files whose bytes changed; save the manifest once; store the key |
//!
//! A run that skips records `load`, `plan` and `skip` only: it renders nothing and writes
//! nothing, not even the manifest or the stored key (ADR-0064).
//!
//! [`verify`] is the same pipeline with the last stage swapped: it renders in memory and
//! compares with disk (`compare`), and writes nothing at all.

use std::collections::{BTreeMap, HashSet};

use serde_json::{Map, Value};
use std::path::{Path, PathBuf};
use std::time::Instant;

use metaobjects::config::ApiGuardMode;
use metaobjects::config::VerifyRequirementsVerified;
use metaobjects::errors::{ERR_UNKNOWN_ATTR, ERR_UNKNOWN_SUBTYPE, ERR_UNKNOWN_TYPE, MetaError};
use metaobjects::model_rules::{
    ModelRuleContext, ModelRulesCheckResult, ModelView, check_model_rules,
};
use metaobjects::naming::{NamingCtx, NamingRegistry, strip_package};
use metaobjects::node::{NodeId, Tree};
use metaobjects::providers::Provider;
use metaobjects::renames_check::{RenamesCheckOptions, check_renames};
use metaobjects::requirement_check::{
    RequirementCheckResult, RequirementDiagnostic, RequirementScanOptions, check_requirements,
    scan_requirements, summarise_requirements,
};
use metaobjects::requirement_results::read_junit_results;
use metaobjects::rules_check::{Diagnostic, RulesCheckResult, Severity, check_rules};
use metaobjects::sources::{CONFIG_FILE, DEFAULT_METAOBJECTS_DIR};
use metaobjects::timing::LoadTimings;
use metaobjects::validate::util::ObjectIndex;
use metaobjects::{old_names_of, validate::renamed_from::RENAMED_FROM_KEY_NAME};

use crate::edit_note::differs_in_note_alone;
use crate::fingerprint::{
    self, ABSENT, InputEntry, KIND_CONFIG, KIND_ENGINE, KIND_EXTRA, KIND_FLAG, KIND_GENERATOR,
    KIND_MODEL, KIND_TOOL, StoredFingerprint, build_model_tree, fold, hash_file, hash_tree,
    hash_tree_except,
};
use crate::generator::{
    ERR_GEN_STRINGIFIED_OBJECT, ERR_OUT_DIR, ERR_PATH_COLLISION, ERR_ROW_CHECK_UNSUPPORTED,
    ERR_TENANCY_UNSUPPORTED, EmittedFile, GenContext, GenError, Generator,
};
use crate::generator_list;
use crate::hashes::{HASHES_DIR, HashManifest, content_hash};
use crate::port_gaps;
use crate::project::{LoadedProject, load_project_with};
use crate::sha256::sha256_hex;

pub const STAGE_LOAD: &str = "load";
pub const STAGE_PLAN: &str = "plan";
pub const STAGE_SKIP: &str = "skip";
pub const STAGE_RENDER: &str = "render";
pub const STAGE_WRITE: &str = "write";
pub const STAGE_COMPARE: &str = "compare";

/// The gen-state directory beneath a project's `.metaobjects`.
pub const GEN_STATE_DIR: &str = ".gen-state";

/// Advisory code emitted by `verify` when `service-routes` is wired and `api.guard` is absent
/// in `.metaobjects/config.json` (ADR-0066 Amendment 1 §1).
pub const WARN_ROUTES_UNGUARDED: &str = "WARN_ROUTES_UNGUARDED";

/// The hash of this engine's own sources and the loader's, taken when it was built.
pub const ENGINE_SOURCE_HASH: &str = env!("METAOBJECTS_ENGINE_SOURCE_HASH");

/// What one run was asked to do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunOptions {
    /// Where project discovery starts (the nearest `.metaobjects/config.json` upward).
    pub start_dir: PathBuf,
    /// A project root named outright (`--project`), skipping discovery.
    pub project_dir: Option<PathBuf>,
    /// The output directory, relative to the project root unless absolute; it must lie
    /// inside the project.
    pub out_dir: PathBuf,
    /// Render even when the skip key matches (`--force`).
    pub force: bool,
    /// Load strictly (ADR-0023).
    pub strict: bool,
    /// Object names the run is limited to. Such a run never skips and never stores a key.
    pub entities: Vec<String>,
    /// Generator names to run; `None` runs them all.
    pub generators: Option<Vec<String>>,
    /// Raise `WARN_REQUIREMENT_NOTHING_IMPLEMENTS` to an error (`--require-implementers`).
    pub require_implementers: bool,
    /// Raise `WARN_REQUIREMENT_LIVE_NOT_VERIFIED` to an error (`--require-verified`).
    pub require_verified: bool,
    /// JUnit XML test results files (`--requirement-results <file>`, repeatable).
    pub requirement_results: Vec<PathBuf>,
    /// The project's own metamodel providers, composed after the built-in ones for every load.
    pub providers: Vec<Provider>,
}

impl RunOptions {
    pub fn new(start_dir: impl Into<PathBuf>) -> Self {
        Self {
            start_dir: start_dir.into(),
            project_dir: None,
            out_dir: PathBuf::from("generated"),
            force: false,
            strict: false,
            entities: Vec::new(),
            generators: None,
            require_implementers: false,
            require_verified: false,
            requirement_results: Vec::new(),
            providers: Vec::new(),
        }
    }

    /// Load the project these options name, with its own providers. With none, an unknown
    /// word's error also says where a provider goes.
    pub fn load(&self) -> Result<LoadedProject, Vec<MetaError>> {
        load_project_with(
            &self.start_dir,
            self.project_dir.as_deref(),
            self.strict,
            &self.providers,
        )
        .map_err(|mut errors| {
            if self.providers.is_empty() {
                say_where_a_provider_goes(&mut errors);
            }
            errors
        })
    }
}

/// A word no provider registers is either a typo or the project's own vocabulary with nowhere
/// to be registered. The last such error carries one more line saying where that is; its code
/// and the rest of its message stay as they were.
fn say_where_a_provider_goes(errors: &mut [MetaError]) {
    let unknown_word = [ERR_UNKNOWN_TYPE, ERR_UNKNOWN_SUBTYPE, ERR_UNKNOWN_ATTR];
    if let Some(e) = errors
        .iter_mut()
        .rev()
        .find(|e| unknown_word.contains(&e.code))
    {
        e.message.push_str(PROVIDER_HINT);
    }
}

const PROVIDER_HINT: &str = "\n  If this word is your project's own, register it with a metamodel provider: \
     `cargo meta eject --provider` writes codegen/providers.rs for it.";

/// How the run ended, when it did not fail.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// The skip key matched: nothing was rendered or written.
    Skipped,
    /// The generators ran and the files were reconciled with disk.
    Generated,
}

/// What a run did to each file.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FileCounts {
    /// Files that did not exist before.
    pub created: usize,
    /// Files whose bytes changed.
    pub overwritten: usize,
    /// Files whose fresh bytes equal what is on disk, left untouched.
    pub unchanged: usize,
    /// Generated files no longer emitted, removed.
    pub removed: usize,
}

/// What a run did to one file it changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChangeKind {
    Created,
    Updated,
    Removed,
}

/// One entry of the change report: a file the run created, rewrote or removed. A file whose
/// bytes did not change is not in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    /// The file's path from the project root, `/`-separated.
    pub path: String,
    pub kind: ChangeKind,
}

impl Change {
    fn new(path: &str, kind: ChangeKind) -> Self {
        Self {
            path: path.to_string(),
            kind,
        }
    }
}

/// The result of a run that did not fail.
#[derive(Debug, Clone)]
pub struct RunReport {
    pub outcome: Outcome,
    /// `load`, `plan`, `skip`, `render`, `write`, in the order they ran.
    pub timings: LoadTimings,
    /// The load's own phases and validation passes.
    pub load_timings: LoadTimings,
    pub files: FileCounts,
    /// The change report: every file the run created, rewrote or removed, in the order it
    /// did so. Empty when the run skipped or nothing changed.
    pub changes: Vec<Change>,
    /// The output directory, from the project root.
    pub out_rel: String,
    /// Whether the manifest was rewritten.
    pub manifest_written: bool,
    /// Why the run did not skip, when it did not.
    pub no_skip_reason: Option<&'static str>,
    /// Warnings from the load, the config and the run.
    pub warnings: Vec<String>,
    /// The project root the run used.
    pub project_root: PathBuf,
}

impl RunReport {
    /// The directories directly under the output directory that hold a changed file, sorted.
    /// The generators write one crate per directory, so this is the list of crates a build
    /// has to look at again (`cargo check -p <each>`); every other crate is byte-identical.
    pub fn changed_roots(&self) -> Vec<String> {
        let prefix = format!("{}/", self.out_rel);
        let mut roots: Vec<String> = self
            .changes
            .iter()
            .filter_map(|c| c.path.strip_prefix(&prefix))
            .filter_map(|rest| rest.split_once('/').map(|(root, _)| root.to_string()))
            .collect();
        roots.sort_unstable();
        roots.dedup();
        roots
    }
}

/// The files a run would not touch because a person changed them.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Refusal {
    /// Files the run emits whose bytes on disk are not what a run wrote (edited by hand, or
    /// never recorded). They were not overwritten.
    pub edited: Vec<String>,
    /// Recorded files the run no longer emits that were edited by hand. They were not deleted.
    pub orphans: Vec<String>,
    /// What to say after the orphan message: one sentence per renamed object whose old name
    /// is in an orphan's file name ([`renamed_object_notes`]), else empty.
    pub rename_notes: String,
}

impl Refusal {
    pub fn is_empty(&self) -> bool {
        self.edited.is_empty() && self.orphans.is_empty()
    }
}

/// Why a run failed.
#[derive(Debug)]
pub enum RunError {
    /// The project did not resolve or the model did not load.
    Load(Vec<MetaError>),
    /// A generator failed.
    Generator(GenError),
    /// Existing files are not what a previous run left (hand-edited, or unrecorded), so
    /// they were left alone. The rest of the run completed, and no skip key was stored.
    Refused(Refusal),
    /// The project switched on `verify.requirements.levels`, `levelOne` or `answered`, and the
    /// requirement gate reports these errors (ADR-0057 Amendment 3). Nothing was written.
    Requirements(Vec<RequirementDiagnostic>),
    /// The project's generator list (`metaobjects.config.json`) is wrong.
    GeneratorList(String),
    /// A file could not be read or written.
    Io(String),
}

impl std::fmt::Display for RunError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RunError::Load(errors) => {
                for (i, e) in errors.iter().enumerate() {
                    if i > 0 {
                        writeln!(f)?;
                    }
                    write!(f, "{e}")?;
                }
                Ok(())
            }
            RunError::Generator(e) => write!(f, "{e}"),
            RunError::Requirements(errors) => {
                for (i, d) in errors.iter().enumerate() {
                    if i > 0 {
                        writeln!(f)?;
                    }
                    write!(f, "{d}")?;
                }
                Ok(())
            }
            RunError::Refused(r) => {
                if !r.edited.is_empty() {
                    write!(
                        f,
                        "refused to overwrite {} file(s) that differ from what the last run wrote \
                         (edited by hand, or not recorded in {DEFAULT_METAOBJECTS_DIR}/{GEN_STATE_DIR}/.hashes/): {}. \
                         Restore them, or delete them to generate them afresh.",
                        r.edited.len(),
                        r.edited.join(", ")
                    )?;
                }
                if !r.edited.is_empty() && !r.orphans.is_empty() {
                    writeln!(f)?;
                }
                if !r.orphans.is_empty() {
                    write!(
                        f,
                        "{} generated file(s) are no longer generated but have been edited by hand, \
                         so they were NOT deleted: {}. Delete each one, or, if what produced \
                         it was renamed, move your edits into the newly generated file first and \
                         then delete it (regeneration cannot follow a rename).{}",
                        r.orphans.len(),
                        r.orphans.join(", "),
                        r.rename_notes
                    )?;
                }
                Ok(())
            }
            RunError::GeneratorList(m) | RunError::Io(m) => write!(f, "{m}"),
        }
    }
}

impl std::error::Error for RunError {}

/// The words of an identifier or a file name: `OrderLine.queries.ts` and `order_line` share
/// two.
fn words_of(name: &str) -> String {
    let mut spaced = String::with_capacity(name.len() + 8);
    let mut previous = ' ';
    for c in name.chars() {
        if c.is_ascii_uppercase() && (previous.is_ascii_lowercase() || previous.is_ascii_digit()) {
            spaced.push(' ');
        }
        spaced.push(c);
        previous = c;
    }
    let words: Vec<&str> = spaced
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    format!(" {} ", words.join(" ").to_ascii_lowercase())
}

/// One sentence per renamed root-level object whose old name is in one of the file names. A
/// name holding two of them (`CustomerOrder.ts` for `Customer` and `CustomerOrder`) counts
/// for the longest.
fn renamed_object_notes(tree: &Tree, root: NodeId, paths: &[String]) -> String {
    let mut renamed: Vec<(String, String)> = Vec::new();
    for &node in tree.children(root).iter() {
        for old in old_names_of(tree, node, RENAMED_FROM_KEY_NAME) {
            let Some(old) = old.first() else {
                continue;
            };
            renamed.push((
                words_of(strip_package(old)),
                format!(
                    " '{old}' was renamed to '{}': its files are now generated under that name.",
                    tree.resolution_key(node)
                ),
            ));
        }
    }
    let mut notes: Vec<&str> = Vec::new();
    for path in paths {
        let file = words_of(path.rsplit('/').next().unwrap_or(path));
        let held = || renamed.iter().filter(|(words, _)| file.contains(words));
        let longest = held().map(|(words, _)| words.len()).max();
        for (words, note) in held() {
            if Some(words.len()) == longest && !notes.contains(&note.as_str()) {
                notes.push(note);
            }
        }
    }
    notes.concat()
}

fn rel_key(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    Some(
        rel.components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/"),
    )
}

/// Collapse `.` and `..` lexically (the out dir need not exist yet).
fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other),
        }
    }
    out
}

fn io_error(what: &str, path: &Path, e: &std::io::Error) -> RunError {
    RunError::Io(format!("{what} {}: {e}", path.display()))
}

/// The owned generator crate (`cargo meta eject`). Every source in it is an input of every
/// run, so editing any of them regenerates (ADR-0064, `owned-generator-edited`).
pub const OWNED_DIR: &str = "codegen";
/// What in [`OWNED_DIR`] is not an input: cargo's build output, and the lockfile cargo
/// itself rewrites.
pub const OWNED_NOT_INPUTS: &[&str] = &["target", "Cargo.lock"];
/// Where `cargo meta eject` puts the owned copies.
pub const OWNED_GENERATORS_DIR: &str = "codegen/generators";
/// The owned crate's manifest; its presence is what makes a project "own its generators".
pub const OWNED_MANIFEST: &str = "codegen/Cargo.toml";
/// The owned crate's generator list.
pub const OWNED_MAIN: &str = "codegen/main.rs";
/// The owned crate's metamodel providers, as `eject --provider` writes them.
pub const OWNED_PROVIDERS: &str = "codegen/providers.rs";

/// The crate directories [`ENGINE_SOURCE_HASH`] was taken over, as `build.rs` hashed them
/// (`metaobjects-codegen` and `metaobjects`). A path dependency on one of them is the engine,
/// counted once as such; any other directory is hashed, `metaobjects-render` included.
const ENGINE_CRATE_DIRS: &str = env!("METAOBJECTS_ENGINE_CRATE_DIRS");

/// What in a path dependency's directory is not an input: cargo's build output and VCS state.
const PATH_DEPENDENCY_NOT_INPUTS: &[&str] = &["target", ".git"];

/// Every crate the owned crate reaches through a `path` dependency (a linked or source
/// checkout: a pack's generators, a sibling crate of the adopter's), followed through each
/// one's own manifest and through the workspace a `workspace = true` dependency inherits
/// from, by the content of its directory. Its version does not move when its code does, and
/// cargo rebuilds the owned binary from it, so an edit there changes what the owned
/// generators emit. An engine crate is left out (see [`ENGINE_CRATE_DIRS`]); a registry or git
/// dependency is named by `codegen/Cargo.toml` itself, which the key already hashes.
fn path_dependency_entries(owned_manifest: &Path) -> Vec<InputEntry> {
    let engine: HashSet<PathBuf> = std::env::split_paths(ENGINE_CRATE_DIRS).collect();
    let mut entries = Vec::new();
    // Every manifest queued so far, by canonical path: each is scanned once.
    let mut queued: HashSet<PathBuf> = HashSet::new();
    // Every crate directory already hashed: a crate is one entry however it is reached.
    let mut hashed: HashSet<PathBuf> = HashSet::new();
    let mut queue = Vec::new();
    let mut enqueue = |manifest: PathBuf, queue: &mut Vec<(PathBuf, String)>| -> String {
        let manifest = std::fs::canonicalize(&manifest).unwrap_or(manifest);
        let text = std::fs::read_to_string(&manifest).unwrap_or_default();
        if queued.insert(manifest.clone()) {
            queue.push((manifest, text.clone()));
        }
        text
    };
    enqueue(owned_manifest.to_path_buf(), &mut queue);
    while let Some((manifest, text)) = queue.pop() {
        let base = manifest.parent().unwrap_or(Path::new("."));
        let deps = manifest_dependencies(&text);
        if deps.inherits_workspace
            && let Some(root) = workspace_root_manifest(base)
        {
            // The inherited entries' paths live in the root's `[workspace.dependencies]`.
            enqueue(root, &mut queue);
        }
        for rel in deps.paths {
            let dir = base.join(&rel);
            let dir = std::fs::canonicalize(&dir).unwrap_or(dir);
            if engine.contains(&dir) || !hashed.insert(dir.clone()) {
                continue;
            }
            let dep_text = enqueue(dir.join("Cargo.toml"), &mut queue);
            let name = manifest_package_name(&dep_text).unwrap_or(rel);
            // A crate with no manifest: cargo will fail on it; until it exists, its absence
            // is the input.
            let hash = if dep_text.is_empty() {
                ABSENT.to_string()
            } else {
                hash_tree_except(&dir, PATH_DEPENDENCY_NOT_INPUTS)
            };
            entries.push(InputEntry::new(
                KIND_GENERATOR,
                format!("path-dependency:{name}"),
                hash,
            ));
        }
    }
    entries
}

/// The nearest `Cargo.toml` at or above `dir` that declares `[workspace]`.
fn workspace_root_manifest(dir: &Path) -> Option<PathBuf> {
    dir.ancestors().map(|d| d.join("Cargo.toml")).find(|m| {
        std::fs::read_to_string(m)
            .is_ok_and(|t| logical_lines(&t).iter().any(|l| l == "[workspace]"))
    })
}

/// What a manifest's build-relevant dependency tables say.
struct ManifestDependencies {
    /// The `path` of every dependency, as written (relative to the manifest's directory).
    paths: Vec<String>,
    /// Whether any dependency inherits its declaration from the workspace (`workspace = true`).
    inherits_workspace: bool,
}

/// The dependencies a `Cargo.toml` declares in a table the build reads: `[dependencies]`,
/// `[build-dependencies]`, their `target.*`, `workspace` and `[dependencies.<name>]` forms,
/// `[patch.*]` and `[replace]`. Dev-dependencies are not built into the owned binary. A scan
/// over logical lines (a multi-line inline table or array is one), not a TOML parser.
fn manifest_dependencies(text: &str) -> ManifestDependencies {
    let mut out = ManifestDependencies {
        paths: Vec::new(),
        inherits_workspace: false,
    };
    let mut in_dependencies = false;
    for line in logical_lines(text).iter().map(String::as_str) {
        if line.starts_with('[') {
            let header = line.trim_matches(|c| c == '[' || c == ']').trim();
            let first = header.split('.').next().map(str::trim);
            in_dependencies = header == "replace"
                || first == Some("patch")
                || header
                    .split('.')
                    .any(|s| matches!(s.trim(), "dependencies" | "build-dependencies"));
            continue;
        }
        if !in_dependencies {
            continue;
        }
        if let Some(path) = toml_key_string(line, "path") {
            out.paths.push(path);
        }
        if toml_key_value(line, "workspace").is_some_and(|v| v.starts_with("true")) {
            out.inherits_workspace = true;
        }
    }
    out
}

/// The `[package]` name a `Cargo.toml` declares.
fn manifest_package_name(text: &str) -> Option<String> {
    let mut in_package = false;
    for line in logical_lines(text).iter().map(String::as_str) {
        if line.starts_with('[') {
            in_package = line == "[package]";
        } else if in_package && let Some(name) = toml_key_string(line, "name") {
            return Some(name);
        }
    }
    None
}

/// The logical lines of a TOML text: comments stripped, each trimmed, and the physical lines
/// of an inline table or array still open at a line's end joined onto it with a space.
fn logical_lines(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut depth = 0i32;
    for raw in text.lines() {
        let line = strip_toml_comment(raw).trim();
        depth += unquoted(line).fold(0, |d, (_, c)| match c {
            '{' | '[' => d + 1,
            '}' | ']' => d - 1,
            _ => d,
        });
        if !current.is_empty() {
            current.push(' ');
        }
        current.push_str(line);
        if depth <= 0 {
            depth = 0;
            out.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        out.push(current);
    }
    out
}

/// The characters of one TOML line that sit outside any string, with their byte offsets.
fn unquoted(line: &str) -> impl Iterator<Item = (usize, char)> + '_ {
    let mut quote: Option<char> = None;
    let mut escaped = false;
    line.char_indices().filter(move |&(_, c)| {
        match quote {
            Some('"') if escaped => escaped = false,
            Some('"') if c == '\\' => escaped = true,
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if c == '"' || c == '\'' => quote = Some(c),
            None => return true,
        }
        false
    })
}

/// One TOML line without its trailing comment (a `#` outside any string).
fn strip_toml_comment(line: &str) -> &str {
    match unquoted(line).find(|&(_, c)| c == '#') {
        Some((i, _)) => &line[..i],
        None => line,
    }
}

/// The raw text after `key =` on one TOML line, whether the line is `key = v` or an inline
/// table holding it (`dep = { path = "v", ... }`). Occurrences inside strings are skipped.
fn toml_key_value<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let ident = |c: char| c.is_alphanumeric() || c == '_' || c == '-';
    unquoted(line).find_map(|(i, _)| {
        let bounded = !line[..i].chars().next_back().is_some_and(ident);
        let after = line[i..].strip_prefix(key)?;
        if !bounded || after.chars().next().is_some_and(ident) {
            return None;
        }
        after.trim_start().strip_prefix('=').map(str::trim_start)
    })
}

/// The string value of `key` on one TOML line: a basic string (`"v"`, with `\\` and `\"`
/// unescaped) or a literal one (`'v'`).
fn toml_key_string(line: &str, key: &str) -> Option<String> {
    let value = toml_key_value(line, key)?;
    if let Some(rest) = value.strip_prefix('\'') {
        return rest.find('\'').map(|end| rest[..end].to_string());
    }
    let rest = value.strip_prefix('"')?;
    let mut out = String::new();
    let mut chars = rest.chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => return Some(out),
            '\\' => out.push(chars.next()?),
            other => out.push(other),
        }
    }
    None
}

/// A generator the run applies: one the host offered, or the one an entry's options
/// constructed in its place.
enum Selected<'g> {
    Offered(&'g dyn Generator),
    Configured(Box<dyn Generator>),
}

impl<'g> std::ops::Deref for Selected<'g> {
    type Target = dyn Generator + 'g;

    fn deref(&self) -> &Self::Target {
        match self {
            Selected::Offered(g) => *g,
            Selected::Configured(g) => g.as_ref(),
        }
    }
}

/// Everything a run knows before it renders: the loaded model, where the files go, the
/// manifest and the skip key.
struct Prepared<'g> {
    loaded: LoadedProject,
    project_root: PathBuf,
    out_dir: PathBuf,
    out_rel: String,
    gen_state: PathBuf,
    manifest: HashManifest,
    selected: Vec<Selected<'g>>,
    /// Whether `service-routes` is wired in the project's list or this run's selection.
    transport_wired: bool,
    cacheable: bool,
    key: String,
    stored: Option<StoredFingerprint>,
    warnings: Vec<String>,
    timings: LoadTimings,
    provided_packages: generator_list::ProvidedPackages,
}

impl Prepared<'_> {
    /// The manifest key of a generated file: its path from the project root.
    fn key_of(&self, file: &EmittedFile) -> String {
        format!("{}/{}", self.out_rel, file.path)
    }

    /// Whether every recorded file still has the bytes the last successful run left, under
    /// the same key: the whole "nothing changed" answer.
    fn unchanged_since_last_run(&self) -> bool {
        self.stored.as_ref().is_some_and(|s| {
            s.key == self.key
                && fingerprint::output_hashes(&self.manifest, &self.project_root).as_ref()
                    == Some(&s.outputs)
        })
    }

    /// Recorded files under the output directory that this run did not emit, with the hash
    /// the manifest holds for each.
    fn not_emitted(&self, emitted: &HashSet<String>) -> Vec<(String, String)> {
        let prefix = format!("{}/", self.out_rel);
        self.manifest
            .records()
            .filter(|(k, _)| k.starts_with(&prefix) && !emitted.contains(*k))
            .map(|(k, h)| (k.to_string(), h.to_string()))
            .collect()
    }
}

/// A run limited to some objects or some generators cannot tell a file nobody emits any
/// more from a file the rest of the run would emit, so it neither sweeps nor reports extras.
fn narrowed(opts: &RunOptions) -> bool {
    !opts.entities.is_empty() || opts.generators.is_some()
}

fn prepare<'g>(
    opts: &RunOptions,
    generators: &'g [Box<dyn Generator>],
) -> Result<Prepared<'g>, RunError> {
    let mut timings = LoadTimings::default();

    // load
    let start = Instant::now();
    let loaded = opts.load().map_err(RunError::Load)?;
    timings.add_phase(STAGE_LOAD, start.elapsed());
    let project_root = loaded.collection.config_dir.clone();
    let mut warnings = loaded.collection.warnings.clone();
    warnings.extend(loaded.result.warnings.iter().map(ToString::to_string));

    // plan
    let start = Instant::now();
    // The project's own list narrows what the host offers; `--generators` narrows it again,
    // but only within the list, so a flag never runs what the project left out.
    let project_cfg =
        generator_list::read_config(&project_root).map_err(RunError::GeneratorList)?;
    let entries = project_cfg.as_ref().map(|c| c.generators.clone());
    let provided_map = project_cfg.map(|c| c.provided_packages).unwrap_or_default();
    let listed = entries.as_deref().map(generator_list::names);
    if let Some(names) = &listed {
        let available: Vec<&str> = generators.iter().map(|g| g.name()).collect();
        generator_list::check(names, &available).map_err(RunError::GeneratorList)?;
    }
    if let (Some(listed), Some(flagged)) = (&listed, &opts.generators)
        && let Some(out) = flagged.iter().find(|n| !listed.contains(n))
    {
        return Err(RunError::GeneratorList(format!(
            "the generator {out} is not in the \"generators\" list of {}; the project runs: {}",
            generator_list::GENERATOR_LIST_FILE,
            listed.join(", ")
        )));
    }
    // With no list, an opt-in generator never runs, and a flag naming it says so.
    if listed.is_none()
        && let Some(flagged) = &opts.generators
        && let Some(out) = flagged.iter().find(|n| !generator_list::runs_unlisted(n))
    {
        let scaffold = if out == generator_list::TRANSPORT {
            " (`cargo meta init --transport` writes a list with it)"
        } else {
            ""
        };
        return Err(RunError::GeneratorList(format!(
            "the generator {out} is opt-in and runs only when the project's {} lists it; add it \
             there{scaffold}",
            generator_list::GENERATOR_LIST_FILE,
        )));
    }
    // An entry with options constructs its generator from them, and that one runs in the
    // offered generator's place; a generator refuses an option it does not take.
    let mut selected: Vec<Selected<'g>> = Vec::with_capacity(generators.len());
    for g in generators {
        let in_list = match &listed {
            Some(l) => l.iter().any(|n| n == g.name()),
            None => generator_list::runs_unlisted(g.name()),
        };
        let flagged = opts
            .generators
            .as_ref()
            .is_none_or(|names| names.iter().any(|n| n == g.name()));
        if !in_list {
            continue;
        }
        let options = entries
            .as_deref()
            .and_then(|es| es.iter().find(|e| e.name == g.name()))
            .map(|e| &e.options)
            .filter(|o| !o.is_empty());
        // Every listed entry's options are checked, even on a run `--generators` narrows, so
        // a misspelt option fails the first run rather than the first one that includes it.
        let chosen = match options {
            Some(o) => Selected::Configured(g.configure(o).map_err(RunError::Generator)?),
            None => Selected::Offered(g.as_ref()),
        };
        if flagged {
            selected.push(chosen);
        }
    }
    let transport_wired = listed
        .as_ref()
        .is_some_and(|l| l.iter().any(|n| n == generator_list::TRANSPORT))
        || selected
            .iter()
            .any(|g| g.name() == generator_list::TRANSPORT);
    let out_dir = normalize(&if opts.out_dir.is_absolute() {
        opts.out_dir.clone()
    } else {
        project_root.join(&opts.out_dir)
    });
    let out_rel = rel_key(&normalize(&project_root), &out_dir).ok_or_else(|| {
        RunError::Generator(GenError::new(
            ERR_OUT_DIR,
            format!(
                "the output directory {} is outside the project {}; the hash manifest keys every file by its path from the project root",
                out_dir.display(),
                project_root.display()
            ),
        ))
    })?;
    if out_rel.is_empty() {
        return Err(RunError::Generator(GenError::new(
            ERR_OUT_DIR,
            format!(
                "the output directory {} is the project root; it must be a sub-directory of the project, because the shared hash manifest keys every port's files and the stale-file sweep may only touch files under a prefix this port owns",
                out_dir.display()
            ),
        )));
    }
    let gen_state = project_root
        .join(DEFAULT_METAOBJECTS_DIR)
        .join(GEN_STATE_DIR);
    let mut manifest = HashManifest::load(&gen_state);
    // The model's root-level objects decide which package's manifest file records a path.
    // ADR-0039 sanctioned own: a top-level scan of the loader ROOT, as in `build_model_tree`.
    let tree = &loaded.result.tree;
    manifest.set_objects(
        tree.own_children(loaded.result.root)
            .iter()
            .filter(|&&c| tree.node(c).type_name == "object")
            .map(|&c| (tree.node(c).name.clone(), tree.effective_package(c)))
            .collect(),
    );
    let model = build_model_tree(&loaded.result.tree, loaded.result.root);
    let cacheable = selected.iter().all(|g| g.cacheable());
    let mut entries = vec![
        InputEntry::new(
            KIND_TOOL,
            "fingerprint-format",
            fingerprint::FINGERPRINT_FORMAT.to_string(),
        ),
        InputEntry::new(KIND_TOOL, "engine-version", env!("CARGO_PKG_VERSION")),
        InputEntry::new(KIND_ENGINE, "metaobjects-codegen", ENGINE_SOURCE_HASH),
        InputEntry::new(
            KIND_CONFIG,
            "project-config",
            hash_file(&project_root.join(DEFAULT_METAOBJECTS_DIR).join(CONFIG_FILE)),
        ),
        InputEntry::new(KIND_MODEL, "model", model.model.clone()),
        InputEntry::new(KIND_FLAG, "out", out_rel.clone()),
        InputEntry::new(KIND_FLAG, "strict", opts.strict.to_string()),
    ];
    let mut names: Vec<&str> = selected.iter().map(|g| g.name()).collect();
    names.sort_unstable();
    entries.push(InputEntry::new(KIND_FLAG, "generators", names.join(",")));
    for g in &selected {
        entries.push(InputEntry::new(
            KIND_GENERATOR,
            g.name(),
            sha256_hex(g.identity().as_bytes()),
        ));
        for extra in g.extra_inputs() {
            let digest = hash_tree(&project_root.join(&extra));
            entries.push(InputEntry::new(KIND_EXTRA, extra, digest));
        }
        for file in g.model_inputs(tree, loaded.result.root, &loaded.collection) {
            let name = file.strip_prefix(&project_root).unwrap_or(&file);
            let name = name.to_string_lossy().replace('\\', "/");
            entries.push(InputEntry::new(KIND_EXTRA, name, hash_file(&file)));
        }
    }
    // The owned generator crate, whole: the generator list is the adopter's file and may pull
    // in any module beside it (`mod util;`), so naming the files the scaffold writes would
    // leave an edit to the rest unseen and the skip stale.
    if project_root.join(OWNED_MANIFEST).is_file() {
        entries.push(InputEntry::new(
            KIND_EXTRA,
            OWNED_DIR,
            hash_tree_except(&project_root.join(OWNED_DIR), OWNED_NOT_INPUTS),
        ));
        entries.extend(path_dependency_entries(&project_root.join(OWNED_MANIFEST)));
    }
    let dep_depth = out_rel.split('/').filter(|s| !s.is_empty()).count() + 1;
    let provided_packages = generator_list::ProvidedPackages {
        packages: provided_map,
        dep_prefix: "../".repeat(dep_depth),
    };
    if !provided_packages.is_empty() {
        entries.push(InputEntry::new(
            KIND_CONFIG,
            "provided-packages",
            sha256_hex(provided_packages.fingerprint_text().as_bytes()),
        ));
    }
    let key = fold(&entries);
    let stored = fingerprint::read_stored(&gen_state);
    timings.add_phase(STAGE_PLAN, start.elapsed());

    Ok(Prepared {
        loaded,
        project_root,
        out_dir,
        out_rel,
        gen_state,
        manifest,
        selected,
        transport_wired,
        cacheable,
        key,
        stored,
        warnings,
        timings,
        provided_packages,
    })
}

/// A file a generator emitted, with the name of the generator that emitted it.
struct Rendered {
    file: EmittedFile,
    generated_by: String,
}

/// The generators whose output reads or writes rows. The others (types, names, the client, prompts,
/// docs) keep running, because nothing they emit reads or writes a row.
const DATA_ACCESS_GENERATORS: &[&str] = &["repository", "service", "service-routes"];

/// ADR-0072 section 6: a project that sets `tenancy` gets no unscoped data access from this port.
/// ADR-0073: one that sets `api.rowCheck: on` gets no policy that was never asked about the row.
fn refuse_data_access(p: &Prepared<'_>) -> Result<(), RunError> {
    let config = &p.loaded.collection.config;
    if !config.tenancy_set && !config.api_row_check_on() {
        return Ok(());
    }
    let named: Vec<&str> = p
        .selected
        .iter()
        .map(|g| g.name())
        .filter(|n| DATA_ACCESS_GENERATORS.contains(n))
        .collect();
    if named.is_empty() {
        return Ok(());
    }
    let (code, setting) = if config.tenancy_set {
        (ERR_TENANCY_UNSUPPORTED, "tenancy")
    } else {
        (ERR_ROW_CHECK_UNSUPPORTED, "api.rowCheck")
    };
    Err(RunError::Generator(GenError::new(
        code,
        port_gaps::stop(setting, &named),
    )))
}

/// Run the selected generators in memory. Two files claiming one path is an error. A
/// generator that reads the run's output runs after every other, and sees what they
/// emitted plus what the manifest records outside this run.
fn render(p: &mut Prepared<'_>, opts: &RunOptions) -> Result<Vec<Rendered>, RunError> {
    let start = Instant::now();
    refuse_data_access(p)?;
    let mut ctx = GenContext {
        tree: &p.loaded.result.tree,
        root: p.loaded.result.root,
        entities: &opts.entities,
        collection: &p.loaded.collection,
        reference_nodes: &p.loaded.reference_nodes,
        generated_files: None,
        provided_packages: (!p.provided_packages.is_empty()).then_some(&p.provided_packages),
        registry: &p.loaded.registry,
    };
    let mut emitted: Vec<Rendered> = Vec::new();
    let emit = |g: &Selected<'_>, ctx: &GenContext<'_>, out: &mut Vec<Rendered>| {
        let files = g.generate(ctx).map_err(RunError::Generator)?;
        out.extend(files.into_iter().map(|file| Rendered {
            file,
            generated_by: g.name().to_string(),
        }));
        Ok::<(), RunError>(())
    };
    for g in p.selected.iter().filter(|g| !g.reads_run_output()) {
        emit(g, &ctx, &mut emitted)?;
    }
    let readers: Vec<&Selected<'_>> = p.selected.iter().filter(|g| g.reads_run_output()).collect();
    let run_files;
    if !readers.is_empty() {
        run_files = generated_files(p, opts, &emitted);
        ctx.generated_files = Some(&run_files);
        for g in readers {
            emit(g, &ctx, &mut emitted)?;
        }
    }
    let mut seen: HashSet<&str> = HashSet::with_capacity(emitted.len());
    for r in &emitted {
        if !seen.insert(r.file.path.as_str()) {
            return Err(RunError::Generator(GenError::new(
                ERR_PATH_COLLISION,
                format!("two generated files claim the path {}", r.file.path),
            )));
        }
    }
    // Text an object was turned into reads `[object Object]`. It often still compiles, so it
    // is refused by name here, before anything is written or compared, in gen and verify alike.
    let stringified: Vec<String> = emitted
        .iter()
        .filter(|r| has_stringified_object(&r.file.content))
        .map(|r| format!("{} (generator \"{}\")", r.file.path, r.generated_by))
        .collect();
    if !stringified.is_empty() && !model_mentions(ctx.tree, ctx.root, STRINGIFIED_OBJECT) {
        return Err(RunError::Generator(GenError::new(
            ERR_GEN_STRINGIFIED_OBJECT,
            format!(
                "generated output contains \"[object Object]\", which no string in the model carries, \
                 so none of this run's files were written: {}. \
                 A generator turned an object into text where code belongs; build the text with the code writer instead.",
                stringified.join("; ")
            ),
        )));
    }
    p.timings.add_phase(STAGE_RENDER, start.elapsed());
    Ok(emitted)
}

/// What JavaScript writes for an object turned into text without a `toString` of its own.
const STRINGIFIED_OBJECT: &str = "[object Object]";

/// `[object Object]` anywhere but as the exact quoted string literal, which is code on purpose
/// (the emitted query-string encoder mirrors JavaScript's).
fn has_stringified_object(text: &str) -> bool {
    text.match_indices(STRINGIFIED_OBJECT).any(|(at, _)| {
        let before = text[..at].ends_with('"');
        let after = text[at + STRINGIFIED_OBJECT.len()..].starts_with('"');
        !before && !after
    })
}

/// True when a string value `id` or a node under it declares contains `text`, so output
/// carrying it may be the model's own prose (an `@description`, a requirement counterexample).
/// Walks every node's own attrs (ADR-0039: each node is visited, so an inherited value is read
/// on its declaring node).
fn model_mentions(tree: &metaobjects::Tree, id: metaobjects::NodeId, text: &str) -> bool {
    tree.own_attrs(id)
        .any(|(_, attr)| value_mentions(&attr.value, text))
        || tree
            .own_children(id)
            .iter()
            .any(|&child| model_mentions(tree, child, text))
}

fn value_mentions(value: &Value, text: &str) -> bool {
    match value {
        Value::String(s) => s.contains(text),
        Value::Array(items) => items.iter().any(|v| value_mentions(v, text)),
        Value::Object(map) => map.values().any(|v| value_mentions(v, text)),
        _ => false,
    }
}

/// The generated files a reader of the run's output sees: every manifest entry that names
/// its generator and node, less the ones this run owns (under its output directory, unless
/// the run is narrowed and cannot tell), then this run's own files.
fn generated_files(
    p: &Prepared<'_>,
    opts: &RunOptions,
    emitted: &[Rendered],
) -> Map<String, Value> {
    let prefix = format!("{}/", p.out_rel);
    let narrowed = narrowed(opts);
    let mut out = Map::new();
    for (key, _) in p.manifest.records() {
        if !narrowed && key.starts_with(&prefix) {
            continue;
        }
        if let Some((by, node)) = p.manifest.provenance_of(key) {
            out.insert(key.to_string(), provenance(by, Some(node)));
        }
    }
    for r in emitted {
        out.insert(
            p.key_of(&r.file),
            provenance(&r.generated_by, r.file.source_node.as_deref()),
        );
    }
    out
}

fn provenance(generated_by: &str, source_node: Option<&str>) -> Value {
    let mut o = Map::new();
    o.insert("generatedBy".into(), Value::String(generated_by.into()));
    if let Some(n) = source_node {
        o.insert("sourceNode".into(), Value::String(n.into()));
    }
    Value::Object(o)
}

/// Run `generators` over the project: the whole pipeline.
pub fn run(opts: &RunOptions, generators: &[Box<dyn Generator>]) -> Result<RunReport, RunError> {
    let mut p = prepare(opts, generators)?;
    p.warnings.extend(port_gaps::word_warnings(&p.loaded));
    // Before the skip (a run with nothing to render must not pass either) and with the stored
    // key kept, so nothing on disk changes, records included.
    refuse_requirement_errors(&p.loaded)?;
    let load_timings = p.loaded.result.timings.clone();

    // skip
    let named = !opts.entities.is_empty();
    let mut no_skip_reason = if opts.force {
        Some("--force")
    } else if named {
        Some("entities were named")
    } else if !p.cacheable {
        Some("a generator is not cacheable")
    } else if p.manifest.is_legacy() {
        // A legacy single-file manifest is migrated by a run that writes (ADR-0064 Amendment 1).
        Some("the manifest is the legacy single file")
    } else {
        match &p.stored {
            None => Some("no stored key"),
            Some(s) if s.key != p.key => Some("an input changed"),
            Some(_) => None,
        }
    };
    if no_skip_reason.is_none() {
        let start = Instant::now();
        let unchanged = p.unchanged_since_last_run();
        p.timings.add_phase(STAGE_SKIP, start.elapsed());
        if unchanged {
            return Ok(RunReport {
                outcome: Outcome::Skipped,
                timings: p.timings,
                load_timings,
                files: FileCounts::default(),
                changes: Vec::new(),
                out_rel: p.out_rel,
                manifest_written: false,
                no_skip_reason: None,
                warnings: p.warnings,
                project_root: p.project_root,
            });
        }
        no_skip_reason = Some("a generated file changed or is missing");
    }

    // A run that goes on to write deletes the stored key first, so a failed or half-written
    // run is never mistaken for a current one. A named run leaves the full-run key alone.
    if !named {
        fingerprint::delete_stored(&p.gen_state);
    }

    let emitted = render(&mut p, opts)?;

    // write
    let start = Instant::now();
    let mut files = FileCounts::default();
    let mut changes: Vec<Change> = Vec::new();
    let mut refusal = Refusal::default();
    let mut known_dirs: HashSet<PathBuf> = HashSet::new();
    let mut written_hashes: BTreeMap<String, String> = BTreeMap::new();
    for r in &emitted {
        let f = &r.file;
        let key = p.key_of(f);
        let path = p.project_root.join(&key);
        let fresh_hash = content_hash(&f.content);
        match std::fs::read(&path) {
            Ok(disk) if disk == f.content.as_bytes() => {
                files.unchanged += 1;
                p.manifest.record(&key, &fresh_hash);
            }
            Ok(disk) => {
                let disk_hash = sha256_hex(&disk);
                if p.manifest.hash_of(&key) == Some(disk_hash.as_str()) {
                    std::fs::write(&path, &f.content)
                        .map_err(|e| io_error("writing", &path, &e))?;
                    files.overwritten += 1;
                    changes.push(Change::new(&key, ChangeKind::Updated));
                    p.manifest.record(&key, &fresh_hash);
                } else {
                    refusal.edited.push(key.clone());
                    continue;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if let Some(dir) = path.parent()
                    && known_dirs.insert(dir.to_path_buf())
                {
                    std::fs::create_dir_all(dir).map_err(|e| io_error("creating", dir, &e))?;
                }
                std::fs::write(&path, &f.content).map_err(|e| io_error("writing", &path, &e))?;
                files.created += 1;
                changes.push(Change::new(&key, ChangeKind::Created));
                p.manifest.record(&key, &fresh_hash);
            }
            Err(e) => return Err(io_error("reading", &path, &e)),
        }
        p.manifest
            .record_provenance(&key, &r.generated_by, f.source_node.as_deref());
        written_hashes.insert(key, fresh_hash);
    }

    // The orphan sweep. A generated file this run no longer emits (an object or a package
    // that went away) is removed when it is still exactly what a run wrote. One that was
    // edited by hand is never deleted: it stays, stays recorded, and fails the run by name,
    // as an edited file that is still emitted does. A file the manifest does not record is a
    // stranger and is never touched.
    if !narrowed(opts) {
        let emitted_keys: HashSet<String> = written_hashes
            .keys()
            .cloned()
            .chain(refusal.edited.iter().cloned())
            .collect();
        for (key, recorded) in p.not_emitted(&emitted_keys) {
            let path = p.project_root.join(&key);
            match std::fs::read(&path) {
                Ok(disk) if sha256_hex(&disk) == recorded => {
                    std::fs::remove_file(&path).map_err(|e| io_error("removing", &path, &e))?;
                    remove_empty_parents(&path, &p.out_dir);
                    p.manifest.remove(&key);
                    files.removed += 1;
                    changes.push(Change::new(&key, ChangeKind::Removed));
                }
                Ok(_) => refusal.orphans.push(key),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => p.manifest.remove(&key),
                Err(e) => return Err(io_error("reading", &path, &e)),
            }
        }
    }

    // The manifest is written once, and only when a record changed. It is written even when a
    // file was refused: every record in it is on disk.
    let manifest_written = p
        .manifest
        .save()
        .map_err(|e| io_error("writing", &p.gen_state.join(HASHES_DIR), &e))?;
    if !refusal.orphans.is_empty() {
        let result = &p.loaded.result;
        refusal.rename_notes = renamed_object_notes(&result.tree, result.root, &refusal.orphans);
    }
    if !refusal.is_empty() {
        return Err(RunError::Refused(refusal));
    }

    // Store the key only for a full run, with every generator cacheable.
    if !named && p.cacheable {
        let mut outputs: BTreeMap<String, String> = BTreeMap::new();
        for (key, _) in p.manifest.records() {
            let digest = match written_hashes.get(key) {
                Some(h) => h.clone(),
                None => std::fs::read(p.project_root.join(key))
                    .map(|b| sha256_hex(&b))
                    .unwrap_or_else(|_| ABSENT.to_string()),
            };
            outputs.insert(key.to_string(), digest);
        }
        fingerprint::write_stored(&p.gen_state, &p.key, &outputs)
            .map_err(|e| io_error("writing", &p.gen_state, &e))?;
    }
    p.timings.add_phase(STAGE_WRITE, start.elapsed());

    Ok(RunReport {
        outcome: Outcome::Generated,
        timings: p.timings,
        load_timings,
        files,
        changes,
        out_rel: p.out_rel,
        manifest_written,
        no_skip_reason,
        warnings: p.warnings,
        project_root: p.project_root,
    })
}

/// A generated file `verify` found on disk that no generator emits any more.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtraFile {
    pub path: String,
    /// It no longer has the bytes a run wrote, so `gen` will refuse to delete it.
    pub edited: bool,
}

/// What `verify` found. Nothing was written to get it.
#[derive(Debug, Clone)]
pub struct VerifyReport {
    /// False when the answer came from the stored key and the manifest alone (a local run
    /// with nothing changed since the last `gen`); true when the generators ran.
    pub rendered: bool,
    /// How many generated files were compared (recorded files, when nothing was rendered).
    pub checked: usize,
    /// Files whose bytes on disk differ from a fresh render.
    pub drifted: Vec<String>,
    /// Files that differ from a fresh render only in the note an earlier version wrote
    /// ([`crate::RETIRED_EDIT_NOTES`]). They fail the run like any other difference.
    pub outdated_notes: Vec<String>,
    /// Files a fresh render emits that are not on disk.
    pub missing: Vec<String>,
    /// Recorded files no generator emits any more. Never reported for a narrowed run.
    pub extra: Vec<ExtraFile>,
    pub timings: LoadTimings,
    pub warnings: Vec<String>,
    pub project_root: PathBuf,
    /// The business-rules gate (ADR-0066) over the loaded model. It does not depend on
    /// generated files, so it is part of every `verify`, rendered or not.
    pub rules: RulesCheckResult,
    /// The requirement gate (ADR-0057 + Amendment 2) over the loaded model. Runs on every
    /// `verify`, rendered or not.
    pub requirements: RequirementCheckResult,
    /// Advisory emitted when `service-routes` is wired and `api.guard` is absent in
    /// `.metaobjects/config.json` (ADR-0066 Amendment 1 §1). Never changes the exit code.
    pub routes_unguarded: Option<Diagnostic>,
    /// The model-rules gate (round 2 call 16(a)): each whole-model rule a provider registered
    /// (the bundled systems provider registers three, ADR-0070 Amendment 5), run once over the
    /// loaded model. Like the rules gate, part of every `verify`, rendered or not.
    pub model_rules: ModelRulesCheckResult,
    /// Old names no tool here renames (ADR-0076). Warnings only: never changes the exit code.
    pub renames: Vec<Diagnostic>,
}

impl VerifyReport {
    /// Whether the generated files match the model. The rules gate is separate: see
    /// [`VerifyReport::rules_failed`].
    pub fn in_sync(&self) -> bool {
        self.drifted.is_empty()
            && self.outdated_notes.is_empty()
            && self.missing.is_empty()
            && self.extra.is_empty()
    }

    /// Whether the rules gate has an error-severity finding (a warning never fails a run).
    pub fn rules_failed(&self) -> bool {
        self.rules.errors().next().is_some()
    }

    /// Whether the requirement gate has an error-severity finding or a results-file error.
    pub fn requirements_failed(&self) -> bool {
        self.requirements.has_errors()
    }

    /// Whether the model-rules gate has an error-severity finding (a warning never fails a run).
    pub fn model_rules_failed(&self) -> bool {
        self.model_rules.errors().next().is_some()
    }
}

/// Compare what the generators would write with what is on disk, in memory. Nothing is
/// written: no file, no manifest, no stored key, no temporary tree.
///
/// `opts.force` is `verify --full`: render even when the stored key says nothing changed.
/// The caller sets it when `CI` is set, so a build server always renders (ADR-0064).
pub fn verify(
    opts: &RunOptions,
    generators: &[Box<dyn Generator>],
) -> Result<VerifyReport, RunError> {
    let mut p = prepare(opts, generators)?;

    if !opts.force && !narrowed(opts) && p.cacheable {
        let start = Instant::now();
        let unchanged = p.unchanged_since_last_run();
        p.timings.add_phase(STAGE_SKIP, start.elapsed());
        if unchanged {
            let prefix = format!("{}/", p.out_rel);
            let checked = p
                .manifest
                .records()
                .filter(|(k, _)| k.starts_with(&prefix))
                .count();
            return Ok(VerifyReport {
                rendered: false,
                checked,
                drifted: Vec::new(),
                outdated_notes: Vec::new(),
                missing: Vec::new(),
                extra: Vec::new(),
                timings: p.timings,
                rules: rules_of(&p.loaded),
                requirements: requirements_of(&p.loaded, opts),
                routes_unguarded: routes_unguarded_of(&p.loaded, p.transport_wired),
                model_rules: model_rules_of(&p.loaded),
                renames: renames_of(&p.loaded),
                warnings: p.warnings,
                project_root: p.project_root,
            });
        }
    }

    let emitted = render(&mut p, opts)?;
    let start = Instant::now();
    let mut drifted = Vec::new();
    let mut outdated_notes = Vec::new();
    let mut missing = Vec::new();
    let mut emitted_keys: HashSet<String> = HashSet::with_capacity(emitted.len());
    for r in &emitted {
        let f = &r.file;
        let key = p.key_of(f);
        let path = p.project_root.join(&key);
        match std::fs::read(&path) {
            Ok(disk) if disk == f.content.as_bytes() => {}
            Ok(disk) if differs_in_note_alone(&disk, &f.content) => {
                outdated_notes.push(key.clone())
            }
            Ok(_) => drifted.push(key.clone()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => missing.push(key.clone()),
            Err(e) => return Err(io_error("reading", &path, &e)),
        }
        emitted_keys.insert(key);
    }
    // The gate reports exactly what `gen` would sweep, so "regenerate" is always the remedy
    // and can never loop: an unrecorded file is nobody's, and a recorded path already gone
    // from disk is forgotten by the next run without a word.
    let mut extra = Vec::new();
    if !narrowed(opts) {
        for (key, recorded) in p.not_emitted(&emitted_keys) {
            let path = p.project_root.join(&key);
            match std::fs::read(&path) {
                Ok(disk) => extra.push(ExtraFile {
                    edited: sha256_hex(&disk) != recorded,
                    path: key,
                }),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(io_error("reading", &path, &e)),
            }
        }
    }
    p.timings.add_phase(STAGE_COMPARE, start.elapsed());

    Ok(VerifyReport {
        rendered: true,
        checked: emitted.len(),
        drifted,
        outdated_notes,
        missing,
        extra,
        timings: p.timings,
        rules: rules_of(&p.loaded),
        requirements: requirements_of(&p.loaded, opts),
        routes_unguarded: routes_unguarded_of(&p.loaded, p.transport_wired),
        model_rules: model_rules_of(&p.loaded),
        renames: renames_of(&p.loaded),
        warnings: p.warnings,
        project_root: p.project_root,
    })
}

/// The rules gate over a loaded project, under the project's own `rules.*` settings.
fn rules_of(loaded: &LoadedProject) -> RulesCheckResult {
    let result = &loaded.result;
    let objects = ObjectIndex::build(&result.tree, result.root);
    check_rules(
        &result.tree,
        result.root,
        &objects,
        &loaded.collection.config.rules,
    )
}

/// The `@renamedFrom` advisories over a loaded project (ADR-0076).
pub fn renames_of(loaded: &LoadedProject) -> Vec<Diagnostic> {
    let result = &loaded.result;
    let collection = &loaded.collection;
    let naming = NamingRegistry::builtin();
    let objects = ObjectIndex::build(&result.tree, result.root);
    check_renames(
        &result.tree,
        result.root,
        &objects,
        &RenamesCheckOptions {
            rules: &collection.config.rules,
            guard_required: collection.config.api_guard() == Some(ApiGuardMode::Required),
            naming: NamingCtx::new(&naming, &collection.physical_naming),
        },
    )
}

/// The model-rules gate over a loaded project: every rule the load's providers registered.
/// This port reads no deploy settings (ADR-0070), so a rule sees none.
pub fn model_rules_of(loaded: &LoadedProject) -> ModelRulesCheckResult {
    let result = &loaded.result;
    let view = ModelView {
        tree: &result.tree,
        root: result.root,
        imported_packages: &loaded.collection.imported_packages,
        reference_nodes: &loaded.reference_nodes,
    };
    check_model_rules(&view, &result.model_rules, &ModelRuleContext::default())
}

/// The requirement gate alone, for a `verify` that runs no codegen comparison. `opts` gives
/// the project to load and the requirement switches.
pub fn verify_requirements(opts: &RunOptions) -> Result<RequirementCheckResult, Vec<MetaError>> {
    let loaded = opts.load()?;
    Ok(requirements_of(&loaded, opts))
}

/// Refuse a run while the requirement gate reports an error, in a project that switched on
/// `verify.requirements.levels`, `levelOne` or `answered` (ADR-0057 Amendment 3). The WHOLE
/// model is checked, whatever entities were named. Whether a live requirement's test has passed
/// is `verify`'s question: no test can have run on code that is not generated yet.
fn refuse_requirement_errors(loaded: &LoadedProject) -> Result<(), RunError> {
    let collection = &loaded.collection;
    let settings = &collection.config.rules;
    if !settings.refuses_before_generating() {
        return Ok(());
    }
    let (tree, root) = (&loaded.result.tree, loaded.result.root);
    let scan = scan_requirements(
        tree,
        root,
        &RequirementScanOptions {
            in_ledger: Some(&|fqn| collection.in_ledger(fqn)),
            imported: Some(&|fqn| collection.imported(fqn)),
            ..RequirementScanOptions::of(settings)
        },
    );
    let errors: Vec<RequirementDiagnostic> =
        check_requirements(tree, root, &scan, Some(&|key| collection.in_scope(key)))
            .into_iter()
            .filter(|d| d.severity == Severity::Error)
            .collect();
    if errors.is_empty() {
        Ok(())
    } else {
        Err(RunError::Requirements(errors))
    }
}

/// The requirement gate (ADR-0057 + Amendment 2) over a loaded project.
fn requirements_of(loaded: &LoadedProject, opts: &RunOptions) -> RequirementCheckResult {
    let result = &loaded.result;
    let collection = &loaded.collection;
    let test_results = if opts.requirement_results.is_empty() {
        None
    } else {
        match read_junit_results(&opts.requirement_results, Some(&opts.start_dir)) {
            Ok(parsed) => Some(parsed),
            Err(err) => {
                return RequirementCheckResult {
                    results_error: Some(err.to_string()),
                    ..RequirementCheckResult::default()
                };
            }
        }
    };
    let require_verified = opts.require_verified
        || collection.config.rules.requirements_verified == VerifyRequirementsVerified::Required;
    let in_scope = |key: &str| collection.in_scope(key);
    let in_ledger = |fqn: &str| collection.in_ledger(fqn);
    let imported = |fqn: &str| collection.imported(fqn);
    let scan = scan_requirements(
        &result.tree,
        result.root,
        &RequirementScanOptions {
            require_implementers: opts.require_implementers,
            test_results: test_results.as_ref(),
            require_verified,
            in_ledger: Some(&in_ledger),
            imported: Some(&imported),
            ..RequirementScanOptions::of(&collection.config.rules)
        },
    );
    let summary = summarise_requirements(&result.tree, result.root, &scan, Some(&in_scope));
    let diagnostics = check_requirements(&result.tree, result.root, &scan, Some(&in_scope));
    RequirementCheckResult {
        summary,
        diagnostics,
        metadata_files: collection.files.len(),
        dependency_count: collection.dependencies.len(),
        results_error: None,
    }
}

/// The unguarded-routes advisory (ADR-0066 Amendment 1 §1): `Some` (always `warn`, no path)
/// when `service-routes` is wired and `api.guard` is absent in `.metaobjects/config.json`.
/// Explicit `"open"` is silent.
fn routes_unguarded_of(loaded: &LoadedProject, transport_wired: bool) -> Option<Diagnostic> {
    if !transport_wired || loaded.collection.config.api_guard().is_some() {
        return None;
    }
    Some(Diagnostic {
        severity: Severity::Warn,
        code: WARN_ROUTES_UNGUARDED,
        path: String::new(),
        message: "service-routes is configured and \"api.guard\" is not set in .metaobjects/config.json, so derived CRUD routes are unguarded. Set \"api\": { \"guard\": \"required\" } to require a policy on every CRUD route, or \"api\": { \"guard\": \"open\" } to silence this warning.".to_string(),
    })
}

/// Remove the now-empty directories above `path`, stopping at (and keeping) `stop`.
fn remove_empty_parents(path: &Path, stop: &Path) {
    let mut cur = path.parent();
    while let Some(dir) = cur {
        if dir == stop || !dir.starts_with(stop) {
            break;
        }
        if std::fs::remove_dir(dir).is_err() {
            break;
        }
        cur = dir.parent();
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_stringified_object_is_found_and_the_quoted_literal_is_not() {
        assert!(super::has_stringified_object("let x = [object Object];"));
        assert!(super::has_stringified_object("a\n[object Object]\n"));
        assert!(!super::has_stringified_object(
            "Param::Map(_) => \"[object Object]\".to_string(),"
        ));
        assert!(!super::has_stringified_object("nothing here"));
    }

    use super::*;

    #[test]
    fn a_path_dependency_on_the_engine_crates_is_left_to_the_engine_hash() {
        // The directories `build.rs` hashed into ENGINE_SOURCE_HASH: this crate and the loader.
        let engine = Path::new(env!("CARGO_MANIFEST_DIR"));
        let scratch =
            std::env::var_os("DEV_SCRATCH").map_or_else(std::env::temp_dir, PathBuf::from);
        let dir = scratch.join(format!("mo-engine-path-deps-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let manifest = dir.join("Cargo.toml");
        std::fs::write(
            &manifest,
            format!(
                "[dependencies]\nmetaobjects = {{ path = {:?} }}\nmetaobjects-codegen = {{ path = {:?} }}\n",
                engine.join("../metaobjects"),
                engine,
            ),
        )
        .unwrap();
        let entries = path_dependency_entries(&manifest);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(entries, Vec::new());
    }

    #[test]
    fn a_path_dependency_on_the_workspace_root_it_inherits_from_is_still_hashed() {
        let scratch =
            std::env::var_os("DEV_SCRATCH").map_or_else(std::env::temp_dir, PathBuf::from);
        let dir = scratch.join(format!("mo-engine-ws-root-dep-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("codegen")).unwrap();
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(
            dir.join("Cargo.toml"),
            "[package]\nname = \"app\"\n\n[workspace]\nmembers = [\"codegen\"]\n\n\
             [workspace.dependencies]\nserde = \"1\"\n",
        )
        .unwrap();
        let manifest = dir.join("codegen/Cargo.toml");
        std::fs::write(
            &manifest,
            "[package]\nname = \"codegen\"\n\n[dependencies]\nserde.workspace = true\napp = { path = \"..\" }\n",
        )
        .unwrap();
        std::fs::write(dir.join("src/lib.rs"), "// v1\n").unwrap();
        let before = path_dependency_entries(&manifest);
        std::fs::write(dir.join("src/lib.rs"), "// v2\n").unwrap();
        let after = path_dependency_entries(&manifest);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(before.len(), 1);
        assert_eq!(after.len(), 1);
        assert_ne!(before, after);
    }

    #[test]
    fn the_line_scan_reads_the_forms_cargo_accepts() {
        let deps = manifest_dependencies(
            "[package]\nname = \"x\"\n[[bin]]\npath = \"main.rs\"\n\
             [dependencies]\na = { path = 'lit' } # path = \"comment\"\nb = { version = \"1\", path = \"b\\\\c\" }\n\
             c.workspace = true\n[dependencies.d]\npath = \"d\"\n\
             [target.'cfg(unix)'.build-dependencies]\ne = { path = \"e\" }\n\
             [dev-dependencies]\nf = { path = \"f\" }\n[patch.crates-io]\ng = { path = \"g\" }\n",
        );
        assert_eq!(deps.paths, ["lit", "b\\c", "d", "e", "g"]);
        assert!(deps.inherits_workspace);
    }

    #[test]
    fn the_line_scan_reads_inline_tables_and_arrays_that_span_lines() {
        let deps = manifest_dependencies(
            "[dependencies]\nlinked = { # { opens nothing\n  features = [\n    \"x\",\n  ],\n  path = \"../linked\",\n}\n\
             next = { path = \"next\" }\n[dev-dependencies]\nskipped = {\npath = \"skipped\"\n}\n",
        );
        assert_eq!(deps.paths, ["../linked", "next"]);
        assert!(!deps.inherits_workspace);
    }

    #[test]
    fn the_refusal_names_the_object_an_orphaned_file_was_renamed_from() {
        const CRM: &str = r#"{ "metadata.root": { "package": "acme::crm", "children": [
          { "object.value": { "name": "Client", "@renamedFrom": { "name": "acme::crm::Customer" }, "children": [ { "field.string": { "name": "label" } } ] } },
          { "object.value": { "name": "SalesOrder", "@renamedFrom": { "name": "acme::shop::CustomerOrder" }, "children": [ { "field.string": { "name": "label" } } ] } },
          { "object.value": { "name": "Label", "children": [ { "field.string": { "name": "label" } } ] } }
        ] } }"#;
        let mut registry = metaobjects::providers::default_registry().expect("composes");
        registry.seal();
        let loaded = metaobjects::loader::Loader::new(&registry)
            .load_sources(&[("meta.crm.json".into(), CRM.into())]);
        assert!(loaded.errors.is_empty(), "{:?}", loaded.errors);
        let notes = |paths: &[&str]| {
            let paths: Vec<String> = paths.iter().map(|p| p.to_string()).collect();
            super::renamed_object_notes(&loaded.tree, loaded.root, &paths)
        };
        let client = " 'acme::crm::Customer' was renamed to 'acme::crm::Client': its files are now generated under that name.";
        let order = " 'acme::shop::CustomerOrder' was renamed to 'acme::crm::SalesOrder': its files are now generated under that name.";
        for path in [
            "crm/Customer.queries.ts",
            "crm/customer_queries.py",
            "useCustomers/CustomerApi.java",
        ] {
            assert_eq!(notes(&[path]), client, "{path}");
        }
        assert_eq!(
            notes(&["CustomerOrder.ts", "CustomerOrder.routes.ts"]),
            order
        );
        assert_eq!(
            notes(&["Customer.ts", "CustomerOrder.ts"]),
            format!("{client}{order}")
        );
        assert_eq!(notes(&["Customer/Label.ts", "Customerless.ts"]), "");
    }
}
