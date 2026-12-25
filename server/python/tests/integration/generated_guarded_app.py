"""Boot the GENERATED guarded CRUD routes over HTTP (ADR-0066 Amendment 1, ADR-0067 §7).

Peer of ``generated_operations_app.py``, for ``fixtures/api-contract-conformance/guarded/``.
Runs the real packaged generators (``entity``, ``filter-allowlist``, ``service`` and ``routes``)
through ``run_gen`` into a temp package, in the output layout asked for (``flat`` or ``package``),
imports the emitted modules UNMODIFIED and mounts every router via its required
``include(app, policy=..., get_actor=...)`` seam.

What is hand-written here is the app's code the corpus README lists: the actor (from
``x-actor`` / ``x-grants``), the policy (allow a permission exactly when an actor is present and
holds that exact permission name) and in-memory repositories over ``seed.json``.
"""
from __future__ import annotations

import importlib
import json
import shutil
import sys
import tempfile
import uuid
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType
from typing import Any

from fastapi import FastAPI, Request

from metaobjects import MetaDataLoader
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import filter_allowlist_generator
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.codegen.generators.service_generator import service_generator
from metaobjects.codegen.runner import run_gen

from .corpus_config import attach_corpus_wire
from .generated_router_app import filter_rows


@dataclass(frozen=True)
class Actor:
    name: str
    grants: frozenset[str]


def read_actor(request: Request) -> Actor | None:
    """The README's actor: ``x-actor`` names it (absent or empty: no actor), ``x-grants`` is a
    comma-separated list of the permissions it holds."""
    name = request.headers.get("x-actor", "")
    if not name:
        return None
    grants = request.headers.get("x-grants", "")
    return Actor(name, frozenset(g.strip() for g in grants.split(",") if g.strip()))


class RecordingPolicy:
    """The README's policy: allow a permission exactly when an actor is present and holds that
    exact permission name. Records every ``PermissionRequest`` so tests can assert no row/key/
    input is ever passed on derived CRUD points."""

    def __init__(self) -> None:
        self.requests: list[Any] = []

    def allows(self, request: Any) -> bool:
        self.requests.append(request)
        actor = request.actor
        return actor is not None and request.permission in actor.grants


def _sort_rows(rows: list[dict[str, Any]], sort: Any) -> list[dict[str, Any]]:
    if sort is None:
        return rows
    return sorted(
        rows,
        key=lambda r: (r.get(sort.field) is None, r.get(sort.field)),
        reverse=(sort.direction == "desc"),
    )


class CatalogStore:
    """In-memory backing store for ``guarded/seed.json``, reset per scenario."""

    def __init__(self, seed: dict[str, Any]) -> None:
        self._seed = seed
        self.items: list[dict[str, Any]] = []
        self.tags: list[dict[str, Any]] = []
        self.item_tags: list[dict[str, Any]] = []
        self.assets: list[dict[str, Any]] = []
        self._next_item_id = 1
        self._next_tag_id = 1
        self._next_asset_id = 1
        self.reset()

    def reset(self) -> None:
        self.items = [dict(r) for r in self._seed["items"]]
        self.tags = [dict(r) for r in self._seed["tags"]]
        self.item_tags = [dict(r) for r in self._seed["item_tags"]]
        self.assets = [dict(r) for r in self._seed["assets"]]
        self._next_item_id = max((int(r["id"]) for r in self.items), default=0) + 1
        self._next_tag_id = max((int(r["id"]) for r in self.tags), default=0) + 1
        self._next_asset_id = max((int(r["id"]) for r in self.assets), default=0) + 1


class ItemRepo:
    def __init__(self, store: CatalogStore) -> None:
        self._s = store

    def list(self, limit: int, offset: int, sort: Any, filters: list[Any]) -> list[dict[str, Any]]:
        rows = _sort_rows(filter_rows(self._s.items, filters), sort)
        return [dict(r) for r in rows[offset : offset + limit]]

    def count(self, filters: list[Any]) -> int:
        return len(filter_rows(self._s.items, filters))

    def find_by_id(self, id: int) -> dict[str, Any] | None:
        return next((dict(r) for r in self._s.items if r["id"] == id), None)

    def create(self, dto: dict[str, Any]) -> dict[str, Any]:
        row = {"id": self._s._next_item_id, **dto}
        self._s._next_item_id += 1
        self._s.items.append(row)
        return dict(row)

    def update(self, id: int, dto: dict[str, Any]) -> dict[str, Any] | None:
        for row in self._s.items:
            if row["id"] == id:
                row.update(dto)
                return dict(row)
        return None

    def delete(self, id: int) -> bool:
        for i, row in enumerate(self._s.items):
            if row["id"] == id:
                self._s.items.pop(i)
                return True
        return False

    def find_related_tags(self, id: int, limit: int = 1001, offset: int = 0) -> list[dict[str, Any]]:
        tag_ids = {jt["tagId"] for jt in self._s.item_tags if jt["itemId"] == id}
        rows = sorted((dict(t) for t in self._s.tags if t["id"] in tag_ids), key=lambda t: t["id"])
        return rows[offset : offset + limit]


class TagRepo:
    def __init__(self, store: CatalogStore) -> None:
        self._s = store

    def list(self, limit: int, offset: int, sort: Any, filters: list[Any]) -> list[dict[str, Any]]:
        rows = _sort_rows(filter_rows(self._s.tags, filters), sort)
        return [dict(r) for r in rows[offset : offset + limit]]

    def count(self, filters: list[Any]) -> int:
        return len(filter_rows(self._s.tags, filters))

    def find_by_id(self, id: int) -> dict[str, Any] | None:
        return next((dict(r) for r in self._s.tags if r["id"] == id), None)

    def create(self, dto: dict[str, Any]) -> dict[str, Any]:
        row = {"id": self._s._next_tag_id, **dto}
        self._s._next_tag_id += 1
        self._s.tags.append(row)
        return dict(row)

    def update(self, id: int, dto: dict[str, Any]) -> dict[str, Any] | None:
        for row in self._s.tags:
            if row["id"] == id:
                row.update(dto)
                return dict(row)
        return None

    def delete(self, id: int) -> bool:
        for i, row in enumerate(self._s.tags):
            if row["id"] == id:
                self._s.tags.pop(i)
                return True
        return False


class ItemSummaryRepo:
    def __init__(self, store: CatalogStore) -> None:
        self._s = store

    def _view(self) -> list[dict[str, Any]]:
        return [{"id": r["id"], "name": r["name"], "priceCents": r["priceCents"]} for r in self._s.items]

    def list(self, limit: int, offset: int, sort: Any, filters: list[Any]) -> list[dict[str, Any]]:
        rows = _sort_rows(filter_rows(self._view(), filters), sort)
        return rows[offset : offset + limit]

    def count(self, filters: list[Any]) -> int:
        return len(filter_rows(self._view(), filters))

    def find_by_id(self, id: int) -> dict[str, Any] | None:
        return next((r for r in self._view() if r["id"] == id), None)


class CategoryTotalsRepo:
    def __init__(self, store: CatalogStore) -> None:
        self._s = store

    def _view(self) -> list[dict[str, Any]]:
        groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for item in self._s.items:
            groups[item["category"]].append(item)
        return [
            {
                "category": cat,
                "items": len(rows),
                "totalPriceCents": sum(int(r["priceCents"]) for r in rows),
            }
            for cat, rows in groups.items()
        ]

    def list(self, limit: int, offset: int, sort: Any, filters: list[Any]) -> list[dict[str, Any]]:
        rows = _sort_rows(filter_rows(self._view(), filters), sort)
        return rows[offset : offset + limit]

    def count(self, filters: list[Any]) -> int:
        return len(filter_rows(self._view(), filters))


class AssetRepo:
    def __init__(self, store: CatalogStore) -> None:
        self._s = store

    def _project(self, row: dict[str, Any], subtype: str | None) -> dict[str, Any]:
        kind = row["kind"]
        if subtype is None:
            # Base view: keep each row's own non-null fields alongside base fields.
            out = {"id": row["id"], "kind": kind, "title": row["title"]}
            if kind == "Book" and row.get("pages") is not None:
                out["pages"] = row["pages"]
            if kind == "Video" and row.get("durationSec") is not None:
                out["durationSec"] = row["durationSec"]
            return out
        if subtype == "Book":
            return {"id": row["id"], "kind": "Book", "title": row["title"], "pages": row["pages"]}
        return {"id": row["id"], "kind": "Video", "title": row["title"], "durationSec": row["durationSec"]}

    def _scoped(self, subtype: str | None) -> list[dict[str, Any]]:
        if subtype is None:
            return list(self._s.assets)
        return [r for r in self._s.assets if r["kind"] == subtype]

    def list(
        self, subtype: str | None, limit: int, offset: int, sort: Any, filters: list[Any]
    ) -> list[dict[str, Any]]:
        rows = _sort_rows(filter_rows(self._scoped(subtype), filters), sort)
        return [self._project(r, subtype) for r in rows[offset : offset + limit]]

    def count(self, subtype: str | None, filters: list[Any]) -> int:
        return len(filter_rows(self._scoped(subtype), filters))

    def find_by_id(self, subtype: str | None, id: int) -> dict[str, Any] | None:
        for r in self._scoped(subtype):
            if r["id"] == id:
                return self._project(r, subtype)
        return None

    def create(self, subtype: str, dto: dict[str, Any]) -> dict[str, Any]:
        row = {"id": self._s._next_asset_id, "kind": subtype, "pages": None, "durationSec": None, **dto}
        row["kind"] = subtype
        self._s._next_asset_id += 1
        self._s.assets.append(row)
        return self._project(row, subtype)

    def update(self, subtype: str, id: int, dto: dict[str, Any]) -> dict[str, Any] | None:
        for r in self._s.assets:
            if r["id"] == id and r["kind"] == subtype:
                r.update({k: v for k, v in dto.items() if k != "kind"})
                return self._project(r, subtype)
        return None

    def delete(self, subtype: str, id: int) -> bool:
        for i, r in enumerate(self._s.assets):
            if r["id"] == id and r["kind"] == subtype:
                self._s.assets.pop(i)
                return True
        return False


@dataclass
class GuardedLane:
    app: FastAPI
    store: CatalogStore
    policy: RecordingPolicy
    service_mod: ModuleType
    routers: dict[str, ModuleType]


def build_generated_guarded_app(corpus_root: Path, layout: str) -> GuardedLane:
    """Generate the ``guarded/`` corpus in *layout* (``flat`` or ``package``), import every
    generated router and ``catalog_service`` unmodified, and mount them through ``include``."""
    meta_json = corpus_root / "meta.json"
    meta_dir = Path(tempfile.mkdtemp(prefix="apic-guarded-meta-"))
    shutil.copy(meta_json, meta_dir / "meta.json")
    loaded = MetaDataLoader.from_directory(str(meta_dir))
    if loaded.errors:
        msgs = "; ".join(f"{e.code}: {e.message}" for e in loaded.errors)
        raise RuntimeError(f"guarded meta.json failed to load: {msgs}")
    attach_corpus_wire(loaded.root, meta_json)

    package = f"genguard_{uuid.uuid4().hex[:8]}"
    out_root = Path(tempfile.mkdtemp(prefix="apic-guarded-gen-"))
    out_dir = out_root / package
    run_gen(
        GenConfig(out_dir=str(out_dir), output_layout=layout),
        loaded.root,
        generators=[
            entity_model(),
            filter_allowlist_generator(),
            service_generator(),
            router_generator(),
        ],
    )
    sys.path.insert(0, str(out_root))

    service_files = sorted(out_dir.rglob("*_service.py"))
    if len(service_files) != 1:
        raise RuntimeError(f"expected one generated service module, found {service_files}")
    svc_rel = service_files[0].relative_to(out_root).with_suffix("")
    service_mod = importlib.import_module(".".join(svc_rel.parts))

    routers: dict[str, ModuleType] = {}
    for path in sorted(out_dir.rglob("*_router.py")):
        rel = path.relative_to(out_root).with_suffix("")
        routers[path.stem] = importlib.import_module(".".join(rel.parts))

    seed = json.loads((corpus_root / "seed.json").read_text())
    store = CatalogStore(seed)
    policy = RecordingPolicy()

    app = FastAPI()
    repos = {
        "item_router": ItemRepo(store),
        "tag_router": TagRepo(store),
        "item_summary_router": ItemSummaryRepo(store),
        "category_totals_router": CategoryTotalsRepo(store),
        "asset_router": AssetRepo(store),
    }
    for name, repo in repos.items():
        mod = routers[name]
        mod.include(app, policy=policy, get_actor=read_actor)
        app.dependency_overrides[mod.get_repository] = _const(repo)
    return GuardedLane(app=app, store=store, policy=policy, service_mod=service_mod, routers=routers)


def _const(value: Any) -> Any:
    """Zero-argument provider for FastAPI ``dependency_overrides`` (a default-arg lambda
    exposes a parameter that FastAPI treats as a query param)."""
    return lambda: value
