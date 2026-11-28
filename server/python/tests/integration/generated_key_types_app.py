"""Boot the GENERATED routers for entities keyed by a uuid, a string and an int.

Peer of ``generated_router_app.py`` for ``fixtures/api-contract-conformance/key-types/``.
Runs the real generators, imports the emitted modules unmodified and mounts each router over an
in-memory repo behind its generated consumer seam. The key of each entity is read from the
loaded ``identity.primary`` and the seeded value is held in that key's native Python type
(``uuid.UUID`` for a ``field.uuid``), as a real driver hands it back.
"""
from __future__ import annotations

import importlib.util
import shutil
import sys
import tempfile
import uuid
from pathlib import Path
from typing import Any

from fastapi import FastAPI

from metaobjects import MetaDataLoader
from metaobjects.codegen.generators.entity_model import render_entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import render_filter_allowlist
from metaobjects.codegen.generators.router_generator import render_router
from metaobjects.meta.core.field.field_constants import FIELD_SUBTYPE_UUID
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.shared.base_types import TYPE_OBJECT

from .corpus_config import attach_corpus_wire
from .generated_router_app import filter_rows

#: entity name -> seed.json table holding its rows.
TABLES: dict[str, str] = {"Device": "devices", "Country": "countries", "Level": "levels"}


def _snake(name: str) -> str:
    return "".join("_" + c.lower() if c.isupper() and i else c.lower() for i, c in enumerate(name))


def _key_field(entity: MetaObject) -> str:
    from metaobjects.codegen.generators.router_generator import pk_field_name

    return pk_field_name(entity)


class InMemoryKeyedRepository:
    """In-memory impl of a GENERATED ``<Entity>Repository``, addressed by the entity's own key."""

    def __init__(self, key: str, uuid_fields: frozenset[str]) -> None:
        self._key = key
        self._uuid_fields = uuid_fields
        self._rows: list[dict[str, Any]] = []

    def _native(self, row: dict[str, Any]) -> dict[str, Any]:
        return {
            k: (uuid.UUID(v) if k in self._uuid_fields and isinstance(v, str) else v)
            for k, v in row.items()
        }

    def reset(self) -> None:
        self._rows = []

    def seed(self, rows: list[dict[str, Any]]) -> None:
        self._rows = [self._native(r) for r in rows]

    def list(self, limit: int, offset: int, sort: Any, filters: Any) -> list[Any]:
        rows = filter_rows(self._rows, filters)
        if sort is not None:
            rows = sorted(
                rows,
                key=lambda r: (r.get(sort.field) is None, r.get(sort.field)),
                reverse=(sort.direction == "desc"),
            )
        else:
            rows = sorted(rows, key=lambda r: r[self._key])
        return [dict(r) for r in rows[offset : offset + limit]]

    def count(self, filters: Any) -> int:
        return len(filter_rows(self._rows, filters))

    def find_by_id(self, id: Any) -> Any | None:
        for r in self._rows:
            if r[self._key] == id:
                return dict(r)
        return None

    def create(self, dto: Any) -> Any:
        row = self._native(dict(dto))
        self._rows.append(dict(row))
        return row

    def update(self, id: Any, dto: Any) -> Any | None:
        for r in self._rows:
            if r[self._key] == id:
                r.update({k: v for k, v in self._native(dict(dto)).items() if k != self._key})
                return dict(r)
        return None

    def delete(self, id: Any) -> bool:
        before = len(self._rows)
        self._rows = [r for r in self._rows if r[self._key] != id]
        return len(self._rows) != before


def _load_entities(meta_json: Path) -> dict[str, MetaObject]:
    tmp = Path(tempfile.mkdtemp(prefix="apic-keytypes-meta-"))
    shutil.copy(meta_json, tmp / "meta.json")
    result = MetaDataLoader.from_directory(str(tmp))
    attach_corpus_wire(result.root, meta_json)
    if result.errors:
        raise RuntimeError("; ".join(f"{e.code}: {e.message}" for e in result.errors))
    found = {
        c.name.split("::")[-1]: c
        for c in result.root.children()
        if c.type == TYPE_OBJECT and isinstance(c, MetaObject)
    }
    missing = [n for n in TABLES if n not in found]
    if missing:
        raise RuntimeError(f"entities not found: {missing}")
    return {n: found[n] for n in TABLES}


def _seam(repo: InMemoryKeyedRepository) -> Any:
    # A closure, not ``lambda r=repo: r``: FastAPI would read ``r`` as a parameter and copy its default.
    return lambda: repo


def build_key_types_app(corpus_root: Path) -> tuple[FastAPI, dict[str, InMemoryKeyedRepository]]:
    entities = _load_entities(corpus_root / "meta.json")
    pkg_name = f"genkeytypes_{uuid.uuid4().hex[:8]}"
    tmp = Path(tempfile.mkdtemp(prefix="apic-keytypes-gen-"))
    pkg_dir = tmp / pkg_name
    pkg_dir.mkdir()
    (pkg_dir / "__init__.py").write_text("")
    for name, entity in entities.items():
        router_src = render_router(entity)
        allowlist_src = render_filter_allowlist(entity)
        if router_src is None or allowlist_src is None:
            raise RuntimeError(f"generators returned None for {name}")
        snake = _snake(name)
        (pkg_dir / f"{snake}_filter_allowlist.py").write_text(allowlist_src)
        (pkg_dir / f"{name}.py").write_text(render_entity_model(entity))
        (pkg_dir / f"{snake}_router.py").write_text(router_src)

    sys.path.insert(0, str(tmp))
    pkg_spec = importlib.util.spec_from_file_location(
        pkg_name, pkg_dir / "__init__.py", submodule_search_locations=[str(pkg_dir)]
    )
    pkg_mod = importlib.util.module_from_spec(pkg_spec)
    sys.modules[pkg_name] = pkg_mod
    pkg_spec.loader.exec_module(pkg_mod)

    app = FastAPI()
    repos: dict[str, InMemoryKeyedRepository] = {}
    for name, entity in entities.items():
        snake = _snake(name)
        spec = importlib.util.spec_from_file_location(
            f"{pkg_name}.{snake}_router", pkg_dir / f"{snake}_router.py"
        )
        router_mod = importlib.util.module_from_spec(spec)
        sys.modules[f"{pkg_name}.{snake}_router"] = router_mod
        spec.loader.exec_module(router_mod)
        uuid_fields = frozenset(f.name for f in entity.fields() if f.sub_type == FIELD_SUBTYPE_UUID)
        repo = InMemoryKeyedRepository(_key_field(entity), uuid_fields)
        app.include_router(router_mod.router)
        app.dependency_overrides[router_mod.get_repository] = _seam(repo)
        repos[name] = repo
    return app, repos


def seed_all(repos: dict[str, InMemoryKeyedRepository], seed: dict[str, list[dict[str, Any]]]) -> None:
    for name, repo in repos.items():
        repo.reset()
        repo.seed(seed.get(TABLES[name], []))
