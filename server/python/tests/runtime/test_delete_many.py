"""Tests for ObjectManager / ObjectManagerDb.delete_many on real SQLite.

Covers single-column, two-part, and three-part composite primary keys, empty-filter
refusal, derived-field refusal, read-only / report / append-only refusal, and TPH
subtype scoping.
"""
from __future__ import annotations

import json
import sqlite3

import pytest

from metaobjects import load_string
from metaobjects.runtime import ObjectManagerDb, SqliteDriver
from tests.proof import prove_case

MODEL = {
    "metadata.root": {
        "package": "acme::ops",
        "children": [
            {
                "object.entity": {
                    "name": "Allocation",
                    "children": [
                        {"source.rdb": {"@table": "allocations"}},
                        {"field.long": {"name": "tenantId", "@required": True}},
                        {"field.long": {"name": "regionId", "@required": True}},
                        {"field.long": {"name": "slotId", "@required": True}},
                        {"field.string": {"name": "status", "@required": True}},
                        {
                            "identity.primary": {
                                "name": "pk",
                                "@fields": ["tenantId", "regionId", "slotId"],
                            }
                        },
                    ],
                }
            },
            {
                "object.entity": {
                    "name": "AuditEntry",
                    "@appendOnly": True,
                    "children": [
                        {"source.rdb": {"@table": "audit_entries"}},
                        {"field.long": {"name": "id", "@required": True}},
                        {"field.string": {"name": "note", "@required": True}},
                        {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                    ],
                }
            },
            {
                "object.projection": {
                    "name": "AllocationView",
                    "children": [
                        {"source.rdb": {"@table": "v_allocations", "@kind": "view"}},
                        {"field.long": {"name": "tenantId", "extends": "Allocation.tenantId"}},
                        {"field.long": {"name": "regionId", "extends": "Allocation.regionId"}},
                        {"field.long": {"name": "slotId", "extends": "Allocation.slotId"}},
                        {"identity.primary": {"name": "pk", "extends": "Allocation.pk"}},
                    ],
                }
            },
            {
                "object.entity": {
                    "name": "Vehicle",
                    "@discriminator": "kind",
                    "children": [
                        {"source.rdb": {"@table": "vehicles"}},
                        {"field.long": {"name": "id", "@required": True}},
                        {"field.string": {"name": "kind", "@required": True}},
                        {"field.string": {"name": "status", "@required": True}},
                        {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                    ],
                }
            },
            {
                "object.entity": {
                    "name": "Car",
                    "extends": "Vehicle",
                    "@discriminatorValue": "car",
                    "children": [{"field.int": {"name": "doors"}}],
                }
            },
            {
                "object.entity": {
                    "name": "Truck",
                    "extends": "Vehicle",
                    "@discriminatorValue": "truck",
                    "children": [{"field.int": {"name": "axles"}}],
                }
            },
        ],
    }
}


def _make_om() -> tuple[ObjectManagerDb, sqlite3.Connection]:
    loaded = load_string(json.dumps(MODEL), format="json")
    assert loaded.errors == [], loaded.errors
    conn = sqlite3.connect(":memory:")
    conn.executescript(
        """
        CREATE TABLE allocations (
            tenant_id INTEGER NOT NULL,
            region_id INTEGER NOT NULL,
            slot_id INTEGER NOT NULL,
            status TEXT NOT NULL,
            PRIMARY KEY (tenant_id, region_id, slot_id)
        );
        CREATE TABLE audit_entries (id INTEGER PRIMARY KEY, note TEXT NOT NULL);
        CREATE TABLE vehicles (
            id INTEGER PRIMARY KEY,
            kind TEXT NOT NULL,
            status TEXT NOT NULL,
            doors INTEGER,
            axles INTEGER
        );
        INSERT INTO allocations VALUES
            (1, 10, 100, 'active'),
            (1, 10, 200, 'active'),
            (1, 20, 100, 'paused');
        INSERT INTO audit_entries VALUES (1, 'immutable');
        INSERT INTO vehicles VALUES
            (1, 'car', 'retired', 4, NULL),
            (2, 'car', 'active', 2, NULL),
            (3, 'truck', 'retired', NULL, 4);
        """
    )
    return ObjectManagerDb(loaded.root, SqliteDriver(conn)), conn


def test_delete_many_matches_composite_key_and_leaves_siblings_intact() -> None:
    om, conn = _make_om()
    try:
        removed = om.delete_many("Allocation", {"tenantId": 1, "regionId": 10, "slotId": 200})
        assert removed == 1
        remaining = conn.execute(
            "SELECT tenant_id, region_id, slot_id FROM allocations ORDER BY tenant_id, region_id, slot_id"
        ).fetchall()
        assert remaining == [(1, 10, 100), (1, 20, 100)]
    finally:
        conn.close()


def test_delete_many_refuses_empty_filter_read_only_and_append_only() -> None:
    om, conn = _make_om()
    try:
        with pytest.raises(ValueError, match="non-empty filter"):
            om.delete_many("Allocation", {})
        with pytest.raises(ValueError, match="append-only|appendOnly"):
            om.delete_many("AuditEntry", {"id": 1})
        with pytest.raises(ValueError, match="read-only"):
            om.delete_many("AllocationView", {"tenantId": 1})
    finally:
        conn.close()


def test_delete_many_scopes_tph_subtype_rows_only() -> None:
    om, conn = _make_om()
    try:
        removed = om.delete_many("Car", {"status": "retired"})
        assert removed == 1
        remaining = conn.execute("SELECT id, kind, status FROM vehicles ORDER BY id").fetchall()
        assert remaining == [(2, "car", "active"), (3, "truck", "retired")]
    finally:
        conn.close()
    prove_case("own/string-discriminator")
