"""Cross-field validator.atLeastOne on PATCH against a migrated SQLite schema.

Verifies on a generated and running Python FastAPI server (backed by ObjectManagerDb over
SQLite with the CHECK constraint derived by ``meta migrate``) that:
- POST omitting both fields fails with 400 ``validation`` (via ``ContactCreate``'s
  ``@model_validator``);
- PATCH setting both fields to ``null`` is refused with 400
  ``{"error": "constraint_violation", "constraint": "check"}``, matching the TypeScript
  reference server on the same model and migrated schema;
- PATCH touching an unrelated field continues to return 200.
"""
from __future__ import annotations

import importlib
import json
import sqlite3
import sys
import uuid
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient

from metaobjects import MetaDataLoader
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import filter_allowlist_generator
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.codegen.runner import run_gen
from metaobjects.meta.meta_root import MetaRoot
from metaobjects.runtime.drivers import SqliteDriver
from metaobjects.runtime.object_manager_db import ObjectManagerDb

_META = {
    "metadata.root": {
        "package": "acme::atleastone",
        "children": [
            {
                "object.entity": {
                    "name": "Contact",
                    "children": [
                        {"source.rdb": {"@table": "contacts"}},
                        {"field.long": {"name": "id"}},
                        {"field.string": {"name": "email"}},
                        {"field.string": {"name": "phone"}},
                        {"field.string": {"name": "note"}},
                        {"identity.primary": {"name": "id", "@fields": "id", "@generation": "increment"}},
                        {"validator.atLeastOne": {"name": "reach", "@fields": ["email", "phone"]}},
                    ],
                }
            }
        ],
    }
}


class _OmRepo:
    def __init__(self, om: ObjectManagerDb, entity: str) -> None:
        self._om = om
        self._entity = entity

    def find_by_id(self, id: Any) -> Any:
        return self._om.find_by_id(self._entity, id)

    def create(self, dto: Any) -> Any:
        return self._om.create(self._entity, dto)

    def update(self, id: Any, dto: Any) -> Any:
        return self._om.update(self._entity, id, dto)

    def delete(self, id: Any) -> bool:
        return self._om.delete(self._entity, id)


def test_at_least_one_refused_on_patch_clearing_both_with_db_check(tmp_path: Path) -> None:
    (tmp_path / ".metaobjects").mkdir()
    (tmp_path / ".metaobjects" / "config.json").write_text(
        json.dumps({"schema_version": 1, "naming": {"columns": "literal"}})
    )
    meta_dir = tmp_path / "metaobjects"
    meta_dir.mkdir()
    (meta_dir / "meta.json").write_text(json.dumps(_META))

    loaded = MetaDataLoader.from_directory(str(meta_dir))
    assert not loaded.errors, loaded.errors
    assert isinstance(loaded.root, MetaRoot)

    pkg = f"atleastone_{uuid.uuid4().hex[:8]}"
    out_dir = tmp_path / pkg
    out_dir.mkdir()
    run_gen(
        GenConfig(out_dir=str(out_dir), output_layout="flat"),
        loaded.root,
        generators=[entity_model(), filter_allowlist_generator(), router_generator()],
    )
    sys.path.insert(0, str(tmp_path))
    try:
        conn = sqlite3.connect(":memory:", check_same_thread=False)
        # Same CHECK constraint meta migrate derives for validator.atLeastOne on SQLite.
        conn.execute(
            'CREATE TABLE "contacts" ('
            '"id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, '
            '"email" TEXT, "phone" TEXT, "note" TEXT, '
            'CONSTRAINT "contacts_email_atleastone_chk" CHECK ("email" IS NOT NULL OR "phone" IS NOT NULL))'
        )
        om = ObjectManagerDb(loaded.root, SqliteDriver(conn))
        mod = importlib.import_module(f"{pkg}.contact_router")
        app = FastAPI()
        app.include_router(mod.router)
        repo = _OmRepo(om, "Contact")
        app.dependency_overrides[mod.get_repository] = lambda: repo
        client = TestClient(app)

        bad_post = client.post("/api/contacts", json={"note": "no channel"})
        assert bad_post.status_code == 400
        assert bad_post.json()["error"] == "validation"

        created = client.post("/api/contacts", json={"email": "a@b.com", "phone": "555"})
        assert created.status_code == 201
        cid = created.json()["id"]

        bad_patch = client.patch(f"/api/contacts/{cid}", json={"email": None, "phone": None})
        assert bad_patch.status_code == 400
        assert bad_patch.json() == {"error": "constraint_violation", "constraint": "check"}

        unrelated = client.patch(f"/api/contacts/{cid}", json={"note": "updated"})
        assert unrelated.status_code == 200
        assert unrelated.json()["note"] == "updated"
        assert unrelated.json()["email"] == "a@b.com"
    finally:
        sys.path.remove(str(tmp_path))
