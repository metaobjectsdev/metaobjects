//! The end-of-turn check for Claude Code: the switch in `.claude/settings.json`, and what to
//! say when the agent finishes. `edit_settings`, `needs_check` and `decide` are pure and held
//! to `fixtures/agent-check-conformance/`; [`run`] does the reading, running and writing.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use metaobjects::collection::{Collection, resolve_collection};
use metaobjects::naming::NamingRegistry;
use metaobjects::sources::{CONFIG_FILE, DEFAULT_METAOBJECTS_DIR};
use metaobjects_codegen::Generator;
use metaobjects_codegen::engine::{OWNED_DIR, OWNED_NOT_INPUTS};
use metaobjects_codegen::fingerprint::{hash_file, hash_tree_except};
use metaobjects_codegen::generator_list::{self, GENERATOR_LIST_FILE};
use metaobjects_codegen::hashes::HashManifest;
use metaobjects_codegen::sha256::sha256_hex;
use serde_json::{Map, Value, json};

pub const SETTINGS_FILE: &str = ".claude/settings.json";

/// How this port's entry is recognised: a hook command that contains it is ours.
pub const MARKER: &str = "cargo meta agent-check";
/// `|| exit 1`: exit 2 from a Stop hook holds the agent, and an older tool answers an unknown
/// command with 2.
pub const COMMAND: &str = "cd \"$CLAUDE_PROJECT_DIR\" && cargo meta agent-check || exit 1";

const GEN: &str = "cargo meta gen";
const VERIFY: &str = "cargo meta verify --codegen";
const STATE_FILE: &str = "agent-check-rust.json";
/// `verify --codegen --detailed-exitcode`: the model or the generated code is wrong.
pub const EXIT_WRONG: i32 = 3;
/// Seconds Claude Code gives the hook, and the shorter time the check gives `verify`.
const HOOK_TIMEOUT_SECONDS: u64 = 300;
const VERIFY_TIMEOUT: Duration = Duration::from_secs(280);
/// Different failures handed back in a row, without a clean check between them.
const MOST_HAND_BACKS: usize = 3;
/// Claude Code cuts a hook's answer at 10,000 characters.
const MOST_TEXT: usize = 6000;

// -- the switch ---------------------------------------------------------------

/// The user's choice. Without one the settings file is not opened.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Switch {
    On,
    Off,
}

/// The file is not ours to rewrite: invalid JSON, or a shape this version does not know.
#[derive(Debug, PartialEq, Eq)]
pub struct Refused;

fn stop_entry(command: &str) -> Value {
    json!({"hooks": [{"type": "command", "command": command, "timeout": HOOK_TIMEOUT_SECONDS}]})
}

fn pretty(v: &Value) -> String {
    serde_json::to_string_pretty(v).expect("a JSON value serializes")
}

/// What to add by hand to a settings file we leave alone.
pub fn settings_by_hand(command: &str) -> String {
    pretty(&json!({"hooks": {"Stop": [stop_entry(command)]}}))
}

/// The `Stop` groups, none when there are none, `Refused` when the shape is not the known one.
fn stop_groups(settings: &Value) -> Result<Vec<Value>, Refused> {
    let hooks = match settings.as_object().ok_or(Refused)?.get("hooks") {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(h) => h.as_object().ok_or(Refused)?,
    };
    let groups = match hooks.get("Stop") {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(s) => s.as_array().ok_or(Refused)?,
    };
    let known = groups.iter().all(|g| {
        g.get("hooks")
            .and_then(Value::as_array)
            .is_some_and(|h| h.iter().all(Value::is_object))
    });
    if known {
        Ok(groups.clone())
    } else {
        Err(Refused)
    }
}

/// The file's new text, or `None` when there is nothing to write.
pub fn edit_settings(
    before: Option<&str>,
    to: Switch,
    command: &str,
    marker: &str,
) -> Result<Option<String>, Refused> {
    let mut root: Value = match before {
        Some(text) if !text.trim().is_empty() => serde_json::from_str(text).map_err(|_| Refused)?,
        _ => json!({}),
    };
    let mut groups = stop_groups(&root)?;
    let is_ours = |h: &Value| {
        h.get("command")
            .and_then(Value::as_str)
            .is_some_and(|c| c.contains(marker))
    };
    let entries = |g: &Value| g["hooks"].as_array().cloned().unwrap_or_default();
    let ours: Vec<Value> = groups.iter().flat_map(entries).filter(is_ours).collect();

    if to == Switch::Off {
        if ours.is_empty() {
            return Ok(None);
        }
        groups.retain_mut(|g| {
            let Some(list) = g["hooks"].as_array_mut() else {
                return true;
            };
            let before = list.len();
            list.retain(|h| !is_ours(h));
            list.len() == before || !list.is_empty()
        });
    } else if ours.is_empty() {
        groups.push(stop_entry(command));
    } else {
        // An entry of ours stays as it is, a command the user changed included.
        return Ok(None);
    }

    let object = root.as_object_mut().ok_or(Refused)?;
    let hooks = object.entry("hooks").or_insert_with(|| json!({}));
    if hooks.is_null() {
        *hooks = json!({});
    }
    let hooks = hooks.as_object_mut().ok_or(Refused)?;
    if groups.is_empty() {
        // `shift_remove`: the keys around it keep their order.
        hooks.shift_remove("Stop");
        if hooks.is_empty() {
            object.shift_remove("hooks");
        }
    } else {
        hooks.insert("Stop".to_string(), Value::Array(groups));
    }
    Ok(Some(format!("{}\n", pretty(&root))))
}

// -- the decision -------------------------------------------------------------

pub struct Now<'a> {
    pub session: &'a str,
    pub fingerprint: &'a str,
    pub tool: &'a str,
    pub stop_hook_active: bool,
}

impl Now<'_> {
    fn settled(&self) -> String {
        format!("{} {}", self.session, self.fingerprint)
    }
}

pub enum Verdict {
    Clean,
    /// The model or the generated code is wrong, a model that does not load included.
    Wrong(String),
    /// The check itself could not run.
    CouldNotCheck(String),
}

/// False when nothing changed since the last clean check, or since the last thing we said.
pub fn needs_check(state: &Value, now: &Now<'_>) -> bool {
    state["clean"] != now.fingerprint && state["settled"] != now.settled().as_str()
}

/// The next state, and what the hook prints (`None`: nothing).
pub fn decide(state: &Value, now: &Now<'_>, verdict: &Verdict) -> (Value, Option<Value>) {
    let settled = now.settled();
    let message = |text: String| Some(json!({ "systemMessage": text }));
    let text = match verdict {
        Verdict::Clean => {
            return (json!({"tool": now.tool, "clean": now.fingerprint}), None);
        }
        Verdict::CouldNotCheck(text) => {
            let mut next: Map<String, Value> = state.as_object().cloned().unwrap_or_default();
            next.insert("settled".to_string(), json!(settled));
            return (
                Value::Object(next),
                message(format!("MetaObjects check skipped: {text}")),
            );
        }
        Verdict::Wrong(text) => text,
    };
    // A new version of MetaObjects can make every generated file out of date, or refuse a
    // model the old one loaded. The agent did not cause that.
    if let Some(was) = state["tool"].as_str()
        && was != now.tool
    {
        return (
            json!({"tool": now.tool, "settled": settled}),
            message(format!(
                "MetaObjects check fails after an upgrade from {was} to {}. Run `{VERIFY}` to see why. If only generated files are out of date, run `{GEN}` once and commit the result.",
                now.tool
            )),
        );
    }
    let mut handed: Vec<Value> = match state["handed"].as_array() {
        Some(h) if state["session"] == now.session => h.clone(),
        _ => Vec::new(),
    };
    let failure = json!(sha256_hex(text.as_bytes()));
    let taken = now.stop_hook_active
        && state["session"]
            .as_str()
            .is_some_and(|s| s != now.session);
    if taken || handed.contains(&failure) || handed.len() >= MOST_HAND_BACKS {
        let mut next: Map<String, Value> = state.as_object().cloned().unwrap_or_default();
        next.insert("tool".to_string(), json!(now.tool));
        next.insert("settled".to_string(), json!(settled));
        return (
            Value::Object(next),
            message(format!(
                "MetaObjects check still fails, and the agent was already asked to repair it. Run `{VERIFY}` to see why."
            )),
        );
    }
    handed.push(failure);
    let reason = format!(
        "The MetaObjects check fails: the model or the generated code is wrong. Repair it before you finish.\n\n{text}\n\nGenerated files follow the model: undo any hand edit in them, make the change in the model, then run `{GEN}`. Do not change `verify.handEdits` to make this pass unless the person asked for that. If you cannot repair it, say plainly what is wrong and finish: this same failure is not handed back again."
    );
    (
        json!({"tool": now.tool, "session": now.session, "handed": handed}),
        Some(json!({"decision": "block", "reason": reason})),
    )
}

/// A failure's text as it is handed back: no longer than the agent needs.
pub fn cut_text(text: &str) -> String {
    match text.char_indices().nth(MOST_TEXT) {
        Some((i, _)) => format!("{}\n... (more; run the command to see it all)", &text[..i]),
        None => text.to_string(),
    }
}

/// The first line, and the next one too when the first only introduces it.
fn one_line(text: &str) -> String {
    let mut lines = text.lines().map(str::trim);
    let first = lines.next().unwrap_or_default();
    let line = match lines.next() {
        Some(second) if first.ends_with(':') => format!("{first} {second}"),
        _ => first.to_string(),
    };
    line.chars().take(200).collect()
}

// -- the command --------------------------------------------------------------

/// Read the event on `stdin`, print one JSON object or nothing. It never fails: whatever goes
/// wrong here is one line for the person, never a held agent.
pub fn run(
    stdin: &mut dyn Read,
    hook_dir: &Path,
    generators: &[Box<dyn Generator>],
    out: &mut dyn Write,
) {
    let output = check(stdin, hook_dir, generators).unwrap_or_else(|e| {
        Some(json!({ "systemMessage": format!("MetaObjects check skipped: {}", one_line(&e)) }))
    });
    if let Some(o) = output {
        let _ = writeln!(out, "{o}");
    }
}

fn check(
    stdin: &mut dyn Read,
    hook_dir: &Path,
    generators: &[Box<dyn Generator>],
) -> Result<Option<Value>, String> {
    let mut text = String::new();
    stdin
        .read_to_string(&mut text)
        .map_err(|e| format!("cannot read the event: {e}"))?;
    let event: Value =
        serde_json::from_str(&text).map_err(|e| format!("the event is not JSON: {e}"))?;
    let event_dir = event["cwd"]
        .as_str()
        .map_or_else(|| hook_dir.to_path_buf(), PathBuf::from);
    let project = project_of(hook_dir, &event_dir);

    let (root, fingerprint, unreadable) = match read_inputs(&project, generators) {
        Ok((root, fingerprint)) => (root, fingerprint, None),
        // Settings that cannot be read: said once in a session, like any other result.
        Err(e) => {
            let root = metaobjects::collection::discover_collection_root(&project).dir;
            (root, sha256_hex(e.as_bytes()), Some(e))
        }
    };
    let now = Now {
        session: event["session_id"].as_str().unwrap_or_default(),
        fingerprint: &fingerprint,
        tool: env!("CARGO_PKG_VERSION"),
        stop_hook_active: event["stop_hook_active"] == true,
    };
    let tool_dir = root.join(DEFAULT_METAOBJECTS_DIR);
    let state_file = tool_dir.join(".gen-state").join(STATE_FILE);
    let state = std::fs::read_to_string(&state_file)
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    if !needs_check(&state, &now) {
        return Ok(None);
    }
    let verdict = match unreadable {
        Some(e) => Verdict::CouldNotCheck(one_line(&e)),
        None => verify(&project),
    };
    let (next, output) = decide(&state, &now, &verdict);
    if tool_dir.is_dir() {
        let write = std::fs::create_dir_all(tool_dir.join(".gen-state"))
            .and_then(|()| std::fs::write(&state_file, format!("{next}\n")));
        write.map_err(|e| format!("cannot write {}: {e}", state_file.display()))?;
    }
    Ok(output)
}

/// The project root, and one hash over everything the generated code is made from and the
/// generated files themselves. Nothing is parsed but the settings.
fn read_inputs(
    project: &Path,
    generators: &[Box<dyn Generator>],
) -> Result<(PathBuf, String), String> {
    let collection =
        resolve_collection(project, None, &NamingRegistry::builtin()).map_err(|e| e.to_string())?;
    let root = collection.config_dir.clone();
    let list = generator_list::read_config(&root)?;
    let meta = Path::new(DEFAULT_METAOBJECTS_DIR);
    let mut names: Vec<PathBuf> = vec![
        meta.join(CONFIG_FILE),
        meta.join("deps.lock.json"),
        GENERATOR_LIST_FILE.into(),
        // The project's own generators, templates and prompt texts.
        OWNED_DIR.into(),
        "prompts".into(),
        "templates".into(),
    ];
    for g in generators {
        names.extend(g.extra_inputs().into_iter().map(PathBuf::from));
        let options = list
            .iter()
            .flat_map(|c| &c.generators)
            .find(|e| e.name == g.name())
            .map(|e| &e.options);
        if let Some(options) = options.filter(|o| !o.is_empty()) {
            let configured = g.configure(options).map_err(|e| e.to_string())?;
            names.extend(configured.extra_inputs().into_iter().map(PathBuf::from));
        }
    }
    names.extend(model_paths(&collection));
    let manifest = HashManifest::load(&meta_dir_state(&root));
    names.extend(manifest.records().map(|(key, _)| PathBuf::from(key)));

    let hashes: BTreeMap<PathBuf, String> = names
        .into_iter()
        .map(|name| {
            let path = root.join(&name);
            let hash = if path.is_dir() {
                hash_tree_except(&path, OWNED_NOT_INPUTS)
            } else {
                hash_file(&path)
            };
            (name, hash)
        })
        .collect();
    let text: String = hashes
        .iter()
        .map(|(name, hash)| format!("{}\0{hash}\n", name.display()))
        .collect();
    Ok((root, sha256_hex(text.as_bytes())))
}

fn meta_dir_state(root: &Path) -> PathBuf {
    root.join(DEFAULT_METAOBJECTS_DIR).join(".gen-state")
}

/// The model files, and each source directory whole (a page or text beside the model is an
/// input too) unless it holds the project itself.
fn model_paths(collection: &Collection) -> Vec<PathBuf> {
    collection
        .source_roots
        .iter()
        .filter(|r| !collection.config_dir.starts_with(r))
        .chain(&collection.files)
        .cloned()
        .collect()
}

/// The project to check. The hook runs in the directory Claude Code was started in and stays
/// there when the agent moves to another worktree of the same repository; the event's `cwd`
/// moves.
fn project_of(hook_dir: &Path, event_dir: &Path) -> PathBuf {
    let moved = || {
        let (from_top, from_repo) = worktree_of(hook_dir)?;
        let (to_top, to_repo) = worktree_of(event_dir)?;
        if from_top == to_top || from_repo != to_repo {
            return None;
        }
        let inside = hook_dir.canonicalize().ok()?;
        let moved = to_top.join(inside.strip_prefix(&from_top).ok()?);
        moved.exists().then_some(moved)
    };
    moved().unwrap_or_else(|| hook_dir.to_path_buf())
}

/// A directory's worktree and the git directory its repository's worktrees share.
fn worktree_of(dir: &Path) -> Option<(PathBuf, String)> {
    let run = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args([
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-common-dir",
        ])
        .output()
        .ok()
        .filter(|o| o.status.success())?;
    let text = String::from_utf8(run.stdout).ok()?;
    let mut lines = text.lines();
    Some((PathBuf::from(lines.next()?), lines.next()?.to_string()))
}

/// The project's own verify, in a process of its own: a crash or a hang there is a result
/// here.
fn verify(project: &Path) -> Verdict {
    let could_not = |what: &str| Verdict::CouldNotCheck(format!("{VERIFY} {what}"));
    let Ok(exe) = std::env::current_exe() else {
        return could_not("could not start");
    };
    let mut command = Command::new(exe);
    command
        .args(["verify", "--codegen", "--detailed-exitcode"])
        .current_dir(project)
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    // Its own process group, so a timeout also ends what it started (cargo, rustc).
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let Ok(mut child) = command.spawn() else {
        return could_not("could not start");
    };
    let mut pipe = child.stderr.take().expect("stderr is piped");
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = pipe.read_to_end(&mut bytes);
        String::from_utf8_lossy(&bytes).into_owned()
    });
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() < VERIFY_TIMEOUT => {
                std::thread::sleep(Duration::from_millis(10));
            }
            _ => {
                #[cfg(unix)]
                let _ = Command::new("kill")
                    .args(["-KILL", "--", &format!("-{}", child.id())])
                    .status();
                let _ = child.kill();
                let _ = child.wait();
                return could_not("took too long");
            }
        }
    };
    if status.success() {
        return Verdict::Clean;
    }
    // Findings go to stderr, and so do advisories, which never fail a run, and summaries.
    let stderr = reader.join().unwrap_or_default();
    let lines: Vec<&str> = stderr
        .lines()
        .map(str::trim_end)
        .filter(|l| !l.is_empty() && is_finding(l))
        .collect();
    let text = lines.join("\n");
    match status.code() {
        Some(EXIT_WRONG) => Verdict::Wrong(cut_text(&text)),
        code => Verdict::CouldNotCheck(if text.is_empty() {
            match code {
                Some(c) => format!("{VERIFY} exited {c}"),
                None => format!("{VERIFY} was stopped"),
            }
        } else {
            one_line(&text)
        }),
    }
}

/// False for an advisory or a gate's summary line.
fn is_finding(line: &str) -> bool {
    if line.trim_start().starts_with("WARN_") || line.starts_with("warning:") {
        return false;
    }
    let Some(rest) = line.strip_prefix("cargo meta verify — ") else {
        return true;
    };
    let counted = |label: &str| {
        rest.strip_prefix(label)
            .and_then(|r| r.split_once(' '))
            .filter(|(n, _)| n.parse::<u64>().is_ok())
            .map(|(_, after)| after)
    };
    !(counted("model rules: ").is_some_and(|a| a.starts_with("rule"))
        || counted("rules: ").is_some_and(|a| a.starts_with("operation"))
        || counted("requirements: ").is_some_and(|a| !a.starts_with("error")))
}
