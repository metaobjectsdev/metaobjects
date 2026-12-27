"""The end-of-turn check for Claude Code: the switch in ``.claude/settings.json``
(``agent-docs --end-of-turn-check``) and ``metaobjects agent-check``, which the Stop hook runs.

``agent-check`` runs ``verify --codegen`` only when the model or a generated file changed since
the last clean check, prints one JSON object or nothing, and always exits 0. Every port behaves
the same, held to ``fixtures/agent-check-conformance/``.
"""
from __future__ import annotations

import contextlib
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

SETTINGS_FILE = ".claude/settings.json"
#: A hook command containing this is our entry.
MARKER = "metaobjects agent-check"
#: ``|| exit 1``: exit 2 from a Stop hook holds the agent, and an older tool answers an unknown
#: command with 2.
COMMAND = f'cd "$CLAUDE_PROJECT_DIR" && {MARKER} || exit 1'
GEN_COMMAND = "metaobjects gen"
VERIFY_COMMAND = "metaobjects verify --codegen"
#: ``verify --detailed-exitcode``: the model or the generated code is wrong.
EXIT_WRONG = 3

HOOK_TIMEOUT_SECONDS = 300
VERIFY_TIMEOUT_SECONDS = 280
#: Different failures handed back in a row, without a clean check between them.
MOST_HAND_BACKS = 3
#: Claude Code cuts a hook's answer at 10,000 characters.
MOST_TEXT = 6000

#: Lines of ``verify``'s stderr that are advice or a summary, never a finding.
_NOT_A_FINDING = re.compile(
    r"^ *(warning: )?WARN_|\(advisory — |^metaobjects verify — "
    r"(model rules: \d+ rule|rules: \d+ operation|requirements: \d+ (?!error))"
)
#: ``.metaobjects/.gitignore``: everything local under ``.gen-state`` but the committed manifest.
_IGNORE = ".gen-state/*\n!.gen-state/.hashes/\n"


class Refused(Exception):
    """A settings file that is not ours to rewrite."""


def _no_constant(name: str) -> Any:
    raise ValueError(f"not JSON: {name}")


def _stop_entry() -> dict[str, Any]:
    return {"hooks": [{"type": "command", "command": COMMAND, "timeout": HOOK_TIMEOUT_SECONDS}]}


def _dumps(value: Any) -> str:
    return json.dumps(value, indent=2, ensure_ascii=False)


def edit_settings(before: str | None, to: str, command: str, marker: str) -> str | None:
    """The new text of the settings file, or ``None`` when there is nothing to write.

    ``to`` is ``on`` or ``off``. ``on`` leaves an entry of ours as it is, so a command the
    project changed survives. Raises :class:`Refused` for invalid JSON or a shape this version
    does not know."""
    try:
        empty = before is None or not before.strip()
        settings = {} if empty else json.loads(before or "", parse_constant=_no_constant)
    except ValueError as exc:
        raise Refused from exc
    if not isinstance(settings, dict):
        raise Refused
    hooks = settings.get("hooks")
    hooks = {} if hooks is None else hooks
    if not isinstance(hooks, dict):
        raise Refused
    groups = hooks.get("Stop")
    groups = [] if groups is None else groups
    if not isinstance(groups, list) or not all(
        isinstance(g, dict)
        and isinstance(g.get("hooks"), list)
        and all(isinstance(h, dict) for h in g["hooks"])
        for g in groups
    ):
        raise Refused

    def is_ours(hook: dict[str, Any]) -> bool:
        return isinstance(hook.get("command"), str) and marker in hook["command"]

    ours = [h for g in groups for h in g["hooks"] if is_ours(h)]
    if to == "off":
        if not ours:
            return None
        left = []
        for group in groups:
            had = any(is_ours(h) for h in group["hooks"])
            group["hooks"] = [h for h in group["hooks"] if not is_ours(h)]
            if group["hooks"] or not had:
                left.append(group)
        if left:
            hooks["Stop"] = left
        else:
            del hooks["Stop"]
        if not hooks:
            del settings["hooks"]
    elif ours:
        return None
    else:
        entry = _stop_entry()
        entry["hooks"][0]["command"] = command
        settings["hooks"] = hooks
        hooks["Stop"] = [*groups, entry]
    return _dumps(settings) + "\n"


def settings_by_hand() -> str:
    return _dumps({"hooks": {"Stop": [_stop_entry()]}})


def switch_end_of_turn_check(directory: Path, to: str) -> int:
    """``agent-docs --end-of-turn-check on|off``."""
    path = directory / SETTINGS_FILE
    try:
        before = path.read_text(encoding="utf-8") if path.exists() else None
        after = edit_settings(before, to, COMMAND, MARKER)
    except (Refused, UnicodeDecodeError):
        remedy = (
            f"Add this to it by hand:\n{settings_by_hand()}" if to == "on"
            else f'Remove the Stop hook that runs "{MARKER}" by hand.'
        )
        print(
            f"{SETTINGS_FILE} is not valid JSON, or its hooks have a shape this version does "
            f"not know, so it was left alone. {remedy}",
            file=sys.stderr,
        )
        return 1
    if after is not None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(after, encoding="utf-8")
    if to == "on":
        ensure_state_ignored(directory)
    print(f"End-of-turn check for Claude Code: {to} ({SETTINGS_FILE}).")
    return 0


def ensure_state_ignored(project: Path) -> None:
    """Write ``.metaobjects/.gitignore`` when the project has none, so the check's state file
    is not committed. An existing file is the project's own and is left alone."""
    ignore = project / ".metaobjects" / ".gitignore"
    if ignore.parent.is_dir() and not ignore.exists():
        ignore.write_text(_IGNORE, encoding="utf-8")


def needs_check(state: dict[str, Any], now: dict[str, Any]) -> bool:
    """False when nothing changed since the last clean check, or since the last thing we said."""
    settled = f"{now['session']} {now['fingerprint']}"
    return state.get("clean") != now["fingerprint"] and state.get("settled") != settled


def decide(
    state: dict[str, Any], now: dict[str, Any], verdict: dict[str, str], commands: dict[str, str]
) -> tuple[dict[str, Any], dict[str, str] | None]:
    """``(new state, what the hook prints)``. ``verdict["kind"]`` is ``clean``, ``wrong`` or
    ``could-not-check``; the last two carry ``text``."""
    session, tool = now["session"], now["tool"]
    settled = f"{session} {now['fingerprint']}"
    if verdict["kind"] == "clean":
        return {"tool": tool, "clean": now["fingerprint"]}, None
    if verdict["kind"] == "could-not-check":
        return (
            {**state, "settled": settled},
            {"systemMessage": f"MetaObjects check skipped: {verdict['text']}"},
        )
    # A new version of MetaObjects can make every generated file out of date, or refuse a model
    # the old one loaded. The agent did not cause that.
    if state.get("tool") is not None and state["tool"] != tool:
        return {"tool": tool, "settled": settled}, {
            "systemMessage": (
                f"MetaObjects check fails after an upgrade from {state['tool']} to {tool}. "
                f"Run `{commands['verify']}` to see why. If only generated files are out of "
                f"date, run `{commands['gen']}` once and commit the result."
            )
        }
    handed = list(state.get("handed") or []) if state.get("session") == session else []
    failure = hashlib.sha256(verdict["text"].encode("utf-8", "replace")).hexdigest()
    taken = bool(now.get("stopHookActive")) and state.get("session") not in (None, session)
    if taken or failure in handed or len(handed) >= MOST_HAND_BACKS:
        return {**state, "tool": tool, "settled": settled}, {
            "systemMessage": (
                "MetaObjects check still fails, and the agent was already asked to repair it. "
                f"Run `{commands['verify']}` to see why."
            )
        }
    reason = (
        "The MetaObjects check fails: the model or the generated code is wrong. Repair it before "
        "you finish.\n\n"
        f"{verdict['text']}\n\n"
        "Generated files follow the model: undo any hand edit in them, make the change in the "
        f"model, then run `{commands['gen']}`. Do not change `verify.handEdits` to make this "
        "pass unless the person asked for that. If you cannot repair it, say plainly what is "
        "wrong and finish: this same failure is not handed back again."
    )
    return (
        {"tool": tool, "session": session, "handed": [*handed, failure]},
        {"decision": "block", "reason": reason},
    )


def cut_text(text: str) -> str:
    if len(text) <= MOST_TEXT:
        return text
    return f"{text[:MOST_TEXT]}\n... (more; run the command to see it all)"


def _one_line(text: str) -> str:
    """The first line, and the next one too when the first only introduces it."""
    lines = [line.strip() for line in text.split("\n")] + [""]
    first = f"{lines[0]} {lines[1]}" if lines[0].endswith(":") else lines[0]
    return first[:200]


# -- reading, running and writing ---------------------------------------------


def _fingerprint(project: Path) -> tuple[Path, str]:
    """``(project root, hash of everything the generated code is made from, and of the generated
    files themselves)``. No model is loaded, so an unchanged project answers quickly."""
    from metaobjects import cli
    from metaobjects.codegen import skip
    from metaobjects.codegen.overwrite_policy import _load_hashes
    from metaobjects.codegen.project_config import ConfigError, load_project_config

    args = cli._build_parser().parse_args(["verify", "--codegen"])
    config_path = cli._find_config(args)
    if config_path is None:
        raise ConfigError(f"no metaobjects.config.yaml in {project}")
    config = load_project_config(config_path)
    root = cli.project_root_for(config.metadata_dir())
    state_dir = cli.gen_state_dir_for(config.metadata_dir())
    collection = cli.resolve_metadata_location(config=config, root=root)
    identity = cli._skip_identity(
        args, config, config_path, strict=False, baseline="default"
    )
    stored = skip.read_stored(state_dir)

    # An input that cannot be proved unchanged means every turn is checked.
    entries = (
        identity if identity is not None
        else [skip.InputEntry(skip.KIND_SOURCE, "unprovable", os.urandom(16).hex())]
    )
    if stored is not None:
        entries.extend(skip.extras_entries(root, stored.extras))
    files = [Path(f) for f in collection.files]
    files += [root / key for key in sorted(_load_hashes(state_dir))]
    entries += [
        skip.InputEntry(skip.KIND_SOURCE, os.path.relpath(f, root), skip.hash_file(f))
        for f in files
    ]
    entries.append(
        skip.InputEntry(skip.KIND_SOURCE, ".hashes", skip.hash_tree(Path(state_dir) / ".hashes"))
    )
    return root, skip.fold(entries)


def _verify(project: Path) -> dict[str, str]:
    """The project's own verify, in a process of its own: a crash or a hang there is a result
    here. ``-P`` keeps the project's ``metaobjects/`` directory off the import path, as it is
    for the installed command."""
    argv = [sys.executable, "-P", "-m", "metaobjects.cli", "verify", "--codegen",
            "--detailed-exitcode"]
    env = {**os.environ, "NO_COLOR": "1", "META_NO_FIELD_LINT": "1", "PYTHONIOENCODING": "utf-8"}
    try:
        run = subprocess.run(
            argv, cwd=project, env=env, capture_output=True, encoding="utf-8",
            errors="replace", timeout=VERIFY_TIMEOUT_SECONDS,
        )
    except subprocess.TimeoutExpired:
        return {"kind": "could-not-check", "text": f"{VERIFY_COMMAND} took too long"}
    except OSError:
        return {"kind": "could-not-check", "text": f"{VERIFY_COMMAND} could not start"}
    if run.returncode == 0:
        return {"kind": "clean"}
    lines = [ln.rstrip() for ln in run.stderr.splitlines()]
    lines = [ln for ln in lines if ln and not _NOT_A_FINDING.search(ln)]
    if run.returncode == EXIT_WRONG:
        return {"kind": "wrong", "text": cut_text("\n".join(lines))}
    text = "\n".join(lines) or f"{VERIFY_COMMAND} exited {run.returncode}"
    if text.startswith("Traceback"):
        text = lines[-1]  # the exception, not the heading
    return {"kind": "could-not-check", "text": _one_line(text)}


def _worktree_of(directory: str) -> tuple[str, str] | None:
    try:
        run = subprocess.run(
            ["git", "-C", directory, "rev-parse", "--path-format=absolute",
             "--show-toplevel", "--git-common-dir"],
            capture_output=True, encoding="utf-8",
        )
    except OSError:
        return None
    lines = run.stdout.splitlines() if run.returncode == 0 else []
    return (lines[0], lines[1]) if len(lines) >= 2 else None


def _project_of(hook_dir: str, event_dir: str) -> str:
    """The hook stays in the directory Claude Code was started in when the agent moves to
    another worktree of the same repository; the event's ``cwd`` moves."""
    here, there = _worktree_of(hook_dir), _worktree_of(event_dir)
    if here is None or there is None or here[0] == there[0] or here[1] != there[1]:
        return hook_dir
    moved = os.path.join(there[0], os.path.relpath(os.path.realpath(hook_dir), here[0]))
    return os.path.normpath(moved) if os.path.exists(moved) else hook_dir


def _check(project: Path, session: str, stop_hook_active: bool) -> dict[str, str] | None:
    from metaobjects.agent_context.scaffold import installed_metaobjects_version

    unreadable: str | None = None
    try:
        project, fingerprint = _fingerprint(project)
    except Exception as exc:  # noqa: BLE001 - settings that cannot be read are said once
        unreadable = str(exc) or type(exc).__name__
        fingerprint = hashlib.sha256(unreadable.encode("utf-8", "replace")).hexdigest()
    now = {"session": session, "fingerprint": fingerprint,
           "tool": installed_metaobjects_version(), "stopHookActive": stop_hook_active}
    state_file = project / ".metaobjects" / ".gen-state" / "agent-check-python.json"
    try:
        state = json.loads(state_file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        state = {}
    if not isinstance(state, dict):
        state = {}
    if not needs_check(state, now):
        return None
    verdict = (
        _verify(Path.cwd()) if unreadable is None
        else {"kind": "could-not-check", "text": _one_line(unreadable)}
    )
    state, output = decide(state, now, verdict, {"gen": GEN_COMMAND, "verify": VERIFY_COMMAND})
    if (project / ".metaobjects").is_dir():
        state_file.parent.mkdir(parents=True, exist_ok=True)
        state_file.write_text(json.dumps(state) + "\n", encoding="utf-8")
    return output


def run_agent_check() -> int:
    try:
        event = json.load(sys.stdin)
        hook_dir = os.getcwd()
        event_dir = event.get("cwd")
        session = event.get("session_id")
        project = _project_of(hook_dir, event_dir if isinstance(event_dir, str) else hook_dir)
        # The CLI helpers resolve against the working directory, and stdout is ours alone.
        with contextlib.chdir(project), contextlib.redirect_stdout(sys.stderr):
            output = _check(
                Path(project),
                session if isinstance(session, str) else "",
                event.get("stop_hook_active") is True,
            )
    except Exception as exc:  # noqa: BLE001 - never a held agent, always one line
        output = {"systemMessage": f"MetaObjects check skipped: {_one_line(str(exc))}"}
    if output is not None:
        print(json.dumps(output))
    return 0
