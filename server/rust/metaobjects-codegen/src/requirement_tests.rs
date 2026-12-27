//! The `requirement-tests` generator: emits a runnable Rust test crate (`meta_requirement_tests`)
//! with one top-level `#[test] fn <witnessKey>()` per selected requirement test identity (ADR-0057).
//!
//! Because each test function sits at the top level of an integration test file under
//! `meta_requirement_tests/tests/<package>_requirements.rs`, its test name under `cargo test`,
//! `cargo-nextest` and `cargo2junit` is the exact `witnessKey` (with no module prefix), matching
//! `fixtures/requirement-test-identity-conformance/` and `cargo meta verify --requirement-results`.
//!
//! Each test calls `DefaultWitnesses`, which panics, unless the `witness` option names a
//! project-owned type: `{ "type": "<crate>::<Type>", "path": "<witness crate directory>",
//! "crate": "<cargo package name>" }`. The type implements `RequirementWitnesses` and
//! `Default`. `path` is relative to the generated `meta_requirement_tests` directory. `crate`
//! is needed only when the package name differs from the first segment of `type`.

use std::collections::BTreeMap;

use metaobjects::requirement_walk::{
    REQUIREMENT_ATTR_COUNTEREXAMPLE, REQUIREMENT_ATTR_STATEMENT, REQUIREMENT_STATUS_RETIRED,
    RequirementTestGrain, RequirementTestIdentity, WalkedRequirement,
    default_requirement_test_filter, requirement_test_identity, requirement_test_units,
    walk_requirements, witness_key_collisions,
};
use metaobjects_codegen::generator::{
    ERR_UNKNOWN_OPTION, ERR_UNSUPPORTED, EmittedFile, GenContext, GenError, Generator, Options,
    unknown_options,
};
use metaobjects_codegen::names::literal;
use metaobjects_codegen::writer::{CodeWriter, Manifest, RUSTFMT_TOML, file, item, toml_string};

/// Bump when the emitted text changes shape, so a stored skip key never survives it.
const FORMAT: u32 = 1;

pub const CRATE_NAME: &str = "meta_requirement_tests";

pub const BANNER: &str = concat!(
    "// ",
    metaobjects_codegen::emitted::generated_header!("requirement-tests")
);
const MANIFEST_BANNER: &str = metaobjects_codegen::emitted::generated_header!("requirement-tests");

pub(crate) const ERR_WITNESS_KEY_COLLISION: &str = "ERR_REQUIREMENT_WITNESS_KEY_COLLISION";
const KNOWN_OPTIONS: &[&str] = &["grain", "warnUncovered", "witness"];
const MAX_NAMED_UNCOVERED: usize = 5;

/// The requirement-tests generator (default options: concern grain, warn on uncovered).
#[derive(Debug, Clone, Copy, Default)]
pub struct RequirementTestsGenerator;

/// Configured variant of [`RequirementTestsGenerator`].
#[derive(Debug, Clone)]
pub struct ConfiguredRequirementTests {
    pub grain: RequirementTestGrain,
    pub warn_uncovered: bool,
    pub witness: Option<WitnessType>,
}

/// The project-owned type the generated tests call, and the crate that holds it.
#[derive(Debug, Clone)]
pub struct WitnessType {
    pub type_path: String,
    pub path: String,
    pub package: Option<String>,
}

impl WitnessType {
    fn parse(value: &serde_json::Value) -> Option<Self> {
        let map = value.as_object()?;
        if map
            .keys()
            .any(|k| !["type", "path", "crate"].contains(&k.as_str()))
        {
            return None;
        }
        let text = |key: &str| map.get(key).and_then(|v| v.as_str());
        let type_path = text("type")?;
        let is_segment = |s: &str| {
            s.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
                && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        };
        if !type_path.contains("::") || !type_path.split("::").all(is_segment) {
            return None;
        }
        let package = match map.get("crate") {
            Some(v) => Some(v.as_str()?.to_string()),
            None => None,
        };
        Some(Self {
            type_path: type_path.to_string(),
            path: text("path")?.to_string(),
            package,
        })
    }

    fn dependency_name(&self) -> &str {
        self.type_path.split("::").next().unwrap_or_default()
    }
}

impl Default for ConfiguredRequirementTests {
    fn default() -> Self {
        Self {
            grain: RequirementTestGrain::Concern,
            warn_uncovered: true,
            witness: None,
        }
    }
}

fn configure_from(
    base: &ConfiguredRequirementTests,
    name: &str,
    options: &Options,
) -> Result<Box<dyn Generator>, GenError> {
    if options.keys().any(|k| !KNOWN_OPTIONS.contains(&k.as_str())) {
        return Err(unknown_options(name, options, KNOWN_OPTIONS));
    }
    let mut next = base.clone();
    if let Some(v) = options.get("grain") {
        let Some(s) = v.as_str() else {
            return Err(GenError::new(
                ERR_UNKNOWN_OPTION,
                "requirement-tests: option \"grain\" must be \"concern\" or \"member\"",
            ));
        };
        next.grain = RequirementTestGrain::parse(s).map_err(|msg| {
            GenError::new(ERR_UNKNOWN_OPTION, format!("requirement-tests: {msg}"))
        })?;
    }
    if let Some(v) = options.get("warnUncovered") {
        let Some(b) = v.as_bool() else {
            return Err(GenError::new(
                ERR_UNKNOWN_OPTION,
                "requirement-tests: option \"warnUncovered\" must be a boolean",
            ));
        };
        next.warn_uncovered = b;
    }
    if let Some(v) = options.get("witness") {
        let Some(witness) = WitnessType::parse(v) else {
            return Err(GenError::new(
                ERR_UNKNOWN_OPTION,
                "requirement-tests: option \"witness\" must be { \"type\": \"<crate>::<Type>\", \"path\": \"<witness crate directory>\", \"crate\": \"<cargo package name, optional>\" }",
            ));
        };
        next.witness = Some(witness);
    }
    Ok(Box::new(next))
}

impl Generator for RequirementTestsGenerator {
    fn name(&self) -> &str {
        "requirement-tests"
    }

    fn identity(&self) -> String {
        format!("requirement-tests:{FORMAT}")
    }

    fn configure(&self, options: &Options) -> Result<Box<dyn Generator>, GenError> {
        configure_from(&ConfiguredRequirementTests::default(), self.name(), options)
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        ConfiguredRequirementTests::default().generate(ctx)
    }
}

impl Generator for ConfiguredRequirementTests {
    fn name(&self) -> &str {
        "requirement-tests"
    }

    fn identity(&self) -> String {
        let grain = match self.grain {
            RequirementTestGrain::Concern => "concern",
            RequirementTestGrain::Member => "member",
        };
        format!(
            "requirement-tests:{FORMAT}:grain={grain}:warn={}:witness={:?}",
            self.warn_uncovered, self.witness
        )
    }

    fn configure(&self, options: &Options) -> Result<Box<dyn Generator>, GenError> {
        configure_from(self, self.name(), options)
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        generate_requirement_tests(ctx, self)
    }
}

struct PlannedTest {
    identity: RequirementTestIdentity,
    statement: String,
    counterexample: String,
    claims: Vec<(String, String)>,
}

fn package_file_stem(pkg: &str) -> String {
    if pkg.is_empty() {
        return "root_requirements".to_string();
    }
    let mut out = String::new();
    let mut in_sep = false;
    for ch in pkg.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            in_sep = false;
        } else if !in_sep {
            out.push('_');
            in_sep = true;
        }
    }
    let trimmed = out.trim_matches('_');
    if trimmed.is_empty() {
        "root_requirements".to_string()
    } else {
        format!("{trimmed}_requirements")
    }
}

fn skip_reason(identity: &RequirementTestIdentity) -> String {
    match identity.skip.as_deref() {
        Some(REQUIREMENT_STATUS_RETIRED) => {
            "retired - the capability was deliberately removed; assert it stays removed".to_string()
        }
        Some(other) => format!("{other} - not built yet"),
        None => String::new(),
    }
}

fn push_comment_lines(w: &mut CodeWriter, prefix: &str, text: &str) {
    let mut emitted = false;
    for line in text.lines() {
        let safe = line.replace("*/", "* /").replace('\0', "\\x00");
        let head = if !emitted { prefix } else { "// " };
        let full = format!("{head}{safe}");
        w.line(full.trim_end());
        emitted = true;
    }
    if !emitted {
        w.line(prefix.trim_end());
    }
}

fn render_manifest(witness: Option<&WitnessType>) -> String {
    let mut m = Manifest::new();
    m.comment(MANIFEST_BANNER);
    m.blank();
    m.table("package");
    m.entry("name", &toml_string(CRATE_NAME));
    m.entry("version", &toml_string("0.1.0"));
    m.entry("edition", &toml_string("2021"));
    m.entry("publish", "false");
    if let Some(w) = witness {
        let package = w.package.as_ref().map_or_else(String::new, |name| {
            format!("package = {}, ", toml_string(name))
        });
        m.blank();
        m.table("dev-dependencies");
        m.entry(
            w.dependency_name(),
            &format!("{{ {package}path = {} }}", toml_string(&w.path)),
        );
    }
    m.finish()
}

fn render_lib(planned: &[PlannedTest]) -> Result<String, GenError> {
    let mut items = Vec::new();
    let trait_item = item(|w| {
        w.line("/// Project-owned witness implementations for generated requirement tests.");
        w.open("pub trait RequirementWitnesses {");
        for (idx, t) in planned.iter().enumerate() {
            if idx > 0 {
                w.blank();
            }
            w.line(format!("/// {}", t.identity.id));
            w.line("#[allow(non_snake_case)]");
            w.open(format!("fn {}(&self) {{", t.identity.witness_key));
            let msg = format!(
                "unimplemented requirement: {} - implement RequirementWitnesses::{}() so that it fails when: {}",
                t.identity.id, t.identity.witness_key, t.counterexample
            );
            w.line(format!("panic!(\"{{}}\", {});", literal(&msg)));
            w.close("}");
        }
        w.close("}");
    })
    .map_err(|e| GenError::new(ERR_UNSUPPORTED, e.to_string()))?;
    items.push(trait_item);

    let default_item = item(|w| {
        w.line("/// Default witness struct: every unimplemented requirement panics with its counterexample.");
        w.line("pub struct DefaultWitnesses;");
        w.blank();
        w.line("impl RequirementWitnesses for DefaultWitnesses {}");
    })
    .map_err(|e| GenError::new(ERR_UNSUPPORTED, e.to_string()))?;
    items.push(default_item);

    Ok(file(BANNER, &items))
}

fn render_package_tests(
    tests: &[&PlannedTest],
    witness: Option<&WitnessType>,
) -> Result<String, GenError> {
    let mut items = Vec::new();
    let use_item = item(|w| {
        w.line(match witness {
            Some(_) => format!("use {CRATE_NAME}::RequirementWitnesses;"),
            None => format!("use {CRATE_NAME}::{{DefaultWitnesses, RequirementWitnesses}};"),
        });
    })
    .map_err(|e| GenError::new(ERR_UNSUPPORTED, e.to_string()))?;
    items.push(use_item);

    for t in tests {
        let fn_item = item(|w| {
            push_comment_lines(w, "// ", &t.identity.id);
            push_comment_lines(w, "// ", &t.statement);
            push_comment_lines(w, "// Counterexample: ", &t.counterexample);
            let status_text = t.identity.status.as_deref().unwrap_or("(none)");
            w.line(format!("// Status: {status_text}"));
            if t.claims.is_empty() {
                w.line("// Claims: (none)");
            } else {
                for (r, c) in &t.claims {
                    push_comment_lines(w, "// Claims: ", &format!("{r}  ({c})"));
                }
            }
            w.line(format!("// Digest: {}", t.identity.digest));
            w.line("#[test]");
            w.line("#[allow(non_snake_case)]");
            if t.identity.skip.is_some() {
                w.line(format!(
                    "#[ignore = {}]",
                    literal(&skip_reason(&t.identity))
                ));
            }
            w.open(format!("fn {}() {{", t.identity.witness_key));
            if t.identity.skip.is_none() {
                let key = &t.identity.witness_key;
                w.line(match witness {
                    Some(owned) => format!(
                        "RequirementWitnesses::{key}(&<{} as Default>::default());",
                        owned.type_path
                    ),
                    None => format!("DefaultWitnesses.{key}();"),
                });
            }
            w.close("}");
        })
        .map_err(|e| GenError::new(ERR_UNSUPPORTED, e.to_string()))?;
        items.push(fn_item);
    }

    Ok(file(BANNER, &items))
}

fn generate_requirement_tests(
    ctx: &GenContext<'_>,
    cfg: &ConfiguredRequirementTests,
) -> Result<Vec<EmittedFile>, GenError> {
    let in_ledger = |fqn: &str| ctx.collection.in_ledger(fqn);
    let walked: Vec<WalkedRequirement> = walk_requirements(ctx.tree, ctx.root, Some(&in_ledger));
    if walked.is_empty() {
        return Ok(Vec::new());
    }

    let mut planned = Vec::new();
    let mut uncovered = Vec::new();
    for item in walked {
        if !default_requirement_test_filter(&item.view) {
            uncovered.push(item.view.path.clone());
            continue;
        }
        let statement = ctx
            .tree
            .attr(item.node, REQUIREMENT_ATTR_STATEMENT)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let counterexample = ctx
            .tree
            .attr(item.node, REQUIREMENT_ATTR_COUNTEREXAMPLE)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        for (unit, targets) in requirement_test_units(&item, cfg.grain) {
            let identity = requirement_test_identity(ctx.tree, &item, &unit);
            let claims = targets
                .into_iter()
                .map(|t| (t.r, t.concern))
                .collect::<Vec<_>>();
            planned.push(PlannedTest {
                identity,
                statement: statement.clone(),
                counterexample: counterexample.clone(),
                claims,
            });
        }
    }

    if cfg.warn_uncovered && !uncovered.is_empty() {
        let shown: Vec<&str> = uncovered
            .iter()
            .take(MAX_NAMED_UNCOVERED)
            .map(String::as_str)
            .collect();
        let more = if uncovered.len() > MAX_NAMED_UNCOVERED {
            format!(", and {} more", uncovered.len() - MAX_NAMED_UNCOVERED)
        } else {
            String::new()
        };
        eprintln!(
            "[requirement-tests] {} requirement(s) matched no filter and get no test. If that is deliberate, set warnUncovered: false to silence this. Uncovered: {}{more}.",
            uncovered.len(),
            shown.join(", ")
        );
    }

    if planned.is_empty() {
        return Ok(Vec::new());
    }

    planned
        .sort_by(|a, b| metaobjects::requirement_walk::cmp_utf16(&a.identity.id, &b.identity.id));

    let identities: Vec<RequirementTestIdentity> =
        planned.iter().map(|p| p.identity.clone()).collect();
    let collisions = witness_key_collisions(&identities);
    if !collisions.is_empty() {
        let pairs: Vec<String> = collisions
            .into_iter()
            .map(|(a, b)| {
                let key = identities
                    .iter()
                    .find(|t| t.id == a)
                    .map(|t| t.witness_key.as_str())
                    .unwrap_or("");
                format!("'{a}' and '{b}' (witness key {key})")
            })
            .collect();
        return Err(GenError::new(
            ERR_WITNESS_KEY_COLLISION,
            format!(
                "{ERR_WITNESS_KEY_COLLISION}: two requirement tests map to one witness key, so one witness could not serve both. Rename one so the names differ in more than punctuation: {}",
                pairs.join("; ")
            ),
        ));
    }

    let mut by_pkg: BTreeMap<String, Vec<&PlannedTest>> = BTreeMap::new();
    for p in &planned {
        by_pkg
            .entry(p.identity.package.clone())
            .or_default()
            .push(p);
    }

    let mut out = vec![
        EmittedFile::new(
            format!("{CRATE_NAME}/Cargo.toml"),
            render_manifest(cfg.witness.as_ref()),
        ),
        EmittedFile::new(format!("{CRATE_NAME}/rustfmt.toml"), RUSTFMT_TOML),
        EmittedFile::new(format!("{CRATE_NAME}/src/lib.rs"), render_lib(&planned)?),
    ];
    for (pkg, tests) in by_pkg {
        let stem = package_file_stem(&pkg);
        out.push(EmittedFile::new(
            format!("{CRATE_NAME}/tests/{stem}.rs"),
            render_package_tests(&tests, cfg.witness.as_ref())?,
        ));
    }
    Ok(out)
}
