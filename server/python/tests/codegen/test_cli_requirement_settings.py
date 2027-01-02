"""``verify.requirements.levels``, ``levelOne`` and ``answered`` at the command line
(ADR-0057 Amendment 3): ``metaobjects gen`` writes, deletes and touches nothing while the
requirement gate reports an error, and with none of the three set ``gen`` does not ask it.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from metaobjects.cli import main


def _write_model(tmp_path: Path, level: int | None, extra_fields: tuple[str, ...] = ()) -> None:
    def entity(name: str, *fields: str) -> dict[str, Any]:
        return {"object.entity": {"name": name, "children": [
            *({"field.string": {"name": f}} for f in ("id", *fields)),
            {"identity.primary": {"name": "pk", "@fields": ["id"]}},
        ]}}

    requirement = {"requirement.functional": {
        "name": "Shop", "@level": level, "@status": "planned",
        "@statement": "Customers buy from the shop.",
        "@counterexample": "A customer cannot place an order.",
    }}
    (tmp_path / "metaobjects" / "meta.shop.json").write_text(json.dumps({"metadata.root": {
        "package": "acme::shop",
        "children": [
            entity("Order", *extra_fields),
            entity("Customer"),
            *([requirement] if level is not None else []),
        ],
    }}))


def _write_settings(tmp_path: Path, requirements: dict[str, Any] | None) -> None:
    config: dict[str, Any] = {"schema_version": 1, "sources": []}
    if requirements is not None:
        config["verify"] = {"requirements": requirements}
    (tmp_path / ".metaobjects" / "config.json").write_text(json.dumps(config))


def _project(tmp_path: Path, requirements: dict[str, Any] | None, level: int | None) -> Path:
    (tmp_path / "metaobjects").mkdir()
    (tmp_path / ".metaobjects").mkdir()
    _write_settings(tmp_path, requirements)
    _write_model(tmp_path, level)
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text("metadata: metaobjects\ntargets:\n  main:\n    outDir: gen\n    generators: [names]\n")
    return cfg


def _snapshot(directory: Path) -> dict[str, tuple[int, bytes]]:
    return {
        str(p): (p.stat().st_mtime_ns, p.read_bytes())
        for p in sorted(directory.rglob("*")) if p.is_file()
    }


def test_a_broken_rule_stops_gen_and_every_file_stays_as_it_was(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    cfg = _project(tmp_path, {"levels": "required"}, 1)
    assert main(["gen", "--config", str(cfg)]) == 0

    _write_model(tmp_path, 2, ("reference",))
    before = _snapshot(tmp_path)
    for extra in ([], ["--entities", "Customer"], ["--force"]):
        capsys.readouterr()
        assert main(["gen", "--config", str(cfg), *extra]) == 1
        err = capsys.readouterr().err
        assert "  ERR_REQUIREMENT_NO_LEVEL_ONE [Shop]: is level 2 and has no parent." in err
        assert "metaobjects gen — requirements: 1 error(s), no file was written." in err
        assert _snapshot(tmp_path) == before

    # Nothing is stuck: the repaired model generates, the changed entity included.
    _write_model(tmp_path, 1, ("reference",))
    assert main(["gen", "--config", str(cfg)]) == 0
    assert _snapshot(tmp_path) != before


def test_a_model_with_nothing_to_render_is_refused_too(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    cfg = _project(tmp_path, {"levelOne": 1}, 1)
    assert main(["gen", "--config", str(cfg)]) == 0
    _write_settings(tmp_path, {"levelOne": 0})
    capsys.readouterr()
    assert main(["gen", "--config", str(cfg)]) == 1
    assert "ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE" in capsys.readouterr().err


@pytest.mark.parametrize("requirements", [None, {"levels": "optional"}, {"answered": []}])
def test_with_no_setting_on_the_same_model_generates(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], requirements: dict[str, Any] | None
) -> None:
    cfg = _project(tmp_path, requirements, 2)
    assert main(["gen", "--config", str(cfg)]) == 0
    assert "ERR_REQUIREMENT" not in capsys.readouterr().err


def test_a_required_test_result_does_not_stop_gen(tmp_path: Path) -> None:
    cfg = _project(tmp_path, {"levels": "required", "verified": "required"}, 1)
    assert main(["gen", "--config", str(cfg)]) == 0


def test_a_listed_package_fails_both_commands_when_no_requirement_loaded_at_all(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    cfg = _project(tmp_path, None, None)
    assert main(["gen", "--config", str(cfg)]) == 0
    assert main(["verify", "--codegen", "--config", str(cfg)]) == 0
    _write_settings(tmp_path, {"answered": ["acme::defaults"]})
    for command in (["gen"], ["verify", "--codegen"]):
        capsys.readouterr()
        assert main([*command, "--config", str(cfg)]) == 1
        err = capsys.readouterr().err
        assert "  ERR_REQUIREMENT_UNANSWERED: verify.requirements.answered lists package 'acme::defaults'" in err


@pytest.mark.parametrize(("key", "value"), [("levels", "yes"), ("levelOne", -1), ("answered", [""])])
def test_a_wrong_value_stops_both_commands_and_names_the_key(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], key: str, value: object
) -> None:
    cfg = _project(tmp_path, {key: value}, 1)
    for command in (["gen"], ["verify", "--codegen"]):
        capsys.readouterr()
        assert main([*command, "--config", str(cfg)]) != 0
        assert f"verify.requirements.{key}" in capsys.readouterr().err
