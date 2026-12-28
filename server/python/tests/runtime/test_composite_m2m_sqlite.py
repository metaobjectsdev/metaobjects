"""Shared composite-key M:N fixture (``fixtures/persistence-conformance/composite-m2m/``)
driven through Python's ``ObjectManagerDb.relate()`` on real SQLite, plus codegen
mismatched-arity warning verification.
"""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from metaobjects import load_string
from metaobjects.codegen.runtime.m2m_codegen import build_object_index, resolve_m2m_descriptors
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.runtime import ObjectManagerDb, SqliteDriver

_FIXTURE_DIR = (
    Path(__file__).resolve().parents[4] / "fixtures" / "persistence-conformance" / "composite-m2m"
)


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
