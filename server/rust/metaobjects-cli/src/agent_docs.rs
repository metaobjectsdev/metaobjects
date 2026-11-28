//! `cargo meta agent-docs`: write the shipped agent files into a project, with no Node.
//!
//! The Rust side of Python's `metaobjects.agent_context.agent_docs` (the reference). The files
//! are the `agent-context-shipped/` tree, embedded in this crate by `build.rs`; its README is
//! the contract a port follows: find the stack, pin the guide links to the release tag, write
//! each file at its path. Around that, the scaffolder rules every port shares: the stack comes
//! from `--server`/`--client`, else the stack the last run recorded in the sidecar manifest,
//! else `rust`; a re-run writes nothing for a file that is already right, parks fresh text at
//! `<path>.new` beside a hand-edited file, deletes only orphans it wrote and nobody touched, and
//! rewrites the manifest only when its text changed. `fixtures/agent-context-conformance/` and
//! `fixtures/agent-pages-pointer/` pin the output across the ports.

use std::collections::{BTreeSet, HashSet};
use std::fmt;
use std::path::{Path, PathBuf};

use metaobjects_codegen::sha256::sha256_hex;
use serde_json::Value;

include!(concat!(env!("OUT_DIR"), "/shipped_files.rs"));

/// Server language of a project that names none and has no earlier manifest.
pub const DEFAULT_SERVER: &str = "rust";
/// The manifest shape this port understands.
pub const SHIPPED_SCHEMA: i64 = 2;
/// Canonical order of server languages inside a stack id.
pub const SERVER_LANGS: &[&str] = &["typescript", "java", "kotlin", "csharp", "python", "rust"];
/// Canonical order of client frameworks inside a stack id.
pub const CLIENT_FRAMEWORKS: &[&str] = &["react", "tanstack", "angular"];
/// The ref a prerelease or an unresolvable version keeps.
pub const DOCS_DEFAULT_REF: &str = "main";
/// The id suffix of a stack shipped with the reference migration helper's steps.
pub const MIGRATION_SUFFIX: &str = "-migrate";
/// The sidecar manifest, relative to the project root.
pub const MANIFEST_PATH: &str = ".metaobjects/.agent-context.json";
/// The always-on file, relative to the project root.
pub const ALWAYS_ON_PATH: &str = ".metaobjects/AGENTS.md";
/// The heading the agent-pages section is inserted above.
pub const AGENT_PAGES_ANCHOR: &str = "\n## Rules\n";

const ROOT_IMPORT_LINE: &str = "@.metaobjects/AGENTS.md";
const ROOT_IMPORT_BLOCK: &str = "Read `.metaobjects/AGENTS.md` before changing this project's metadata, generated code or schema.\n@.metaobjects/AGENTS.md\n";

const SERVER_ALIASES: &[(&str, &str)] = &[
    ("node", "typescript"),
    ("nodejs", "typescript"),
    ("ts", "typescript"),
    ("c#", "csharp"),
    ("dotnet", "csharp"),
    ("py", "python"),
    ("rs", "rust"),
];
const CLIENT_ALIASES: &[(&str, &str)] = &[("reactjs", "react"), ("react-query", "tanstack")];

/// Each agent page, by the path it ends with, and when to read it. In list order.
pub const AGENT_PAGES: &[(&str, &str)] = &[
    (
        "agent/schema.md",
        "before you touch persistence: tables, columns, keys and views",
    ),
    ("agent/ui.md", "before you touch a form or a grid"),
    (
        "agent/requirements.md",
        "before you add or change a capability",
    ),
    (
        "AGENT-API.md",
        "before you call or change the generated API",
    ),
    (
        "requirements.toon",
        "the requirement ledger, in the form a tool reads",
    ),
];

/// The shipped tree cannot serve the request (unknown stack, unknown schema, bad flag), or a
/// file could not be read or written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShippedContextError(pub String);

impl fmt::Display for ShippedContextError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ShippedContextError {}

type Result<T> = std::result::Result<T, ShippedContextError>;

fn io_err(path: &Path, e: &std::io::Error) -> ShippedContextError {
    ShippedContextError(format!("{}: {e}", path.display()))
}

/// The embedded tree's manifest.
pub struct ShippedTree {
    /// The parsed `manifest.json`.
    pub manifest: Value,
}

impl ShippedTree {
    fn str_key(&self, key: &str) -> &str {
        self.manifest[key].as_str().unwrap_or_default()
    }

    /// The directory every skill's path starts with.
    pub fn skills_dir(&self) -> &str {
        self.str_key("skillsDir")
    }

    fn stacks(&self) -> &[Value] {
        self.manifest["stacks"]
            .as_array()
            .map_or(&[], Vec::as_slice)
    }

    /// Every shipped stack id, in manifest order.
    pub fn stack_ids(&self) -> Vec<&str> {
        self.stacks()
            .iter()
            .filter_map(|s| s["id"].as_str())
            .collect()
    }

    /// A stored file under `files/`, by its name.
    pub fn file(&self, name: &str) -> Result<&'static str> {
        SHIPPED_FILES
            .binary_search_by(|(n, _)| (*n).cmp(name))
            .map(|i| SHIPPED_FILES[i].1)
            .map_err(|_| {
                ShippedContextError(format!(
                    "agent-context: the embedded shipped tree has no files/{name}"
                ))
            })
    }

    /// The always-on file's agent-pages section template.
    pub fn agent_pages_template(&self) -> Result<&'static str> {
        self.file(self.str_key("agentPagesTemplate"))
    }
}

/// Read the embedded tree's manifest; refuse a schema this port does not know.
pub fn load_shipped() -> Result<ShippedTree> {
    let manifest: Value = serde_json::from_str(SHIPPED_MANIFEST)
        .map_err(|e| ShippedContextError(format!("agent-context: shipped manifest: {e}")))?;
    if manifest["schema"].as_i64() != Some(SHIPPED_SCHEMA) {
        return Err(ShippedContextError(format!(
            "agent-context: unknown shipped manifest schema {} (this cargo meta understands {SHIPPED_SCHEMA}); upgrade metaobjects-cli",
            manifest["schema"]
        )));
    }
    Ok(ShippedTree { manifest })
}

fn is_release(v: &str) -> bool {
    let parts: Vec<&str> = v.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

/// `v<version>` for a release; `main` for a prerelease, `0.0.0` or non-version text.
pub fn docs_ref_for_version(version: &str) -> String {
    let v = version.trim();
    if is_release(v) && v != "0.0.0" {
        format!("v{v}")
    } else {
        DOCS_DEFAULT_REF.to_string()
    }
}

fn canonical(raw: &str, valid: &[&str], aliases: &[(&str, &str)]) -> Option<String> {
    let v = raw.trim().to_lowercase();
    if valid.contains(&v.as_str()) {
        return Some(v);
    }
    aliases
        .iter()
        .find(|(a, _)| *a == v)
        .map(|(_, c)| (*c).to_string())
}

/// Canonicalize `--server`/`--client` values; refuse one that names nothing known.
pub fn canonical_stack(
    servers: &[String],
    clients: &[String],
) -> Result<(Vec<String>, Vec<String>)> {
    let mut bad = Vec::new();
    let mut out_servers = Vec::new();
    let mut out_clients = Vec::new();
    for s in servers {
        match canonical(s, SERVER_LANGS, SERVER_ALIASES) {
            Some(c) => out_servers.push(c),
            None => bad.push(format!("--server {s} (known: {})", SERVER_LANGS.join(", "))),
        }
    }
    for s in clients {
        match canonical(s, CLIENT_FRAMEWORKS, CLIENT_ALIASES) {
            Some(c) => out_clients.push(c),
            None => bad.push(format!(
                "--client {s} (known: {})",
                CLIENT_FRAMEWORKS.join(", ")
            )),
        }
    }
    if !bad.is_empty() {
        return Err(ShippedContextError(format!(
            "unknown stack value: {}",
            bad.join("; ")
        )));
    }
    Ok((out_servers, out_clients))
}

/// Servers then clients, each in canonical order, joined by `-`; then `-migrate`.
pub fn shipped_stack_id(servers: &[String], clients: &[String], migration: bool) -> String {
    let parts: Vec<&str> = SERVER_LANGS
        .iter()
        .filter(|s| servers.iter().any(|x| x == *s))
        .chain(
            CLIENT_FRAMEWORKS
                .iter()
                .filter(|c| clients.iter().any(|x| x == *c)),
        )
        .copied()
        .collect();
    let id = parts.join("-");
    if migration { id + MIGRATION_SUFFIX } else { id }
}

/// The stack's files, in manifest order, with every guide link pinned to `docs_ref`.
pub fn materialize(
    tree: &ShippedTree,
    servers: &[String],
    clients: &[String],
    docs_ref: &str,
    migration: bool,
) -> Result<Vec<(String, String)>> {
    let id = shipped_stack_id(servers, clients, migration);
    let Some(entry) = tree.stacks().iter().find(|s| s["id"].as_str() == Some(&id)) else {
        return Err(ShippedContextError(format!(
            "no shipped agent files for the stack \"{id}\" (shipped: {})",
            tree.stack_ids().join(", ")
        )));
    };
    let prefix = tree.str_key("docsLinkPrefix");
    let src = format!("{prefix}{}/", tree.str_key("docsRef"));
    let dst = format!("{prefix}{docs_ref}/");
    let mut out = Vec::new();
    for f in entry["files"].as_array().map_or(&[][..], Vec::as_slice) {
        let path = f["path"].as_str().unwrap_or_default().to_string();
        let text = tree.file(f["file"].as_str().unwrap_or_default())?;
        out.push((path, text.replace(&src, &dst)));
    }
    Ok(out)
}

// ---- the always-on file's pointer at the agent pages ---------------------------------------

fn page_index(path: &str) -> Option<usize> {
    AGENT_PAGES
        .iter()
        .position(|(suffix, _)| path == *suffix || path.ends_with(&format!("/{suffix}")))
}

/// The agent pages the project's last `gen` wrote, read off the committed
/// `.metaobjects/.gen-state/.hashes/`, in page order and then by path.
pub fn wired_agent_pages(root: &Path) -> Vec<String> {
    let dir = root.join(".metaobjects").join(".gen-state").join(".hashes");
    let mut found = BTreeSet::new();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.filter_map(std::result::Result::ok) {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            // An unreadable hashes file is `gen`'s to report, not this pointer's.
            let Ok(text) = std::fs::read_to_string(&path) else {
                continue;
            };
            let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&text) else {
                continue;
            };
            found.extend(map.keys().filter(|k| page_index(k).is_some()).cloned());
        }
    }
    let mut pages: Vec<String> = found.into_iter().collect();
    // Then by path in UTF-16 order, as the other ports compare strings.
    pages.sort_by(|a, b| {
        page_index(a)
            .cmp(&page_index(b))
            .then_with(|| a.encode_utf16().cmp(b.encode_utf16()))
    });
    pages
}

/// The section for `pages`, from `template`; empty when there are none.
pub fn render_agent_pages_section(template: &str, pages: &[String]) -> String {
    if pages.is_empty() {
        return String::new();
    }
    let lines: Vec<String> = pages
        .iter()
        .filter_map(|p| page_index(p).map(|i| format!("- `{p}`: {}.", AGENT_PAGES[i].1)))
        .collect();
    template.replace("{{pageList}}", &lines.join("\n"))
}

/// `always_on` with `section` inserted above its rules.
pub fn with_agent_pages_section(always_on: &str, section: &str) -> Result<String> {
    if section.is_empty() {
        return Ok(always_on.to_string());
    }
    let Some(at) = always_on.find(AGENT_PAGES_ANCHOR) else {
        return Err(ShippedContextError(format!(
            "agent-context: the always-on file has no \"{}\" heading to place the agent pages above",
            AGENT_PAGES_ANCHOR.trim()
        )));
    };
    Ok(format!(
        "{}{section}{}",
        &always_on[..=at],
        &always_on[at + 1..]
    ))
}

// ---- the sidecar manifest and the write plan -----------------------------------------------

/// What the scaffolder last wrote: the stack, and a sha256 per path, in order.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Manifest {
    /// The manifest shape.
    pub version: i64,
    /// The MetaObjects version that last wrote the files.
    pub generated_by: Option<String>,
    /// The server languages.
    pub servers: Vec<String>,
    /// The client frameworks.
    pub clients: Vec<String>,
    /// Each written path and the sha256 of its text, in order.
    pub files: Vec<(String, String)>,
    /// A non-default skills directory (`meta init --skills-dir`).
    pub skills_dir: Option<String>,
}

/// A JSON string literal, escaped as Python's `json.dumps(ensure_ascii=False)` escapes it.
fn quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn array(items: &[String]) -> String {
    if items.is_empty() {
        return "[]".to_string();
    }
    let lines: Vec<String> = items.iter().map(|i| format!("    {}", quote(i))).collect();
    format!("[\n{}\n  ]", lines.join(",\n"))
}

impl Manifest {
    fn hash_of(&self, path: &str) -> Option<&str> {
        self.files
            .iter()
            .find(|(p, _)| p == path)
            .map(|(_, h)| h.as_str())
    }

    /// The manifest's text, as every port writes it (two-space JSON, trailing newline).
    pub fn to_json(&self) -> String {
        let mut out = format!("{{\n  \"version\": {}", self.version);
        if let Some(g) = &self.generated_by {
            out.push_str(&format!(",\n  \"generatedBy\": {}", quote(g)));
        }
        out.push_str(&format!(",\n  \"servers\": {}", array(&self.servers)));
        out.push_str(&format!(",\n  \"clients\": {}", array(&self.clients)));
        out.push_str(",\n  \"files\": ");
        if self.files.is_empty() {
            out.push_str("{}");
        } else {
            let lines: Vec<String> = self
                .files
                .iter()
                .map(|(p, h)| format!("    {}: {}", quote(p), quote(h)))
                .collect();
            out.push_str(&format!("{{\n{}\n  }}", lines.join(",\n")));
        }
        if let Some(s) = &self.skills_dir {
            out.push_str(&format!(",\n  \"skillsDir\": {}", quote(s)));
        }
        out.push_str("\n}\n");
        out
    }

    /// The manifest in `text`, or `None` when it is not a JSON object.
    pub fn parse(text: &str) -> Option<Self> {
        let Ok(Value::Object(r)) = serde_json::from_str::<Value>(text) else {
            return None;
        };
        let s = |v: &Value| v.as_str().map_or_else(|| v.to_string(), str::to_string);
        let list = |k: &str| -> Vec<String> {
            r.get(k)
                .and_then(Value::as_array)
                .map(|a| a.iter().map(s).collect())
                .unwrap_or_default()
        };
        let optional = |k: &str| r.get(k).filter(|v| !v.is_null()).map(s);
        let files = r
            .get("files")
            .and_then(Value::as_object)
            .map(|m| m.iter().map(|(k, v)| (k.clone(), s(v))).collect())
            .unwrap_or_default();
        Some(Self {
            version: r.get("version").and_then(Value::as_i64).unwrap_or(1),
            generated_by: optional("generatedBy"),
            servers: list("servers"),
            clients: list("clients"),
            files,
            skills_dir: optional("skillsDir"),
        })
    }
}

/// sha256 hex of a file's text, as every scaffolder records it.
pub fn hash_contents(text: &str) -> String {
    sha256_hex(text.as_bytes())
}

/// What a (re-)scaffold does, decided before anything is written.
#[derive(Debug, Default)]
pub struct ScaffoldDecision {
    /// New files, or files unmodified since the last scaffold.
    pub writes: Vec<(String, String)>,
    /// Hand-edited files: the fresh text goes to `<path>.new`.
    pub conflicts: Vec<(String, String)>,
    /// Orphans this tool wrote and nobody touched: safe to delete.
    pub prunes: Vec<String>,
    /// Orphans that are hand-edited: reported, never deleted.
    pub removed: Vec<String>,
    /// The manifest to persist after writing.
    pub manifest: Manifest,
}

/// Decide what to write. A file is safe to overwrite iff it is absent, or its on-disk hash
/// still equals the hash the prior manifest recorded. The manifest records what was WRITTEN: a
/// declined path keeps its prior hash.
pub fn plan_scaffold(
    assembled: &[(String, String)],
    prior: Option<&Manifest>,
    read_current: impl Fn(&str) -> Option<String>,
    generated_by: &str,
    servers: &[String],
    clients: &[String],
) -> ScaffoldDecision {
    let mut d = ScaffoldDecision::default();
    let mut files = Vec::new();
    for (path, contents) in assembled {
        let Some(current) = read_current(path) else {
            files.push((path.clone(), hash_contents(contents)));
            d.writes.push((path.clone(), contents.clone()));
            continue;
        };
        if current == *contents {
            files.push((path.clone(), hash_contents(contents)));
            continue;
        }
        let prior_hash = prior.and_then(|p| p.hash_of(path));
        if prior_hash == Some(hash_contents(&current).as_str()) {
            files.push((path.clone(), hash_contents(contents)));
            d.writes.push((path.clone(), contents.clone()));
        } else {
            if let Some(h) = prior_hash {
                files.push((path.clone(), h.to_string()));
            }
            d.conflicts.push((path.clone(), contents.clone()));
        }
    }
    let assembled_paths: HashSet<&str> = assembled.iter().map(|(p, _)| p.as_str()).collect();
    for (path, hash) in prior.map_or(&[][..], |p| p.files.as_slice()) {
        if assembled_paths.contains(path.as_str()) {
            continue;
        }
        let Some(current) = read_current(path) else {
            continue;
        };
        if hash_contents(&current) == *hash {
            d.prunes.push(path.clone());
        } else {
            d.removed.push(path.clone());
        }
    }
    d.manifest = Manifest {
        version: 1,
        generated_by: Some(generated_by.to_string()),
        servers: servers.to_vec(),
        clients: clients.to_vec(),
        files,
        skills_dir: None,
    };
    d
}

// ---- the run -------------------------------------------------------------------------------

fn read(root: &Path, rel: &str) -> Option<String> {
    let p = root.join(rel);
    if !p.is_file() {
        return None;
    }
    std::fs::read(&p)
        .ok()
        .map(|b| String::from_utf8_lossy(&b).into_owned())
}

fn write(root: &Path, rel: &str, text: &str) -> Result<()> {
    let p = root.join(rel);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| io_err(parent, &e))?;
    }
    std::fs::write(&p, text).map_err(|e| io_err(&p, &e))
}

/// Whether the project chose a `meta migrate` dialect: `migrate.dialect` is set in its
/// `.metaobjects/config.json`. A config that does not parse is refused, so a typo never reads
/// as "no dialect" and quietly drops the migrate steps.
pub fn chose_migrate_dialect(root: &Path) -> Result<bool> {
    let Some(text) = read(root, ".metaobjects/config.json") else {
        return Ok(false);
    };
    let parsed: Value = serde_json::from_str(&text).map_err(|e| {
        ShippedContextError(format!(
            "{}: not valid JSON ({e})",
            root.join(".metaobjects/config.json").display()
        ))
    })?;
    Ok(parsed
        .get("migrate")
        .and_then(Value::as_object)
        .and_then(|m| m.get("dialect"))
        .is_some_and(|d| !d.is_null()))
}

fn wire_root(
    root: &Path,
    created: &mut Vec<String>,
    notes: &mut Vec<String>,
    refresh: bool,
) -> Result<()> {
    let new_body = format!("# Project memory\n\n{ROOT_IMPORT_BLOCK}");
    let claude = root.join("CLAUDE.md").exists();
    let agents = root.join("AGENTS.md").exists();
    if !claude && !agents {
        for name in ["AGENTS.md", "CLAUDE.md"] {
            write(root, name, &new_body)?;
            created.push(format!("{name} (created with MetaObjects @import)"));
        }
        return Ok(());
    }
    if claude && !agents {
        if refresh {
            notes.push(
                "no root AGENTS.md: assistants other than Claude Code will not load \
                 .metaobjects/AGENTS.md; add a root AGENTS.md containing @.metaobjects/AGENTS.md"
                    .to_string(),
            );
        } else {
            write(root, "AGENTS.md", &new_body)?;
            created.push("AGENTS.md (created with MetaObjects @import)".to_string());
        }
    }
    for name in ["CLAUDE.md", "AGENTS.md"] {
        if !root.join(name).exists() {
            continue;
        }
        let body = read(root, name).unwrap_or_default();
        if body.contains(ROOT_IMPORT_LINE) {
            continue;
        }
        write(
            root,
            name,
            &format!("{}\n\n{ROOT_IMPORT_BLOCK}", body.trim_end_matches('\n')),
        )?;
        notes.push(format!(
            "wired {ROOT_IMPORT_LINE} into {name} so the MetaObjects context loads"
        ));
    }
    Ok(())
}

/// The created paths and the notes a run reports.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Outcome {
    /// Every path written.
    pub created: Vec<String>,
    /// What the run has to say about a kept, wired or pruned file.
    pub notes: Vec<String>,
}

/// Write the stack's files under `out`, stamping `version`.
///
/// # Errors
///
/// An unknown stack value or stack, an unreadable config, or a file that cannot be written.
pub fn run_agent_docs(
    servers: &[String],
    clients: &[String],
    out: &Path,
    wire_root_files: bool,
    version: &str,
) -> Result<Outcome> {
    let (mut srv, mut cli) = canonical_stack(servers, clients)?;
    let prior = read(out, MANIFEST_PATH).and_then(|t| Manifest::parse(&t));
    if srv.is_empty() {
        // No --server: reuse the recorded stack, so a refresh keeps it without repeating it.
        if let Some(p) = &prior
            && cli.is_empty()
        {
            cli.clone_from(&p.clients);
        }
        match &prior {
            Some(p) if !p.servers.is_empty() => srv.clone_from(&p.servers),
            _ => srv = vec![DEFAULT_SERVER.to_string()],
        }
    }
    let tree = load_shipped()?;
    let shipped_skills = tree.skills_dir().to_string();
    if let Some(own) = prior.as_ref().and_then(|p| p.skills_dir.as_deref())
        && own != shipped_skills
    {
        return Err(ShippedContextError(format!(
            "agent-context: this project keeps its skills under '{own}' (meta init --skills-dir); \
             cargo meta agent-docs writes only '{shipped_skills}'. Refresh with: npx meta agent-docs --skills-dir {own}"
        )));
    }
    let migration = chose_migrate_dialect(out)?;
    let mut assembled = materialize(&tree, &srv, &cli, &docs_ref_for_version(version), migration)?;
    if let Some(entry) = assembled.iter_mut().find(|(p, _)| p == ALWAYS_ON_PATH) {
        // The always-on file points at the agent pages only when the project's last `gen` wrote one.
        let section =
            render_agent_pages_section(tree.agent_pages_template()?, &wired_agent_pages(out));
        entry.1 = with_agent_pages_section(&entry.1, &section)?;
    }
    let decision = plan_scaffold(
        &assembled,
        prior.as_ref(),
        |p| read(out, p),
        version,
        &srv,
        &cli,
    );
    let mut outcome = Outcome::default();
    for (path, text) in &decision.writes {
        write(out, path, text)?;
        outcome.created.push(path.clone());
    }
    for (path, text) in &decision.conflicts {
        write(out, &format!("{path}.new"), text)?;
        outcome.created.push(format!("{path}.new"));
        outcome.notes.push(format!(
            "{path} appears hand-edited; refreshed version written to {path}.new"
        ));
    }
    let manifest_text = decision.manifest.to_json();
    if read(out, MANIFEST_PATH).as_deref() != Some(manifest_text.as_str()) {
        write(out, MANIFEST_PATH, &manifest_text)?;
        outcome.created.push(MANIFEST_PATH.to_string());
    }
    let skills: PathBuf = out.join(&shipped_skills);
    for orphan in &decision.prunes {
        let full = out.join(orphan);
        std::fs::remove_file(&full).map_err(|e| io_err(&full, &e))?;
        // Drop a skill directory this just emptied, never the skills directory itself.
        let mut parent = full.parent().map(Path::to_path_buf);
        while let Some(dir) = parent {
            let empty = std::fs::read_dir(&dir).is_ok_and(|mut d| d.next().is_none());
            if dir == skills || dir == out || !empty {
                break;
            }
            std::fs::remove_dir(&dir).map_err(|e| io_err(&dir, &e))?;
            parent = dir.parent().map(Path::to_path_buf);
        }
    }
    for orphan in &decision.removed {
        outcome.notes.push(format!(
            "{orphan} is no longer part of this stack but appears hand-edited, so it was \
             kept; delete it yourself once you have salvaged anything you want from it."
        ));
    }
    if wire_root_files {
        wire_root(
            out,
            &mut outcome.created,
            &mut outcome.notes,
            prior.is_some(),
        )?;
    }
    Ok(outcome)
}
