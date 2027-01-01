//! The end-of-turn check: the shared cases of `fixtures/agent-check-conformance/`, the switch
//! through `agent-docs`, and the hook command against a generated project.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use metaobjects_cli::agent_check::{
    COMMAND, MARKER, Now, Switch, Verdict, decide, edit_settings, needs_check,
};
use metaobjects_codegen::GENERATED_EDIT_NOTE;
use serde_json::{Value, json};

const TOOL: &str = env!("CARGO_BIN_EXE_cargo-meta");

fn fixture(name: &str) -> Value {
    let mut dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    while !dir.join("fixtures/agent-check-conformance").is_dir() {
        assert!(dir.pop(), "repo root not found");
    }
    let path = dir.join("fixtures/agent-check-conformance").join(name);
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap()
}

#[test]
fn every_shared_settings_case() {
    let f = fixture("settings.json");
    let cases = f["cases"].as_array().unwrap();
    assert!(!cases.is_empty());
    for c in cases {
        let to = match text(&c["to"]) {
            "on" => Switch::On,
            "off" => Switch::Off,
            other => panic!("unknown switch {other}"),
        };
        let got = edit_settings(
            c["before"].as_str(),
            to,
            text(&f["command"]),
            text(&f["marker"]),
        );
        let name = text(&c["name"]);
        match c["expect"].as_str() {
            Some("unchanged") => assert_eq!(got, Ok(None), "{name}"),
            Some("refused") => assert!(got.is_err(), "{name}: {got:?}"),
            _ => assert_eq!(
                got,
                Ok(Some(text(&c["expect"]["write"]).to_string())),
                "{name}"
            ),
        }
        proof::prove(&format!("agent-check-conformance/settings#{name}"));
    }
}

#[test]
fn every_shared_decision_case() {
    let f = fixture("decisions.json");
    // The shared cases name their own commands; this port's replace them.
    let own = |v: &Value| {
        let text = v.to_string();
        let (gen_cmd, verify_cmd) = (&f["commands"]["gen"], &f["commands"]["verify"]);
        // Only the commands the answer quotes: a verdict's own text comes through as it is.
        let quoted = |v: &Value| format!("`{}`", self::text(v));
        let text = text
            .replace(&quoted(verify_cmd), "`cargo meta verify --codegen`")
            .replace(&quoted(gen_cmd), "`cargo meta gen`");
        serde_json::from_str::<Value>(&text).unwrap()
    };
    let cases = f["cases"].as_array().unwrap();
    assert!(!cases.is_empty());
    for c in cases {
        let name = text(&c["name"]);
        let now = Now {
            session: text(&c["now"]["session"]),
            fingerprint: text(&c["now"]["fingerprint"]),
            tool: text(&c["now"]["tool"]),
            stop_hook_active: c["now"]["stopHookActive"] == true,
        };
        if c["verdict"].is_null() {
            assert!(!needs_check(&c["state"], &now), "{name}");
            proof::prove(&format!("agent-check-conformance/decisions#{name}"));
            continue;
        }
        assert!(needs_check(&c["state"], &now), "{name}");
        let message = || text(&c["verdict"]["text"]).to_string();
        let verdict = match text(&c["verdict"]["kind"]) {
            "clean" => Verdict::Clean,
            "wrong" => Verdict::Wrong(message()),
            "could-not-check" => Verdict::CouldNotCheck(message()),
            other => panic!("unknown verdict {other}"),
        };
        let (state, output) = decide(&c["state"], &now, &verdict);
        let expect = own(&c["expect"]);
        assert_eq!(state, expect["state"], "{name}");
        assert_eq!(output.unwrap_or(Value::Null), expect["output"], "{name}");
        proof::prove(&format!("agent-check-conformance/decisions#{name}"));
    }
}

/// A throwaway directory under `$DEV_SCRATCH`, removed when dropped.
struct Scratch(PathBuf);

impl Scratch {
    fn new(tag: &str) -> Self {
        let base = std::env::var_os("DEV_SCRATCH").map_or_else(std::env::temp_dir, PathBuf::from);
        let dir = base.join(format!("mo-agent-check-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn read(&self, rel: &str) -> String {
        std::fs::read_to_string(self.0.join(rel)).unwrap()
    }

    fn write(&self, rel: &str, text: &str) {
        let path = self.0.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Run the tool in `dir`: its exit code, stdout and stderr.
fn tool(dir: &Path, args: &[&str], stdin: &str) -> (i32, String, String) {
    let mut child = Command::new(TOOL)
        .args(args)
        .current_dir(dir)
        .env_remove("CI")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // A command that reads nothing may have exited already.
    let _ = child.stdin.take().unwrap().write_all(stdin.as_bytes());
    let o = child.wait_with_output().unwrap();
    (
        o.status.code().unwrap(),
        String::from_utf8(o.stdout).unwrap(),
        String::from_utf8(o.stderr).unwrap(),
    )
}

const SETTINGS: &str = ".claude/settings.json";

#[test]
fn agent_docs_switches_the_check_on_and_off() {
    let p = Scratch::new("switch");
    let docs = |extra: &[&str]| tool(&p.0, &[&["agent-docs"], extra].concat(), "");

    assert_eq!(docs(&[]).0, 0);
    assert!(!p.0.join(SETTINGS).exists(), "it starts off");

    let (code, out, _) = docs(&["--end-of-turn-check", "on"]);
    assert_eq!(code, 0);
    assert!(
        out.contains("End-of-turn check for Claude Code: on"),
        "{out}"
    );
    let on: Value = serde_json::from_str(&p.read(SETTINGS)).unwrap();
    assert_eq!(
        on["hooks"]["Stop"][0]["hooks"][0]["command"],
        json!(COMMAND)
    );

    // `on` again leaves a command the user changed as it is.
    let custom = p.read(SETTINGS).replace(" || exit 1", " || exit 1 # mine");
    p.write(SETTINGS, &custom);
    assert_eq!(docs(&["--end-of-turn-check", "on"]).0, 0);
    assert_eq!(p.read(SETTINGS), custom);

    assert_eq!(docs(&["--end-of-turn-check", "off"]).0, 0);
    assert!(!p.read(SETTINGS).contains(MARKER));

    assert_eq!(docs(&["--end-of-turn-check", "yes"]).0, 2);

    p.write(SETTINGS, "{ not json");
    let (code, _, err) = docs(&["--end-of-turn-check", "on"]);
    assert_eq!(code, 1);
    assert!(err.contains("Add this to it by hand"), "{err}");
    assert_eq!(p.read(SETTINGS), "{ not json");

    // Without the flag the file is not opened: one that cannot be read is no complaint.
    std::fs::remove_file(p.0.join(SETTINGS)).unwrap();
    std::fs::create_dir(p.0.join(SETTINGS)).unwrap();
    let (code, _, err) = docs(&[]);
    assert_eq!(code, 0, "{err}");
}

const MODEL: &str = "metaobjects/meta.app.yaml";
const MODEL_TEXT: &str = "\
metadata:
  package: app
  children:
    - object.entity:
        name: Author
        children:
          - source.rdb: { table: authors }
          - field.long: { name: id }
          - field.string: { name: name, required: true, maxLength: 80 }
          - identity.primary: { fields: id, generation: increment }
";

/// A second object the generators name as they name `Author`.
const TWIN_TEXT: &str = "    - object.value:
        name: author
        children:
          - field.string: { name: name }
";

/// Every generated file that carries the note.
fn noted(dir: &Path, root: &Path, out: &mut Vec<String>) {
    for e in std::fs::read_dir(dir).unwrap().filter_map(Result::ok) {
        let p = e.path();
        if p.is_dir() {
            noted(&p, root, out);
        } else if std::fs::read_to_string(&p).is_ok_and(|t| t.contains(GENERATED_EDIT_NOTE)) {
            out.push(p.strip_prefix(root).unwrap().display().to_string());
        }
    }
}

fn generated_project(tag: &str) -> Scratch {
    let p = Scratch::new(tag);
    assert_eq!(tool(&p.0, &["init"], "").0, 0);
    let first = p.0.join("metaobjects");
    std::fs::remove_dir_all(&first).unwrap();
    p.write(MODEL, MODEL_TEXT);
    let (code, _, err) = tool(&p.0, &["gen"], "");
    assert_eq!(code, 0, "{err}");
    p
}

/// What the hook prints for a session, `null` for nothing. It always exits 0.
fn hook(p: &Scratch, session: &str) -> Value {
    let event = json!({"session_id": session, "cwd": p.0}).to_string();
    let (code, out, err) = tool(&p.0, &["agent-check"], &event);
    assert_eq!(code, 0, "{err}");
    if out.is_empty() {
        Value::Null
    } else {
        serde_json::from_str(&out).unwrap()
    }
}

/// The note is true of every file that carries it: `verify` fails on a hand edit, and `gen`
/// refuses it and leaves it.
#[test]
fn a_hand_edit_in_any_noted_file_is_refused_and_fails_verify() {
    let p = generated_project("note");
    let mut files = Vec::new();
    noted(&p.0.join("generated"), &p.0, &mut files);
    assert!(files.len() > 10, "{files:?}");
    for file in &files {
        let before = p.read(file);
        let comment = if file.ends_with(".toml") { "#" } else { "//" };
        p.write(file, &format!("{before}{comment} mine\n"));
        let (code, _, err) = tool(&p.0, &["verify", "--codegen"], "");
        assert_eq!(code, 1, "{file}: {err}");
        let (code, _, err) = tool(&p.0, &["gen"], "");
        assert_eq!(code, 1, "{file}: {err}");
        assert!(err.contains(file.as_str()), "{err}");
        assert_eq!(p.read(file), format!("{before}{comment} mine\n"));
        p.write(file, &before);
    }
}

#[test]
fn the_hook_command_end_to_end() {
    let p = generated_project("e2e");
    let state = ".metaobjects/.gen-state/agent-check-rust.json";
    let file = "generated/app/src/author.rs";

    assert_eq!(hook(&p, "s1"), Value::Null, "clean is silent");
    let clean = p.read(state);
    assert!(clean.contains("\"clean\""), "{clean}");

    // Unchanged does not run verify: a run would write the state again.
    let old = std::time::SystemTime::UNIX_EPOCH;
    let touch = std::fs::File::options()
        .write(true)
        .open(p.0.join(state))
        .unwrap();
    touch.set_modified(old).unwrap();
    assert_eq!(hook(&p, "s2"), Value::Null);
    assert_eq!(p.0.join(state).metadata().unwrap().modified().unwrap(), old);

    let generated = p.read(file);
    p.write(file, &format!("{generated}// mine\n"));
    let first = hook(&p, "s1");
    assert_eq!(first["decision"], "block", "{first}");
    let reason = text(&first["reason"]);
    assert!(reason.contains(&format!("drifted: {file}")), "{reason}");
    // The same failure again is one line, then nothing.
    let again = hook(&p, "s1");
    assert!(
        text(&again["systemMessage"]).contains("still fails"),
        "{again}"
    );
    assert_eq!(hook(&p, "s1"), Value::Null, "said once");
    p.write(file, &generated);
    assert_eq!(hook(&p, "s1"), Value::Null);

    // Out of date: the model moved and nothing was regenerated.
    let changed = MODEL_TEXT.replace("maxLength: 80", "maxLength: 90");
    p.write(MODEL, &changed);
    let stale = hook(&p, "s3");
    assert!(text(&stale["reason"]).contains("drifted:"), "{stale}");

    p.write(
        MODEL,
        "metadata:\n  package: app\n  children:\n    - object.nonsense: { name: X }\n",
    );
    let broken = hook(&p, "s4");
    assert_eq!(broken["decision"], "block", "{broken}");
    assert!(text(&broken["reason"]).contains("nonsense"), "{broken}");

    p.write(".metaobjects/config.json", "{ not json");
    let unreadable = hook(&p, "s5");
    assert!(
        text(&unreadable["systemMessage"]).starts_with("MetaObjects check skipped:"),
        "{unreadable}"
    );
    assert_eq!(hook(&p, "s5"), Value::Null, "said once");

    let (code, out, _) = tool(&p.0, &["agent-check"], "not json");
    assert_eq!(code, 0);
    assert!(out.contains("MetaObjects check skipped:"), "{out}");
}

#[test]
fn the_check_follows_the_agent_into_another_worktree() {
    let p = generated_project("worktree");
    let main = p.0.join("main");
    let other = p.0.join("other");
    std::fs::create_dir(&main).unwrap();
    for name in [
        ".metaobjects",
        "metaobjects",
        "generated",
        "metaobjects.config.json",
    ] {
        std::fs::rename(p.0.join(name), main.join(name)).unwrap();
    }
    let git = |args: &[&str]| {
        let status = Command::new("git")
            .arg("-C")
            .arg(&main)
            .args(["-c", "user.name=t", "-c", "user.email=t@example.invalid"])
            .args([
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(args)
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    };
    git(&["init", "-q"]);
    git(&["add", "-A"]);
    git(&["commit", "-qm", "generated"]);
    git(&["worktree", "add", "-q", "../other"]);
    let file = other.join("generated/app/src/author.rs");
    let text = std::fs::read_to_string(&file).unwrap();
    std::fs::write(&file, format!("{text}// mine\n")).unwrap();

    let event = json!({"session_id": "s", "cwd": other}).to_string();
    let (code, out, _) = tool(&main, &["agent-check"], &event);
    assert_eq!(code, 0);
    assert!(out.contains("\"decision\":\"block\""), "{out}");
}

#[test]
fn detailed_exitcode_separates_wrong_from_could_not_check() {
    let p = generated_project("exit");
    let verify = |extra: &[&str]| tool(&p.0, &[&["verify", "--codegen"], extra].concat(), "").0;
    let detailed = ["--detailed-exitcode"];
    assert_eq!(verify(&detailed), 0);
    p.write(MODEL, "metadata: [\n");
    assert_eq!((verify(&[]), verify(&detailed)), (1, 3));
    // It loads, and the entity generator refuses it: both objects are the Rust type `Author`.
    let refused = format!("{MODEL_TEXT}{TWIN_TEXT}");
    p.write(MODEL, &refused);
    let (code, _, err) = tool(&p.0, &["verify", "--codegen", "--detailed-exitcode"], "");
    assert!(err.contains("ERR_NAME_COLLISION"), "{err}");
    assert_eq!((verify(&[]), code), (1, 3));
    p.write(MODEL, MODEL_TEXT);
    p.write(".metaobjects/config.json", "{ not json");
    assert_eq!((verify(&[]), verify(&detailed)), (1, 1));
    assert_eq!(tool(&p.0, &["verify", "--detailed-exitcode"], "").0, 2);
}

/// What an owned `codegen/` crate answered: 3 passes through only when it was asked for, and an
/// older one that does not know the flag (usage error, 2) is never read as wrong.
#[test]
fn the_owned_runners_exit_code_passes_through() {
    use metaobjects_cli::owned_exit_code;
    assert_eq!(owned_exit_code(Some(0), true), 0);
    assert_eq!(owned_exit_code(Some(3), true), 3);
    assert_eq!(owned_exit_code(Some(3), false), 1);
    assert_eq!(owned_exit_code(Some(2), true), 2);
    assert_eq!(owned_exit_code(Some(101), true), 1);
    assert_eq!(owned_exit_code(None, true), 1);
}
