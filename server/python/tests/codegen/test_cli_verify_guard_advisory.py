"""``metaobjects verify`` — the ``WARN_ROUTES_UNGUARDED`` advisory (ADR-0066 Amendment 1).

When a target wires ``routes`` or ``service-routes`` and ``.metaobjects/config.json`` omits
``api.guard``, ``metaobjects verify`` prints ``WARN_ROUTES_UNGUARDED`` to stderr without failing
the build. Explicit ``api.guard: "open"`` or ``"required"`` is silent, and a target with no
routes generator is silent.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from metaobjects.cli import WARN_ROUTES_UNGUARDED, main
from tests.codegen.config_helpers import as_config


def _project(tmp_path: Path, api: dict[str, object] | None, *, with_operation: bool = False) -> str:
    project = tmp_path / "proj"
    (project / ".metaobjects").mkdir(parents=True)
    cfg: dict[str, object] = {"schema_version": 1}
    if api is not None:
        cfg["api"] = api
    (project / ".metaobjects" / "config.json").write_text(json.dumps(cfg))
    children: list[dict[str, object]] = [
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
    ]
    if with_operation:
        children.append({
            "object.value": {
                "name": "ItemCount",
                "children": [{"field.long": {"name": "count"}}],
            }
        })
        children.append({
            "api.operational": {
                "name": "Items",
                "children": [
                    {"operation.query": {"name": "itemCount", "@outputRef": "ItemCount", "@public": True}},
                ],
            }
        })
    doc = {"metadata.root": {"package": "app", "children": children}}
    meta = project / "metaobjects"
    meta.mkdir()
    (meta / "meta.app.json").write_text(json.dumps(doc))
    return str(meta)


def _gen_and_verify(tmp_path: Path, meta_dir: str, generators: str) -> int:
    out = tmp_path / "out"
    assert main(as_config(["gen", "--generators", generators, meta_dir, "--out", str(out)])) == 0
    return main(as_config(["verify", "--codegen", "--generators", generators, meta_dir, "--out", str(out)]))


def test_advises_when_routes_wired_and_api_guard_is_absent(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert _gen_and_verify(tmp_path, _project(tmp_path, None), "entity,filter-allowlist,routes") == 0
    assert WARN_ROUTES_UNGUARDED in capsys.readouterr().err


def test_advises_when_service_routes_wired_and_api_guard_is_absent(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta = _project(tmp_path, None, with_operation=True)
    assert _gen_and_verify(tmp_path, meta, "entity,service,service-routes") == 0
    assert WARN_ROUTES_UNGUARDED in capsys.readouterr().err


def test_silent_when_api_guard_is_explicitly_open(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta = _project(tmp_path, {"guard": "open"})
    assert _gen_and_verify(tmp_path, meta, "entity,filter-allowlist,routes") == 0
    assert WARN_ROUTES_UNGUARDED not in capsys.readouterr().err


def test_silent_when_api_guard_is_required(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta = _project(tmp_path, {"guard": "required"})
    assert _gen_and_verify(tmp_path, meta, "entity,filter-allowlist,service,routes") == 0
    assert WARN_ROUTES_UNGUARDED not in capsys.readouterr().err


def test_silent_when_no_routes_generator_is_wired(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert _gen_and_verify(tmp_path, _project(tmp_path, None), "entity,filter-allowlist,names") == 0
    assert WARN_ROUTES_UNGUARDED not in capsys.readouterr().err
