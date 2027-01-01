"""ADR-0072 section 6: this port refuses to generate data access when the project sets `tenancy`,
and ADR-0073 when `api.rowCheck` is on. Also verifies the removed `appendOnly` config key is
refused naming `@appendOnly` (ADR-0074)."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from metaobjects.cli import main
from tests.codegen.config_helpers import as_config

_MODEL = {
    "metadata.root": {
        "package": "app",
        "children": [
            {
                "object.entity": {
                    "name": "Item",
                    "children": [
                        {"source.rdb": {"@table": "items"}},
                        {"field.long": {"name": "id"}},
                        {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                    ],
                }
            }
        ],
    }
}


_TENANCY: dict[str, object] = {
    "tenancy": {"tenant": "app::Item"},
    "verify": {"tenancy": {"globalKeys": []}},
}


def _gen(tmp_path: Path, generators: str, settings: dict[str, object] = _TENANCY) -> int:
    project = tmp_path / "proj"
    (project / ".metaobjects").mkdir(parents=True)
    config = {"schema_version": 1, **settings}
    (project / ".metaobjects" / "config.json").write_text(json.dumps(config))
    meta = project / "metaobjects"
    meta.mkdir()
    (meta / "meta.app.json").write_text(json.dumps(_MODEL))
    return main(as_config(["gen", "--generators", generators, str(meta), "--out", str(tmp_path / "out")]))


@pytest.mark.parametrize("generator", ["routes", "service", "service-routes", "report-export", "trace-helper"])
def test_refuses_a_data_access_generator_and_writes_nothing(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], generator: str
) -> None:
    assert _gen(tmp_path, f"entity,filter-allowlist,{generator}") != 0
    err = capsys.readouterr().err
    assert 'the setting "tenancy" in .metaobjects/config.json is not available in Python' in err
    assert not list((tmp_path / "out").rglob("*.py"))


@pytest.mark.parametrize("value", [["app::Item"], []])
def test_refuses_removed_append_only_config_key_naming_the_word(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], value: list[str]
) -> None:
    assert _gen(tmp_path, "entity,filter-allowlist,routes", {"appendOnly": value}) != 0
    err = capsys.readouterr().err
    assert "@appendOnly" in err
    assert not list((tmp_path / "out").rglob("*.py"))


@pytest.mark.parametrize("generator", ["routes", "service", "service-routes", "report-export", "trace-helper"])
def test_refuses_a_data_access_generator_when_the_row_check_is_on(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], generator: str
) -> None:
    settings: dict[str, object] = {"api": {"guard": "required", "rowCheck": "on"}}
    assert _gen(tmp_path, f"entity,filter-allowlist,{generator}", settings) != 0
    err = capsys.readouterr().err
    assert 'the setting "api.rowCheck" in .metaobjects/config.json is not available in Python' in err
    assert not list((tmp_path / "out").rglob("*.py"))


def test_a_row_check_that_is_off_refuses_nothing(tmp_path: Path) -> None:
    settings: dict[str, object] = {"api": {"guard": "open", "rowCheck": "off"}}
    assert _gen(tmp_path, "entity,filter-allowlist,routes", settings) == 0


def test_the_models_still_generate_when_the_row_check_is_on(tmp_path: Path) -> None:
    assert _gen(tmp_path, "entity", {"api": {"guard": "required", "rowCheck": "on"}}) == 0


def test_still_generates_the_models(tmp_path: Path) -> None:
    assert _gen(tmp_path, "entity") == 0
    assert list((tmp_path / "out").rglob("*.py"))
