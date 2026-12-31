"""``metaobjects agent-check`` and the switch for it, held to ``fixtures/agent-check-conformance``,
then end to end on a generated project."""
from __future__ import annotations

import io
import json
import subprocess
import sys
from pathlib import Path

import pytest

from metaobjects import agent_check
from metaobjects.cli import main
from tests.proof import prove_case

_FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "agent-check-conformance"
_SETTINGS = json.loads((_FIXTURES / "settings.json").read_text(encoding="utf-8"))
_DECISIONS = json.loads((_FIXTURES / "decisions.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", _SETTINGS["cases"], ids=lambda c: c["name"])
def test_settings_corpus(case: dict) -> None:
    def edit() -> str | None:
        return agent_check.edit_settings(
            case["before"], case["to"], _SETTINGS["command"], _SETTINGS["marker"]
        )

    expected = case["expect"]
    if expected == "refused":
        with pytest.raises(agent_check.Refused):
            edit()
    else:
        assert edit() == (None if expected == "unchanged" else expected["write"])
    prove_case(f"agent-check-conformance/settings#{case['name']}")


@pytest.mark.parametrize("case", _DECISIONS["cases"], ids=lambda c: c["name"])
def test_decisions_corpus(case: dict) -> None:
    state, now, verdict = case["state"], case["now"], case["verdict"]
    assert agent_check.needs_check(state, now) is (verdict is not None)
    if verdict is not None:
        new_state, output = agent_check.decide(state, now, verdict, _DECISIONS["commands"])
        assert new_state == case["expect"]["state"]
        assert output == case["expect"]["output"]
    prove_case(f"agent-check-conformance/decisions#{case['name']}")


# -- end to end ---------------------------------------------------------------

_MODEL = """\
metadata.root:
  package: app
  children:
    - object.entity:
        name: Author
        children:
          - source.rdb: {}
          - field.long: { name: id }
          - field.string: { name: name }
          - identity.primary: { name: pk, "@fields": [id] }
"""
_CONFIG = """\
metadata: metaobjects
targets:
  app:
    outDir: generated
    generators: [entity, names]
"""


@pytest.fixture
def project(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys) -> Path:
    (tmp_path / "metaobjects").mkdir()
    (tmp_path / "metaobjects" / "meta.app.yaml").write_text(_MODEL)
    (tmp_path / "metaobjects.config.yaml").write_text(_CONFIG)
    (tmp_path / ".metaobjects").mkdir()
    monkeypatch.chdir(tmp_path)
    assert main(["gen"]) == 0, capsys.readouterr().err
    capsys.readouterr()
    return tmp_path


def _switch(to: str) -> int:
    return main(["agent-docs", "--server", "python", "--end-of-turn-check", to])


def _check(project: Path, monkeypatch, capsys, session: str = "s1") -> dict | None:
    monkeypatch.setattr(
        sys, "stdin", io.StringIO(json.dumps({"session_id": session, "cwd": str(project)}))
    )
    assert main(["agent-check"]) == 0
    out = capsys.readouterr().out
    return json.loads(out) if out else None


def test_switch_on_and_off(project: Path, capsys) -> None:
    settings = project / ".claude" / "settings.json"
    assert main(["agent-docs", "--server", "python"]) == 0
    assert not settings.exists()  # off until asked for
    assert _switch("on") == 0
    hook = json.loads(settings.read_text())["hooks"]["Stop"][0]["hooks"][0]
    assert hook["command"] == 'cd "$CLAUDE_PROJECT_DIR" && metaobjects agent-check || exit 1'
    assert (project / ".metaobjects" / ".gitignore").is_file()
    on = settings.read_text()
    assert main(["agent-docs", "--server", "python"]) == 0
    assert settings.read_text() == on
    custom = on.replace("&& metaobjects", "&& uv run metaobjects")
    settings.write_text(custom)
    assert _switch("on") == 0
    assert main(["agent-docs", "--server", "python"]) == 0
    assert settings.read_text() == custom
    assert _switch("off") == 0
    assert "agent-check" not in settings.read_text()
    with pytest.raises(SystemExit) as refused:
        _switch("maybe")
    assert refused.value.code == 2
    capsys.readouterr()
    assert main(["agent-docs", "--server", "java", "--end-of-turn-check", "on"]) == 2


def test_refused_settings_file(project: Path, capsys) -> None:
    settings = project / ".claude" / "settings.json"
    settings.parent.mkdir()
    settings.write_text("// mine\n{}\n")
    assert _switch("on") == 1
    assert "metaobjects agent-check" in capsys.readouterr().err
    assert settings.read_text() == "// mine\n{}\n"
    settings.unlink()
    settings.mkdir()  # reading it would fail: without the flag it is never opened
    assert main(["agent-docs", "--server", "python"]) == 0


def test_clean_is_silent_and_unchanged_does_not_verify(project, monkeypatch, capsys) -> None:
    runs = []
    real = agent_check._verify
    monkeypatch.setattr(agent_check, "_verify", lambda p: runs.append(p) or real(p))
    assert _check(project, monkeypatch, capsys) is None
    assert _check(project, monkeypatch, capsys) is None
    assert len(runs) == 1
    assert (project / ".metaobjects/.gen-state/agent-check-python.json").is_file()


def test_hand_edit_is_handed_back_once_then_one_line(project, monkeypatch, capsys) -> None:
    assert _check(project, monkeypatch, capsys) is None
    with next((project / "generated").rglob("Author.py")).open("a") as handle:
        handle.write("# mine\n")
    handed = _check(project, monkeypatch, capsys)
    assert handed["decision"] == "block"
    assert "drifted:" in handed["reason"] and "Author.py" in handed["reason"]
    assert "WARN_" not in handed["reason"] and "model rules:" not in handed["reason"]
    assert "still fails" in _check(project, monkeypatch, capsys)["systemMessage"]
    assert _check(project, monkeypatch, capsys) is None


def test_a_drifted_file_named_like_advice_is_still_named(project, monkeypatch, capsys) -> None:
    model = project / "metaobjects" / "meta.app.yaml"
    model.write_text(model.read_text().replace("name: Author", "name: SecurityAdvisory"))
    assert main(["gen"]) == 0, capsys.readouterr().err
    capsys.readouterr()
    assert _check(project, monkeypatch, capsys) is None
    with next((project / "generated").rglob("security_advisory_names.py")).open("a") as handle:
        handle.write("# mine\n")
    handed = _check(project, monkeypatch, capsys)
    assert "security_advisory_names.py" in handed["reason"]


@pytest.mark.parametrize(
    ("old", "new", "finding"),
    [
        ("name: name", "name: title", "out of sync"),  # out-of-date code
        ("field.string:", "field.nonsense:", "failed to load metadata"),
    ],
)
def test_a_model_change_is_handed_back(project, monkeypatch, capsys, old, new, finding) -> None:
    assert _check(project, monkeypatch, capsys) is None
    model = project / "metaobjects" / "meta.app.yaml"
    model.write_text(model.read_text().replace(old, new))
    handed = _check(project, monkeypatch, capsys)
    assert handed["decision"] == "block" and finding in handed["reason"]


def test_settings_that_cannot_be_read_are_said_once(project, monkeypatch, capsys) -> None:
    (project / "metaobjects.config.yaml").write_text("targets: [\n")
    said = _check(project, monkeypatch, capsys)
    assert said["systemMessage"].startswith("MetaObjects check skipped: ")
    assert _check(project, monkeypatch, capsys) is None


def test_bad_event_is_one_line_and_exit_0(monkeypatch, capsys) -> None:
    monkeypatch.setattr(sys, "stdin", io.StringIO("nonsense"))
    assert main(["agent-check"]) == 0
    assert "check skipped" in json.loads(capsys.readouterr().out)["systemMessage"]


def test_another_worktree_of_the_same_repository_is_checked_there(tmp_path: Path) -> None:
    def git(*args: str) -> None:
        subprocess.run(
            ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
            cwd=tmp_path / "main", check=True, capture_output=True,
        )

    (tmp_path / "main" / "api").mkdir(parents=True)
    (tmp_path / "main" / "api" / "file").write_text("x")
    git("init")
    git("add", "-A")
    git("commit", "-m", "c")
    git("worktree", "add", str(tmp_path / "other"))
    hook = str(tmp_path / "main" / "api")
    moved = agent_check._project_of(hook, str(tmp_path / "other"))
    assert Path(moved) == (tmp_path / "other" / "api").resolve()
    assert agent_check._project_of(hook, hook) == hook
    assert agent_check._project_of(hook, str(tmp_path)) == hook


# -- --detailed-exitcode ------------------------------------------------------


def test_detailed_exitcode(project: Path, capsys) -> None:
    verify = ["verify", "--codegen", "--detailed-exitcode"]
    assert main(verify) == 0
    assert main(["verify", "--detailed-exitcode"]) == 2
    with next((project / "generated").rglob("Author.py")).open("a") as handle:
        handle.write("# mine\n")
    assert main(verify) == 3
    assert main(["verify", "--codegen"]) == 1
    (project / "metaobjects" / "meta.app.yaml").write_text("metadata.root: [\n")
    assert main(verify) == 3
    assert main(["verify", "--codegen"]) == 1
    (project / "metaobjects.config.yaml").write_text("targets: [\n")
    assert main(verify) in (1, 2)


def test_only_a_refusal_of_the_model_is_wrong(project: Path, monkeypatch, capsys) -> None:
    from metaobjects.codegen.generators.entity_model import EntityModelGenerator
    from metaobjects.codegen.writer.code_writer import WriterError
    from metaobjects.meta.core.relationship.derive_m2m_fields import M2MDerivationError

    def verify_when(error: Exception) -> int:
        def generate(self, ctx):
            raise error

        monkeypatch.setattr(EntityModelGenerator, "generate", generate)
        return main(["verify", "--codegen", "--full", "--detailed-exitcode"])

    assert verify_when(ValueError("two objects map to one file")) == 3
    assert verify_when(M2MDerivationError("junction has no primary source")) == 3
    assert verify_when(WriterError("ERR_WRITER", "unbalanced block")) == 1


# -- the note on generated files ----------------------------------------------


def _files(project: Path) -> dict[str, str]:
    return {
        p.relative_to(project).as_posix(): p.read_text()
        for p in sorted((project / "generated").rglob("*.py"))
    }


def _as_previous_version(project: Path) -> list[str]:
    """Put the retired note back, and record those bytes as what ``gen`` wrote."""
    from metaobjects.codegen.constants import GENERATED_EDIT_NOTE, RETIRED_EDIT_NOTES
    from metaobjects.codegen.overwrite_policy import content_hash

    rewritten = []
    manifests = list((project / ".metaobjects/.gen-state/.hashes").glob("*.json"))
    for name, text in _files(project).items():
        if GENERATED_EDIT_NOTE not in text:
            continue
        old = text.replace(GENERATED_EDIT_NOTE, RETIRED_EDIT_NOTES[0])
        (project / name).write_text(old)
        rewritten.append(name)
        for manifest in manifests:
            manifest.write_text(manifest.read_text().replace(content_hash(text), content_hash(old)))
    (project / ".metaobjects/.gen-state/.fingerprint-python.json").unlink(missing_ok=True)
    return rewritten


def test_the_note_is_true(project: Path, capsys) -> None:
    """gen refuses a hand-edited file and leaves it; verify fails on it."""
    from metaobjects.codegen.constants import GENERATED_EDIT_NOTE

    for name, text in _files(project).items():
        assert GENERATED_EDIT_NOTE in text, name
        (project / name).write_text(text + "# mine\n")
        assert main(["verify", "--codegen"]) == 1, name
        assert main(["gen"]) == 1, name
        assert (project / name).read_text() == text + "# mine\n"
        (project / name).write_text(text)
    capsys.readouterr()


@pytest.mark.parametrize("fresh_clone", [False, True], ids=["(a) in place", "(c) fresh clone"])
def test_upgrade_gen_rewrites_unedited_files(project: Path, capsys, fresh_clone: bool) -> None:
    current = _files(project)
    assert _as_previous_version(project)
    if fresh_clone:
        state = project / ".metaobjects" / ".gen-state"
        for entry in state.iterdir():
            if entry.name != ".hashes":
                subprocess.run(["rm", "-rf", str(entry)], check=True)
    capsys.readouterr()
    assert main(["gen"]) == 0
    assert "edited" not in capsys.readouterr().err
    assert _files(project) == current


def test_upgrade_gen_keeps_a_hand_edit(project: Path, capsys) -> None:  # (b)
    name = _as_previous_version(project)[-1]
    edited = (project / name).read_text() + "# mine\n"
    (project / name).write_text(edited)
    capsys.readouterr()
    assert main(["gen"]) == 1
    assert "it has been edited" in capsys.readouterr().out
    assert (project / name).read_text() == edited


def test_upgrade_verify_says_only_the_note_changed(project: Path, capsys) -> None:  # (d)
    old = _as_previous_version(project)
    capsys.readouterr()
    assert main(["verify", "--codegen"]) == 1
    err = capsys.readouterr().err
    assert f"{len(old)} generated file(s) carry the note from an earlier version" in err
    assert all(f"  {name}" in err for name in old)
    assert "drifted:" not in err and "out of sync" not in err

    name = old[-1]
    (project / name).write_text((project / name).read_text() + "# mine\n")
    assert main(["verify", "--codegen"]) == 1
    err = capsys.readouterr().err
    assert "drifted:" in err and f"{len(old) - 1} generated file(s) carry" in err
