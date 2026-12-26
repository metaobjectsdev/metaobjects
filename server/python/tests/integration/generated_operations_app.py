"""Boot the GENERATED declared-operation routes over HTTP (ADR-0066 §1, ADR-0067 layers 4 and 5).

Peer of ``generated_projection_app.py``, for ``fixtures/api-contract-conformance/operations/``.
Runs the real packaged generators (``entity``, ``service`` and ``service-routes``) through
``run_gen`` into a temp package, in the output layout asked for, imports the emitted
``<stem>_service_routes`` module UNMODIFIED and mounts its router.

What is hand-written here is the app's code the corpus README lists, which every port's lane
writes the same way: the actor (from ``x-actor`` / ``x-grants``), the policy (allow a permission
exactly when the actor holds it by name) and the operation bodies over an in-memory notes store.
"""
from __future__ import annotations

import importlib
import json
import shutil
import sys
import tempfile
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request

from metaobjects import MetaDataLoader
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.service_generator import service_generator
from metaobjects.codegen.generators.service_routes_generator import service_routes_generator
from metaobjects.codegen.runner import run_gen

from .corpus_config import attach_corpus_wire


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


class HoldsPermission:
    """The README's policy: allow a permission exactly when the actor holds it by name."""

    def allows(self, request: Any) -> bool:
        actor = request.actor
        return actor is not None and request.permission in actor.grants


class NotesStore:
    """The notes the bodies read and write, reset to ``seed.json`` per scenario."""

    def __init__(self, seed: list[dict[str, Any]]) -> None:
        self._seed = seed
        self.rows: dict[int, dict[str, Any]] = {}
        self.reset()

    def reset(self) -> None:
        self.rows = {int(r["id"]): dict(r) for r in self._seed}


class NotesBodies:
    """The README's operation bodies, written against the generated models."""

    def __init__(self, store: NotesStore, models: Any) -> None:
        self._store = store
        self._m = models

    def note_count(self, ctx: Any) -> Any:
        rows = self._store.rows.values()
        return self._m.NoteCount(count=len(rows), pinned=sum(1 for r in rows if r["pinned"]))

    def search_notes(self, input: Any, ctx: Any) -> Any:
        q = input.q.lower()
        return self._m.SearchHits(hits=sum(1 for r in self._store.rows.values() if q in r["title"].lower()))

    def post_message(self, input: Any, ctx: Any) -> Any:
        if input.to == "nobody":
            ctx.refuse("recipient_unknown")
        return self._m.MessageReceipt(to=input.to, length=len(input.text))

    def clear_drafts(self, ctx: Any) -> None:
        return None

    def rename_note(self, input: Any, ctx: Any) -> Any:
        row = self._store.rows.get(ctx.key)
        if row is None:
            ctx.not_found()
        if row["title"] == input.title:
            ctx.refuse("title_unchanged")
        row["title"] = input.title
        return self._digest(row)

    def pin_notes(self, input: Any, ctx: Any) -> Any:
        rows = [self._store.rows.get(id) for id in input.noteIds]
        if None in rows:
            ctx.not_found()
        for row in rows:
            row["pinned"] = True
        return self.note_count(ctx)

    def note_digest(self, input: Any, ctx: Any) -> Any:
        row = self._store.rows.get(ctx.key)
        if row is None:
            ctx.not_found()
        return self._digest(row)

    def note_record(self, input: Any, ctx: Any) -> Any:
        row = self._store.rows.get(ctx.key)
        if row is None:
            ctx.not_found()
        return self._m.Note(**row)

    def note_records(self, query: Any, ctx: Any) -> Any:
        return [self._m.Note(**row) for _, row in sorted(self._store.rows.items())]

    def _digest(self, row: dict[str, Any]) -> Any:
        return self._m.NoteDigest(id=row["id"], title=row["title"], length=len(row["title"]))


class _Models:
    """The generated value-object models, looked up by name in the emitted package."""

    def __init__(self, package: str, modules: dict[str, str]) -> None:
        self._package = package
        self._modules = modules

    def __getattr__(self, name: str) -> Any:
        module = importlib.import_module(f"{self._package}.{self._modules[name]}")
        return getattr(module, name)


def build_generated_operations_app(corpus_root: Path, layout: str) -> tuple[FastAPI, NotesStore]:
    """Generate the corpus in *layout* (``flat`` or ``package``), import the routes, mount
    them over the README's actor, policy and bodies. Returns ``(app, store)``."""
    meta_json = corpus_root / "meta.json"
    meta_dir = Path(tempfile.mkdtemp(prefix="apic-ops-meta-"))
    shutil.copy(meta_json, meta_dir / "meta.json")
    loaded = MetaDataLoader.from_directory(str(meta_dir))
    if loaded.errors:
        msgs = "; ".join(f"{e.code}: {e.message}" for e in loaded.errors)
        raise RuntimeError(f"operations meta.json failed to load: {msgs}")
    attach_corpus_wire(loaded.root, meta_json)

    package = f"genops_{uuid.uuid4().hex[:8]}"
    out_root = Path(tempfile.mkdtemp(prefix="apic-ops-gen-"))
    out_dir = out_root / package
    run_gen(
        GenConfig(out_dir=str(out_dir), output_layout=layout),
        loaded.root,
        generators=[entity_model(), service_generator(), service_routes_generator()],
    )
    routes_files = sorted(out_dir.rglob("*_service_routes.py"))
    if len(routes_files) != 1:
        raise RuntimeError(f"expected one generated service routes module, found {routes_files}")
    # The generated tree is a package; each directory on the way down needs an __init__.py.
    for d in [out_dir, *(p for p in out_dir.rglob("*") if p.is_dir())]:
        init = d / "__init__.py"
        if not init.exists():
            init.write_text("")
    sys.path.insert(0, str(out_root))
    routes_rel = routes_files[0].relative_to(out_root).with_suffix("")
    routes = importlib.import_module(".".join(routes_rel.parts))
    model_pkg = ".".join(routes_rel.parts[:-1])
    models = _Models(model_pkg, {n: n for n in ("Note", "NoteCount", "SearchHits", "MessageReceipt", "NoteDigest")})
    service_mod = importlib.import_module(f"{model_pkg}.notes_service")

    seed = json.loads((corpus_root / "seed.json").read_text())["notes"]
    store = NotesStore(seed)
    service = service_mod.NotesService(NotesBodies(store, models), HoldsPermission())

    app = FastAPI()
    app.include_router(routes.router)
    app.dependency_overrides[routes.get_service] = lambda: service
    app.dependency_overrides[routes.get_actor] = read_actor
    return app, store
