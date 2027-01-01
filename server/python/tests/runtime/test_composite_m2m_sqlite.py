"""Shared composite-key M:N fixture (``fixtures/persistence-conformance/composite-m2m/``)
driven through Python's ``ObjectManagerDb.relate()`` on real SQLite, plus codegen
mismatched-arity warning verification.
"""
from __future__ import annotations

import importlib
import json
import sqlite3
import sys
import warnings as py_warnings
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from metaobjects import load_string
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import filter_allowlist_generator
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.codegen.runner import run_gen
from metaobjects.codegen.runtime.m2m_codegen import build_object_index, resolve_m2m_descriptors
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.runtime import ObjectManagerDb, SqliteDriver
from tests.proof import prove_together

_FIXTURE_DIR = (
    Path(__file__).resolve().parents[4] / "fixtures" / "persistence-conformance" / "composite-m2m"
)


_passed = prove_together("persistence-conformance/composite-m2m", 3)


def test_composite_m2m_relate_on_sqlite() -> None:
    meta_text = (_FIXTURE_DIR / "meta.json").read_text(encoding="utf-8")
    loaded = load_string(meta_text)
    assert loaded.errors == []

    conn = sqlite3.connect(":memory:")
    try:
        conn.executescript((_FIXTURE_DIR / "schema.sql").read_text(encoding="utf-8"))
        conn.executescript((_FIXTURE_DIR / "seed.sql").read_text(encoding="utf-8"))

        om = ObjectManagerDb(loaded.root, SqliteDriver(conn))
        expected = json.loads((_FIXTURE_DIR / "expected.json").read_text(encoding="utf-8"))

        for case in expected["cases"]:
            rows = om.relate(case["entity"], dict(case["by"]), case["relation"])
            assert isinstance(rows, list)
            got = sorted(r["name"] for r in rows)
            want = sorted(case["expectNames"])
            assert got == want, f"case {case['name']}: got {got}, want {want}"
    finally:
        conn.close()
    _passed()


def test_symmetric_relate_keeps_rows_when_references_order_key_columns_differently() -> None:
    def entity(name: str, table: str, columns: list[str], extra: list[dict]) -> dict:
        fields = [{"field.long": {"name": c}} for c in columns]
        return {"object.entity": {"name": name, "children": [{"source.rdb": {"@table": table}}, *fields, *extra]}}

    person = entity(
        "Person",
        "people",
        ["id", "tenantId"],
        [
            {"identity.primary": {"name": "pk", "@fields": ["id", "tenantId"]}},
            {
                "relationship.association": {
                    "name": "friends",
                    "@cardinality": "many",
                    "@objectRef": "Person",
                    "@through": "Friendship",
                    "@symmetric": True,
                }
            },
        ],
    )
    friendship = entity(
        "Friendship",
        "friendships",
        ["aId", "aTenantId", "bTenantId", "bId"],
        [
            {"identity.primary": {"name": "pk", "@fields": ["aId", "aTenantId", "bTenantId", "bId"]}},
            {"identity.reference": {"name": "a", "@fields": ["aId", "aTenantId"], "@references": "Person.id,tenantId"}},
            {"identity.reference": {"name": "b", "@fields": ["bTenantId", "bId"], "@references": "Person.tenantId,id"}},
        ],
    )
    loaded = load_string(json.dumps({"metadata.root": {"package": "acme", "children": [person, friendship]}}))
    assert loaded.errors == []

    conn = sqlite3.connect(":memory:")
    try:
        conn.executescript(
            """
            CREATE TABLE people (id INTEGER, tenant_id INTEGER);
            CREATE TABLE friendships (a_id INTEGER, a_tenant_id INTEGER, b_tenant_id INTEGER, b_id INTEGER);
            INSERT INTO people VALUES (1, 1), (1, 2), (2, 1);
            INSERT INTO friendships VALUES (1, 1, 2, 1), (2, 1, 1, 1);
            """
        )
        om = ObjectManagerDb(loaded.root, SqliteDriver(conn))
        rows = om.relate("Person", {"id": 1, "tenantId": 1}, "friends")
        assert isinstance(rows, list)
        assert sorted((r["id"], r["tenantId"]) for r in rows) == [(1, 2), (2, 1)]
    finally:
        conn.close()


def test_mismatched_composite_arity_warns_and_skips_in_m2m_codegen() -> None:
    model = {
        "metadata.root": {
            "package": "acme",
            "children": [
                {
                    "object.entity": {
                        "name": "Owner",
                        "children": [
                            {"source.rdb": {"@table": "owners"}},
                            {"field.long": {"name": "id"}},
                            {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                            {
                                "relationship.association": {
                                    "name": "items",
                                    "@cardinality": "many",
                                    "@objectRef": "Item",
                                    "@through": "OwnerItem",
                                }
                            },
                        ],
                    }
                },
                {
                    "object.entity": {
                        "name": "Item",
                        "children": [
                            {"source.rdb": {"@table": "items"}},
                            {"field.long": {"name": "id"}},
                            {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                        ],
                    }
                },
                {
                    "object.entity": {
                        "name": "OwnerItem",
                        "children": [
                            {"source.rdb": {"@table": "owner_items"}},
                            {"field.long": {"name": "ownerId"}},
                            {"field.long": {"name": "tenantId"}},
                            {"field.long": {"name": "itemId"}},
                            {"identity.primary": {"name": "pk", "@fields": ["ownerId", "tenantId", "itemId"]}},
                            {"identity.reference": {"name": "owner", "@fields": ["ownerId"], "@references": "Owner"}},
                            {"identity.reference": {"name": "item", "@fields": ["tenantId", "itemId"], "@references": "Item"}},
                        ],
                    }
                },
            ],
        }
    }
    loaded = load_string(json.dumps(model))
    assert loaded.errors == []
    entities = [c for c in loaded.root.children() if isinstance(c, MetaObject)]
    owner = next(e for e in entities if e.name == "Owner")
    warnings: list[str] = []
    descs = resolve_m2m_descriptors(owner, build_object_index(entities), on_warn=warnings.append)
    assert descs == []
    assert any("do not match the key" in w for w in warnings)


def test_object_manager_refuses_single_id_ops_on_composite_pk_sqlite() -> None:
    loaded = load_string((_FIXTURE_DIR / "meta.json").read_text(encoding="utf-8"))
    assert loaded.errors == []

    conn = sqlite3.connect(":memory:")
    try:
        conn.executescript((_FIXTURE_DIR / "schema.sql").read_text(encoding="utf-8"))
        conn.executescript((_FIXTURE_DIR / "seed.sql").read_text(encoding="utf-8"))
        om = ObjectManagerDb(loaded.root, SqliteDriver(conn))

        with pytest.raises(ValueError, match="composite primary key"):
            om.find_by_id("Student", 1)
        with pytest.raises(ValueError, match="composite primary key"):
            om.update("Student", 1, {"name": "Wrong"})
        with pytest.raises(ValueError, match="composite primary key"):
            om.delete("Student", 1)

        assert sorted((r["tenantId"], r["id"], r["name"]) for r in om.find_many("Student")) == [
            (1, 10, "Ada"),
            (1, 11, "Ben"),
            (2, 10, "Cy"),
        ]
        assert om.find_many("Student", {"tenantId": 2, "id": 10}) == [
            {"tenantId": 2, "id": 10, "name": "Cy"}
        ]
        assert om.update_many("Student", {"tenantId": 2, "id": 10}, {"name": "Cy2"}) == 1
        assert om.find_many("Student", {"tenantId": 1, "id": 10}) == [
            {"tenantId": 1, "id": 10, "name": "Ada"}
        ]

        # Three-part primary key (Allocation): single-id ops refuse, full 3-column ops isolate part 3.
        with pytest.raises(ValueError, match="composite primary key"):
            om.find_by_id("Allocation", 1)
        with pytest.raises(ValueError, match="composite primary key"):
            om.update("Allocation", 1, {"name": "Wrong"})
        with pytest.raises(ValueError, match="composite primary key"):
            om.delete("Allocation", 1)
        assert om.find_many("Allocation", {"tenantId": 1, "regionId": 10, "id": 200}) == [
            {"tenantId": 1, "regionId": 10, "id": 200, "name": "South"}
        ]
        assert om.update_many("Allocation", {"tenantId": 1, "regionId": 10, "id": 200}, {"name": "South2"}) == 1
        assert om.find_many("Allocation", {"tenantId": 1, "regionId": 10, "id": 100}) == [
            {"tenantId": 1, "regionId": 10, "id": 100, "name": "North"}
        ]
        assert om.find_many("Allocation", {"tenantId": 1, "regionId": 10, "id": 200}) == [
            {"tenantId": 1, "regionId": 10, "id": 200, "name": "South2"}
        ]
    finally:
        conn.close()
    _passed()


def test_generated_routers_omit_composite_item_routes_and_match_full_keys_on_sqlite(
    tmp_path: Path,
) -> None:
    raw = json.loads((_FIXTURE_DIR / "meta.json").read_text(encoding="utf-8"))
    raw["metadata.root"]["children"].append(
        {
            "object.projection": {
                "name": "StudentView",
                "children": [
                    {"source.rdb": {"@kind": "view", "@view": "v_students"}},
                    {"field.long": {"name": "tenantId", "extends": "Student.tenantId"}},
                    {"field.long": {"name": "id", "extends": "Student.id"}},
                    {"field.string": {"name": "name", "extends": "Student.name"}},
                    {"identity.primary": {"name": "pk", "extends": "Student.pk"}},
                ],
            }
        }
    )
    loaded = load_string(json.dumps(raw))
    assert loaded.errors == []

    pkg_name = f"gen_comp_{abs(hash(str(tmp_path))) % 100000}"
    gen_dir = tmp_path / pkg_name
    with py_warnings.catch_warnings(record=True) as caught:
        py_warnings.simplefilter("always")
        run_gen(
            GenConfig(out_dir=str(gen_dir), output_layout="flat", api_prefix="/api"),
            loaded.root,
            generators=[
                entity_model(),
                filter_allowlist_generator(),
                router_generator(),
            ],
        )
    assert caught == [], f"unexpected warnings during composite codegen: {[str(w.message) for w in caught]}"

    student_src = (gen_dir / "student_router.py").read_text(encoding="utf-8")
    assert "composite primary key" in student_src
    assert "def find_by_id(" not in student_src
    assert "def find_related_courses(" not in student_src

    conn = sqlite3.connect(":memory:", check_same_thread=False)
    sys.path.insert(0, str(tmp_path))
    try:
        conn.executescript((_FIXTURE_DIR / "schema.sql").read_text(encoding="utf-8"))
        conn.executescript((_FIXTURE_DIR / "seed.sql").read_text(encoding="utf-8"))
        conn.execute("CREATE VIEW v_students AS SELECT tenant_id, id, name FROM students")
        om = ObjectManagerDb(loaded.root, SqliteDriver(conn))

        class SqliteRepo:
            def __init__(self, entity_name: str) -> None:
                self._entity = entity_name

            def list(self, limit: int, offset: int, sort: Any, filters: Any) -> list[dict[str, Any]]:
                order = [(sort.field, sort.direction)] if sort is not None else None
                return om.find_many(self._entity, sort=order, limit=limit, offset=offset)

            def count(self, filters: Any) -> int:
                return om.count(self._entity)

            def find_by_id(self, id_value: Any) -> dict[str, Any] | None:
                return om.find_by_id(self._entity, id_value)

            def create(self, dto: dict[str, Any]) -> dict[str, Any]:
                return om.create(self._entity, dto)

            def find_related_courses(self, id_value: Any, limit: int, offset: int) -> list[dict[str, Any]]:
                src = om.find_by_id(self._entity, id_value)
                if src is None:
                    return []
                rows = om.relate(self._entity, src, "courses")
                assert isinstance(rows, list)
                return rows[offset : offset + limit]

            def find_related_allocations(self, id_value: Any, limit: int, offset: int) -> list[dict[str, Any]]:
                src = om.find_by_id(self._entity, id_value)
                if src is None:
                    return []
                rows = om.relate(self._entity, src, "allocations")
                assert isinstance(rows, list)
                return rows[offset : offset + limit]

            def find_related_allies(self, id_value: Any, limit: int, offset: int) -> list[dict[str, Any]]:
                src = om.find_by_id(self._entity, id_value)
                if src is None:
                    return []
                rows = om.relate(self._entity, src, "allies")
                assert isinstance(rows, list)
                return rows[offset : offset + limit]

        app = FastAPI()
        for mod_name, entity_name in (
            ("student_router", "Student"),
            ("person_router", "Person"),
            ("allocation_router", "Allocation"),
            ("catalog_router", "Catalog"),
            ("member_router", "Member"),
            ("student_view_router", "StudentView"),
        ):
            mod = importlib.import_module(f"{pkg_name}.{mod_name}")
            app.include_router(mod.router)
            app.dependency_overrides[mod.get_repository] = lambda e=entity_name: SqliteRepo(e)

        with TestClient(app) as client:
            # List and create stay for composite-PK entities.
            res = client.get("/api/students")
            assert res.status_code == 200
            assert sorted((r["tenantId"], r["id"], r["name"]) for r in res.json()) == [
                (1, 10, "Ada"),
                (1, 11, "Ben"),
                (2, 10, "Cy"),
            ]

            created = client.post("/api/students", json={"tenantId": 2, "id": 11, "name": "Dan"})
            assert created.status_code == 201
            assert created.json() == {"tenantId": 2, "id": 11, "name": "Dan"}

            # Single-id addresses and single-id related reads answer 404 for composite-PK entities.
            for method, path in (
                ("GET", "/api/students/10"),
                ("PATCH", "/api/students/10"),
                ("PUT", "/api/students/10"),
                ("DELETE", "/api/students/10"),
                ("GET", "/api/students/10/courses"),
                ("GET", "/api/students/10/mentors"),
                ("GET", "/api/persons/1/friends"),
                ("GET", "/api/allocations/1"),
                ("PATCH", "/api/allocations/1"),
                ("PUT", "/api/allocations/1"),
                ("DELETE", "/api/allocations/1"),
                ("GET", "/api/allocations/1/courses"),
                ("GET", "/api/student_views/10"),
                ("PATCH", "/api/student_views/10"),
                ("PUT", "/api/student_views/10"),
                ("DELETE", "/api/student_views/10"),
            ):
                resp = client.request(method, path, json={"name": "Nope"} if method in ("PATCH", "PUT") else None)
                assert resp.status_code == 404, f"{method} {path}: expected 404, got {resp.status_code} ({resp.text})"

            # Composite-PK projection list still works and POST still answers 405.
            proj = client.get("/api/student_views")
            assert proj.status_code == 200
            assert len(proj.json()) == 4
            assert client.post("/api/student_views", json={}).status_code == 405

            # Three-part key entity: list + create stay, and single-PK source crossing 3-part link matches all 3 columns.
            allocs = client.get("/api/allocations")
            assert allocs.status_code == 200
            assert sorted(r["name"] for r in allocs.json()) == ["East", "North", "South"]
            alloc_created = client.post(
                "/api/allocations", json={"tenantId": 1, "regionId": 10, "id": 300, "name": "West"}
            )
            assert alloc_created.status_code == 201
            assert alloc_created.json() == {"tenantId": 1, "regionId": 10, "id": 300, "name": "West"}

            # Single-key sources crossing two-part and three-part links match every column on real SQLite.
            cat_courses = client.get("/api/catalogs/7/courses")
            assert cat_courses.status_code == 200
            assert [r["name"] for r in cat_courses.json()] == ["Biology"]

            cat_allocs = client.get("/api/catalogs/7/allocations")
            assert cat_allocs.status_code == 200
            assert [r["name"] for r in cat_allocs.json()] == ["South"]

            jo_allies = client.get("/api/members/2/allies")
            assert jo_allies.status_code == 200
            assert [r["name"] for r in jo_allies.json()] == ["Ida"]

            kim_allies = client.get("/api/members/3/allies")
            assert kim_allies.status_code == 200
            assert kim_allies.json() == []
    finally:
        sys.path.remove(str(tmp_path))
        for k in [k for k in sys.modules if k == pkg_name or k.startswith(f"{pkg_name}.")]:
            sys.modules.pop(k, None)
        conn.close()
    _passed()
