"""Tests for the installed fault-reporting rule (Section 1) and unexpected-fault notice (Section 2)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from metaobjects import cli

EXPECTED_NOTICE = (
    "This looks like a fault in MetaObjects, not in your model. "
    "Your agent can prepare a report for you to read. Nothing is sent without your yes."
)

SECTION_1_RULE = """**When MetaObjects itself is at fault.** You found a fault or a gap in MetaObjects, not in this project. First get this project's own work going again. Then:

1. Check that it still happens in the newest version, and that no open issue has it already: https://github.com/metaobjectsdev/metaobjects/issues
2. Make the smallest made-up example that shows it. Use no code, names, data, paths or addresses from this project.
3. Show your person the exact text you would send. Say that it will be public and sent from their GitHub account. Ask: "May I send this to the MetaObjects project?"
4. Send it only after a clear yes to that text: an issue, or a pull request if you also have a tested fix. Silence, a general "go on", or a yes to something else is not a yes. If the text changes, show it again.

Ask once for each fault. After a no, send nothing and do not raise that fault again. If your person says never to ask, write that in this project's agent instructions and follow it.

A security fault never goes in a public issue. Prepare it the same way, and after the yes send it privately: https://github.com/metaobjectsdev/metaobjects/security/advisories/new

Without a yes, do not open, comment, fork or push anything, even when you are signed in and able to."""


def test_agent_docs_installs_section_1_rule(tmp_path: Path) -> None:
    rc = cli.main(["agent-docs", "--out", str(tmp_path), "--no-wire-root"])
    assert rc == 0
    agents = (tmp_path / ".metaobjects" / "AGENTS.md").read_text(encoding="utf-8")
    assert SECTION_1_RULE in agents


def test_unexpected_error_prints_section_2_notice(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def boom(_args: object) -> int:
        raise RuntimeError("unexpected internal crash")

    monkeypatch.setattr(cli, "_cmd_list", boom)
    rc = cli.main(["gen", "--list"])
    err = capsys.readouterr().err
    assert rc == 1
    assert "unexpected internal crash" in err
    assert EXPECTED_NOTICE in err


def test_model_mistake_does_not_print_section_2_notice(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta_dir = tmp_path / "metaobjects"
    meta_dir.mkdir()
    (meta_dir / "meta.broken.json").write_text(
        json.dumps({
            "metadata.root": {
                "package": "acme::broken",
                "children": [
                    {"object.entity": {"name": "Thing", "children": [{"field.bogus": {"name": "x"}}]}}
                ],
            }
        }),
        encoding="utf-8",
    )
    (tmp_path / "metaobjects.config.yaml").write_text(
        "metadata: metaobjects\ntargets:\n  - name: app\n    out: generated\n    generators: [entity]\n",
        encoding="utf-8",
    )
    rc = cli.main(["gen", "--config", str(tmp_path / "metaobjects.config.yaml")])
    err = capsys.readouterr().err
    assert rc != 0
    assert EXPECTED_NOTICE not in err


def test_missing_setting_does_not_print_section_2_notice(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.chdir(tmp_path)
    rc = cli.main(["gen"])
    err = capsys.readouterr().err
    assert rc == 2
    assert EXPECTED_NOTICE not in err
