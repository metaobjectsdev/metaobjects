"""Codegen and ObjectManager tests for opt-in ``timers.generate``.

Proves:
1. Absent or ``false`` leaves generated routes and services byte-identical.
2. ``timers.generate: true`` instruments generated FastAPI routers (CRUD, M:N, TPH, reports),
   declared-operation services, and ``ObjectManagerDb`` (SQLite).
3. A call passing through both a generated route/service and ``ObjectManagerDb`` is timed
   once at the outermost layer, never once in each layer.
"""
from __future__ import annotations

import importlib
import json
import sqlite3
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import filter_allowlist_generator
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.codegen.generators.service_generator import service_generator
from metaobjects.codegen.generators.service_routes_generator import service_routes_generator
from metaobjects.codegen.runner import run_gen
from metaobjects.loader.meta_data_loader import MetaDataLoader
from metaobjects.loader.sources import FileSource, InMemoryStringSource, MetaDataFormat
from metaobjects.runtime.drivers import SqliteDriver
from metaobjects.runtime.object_manager_db import ObjectManagerDb
from metaobjects.timers import get_timer_snapshot, open_layer, timed
from metaobjects.timers_settings import DEFAULT_TIMERS_SETTINGS, TimersSettings

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURES = REPO_ROOT / "fixtures"


def _row_for(name: str, kind: str) -> Any:
    for r in get_timer_snapshot():
        if r.name == name and r.kind == kind:
            return r
    return None


def _generate_tree(
    tmp_path: Path, label: str, files: list[Path], timers_value: object
) -> dict[str, bytes]:
    project = tmp_path / label
    project.mkdir(parents=True, exist_ok=True)
    if timers_value is not None:
        cfg_dir = project / ".metaobjects"
        cfg_dir.mkdir(parents=True, exist_ok=True)
        cfg: dict[str, object] = {"schema_version": 1}
        if timers_value != "absent":
            cfg["timers"] = timers_value
        (cfg_dir / "config.json").write_text(json.dumps(cfg), encoding="utf-8")

    loaded = MetaDataLoader(strict=True).load([FileSource(f) for f in files])
    assert not loaded.errors, [str(e) for e in loaded.errors]
    if timers_value not in (None, "absent"):
        from metaobjects.wire import attach_wire

        attach_wire(loaded.root, project)

    out_dir = project / "out"
    run_gen(
        GenConfig(out_dir=str(out_dir)),
        loaded.root,
        generators=[
            entity_model(),
            filter_allowlist_generator(),
            router_generator(),
            service_generator(),
            service_routes_generator(),
        ],
    )
    return {
        p.relative_to(out_dir).as_posix(): p.read_bytes()
        for p in sorted(out_dir.rglob("*.py"))
    }


def test_off_is_byte_identical_across_entities_tph_m2m_reports_and_operations(
    tmp_path: Path,
) -> None:
    fitness = [FIXTURES / "persistence-conformance" / "canonical" / "meta.fitness.json"]
    operations = [FIXTURES / "api-contract-conformance" / "operations" / "meta.json"]

    for corpus_name, files in (("fitness", fitness), ("operations", operations)):
        baseline = _generate_tree(tmp_path, f"{corpus_name}_none", files, None)
        absent = _generate_tree(tmp_path, f"{corpus_name}_absent", files, "absent")
        empty = _generate_tree(tmp_path, f"{corpus_name}_empty", files, {})
        explicit_false = _generate_tree(
            tmp_path, f"{corpus_name}_false", files, {"generate": False}
        )
        enabled = _generate_tree(tmp_path, f"{corpus_name}_true", files, {"generate": True})

        assert baseline == absent
        assert baseline == empty
        assert baseline == explicit_false
        assert enabled != baseline
        assert any(b"open_layer" in data for data in enabled.values())
        assert all(b"open_layer" not in data for data in baseline.values())


def _load_inline_model(entity_name: str, *, timers_on: bool) -> Any:
    doc = {
        "metadata.root": {
            "package": "acme::timertest",
            "children": [
                {
                    "object.entity": {
                        "name": entity_name,
                        "children": [
                            {"source.rdb": {"@table": "widgets"}},
                            {"field.long": {"name": "id"}},
                            {"field.string": {"name": "title", "@required": True}},
                            {"identity.primary": {"@fields": "id"}},
                        ],
                    }
                }
            ],
        }
    }
    loaded = MetaDataLoader(strict=True).load(
        [InMemoryStringSource(json.dumps(doc), "meta.widgets.json", MetaDataFormat.JSON)]
    )
    assert not loaded.errors
    loaded.root.timers = TimersSettings(generate=True) if timers_on else DEFAULT_TIMERS_SETTINGS  # type: ignore[attr-defined]
    return loaded.root


def test_object_manager_db_silent_when_off_and_timed_once_when_on() -> None:
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE widgets (id INTEGER PRIMARY KEY, title TEXT NOT NULL)")
    driver = SqliteDriver(conn)

    # Off: zero timer rows recorded
    root_off = _load_inline_model("WidgetOff", timers_on=False)
    om_off = ObjectManagerDb(root_off, driver)
    om_off.create("WidgetOff", {"id": 1, "title": "alpha"})
    om_off.find_by_id("WidgetOff", 1)
    om_off.find_many("WidgetOff")
    assert _row_for("acme::timertest::WidgetOff", "create") is None
    assert _row_for("acme::timertest::WidgetOff", "get") is None
    assert _row_for("acme::timertest::WidgetOff", "list") is None

    # On: each operation timed once, nested find_by_id -> find_many does NOT double-time
    root_on = _load_inline_model("WidgetOn", timers_on=True)
    om_on = ObjectManagerDb(root_on, driver)
    fqn = "acme::timertest::WidgetOn"

    om_on.create("WidgetOn", {"id": 2, "title": "beta"})
    om_on.find_by_id("WidgetOn", 2)  # internally calls find_many; must NOT increment list
    om_on.find_many("WidgetOn")
    om_on.count("WidgetOn")
    om_on.update("WidgetOn", 2, {"title": "beta2"})
    om_on.update_many("WidgetOn", {"id": 2}, {"title": "beta3"})
    om_on.delete("WidgetOn", 2)

    # Failing call (unknown field in update) counts failure and propagates unchanged
    with pytest.raises(ValueError, match="no field 'missing'"):
        om_on.update("WidgetOn", 2, {"missing": "x"})

    # Unknown entity name raises KeyError and NEVER writes user data to the timer registry
    with pytest.raises(KeyError):
        om_on.find_many("UserSuppliedGarbage")
    assert all("UserSuppliedGarbage" not in r.name for r in get_timer_snapshot())

    assert _row_for(fqn, "create").calls == 1
    assert _row_for(fqn, "get").calls == 1
    assert _row_for(fqn, "list").calls == 1  # NOT 2 (find_by_id did not double-time)
    assert _row_for(fqn, "count").calls == 1
    assert _row_for(fqn, "update").calls == 2
    assert _row_for(fqn, "update").failed == 1
    assert _row_for(fqn, "updateMany").calls == 1
    assert _row_for(fqn, "delete").calls == 1

    # Single-layer deduplication: outer timed() or open_layer() suppresses OMDB timing
    timed("acme::outer::Caller", "step", lambda: om_on.find_many("WidgetOn"))
    with open_layer("acme::outer::Route", "list"):
        om_on.find_many("WidgetOn")
    assert _row_for("acme::outer::Caller", "step").calls == 1
    assert _row_for("acme::outer::Route", "list").calls == 1
    assert _row_for(fqn, "list").calls == 1  # still 1, not 3
    conn.close()


def test_object_manager_db_relate_m2m_times_once() -> None:
    doc = {
        "metadata.root": {
            "package": "acme::m2mtimer",
            "children": [
                {
                    "object.entity": {
                        "name": "Author",
                        "children": [
                            {"source.rdb": {"@table": "authors"}},
                            {"field.long": {"name": "id"}},
                            {"identity.primary": {"@fields": "id"}},
                            {
                                "relationship.association": {
                                    "name": "tags",
                                    "@cardinality": "many",
                                    "@objectRef": "Tag",
                                    "@through": "AuthorTag",
                                }
                            },
                        ],
                    }
                },
                {
                    "object.entity": {
                        "name": "Tag",
                        "children": [
                            {"source.rdb": {"@table": "tags"}},
                            {"field.long": {"name": "id"}},
                            {"field.string": {"name": "label"}},
                            {"identity.primary": {"@fields": "id"}},
                        ],
                    }
                },
                {
                    "object.entity": {
                        "name": "AuthorTag",
                        "children": [
                            {"source.rdb": {"@table": "author_tags"}},
                            {"field.long": {"name": "authorId"}},
                            {"field.long": {"name": "tagId"}},
                            {"identity.primary": {"@fields": ["authorId", "tagId"]}},
                            {"identity.reference": {"name": "author", "@fields": "authorId", "@references": "Author"}},
                            {"identity.reference": {"name": "tag", "@fields": "tagId", "@references": "Tag"}},
                        ],
                    }
                },
            ],
        }
    }
    loaded = MetaDataLoader(strict=True).load(
        [InMemoryStringSource(json.dumps(doc), "meta.m2m.json", MetaDataFormat.JSON)]
    )
    assert not loaded.errors, [str(e) for e in loaded.errors]
    loaded.root.timers = TimersSettings(generate=True)  # type: ignore[attr-defined]
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE authors (id INTEGER PRIMARY KEY)")
    conn.execute("CREATE TABLE tags (id INTEGER PRIMARY KEY, label TEXT)")
    conn.execute("CREATE TABLE author_tags (author_id INTEGER, tag_id INTEGER)")
    conn.execute("INSERT INTO authors VALUES (1)")
    conn.execute("INSERT INTO tags VALUES (10, 'py')")
    conn.execute("INSERT INTO author_tags VALUES (1, 10)")
    om = ObjectManagerDb(loaded.root, SqliteDriver(conn))

    related = om.relate("Author", {"id": 1}, "tags")
    assert related == [{"id": 10, "label": "py"}]
    assert _row_for("acme::m2mtimer::Author", "tags").calls == 1
    # Inner find_many on Tag must NOT be double-timed
    assert _row_for("acme::m2mtimer::Tag", "list") is None
    conn.close()


def test_generated_router_times_once_over_object_manager_db_and_counts_errors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = _load_inline_model("ParcelRoute", timers_on=True)
    pkg_dir = tmp_path / "gen_route_pkg"
    run_gen(
        GenConfig(out_dir=str(pkg_dir)),
        root,
        generators=[entity_model(), filter_allowlist_generator(), router_generator()],
    )
    monkeypatch.syspath_prepend(str(tmp_path))
    mod = importlib.import_module("gen_route_pkg.parcel_route_router")

    conn = sqlite3.connect(":memory:", check_same_thread=False)
    conn.execute("CREATE TABLE widgets (id INTEGER PRIMARY KEY, title TEXT NOT NULL)")
    om = ObjectManagerDb(root, SqliteDriver(conn))

    class Repo:
        def list(self, limit: int, offset: int, sort: Any, filters: Any) -> list[Any]:
            return om.find_many("ParcelRoute", limit=limit, offset=offset)

        def count(self, filters: Any) -> int:
            return om.count("ParcelRoute")

        def find_by_id(self, id: int) -> Any | None:
            if id == 999:
                raise RuntimeError("db exploded")
            return om.find_by_id("ParcelRoute", id)

        def create(self, dto: Any) -> Any:
            return om.create("ParcelRoute", dto)

        def update(self, id: int, dto: Any) -> Any | None:
            return om.update("ParcelRoute", id, dto)

        def delete(self, id: int) -> bool:
            return om.delete("ParcelRoute", id)

    app = FastAPI()
    app.include_router(mod.router)
    app.dependency_overrides[mod.get_repository] = lambda: Repo()
    client = TestClient(app, raise_server_exceptions=False)

    fqn = "acme::timertest::ParcelRoute"
    assert client.post("/api/parcel_routes", json={"id": 1, "title": "box"}).status_code == 201
    assert client.get("/api/parcel_routes").status_code == 200
    assert client.get("/api/parcel_routes/1").status_code == 200
    assert client.patch("/api/parcel_routes/1", json={"title": "box2"}).status_code == 200
    assert client.delete("/api/parcel_routes/1").status_code == 204
    assert client.get("/api/parcel_routes/999").status_code == 500

    # Each call timed ONCE (route won; inner ObjectManagerDb did NOT double-count)
    assert _row_for(fqn, "create").calls == 1
    assert _row_for(fqn, "list").calls == 1
    assert _row_for(fqn, "get").calls == 2
    assert _row_for(fqn, "get").failed == 1
    assert _row_for(fqn, "update").calls == 1
    assert _row_for(fqn, "delete").calls == 1
    conn.close()
    for name in list(sys.modules):
        if name == "gen_route_pkg" or name.startswith("gen_route_pkg."):
            sys.modules.pop(name, None)


def test_generated_service_times_operations_and_ignores_4xx_refusals(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    doc = {
        "metadata.root": {
            "package": "acme::svc",
            "children": [
                {
                    "object.value": {
                        "name": "PingOut",
                        "children": [{"field.string": {"name": "reply", "@required": True}}],
                    }
                },
                {
                    "api.operational": {
                        "name": "Health",
                        "children": [
                            {
                                "operation.query": {
                                    "name": "ping",
                                    "@outputRef": "PingOut",
                                    "@permission": "health.ping",
                                }
                            }
                        ],
                    }
                },
            ],
        }
    }
    loaded = MetaDataLoader(strict=True).load(
        [InMemoryStringSource(json.dumps(doc), "meta.svc.json", MetaDataFormat.JSON)]
    )
    assert not loaded.errors
    loaded.root.timers = TimersSettings(generate=True)  # type: ignore[attr-defined]

    pkg_dir = tmp_path / "gen_svc_pkg"
    run_gen(
        GenConfig(out_dir=str(pkg_dir)),
        loaded.root,
        generators=[entity_model(), service_generator()],
    )
    monkeypatch.syspath_prepend(str(tmp_path))
    svc_mod = importlib.import_module("gen_svc_pkg.svc_service")
    out_mod = importlib.import_module("gen_svc_pkg.PingOut")
    from metaobjects.codegen.runtime.service_runtime import ServiceRefusal

    class Bodies:
        def __init__(self) -> None:
            self.explode = False

        def ping(self, ctx: Any) -> Any:
            if self.explode:
                raise RuntimeError("boom")
            return out_mod.PingOut(reply="pong")

    class Policy:
        def allows(self, req: Any) -> bool:
            return req.actor == "ok"

    bodies = Bodies()
    svc = svc_mod.SvcService(bodies, Policy())

    assert svc.ping("ok").reply == "pong"
    with pytest.raises(ServiceRefusal):
        svc.ping(None)  # 401 client refusal: counted as call, NOT server failure
    bodies.explode = True
    with pytest.raises(RuntimeError, match="boom"):
        svc.ping("ok")  # unhandled exception: counted as failure

    row = _row_for("acme::svc::Health", "ping")
    assert row is not None
    assert row.calls == 3
    assert row.failed == 1
    for name in list(sys.modules):
        if name == "gen_svc_pkg" or name.startswith("gen_svc_pkg."):
            sys.modules.pop(name, None)


def test_generated_router_skips_4xx_exceptions_as_failures_and_counts_real_errors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from fastapi import HTTPException
    from metaobjects.codegen.runtime.service_runtime import ServiceRefusal

    root = _load_inline_model("ParcelRefusal", timers_on=True)
    pkg_dir = tmp_path / "gen_route_4xx_pkg"
    run_gen(
        GenConfig(out_dir=str(pkg_dir)),
        root,
        generators=[entity_model(), filter_allowlist_generator(), router_generator()],
    )
    monkeypatch.syspath_prepend(str(tmp_path))
    mod = importlib.import_module("gen_route_4xx_pkg.parcel_refusal_router")

    class Repo:
        def find_by_id(self, id: int) -> Any | None:
            if id == 1:
                raise ServiceRefusal.forbidden()
            if id == 2:
                raise HTTPException(status_code=403, detail="denied")
            if id == 3:
                raise HTTPException(status_code=503, detail="down")
            if id == 4:
                raise RuntimeError("boom")
            return None

    app = FastAPI()
    app.include_router(mod.router)
    app.dependency_overrides[mod.get_repository] = lambda: Repo()
    client = TestClient(app, raise_server_exceptions=False)

    assert client.get("/api/parcel_refusals/1").status_code == 500  # unhandled ServiceRefusal passes unchanged
    assert client.get("/api/parcel_refusals/2").status_code == 403
    assert client.get("/api/parcel_refusals/3").status_code == 503
    assert client.get("/api/parcel_refusals/4").status_code == 500

    row = _row_for("acme::timertest::ParcelRefusal", "get")
    assert row is not None
    assert row.calls == 4
    assert row.failed == 2  # only 503 HTTPException and RuntimeError count as failures
    for name in list(sys.modules):
        if name == "gen_route_4xx_pkg" or name.startswith("gen_route_4xx_pkg."):
            sys.modules.pop(name, None)
