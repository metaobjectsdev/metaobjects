"""Tests for Python `metaobjects verify` scope clarity and `--limit` advisory cap."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from metaobjects.cli import main


def _write_project(root: Path) -> Path:
    meta = root / "metaobjects"
    meta.mkdir(parents=True)
    (meta / "meta.app.yaml").write_text(
        "metadata:\n"
        "  package: app\n"
        "  children:\n"
        "    - object.entity:\n"
        "        name: Item\n"
        "        children:\n"
        "          - field.long: { name: id }\n"
        "          - identity.primary: { name: pk, fields: [id] }\n",
        encoding="utf-8",
    )
    (root / "metaobjects.config.yaml").write_text(
        "metadata: metaobjects\n"
        "targets:\n"
        "  main:\n"
        "    outDir: generated\n"
        "    generators: [entity]\n",
        encoding="utf-8",
    )
    return meta


def test_verify_explicit_dir_from_project_root_names_what_it_checked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    proj = tmp_path / "proj"
    proj.mkdir()
    _write_project(proj)
    monkeypatch.chdir(proj)
    # Generate once so the local fast-path shortcut in `_verify_codegen_config` fires.
    assert main(["gen"]) == 0
    capsys.readouterr()

    other = tmp_path / "other_bad"
    other.mkdir()
    (other / "meta.bad.yaml").write_text(
        "metadata:\n"
        "  package: bad\n"
        "  children:\n"
        "    - object.entity:\n"
        "        name: Broken\n"
        "        children:\n"
        "          - field.string:\n"
        "              name: x\n"
        "              madeUpAttr: nope\n",
        encoding="utf-8",
    )

    # Fast-path shortcut (without --full): still fails on `other`, never claims
    # "no metaobjects.config.yaml", and labels the checked config/folder on the in-sync line.
    code = main(["verify", str(other)])
    captured = capsys.readouterr()
    assert code == 1
    assert "in sync" in captured.out
    assert "metaobjects.config.yaml" in captured.out
    assert "metaobjects" in captured.out
    assert "no metaobjects.config.yaml" not in captured.err
    assert str(other) in captured.err
    assert "error: failed to load metadata:" in captured.err

    # Full render (--full): in-sync line also names the config/folder it checked.
    code_full = main(["verify", "--full", str(other)])
    captured_full = capsys.readouterr()
    assert code_full == 1
    assert "in sync" in captured_full.out
    assert "metaobjects.config.yaml" in captured_full.out
    assert "no metaobjects.config.yaml" not in captured_full.err
    assert str(other) in captured_full.err


def _many_unimplemented_requirements_dir(tmp_path: Path, count: int) -> Path:
    meta = tmp_path / "reqs"
    meta.mkdir()
    children: list[dict[str, object]] = [
        {
            "object.entity": {
                "name": "Item",
                "children": [
                    {"field.long": {"name": "id"}},
                    {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                ],
            }
        }
    ]
    for i in range(count):
        children.append(
            {
                "requirement.functional": {
                    "name": f"Req{i:02d}",
                    "@level": 4,
                    "@status": "live",
                    "@statement": f"Capability {i} works.",
                    "@counterexample": f"Capability {i} fails.",
                }
            }
        )
    (meta / "meta.reqs.json").write_text(
        json.dumps({"metadata.root": {"package": "app", "children": children}}),
        encoding="utf-8",
    )
    return meta


def _many_dangling_requirements_dir(tmp_path: Path, count: int) -> Path:
    meta = tmp_path / "errs"
    meta.mkdir()
    children: list[dict[str, object]] = [
        {
            "object.entity": {
                "name": "Item",
                "children": [
                    {"field.long": {"name": "id"}},
                    {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                ],
            }
        }
    ]
    for i in range(count):
        children.append(
            {
                "requirement.functional": {
                    "name": f"BadReq{i:02d}",
                    "@level": 4,
                    "@status": "live",
                    "@statement": f"Broken {i}.",
                    "@counterexample": f"Broken {i} fails.",
                    "@implementedBy": [f"Missing{i:02d}"],
                }
            }
        )
    (meta / "meta.errs.json").write_text(
        json.dumps({"metadata.root": {"package": "app", "children": children}}),
        encoding="utf-8",
    )
    return meta


def test_verify_advisory_cap_default_limit_and_all(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.chdir(tmp_path)
    meta = _many_unimplemented_requirements_dir(tmp_path, 25)
    # Run with --templates --prompts on an empty prompts dir so only the model checks run cleanly.
    prompts = tmp_path / "prompts"
    prompts.mkdir()

    # Default cap: 20 advisory lines + tail line.
    assert main(["verify", "--templates", "--prompts", str(prompts), str(meta)]) == 0
    err = capsys.readouterr().err
    warn_lines = [l for l in err.splitlines() if "WARN_REQUIREMENT_NOTHING_IMPLEMENTS" in l]
    assert len(warn_lines) == 20
    assert "…and 6 more. Raise the cap with --limit <n>, or --limit all." in err or (
        "…and 5 more. Raise the cap with --limit <n>, or --limit all." in err
    )

    # Explicit --limit 5
    assert main(["verify", "--templates", "--prompts", str(prompts), "--limit", "5", str(meta)]) == 0
    err5 = capsys.readouterr().err
    warn_lines5 = [l for l in err5.splitlines() if "WARN_REQUIREMENT_" in l]
    assert len(warn_lines5) == 5
    assert "Raise the cap with --limit <n>, or --limit all." in err5

    # --limit all shows every advisory line with no truncation tail
    assert main(["verify", "--templates", "--prompts", str(prompts), "--limit", "all", str(meta)]) == 0
    err_all = capsys.readouterr().err
    warn_lines_all = [l for l in err_all.splitlines() if "WARN_REQUIREMENT_NOTHING_IMPLEMENTS" in l]
    assert len(warn_lines_all) == 25
    assert "Raise the cap" not in err_all


def test_verify_limit_never_cuts_errors_and_rejects_bad_values(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.chdir(tmp_path)
    meta = _many_dangling_requirements_dir(tmp_path, 25)
    prompts = tmp_path / "prompts"
    prompts.mkdir()

    assert main(["verify", "--templates", "--prompts", str(prompts), "--limit", "5", str(meta)]) == 1
    err = capsys.readouterr().err
    err_lines = [l for l in err.splitlines() if "ERR_REQUIREMENT_DANGLING_REF" in l]
    assert len(err_lines) == 25

    for bad in ("0", "-3", "10.5", "nope"):
        assert main(["verify", "--templates", "--prompts", str(prompts), "--limit", bad, str(meta)]) == 2
        bad_err = capsys.readouterr().err
        assert "--limit" in bad_err


def test_verify_field_lint_advisory_respects_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.chdir(tmp_path)
    meta = tmp_path / "lint"
    meta.mkdir()
    prompts = tmp_path / "prompts"
    prompts.mkdir()
    entities: list[dict[str, object]] = [
        {
            "object.entity": {
                "name": "Target",
                "children": [
                    {"field.long": {"name": "id"}},
                    {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                ],
            }
        }
    ]
    for i in range(24):
        entities.append(
            {
                "object.entity": {
                    "name": f"Holder{i:02d}",
                    "children": [
                        {"field.long": {"name": "id"}},
                        {"field.long": {"name": "targetId"}},
                        {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                        {
                            "identity.reference": {
                                "name": "targetRef",
                                "@fields": ["missingField"],
                                "@references": "Target",
                            }
                        },
                    ],
                }
            }
        )
    (meta / "meta.lint.json").write_text(
        json.dumps({"metadata.root": {"package": "app", "children": entities}}),
        encoding="utf-8",
    )

    assert main(["verify", "--templates", "--prompts", str(prompts), str(meta)]) == 0
    err = capsys.readouterr().err
    lint_lines = [l for l in err.splitlines() if "WARN_REFERENCE_FIELD_NOT_FOUND" in l]
    assert len(lint_lines) == 20
    assert "…and 4 more. Raise the cap with --limit <n>, or --limit all." in err

    assert main(["verify", "--templates", "--prompts", str(prompts), "--limit", "all", str(meta)]) == 0
    err_all = capsys.readouterr().err
    lint_lines_all = [l for l in err_all.splitlines() if "WARN_REFERENCE_FIELD_NOT_FOUND" in l]
    assert len(lint_lines_all) == 24
    assert "Raise the cap" not in err_all


def test_verify_model_rule_warnings_never_point_to_meta_upgrade(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.chdir(tmp_path)
    meta = tmp_path / "rules_msg"
    meta.mkdir()
    prompts = tmp_path / "prompts"
    prompts.mkdir()
    (meta / "meta.app.yaml").write_text(
        "metadata:\n"
        "  package: app\n"
        "  children:\n"
        "    - object.entity:\n"
        "        name: Account\n"
        "        children:\n"
        "          - field.long: { name: id }\n"
        "          - field.timestamp: { name: createdAt, default: 'now()' }\n"
        "          - field.string:\n"
        "              name: legacyPin\n"
        "              children:\n"
        "                - view.password: {}\n"
        "          - identity.primary: { name: pk, fields: [id] }\n",
        encoding="utf-8",
    )

    assert main(["verify", "--templates", "--prompts", str(prompts), str(meta)]) == 0
    err = capsys.readouterr().err
    assert "WARN_DEFAULT_IS_EXPRESSION" in err
    assert "WARN_CREDENTIAL_BY_VIEW" in err
    assert "meta upgrade" not in err
    assert "in the model file and re-run `metaobjects verify`" in err
