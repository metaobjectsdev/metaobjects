//! The `cargo meta` command.
//!
//! Cargo runs `cargo-<name>` for `cargo <name>` and passes `<name>` as the first argument, so
//! the binary accepts both `cargo-meta meta gen` (how cargo calls it) and `cargo-meta gen`.
//! The commands are written against `Write` handles so they run in tests without a process.
//!
//! The command line follows the contract the other ports' tools share
//! (`docs/features/cli.md`): exit 0 on success, 1 when the run failed (a model that does not
//! load, a refused file, drift), 2 for a usage error; an unknown flag names the flags the
//! command takes; `--version` prints the bare version.
//!
//! A project that owns generators (`cargo meta eject`) has a `codegen/` crate. `gen` and
//! `verify` build and run that crate instead of the shipped generators, and the crate calls
//! back into [`owned_main`], so both paths are this one command line.

use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};

use agent_check::Switch;
use metaobjects::collection::{discover_collection_root, resolve_collection};
use metaobjects::config::{VerifyRequirementsVerified, load_config};
use metaobjects::dependencies::read_lock;
use metaobjects::dependency_check::{
    CheckStatus, check_dependencies, format_check_line, summary_line,
};
use metaobjects::model_rules::ModelRuleDiagnostic;
use metaobjects::naming::NamingRegistry;
use metaobjects::providers::Provider;
use metaobjects::requirement_check::{RequirementCheckResult, format_requirement_summary};
use metaobjects::rules_check::{Diagnostic, Severity};
use metaobjects::sources::{CONFIG_FILE, DEFAULT_METADATA_DIR, DEFAULT_METAOBJECTS_DIR};
use metaobjects::timing::{LoadTimings, ms, render_table};
use metaobjects_codegen::eject::{self, CopyState, EjectError, EngineSource};
use metaobjects_codegen::engine::{
    ChangeKind, OWNED_MANIFEST, Outcome, RunError, RunOptions, RunReport, VerifyReport, renames_of,
    verify_requirements,
};
use metaobjects_codegen::generator_list::{self, GENERATOR_LIST_FILE};
use metaobjects_codegen::{Generator, port_gaps, run, shipped_generators, verify};

pub mod agent_check;
pub mod agent_docs;
pub mod templates;

/// The tool's name in messages.
const TOOL: &str = "cargo meta";

/// Printed on stderr only when the tool stops on an unexpected panic — never on a mistake
/// in the user's own model, a missing setting, or a usage error.
pub const UNEXPECTED_FAULT_NOTICE: &str = "This looks like a fault in MetaObjects, not in your model. Your agent can prepare a report for you to read. Nothing is sent without your yes.";

/// Install a panic hook that appends [`UNEXPECTED_FAULT_NOTICE`] after the default panic
/// output. Expected errors (model mistakes, missing settings, usage errors, IO) return
/// `Result::Err` and never invoke this hook.
pub fn install_panic_hook() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let default = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            default(info);
            eprintln!("{UNEXPECTED_FAULT_NOTICE}");
        }));
    });
}

const USAGE: &str = "\
cargo meta: MetaObjects for Rust

USAGE:
    cargo meta init   [--project <dir>] [--transport]
    cargo meta gen    [OPTIONS] [ENTITY...]
    cargo meta verify [--codegen] [--templates] [--deps] [--full] [OPTIONS]
    cargo meta verify --codegen --detailed-exitcode [OPTIONS]
    cargo meta eject  <generator>... [--force] [--engine <source>]
    cargo meta eject  --undo [<generator>...] [--force]
    cargo meta eject  --provider [--engine <source>]
    cargo meta eject  --list
    cargo meta agent-docs [--server <lang>]... [--client <fw>]... [--out <dir>] [--no-wire-root]
                          [--end-of-turn-check on|off]
    cargo meta agent-check

COMMANDS:
    init       Scaffold a project: .metaobjects/config.json, a first metadata file, the
               ignore rules for the generation state and metaobjects.config.json, the list of
               generators to run. Writes only what is missing. --transport lists the
               opt-in axum transport (service-routes) too.
    gen        Generate Rust crates from the project's model. Skips the whole run when the
               model, the project config and the generators are unchanged; writes only files
               whose bytes changed; removes a generated file nothing emits any more; refuses
               to overwrite or delete a generated file that was edited by hand.
    verify     Check that the generated crates are what `gen` would write, in memory and
               without writing anything, that every template body matches the payload it
               renders over, the business rules, and the model rules providers register
               (the systems rules among them). Exits 1 on drift. --deps checks the
               declared dependencies against the lock.
    eject      Copy a shipped generator into codegen/generators/ to own and change.
               --undo takes back copies that are still identical to the shipped generator.
               --provider writes codegen/providers.rs instead, the place for the project's
               own metamodel vocabulary, which `gen` and `verify` then load with.
               The owned crate builds against this release of the engine from crates.io;
               --engine <dir | git-url[#rev]> names a checkout or a git revision instead.
    agent-docs Write .metaobjects/AGENTS.md and the metaobjects-* skills for the project's
               stack, with no Node: --server typescript|java|kotlin|csharp|python|rust and
               --client react|tanstack|angular (repeatable; with neither, the stack the last
               run recorded, else rust), --out the project directory (default: the current
               one), --no-wire-root to leave the root AGENTS.md / CLAUDE.md alone. A re-run
               writes nothing for an unchanged file and puts fresh text beside a hand-edited
               one as <file>.new.
               --end-of-turn-check on|off switches the end-of-turn check for Claude Code
               (default: leave it as it is; it starts off). When on, `verify --codegen`
               runs as the agent finishes, if the model or a generated file changed, and a
               failure goes back to the agent once. Written to .claude/settings.json in
               the --out directory.
    agent-check
               What that hook runs. It reads the event on stdin, prints one JSON object,
               prints nothing when all is well, and always exits 0.

OPTIONS (gen and verify):
    --project <dir>      The project root (the directory holding .metaobjects/config.json).
                         Default: the nearest one at or above the current directory.
    --out <dir>          Where the crates are written, relative to the project root and
                         a sub-directory of it. Default: generated
    --generators <a,b>   Run only these generators, from the project's list
                         (`cargo meta gen --list` shows both).
    --strict             Load strictly: an attribute no provider declares is an error
                         Off by default here, unlike the other ports' `verify`: the Rust
                         generated-code skip key records the load mode `gen` used.
    --timings            Print the time spent in each stage.

OPTIONS (gen):
    --force              Render and compare even when nothing changed.
    --list               List the generators: which the project's list runs, and how each
                         owned copy compares.

OPTIONS (verify):
    --detailed-exitcode  With --codegen: exit 3 when the model or the generated code is
                         wrong (a model that does not load, or that a generator refuses,
                         included), so that 1 and 2 mean the check could not run.
    --codegen            The generated-code gate only: no business-rules or model-rules gate.
    --templates          The template gate only: each template.* body against its payload
                         value object (unknown variables, unresolved partials, missing
                         required tags and slots) and each prompt's reply (@responseRef).
    --deps               The dependency check (FR-023): each declared dependency's
                         publisher artifact (metaobjects.pkg.json and the artifact beside it)
                         hashed and compared with .metaobjects/deps.lock.json. Exits 1 when
                         one drifted or cannot be compared, 2 when the config or lock cannot
                         be read or --project is not a project. Only the `path` transport is
                         resolved here; `meta deps check` (Node) resolves the package
                         transports.
                         A bare `verify` runs every gate but --deps; naming gates runs only
                         those.
    --prompts <dir>      Where template bodies live, relative to the project root.
                         Default: prompts
    --require-implementers
                         Raise WARN_REQUIREMENT_NOTHING_IMPLEMENTS to an error
                         (META_REQUIRE_IMPLEMENTERS=1 does the same).
    --requirement-results <file>
                         JUnit XML test results file to check against live functional
                         requirements (repeatable; matches <testcase name> strictly
                         against requirement id or witnessKey).
    --require-verified   Raise WARN_REQUIREMENT_LIVE_NOT_VERIFIED to an error
                         (META_REQUIRE_VERIFIED=1 or verify.requirements.verified:
                         required does the same).
                         Any requirement flag, META_REQUIRE_IMPLEMENTERS=1,
                         META_REQUIRE_VERIFIED=1, or verify.requirements.verified:
                         required runs the requirement gate, whichever gates are named.
    --full               Render and compare even when a local run could answer from the
                         stored key. Always on when CI is set.

OPTIONS (everywhere):
    -h, --help           Print this help.
    -V, --version        Print the version.

GENERATORS: a project chooses what runs in metaobjects.config.json, `{ \"generators\": [..] }`,
by name. Edit the list; no eject is needed. With no such file every generator runs but the
opt-in ones: the transport (service-routes), which `init --transport` lists, the shared-model
publisher, and the docs generators (metamodel-docs, requirements, agent-docs, docs-site), which
run only when listed.

ENTITY names limit `gen` to the crates that contain them plus the crates those depend on.
Such a run never skips, never stores the skip key and never removes a file.

Schema migrations and database checks are not part of this tool. The reference migration
helper is the Node `meta` command (`meta migrate`, `meta verify --db`); a native migration
tool is equally good.

EXIT STATUS: 0 success; 1 the run failed; 2 usage error.
";

/// A command-line mistake: exit 2.
#[derive(Debug, PartialEq)]
struct Usage(String);

/// One flag a command takes.
struct Flag {
    name: &'static str,
    value: bool,
}

const fn switch(name: &'static str) -> Flag {
    Flag { name, value: false }
}

const fn valued(name: &'static str) -> Flag {
    Flag { name, value: true }
}

const AGENT_DOCS_FLAGS: &[Flag] = &[
    valued("--client"),
    valued("--end-of-turn-check"),
    switch("--no-wire-root"),
    valued("--out"),
    valued("--server"),
];
const INIT_FLAGS: &[Flag] = &[valued("--project"), switch("--transport")];
const GEN_FLAGS: &[Flag] = &[
    switch("--force"),
    valued("--generators"),
    switch("--list"),
    valued("--out"),
    valued("--project"),
    switch("--strict"),
    switch("--timings"),
];
const VERIFY_FLAGS: &[Flag] = &[
    switch("--codegen"),
    switch("--detailed-exitcode"),
    switch("--db"),
    switch("--deps"),
    switch("--full"),
    valued("--generators"),
    valued("--out"),
    valued("--project"),
    valued("--prompts"),
    switch("--require-implementers"),
    switch("--require-verified"),
    valued("--requirement-results"),
    switch("--strict"),
    switch("--templates"),
    switch("--timings"),
];
const EJECT_FLAGS: &[Flag] = &[
    valued("--engine"),
    switch("--force"),
    switch("--list"),
    valued("--project"),
    switch("--provider"),
    switch("--undo"),
];

/// A command's arguments, split into its flags and its positional words.
#[derive(Debug, Default)]
struct Split {
    flags: Vec<(&'static str, Option<String>)>,
    words: Vec<String>,
}

impl Split {
    fn has(&self, name: &str) -> bool {
        self.flags.iter().any(|(n, _)| *n == name)
    }

    fn values(&self, name: &str) -> Vec<String> {
        self.flags
            .iter()
            .filter(|(n, _)| *n == name)
            .filter_map(|(_, v)| v.clone())
            .collect()
    }

    fn value(&self, name: &str) -> Option<&str> {
        self.flags
            .iter()
            .rev()
            .find(|(n, _)| *n == name)
            .and_then(|(_, v)| v.as_deref())
    }
}

/// The message every port's tool gives for a flag its command does not take.
fn unknown_flag(flag: &str, command: &str, flags: &[Flag]) -> Usage {
    let mut valid: Vec<&str> = flags.iter().map(|f| f.name).collect();
    valid.sort_unstable();
    Usage(format!(
        "unknown flag {flag} for `{TOOL} {command}`. Valid flags: {} (also accepted everywhere: --help)",
        valid.join(", ")
    ))
}

fn split(args: &[String], command: &str, flags: &[Flag]) -> Result<Split, Usage> {
    let mut out = Split::default();
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        if !arg.starts_with('-') || arg == "-" {
            out.words.push(arg.clone());
            continue;
        }
        let (name, inline) = match arg.split_once('=') {
            Some((n, v)) => (n, Some(v.to_string())),
            None => (arg.as_str(), None),
        };
        let Some(flag) = flags.iter().find(|f| f.name == name) else {
            return Err(unknown_flag(name, command, flags));
        };
        let value = match (flag.value, inline) {
            (true, Some(v)) => Some(v),
            (true, None) => Some(
                it.next()
                    .cloned()
                    .ok_or_else(|| Usage(format!("{name} needs a value")))?,
            ),
            (false, Some(_)) => return Err(Usage(format!("{name} takes no value"))),
            (false, None) => None,
        };
        out.flags.push((flag.name, value));
    }
    Ok(out)
}

fn names(list: &str) -> Vec<String> {
    list.split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

/// The run options the `gen` and `verify` flags describe.
fn run_options(s: &Split, cwd: &Path, tools: Toolset<'_>) -> Result<RunOptions, Usage> {
    let mut options = RunOptions::new(cwd);
    options.providers = tools.providers.to_vec();
    options.project_dir = s.value("--project").map(PathBuf::from);
    if let Some(out) = s.value("--out") {
        options.out_dir = PathBuf::from(out);
    }
    options.strict = s.has("--strict");
    if let Some(list) = s.value("--generators") {
        let wanted = names(list);
        let known: Vec<&str> = tools.generators.iter().map(|g| g.name()).collect();
        if let Some(bad) = wanted.iter().find(|n| !known.contains(&n.as_str())) {
            return Err(Usage(port_gaps::generator_or(&[bad], || {
                format!("unknown generator {bad}; available: {}", known.join(", "))
            })));
        }
        options.generators = Some(wanted);
    }
    Ok(options)
}

/// The project a command addresses: `--project`, or the nearest one at or above `cwd`.
fn project_root(s: &Split, cwd: &Path) -> PathBuf {
    match s.value("--project") {
        Some(dir) if Path::new(dir).is_absolute() => PathBuf::from(dir),
        Some(dir) => cwd.join(dir),
        None => discover_collection_root(cwd).dir,
    }
}

fn stage_rows(t: &LoadTimings) -> Vec<(String, f64)> {
    t.phases
        .iter()
        .map(|x| (x.name.to_string(), ms(x.duration)))
        .collect()
}

fn print_warnings(err: &mut dyn Write, warnings: &[String]) {
    for w in warnings {
        let _ = writeln!(err, "warning: {w}");
    }
}

fn print_timings(out: &mut dyn Write, t: &LoadTimings) {
    let _ = writeln!(out);
    let _ = write!(out, "{}", render_table("stage", &stage_rows(t), None));
}

fn report_summary(r: &RunReport) -> String {
    let total = ms(r.timings.total());
    match r.outcome {
        Outcome::Skipped => {
            format!("gen: skipped, nothing changed since the last run ({total:.1} ms)")
        }
        Outcome::Generated => {
            let f = &r.files;
            let mut parts = vec![
                format!("{} created", f.created),
                format!("{} updated", f.overwritten),
                format!("{} unchanged", f.unchanged),
            ];
            if f.removed > 0 {
                parts.push(format!("{} removed", f.removed));
            }
            let total_files = f.created + f.overwritten + f.unchanged;
            format!(
                "gen: {total_files} files ({}) in {total:.1} ms{}",
                parts.join(", "),
                match r.no_skip_reason {
                    Some(why) => format!("; did not skip: {why}"),
                    None => String::new(),
                }
            )
        }
    }
}

/// How many changed files the change report names before it counts the rest.
const CHANGES_SHOWN: usize = 20;

/// The change report: what the run created, rewrote and removed, and which crates a build
/// has to look at again. Every other crate is byte-identical, so cargo will not rebuild it.
fn change_report(r: &RunReport) -> Vec<String> {
    let mut lines = Vec::new();
    for c in r.changes.iter().take(CHANGES_SHOWN) {
        let verb = match c.kind {
            ChangeKind::Created => "created",
            ChangeKind::Updated => "updated",
            ChangeKind::Removed => "removed",
        };
        lines.push(format!("  {verb} {}", c.path));
    }
    if r.changes.len() > CHANGES_SHOWN {
        lines.push(format!(
            "  ... and {} more",
            r.changes.len() - CHANGES_SHOWN
        ));
    }
    // A crate whose every file was removed is gone, not something to build.
    let live: Vec<String> = r
        .changed_roots()
        .into_iter()
        .filter(|root| {
            r.project_root
                .join(&r.out_rel)
                .join(root)
                .join("Cargo.toml")
                .is_file()
        })
        .collect();
    if !live.is_empty() {
        lines.push(format!(
            "changed crates: {} (cargo check -p {})",
            live.join(", "),
            live.join(" -p ")
        ));
    }
    lines
}

/// One line naming the owned copies that are still the shipped generator, if any.
fn unchanged_copy_notice(project_root: &Path) -> Option<String> {
    let identical: Vec<&str> = eject::owned_copies(project_root)
        .iter()
        .filter(|c| c.state == CopyState::Identical)
        .map(|c| c.reference.name)
        .collect();
    (!identical.is_empty()).then(|| {
        format!(
            "note: the owned copy of {} is identical to the shipped generator; `{TOOL} eject --undo` takes it back.",
            identical.join(", ")
        )
    })
}

/// `gen --list`: every generator, whether the project's list runs it, and how an owned copy
/// compares. Returns the exit status: 1 when the project's list cannot be used.
fn list_generators(
    out: &mut dyn Write,
    err: &mut dyn Write,
    root: &Path,
    generators: &[Box<dyn Generator>],
) -> i32 {
    let listed = match generator_list::read(root) {
        Ok(listed) => listed.as_deref().map(generator_list::names),
        Err(e) => {
            let _ = writeln!(err, "{TOOL}: {e}");
            return 1;
        }
    };
    let owns = eject::owns_generators(root);
    let mut available: Vec<&str> = eject::REFERENCES.iter().map(|r| r.name).collect();
    for g in generators {
        if !available.contains(&g.name()) {
            available.push(g.name());
        }
    }
    let mut status = 0;
    match &listed {
        None => {
            let _ = writeln!(
                out,
                "No {GENERATOR_LIST_FILE}: every generator runs but the opt-in ones. `{TOOL} init` writes one to choose from."
            );
        }
        Some(names) => {
            let _ = writeln!(
                out,
                "{GENERATOR_LIST_FILE} runs: {}",
                if names.is_empty() {
                    "nothing (the list is empty)".to_string()
                } else {
                    names.join(", ")
                }
            );
            // An owned crate may carry generators this command cannot see without building it.
            if !owns && let Err(e) = generator_list::check(names, &available) {
                let _ = writeln!(err, "{TOOL}: {e}");
                status = 1;
            }
        }
    }
    let on = |name: &str| match &listed {
        None if generator_list::runs_unlisted(name) => String::new(),
        None => " [opt-in]".to_string(),
        Some(names) if names.iter().any(|n| n == name) => " [configured]".to_string(),
        Some(_) => " [not configured]".to_string(),
    };
    let copies = eject::owned_copies(root);
    for r in eject::REFERENCES {
        let state = match copies.iter().find(|c| c.reference == r) {
            Some(c) => format!(" [owned: {}]", c.state),
            None => String::new(),
        };
        let package_only = if r.package_only {
            " [package-only]"
        } else {
            ""
        };
        let _ = writeln!(
            out,
            "{} - {} (layer: {}){}{package_only}{state}",
            r.name,
            r.summary,
            r.layer,
            on(r.name)
        );
    }
    for g in generators {
        if eject::reference(g.name()).is_none() {
            let _ = writeln!(
                out,
                "{} - a generator of this project{}",
                g.name(),
                on(g.name())
            );
        }
    }
    status
}

fn cmd_gen(
    args: &[String],
    cwd: &Path,
    tools: Toolset<'_>,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> Result<i32, Usage> {
    let s = split(args, "gen", GEN_FLAGS)?;
    if s.has("--list") {
        return Ok(list_generators(
            out,
            err,
            &project_root(&s, cwd),
            tools.generators,
        ));
    }
    let mut options = run_options(&s, cwd, tools)?;
    options.force = s.has("--force");
    options.entities = s.words.clone();
    match run(&options, tools.generators) {
        Ok(report) => {
            print_warnings(err, &report.warnings);
            let _ = writeln!(out, "{}", report_summary(&report));
            for line in change_report(&report) {
                let _ = writeln!(out, "{line}");
            }
            if let Some(note) = unchanged_copy_notice(&report.project_root) {
                let _ = writeln!(out, "{note}");
            }
            if s.has("--timings") {
                print_timings(out, &report.timings);
            }
            Ok(0)
        }
        Err(RunError::Requirements(errors)) => {
            for d in &errors {
                let _ = writeln!(err, "{d}");
            }
            let _ = writeln!(
                err,
                "{TOOL} gen — requirements: {} error(s), no file was written.",
                errors.len()
            );
            Ok(1)
        }
        Err(e) => {
            let _ = writeln!(err, "{TOOL} gen failed:\n{e}");
            if matches!(e, RunError::Load(_)) {
                let _ = writeln!(err, "\nNothing was written.");
            }
            Ok(1)
        }
    }
}

/// `CI` set to anything but the empty string makes `verify` render (ADR-0064): a build
/// server never answers from a key a developer's machine stored.
fn ci_forces_render(ci: Option<OsString>) -> bool {
    ci.is_some_and(|v| !v.is_empty())
}

fn verify_lines(r: &VerifyReport) -> (Vec<String>, Vec<String>) {
    let mut out = Vec::new();
    let mut err = Vec::new();
    if r.in_sync() {
        out.push(if r.rendered {
            format!("{TOOL} verify: in sync ({} file(s)).", r.checked)
        } else {
            format!(
                "{TOOL} verify: in sync (the model and every recorded file are unchanged since the last gen; pass --full to render and compare)."
            )
        });
        return (out, err);
    }
    if !r.outdated_notes.is_empty() {
        err.push(format!(
            "{TOOL} verify — {} generated file(s) carry the note from an earlier version of MetaObjects. Nothing else in the generated code changed. Run '{TOOL} gen' once and commit:",
            r.outdated_notes.len()
        ));
        err.extend(r.outdated_notes.iter().map(|k| format!("  ~ {k}")));
        if r.drifted.is_empty() && r.missing.is_empty() && r.extra.is_empty() {
            return (out, err);
        }
    }
    err.push("error: generated code is out of sync with metadata.".to_string());
    for k in &r.drifted {
        err.push(format!("  drifted: {k}"));
    }
    for k in &r.missing {
        err.push(format!("  missing: {k}"));
    }
    for x in &r.extra {
        err.push(if x.edited {
            format!(
                "  extra:   {} (no generator emits it any more, and it was edited by hand)",
                x.path
            )
        } else {
            format!(
                "  extra:   {} (no generator emits it any more; gen deletes it)",
                x.path
            )
        });
    }
    err.push(format!("regenerate ({TOOL} gen) and commit the result."));
    if r.extra.iter().any(|x| x.edited) {
        err.push(format!(
            "For the extra file(s) edited by hand, `{TOOL} gen` will NOT delete them: delete each one, or move your edits into a file of your own first."
        ));
    }
    (out, err)
}

/// The rules gate's lines (all on stderr, as the other ports print them): nothing for a
/// model that declares no operation and no transition, else the summary, every finding and,
/// when any is an error, the count.
fn rules_lines(r: &VerifyReport) -> Vec<String> {
    let Some(s) = r.rules.summary else {
        return Vec::new();
    };
    let mut lines = vec![format!(
        "{TOOL} verify — rules: {} operation(s), {} lifecycle(s) with {} transition(s).",
        s.operations, s.lifecycles, s.transitions
    )];
    let errors = r.rules.errors().count();
    // Errors first, then warnings, each in the order the gate found them.
    for severity in [Severity::Error, Severity::Warn] {
        for d in r
            .rules
            .diagnostics
            .iter()
            .filter(|d| d.severity == severity)
        {
            lines.push(format!("  {} [{}]: {}", d.code, d.path, d.message));
        }
    }
    if errors > 0 {
        lines.push(format!("{TOOL} verify — rules: {errors} error(s)."));
    }
    lines
}

/// The `@renamedFrom` advisories, one line each on stderr.
fn print_renames(err: &mut dyn Write, found: &[Diagnostic]) {
    for d in found {
        let _ = writeln!(err, "  {}: {}", d.code, d.message);
    }
}

const UPGRADE_HINT: &str = " (or run `meta upgrade --apply`)";

fn format_model_rule_diagnostic(d: &ModelRuleDiagnostic) -> String {
    let msg = d.message.replace(
        UPGRADE_HINT,
        &format!(" in the model file and re-run `{TOOL} verify`"),
    );
    match &d.path {
        Some(path) => format!("  {} [{path}]: {msg}", d.code),
        None => format!("  {}: {msg}", d.code),
    }
}

/// The model-rules gate's lines (all on stderr): nothing when no rule is registered, else the
/// summary, the errors, then the advice, and, when any is an error, the count. A finding with
/// no node and no path has no `[path]`.
fn model_rules_lines(r: &VerifyReport) -> Vec<String> {
    let Some(s) = r.model_rules.summary else {
        return Vec::new();
    };
    let mut lines = vec![format!(
        "{TOOL} verify — model rules: {} rule(s) from {} provider(s).",
        s.rules, s.providers
    )];
    for severity in [Severity::Error, Severity::Warn] {
        for d in r
            .model_rules
            .diagnostics
            .iter()
            .filter(|d| d.severity == severity)
        {
            lines.push(format_model_rule_diagnostic(d));
        }
    }
    let errors = r.model_rules.errors().count();
    if errors > 0 {
        lines.push(format!("{TOOL} verify — model rules: {errors} error(s)."));
    }
    lines
}

/// Whether `.metaobjects/config.json` makes the requirement gate strict:
/// `verify.requirements.verified: "required"`, `levels: "required"`, `levelOne` or `answered`.
/// Unreadable configs return `false` here so the selected gate reports the config error once.
fn config_asks_for_requirements(root: &Path) -> bool {
    let meta_root = root.join(DEFAULT_METAOBJECTS_DIR);
    if !meta_root.join(CONFIG_FILE).is_file() {
        return false;
    }
    load_config(&meta_root, &NamingRegistry::builtin()).is_ok_and(|loaded| {
        let rules = &loaded.config.rules;
        rules.requirements_verified == VerifyRequirementsVerified::Required
            || rules.refuses_before_generating()
    })
}

/// Requirement flags, strictness env vars, or a strict `verify.requirements` setting in
/// config run the requirement gate whichever other gates are named.
fn asks_for_requirements(options: &RunOptions, root: &Path) -> bool {
    !options.requirement_results.is_empty()
        || options.require_verified
        || options.require_implementers
        || config_asks_for_requirements(root)
}

fn requirement_lines(req: &RequirementCheckResult) -> Vec<String> {
    if let Some(msg) = &req.results_error {
        return vec![format!("{TOOL} verify — requirements: {msg}")];
    }
    let mut lines = Vec::new();
    if let Some(s) = &req.summary {
        lines.push(format_requirement_summary(
            &format!("{TOOL} verify — requirements:"),
            s,
            req.metadata_files,
            req.dependency_count,
        ));
        if s.undecided > 0 {
            lines.push(format!(
                "{TOOL} verify — requirements: {} recorded gap(s) with no @disposition. These are known problems nobody has ruled on — set 'accepted' or 'deferred' to close the question.",
                s.undecided
            ));
        }
    }
    let errors = req.errors().count();
    for severity in [Severity::Error, Severity::Warn] {
        for d in req.diagnostics.iter().filter(|d| d.severity == severity) {
            lines.push(d.to_string());
        }
    }
    if errors > 0 {
        lines.push(format!("{TOOL} verify — requirements: {errors} error(s)."));
    }
    lines
}

fn cmd_verify(
    args: &[String],
    cwd: &Path,
    tools: Toolset<'_>,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> Result<i32, Usage> {
    let s = split(args, "verify", VERIFY_FLAGS)?;
    if let Some(word) = s.words.first() {
        return Err(Usage(format!(
            "`{TOOL} verify` takes no argument (got {word})"
        )));
    }
    if s.has("--db") {
        return Err(Usage(format!(
            "`{TOOL} verify --db` does not exist: checking a schema against a live database is the reference migration helper's (`meta migrate`, `meta verify --db`), one option; a native tool is equally good (ADR-0015 Amendment 2)."
        )));
    }
    if s.has("--detailed-exitcode") && !s.has("--codegen") {
        return Err(Usage(format!(
            "--detailed-exitcode only applies to the codegen gate. Run: {TOOL} verify --codegen --detailed-exitcode"
        )));
    }
    // What a failed gate exits with: the model or the generated code is wrong.
    let wrong = if s.has("--detailed-exitcode") {
        agent_check::EXIT_WRONG
    } else {
        1
    };
    let mut options = run_options(&s, cwd, tools)?;
    options.force = s.has("--full") || ci_forces_render(std::env::var_os("CI"));
    options.require_implementers = s.has("--require-implementers")
        || std::env::var("META_REQUIRE_IMPLEMENTERS").as_deref() == Ok("1");
    options.require_verified =
        s.has("--require-verified") || std::env::var("META_REQUIRE_VERIFIED").as_deref() == Ok("1");
    options.requirement_results = s
        .values("--requirement-results")
        .into_iter()
        .map(PathBuf::from)
        .collect();
    // Naming a gate runs only the named ones; a bare `verify` runs them all but the
    // dependency check, which is opt-in (it reads the publishers' directories).
    let named = s.has("--codegen") || s.has("--templates") || s.has("--deps");
    let root = project_root(&s, cwd);
    let wants_requirements = asks_for_requirements(&options, &root);
    let mut code = 0;
    // ADR-0076 advisories print on every run; the codegen gate prints them from its report.
    if !s.has("--codegen")
        && named
        && let Ok(project) = options.load()
    {
        print_renames(err, &renames_of(&project));
    }
    if s.has("--deps") {
        code = verify_deps(&root, out, err);
    }
    if s.has("--codegen") || !named {
        code = code.max(verify_codegen(
            &s,
            &options,
            wants_requirements,
            tools.generators,
            wrong,
            out,
            err,
        ));
    } else if wants_requirements {
        code = code.max(verify_requirement_gate(&options, err));
    }
    if s.has("--templates") || !named {
        let prompts = s.value("--prompts").map(PathBuf::from);
        let templates =
            verify_templates(&options, prompts.as_deref(), s.has("--templates"), out, err);
        code = code.max(if templates == 1 { wrong } else { templates });
    }
    Ok(code)
}

/// The dependency check (FR-023): each declared dependency's publisher artifact against
/// the lock. 0 when every one is current, 1 when any drifted or could not be compared
/// (`ERR_DEPENDENCY_UPSTREAM_DRIFT`), 2 when the config or the lock cannot be read or `root`
/// is not a project.
fn verify_deps(root: &Path, out: &mut dyn Write, err: &mut dyn Write) -> i32 {
    const COMMAND: &str = "verify --deps";
    let meta_root = root.join(DEFAULT_METAOBJECTS_DIR);
    let specs = if meta_root.join(CONFIG_FILE).is_file() {
        match load_config(&meta_root, &NamingRegistry::builtin()) {
            Ok(loaded) => {
                // A misspelled key (`dependancies`) is a warning, not an error: show it, or
                // the check would pass on a declaration it never read.
                print_warnings(err, &loaded.warnings);
                loaded.config.dependencies
            }
            Err(e) => {
                let _ = writeln!(err, "{COMMAND}: {e}");
                return 2;
            }
        }
    } else if root.join(DEFAULT_METADATA_DIR).is_dir() {
        // A project with no config, on the default sources: it declares nothing.
        Vec::new()
    } else {
        // Not a project at all (a mistyped `--project`, or the metadata directory named in
        // place of the root): a check that found nothing to read must not pass.
        let _ = writeln!(
            err,
            "{COMMAND}: {} is not a MetaObjects project: it has no {DEFAULT_METAOBJECTS_DIR}/{CONFIG_FILE} and no {DEFAULT_METADATA_DIR} directory. --project names the project root.",
            root.display()
        );
        return 2;
    };
    if specs.is_empty() {
        let _ = writeln!(
            out,
            "{COMMAND}: no dependencies declared — nothing to check."
        );
        return 0;
    }
    let lock = match read_lock(root) {
        Ok(lock) => lock,
        Err(e) => {
            let _ = writeln!(err, "{COMMAND}: {e}");
            return 2;
        }
    };
    let results = check_dependencies(root, &specs, lock.as_ref());
    let failing = results
        .iter()
        .filter(|r| r.status != CheckStatus::Current)
        .count();
    for r in &results {
        let line = format_check_line(r);
        if r.status == CheckStatus::Current {
            let _ = writeln!(out, "{line}");
        } else {
            let _ = writeln!(err, "{line}");
        }
    }
    if failing > 0 {
        let _ = writeln!(err, "{}", summary_line(COMMAND, failing, results.len()));
        return 1;
    }
    let _ = writeln!(
        out,
        "{COMMAND}: every dependency's installed artifact matches the lock."
    );
    0
}

/// The template gate: load the project and check every template body and reply.
fn verify_templates(
    options: &RunOptions,
    prompts: Option<&Path>,
    announce_empty: bool,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> i32 {
    let project = match options.load() {
        Ok(p) => p,
        Err(errors) => {
            let lines: Vec<String> = errors.iter().map(ToString::to_string).collect();
            let _ = writeln!(err, "{TOOL} verify failed:\n{}", lines.join("\n"));
            return 1;
        }
    };
    let root = &project.collection.config_dir;
    let dir = root.join(prompts.unwrap_or_else(|| Path::new(templates::DEFAULT_PROMPTS_DIR)));
    templates::run(&project, &dir, TOOL, announce_empty, out, err)
}

/// The requirement gate on its own, when the named gates leave the codegen gate out.
fn verify_requirement_gate(options: &RunOptions, err: &mut dyn Write) -> i32 {
    match verify_requirements(options) {
        Ok(result) => {
            for line in requirement_lines(&result) {
                let _ = writeln!(err, "{line}");
            }
            i32::from(result.has_errors())
        }
        Err(errors) => {
            let lines: Vec<String> = errors.iter().map(ToString::to_string).collect();
            let _ = writeln!(err, "{TOOL} verify failed:\n{}", lines.join("\n"));
            1
        }
    }
}

/// The generated-code gate, and (on a bare `verify`) the rules and model-rules gates.
fn verify_codegen(
    s: &Split,
    options: &RunOptions,
    wants_requirements: bool,
    generators: &[Box<dyn Generator>],
    wrong: i32,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> i32 {
    match verify(options, generators) {
        Ok(report) => {
            print_warnings(err, &report.warnings);
            let (to_out, to_err) = verify_lines(&report);
            for line in to_out {
                let _ = writeln!(out, "{line}");
            }
            for line in to_err {
                let _ = writeln!(err, "{line}");
            }
            print_renames(err, &report.renames);
            let rules = !s.has("--codegen") && !s.has("--templates");
            let requirements = rules || wants_requirements;
            if rules {
                for line in rules_lines(&report) {
                    let _ = writeln!(err, "{line}");
                }
            }
            if requirements {
                for line in requirement_lines(&report.requirements) {
                    let _ = writeln!(err, "{line}");
                }
            }
            if rules {
                if let Some(d) = &report.routes_unguarded {
                    let _ = writeln!(err, "  {}: {}", d.code, d.message);
                }
                // Round 2 call 16(a): the whole-model rules providers register.
                for line in model_rules_lines(&report) {
                    let _ = writeln!(err, "{line}");
                }
            }
            if s.has("--timings") {
                print_timings(out, &report.timings);
            }
            if report.in_sync()
                && !(rules && (report.rules_failed() || report.model_rules_failed()))
                && !(requirements && report.requirements_failed())
            {
                0
            } else {
                wrong
            }
        }
        Err(e) => {
            let _ = writeln!(err, "{TOOL} verify failed:\n{e}");
            // A model that does not load, or that a generator refuses, is wrong; settings that do
            // not resolve, and every other failure, mean the check could not run.
            let bad_model = match &e {
                RunError::Load(_) => resolve_collection(
                    &options.start_dir,
                    options.project_dir.as_deref(),
                    &NamingRegistry::builtin(),
                )
                .is_ok(),
                RunError::Generator(g) => g.refuses_model(),
                _ => false,
            };
            if bad_model { wrong } else { 1 }
        }
    }
}

fn cmd_eject(
    args: &[String],
    cwd: &Path,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> Result<i32, Usage> {
    let s = split(args, "eject", EJECT_FLAGS)?;
    let engine = s
        .value("--engine")
        .map_or_else(EngineSource::default, EngineSource::parse);
    let root = project_root(&s, cwd);
    if s.has("--list") {
        return Ok(list_generators(out, err, &root, &[]));
    }
    let result = if s.has("--provider") {
        if !s.words.is_empty() || s.has("--undo") || s.has("--force") {
            return Err(Usage(format!(
                "`{TOOL} eject --provider` takes no generator name, --undo or --force: it writes the provider file, once"
            )));
        }
        eject::eject_provider(&root, &engine)
    } else if s.has("--undo") {
        eject::undo(&root, &s.words, s.has("--force"))
    } else {
        eject::eject(&root, &s.words, s.has("--force"), &engine)
    };
    match result {
        Ok(lines) => {
            for line in lines {
                let _ = writeln!(out, "{line}");
            }
            Ok(0)
        }
        Err(EjectError::Usage(m)) => Err(Usage(m)),
        Err(e) => {
            let _ = writeln!(err, "{TOOL} eject: {e}");
            Ok(e.exit_code())
        }
    }
}

fn cmd_agent_docs(
    args: &[String],
    cwd: &Path,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> Result<i32, Usage> {
    let s = split(args, "agent-docs", AGENT_DOCS_FLAGS)?;
    if let Some(word) = s.words.first() {
        return Err(Usage(format!(
            "`{TOOL} agent-docs` takes no argument (got {word}); name the directory with --out"
        )));
    }
    let root = match s.value("--out") {
        Some(dir) if Path::new(dir).is_absolute() => PathBuf::from(dir),
        Some(dir) => cwd.join(dir),
        None => cwd.to_path_buf(),
    };
    let check = match s.value("--end-of-turn-check") {
        None => None,
        Some("on") => Some(Switch::On),
        Some("off") => Some(Switch::Off),
        Some(other) => {
            return Err(Usage(format!(
                "--end-of-turn-check takes on or off (got {other})"
            )));
        }
    };
    match agent_docs::run_agent_docs(
        &s.values("--server"),
        &s.values("--client"),
        &root,
        !s.has("--no-wire-root"),
        env!("CARGO_PKG_VERSION"),
    ) {
        Ok(outcome) => {
            let _ = writeln!(
                out,
                "Wrote the MetaObjects agent context ({} files changed): .metaobjects/AGENTS.md + the metaobjects-* skills.",
                outcome.created.len()
            );
            for note in &outcome.notes {
                let _ = writeln!(out, "  {note}");
            }
            let _ = writeln!(
                out,
                "Re-run agent-docs to update; --no-wire-root skips the root AGENTS.md/CLAUDE.md @import."
            );
            Ok(check.map_or(0, |to| switch_end_of_turn_check(&root, to, out, err)))
        }
        Err(e) => {
            let _ = writeln!(err, "{TOOL} agent-docs: {e}");
            Ok(2)
        }
    }
}

/// Put the end-of-turn check into `.claude/settings.json` under `root`, or take it out.
fn switch_end_of_turn_check(
    root: &Path,
    to: Switch,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> i32 {
    use agent_check::{COMMAND, MARKER, SETTINGS_FILE};
    let path = root.join(SETTINGS_FILE);
    let before = match std::fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(agent_check::Refused),
    };
    let edit = before.and_then(|b| agent_check::edit_settings(b.as_deref(), to, COMMAND, MARKER));
    let Ok(write) = edit else {
        let fix = match to {
            Switch::On => format!(
                "Add this to it by hand:\n{}",
                agent_check::settings_by_hand(COMMAND)
            ),
            Switch::Off => format!("Remove the Stop hook that runs \"{MARKER}\" by hand."),
        };
        let _ = writeln!(
            err,
            "{TOOL} agent-docs: {SETTINGS_FILE} is not valid JSON, or its hooks have a shape this version does not know, so it was left alone. {fix}"
        );
        return 1;
    };
    if let Some(text) = write {
        let written = path
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| std::fs::write(&path, text));
        if let Err(e) = written {
            let _ = writeln!(err, "{TOOL} agent-docs: writing {SETTINGS_FILE}: {e}");
            return 1;
        }
    }
    let state = if to == Switch::On { "on" } else { "off" };
    let _ = writeln!(
        out,
        "End-of-turn check for Claude Code: {state} ({SETTINGS_FILE})."
    );
    0
}

/// What `init` writes when it is missing: a path from the project root and its text.
fn init_files(transport: bool) -> [(&'static str, String); 4] {
    [
        (
            ".metaobjects/config.json",
            "{\n  \"schema_version\": 1,\n  \"migrate\": {\n    \"foreignKeyIndexes\": true\n  },\n  \"verify\": {\n    \"handEdits\": \"fail\",\n    \"requirements\": {\n      \"levels\": \"required\"\n    }\n  },\n  \"api\": {\n    \"guard\": \"required\",\n    \"pagination\": {\n      \"defaultLimit\": 50,\n      \"maxLimit\": 1000\n    },\n    \"unknownFields\": \"reject\"\n  }\n}\n".to_string(),
        ),
        (
            ".metaobjects/.gitignore",
            "# The generation state. `.hashes/` is committed: it is one hash per generated\n# path (one file per model package), and the only thing that lets `gen` tell \"this file is exactly what I wrote\" from\n# \"somebody edited this\" on a machine that did not generate it. Everything else here (the\n# skip key) describes one machine's last run and is not.\n#\n# The glob form matters: `.gen-state/` (a directory) would stop git descending, and the\n# negation below could never take effect.\n.gen-state/*\n!.gen-state/.hashes/\n".to_string(),
        ),
        (
            "metaobjects/meta.app.yaml",
            "metadata:\n  package: app\n  children: []\n".to_string(),
        ),
    (GENERATOR_LIST_FILE, generator_list::scaffold(transport)),
    ]
}

fn cmd_init(
    args: &[String],
    cwd: &Path,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> Result<i32, Usage> {
    let s = split(args, "init", INIT_FLAGS)?;
    if let Some(word) = s.words.first() {
        return Err(Usage(format!(
            "`{TOOL} init` takes no argument (got {word}); name the directory with --project"
        )));
    }
    // `init` creates the project marker, so it never walks up looking for one.
    let root = match s.value("--project") {
        Some(dir) if Path::new(dir).is_absolute() => PathBuf::from(dir),
        Some(dir) => cwd.join(dir),
        None => cwd.to_path_buf(),
    };
    // A project that already keeps its metadata somewhere is not given a second, empty file.
    let has_metadata = std::fs::read_dir(root.join("metaobjects"))
        .map(|d| d.filter_map(Result::ok).next().is_some())
        .unwrap_or(false);
    for (rel, text) in init_files(s.has("--transport")) {
        let path = root.join(rel);
        if path.exists() {
            let _ = writeln!(out, "kept {rel} (already exists)");
            continue;
        }
        if rel.starts_with("metaobjects/") && has_metadata {
            let _ = writeln!(out, "kept metaobjects/ (already holds metadata)");
            continue;
        }
        let written = path
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| std::fs::write(&path, text));
        if let Err(e) = written {
            let _ = writeln!(err, "{TOOL} init: writing {}: {e}", path.display());
            return Ok(1);
        }
        let _ = writeln!(out, "wrote {rel}");
    }
    let _ = writeln!(
        out,
        "next: declare your objects in metaobjects/ (JSON or YAML), then run `{TOOL} gen`.\n\
         Choose the generators `gen` runs by editing {GENERATOR_LIST_FILE}.\n\
         Commit .metaobjects/.gen-state/.hashes/ with the generated crates.\n\
         The reference migration helper is the Node `meta` command (`meta migrate`); a native migration tool is equally good."
    );
    Ok(0)
}

/// What a run works with: the generators on offer and the project's own metamodel providers.
#[derive(Clone, Copy)]
struct Toolset<'a> {
    generators: &'a [Box<dyn Generator>],
    providers: &'a [Provider],
}

/// Who is running the command line.
enum Host {
    /// `cargo-meta` itself, with the shipped generators.
    Shipped,
    /// A project's `codegen/` crate, with the generator list it declares.
    Owned,
}

/// What this command exits with when the project's `codegen/` crate exited with `code`
/// (`None`: a signal ended it). The owned crate runs this same command line, so 0, 1 and 2
/// are its answers and pass through, and so is 3 when `--detailed-exitcode` asked for it
/// (an older owned crate refuses the flag with 2). Anything else is a build that failed or a generator
/// that panicked (cargo and a panic both exit 101), and that is a failure, 1: the documented
/// codes are 0, 1 and 2, and a script reading them must not meet a fourth.
pub fn owned_exit_code(code: Option<i32>, detailed: bool) -> i32 {
    match code {
        Some(0) => 0,
        Some(agent_check::EXIT_WRONG) if detailed => agent_check::EXIT_WRONG,
        Some(2) => 2,
        _ => 1,
    }
}

/// Build and run the project's `codegen/` crate with the same arguments. Its exit status is
/// this command's, held to the documented codes by [`owned_exit_code`].
fn hand_off(project: &Path, rest: &[String], cwd: &Path, err: &mut dyn Write) -> i32 {
    let cargo = std::env::var_os("CARGO").unwrap_or_else(|| OsString::from("cargo"));
    let status = std::process::Command::new(cargo)
        .arg("run")
        .arg("--quiet")
        .arg("--manifest-path")
        .arg(project.join(OWNED_MANIFEST))
        .arg("--")
        .args(rest)
        .current_dir(cwd)
        .status();
    match status {
        Ok(s) => owned_exit_code(s.code(), rest.iter().any(|a| a == "--detailed-exitcode")),
        Err(e) => {
            let _ = writeln!(
                err,
                "{TOOL}: this project owns its generators ({OWNED_MANIFEST}), and running them failed: {e}"
            );
            1
        }
    }
}

fn dispatch(
    args: &[String],
    cwd: &Path,
    tools: Toolset<'_>,
    host: &Host,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> i32 {
    let mut rest = args;
    if rest.first().map(String::as_str) == Some("meta") {
        rest = &rest[1..];
    }
    if rest.iter().any(|a| a == "-h" || a == "--help") || rest.first().is_some_and(|a| a == "help")
    {
        let _ = write!(out, "{USAGE}");
        return 0;
    }
    let Some((command, tail)) = rest.split_first() else {
        let _ = writeln!(err, "{TOOL}: missing command: try `{TOOL} gen`\n\n{USAGE}");
        return 2;
    };
    if matches!(command.as_str(), "-V" | "-v" | "--version") {
        let _ = writeln!(out, "{}", env!("CARGO_PKG_VERSION"));
        return 0;
    }
    let result = match (command.as_str(), host) {
        ("gen" | "verify", Host::Shipped) => {
            // Owned generators are a build of the project's own crate. `--list` reads files
            // and needs no build.
            let flags = if command == "gen" {
                GEN_FLAGS
            } else {
                VERIFY_FLAGS
            };
            match split(tail, command, flags) {
                Err(usage) => Err(usage),
                Ok(s) => {
                    let project = project_root(&s, cwd);
                    if eject::owns_generators(&project) && !s.has("--list") {
                        return hand_off(&project, rest, cwd, err);
                    }
                    if command == "gen" {
                        cmd_gen(tail, cwd, tools, out, err)
                    } else {
                        cmd_verify(tail, cwd, tools, out, err)
                    }
                }
            }
        }
        ("gen", Host::Owned) => cmd_gen(tail, cwd, tools, out, err),
        ("verify", Host::Owned) => cmd_verify(tail, cwd, tools, out, err),
        ("init", Host::Shipped) => cmd_init(tail, cwd, out, err),
        ("eject", Host::Shipped) => cmd_eject(tail, cwd, out, err),
        ("agent-docs", Host::Shipped) => cmd_agent_docs(tail, cwd, out, err),
        ("agent-check", Host::Shipped) => match split(tail, command, &[]) {
            Ok(s) if s.words.is_empty() => {
                agent_check::run(&mut std::io::stdin().lock(), cwd, tools.generators, out);
                Ok(0)
            }
            Ok(_) => Err(Usage(format!("`{TOOL} agent-check` takes no argument"))),
            Err(usage) => Err(usage),
        },
        ("init" | "eject" | "agent-docs" | "agent-check", Host::Owned) => Err(Usage(format!(
            "`{command}` is not a command of a project's codegen crate; run `{TOOL} {command}`"
        ))),
        (flag, _) if flag.starts_with('-') => Err(Usage(format!(
            "unknown flag {flag}. A flag follows its command: `{TOOL} gen {flag}`"
        ))),
        (other, _) => Err(Usage(
            port_gaps::command(other)
                .map_or_else(|| format!("unknown command {other}"), str::to_string),
        )),
    };
    match result {
        Ok(code) => code,
        Err(Usage(msg)) => {
            let _ = writeln!(
                err,
                "{TOOL}: {msg}\n\nRun `{TOOL} --help` for the commands and their flags."
            );
            2
        }
    }
}

/// Run the command line with the shipped generators. Returns the process exit status.
pub fn main_with(args: &[String], cwd: &Path, out: &mut dyn Write, err: &mut dyn Write) -> i32 {
    let tools = Toolset {
        generators: &shipped_generators(),
        providers: &[],
    };
    dispatch(args, cwd, tools, &Host::Shipped, out, err)
}

/// The command line of a project's `codegen/` crate: `gen` and `verify` over the generator
/// list that crate declares. Reads the process arguments and returns the exit status.
pub fn owned_main(generators: Vec<Box<dyn Generator>>) -> i32 {
    owned_main_with_providers(generators, Vec::new())
}

/// [`owned_main`] for a project with its own metamodel vocabulary: every load composes
/// `providers` after the built-in ones.
pub fn owned_main_with_providers(
    generators: Vec<Box<dyn Generator>>,
    providers: Vec<Provider>,
) -> i32 {
    install_panic_hook();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cwd = match std::env::current_dir() {
        Ok(dir) => dir,
        Err(e) => {
            eprintln!("{TOOL}: cannot read the current directory: {e}");
            return 1;
        }
    };
    let tools = Toolset {
        generators: &generators,
        providers: &providers,
    };
    dispatch(
        &args,
        &cwd,
        tools,
        &Host::Owned,
        &mut std::io::stdout().lock(),
        &mut std::io::stderr().lock(),
    )
}

/// [`owned_main`] against explicit arguments and handles.
pub fn owned_main_with(
    args: &[String],
    cwd: &Path,
    generators: &[Box<dyn Generator>],
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> i32 {
    let tools = Toolset {
        generators,
        providers: &[],
    };
    dispatch(args, cwd, tools, &Host::Owned, out, err)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(ToString::to_string).collect()
    }

    fn run_cli(list: &[&str]) -> (i32, String, String) {
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let code = main_with(
            &args(list),
            Path::new("/nonexistent-project"),
            &mut out,
            &mut err,
        );
        (
            code,
            String::from_utf8(out).unwrap(),
            String::from_utf8(err).unwrap(),
        )
    }

    #[test]
    fn init_lists_the_opt_in_transport_only_when_asked() {
        let base = std::env::var_os("DEV_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join(format!("mo-cli-init-{}", std::process::id()));
        for (flag, listed) in [(None, false), (Some("--transport"), true)] {
            let dir = base.join(if listed { "with" } else { "without" });
            let mut list = vec!["init", "--project", dir.to_str().unwrap()];
            list.extend(flag);
            let (code, _, err) = run_cli(&list);
            assert_eq!(code, 0, "{err}");
            let text = std::fs::read_to_string(dir.join(GENERATOR_LIST_FILE)).unwrap();
            let names = generator_list::names(&generator_list::parse(&text).unwrap());
            assert_eq!(
                names.iter().any(|n| n == "service-routes"),
                listed,
                "{text}"
            );
            assert!(names.iter().any(|n| n == "service"), "{text}");
        }
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn flags_split_from_words_in_either_spelling() {
        let s = split(
            &args(&[
                "--out",
                "crates",
                "Order",
                "--generators=entity,client",
                "--force",
                "Line",
            ]),
            "gen",
            GEN_FLAGS,
        )
        .unwrap();
        assert_eq!(s.value("--out"), Some("crates"));
        assert_eq!(s.value("--generators"), Some("entity,client"));
        assert!(s.has("--force") && !s.has("--strict"));
        assert_eq!(s.words, vec!["Order".to_string(), "Line".to_string()]);
    }

    #[test]
    fn an_unknown_flag_names_the_command_and_its_valid_flags() {
        let e = split(&args(&["--bogus"]), "gen", GEN_FLAGS).unwrap_err();
        assert_eq!(
            e.0,
            "unknown flag --bogus for `cargo meta gen`. Valid flags: --force, --generators, --list, --out, --project, --strict, --timings (also accepted everywhere: --help)"
        );
        assert!(
            split(&args(&["--out"]), "gen", GEN_FLAGS).is_err(),
            "a value is required"
        );
        assert!(
            split(&args(&["--force=yes"]), "gen", GEN_FLAGS).is_err(),
            "a switch takes none"
        );
        // A flag of another command is unknown here.
        assert!(split(&args(&["--full"]), "gen", GEN_FLAGS).is_err());
        assert!(split(&args(&["--force"]), "verify", VERIFY_FLAGS).is_err());
    }

    #[test]
    fn usage_errors_exit_2_help_exits_0_and_version_is_bare() {
        assert_eq!(run_cli(&["meta"]).0, 2);
        assert_eq!(run_cli(&["meta", "frobnicate"]).0, 2);
        assert_eq!(run_cli(&["meta", "gen", "--bogus"]).0, 2);
        assert_eq!(run_cli(&["meta", "gen", "--generators", "nope"]).0, 2);
        assert_eq!(run_cli(&["meta", "verify", "extra-word"]).0, 2);
        assert_eq!(
            run_cli(&["meta", "eject"]).0,
            2,
            "eject needs a name or --undo"
        );
        assert_eq!(run_cli(&["meta", "eject", "nope"]).0, 2);
        let (code, out, _) = run_cli(&["meta", "--help"]);
        assert_eq!(code, 0);
        assert!(out.contains("cargo meta gen") && out.contains("cargo meta verify"));
        assert_eq!(
            run_cli(&["gen", "--help"]).0,
            0,
            "--help is accepted everywhere"
        );
        for flag in ["--version", "-V", "-v"] {
            let (code, out, _) = run_cli(&["meta", flag]);
            assert_eq!(
                (code, out.as_str()),
                (0, concat!(env!("CARGO_PKG_VERSION"), "\n"))
            );
        }
    }

    #[test]
    fn the_gate_this_port_does_not_ship_says_where_it_lives() {
        let (code, _, err) = run_cli(&["meta", "verify", "--db"]);
        assert_eq!(code, 2);
        assert!(err.contains("meta verify --db"), "{err}");
    }

    /// `verify --deps` over a project with one `path` dependency: 0 when current, 1 when
    /// the publisher's artifact moved, 2 when the lock is unreadable, 0 with none declared.
    #[test]
    fn verify_deps_reports_drift_and_exits_by_it() {
        let base = std::env::var_os("DEV_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join(format!("mo-cli-verify-deps-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let write = |rel: &str, text: &str| {
            let p = base.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        };
        let artifact = r#"{"metadata.root":{"package":"acme::common","children":[]}}"#;
        let integrity = metaobjects::dependencies::sha256_integrity(artifact.as_bytes());
        write("acme/metaobjects/acme.metaobjects.json", artifact);
        write(
            "acme/metaobjects/metaobjects.pkg.json",
            &format!(
                r#"{{"schema_version":1,"name":"acme","version":"1.0.0","metamodelVersion":"1.0","artifact":"acme.metaobjects.json","integrity":"{integrity}","packages":["acme::common"],"nodes":[]}}"#
            ),
        );
        write(
            "app/.metaobjects/config.json",
            r#"{"schema_version":1,"dependencies":[{"name":"acme","path":"../acme/metaobjects"}]}"#,
        );
        let lock = format!(
            r#"{{"schema_version":1,"dependencies":{{"acme":{{"version":"1.0.0","metamodelVersion":"1.0","resolvedFrom":{{"path":"../acme/metaobjects"}},"artifact":"acme.metaobjects.json","integrity":"{integrity}","packages":["acme::common"],"nodes":[]}}}}}}"#
        );
        write("app/.metaobjects/deps.lock.json", &lock);
        let project = base.join("app");
        let verify = || {
            run_cli(&[
                "meta",
                "verify",
                "--deps",
                "--project",
                project.to_str().unwrap(),
            ])
        };

        let (code, out, err) = verify();
        assert_eq!(code, 0, "{out}{err}");
        assert!(out.contains("acme: current"), "{out}");

        // The publisher re-published: the manifest still describes its artifact, but the
        // lock records the old bytes.
        let moved = r#"{"metadata.root":{"package":"acme::common","children":[ ]}}"#;
        let moved_integrity = metaobjects::dependencies::sha256_integrity(moved.as_bytes());
        write("acme/metaobjects/acme.metaobjects.json", moved);
        write(
            "acme/metaobjects/metaobjects.pkg.json",
            &format!(
                r#"{{"schema_version":1,"name":"acme","version":"1.1.0","metamodelVersion":"1.0","artifact":"acme.metaobjects.json","integrity":"{moved_integrity}","packages":["acme::common"],"nodes":[]}}"#
            ),
        );
        let (code, _, err) = verify();
        assert_eq!(code, 1, "{err}");
        assert!(err.contains("acme: drifted"), "{err}");
        assert!(err.contains("ERR_DEPENDENCY_UPSTREAM_DRIFT"), "{err}");

        write("app/.metaobjects/deps.lock.json", "not json");
        let (code, _, err) = verify();
        assert_eq!(code, 2, "{err}");
        assert!(err.contains("ERR_DEPENDENCY_SNAPSHOT_STALE"), "{err}");

        // A misspelled key is reported, not silently read as "no dependencies".
        write(
            "app/.metaobjects/config.json",
            r#"{"schema_version":1,"dependancies":[]}"#,
        );
        let (code, out, err) = verify();
        assert_eq!(code, 0, "{err}");
        assert!(out.contains("no dependencies declared"), "{out}");
        assert!(
            err.contains("dependancies"),
            "the unknown key is named: {err}"
        );

        // A path that is not a project fails instead of passing on nothing.
        for wrong in [base.join("app-typo"), base.join("acme/metaobjects")] {
            let (code, _, err) = run_cli(&[
                "meta",
                "verify",
                "--deps",
                "--project",
                wrong.to_str().unwrap(),
            ]);
            assert_eq!(code, 2, "{}: {err}", wrong.display());
            assert!(err.contains("is not a MetaObjects project"), "{err}");
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn ci_forces_a_render_unless_it_is_empty() {
        assert!(ci_forces_render(Some(OsString::from("true"))));
        assert!(ci_forces_render(Some(OsString::from("1"))));
        assert!(!ci_forces_render(Some(OsString::new())));
        assert!(!ci_forces_render(None));
    }

    #[test]
    fn the_owned_command_line_refuses_the_commands_that_are_not_its() {
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let code = owned_main_with(
            &args(&["eject", "entity"]),
            Path::new("/p"),
            &[],
            &mut out,
            &mut err,
        );
        assert_eq!(code, 2);
        assert!(String::from_utf8(err).unwrap().contains("cargo meta eject"));
    }
}
