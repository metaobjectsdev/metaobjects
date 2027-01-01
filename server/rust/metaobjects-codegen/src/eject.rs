//! `eject`: copy a shipped generator into the project, to own (ADR-0034).
//!
//! A generator is a reference helper: the adopter may copy it and change the copy. Rust is a
//! compiled language, so an owned generator cannot be loaded from its source at run time;
//! it is built. `eject` therefore writes a small crate the adopter owns:
//!
//! ```text
//! codegen/
//!   Cargo.toml             depends on the engine; written once, then yours
//!   main.rs                the generator list; written once, then yours
//!   generators/<name>.rs   one owned copy per ejected generator
//! ```
//!
//! That crate is also where a project's own metamodel providers go, `providers.rs` beside the
//! list: [`eject_provider`] writes the crate with an empty one and every generator shipped.
//!
//! While that crate exists, `cargo meta gen` and `cargo meta verify` build and run it, so
//! there is still one way to generate. The copy is the shipped source byte for byte: the
//! shipped generators name the engine by its crate name (`metaobjects_codegen::...`), never
//! `crate::`, which is what lets one text compile in both places.
//!
//! This is not a plugin contract. Nothing discovers or loads a third-party generator, and
//! the engine's Rust API carries no stability promise between releases: an owned copy is
//! pinned to the exact engine its `Cargo.toml` names (see [`EngineSource`]).
//!
//! Nothing is recorded about an eject. What a project owns is what is on disk under
//! `codegen/generators/`, and "identical" is decided by comparing a copy with the shipped
//! source, as every other port decides it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use metaobjects_codegen::engine::{
    OWNED_GENERATORS_DIR, OWNED_MAIN, OWNED_MANIFEST, OWNED_PROVIDERS,
};
use metaobjects_codegen::port_gaps;
use metaobjects_codegen::writer::{CodeWriter, Manifest, toml_string};

/// A shipped generator `eject` can hand over.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Reference {
    /// The name `--generators` and `eject` know it by.
    pub name: &'static str,
    /// Its module (and file stem) under `codegen/generators/`.
    pub module: &'static str,
    /// The generator's type in that module.
    pub type_name: &'static str,
    /// How its output relates to the language: `native` code, or `neutral` pages. One of the
    /// two words the shared generator registry uses.
    pub tier: &'static str,
    /// The layer an adopter selects it by, in the shared generator registry's words.
    pub layer: &'static str,
    /// The shipped generators it builds on: a project's generator list names them too.
    pub needs: &'static [&'static str],
    /// Run only when the project's generator list names it: `cargo meta init` leaves it out
    /// unless asked, and a project with no list does not run it. The transport is one: it
    /// brings a web framework into the build.
    pub opt_in: bool,
    /// Listed and run like any other, never ejected: the generator is engine and what an
    /// adopter owns is something it reads (the shared registry's eject exemption). `source` is
    /// empty, and `gen --list` marks it `[package-only]`.
    pub package_only: bool,
    /// One line for `gen --list`.
    pub summary: &'static str,
    /// The shipped source, which is also the owned copy's text.
    pub source: &'static str,
}

impl Reference {
    /// Where its owned copy lives, from the project root.
    pub fn owned_path(&self) -> String {
        format!("{OWNED_GENERATORS_DIR}/{}.rs", self.module)
    }

    /// The generator-list entry that runs the shipped generator.
    pub fn shipped_entry(&self) -> String {
        format!("Box::new(metaobjects_codegen::{})", self.type_name)
    }

    /// The generator-list entry that runs the owned copy.
    pub fn owned_entry(&self) -> String {
        format!("Box::new(generators::{}::{})", self.module, self.type_name)
    }
}

/// Every shipped generator, in the order a run applies them.
pub const REFERENCES: &[Reference] = &[
    Reference {
        name: "entity",
        tier: "native",
        opt_in: false,
        package_only: false,
        layer: "model",
        module: "entity",
        type_name: "EntityGenerator",
        needs: &[],
        summary: "model crates, one per metadata package: serde structs, enums, value \
                  objects, create and patch inputs, validate()",
        source: include_str!("entity.rs"),
    },
    Reference {
        name: "names",
        tier: "native",
        opt_in: true,
        package_only: false,
        layer: "model",
        module: "object_names",
        type_name: "ObjectNamesGenerator",
        needs: &[],
        summary: "names crates, one per package: a module per object with its short and full \
                  name, its field names and, when a table or view holds it, its table and \
                  column names, as `pub const` items (ADR-0067 §4)",
        source: include_str!("object_names.rs"),
    },
    Reference {
        name: "rules-names",
        tier: "native",
        opt_in: false,
        package_only: false,
        layer: "model",
        module: "rules_names",
        type_name: "RulesNamesGenerator",
        needs: &["entity"],
        summary: "rules crates, one per package with a lifecycle or an operation: states, \
                  transitions, derived commands, operations, permissions and business errors as \
                  enums (ADR-0067 layer 0; needs entity)",
        source: include_str!("rules_names.rs"),
    },
    Reference {
        name: "contract-types",
        tier: "native",
        opt_in: false,
        package_only: false,
        layer: "model",
        module: "contract_types",
        type_name: "ContractTypesGenerator",
        needs: &["entity"],
        summary: "contract crates, one per package with a declared operation: each operation's \
                  input, output, business errors and error body, the read shape of a projection \
                  it returns, and the shared wire error crate (ADR-0067 layer 1; needs entity)",
        source: include_str!("contract_types.rs"),
    },
    Reference {
        name: "repository",
        tier: "native",
        opt_in: false,
        package_only: false,
        layer: "persistence",
        module: "repository",
        type_name: "RepositoryGenerator",
        needs: &["entity"],
        summary: "store crates, one per package with stored entities: each entity's table and \
                  its list, count, get, create, update, delete and guarded lifecycle update over \
                  sqlx, on Postgres and SQLite, and the shared data-access crate (needs entity)",
        source: include_str!("repository.rs"),
    },
    Reference {
        name: "service",
        tier: "native",
        opt_in: false,
        package_only: false,
        layer: "service",
        module: "service",
        type_name: "ServiceGenerator",
        needs: &["entity", "rules-names", "contract-types", "repository"],
        summary: "service crates, one per package with stored entities: each operation in one \
                  transaction, with the policy, body, hook and event traits it calls, the \
                  lifecycle checks and the declared operations (ADR-0067 layer 4; needs entity, \
                  rules-names, contract-types and repository)",
        source: include_str!("service.rs"),
    },
    Reference {
        name: "service-routes",
        tier: "native",
        opt_in: true,
        package_only: false,
        layer: "api",
        module: "service_routes",
        type_name: "ServiceRoutesGenerator",
        needs: &[
            "entity",
            "rules-names",
            "contract-types",
            "repository",
            "service",
        ],
        summary: "transport crates, one per package with a service: an axum router whose each \
                  route reads its request, calls one service operation and sends what it \
                  answered, under the shared REST contract (ADR-0067 layer 5; needs service and \
                  the four it builds on)",
        source: include_str!("service_routes.rs"),
    },
    Reference {
        name: "client",
        tier: "native",
        opt_in: false,
        package_only: false,
        layer: "client",
        module: "client",
        type_name: "ClientGenerator",
        needs: &["entity"],
        summary: "client crates, one per package with served entities: a typed HTTP \
                  client and list query per entity (needs entity)",
        source: include_str!("client.rs"),
    },
    Reference {
        name: "commands",
        tier: "native",
        opt_in: false,
        package_only: false,
        layer: "client",
        module: "commands",
        type_name: "CommandsGenerator",
        needs: &["entity", "client"],
        summary: "command crates, one per package with served entities: clap commands \
                  over the client (needs entity and client; Rust only)",
        source: include_str!("commands.rs"),
    },
    Reference {
        name: "render-helper",
        tier: "native",
        opt_in: false,
        package_only: false,
        layer: "capability",
        module: "render_helper",
        type_name: "RenderHelperGenerator",
        needs: &["entity"],
        summary: "prompt crates, one per package with templates: a typed render function per \
                  template.output and template.prompt, drift-checked against its payload at \
                  build time (needs entity)",
        source: include_str!("render_helper.rs"),
    },
    Reference {
        name: "output-parser",
        tier: "native",
        opt_in: false,
        package_only: false,
        layer: "capability",
        module: "output_parser",
        type_name: "OutputParserGenerator",
        needs: &["entity"],
        summary: "parser crates, one per package with responding prompts: a strict parse and a \
                  tolerant extract of each template.prompt's reply into its @responseRef type \
                  (needs entity)",
        source: include_str!("output_parser.rs"),
    },
    Reference {
        name: "output-prompt",
        tier: "native",
        opt_in: false,
        package_only: false,
        layer: "capability",
        module: "output_prompt",
        type_name: "OutputPromptGenerator",
        needs: &[],
        summary: "format crates, one per package with responding prompts: the output-format \
                  fragment that tells a model how to shape its answer",
        source: include_str!("output_prompt.rs"),
    },
    Reference {
        name: "requirement-tests",
        tier: "native",
        opt_in: true,
        package_only: false,
        layer: "capability",
        module: "requirement_tests",
        type_name: "RequirementTestsGenerator",
        needs: &[],
        summary: "requirement test crate (`meta_requirement_tests`): one top-level #[test] fn \
                  <witnessKey>() per requirement claim, over a RequirementWitnesses trait \
                  (ADR-0057)",
        source: include_str!("requirement_tests.rs"),
    },
    Reference {
        name: "security-tests",
        tier: "native",
        opt_in: true,
        package_only: false,
        layer: "capability",
        module: "security_tests",
        type_name: "SecurityTestsGenerator",
        needs: &[],
        summary: "HTTP security test crate (`meta_security_tests`): proves over \
                  tower::ServiceExt::oneshot that guarded routes answer 401 with no actor, 403 \
                  without the permission, non-401/403 with it, and 400 limit_too_large above \
                  maxLimit (no route inventory on axum)",
        source: include_str!("security_tests.rs"),
    },
    Reference {
        name: "shared-model",
        tier: "native",
        opt_in: true,
        package_only: false,
        layer: "capability",
        module: "shared_model",
        type_name: "SharedModelGenerator",
        needs: &[],
        summary: "the FR-023 shared-model artifact and its manifest (metaobjects.pkg.json), \
                  the pair a consumer's `meta deps sync` copies; options name, include, \
                  exclude, requirements, files, version",
        source: include_str!("shared_model.rs"),
    },
    Reference {
        name: "metamodel-docs",
        tier: "neutral",
        opt_in: true,
        package_only: false,
        layer: "docs",
        module: "metamodel_docs",
        type_name: "MetamodelDocsGenerator",
        needs: &[],
        summary: "metamodel reference pages: every type, subtype and attribute the build \
                  registers, by type family and by provider, from the shared Mustache set \
                  (reads no model; templates/metamodel/ in the project wins)",
        source: include_str!("metamodel_docs.rs"),
    },
    Reference {
        name: "requirements",
        tier: "neutral",
        opt_in: true,
        package_only: false,
        layer: "docs",
        module: "requirements_docs",
        type_name: "RequirementsGenerator",
        needs: &[],
        summary: "the requirement ledger as requirements.toon, for tools, read off the docs \
                  view (templates/requirements/ in the project wins)",
        source: include_str!("requirements_docs.rs"),
    },
    Reference {
        name: "agent-docs",
        tier: "neutral",
        opt_in: true,
        package_only: false,
        layer: "docs",
        module: "agent_docs",
        type_name: "AgentDocsGenerator",
        needs: &[],
        summary: "pages for a coding agent: agent/requirements.md (node index and ledger) and \
                  the model-only agent/schema.md, read off the docs view (templates/agent/ in \
                  the project wins; agent/ui.md stays TypeScript)",
        source: include_str!("agent_docs.rs"),
    },
    Reference {
        name: "docs-site",
        tier: "neutral",
        opt_in: true,
        package_only: true,
        layer: "docs",
        module: "docs_site",
        type_name: "DocsSiteGenerator",
        needs: &[],
        summary: "the model explorer: one browser app over the docs view (explorer.json), with \
                  each node's generated files; run last. Own its theme in codegen/docs-site/ \
                  (assets/explorer.css, assets/explorer.js, templates/explorer-*.mustache)",
        source: "",
    },
];

/// The shipped generator of that name.
pub fn reference(name: &str) -> Option<&'static Reference> {
    REFERENCES.iter().find(|r| r.name == name)
}

fn names_list() -> String {
    REFERENCES
        .iter()
        .filter(|r| !r.package_only)
        .map(|r| r.name)
        .collect::<Vec<_>>()
        .join(", ")
}

/// How an owned copy compares with the shipped generator.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CopyState {
    /// The same non-blank lines in the same order (trailing space ignored).
    Identical,
    /// `behind` shipped lines the copy lacks; `own` lines only the copy has. Both zero means
    /// the same lines in another order.
    Differs { behind: usize, own: usize },
}

impl std::fmt::Display for CopyState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CopyState::Identical => write!(f, "identical"),
            CopyState::Differs { behind: 0, own: 0 } => {
                write!(f, "DIFFERS: 0 behind, 0 of your own, reordered")
            }
            CopyState::Differs { behind, own } => {
                write!(f, "DIFFERS: {behind} behind, {own} of your own")
            }
        }
    }
}

fn meaningful_lines(text: &str) -> Vec<&str> {
    text.lines()
        .map(str::trim_end)
        .filter(|l| !l.is_empty())
        .collect()
}

/// Compare an owned copy with the shipped text.
pub fn compare(shipped: &str, owned: &str) -> CopyState {
    let a = meaningful_lines(shipped);
    let b = meaningful_lines(owned);
    if a == b {
        return CopyState::Identical;
    }
    let mut counts: HashMap<&str, i64> = HashMap::new();
    for line in &a {
        *counts.entry(line).or_default() += 1;
    }
    for line in &b {
        *counts.entry(line).or_default() -= 1;
    }
    let behind = counts
        .values()
        .filter(|n| **n > 0)
        .map(|n| *n as usize)
        .sum();
    let own = counts
        .values()
        .filter(|n| **n < 0)
        .map(|n| n.unsigned_abs() as usize)
        .sum();
    CopyState::Differs { behind, own }
}

/// An owned copy found on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OwnedCopy {
    pub reference: &'static Reference,
    pub state: CopyState,
}

/// The owned copies in a project, in shipped order. A file under `codegen/generators/` that
/// is not a shipped generator's is the adopter's own generator and is not listed.
pub fn owned_copies(project_root: &Path) -> Vec<OwnedCopy> {
    REFERENCES
        .iter()
        .filter(|r| !r.package_only)
        .filter_map(|r| {
            let text = std::fs::read_to_string(project_root.join(r.owned_path())).ok()?;
            Some(OwnedCopy {
                reference: r,
                state: compare(r.source, &text),
            })
        })
        .collect()
}

/// Whether the project runs its own generator crate.
pub fn owns_generators(project_root: &Path) -> bool {
    project_root.join(OWNED_MANIFEST).is_file()
}

/// Why `eject` did nothing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EjectError {
    /// The request itself was wrong (exit 2).
    Usage(String),
    /// The request was understood and refused to protect the adopter's file (exit 1).
    Refused(String),
    /// A file could not be read or written (exit 1).
    Io(String),
}

impl EjectError {
    /// The process exit status the CLIs share: 2 for a usage error, 1 for a failed run.
    pub fn exit_code(&self) -> i32 {
        match self {
            EjectError::Usage(_) => 2,
            EjectError::Refused(_) | EjectError::Io(_) => 1,
        }
    }
}

impl std::fmt::Display for EjectError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EjectError::Usage(m) | EjectError::Refused(m) | EjectError::Io(m) => write!(f, "{m}"),
        }
    }
}

impl std::error::Error for EjectError {}

fn io(what: &str, path: &Path, e: &std::io::Error) -> EjectError {
    EjectError::Io(format!("{what} {}: {e}", path.display()))
}

fn resolve(names: &[String]) -> Result<Vec<&'static Reference>, EjectError> {
    let package_only: Vec<&str> = names
        .iter()
        .map(String::as_str)
        .filter(|n| reference(n).is_some_and(|r| r.package_only))
        .collect();
    if !package_only.is_empty() {
        return Err(EjectError::Usage(format!(
            "{} stays in the package and has no copy to eject: what a project owns is what it \
             reads (for docs-site, its theme under {}/); ejectable: {}",
            package_only.join(", "),
            crate::docs_site::OWNED_DOCS_SITE_DIR,
            names_list()
        )));
    }
    let unknown: Vec<&str> = names
        .iter()
        .map(String::as_str)
        .filter(|n| reference(n).is_none())
        .collect();
    if !unknown.is_empty() {
        return Err(EjectError::Usage(port_gaps::generator_or(&unknown, || {
            format!(
                "unknown or non-ejectable generator(s): {}; ejectable: {}",
                unknown.join(", "),
                names_list()
            )
        })));
    }
    let mut out: Vec<&'static Reference> = Vec::new();
    for r in names.iter().filter_map(|n| reference(n)) {
        if !out.contains(&r) {
            out.push(r);
        }
    }
    Ok(out)
}

/// Where an owned generator crate gets the engine it builds against: the three crates
/// `metaobjects`, `metaobjects-codegen` and `metaobjects-cli`.
///
/// The default names no machine. An owned copy is the engine's own source, so it is pinned to
/// the exact engine release it was ejected from; a checkout or a git revision is a choice the
/// project makes out loud with `--engine`, and what it writes is that choice, never the path
/// the running binary was built in.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum EngineSource {
    /// The crates.io release this tool is (`=<version>`).
    #[default]
    Registry,
    /// A checkout's `server/rust` directory, as the project named it. A relative path is
    /// relative to the project root.
    Path(PathBuf),
    /// A git repository, and the revision to build (a branch, tag or commit), if any.
    Git { url: String, rev: Option<String> },
}

impl EngineSource {
    /// What `--engine` was given: a URL (`https://...`, `ssh://...`, `git@host:...`), with an
    /// optional `#<revision>`, names a git repository; anything else is a directory.
    pub fn parse(spec: &str) -> Self {
        if spec.contains("://") || spec.starts_with("git@") {
            let (url, rev) = match spec.split_once('#') {
                Some((url, rev)) if !rev.is_empty() => (url, Some(rev.to_string())),
                Some((url, _)) => (url, None),
                None => (spec, None),
            };
            EngineSource::Git {
                url: url.to_string(),
                rev,
            }
        } else {
            EngineSource::Path(PathBuf::from(spec))
        }
    }

    /// One phrase for the message `eject` prints.
    pub fn describe(&self) -> String {
        match self {
            EngineSource::Registry => {
                format!("crates.io, exactly {}", env!("CARGO_PKG_VERSION"))
            }
            EngineSource::Path(p) => format!("the checkout at {}", p.display()),
            EngineSource::Git { url, rev: Some(r) } => format!("{url} at {r}"),
            EngineSource::Git { url, rev: None } => url.clone(),
        }
    }

    /// The requirement on one engine crate, as written in `codegen/Cargo.toml`.
    fn requirement(&self, name: &str) -> String {
        match self {
            EngineSource::Registry => toml_string(&format!("={}", env!("CARGO_PKG_VERSION"))),
            EngineSource::Path(root) => {
                // `codegen/Cargo.toml` sits one directory below the project root.
                let base = if root.is_absolute() {
                    root.clone()
                } else {
                    Path::new("..").join(root)
                };
                format!("{{ path = {} }}", toml_path(&base.join(name)))
            }
            EngineSource::Git { url, rev } => match rev {
                Some(r) => format!("{{ git = {}, rev = {} }}", toml_string(url), toml_string(r)),
                None => format!("{{ git = {} }}", toml_string(url)),
            },
        }
    }

    /// The comment above the engine dependencies, one line each.
    fn note(&self) -> &'static [&'static str] {
        match self {
            EngineSource::Registry => &[
                "The engine is the crates.io release this project ejected from, pinned exactly: an",
                "owned copy is that release's source. Upgrade the three versions together, then",
                "compare each copy with `cargo meta gen --list`. To build against a checkout or a",
                "git revision instead, replace each line with `{ path = \"...\" }` or",
                "`{ git = \"...\", rev = \"...\" }`, or eject with `--engine`.",
            ],
            EngineSource::Path(_) => &[
                "The engine is a checkout of the repository's `server/rust`. Change the three paths",
                "if it moves, or point them at a git revision or a crates.io release.",
            ],
            EngineSource::Git { .. } => &[
                "The engine is a git revision of the repository. Change the three entries to move to",
                "another revision, a checkout (`path`) or a crates.io release.",
            ],
        }
    }
}

/// A path as a TOML basic string, with `/` separators on every platform.
fn toml_path(path: &Path) -> String {
    toml_string(&path.to_string_lossy().replace('\\', "/"))
}

/// The owned crate's manifest, with the engine from `engine`.
pub fn scaffold_manifest(engine: &EngineSource) -> String {
    let mut m = Manifest::new();
    m.comment("The generators this project owns (`cargo meta eject`). This crate is yours.");
    m.comment("`cargo meta gen` and `cargo meta verify` build and run it while it exists.");
    m.table("package");
    m.entry("name", &toml_string("codegen"));
    m.entry("version", &toml_string("0.0.0"));
    m.entry("edition", &toml_string("2024"));
    m.entry("publish", "false");
    m.blank().table("[bin]");
    m.entry("name", &toml_string("codegen"));
    m.entry("path", &toml_string("main.rs"));
    m.blank();
    for line in engine.note() {
        m.comment(line);
    }
    m.table("dependencies");
    for name in ["metaobjects", "metaobjects-cli", "metaobjects-codegen"] {
        m.entry(name, &engine.requirement(name));
    }
    m.comment("What the shipped generators themselves import. Add your own beside it.");
    m.entry(
        "serde_json",
        r#"{ version = "1", features = ["preserve_order"] }"#,
    );
    m.blank()
        .comment("The generators run on every `cargo meta gen`: build them optimized, once.");
    m.table("profile.dev");
    m.entry("opt-level", "2");
    m.entry("debug", "false");
    m.blank()
        .comment("Its own workspace, so an enclosing one neither claims nor rejects it.");
    m.table("workspace");
    m.finish()
}

/// The owned crate's generator list, with `owned` taken from `generators/` and every other
/// generator shipped, and `providers.rs` beside it when `providers`.
pub fn scaffold_main(owned: &[&Reference], providers: bool) -> String {
    let mut w = CodeWriter::new();
    w.line("//! The generators `cargo meta gen` and `cargo meta verify` run for this project.");
    w.line("//!");
    w.line(
        "//! This file is yours. Each module under `generators/` is a copy `cargo meta eject` made",
    );
    w.line("//! of the shipped generator of that name; edit it freely. Keep each generator in the");
    w.line(
        "//! list once: its owned copy or the shipped one, never both (they write the same files).",
    );
    if providers {
        w.line("//!");
        w.line("//! `providers.rs` holds this project's own metamodel vocabulary, for every load.");
    }
    w.blank();
    w.line("use metaobjects_codegen::Generator;");
    w.blank();
    w.block("mod generators {", |w| {
        for r in owned {
            w.line(format!("pub mod {};", r.module));
        }
    });
    if providers {
        w.line("mod providers;");
    }
    w.blank();
    w.block("fn main() {", |w| {
        w.block_with(
            "let generators: Vec<Box<dyn Generator>> = vec![",
            "];",
            |w| {
                for r in REFERENCES {
                    let entry = if owned.contains(&r) {
                        r.owned_entry()
                    } else {
                        r.shipped_entry()
                    };
                    w.line(format!("{entry},"));
                }
            },
        );
        if providers {
            w.line("let providers = providers::providers();");
            w.line(
                "std::process::exit(metaobjects_cli::owned_main_with_providers(generators, providers));",
            );
        } else {
            w.line("std::process::exit(metaobjects_cli::owned_main(generators));");
        }
    });
    w.finish()
        .expect("the owned main.rs closes every block it opens")
}

fn write_new(path: &Path, text: &str) -> Result<(), EjectError> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| io("creating", dir, &e))?;
    }
    std::fs::write(path, text).map_err(|e| io("writing", path, &e))
}

/// Write the owned crate's manifest when there is none. Returns the line to print.
fn own_manifest(project_root: &Path, engine: &EngineSource) -> Result<String, EjectError> {
    let manifest = project_root.join(OWNED_MANIFEST);
    if manifest.exists() {
        return Ok(format!("  kept {OWNED_MANIFEST} (already yours)"));
    }
    write_new(&manifest, &scaffold_manifest(engine))?;
    Ok(format!(
        "  wrote {OWNED_MANIFEST} (the engine is {})",
        engine.describe()
    ))
}

/// The text [`eject_provider`] writes: a provider that adds nothing yet.
const PROVIDER_STARTER: &str = include_str!("provider_starter.rs");

/// Give the project a place for its own metamodel vocabulary: `codegen/providers.rs`, and the
/// owned crate around it when it is not there, with every generator still the shipped one.
/// Returns the lines to print. Never changes a file the adopter already has.
pub fn eject_provider(
    project_root: &Path,
    engine: &EngineSource,
) -> Result<Vec<String>, EjectError> {
    let providers = project_root.join(OWNED_PROVIDERS);
    if providers.exists() {
        return Err(EjectError::Refused(format!(
            "{OWNED_PROVIDERS} already exists and is yours: add the provider to its `providers()`."
        )));
    }
    write_new(&providers, PROVIDER_STARTER)?;
    let mut lines = vec![
        format!("wrote {OWNED_PROVIDERS} (an empty provider: add your words to it)"),
        own_manifest(project_root, engine)?,
    ];
    let main = project_root.join(OWNED_MAIN);
    if main.exists() {
        lines.push(format!(
            "{OWNED_MAIN} already exists and is yours: eject never edits it. In it:"
        ));
        lines.push("  add `mod providers;`".to_string());
        lines.push(
            "  replace `metaobjects_cli::owned_main(generators)` with \
             `metaobjects_cli::owned_main_with_providers(generators, providers::providers())`"
                .to_string(),
        );
    } else {
        write_new(&main, &scaffold_main(&[], true))?;
        lines.push(format!("  wrote {OWNED_MAIN} (the generator list)"));
    }
    lines.push(
        "`cargo meta gen` and `cargo meta verify` now build and run the codegen/ crate, and load \
         every model with its providers."
            .to_string(),
    );
    Ok(lines)
}

/// Copy the named generators into `codegen/generators/`, scaffolding the owned crate around
/// them when it is not there. Returns the lines to print. Every name is checked before
/// anything is written, and a file the adopter already has is never changed: a copy only
/// with `force`, `Cargo.toml` and `main.rs` never.
pub fn eject(
    project_root: &Path,
    names: &[String],
    force: bool,
    engine: &EngineSource,
) -> Result<Vec<String>, EjectError> {
    if names.is_empty() {
        return Err(EjectError::Usage(
            "name at least one generator to eject (`cargo meta gen --list` shows them), or pass --undo"
                .to_string(),
        ));
    }
    let wanted = resolve(names)?;
    let existing: Vec<String> = wanted
        .iter()
        .map(|r| r.owned_path())
        .filter(|p| project_root.join(p).exists())
        .collect();
    if !existing.is_empty() && !force {
        return Err(EjectError::Refused(format!(
            "already owned: {}. Eject never overwrites your copy; pass --force to replace it \
             (and discard any edits) with the reference.",
            existing.join(", ")
        )));
    }

    let mut lines = Vec::new();
    for r in &wanted {
        let rel = r.owned_path();
        let path = project_root.join(&rel);
        // A forced copy that already matches the reference byte for byte is not rewritten:
        // an unchanged file keeps its bytes and its timestamp, as in every write path.
        let outcome = match std::fs::read(&path) {
            Ok(bytes) if bytes == r.source.as_bytes() => "unchanged",
            Ok(_) => {
                write_new(&path, r.source)?;
                "replaced"
            }
            Err(_) => {
                write_new(&path, r.source)?;
                "created"
            }
        };
        lines.push(format!("ejected {} -> {rel} [{outcome}]", r.name));
    }

    lines.push(own_manifest(project_root, engine)?);
    let main = project_root.join(OWNED_MAIN);
    if main.exists() {
        lines.push(format!(
            "{OWNED_MAIN} already exists and is yours: eject never edits it. In it:"
        ));
        for r in &wanted {
            lines.push(format!(
                "  add `pub mod {};` inside `mod generators`",
                r.module
            ));
            lines.push(format!(
                "  replace `{}` with `{}`",
                r.shipped_entry(),
                r.owned_entry()
            ));
        }
    } else {
        let providers = project_root.join(OWNED_PROVIDERS).exists();
        let owned: Vec<&Reference> = owned_copies(project_root)
            .into_iter()
            .map(|c| c.reference)
            .collect();
        write_new(&main, &scaffold_main(&owned, providers))?;
        lines.push(format!("  wrote {OWNED_MAIN} (the generator list)"));
    }
    lines.push(
        "The copies are yours: edit them freely. `cargo meta gen` and `cargo meta verify` now \
         build and run the codegen/ crate; `cargo meta gen --list` reports how far an owned copy \
         has drifted from the reference."
            .to_string(),
    );
    Ok(lines)
}

/// Remove owned copies that are still identical to the shipped generator. With no names,
/// every identical copy; with names, exactly those, and a copy that differs is refused
/// unless `force`. Returns the lines to print. Nothing is removed unless every name is.
pub fn undo(project_root: &Path, names: &[String], force: bool) -> Result<Vec<String>, EjectError> {
    let copies = owned_copies(project_root);
    let chosen: Vec<OwnedCopy> = if names.is_empty() {
        let identical: Vec<OwnedCopy> = copies
            .iter()
            .filter(|c| c.state == CopyState::Identical || force)
            .cloned()
            .collect();
        if identical.is_empty() {
            return Ok(vec![if copies.is_empty() {
                format!("no owned generator copies under {OWNED_GENERATORS_DIR}/; nothing to undo.")
            } else {
                format!(
                    "no owned copy is identical to its shipped generator, so nothing was removed: {}. \
                     Pass --force to discard your edits.",
                    copies
                        .iter()
                        .map(|c| format!("{} ({})", c.reference.name, c.state))
                        .collect::<Vec<_>>()
                        .join("; ")
                )
            }]);
        }
        identical
    } else {
        let wanted = resolve(names)?;
        let missing: Vec<&str> = wanted
            .iter()
            .filter(|r| !copies.iter().any(|c| c.reference == **r))
            .map(|r| r.name)
            .collect();
        if !missing.is_empty() {
            return Err(EjectError::Usage(format!(
                "no owned copy of: {} (nothing at {OWNED_GENERATORS_DIR}/). Nothing was removed.",
                missing.join(", ")
            )));
        }
        let chosen: Vec<OwnedCopy> = copies
            .iter()
            .filter(|c| wanted.contains(&c.reference))
            .cloned()
            .collect();
        let differing: Vec<String> = chosen
            .iter()
            .filter(|c| c.state != CopyState::Identical)
            .map(|c| format!("{} ({})", c.reference.name, c.state))
            .collect();
        if !differing.is_empty() && !force {
            return Err(EjectError::Usage(format!(
                "not removed (nothing was changed): {}. Undo drops only copies identical to the \
                 shipped generator. Pass --force to discard your edits.",
                differing.join("; ")
            )));
        }
        chosen
    };

    let mut lines = Vec::new();
    for c in &chosen {
        let rel = c.reference.owned_path();
        let path = project_root.join(&rel);
        std::fs::remove_file(&path).map_err(|e| io("removing", &path, &e))?;
        lines.push(format!("removed {rel}"));
    }
    // An emptied `generators/` goes too; anything else in it is the adopter's and stays.
    let _ = std::fs::remove_dir(project_root.join(OWNED_GENERATORS_DIR));
    if project_root.join(OWNED_MAIN).exists() {
        lines.push(format!(
            "{OWNED_MAIN} is yours: undo never edits it. In it (the crate does not build until you do):"
        ));
        for c in &chosen {
            lines.push(format!("  remove `pub mod {};`", c.reference.module));
            lines.push(format!(
                "  replace `{}` with `{}`",
                c.reference.owned_entry(),
                c.reference.shipped_entry()
            ));
        }
    }
    if owned_copies(project_root).is_empty() && owns_generators(project_root) {
        lines.push(if project_root.join(OWNED_PROVIDERS).exists() {
            format!(
                "No owned generator is left. Keep the codegen/ directory: {OWNED_PROVIDERS} holds \
                 this project's metamodel vocabulary."
            )
        } else {
            "No owned generator is left. Delete the codegen/ directory to go back to running the \
             shipped generators directly."
                .to_string()
        });
    }
    Ok(lines)
}
