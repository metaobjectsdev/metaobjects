"""SP-F Unit 4 — boot the GENERATED FastAPI router over HTTP.

Unlike ``api_contract_server.py`` (the hand-rolled reference lane, which mirrors
what ``router_generator`` emits), this harness runs the REAL generators
(``render_router`` + ``render_filter_allowlist``) for the corpus ``Author``
entity, writes the emitted modules to a temp package, imports the generated
router UNMODIFIED, and mounts it on a FastAPI app. The generated router is the
artifact under test.

The generated router declares a consumer-supplied persistence seam
(``get_repository`` raising ``NotImplementedError``, overridden via
``app.dependency_overrides``). MetaObjects intentionally does NOT generate the
repository impl. We fill it with a minimal in-memory ``AuthorRepository`` that
faithfully applies the controller-passed ``FilterPredicate``s / sort / paging to
a seeded list — so the generated router's qs→predicate translation, allowlist
validation, pagination, status codes, and error envelopes are genuinely
exercised. The repo is the ONLY hand-written piece, and it sits behind the
generated router's seam — it is test scaffolding, not a conformance subject
(real DB behavior is owned by persistence-conformance).

No Testcontainers: the controller is the artifact, not the DB.
"""
from __future__ import annotations

import importlib
import re
import shutil
import sys
import tempfile
import uuid
from decimal import Decimal
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Response

from metaobjects import MetaDataLoader
from metaobjects.meta_endpoint import META_ROUTE_PATH, meta_json
from .corpus_config import attach_corpus_wire
from metaobjects.codegen.generators.entity_model import render_entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import render_filter_allowlist
from metaobjects.codegen.generators.router_generator import SORT_ALL_SCALARS, render_router
from metaobjects.codegen.runtime.filter_parser import FilterPredicate
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.shared.base_types import TYPE_OBJECT


# ---------------------------------------------------------------------------
# Generate → write temp package → import the EMITTED router unmodified
# ---------------------------------------------------------------------------


def _load_author_model(meta_json_path: Path) -> tuple[Any, MetaObject]:
    """Load the corpus metadata and return ``(root, Author)``."""
    # Load just meta.json (copied into its own dir) so the loader doesn't try to
    # parse the sibling seed.json / scenario yaml as metadata.
    with tempfile.TemporaryDirectory(prefix="apic-meta-") as tmp:
        shutil.copy(meta_json_path, Path(tmp) / "meta.json")
        result = MetaDataLoader.from_directory(tmp)
    attach_corpus_wire(result.root, meta_json_path)
    if result.errors:
        msgs = "; ".join(f"{e.code}: {e.message}" for e in result.errors)
        raise RuntimeError(f"corpus meta.json failed to load: {msgs}")
    objects = [
        c for c in result.root.children()
        if c.type == TYPE_OBJECT and isinstance(c, MetaObject)
    ]
    for obj in objects:
        if obj.name == "Author" or obj.name.endswith("::Author"):
            return result.root, obj
    raise RuntimeError(f"Author entity not found among {[o.name for o in objects]}")


def build_generated_app(
    corpus_root: Path, *, sort: str = SORT_ALL_SCALARS
) -> tuple[FastAPI, "InMemoryAuthorRepository"]:
    """Generate the Author router, import it, mount it, and wire the seam.

    Returns ``(app, repo)``; the test resets/seeds ``repo`` per scenario.
    """
    root, author = _load_author_model(corpus_root / "meta.json")

    router_src = render_router(author, sort=sort)
    allowlist_src = render_filter_allowlist(author)
    if router_src is None or allowlist_src is None:
        raise RuntimeError("router_generator / filter_allowlist_generator returned None for Author")
    # FR-036: the generated router imports the entity + PATCH models (`from .Author
    # import Author, AuthorPatch`) to run field constraints on POST / PATCH, so the
    # generated model module must be emitted alongside it in the temp package.
    model_src = render_entity_model(author)

    # Emit into a uniquely-named temp package so the router's relative import
    # `from .author_filter_allowlist import ...` resolves, and repeated imports
    # don't collide in sys.modules.
    pkg_name = f"genapi_{uuid.uuid4().hex[:8]}"
    # The package is imported whole here, so its directory can go straight after.
    with tempfile.TemporaryDirectory(prefix="apic-gen-") as tmp:
        pkg_dir = Path(tmp) / pkg_name
        pkg_dir.mkdir()
        (pkg_dir / "__init__.py").write_text("")
        (pkg_dir / "author_filter_allowlist.py").write_text(allowlist_src)
        (pkg_dir / f"{author.name}.py").write_text(model_src)
        (pkg_dir / "author_router.py").write_text(router_src)

        sys.path.insert(0, tmp)
        try:
            router_mod = importlib.import_module(f"{pkg_name}.author_router")
        finally:
            sys.path.remove(tmp)

    repo = InMemoryAuthorRepository()
    app = FastAPI()
    app.include_router(router_mod.router)
    served_meta = meta_json(root)

    @app.get(f"/api{META_ROUTE_PATH}")
    def _serve_meta() -> Response:
        return Response(content=served_meta, media_type="application/json")

    # Override the generated consumer seam with the in-memory repo.
    app.dependency_overrides[router_mod.get_repository] = lambda: repo
    return app, repo


# ---------------------------------------------------------------------------
# Minimal in-memory repo behind the generated `AuthorRepository` seam.
# Faithfully applies the generated-router-supplied predicates / sort / paging.
# ---------------------------------------------------------------------------


def _like_to_regex(pattern: str) -> re.Pattern[str]:
    """Translate a SQL LIKE pattern (% = any run, _ = any char, \\ escapes %, _, \\) to a regex."""
    out = ["^"]
    i = 0
    n = len(pattern)
    while i < n:
        ch = pattern[i]
        if ch == "\\":
            if i + 1 < n and pattern[i + 1] in "%_\\":
                out.append(re.escape(pattern[i + 1]))
                i += 2
            else:
                out.append(re.escape("\\"))
                i += 1
        elif ch == "%":
            out.append(".*")
            i += 1
        elif ch == "_":
            out.append(".")
            i += 1
        else:
            out.append(re.escape(ch))
            i += 1
    out.append("$")
    return re.compile("".join(out), re.DOTALL)


def filter_rows(rows: list[dict[str, Any]], filters: list[FilterPredicate]) -> list[dict[str, Any]]:
    """Apply the generated router's parsed predicates to in-memory rows (implicit AND).

    Predicate values arrive as str; each is coerced to the column's native type, read off the
    first non-null value in ``rows``, so comparisons match the seeded data (``id`` is int).
    Shared by every in-memory seam here — a seam that ignores ``filters`` answers every
    filtered list with every row, which is exactly the silent failure a filter scenario exists
    to catch.
    """

    def field_type(field: str) -> type:
        for r in rows:
            v = r.get(field)
            if v is not None:
                return type(v)
        return str

    def coerce(field: str, raw: str) -> Any:
        t = field_type(field)
        if t is int:
            return int(raw)
        if t is float:
            return float(raw)
        if t is Decimal:
            return Decimal(raw)
        return raw

    def matches(row: dict[str, Any], p: FilterPredicate) -> bool:
        actual = row.get(p.field)
        if p.op == "isNull":
            want_null = bool(p.value)
            return (actual is None) == want_null
        # SQL NULL semantics: any non-isNull comparison against NULL is not true.
        if actual is None:
            return False
        if p.op == "in":
            wants = {coerce(p.field, str(v)) for v in p.value}
            return actual in wants
        if p.op == "like":
            return _like_to_regex(str(p.value)).match(str(actual)) is not None
        want = coerce(p.field, str(p.value))
        if p.op == "eq":
            return actual == want
        if p.op == "ne":
            return actual != want
        if p.op == "gt":
            return actual > want
        if p.op == "gte":
            return actual >= want
        if p.op == "lt":
            return actual < want
        if p.op == "lte":
            return actual <= want
        raise ValueError(f"unsupported op: {p.op}")

    out = rows
    for p in filters:
        out = [r for r in out if matches(r, p)]
    return out


class InMemoryAuthorRepository:
    """In-memory impl of the GENERATED ``AuthorRepository`` Protocol (test seam)."""

    def __init__(self) -> None:
        self._rows: list[dict[str, Any]] = []

    # --- seeding / reset (test harness, not part of the generated Protocol) ---
    def reset(self) -> None:
        self._rows = []

    def seed(self, rows: list[dict[str, Any]]) -> None:
        self._rows = [dict(r) for r in rows]

    def _filtered(self, filters: list[FilterPredicate]) -> list[dict[str, Any]]:
        return filter_rows(self._rows, filters)

    # --- the GENERATED AuthorRepository Protocol surface ---
    def list(self, limit: int, offset: int, sort: Any, filters: list[FilterPredicate]) -> list[Any]:
        rows = self._filtered(filters)
        if sort is not None:
            rows = sorted(
                rows,
                key=lambda r: (r.get(sort.field) is None, r.get(sort.field)),
                reverse=(sort.direction == "desc"),
            )
        else:
            rows = sorted(rows, key=lambda r: r["id"])
        return [dict(r) for r in rows[offset : offset + limit]]

    def count(self, filters: list[FilterPredicate]) -> int:
        return len(self._filtered(filters))

    def find_by_id(self, id: int) -> Any | None:
        for r in self._rows:
            if r["id"] == id:
                return dict(r)
        return None

    def create(self, dto: Any) -> Any:
        row = dict(dto)
        if row.get("id") is None:
            row["id"] = (max((r["id"] for r in self._rows), default=0)) + 1
        self._rows.append(dict(row))
        return row

    def update(self, id: int, dto: Any) -> Any | None:
        for r in self._rows:
            if r["id"] == id:
                r.update({k: v for k, v in dict(dto).items() if k != "id"})
                return dict(r)
        return None

    def delete(self, id: int) -> bool:
        before = len(self._rows)
        self._rows = [r for r in self._rows if r["id"] != id]
        return len(self._rows) != before
