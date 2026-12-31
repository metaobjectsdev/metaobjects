"""ADR-0074 — cross-port API contract conformance for @appendOnly entities.

Drives ``fixtures/api-contract-conformance/append-only/`` against the GENERATED
FastAPI routers (AuditEntry, InheritedEntry, Note) with in-memory repositories.
"""
from __future__ import annotations

import importlib.util
import json
import re
import shutil
import sys
import tempfile
import uuid
from pathlib import Path
from typing import Any

import pytest
import yaml
from fastapi import FastAPI
from fastapi.testclient import TestClient

from metaobjects import MetaDataLoader
from metaobjects.codegen.generators.entity_model import render_entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import render_filter_allowlist
from metaobjects.codegen.generators.router_generator import render_router
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.shared.base_types import TYPE_OBJECT
from . import api_contract_assertions
from .corpus_config import attach_corpus_wire
from tests.proof import prove_scenario


def _find_corpus_root(start: Path | None = None) -> Path:
    cur = (start or Path.cwd()).resolve()
    while cur != cur.parent:
        candidate = cur / "fixtures" / "api-contract-conformance" / "append-only"
        if candidate.is_dir():
            return candidate
        cur = cur.parent
    raise RuntimeError("Could not find fixtures/api-contract-conformance/append-only")


def _snake(name: str) -> str:
    return re.sub(r"(?<!^)(?=[A-Z])", "_", name).lower()


class _InMemoryRepo:
    def __init__(self, *, mutable: bool) -> None:
        self._mutable = mutable
        self._rows: list[dict[str, Any]] = []
        self._next_id = 1

    def reset(self, rows: list[dict[str, Any]]) -> None:
        self._rows = [dict(r) for r in rows]
        self._next_id = max((int(r["id"]) for r in self._rows), default=0) + 1

    def list(self, limit: int, offset: int, sort: Any, filters: list[Any]) -> list[dict[str, Any]]:
        ordered = sorted(self._rows, key=lambda r: int(r["id"]))
        return ordered[offset : offset + limit]

    def count(self, filters: list[Any]) -> int:
        return len(self._rows)

    def find_by_id(self, id: int) -> dict[str, Any] | None:
        return next((dict(r) for r in self._rows if int(r["id"]) == int(id)), None)

    def create(self, dto: dict[str, Any]) -> dict[str, Any]:
        row = {"id": self._next_id, **dto}
        self._next_id += 1
        self._rows.append(row)
        return dict(row)

    def update(self, id: int, dto: dict[str, Any]) -> dict[str, Any] | None:
        if not self._mutable:
            raise AssertionError("append-only repo should never receive update()")
        for i, r in enumerate(self._rows):
            if int(r["id"]) == int(id):
                updated = {**r, **dto, "id": r["id"]}
                self._rows[i] = updated
                return dict(updated)
        return None

    def delete(self, id: int) -> bool:
        if not self._mutable:
            raise AssertionError("append-only repo should never receive delete()")
        for i, r in enumerate(self._rows):
            if int(r["id"]) == int(id):
                del self._rows[i]
                return True
        return False


def _build_app(corpus_root: Path) -> tuple[FastAPI, dict[str, _InMemoryRepo]]:
    tmp_meta = Path(tempfile.mkdtemp(prefix="apic-ao-meta-"))
    shutil.copy(corpus_root / "meta.json", tmp_meta / "meta.json")
    loaded = MetaDataLoader.from_directory(str(tmp_meta), strict=True)
    attach_corpus_wire(loaded.root, corpus_root / "meta.json")
    assert not loaded.errors

    entities = {
        c.name: c
        for c in loaded.root.children()
        if c.type == TYPE_OBJECT and isinstance(c, MetaObject)
    }

    pkg_name = f"genao_{uuid.uuid4().hex[:8]}"
    tmp = Path(tempfile.mkdtemp(prefix="apic-ao-gen-"))
    pkg_dir = tmp / pkg_name
    pkg_dir.mkdir()
    (pkg_dir / "__init__.py").write_text("")

    for name in ("BaseLog", "AuditEntry", "InheritedEntry", "Note"):
        entity = entities[name]
        snake = _snake(name)
        (pkg_dir / f"{name}.py").write_text(render_entity_model(entity))
        if name == "BaseLog":
            continue
        (pkg_dir / f"{snake}_filter_allowlist.py").write_text(render_filter_allowlist(entity))
        router_src = render_router(entity)
        assert router_src is not None
        (pkg_dir / f"{snake}_router.py").write_text(router_src)

    sys.path.insert(0, str(tmp))
    pkg_spec = importlib.util.spec_from_file_location(pkg_name, pkg_dir / "__init__.py")
    assert pkg_spec is not None and pkg_spec.loader is not None
    pkg_mod = importlib.util.module_from_spec(pkg_spec)
    sys.modules[pkg_name] = pkg_mod
    pkg_spec.loader.exec_module(pkg_mod)

    app = FastAPI()
    repos: dict[str, _InMemoryRepo] = {}
    table_by_entity = {
        "AuditEntry": ("audit_entries", False),
        "InheritedEntry": ("inherited_entries", False),
        "Note": ("notes", True),
    }
    for name, (table_key, mutable) in table_by_entity.items():
        snake = _snake(name)
        mod = importlib.import_module(f"{pkg_name}.{snake}_router")
        repo = _InMemoryRepo(mutable=mutable)
        repos[table_key] = repo
        app.include_router(mod.router)
        app.dependency_overrides[mod.get_repository] = lambda r=repo: r
    return app, repos


_CORPUS = _find_corpus_root()
_SEED: dict[str, list[dict[str, Any]]] = json.loads((_CORPUS / "seed.json").read_text())
_SCENARIOS = [
    (raw["name"], raw)
    for raw in (yaml.safe_load(p.read_text()) for p in sorted((_CORPUS / "scenarios").glob("*.yaml")))
]
_APP, _REPOS = _build_app(_CORPUS)
_CLIENT = TestClient(_APP)


@pytest.mark.parametrize("scenario_name,scenario", _SCENARIOS, ids=[n for n, _ in _SCENARIOS])
def test_append_only_scenario(scenario_name: str, scenario: dict[str, Any]) -> None:
    setup = scenario.get("setup") or {}
    for table_key, repo in _REPOS.items():
        repo.reset([] if setup.get("truncate") else _SEED.get(table_key, []))
    for req in scenario.get("requests", []):
        method = str(req["method"]).upper()
        path = str(req["path"])
        body = req.get("body")
        expect = req["expect"]
        kwargs: dict[str, Any] = {"json": body} if body is not None else {}
        response = _CLIENT.request(method, path, **kwargs)
        parsed = None if not response.text else api_contract_assertions.parse_body(response.text)
        api_contract_assertions.assert_response(
            scenario_name=scenario_name,
            request_id=str(req.get("id", "?")),
            expect_status=int(expect["status"]),
            expect_body=expect.get("body"),
            status=response.status_code,
            body=parsed,
        )
    prove_scenario(scenario_name, _CORPUS / "scenarios")
