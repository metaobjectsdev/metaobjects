"""Runtime @autoSet stamping across single and bulk creates and updates."""
from __future__ import annotations

import datetime as _dt
import json
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from metaobjects import load_directory
from metaobjects.runtime import ObjectManagerDb, PersistenceListener, SqliteDriver

_STALE = _dt.datetime(2000, 1, 1, 0, 0, 0, tzinfo=_dt.timezone.utc)
_OTHER = _dt.datetime(2005, 5, 5, 0, 0, 0, tzinfo=_dt.timezone.utc)


def _om(tmp_path: Path) -> tuple[ObjectManagerDb, sqlite3.Connection]:
    meta = tmp_path / "metaobjects"
    meta.mkdir()
    (meta / "meta.stamped.json").write_text(
        json.dumps({
            "metadata.root": {
                "package": "acme::notes",
                "children": [{
                    "object.entity": {
                        "name": "StampedNote",
                        "children": [
                            {"source.rdb": {"@table": "stamped_notes"}},
                            {"field.long": {"name": "id"}},
                            {"field.string": {"name": "title", "@required": True}},
                            {"field.timestamp": {"name": "createdAt", "@autoSet": "onCreate", "@required": True}},
                            {"field.timestamp": {"name": "updatedAt", "@autoSet": "onUpdate", "@required": True}},
                            {"identity.primary": {"name": "pk", "@fields": ["id"], "@generation": "increment"}},
                        ],
                    }
                }],
            }
        }),
        encoding="utf-8",
    )
    result = load_directory(meta)
    assert [e.code for e in result.errors] == []
    conn = sqlite3.connect(":memory:")
    conn.execute(
        'CREATE TABLE "stamped_notes" ('
        '"id" INTEGER PRIMARY KEY AUTOINCREMENT, '
        '"title" TEXT NOT NULL, '
        '"created_at" TEXT NOT NULL, '
        '"updated_at" TEXT NOT NULL)'
    )
    conn.commit()
    return ObjectManagerDb(result.root, SqliteDriver(conn)), conn


def _is_recent(dt: _dt.datetime) -> bool:
    assert isinstance(dt, _dt.datetime)
    assert dt.tzinfo is not None
    return abs((_dt.datetime.now(_dt.timezone.utc) - dt).total_seconds()) < 10.0


def test_create_many_stamps_every_row_with_shared_now_and_overrides_caller_values(tmp_path: Path) -> None:
    om, _ = _om(tmp_path)
    created = om.create_many("StampedNote", [
        {"title": "Bulk1"},
        {"title": "Bulk2", "createdAt": _STALE.isoformat(), "updatedAt": _STALE.isoformat()},
    ])
    assert len(created) == 2
    for row in created:
        assert _is_recent(row["createdAt"])
        assert _is_recent(row["updatedAt"])
        assert row["createdAt"] == row["updatedAt"]
    assert created[0]["createdAt"] == created[1]["createdAt"]


def test_create_many_empty_returns_empty_list(tmp_path: Path) -> None:
    om, _ = _om(tmp_path)
    assert om.create_many("StampedNote", []) == []


def test_create_many_rolls_back_on_error_and_notifies_listeners(tmp_path: Path) -> None:
    om, conn = _om(tmp_path)
    events: list[str] = []

    class Listener(PersistenceListener):
        def on_before_create(self, entity_name: str, data: dict[str, Any]) -> None:
            events.append(f"before:{data.get('title')}")

        def on_after_create(self, entity_name: str, row: dict[str, Any]) -> None:
            events.append(f"after:{row['title']}")

    om.add_listener(Listener())
    with pytest.raises(ValueError, match="no field 'bogus'"):
        om.create_many("StampedNote", [
            {"title": "First"},
            {"title": "Second", "bogus": 1},
        ])
    assert conn.execute('SELECT COUNT(*) FROM "stamped_notes"').fetchone()[0] == 0
    assert events == ["before:First", "after:First", "before:Second"]


def test_update_and_update_many_preserve_on_create_and_stamp_on_update(tmp_path: Path) -> None:
    om, _ = _om(tmp_path)
    seed_a = om.insert_preserving("StampedNote", {"title": "A", "createdAt": _STALE, "updatedAt": _STALE})
    seed_b = om.insert_preserving("StampedNote", {"title": "B", "createdAt": _STALE, "updatedAt": _STALE})

    updated = om.update("StampedNote", seed_a["id"], {
        "title": "A2",
        "createdAt": _OTHER,
        "updatedAt": _OTHER,
    })
    assert updated is not None
    assert updated["createdAt"] == _STALE
    assert _is_recent(updated["updatedAt"])

    count = om.update_many("StampedNote", {"id": {"eq": seed_b["id"]}}, {
        "title": "B2",
        "createdAt": _OTHER,
        "updatedAt": _OTHER,
    })
    assert count == 1
    b_after = om.find_by_id("StampedNote", seed_b["id"])
    assert b_after is not None
    assert b_after["createdAt"] == _STALE
    assert _is_recent(b_after["updatedAt"])
