"""ADR-0072 section 6: this port refuses to generate data access when the project sets `tenancy`,
ADR-0074 when it lists `appendOnly` objects, and ADR-0073 when `api.rowCheck` is on."""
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
    assert "`tenancy` is set in .metaobjects/config.json" in err
    assert not list((tmp_path / "out").rglob("*.py"))


@pytest.mark.parametrize("generator", ["routes", "service"])
def test_refuses_a_data_access_generator_when_an_object_is_append_only(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], generator: str
) -> None:
    assert _gen(tmp_path, f"entity,filter-allowlist,{generator}", {"appendOnly": ["app::Item"]}) != 0
    assert "`appendOnly` lists objects in .metaobjects/config.json" in capsys.readouterr().err
    assert not list((tmp_path / "out").rglob("*.py"))


def test_an_empty_append_only_list_refuses_nothing(tmp_path: Path) -> None:
    assert _gen(tmp_path, "entity,filter-allowlist,routes", {"appendOnly": []}) == 0


@pytest.mark.parametrize("generator", ["routes", "service", "service-routes", "report-export", "trace-helper"])
def test_refuses_a_data_access_generator_when_the_row_check_is_on(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], generator: str
) -> None:
    settings: dict[str, object] = {"api": {"guard": "required", "rowCheck": "on"}}
    assert _gen(tmp_path, f"entity,filter-allowlist,{generator}", settings) != 0
    err = capsys.readouterr().err
    assert "`api.rowCheck` is on in .metaobjects/config.json" in err
    assert not list((tmp_path / "out").rglob("*.py"))


def test_a_row_check_that_is_off_refuses_nothing(tmp_path: Path) -> None:
    settings: dict[str, object] = {"api": {"guard": "open", "rowCheck": "off"}}
    assert _gen(tmp_path, "entity,filter-allowlist,routes", settings) == 0


def test_the_models_still_generate_when_the_row_check_is_on(tmp_path: Path) -> None:
    assert _gen(tmp_path, "entity", {"api": {"guard": "required", "rowCheck": "on"}}) == 0


def test_still_generates_the_models(tmp_path: Path) -> None:
    assert _gen(tmp_path, "entity") == 0
    assert list((tmp_path / "out").rglob("*.py"))
