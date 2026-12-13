"""Regression tests: Python read/wire fast paths never alias caller or driver state."""

from __future__ import annotations

import sqlite3
from typing import Any

from metaobjects.codegen.runtime.decimal_wire import WireOutput, render_wire, to_native, to_wire
from metaobjects.loader.meta_data_loader import MetaDataLoader
from metaobjects.loader.sources import InMemoryStringSource
from metaobjects.runtime.dialect import POSTGRES
from metaobjects.runtime.drivers import DbApiDriver, SelectResult, SqliteDriver
from metaobjects.runtime.object_manager_db import ObjectManagerDb
from metaobjects.runtime.values import decode_read_row


MODEL_JSON = """
{
  "metadata.root": {
    "package": "acme",
    "children": [
      {
        "object.entity": {
          "name": "Part",
          "children": [
            { "source.rdb": { "@table": "parts" } },
            { "field.long": { "name": "id" } },
            { "field.string": { "name": "sku" } },
            { "field.enum": { "name": "category", "@values": ["part", "kit"] } },
            { "field.int": { "name": "stock" } },
            { "identity.primary": { "@fields": "id", "@generation": "increment" } }
          ]
        }
      }
    ]
  }
}
"""


class _CachingStubDriver(DbApiDriver):
    """Stub driver that returns the same backing row dicts on every select()."""

    def __init__(self, shared_rows: list[dict[str, Any]]) -> None:
        self._shared_rows = shared_rows
        self.dialect = POSTGRES

    def select(self, sql: str, params: tuple[Any, ...] = ()) -> SelectResult:
        return SelectResult(self._shared_rows, {})

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> int:
        return 0

    def scalar(self, sql: str, params: tuple[Any, ...] = ()) -> Any:
        return len(self._shared_rows)

    def insert_returning(self, sql: str, params: tuple[Any, ...] = ()) -> SelectResult:
        return SelectResult([], {})

    def transaction(self) -> Any:
        raise NotImplementedError


def _load_model() -> Any:
    return MetaDataLoader().load([InMemoryStringSource(MODEL_JSON, "model.json")]).root


def test_find_many_mutation_does_not_corrupt_shared_driver_state() -> None:
    root = _load_model()
    shared = [{"id": 1, "sku": "SKU-1", "category": "part", "stock": 10}]
    om = ObjectManagerDb(root, _CachingStubDriver(shared))

    first = om.find_many("Part")
    assert first == [{"id": 1, "sku": "SKU-1", "category": "part", "stock": 10}]

    # Mutate returned list and row dict
    first[0]["sku"] = "MUTATED"
    first[0]["extra"] = 999
    first.append({"id": 2, "sku": "INJECTED", "category": "kit", "stock": 0})

    # Backing driver rows and subsequent reads must be unaffected
    assert shared == [{"id": 1, "sku": "SKU-1", "category": "part", "stock": 10}]
    second = om.find_many("Part")
    assert second == [{"id": 1, "sku": "SKU-1", "category": "part", "stock": 10}]
    assert second[0] is not first[0]


def test_find_many_mutation_does_not_affect_subsequent_sqlite_reads() -> None:
    root = _load_model()
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE parts (id INTEGER PRIMARY KEY, sku TEXT, category TEXT, stock INTEGER)")
    conn.execute("INSERT INTO parts (id, sku, category, stock) VALUES (1, 'SKU-1', 'part', 10)")
    conn.commit()
    try:
        om = ObjectManagerDb(root, SqliteDriver(conn))
        rows1 = om.find_many("Part")
        rows1[0]["sku"] = "CHANGED"
        rows2 = om.find_many("Part")
        assert rows2 == [{"id": 1, "sku": "SKU-1", "category": "part", "stock": 10}]
    finally:
        conn.close()


def test_decode_read_row_fast_path_returns_independent_copy() -> None:
    source = {"id": 1, "sku": "SKU-1", "category": "part"}
    out = decode_read_row({}, source, POSTGRES)
    assert out == source
    assert out is not source
    out["sku"] = "MUTATED"
    assert source["sku"] == "SKU-1"


def test_render_wire_scalar_fast_path_returns_independent_copy() -> None:
    row = {"id": 1, "sku": "SKU-1", "stock": 10, "notes": None}
    rows = [row]

    out_row = render_wire(row, WireOutput(decimals="string"))
    assert out_row == row
    assert out_row is not row
    out_row["sku"] = "MUTATED"
    assert row["sku"] == "SKU-1"

    out_list = to_wire(rows)
    assert out_list == rows
    assert out_list is not rows
    assert out_list[0] is not row
    out_list[0]["stock"] = 999
    assert row["stock"] == 10

    out_native = to_native(row)
    assert out_native == row
    assert out_native is not row
    out_native["notes"] = "touched"
    assert row["notes"] is None
