"""The guarded status write the agent skills teach (agent-context/skills/metaobjects-runtime-ui),
run against generated output, so the example cannot go stale unnoticed."""
from __future__ import annotations

import importlib
import json
import sqlite3
import sys
from pathlib import Path

import pytest

import metaobjects.core_types  # noqa: F401  — side-effect: registers attr classes
from metaobjects import InMemoryStringSource, MetaDataFormat, MetaDataLoader
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.runner import run_gen
from metaobjects.runtime import ObjectManagerDb, SqliteDriver

_META = {
    "metadata.root": {
        "package": "acme",
        "children": [
            {"object.entity": {"name": "Order", "children": [
                {"source.rdb": {"@table": "orders"}},
                {"field.long": {"name": "id"}},
                {"field.enum": {"name": "status", "@values": ["pending", "paid"], "@required": True}},
                {"identity.primary": {"name": "pk", "@fields": "id"}},
            ]}},
        ],
    }
}

_EXAMPLE = '''
from {order} import OrderStatusEnum


def mark_paid(om, order_id: int) -> bool:
    moved = om.update_many(
        "Order",
        {{"id": order_id, "status": OrderStatusEnum.PENDING.value}},
        {{"status": OrderStatusEnum.PAID.value}},
    )
    return moved > 0
'''


def test_the_taught_guarded_write_moves_a_row_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    result = MetaDataLoader().load(
        [InMemoryStringSource(json.dumps(_META), format=MetaDataFormat.JSON, id="orders.json")]
    )
    assert [str(e) for e in result.errors] == []
    out = tmp_path / "guarded_write_gen"
    run_gen(GenConfig(out_dir=str(out)), result.root, generators=[entity_model()])

    def module(name: str) -> str:
        path = next(out.rglob(name))
        return ".".join(path.relative_to(tmp_path).with_suffix("").parts)

    (tmp_path / "guarded_write_payments.py").write_text(
        _EXAMPLE.format(order=module("Order.py"))
    )
    before = set(sys.modules)
    monkeypatch.syspath_prepend(str(tmp_path))
    try:
        mark_paid = importlib.import_module("guarded_write_payments").mark_paid
        db = sqlite3.connect(":memory:")
        db.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT)")
        db.execute("INSERT INTO orders VALUES (1, 'pending')")
        om = ObjectManagerDb(result.root, SqliteDriver(db))  # type: ignore[arg-type]
        assert mark_paid(om, 1) is True
        assert mark_paid(om, 1) is False
        assert db.execute("SELECT status FROM orders").fetchall() == [("paid",)]
    finally:
        for name in set(sys.modules) - before:
            if name.startswith("guarded_write_"):
                del sys.modules[name]
