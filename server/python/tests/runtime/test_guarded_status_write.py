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
from metaobjects.codegen.generators.names_generator import names_generator
from metaobjects.codegen.runner import run_gen
from metaobjects.runtime import SqliteDriver

_META = {
    "metadata.root": {
        "package": "acme",
        "children": [
            {"field.enum": {"name": "OrderStatus", "abstract": True, "@values": ["pending", "paid"]}},
            {"object.entity": {"name": "Order", "children": [
                {"source.rdb": {"@table": "orders"}},
                {"field.long": {"name": "id"}},
                {"field.enum": {"name": "status", "extends": "OrderStatus", "@required": True}},
                {"identity.primary": {"name": "pk", "@fields": "id"}},
            ]}},
        ],
    }
}

# The skill's example, with SQLite's `?` for Postgres' `%s`.
_EXAMPLE = '''
from {enums} import OrderStatus
from {names} import ORDER_ID_COLUMN, ORDER_SOURCE_PRIMARY_TABLE, ORDER_STATUS_COLUMN


def mark_paid(driver, order_id: int) -> bool:
    moved = driver.execute_rowcount(
        f"UPDATE {{ORDER_SOURCE_PRIMARY_TABLE}} SET {{ORDER_STATUS_COLUMN}} = ? "
        f"WHERE {{ORDER_ID_COLUMN}} = ? AND {{ORDER_STATUS_COLUMN}} = ?",
        (OrderStatus.PAID.value, order_id, OrderStatus.PENDING.value),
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
    run_gen(GenConfig(out_dir=str(out)), result.root, generators=[entity_model(), names_generator()])

    def module(name: str) -> str:
        path = next(out.rglob(name))
        return ".".join(path.relative_to(tmp_path).with_suffix("").parts)

    (tmp_path / "guarded_write_payments.py").write_text(
        _EXAMPLE.format(enums=module("enums.py"), names=module("order_names.py"))
    )
    before = set(sys.modules)
    monkeypatch.syspath_prepend(str(tmp_path))
    try:
        mark_paid = importlib.import_module("guarded_write_payments").mark_paid
        db = sqlite3.connect(":memory:")
        db.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT)")
        db.execute("INSERT INTO orders VALUES (1, 'pending')")
        driver = SqliteDriver(db)  # type: ignore[arg-type]
        assert mark_paid(driver, 1) is True
        assert mark_paid(driver, 1) is False
        assert db.execute("SELECT status FROM orders").fetchall() == [("paid",)]
    finally:
        for name in set(sys.modules) - before:
            if name.startswith("guarded_write_"):
                del sys.modules[name]
