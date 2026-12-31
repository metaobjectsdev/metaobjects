//! The project's generator list: which generators `cargo meta gen` and `verify` run.
//!
//! A project chooses its generators in `metaobjects.config.json` at the project root, the way
//! `metaobjects.config.ts`, `codegen/Generators.cs`, the pom and `metaobjects.config.yaml` do in
//! the other ports, so changing the list never needs an eject:
//!
//! ```json
//! { "generators": ["entity", "rules-names", "contract-types", "repository", "service", "client", "commands", "render-helper", "output-parser", "output-prompt"] }
//! ```
//!
//! An entry is a generator's name, or `{"name": "...", "options": {...}}` to construct it with
//! options: they reach the generator through [`crate::Generator::configure`], and a generator
//! refuses an option it does not take, so a misspelt one fails the run instead of being
//! ignored. Of the shipped generators only `shared-model`, `metamodel-docs`, `agent-docs` and
//! `docs-site` take options.
//! The list carries no layer or set settings,
//! because a layer is only a generator. A project with no such file runs every generator its host
//! offers but the opt-in ones (the `names` constants, a crate per package no project asked for, the
//! `service-routes` transport, which brings a web framework into
//! the build, the `shared-model` publisher, and the docs generators `metamodel-docs`,
//! `requirements`, `agent-docs` and `docs-site`, which write pages no project asked for), which is
//! what a project did before the file existed. A list may leave a generator
//! out; generated files of a generator that left the list are swept like those of any
//! generator that stops emitting them (an edited one is refused by name).
//!
//! The file is the tool's own, not the shared `.metaobjects/config.json`: that file's keys are
//! one contract across six ports, and a generator list is each port's own way of choosing.

use std::collections::BTreeMap;
use std::path::Path;

use crate::eject;
use crate::generator::Options;
use crate::port_gaps;
use crate::writer::toml_string;

/// The file that holds the list, from the project root.
pub const GENERATOR_LIST_FILE: &str = "metaobjects.config.json";

/// The generator-list key.
const KEY: &str = "generators";
/// The optional top-level key mapping metadata packages to external Cargo crates
/// that supply `@provided` value objects and `@provided` enums (ADR-0026).
pub const PROVIDED_PACKAGES_KEY: &str = "providedPackages";
/// The keys an entry written as an object takes.
const ENTRY_NAME: &str = "name";
const ENTRY_OPTIONS: &str = "options";

/// Where Cargo finds a provided crate: exactly one of `path`, `workspace: true`, or `version`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProvidedSource {
    /// Local path relative to the project root (or absolute).
    Path(String),
    /// Inherited from `[workspace.dependencies]`.
    Workspace,
    /// SemVer version requirement from a registry.
    Version(String),
}

/// One entry of `"providedPackages"` in `metaobjects.config.json`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProvidedPackage {
    /// Cargo package/crate name (e.g. `"my_money"` or `"my-money"`).
    pub crate_name: String,
    /// Optional Rust module path inside the crate (e.g. `"domain::money"`). `None` = crate root.
    pub module: Option<String>,
    /// Exactly one of `path`, `workspace: true`, or `version`.
    pub source: ProvidedSource,
}

impl ProvidedPackage {
    /// The Rust crate identifier (`my-money` -> `my_money`).
    pub fn rust_crate_ident(&self) -> String {
        self.crate_name.replace('-', "_")
    }

    /// The `use` module prefix (`my_money` or `my_money::domain::money`).
    pub fn use_module_path(&self) -> String {
        let ident = self.rust_crate_ident();
        match &self.module {
            Some(m) if !m.is_empty() => format!("{ident}::{m}"),
            _ => ident,
        }
    }

    /// Cargo `[dependencies]` value string for a generated crate located at `dep_prefix`
    /// below the project root (e.g. `"../../"` for `<out>/<crate>/Cargo.toml`).
    pub fn cargo_dep(&self, dep_prefix: &str) -> String {
        match &self.source {
            ProvidedSource::Path(p) => {
                let rel = if Path::new(p).is_absolute() {
                    p.clone()
                } else {
                    let trimmed = p.strip_prefix("./").unwrap_or(p.as_str());
                    format!("{dep_prefix}{trimmed}")
                };
                format!("{{ path = {} }}", toml_string(&rel))
            }
            ProvidedSource::Workspace => "{ workspace = true }".to_string(),
            ProvidedSource::Version(v) => toml_string(v),
        }
    }
}

/// Resolved `"providedPackages"` configuration threaded through [`crate::GenContext`].
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ProvidedPackages {
    /// Metadata package (e.g. `"acme::common"`) -> external crate configuration.
    pub packages: BTreeMap<String, ProvidedPackage>,
    /// Relative prefix from a generated crate directory (`<out>/<crate>/`) back to the project root.
    pub dep_prefix: String,
}

impl ProvidedPackages {
    pub fn is_empty(&self) -> bool {
        self.packages.is_empty()
    }

    /// Canonical fingerprint string for the skip key (only hashed when non-empty).
    pub fn fingerprint_text(&self) -> String {
        let mut out = String::new();
        out.push_str(&self.dep_prefix);
        for (pkg, cfg) in &self.packages {
            out.push('\n');
            out.push_str(pkg);
            out.push('=');
            out.push_str(&cfg.crate_name);
            if let Some(m) = &cfg.module {
                out.push_str("::");
                out.push_str(m);
            }
            out.push('|');
            out.push_str(&cfg.cargo_dep(&self.dep_prefix));
        }
        out
    }
}

/// Full parsed `metaobjects.config.json`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ProjectConfig {
    pub generators: Vec<Entry>,
    pub provided_packages: BTreeMap<String, ProvidedPackage>,
}

/// One entry of the list: a generator, and the options the project constructs it with
/// (empty for an entry written as a bare name).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Entry {
    pub name: String,
    pub options: Options,
}

impl Entry {
    /// An entry with no options.
    pub fn named(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            options: Options::new(),
        }
    }
}

/// The generator names of `entries`, in order.
pub fn names(entries: &[Entry]) -> Vec<String> {
    entries.iter().map(|e| e.name.clone()).collect()
}

/// The list the project wrote, in the order it wrote it, or `None` when the project has no
/// such file. Anything wrong with the file is an error naming the file and what to change.
pub fn read(project_root: &Path) -> Result<Option<Vec<Entry>>, String> {
    read_config(project_root).map(|opt| opt.map(|c| c.generators))
}

/// Read the full `metaobjects.config.json` (both `"generators"` and optional `"providedPackages"`),
/// or `None` when the file does not exist.
pub fn read_config(project_root: &Path) -> Result<Option<ProjectConfig>, String> {
    let path = project_root.join(GENERATOR_LIST_FILE);
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("reading {GENERATOR_LIST_FILE}: {e}")),
    };
    parse_config(&text).map(Some)
}

/// The list in `text`, the contents of [`GENERATOR_LIST_FILE`].
pub fn parse(text: &str) -> Result<Vec<Entry>, String> {
    parse_config(text).map(|c| c.generators)
}

/// Parse the full contents of [`GENERATOR_LIST_FILE`].
pub fn parse_config(text: &str) -> Result<ProjectConfig, String> {
    let value: serde_json::Value = serde_json::from_str(text)
        .map_err(|e| format!("{GENERATOR_LIST_FILE} is not valid JSON: {e}"))?;
    let Some(object) = value.as_object() else {
        return Err(format!(
            "{GENERATOR_LIST_FILE} must be an object with a \"{KEY}\" list, as written by `cargo meta init`"
        ));
    };
    if let Some(unknown) = object
        .keys()
        .find(|k| k.as_str() != KEY && k.as_str() != PROVIDED_PACKAGES_KEY)
    {
        return Err(format!(
            "{GENERATOR_LIST_FILE} has an unknown key \"{unknown}\". Valid keys are \"{KEY}\" \
             (the generators to run, each a name or {{\"{ENTRY_NAME}\": ..., \"{ENTRY_OPTIONS}\": {{...}}}}) \
             and \"{PROVIDED_PACKAGES_KEY}\" (external crates for @provided types). A layer is just a generator"
        ));
    }
    let Some(list) = object.get(KEY).and_then(|v| v.as_array()) else {
        return Err(format!(
            "{GENERATOR_LIST_FILE} needs a \"{KEY}\" list of generator names, \
             for example {}",
            example()
        ));
    };
    let mut entries: Vec<Entry> = Vec::with_capacity(list.len());
    for item in list {
        let entry = entry(item)?;
        if entries.iter().any(|e| e.name == entry.name) {
            return Err(format!(
                "{GENERATOR_LIST_FILE}: \"{}\" is listed twice; a generator runs once",
                entry.name
            ));
        }
        entries.push(entry);
    }
    let provided_packages = match object.get(PROVIDED_PACKAGES_KEY) {
        None => BTreeMap::new(),
        Some(v) => parse_provided_packages(v)?,
    };
    Ok(ProjectConfig {
        generators: entries,
        provided_packages,
    })
}

fn parse_provided_packages(
    value: &serde_json::Value,
) -> Result<BTreeMap<String, ProvidedPackage>, String> {
    let Some(map) = value.as_object() else {
        return Err(format!(
            "{GENERATOR_LIST_FILE}: \"{PROVIDED_PACKAGES_KEY}\" must be an object mapping \
             metadata package names to crate entries"
        ));
    };
    let mut out = BTreeMap::new();
    for (pkg, raw) in map {
        let Some(obj) = raw.as_object() else {
            return Err(format!(
                "{GENERATOR_LIST_FILE}: \"{PROVIDED_PACKAGES_KEY}\".\"{pkg}\" must be an object \
                 with \"crate\" and exactly one of \"path\", \"workspace\": true, or \"version\""
            ));
        };
        if let Some(unknown) = obj.keys().find(|k| {
            !matches!(
                k.as_str(),
                "crate" | "module" | "path" | "workspace" | "version"
            )
        }) {
            return Err(format!(
                "{GENERATOR_LIST_FILE}: \"{PROVIDED_PACKAGES_KEY}\".\"{pkg}\" has unknown key \
                 \"{unknown}\"; valid keys are \"crate\", optional \"module\", and exactly one of \
                 \"path\", \"workspace\", or \"version\""
            ));
        }
        let Some(crate_name) = obj
            .get("crate")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        else {
            return Err(format!(
                "{GENERATOR_LIST_FILE}: \"{PROVIDED_PACKAGES_KEY}\".\"{pkg}\" requires a non-empty \
                 string \"crate\""
            ));
        };
        let module = match obj.get("module") {
            None => None,
            Some(v) => match v.as_str().filter(|s| !s.is_empty()) {
                Some(m) => Some(m.to_string()),
                None => {
                    return Err(format!(
                        "{GENERATOR_LIST_FILE}: \"{PROVIDED_PACKAGES_KEY}\".\"{pkg}\".\"module\" \
                         must be a non-empty string"
                    ));
                }
            },
        };
        let mut sources: Vec<ProvidedSource> = Vec::new();
        if let Some(v) = obj.get("path") {
            match v.as_str().filter(|s| !s.is_empty()) {
                Some(p) => sources.push(ProvidedSource::Path(p.to_string())),
                None => {
                    return Err(format!(
                        "{GENERATOR_LIST_FILE}: \"{PROVIDED_PACKAGES_KEY}\".\"{pkg}\".\"path\" \
                         must be a non-empty string"
                    ));
                }
            }
        }
        if let Some(v) = obj.get("workspace") {
            if v.as_bool() == Some(true) {
                sources.push(ProvidedSource::Workspace);
            } else {
                return Err(format!(
                    "{GENERATOR_LIST_FILE}: \"{PROVIDED_PACKAGES_KEY}\".\"{pkg}\".\"workspace\" \
                     must be true (or omit it and specify \"path\" or \"version\")"
                ));
            }
        }
        if let Some(v) = obj.get("version") {
            match v.as_str().filter(|s| !s.is_empty()) {
                Some(ver) => sources.push(ProvidedSource::Version(ver.to_string())),
                None => {
                    return Err(format!(
                        "{GENERATOR_LIST_FILE}: \"{PROVIDED_PACKAGES_KEY}\".\"{pkg}\".\"version\" \
                         must be a non-empty string"
                    ));
                }
            }
        }
        if sources.len() != 1 {
            return Err(format!(
                "{GENERATOR_LIST_FILE}: \"{PROVIDED_PACKAGES_KEY}\".\"{pkg}\" must set exactly \
                 one of \"path\", \"workspace\": true, or \"version\" (got {})",
                sources.len()
            ));
        }
        out.insert(
            pkg.clone(),
            ProvidedPackage {
                crate_name: crate_name.to_string(),
                module,
                source: sources.remove(0),
            },
        );
    }
    Ok(out)
}

/// One entry: a name, or an object with a `name` and optional `options`.
fn entry(item: &serde_json::Value) -> Result<Entry, String> {
    let shape = || {
        format!(
            "{GENERATOR_LIST_FILE}: every entry of \"{KEY}\" is a generator name (a string) or \
             {{\"{ENTRY_NAME}\": \"...\", \"{ENTRY_OPTIONS}\": {{...}}}}, got {item}"
        )
    };
    if let Some(name) = item.as_str() {
        return Ok(Entry::named(name));
    }
    let Some(object) = item.as_object() else {
        return Err(shape());
    };
    let Some(name) = object.get(ENTRY_NAME).and_then(|v| v.as_str()) else {
        return Err(shape());
    };
    if let Some(unknown) = object
        .keys()
        .find(|k| k.as_str() != ENTRY_NAME && k.as_str() != ENTRY_OPTIONS)
    {
        return Err(format!(
            "{GENERATOR_LIST_FILE}: the entry for \"{name}\" has an unknown key \"{unknown}\"; \
             an entry takes \"{ENTRY_NAME}\" and \"{ENTRY_OPTIONS}\" (the generator's own options)"
        ));
    }
    let options = match object.get(ENTRY_OPTIONS) {
        None => Options::new(),
        Some(serde_json::Value::Object(o)) => o.clone(),
        Some(other) => {
            return Err(format!(
                "{GENERATOR_LIST_FILE}: the \"{ENTRY_OPTIONS}\" of \"{name}\" must be an object of \
                 option names to values, got {other}"
            ));
        }
    };
    Ok(Entry {
        name: name.to_string(),
        options,
    })
}

/// Check a list against the generators a host offers: each name is one of them, and a shipped
/// generator that builds on another has it in the list too.
pub fn check(names: &[String], available: &[&str]) -> Result<(), String> {
    if let Some(bad) = names.iter().find(|n| !available.contains(&n.as_str())) {
        return Err(port_gaps::generator_or(&[bad], || {
            format!(
                "{GENERATOR_LIST_FILE} lists the generator \"{bad}\", which is not available; \
                 available: {}. (`cargo meta gen --list` shows them)",
                available.join(", ")
            )
        }));
    }
    for name in names {
        let Some(shipped) = eject::reference(name) else {
            continue;
        };
        if let Some(missing) = shipped
            .needs
            .iter()
            .find(|n| !names.iter().any(|x| x == **n))
        {
            return Err(format!(
                "{GENERATOR_LIST_FILE} lists \"{name}\" without \"{missing}\", which it builds on; \
                 add \"{missing}\" to \"{KEY}\" or take \"{name}\" out"
            ));
        }
    }
    Ok(())
}

/// The opt-in axum transport, the one opt-in generator `cargo meta init --transport` lists.
pub(crate) const TRANSPORT: &str = "service-routes";

/// Every shipped generator's name, in the order a run applies them.
pub fn shipped_names() -> Vec<&'static str> {
    eject::REFERENCES.iter().map(|r| r.name).collect()
}

/// Whether a project with no list runs the generator `name`: every one but a shipped opt-in.
pub fn runs_unlisted(name: &str) -> bool {
    !eject::reference(name).is_some_and(|r| r.opt_in)
}

fn example() -> String {
    format!(
        "{{ \"{KEY}\": [{}] }}",
        shipped_names()
            .iter()
            .filter(|n| runs_unlisted(n))
            .map(|n| format!("\"{n}\""))
            .collect::<Vec<_>>()
            .join(", ")
    )
}

/// The text `cargo meta init` writes: every shipped generator but the opt-in ones, and the axum
/// transport (`service-routes`) too with `transport`, so a new project generates what it always
/// has and removes one by deleting a line. The docs generators are never listed.
pub fn scaffold(transport: bool) -> String {
    let items = eject::REFERENCES
        .iter()
        .filter(|r| !r.opt_in || (transport && r.name == TRANSPORT))
        .map(|r| format!("    \"{}\"", r.name))
        .collect::<Vec<_>>()
        .join(",\n");
    format!("{{\n  \"{KEY}\": [\n{items}\n  ]\n}}\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(list: &[&str]) -> Vec<String> {
        list.iter().map(ToString::to_string).collect()
    }

    #[test]
    fn the_scaffold_parses_and_names_every_shipped_generator_in_run_order() {
        assert_eq!(
            names(&parse(&scaffold(false)).unwrap()),
            s(&[
                "entity",
                "rules-names",
                "contract-types",
                "repository",
                "service",
                "client",
                "commands",
                "render-helper",
                "output-parser",
                "output-prompt"
            ])
        );
        assert!(check(&names(&parse(&scaffold(false)).unwrap()), &shipped_names()).is_ok());
        let all = names(&parse(&scaffold(true)).unwrap());
        let mut without_transport = all.clone();
        without_transport.retain(|n| n != "service-routes");
        assert_eq!(all.len(), without_transport.len() + 1);
        assert_eq!(without_transport, names(&parse(&scaffold(false)).unwrap()));
        assert!(check(&all, &shipped_names()).is_ok());
        for docs in ["metamodel-docs", "requirements", "agent-docs", "docs-site"] {
            assert!(!all.iter().any(|n| n == docs), "{docs}");
        }
        assert!(
            !runs_unlisted("service-routes")
                && !runs_unlisted("metamodel-docs")
                && !runs_unlisted("requirements")
                && !runs_unlisted("agent-docs")
                && !runs_unlisted("docs-site")
                && runs_unlisted("entity")
        );
    }

    #[test]
    fn a_file_that_is_not_a_list_of_names_is_refused_with_what_to_change() {
        for (text, wants) in [
            ("{", "not valid JSON"),
            ("[]", "must be an object"),
            ("{}", "needs a \"generators\" list"),
            (
                "{\"generators\": \"entity\"}",
                "needs a \"generators\" list",
            ),
            ("{\"generators\": [1]}", "generator name (a string)"),
            (
                "{\"generators\": [{\"options\": {}}]}",
                "generator name (a string)",
            ),
            (
                "{\"generators\": [{\"name\": \"entity\", \"packages\": []}]}",
                "the entry for \"entity\" has an unknown key \"packages\"",
            ),
            (
                "{\"generators\": [{\"name\": \"entity\", \"options\": []}]}",
                "must be an object of option names",
            ),
            (
                "{\"generators\": [\"entity\", {\"name\": \"entity\"}]}",
                "listed twice",
            ),
            ("{\"generators\": [\"entity\", \"entity\"]}", "listed twice"),
            (
                "{\"generators\": [], \"layers\": {}}",
                "unknown key \"layers\"",
            ),
        ] {
            let e = parse(text).unwrap_err();
            assert!(e.contains(wants), "{text}: {e}");
            assert!(e.contains(GENERATOR_LIST_FILE), "{e}");
        }
        assert_eq!(parse("{\"generators\": []}").unwrap(), Vec::<Entry>::new());
    }

    #[test]
    fn an_entry_is_a_name_or_a_name_with_its_options() {
        let entries =
            parse(r#"{"generators": ["entity", {"name": "client", "options": {"pageSize": 25}}, {"name": "commands"}]}"#)
                .unwrap();
        assert_eq!(names(&entries), s(&["entity", "client", "commands"]));
        assert!(entries[0].options.is_empty() && entries[2].options.is_empty());
        assert_eq!(
            entries[1].options.get("pageSize"),
            Some(&serde_json::json!(25))
        );
    }

    #[test]
    fn a_name_nothing_offers_and_a_missing_dependency_are_refused() {
        let available = shipped_names();
        let e = check(&s(&["entity", "nope"]), &available).unwrap_err();
        assert!(
            e.contains("\"nope\"")
                && e.contains("available: entity, names, rules-names, contract-types, repository, service, service-routes, client, commands, render-helper, output-parser, output-prompt, requirement-tests, security-tests, shared-model, metamodel-docs, requirements, agent-docs"),
            "{e}"
        );
        let e = check(&s(&["client"]), &available).unwrap_err();
        assert!(e.contains("\"client\" without \"entity\""), "{e}");
        let e = check(&s(&["entity", "commands"]), &available).unwrap_err();
        assert!(e.contains("\"commands\" without \"client\""), "{e}");
        assert!(check(&s(&["entity", "client"]), &available).is_ok());
        assert!(check(&s(&["entity"]), &available).is_ok());
        // A project's own generator has no declared dependencies.
        assert!(check(&s(&["mine"]), &["mine"]).is_ok());
    }

    #[test]
    fn provided_packages_parses_and_validates_all_source_kinds() {
        let cfg = parse_config(
            r#"{
                "generators": ["entity"],
                "providedPackages": {
                    "acme::common": { "crate": "ext-money", "path": "./crates/ext-money" },
                    "acme::geo": { "crate": "ext_geo", "module": "addr", "workspace": true },
                    "acme::iso": { "crate": "iso_currency", "version": "0.5" }
                }
            }"#,
        )
        .unwrap();
        assert_eq!(cfg.provided_packages.len(), 3);
        let money = &cfg.provided_packages["acme::common"];
        assert_eq!(money.rust_crate_ident(), "ext_money");
        assert_eq!(money.use_module_path(), "ext_money");
        assert_eq!(
            money.cargo_dep("../../"),
            "{ path = \"../../crates/ext-money\" }"
        );
        let geo = &cfg.provided_packages["acme::geo"];
        assert_eq!(geo.use_module_path(), "ext_geo::addr");
        assert_eq!(geo.cargo_dep("../../"), "{ workspace = true }");
        let iso = &cfg.provided_packages["acme::iso"];
        assert_eq!(iso.cargo_dep("../../"), "\"0.5\"");

        for (bad, wants) in [
            (
                r#"{"generators": [], "providedPackages": []}"#,
                "must be an object",
            ),
            (
                r#"{"generators": [], "providedPackages": {"acme::a": {"crate": "x"}}}"#,
                "exactly one of",
            ),
            (
                r#"{"generators": [], "providedPackages": {"acme::a": {"crate": "x", "path": "./x", "version": "1.0"}}}"#,
                "exactly one of",
            ),
            (
                r#"{"generators": [], "providedPackages": {"acme::a": {"crate": "x", "workspace": false}}}"#,
                "must be true",
            ),
            (
                r#"{"generators": [], "providedPackages": {"acme::a": {"path": "./x"}}}"#,
                "requires a non-empty string \"crate\"",
            ),
            (
                r#"{"generators": [], "providedPackages": {"acme::a": {"crate": "x", "path": "./x", "extra": 1}}}"#,
                "unknown key \"extra\"",
            ),
        ] {
            let err = parse_config(bad).unwrap_err();
            assert!(err.contains(wants), "{bad}: {err}");
            assert!(err.contains(PROVIDED_PACKAGES_KEY), "{bad}: {err}");
        }
    }
}
