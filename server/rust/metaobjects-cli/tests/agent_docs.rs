//! `cargo meta agent-docs` writes the shipped agent files itself.
//!
//! The contract is `agent-context-shipped/README.md`; the reference is Python's
//! `tests/unit/test_agent_docs.py`. Every case of `fixtures/agent-context-conformance/` (any
//! port can write any stack) and of `fixtures/agent-pages-pointer/` is reproduced byte for byte.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use metaobjects_cli::agent_docs::{
    MANIFEST_PATH, Outcome, docs_ref_for_version, load_shipped, materialize,
    render_agent_pages_section, run_agent_docs, shipped_stack_id, wired_agent_pages,
};
use serde_json::Value;

const RELEASE: &str = "1.3.0";

fn repo_root() -> PathBuf {
    let mut dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    while !dir.join("fixtures/agent-context-conformance").is_dir() {
        assert!(dir.pop(), "repo root not found");
    }
    dir
}

/// A throwaway directory under `$DEV_SCRATCH`, removed when dropped.
struct Scratch(PathBuf);

impl Scratch {
    fn new(tag: &str) -> Self {
        let base = std::env::var_os("DEV_SCRATCH").map_or_else(std::env::temp_dir, PathBuf::from);
        let dir = base.join(format!("mo-agent-docs-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn tree(root: &Path) -> BTreeMap<String, String> {
    fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<String, String>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for e in entries.filter_map(Result::ok) {
            let p = e.path();
            if p.is_dir() {
                walk(root, &p, out);
            } else {
                let rel = p
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                out.insert(rel, std::fs::read_to_string(&p).unwrap());
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, &mut out);
    out
}

fn without_manifest(mut t: BTreeMap<String, String>) -> BTreeMap<String, String> {
    t.remove(MANIFEST_PATH);
    t.remove(".metaobjects/config.json");
    t
}

fn choose_migrate(root: &Path) {
    std::fs::create_dir_all(root.join(".metaobjects")).unwrap();
    std::fs::write(
        root.join(".metaobjects/config.json"),
        "{\"schema_version\": 1, \"migrate\": {\"dialect\": \"postgres\"}}\n",
    )
    .unwrap();
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|s| s.as_str().unwrap().to_string())
        .collect()
}

fn s(v: &[&str]) -> Vec<String> {
    v.iter().map(|x| (*x).to_string()).collect()
}

fn run(servers: &[&str], clients: &[&str], out: &Path, wire: bool, version: &str) -> Outcome {
    run_agent_docs(&s(servers), &s(clients), out, wire, version).unwrap()
}

#[test]
fn every_corpus_case_is_reproduced_byte_for_byte() {
    let corpus = repo_root().join("fixtures/agent-context-conformance");
    let mut cases = 0;
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(&corpus)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.join("stack.json").is_file())
        .collect();
    dirs.sort();
    for dir in dirs {
        let name = dir.file_name().unwrap().to_string_lossy().into_owned();
        let stack: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("stack.json")).unwrap())
                .unwrap();
        let scratch = Scratch::new(&format!("corpus-{name}"));
        if stack["migrate"].as_bool() == Some(true) {
            choose_migrate(&scratch.0);
        }
        // The goldens are written by a prerelease-or-main build, so their links stay on main.
        run_agent_docs(
            &strings(&stack["servers"]),
            &strings(&stack["clients"]),
            &scratch.0,
            false,
            "1.3.0-rc.1",
        )
        .unwrap();
        assert_eq!(
            tree(&dir.join("expected")),
            without_manifest(tree(&scratch.0)),
            "{name}"
        );
        proof::prove(&format!("agent-context-conformance/{name}"));
        cases += 1;
    }
    assert!(cases >= 6);
}

#[test]
fn every_rust_stack_equals_the_tree_after_link_pinning() {
    let shipped = repo_root().join("agent-context-shipped");
    let manifest: Value =
        serde_json::from_str(&std::fs::read_to_string(shipped.join("manifest.json")).unwrap())
            .unwrap();
    let prefix = manifest["docsLinkPrefix"].as_str().unwrap();
    let docs_ref = manifest["docsRef"].as_str().unwrap();
    let mut count = 0;
    for stack in manifest["stacks"].as_array().unwrap() {
        let servers = strings(&stack["servers"]);
        if !servers.iter().any(|x| x == "rust") {
            continue;
        }
        let id = stack["id"].as_str().unwrap();
        let scratch = Scratch::new(&format!("stack-{id}"));
        if stack["migration"].as_bool() == Some(true) {
            choose_migrate(&scratch.0);
        }
        run_agent_docs(
            &servers,
            &strings(&stack["clients"]),
            &scratch.0,
            false,
            RELEASE,
        )
        .unwrap();
        let expected: BTreeMap<String, String> = stack["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| {
                let text = std::fs::read_to_string(
                    shipped.join("files").join(f["file"].as_str().unwrap()),
                )
                .unwrap();
                (
                    f["path"].as_str().unwrap().to_string(),
                    text.replace(
                        &format!("{prefix}{docs_ref}/"),
                        &format!("{prefix}v{RELEASE}/"),
                    ),
                )
            })
            .collect();
        assert_eq!(expected, without_manifest(tree(&scratch.0)), "{id}");
        count += 1;
    }
    assert_eq!(count, 8);
}

#[test]
fn the_embedded_copy_matches_the_repo_root_tree() {
    let root = repo_root();
    let mut want = tree(&root.join("agent-context-shipped"));
    want.remove("README.md");
    assert_eq!(
        want,
        tree(&root.join("server/rust/metaobjects-cli/agent-context-shipped")),
        "stale copy: run scripts/sync-agent-context-shipped.sh"
    );
}

#[test]
fn a_prerelease_or_unresolvable_version_keeps_main() {
    assert_eq!(docs_ref_for_version("1.3.0"), "v1.3.0");
    for v in ["1.3.0rc1", "1.3.0-rc.1", "0.0.0", "dev", ""] {
        assert_eq!(docs_ref_for_version(v), "main", "{v}");
    }
}

#[test]
fn stack_id_orders_servers_then_clients_canonically() {
    assert_eq!(
        shipped_stack_id(&s(&["kotlin", "java"]), &s(&["tanstack", "react"]), false),
        "java-kotlin-react-tanstack"
    );
}

#[test]
fn an_unknown_stack_is_refused_naming_the_shipped_ids() {
    let scratch = Scratch::new("refused");
    let e =
        run_agent_docs(&s(&["rust"]), &s(&["tanstack"]), &scratch.0, true, RELEASE).unwrap_err();
    assert!(
        e.0.contains("rust-tanstack") && e.0.contains("rust-react-tanstack"),
        "{e}"
    );
    assert!(std::fs::read_dir(&scratch.0).unwrap().next().is_none());
    let bad = run_agent_docs(&s(&["cobol"]), &[], &scratch.0, true, RELEASE).unwrap_err();
    assert!(bad.0.contains("--server cobol"));
}

#[test]
fn the_default_server_is_rust_and_the_manifest_is_stamped() {
    let scratch = Scratch::new("default");
    run(&[], &[], &scratch.0, false, RELEASE);
    let text = std::fs::read_to_string(scratch.0.join(MANIFEST_PATH)).unwrap();
    assert!(text.starts_with(
        "{\n  \"version\": 1,\n  \"generatedBy\": \"1.3.0\",\n  \"servers\": [\n    \"rust\"\n  ],\n  \"clients\": [],\n  \"files\": {\n"
    ));
    assert!(text.ends_with("\n  }\n}\n"));
}

#[test]
fn a_client_alone_takes_the_recorded_server_else_rust() {
    let stack = |dir: &Path| {
        let m: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join(MANIFEST_PATH)).unwrap())
                .unwrap();
        (strings(&m["servers"]), strings(&m["clients"]))
    };
    let fresh = Scratch::new("client-fresh");
    run(&[], &["react"], &fresh.0, false, RELEASE);
    assert_eq!(stack(&fresh.0), (s(&["rust"]), s(&["react"])));
    let recorded = Scratch::new("client-recorded");
    run(&["java"], &[], &recorded.0, false, RELEASE);
    run(&[], &["react"], &recorded.0, false, RELEASE);
    assert_eq!(stack(&recorded.0), (s(&["java"]), s(&["react"])));
}

#[test]
fn a_rerun_writes_nothing_and_keeps_the_recorded_stack() {
    let scratch = Scratch::new("rerun");
    run(&["rust"], &["react"], &scratch.0, true, RELEASE);
    let stamp = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
    let files: Vec<PathBuf> = tree(&scratch.0).keys().map(|k| scratch.0.join(k)).collect();
    for f in &files {
        std::fs::File::options()
            .write(true)
            .open(f)
            .unwrap()
            .set_modified(stamp)
            .unwrap();
    }
    let outcome = run(&[], &[], &scratch.0, true, RELEASE);
    assert_eq!(outcome, Outcome::default());
    for f in &files {
        assert_eq!(std::fs::metadata(f).unwrap().modified().unwrap(), stamp);
    }
}

#[test]
fn a_project_with_its_own_skills_dir_is_refused_untouched() {
    let scratch = Scratch::new("skills");
    run(&["rust"], &[], &scratch.0, false, RELEASE);
    let m = scratch.0.join(MANIFEST_PATH);
    let text = std::fs::read_to_string(&m).unwrap();
    let trimmed = text.trim_end().trim_end_matches('}');
    std::fs::write(
        &m,
        format!("{trimmed},\n  \"skillsDir\": \".agents/skills\"\n}}\n"),
    )
    .unwrap();
    let before = tree(&scratch.0);
    let e = run_agent_docs(&[], &[], &scratch.0, false, RELEASE).unwrap_err();
    assert!(
        e.0.contains("npx meta agent-docs --skills-dir .agents/skills"),
        "{e}"
    );
    assert_eq!(before, tree(&scratch.0));
}

#[test]
fn a_hand_edited_file_is_kept_and_the_fresh_text_goes_beside_it() {
    let scratch = Scratch::new("edited");
    run(&["rust"], &[], &scratch.0, false, RELEASE);
    let agents = scratch.0.join(".metaobjects/AGENTS.md");
    let pristine = std::fs::read_to_string(&agents).unwrap();
    std::fs::write(&agents, format!("{pristine}\nmine\n")).unwrap();
    let outcome = run(&["rust"], &[], &scratch.0, false, RELEASE);
    assert!(
        std::fs::read_to_string(&agents)
            .unwrap()
            .ends_with("mine\n")
    );
    assert_eq!(
        std::fs::read_to_string(scratch.0.join(".metaobjects/AGENTS.md.new")).unwrap(),
        pristine
    );
    assert_eq!(outcome.created, s(&[".metaobjects/AGENTS.md.new"]));
    assert!(outcome.notes.iter().any(|n| n.contains("hand-edited")));
    std::fs::write(&agents, &pristine).unwrap();
    assert!(
        run(&["rust"], &[], &scratch.0, false, RELEASE)
            .created
            .is_empty()
    );
}

#[test]
fn an_unedited_file_is_refreshed_when_the_release_moves() {
    let scratch = Scratch::new("moved");
    run(&["rust"], &[], &scratch.0, false, "1.2.0");
    let outcome = run(&["rust"], &[], &scratch.0, false, RELEASE);
    assert!(!outcome.created.is_empty());
    assert!(!outcome.created.iter().any(|c| c.ends_with(".new")));
    let pinned: String = tree(&scratch.0).values().cloned().collect();
    assert!(pinned.contains("/blob/v1.3.0/") && !pinned.contains("/blob/v1.2.0/"));
}

#[test]
fn a_changed_stack_prunes_untouched_orphans_and_keeps_edited_ones() {
    let scratch = Scratch::new("prune");
    run(
        &["rust"],
        &["react", "tanstack"],
        &scratch.0,
        false,
        RELEASE,
    );
    let alone: Vec<String> =
        materialize(&load_shipped().unwrap(), &s(&["rust"]), &[], "main", false)
            .unwrap()
            .into_iter()
            .map(|(p, _)| p)
            .collect();
    let react_only: Vec<String> = tree(&scratch.0)
        .into_keys()
        .filter(|k| !alone.contains(k) && k != MANIFEST_PATH)
        .collect();
    assert!(react_only.len() > 1);
    let edited = react_only[0].clone();
    std::fs::write(scratch.0.join(&edited), "mine").unwrap();
    run(&[], &[], &scratch.0, false, RELEASE);
    assert!(react_only.iter().all(|p| scratch.0.join(p).exists()));
    let outcome = run(&["rust"], &[], &scratch.0, false, RELEASE);
    assert_eq!(
        std::fs::read_to_string(scratch.0.join(&edited)).unwrap(),
        "mine"
    );
    assert!(
        outcome
            .notes
            .iter()
            .any(|n| n.contains(&edited) && n.contains("hand-edited"))
    );
    assert!(
        react_only
            .iter()
            .filter(|p| **p != edited)
            .all(|p| !scratch.0.join(p).exists())
    );
}

#[test]
fn the_command_writes_into_out_wires_root_once_and_refuses_an_unknown_stack() {
    let scratch = Scratch::new("cmd");
    let proj = scratch.0.join("proj");
    let run_cli = |args: &[&str]| {
        let mut out = Vec::new();
        let mut err = Vec::new();
        let args: Vec<String> = args.iter().map(|a| (*a).to_string()).collect();
        let code = metaobjects_cli::main_with(&args, &scratch.0, &mut out, &mut err);
        (code, String::from_utf8(err).unwrap())
    };
    for _ in 0..2 {
        let (code, err) = run_cli(&["meta", "agent-docs", "--server", "rs", "--out", "proj"]);
        assert_eq!(code, 0, "{err}");
    }
    for name in ["AGENTS.md", "CLAUDE.md"] {
        let body = std::fs::read_to_string(proj.join(name)).unwrap();
        assert_eq!(body.matches("@.metaobjects/AGENTS.md").count(), 1);
    }
    let (code, err) = run_cli(&[
        "agent-docs",
        "--server",
        "rust",
        "--client",
        "tanstack",
        "--out",
        "no",
    ]);
    assert_eq!(code, 2);
    assert!(err.contains("rust-react-tanstack"), "{err}");
    assert!(!scratch.0.join("no").exists());
    assert_eq!(run_cli(&["agent-docs", "--bogus"]).0, 2);
}

// ---- the always-on pointer at the agent pages (fixtures/agent-pages-pointer/) --------------

#[test]
fn agent_pages_section_matches_the_corpus() {
    let cases = repo_root().join("fixtures/agent-pages-pointer/cases");
    let template = load_shipped().unwrap().agent_pages_template().unwrap();
    let mut n = 0;
    for e in std::fs::read_dir(&cases).unwrap().filter_map(Result::ok) {
        let dir = e.path();
        if !dir.is_dir() {
            continue;
        }
        let expected = std::fs::read_to_string(dir.join("expected-section.md")).unwrap();
        assert_eq!(
            render_agent_pages_section(template, &wired_agent_pages(&dir)),
            expected,
            "{}",
            dir.display()
        );
        let name = dir.file_name().unwrap().to_string_lossy();
        proof::prove(&format!("agent-pages-pointer/cases/{name}"));
        n += 1;
    }
    assert_eq!(n, 3);
}

#[test]
fn the_pointer_lands_above_the_rules() {
    let cases = repo_root().join("fixtures/agent-pages-pointer/cases/wired");
    let plain = Scratch::new("plain");
    run(&["rust"], &[], &plain.0, true, RELEASE);
    let wired = Scratch::new("wired");
    for (rel, text) in tree(&cases.join(".metaobjects")) {
        let target = wired.0.join(".metaobjects").join(rel);
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::write(target, text).unwrap();
    }
    run(&["rust"], &[], &wired.0, true, RELEASE);
    let before = std::fs::read_to_string(plain.0.join(".metaobjects/AGENTS.md")).unwrap();
    let after = std::fs::read_to_string(wired.0.join(".metaobjects/AGENTS.md")).unwrap();
    let section = std::fs::read_to_string(cases.join("expected-section.md")).unwrap();
    let at = before.find("\n## Rules\n").unwrap() + 1;
    assert_eq!(
        after,
        format!("{}{section}{}", &before[..at], &before[at..])
    );
}
