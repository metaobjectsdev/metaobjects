"""ADR-0078: a user who asks ``metaobjects`` for a feature that only another language has is told so.

This asks the tool for every entry of its message file and checks that the answer names the
feature, the language and its row of the public page.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from metaobjects.cli import main
from tests.codegen.config_helpers import as_config
from tests.proof import prove_case

TEXTS = json.loads(
    (Path(__file__).parents[1] / "src/metaobjects/port_gaps.json").read_text(encoding="utf-8")
)

#: What a project writes to ask for each setting.
_SETTINGS: dict[str, dict[str, object]] = {
    "timers.generate": {"timers": {"generate": True}},
    "tenancy": {"tenancy": {"tenant": "shop::Item"}, "verify": {"tenancy": {"globalKeys": []}}},
    "api.rowCheck": {"api": {"guard": "required", "rowCheck": "on"}},
}
_TABLE: dict[str, object] = {"source.rdb": {"@table": "items"}}


def _item(name: str = "Item", source: dict[str, object] = _TABLE) -> dict[str, object]:
    return {"object.entity": {"name": name, "children": [
        source,
        {"field.long": {"name": "id"}},
        {"identity.primary": {"name": "pk", "@fields": ["id"]}},
    ]}}


def _callable(name: str, kind: str) -> dict[str, object]:
    return {"object.projection": {"name": name, "children": [
        {"source.rdb": {"@kind": kind}},
        {"field.long": {"name": "total"}},
    ]}}


#: A model that asks for each feature a word of the model asks for, by its row of the page.
_WORDS = {
    "callable-sources": [_callable("Totals", "storedProc"), _callable("Sums", "tableFunction")],
}


class Project:
    def __init__(self, root: Path, capsys: pytest.CaptureFixture[str]) -> None:
        self.root = root
        self._capsys = capsys

    def run(self, *argv: str) -> tuple[int, str]:
        self._capsys.readouterr()
        try:
            code = main(list(argv))
        except SystemExit as exit_:
            code = int(exit_.code or 0)
        return code, self._capsys.readouterr().err

    def gen(
        self, *generators: str, settings: dict[str, object] | None = None,
        objects: list[dict[str, object]] | None = None,
    ) -> tuple[int, str]:
        for folder in (".metaobjects", "metaobjects"):
            (self.root / folder).mkdir(exist_ok=True)
        (self.root / ".metaobjects/config.json").write_text(
            json.dumps({"schema_version": 1, **(settings or {})}))
        meta = self.root / "metaobjects"
        (meta / "meta.shop.json").write_text(json.dumps(
            {"metadata.root": {"package": "shop", "children": [_item(), *(objects or [])]}}))
        return self.run(*as_config(
            ["gen", "--generators", ",".join(generators), str(meta), "--out", str(self.root / "out")]))


@pytest.fixture
def project(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> Project:
    monkeypatch.chdir(tmp_path)
    return Project(tmp_path, capsys)


def test_every_feature_another_language_has_gets_a_clear_answer(project: Project) -> None:
    rows: set[str] = set()

    def clear(asked: str, answer: str) -> str:
        assert asked in answer
        assert re.search(r"available in Python[.:]", answer), answer
        found = re.findall(r"/docs/features/language-differences\.md#([a-z0-9-]+)", answer)
        assert len(found) == 1, answer
        row = str(found[0])
        rows.add(row)
        return row

    assert TEXTS["generators"] and TEXTS["commands"]
    for name in TEXTS["generators"]:
        for code, err in (project.gen(name), project.run("eject", name)):
            assert code != 0
            clear(f'"{name}"', err)
    for name in TEXTS["commands"]:
        code, err = project.run(name)
        assert code == 2
        clear(f'"{name}"', err)
    for name in TEXTS["settings"]:
        code, err = project.gen("entity", settings=_SETTINGS[name])
        assert code == 0
        clear(f'"{name}"', err)
    for name in TEXTS["stops"]:
        code, err = project.gen("entity", "filter-allowlist", "routes", settings=_SETTINGS[name])
        assert code != 0
        clear(f'"{name}"', err)
        assert "Stopped: router-generator." in err
    asked = set()
    for row, objects in _WORDS.items():
        code, err = project.gen("entity", objects=objects)
        assert code == 0, err
        asked.add(clear("Totals and 1 more uses a feature", err))
        assert asked == {row}
    assert len(asked) == len(TEXTS["words"]), "a new word needs a model in _WORDS"
    for row in rows:
        prove_case(f"asks/{row}")


def test_a_misspelled_name_keeps_the_plain_answer(project: Project) -> None:
    assert "unknown generator 'entitty'" in project.gen("entitty")[1]
    assert "invalid choice: 'migrat'" in project.run("migrat")[1]


def test_a_setting_that_is_off_and_a_plain_model_say_nothing(project: Project) -> None:
    code, err = project.gen("entity", settings={"timers": {"generate": False}})
    assert (code, err) == (0, "")
