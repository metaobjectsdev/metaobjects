"""End-to-end proof for the Python ``security-tests`` generator (ADR-0066 Amendment 1).

Generates the guarded FastAPI routers AND ``test_security.py`` for
``fixtures/api-contract-conformance/guarded/``, runs pytest in-process / via subprocess against
the real generated guarded FastAPI app over ``TestClient`` + ``app.routes``, and proves:

1. Guarded FastAPI routers -> every generated security test passes (401, 403, granted,
   ``limit=1001 -> 400 limit_too_large``, route inventory).
2. Hand-added unguarded ``@app.get("/api/x")`` -> route inventory test FAILS naming ``GET /api/x``;
   adding ``"GET /api/x"`` to ``harness.allow()`` restores green.
3. Breaking 401 (no actor treated as authenticated) -> an ``unauthenticated_returns_401`` test fails.
4. Breaking 403 (policy always allows) -> a ``forbidden_returns_403`` test fails.
5. A sourceless model emits nothing, and emitted code imports nothing from ``metaobjects``.
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path


from metaobjects import MetaDataLoader
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import filter_allowlist_generator
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.codegen.generators.security_tests_generator import security_tests_generator
from metaobjects.codegen.generators.service_generator import service_generator
from metaobjects.codegen.runner import run_gen
from metaobjects.loader.sources import FileSource
from metaobjects.wire import attach_wire

REPO_ROOT = Path(__file__).parents[4]
GUARDED_CORPUS = REPO_ROOT / "fixtures" / "api-contract-conformance" / "guarded"


def _load_guarded() -> MetaDataLoader:
    loaded = MetaDataLoader(strict=True).load([FileSource(GUARDED_CORPUS / "meta.json")])
    assert not loaded.errors, [str(e) for e in loaded.errors]
    attach_wire(loaded.root, GUARDED_CORPUS)
    assert loaded.root.api.guarded
    return loaded


def _generate_all(
    out_dir: Path, harness_module: str = "security_harness", api_prefix: str = "/api"
) -> Path:
    loaded = _load_guarded()
    app_pkg = out_dir / "gen_app"
    run_gen(
        GenConfig(out_dir=str(app_pkg), output_layout="flat", api_prefix=api_prefix),
        loaded.root,
        generators=[
            entity_model(),
            filter_allowlist_generator(),
            service_generator(),
            router_generator(),
        ],
    )
    test_dir = out_dir / "sec_tests"
    run_gen(
        GenConfig(out_dir=str(test_dir), emit_package_init=False, api_prefix=api_prefix),
        loaded.root,
        generators=[security_tests_generator(harness_module=harness_module)],
    )
    return test_dir / "test_security.py"


def _write_harness(
    root: Path,
    *,
    add_extra_route: bool = False,
    allow_entries: list[str] | None = None,
    break_401: bool = False,
    break_403: bool = False,
) -> None:
    allow_list = allow_entries or []
    extra_block = (
        '@app.get("/api/x")\n    def extra():\n        return {"ok": True}\n'
        if add_extra_route
        else "pass"
    )
    actor_block = (
        'grants = request.headers.get("x-grants", "")\n'
        '    return Actor("anon", frozenset(g.strip() for g in grants.split(",") if g.strip()))'
        if break_401
        else 'name = request.headers.get("x-actor", "")\n'
        "    if not name:\n"
        "        return None\n"
        '    grants = request.headers.get("x-grants", "")\n'
        '    return Actor(name, frozenset(g.strip() for g in grants.split(",") if g.strip()))'
    )
    policy_expr = (
        "request.actor is not None"
        if break_403
        else "request.actor is not None and request.permission in request.actor.grants"
    )
    code = f"""from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from fastapi import FastAPI, Request

from gen_app import (
    asset_router,
    category_totals_router,
    item_router,
    item_summary_router,
    item_tag_router,
    tag_router,
)


@dataclass(frozen=True)
class Actor:
    name: str
    grants: frozenset[str]


def _read_actor(request: Request) -> Actor | None:
    {actor_block}


class _Policy:
    def allows(self, request: Any) -> bool:
        return {policy_expr}


class _EmptyRepo:
    def list(self, *args: Any, **kwargs: Any) -> list[dict[str, Any]]:
        return []

    def count(self, *args: Any, **kwargs: Any) -> int:
        return 0

    def find_by_id(self, *args: Any, **kwargs: Any) -> dict[str, Any] | None:
        return None

    def create(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
        dto = args[-1] if args else {{}}
        return {{"id": 1, **dto}}

    def update(self, *args: Any, **kwargs: Any) -> dict[str, Any] | None:
        return None

    def delete(self, *args: Any, **kwargs: Any) -> bool:
        return False

    def find_related_tags(self, *args: Any, **kwargs: Any) -> list[dict[str, Any]]:
        return []


def _const(val: Any) -> Any:
    return lambda: val


def create_app() -> FastAPI:
    app = FastAPI()
    policy = _Policy()
    repo = _EmptyRepo()
    for mod in (
        item_router,
        tag_router,
        item_tag_router,
        item_summary_router,
        category_totals_router,
        asset_router,
    ):
        mod.include(app, policy=policy, get_actor=_read_actor)
        app.dependency_overrides[mod.get_repository] = _const(repo)
    {extra_block}
    return app


def as_actor(grants: list[str] | None) -> dict[str, str]:
    if grants is None:
        return {{}}
    return {{"x-actor": "tester", "x-grants": ",".join(grants)}}


def allow() -> list[str]:
    return {allow_list!r}
"""
    (root / "security_harness.py").write_text(code, encoding="utf-8")


def _run_generated_pytest(work_dir: Path, test_file: Path) -> subprocess.CompletedProcess[str]:
    src = str(REPO_ROOT / "server" / "python" / "src")
    env = {
        **os.environ,
        "PYTHONPATH": os.pathsep.join(
            p for p in (str(work_dir), src, os.environ.get("PYTHONPATH", "")) if p
        ),
    }
    return subprocess.run(
        [sys.executable, "-m", "pytest", "-q", str(test_file)],
        cwd=work_dir,
        env=env,
        capture_output=True,
        text=True,
    )


def test_emitted_file_has_no_metaobjects_imports_and_is_deterministic(tmp_path: Path) -> None:
    a = _generate_all(tmp_path / "a")
    b = _generate_all(tmp_path / "b")
    src_a = a.read_text(encoding="utf-8")
    src_b = b.read_text(encoding="utf-8")
    assert src_a == src_b
    assert "@generated by metaobjects (security-tests)" in src_a
    assert "import metaobjects" not in src_a
    assert "from metaobjects" not in src_a


def test_sourceless_model_emits_nothing(tmp_path: Path) -> None:
    model_file = tmp_path / "meta.empty.yaml"
    model_file.write_text(
        "metadata:\n  package: acme::empty\n  children:\n"
        "    - object.value:\n        name: Note\n        children:\n"
        "          - field.string: { name: text }\n",
        encoding="utf-8",
    )
    loaded = MetaDataLoader(strict=True).load([FileSource(model_file)])
    assert not loaded.errors
    out = tmp_path / "out"
    res = run_gen(
        GenConfig(out_dir=str(out), emit_package_init=False),
        loaded.root,
        generators=[security_tests_generator()],
    )
    assert res.files == []


def test_guarded_fastapi_routers_pass_all_generated_security_tests(tmp_path: Path) -> None:
    test_file = _generate_all(tmp_path)
    _write_harness(tmp_path)
    proc = _run_generated_pytest(tmp_path, test_file)
    assert proc.returncode == 0, f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"


def test_suite_follows_the_configured_api_prefix(tmp_path: Path) -> None:
    test_file = _generate_all(tmp_path, api_prefix="/v1")
    _write_harness(tmp_path)
    proc = _run_generated_pytest(tmp_path, test_file)
    assert proc.returncode == 0, f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"


def test_undeclared_route_fails_route_inventory_and_allow_restores_green(tmp_path: Path) -> None:
    test_file = _generate_all(tmp_path)
    _write_harness(tmp_path, add_extra_route=True, allow_entries=[])
    red = _run_generated_pytest(tmp_path, test_file)
    assert red.returncode != 0
    assert "test_route_inventory_every_served_route_is_declared_or_allowed" in red.stdout
    assert "GET /api/x" in red.stdout

    _write_harness(tmp_path, add_extra_route=True, allow_entries=["GET /api/x"])
    green = _run_generated_pytest(tmp_path, test_file)
    assert green.returncode == 0, f"STDOUT:\n{green.stdout}\nSTDERR:\n{green.stderr}"


def test_broken_401_and_403_policies_are_caught_by_generated_tests(tmp_path: Path) -> None:
    test_file = _generate_all(tmp_path)

    _write_harness(tmp_path, break_401=True)
    red_401 = _run_generated_pytest(tmp_path, test_file)
    assert red_401.returncode != 0
    assert "unauthenticated_returns_401" in red_401.stdout

    _write_harness(tmp_path, break_403=True)
    red_403 = _run_generated_pytest(tmp_path, test_file)
    assert red_403.returncode != 0
    assert "forbidden_returns_403" in red_403.stdout


def test_read_only_routes_ignore_expose_narrowing() -> None:
    from metaobjects.codegen.security_tests_walk import security_tests_plan

    root = _load_guarded().root
    full = {(r.method, r.path) for r in security_tests_plan(root).routes}
    narrowed = {(r.method, r.path) for r in security_tests_plan(root, expose=["list"]).routes}
    for route in [
        ("GET", "/api/item_summaries"),
        ("POST", "/api/item_summaries"),
        ("GET", "/api/item_summaries/{id}"),
        ("PUT", "/api/item_summaries/{id}"),
        ("PATCH", "/api/item_summaries/{id}"),
        ("DELETE", "/api/item_summaries/{id}"),
        ("GET", "/api/category_totals"),
        ("POST", "/api/category_totals"),
    ]:
        assert route in full, route
        assert route in narrowed, route
