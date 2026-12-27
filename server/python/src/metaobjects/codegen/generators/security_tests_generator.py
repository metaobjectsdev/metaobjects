"""Generated HTTP security test suite over FastAPI ``TestClient`` and ``app.routes`` (ADR-0066 Amendment 1).

Proves over HTTP with zero MetaObjects runtime imports that:

1. Every guarded route answers ``401`` when no actor is supplied.
2. Every guarded route answers ``403`` when the actor holds no permissions.
3. Every guarded route accepts an actor holding its exact permission (status not in ``{401, 403}``).
4. Every paginated list route refuses ``limit = maxLimit + 1`` with ``400 {"error": "limit_too_large"}``.
5. Every route registered on ``app.routes`` (excluding FastAPI's built-in docs endpoints) is declared
   in the model or listed in ``harness.allow()`` (``HEAD`` covered by ``GET``).

This module is a REFERENCE HELPER (ADR-0034 Amendment 3), ejectable with
``metaobjects eject security-tests``.
"""
from __future__ import annotations

import json
import re
from collections.abc import Sequence

from metaobjects.codegen.constants import GENERATED_EDIT_NOTE, GENERATED_MARKER
from metaobjects.codegen.generator import EmittedFile, GenContext, Generator
from metaobjects.codegen.security_tests_walk import (
    SURFACES,
    SecurityTestPlan,
    SecurityTestRoute,
    security_tests_plan,
)
from metaobjects.codegen.writer import PyWriter

GENERATOR_NAME = "security-tests"
DEFAULT_HARNESS_MODULE = "security_harness"
DEFAULT_API_PREFIX = "/api"
OUTPUT_FILENAME = "test_security.py"

_DOTTED_MODULE_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$")


def _lit(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def _sanitize_ident(text: str) -> str:
    out: list[str] = []
    last_us = True
    for ch in text:
        if ch.isalnum():
            out.append(ch.lower())
            last_us = False
        elif not last_us:
            out.append("_")
            last_us = True
    res = "".join(out).strip("_")
    return res or "root"


def _case_name(index: int, method: str, path: str, suffix: str) -> str:
    return f"test_{index:03d}_{method.lower()}_{_sanitize_ident(path)}_{suffix}"


def _url_expr(route: SecurityTestRoute, extra_query: tuple[str, str] | None = None) -> str:
    if route.sample_params:
        pairs = ", ".join(f"{_lit(k)}: {_lit(v)}" for k, v in route.sample_params)
        path_expr = f"_resolve_path(harness, {_lit(route.path)}, {_lit(route.entity_name or '')}, {_lit(route.method)}, {{{pairs}}})"
    else:
        path_expr = _lit(route.path)

    query: dict[str, str] = dict(route.sample_query)
    if extra_query is not None:
        query[extra_query[0]] = extra_query[1]
    if not query:
        return path_expr
    q_pairs = ", ".join(f"{_lit(k)}: {_lit(v)}" for k, v in query.items())
    return f"_with_query({path_expr}, {{{q_pairs}}})"


def _body_expr(route: SecurityTestRoute) -> str:
    if route.sample_body_json is None:
        return "None"
    return _lit(route.sample_body_json)


def _render(plan: SecurityTestPlan, harness_module: str) -> str:
    w = PyWriter()
    w.line(f"# {GENERATED_MARKER} (security-tests). {GENERATED_EDIT_NOTE}")
    w.line("# Generated HTTP security suite (ADR-0066 Amendment 1).")
    w.line("# Proves over FastAPI TestClient and app.routes that:")
    w.line("#   1. Every guarded route answers 401 when no actor is supplied.")
    w.line("#   2. Every guarded route answers 403 when the actor holds no permissions.")
    w.line("#   3. Every guarded route accepts an actor holding its exact permission (status not 401/403).")
    w.line(f"#   4. Every paginated list route refuses limit={plan.max_limit + 1} with 400 limit_too_large.")
    w.line("#   5. Every route mounted on app.routes is declared in the model or in harness.allow().")
    if not plan.guarded:
        w.line("#")
        w.line('# Note: api.guard is not "required" in .metaobjects/config.json, so derived CRUD routes')
        w.line('# are unguarded and have no 401/403 assertions here. Set "api": { "guard": "required" }')
        w.line("# to guard every generated CRUD route.")
    w.line("#")
    w.line("# What a green run does NOT prove: that your policy logic is right, or row ownership.")
    w.line(f"# Adopter-owned harness module (never written by this generator): {harness_module}")
    w.line("from __future__ import annotations")
    w.gap()
    w.line("import importlib")
    w.line("import re")
    w.line("from typing import Any")
    w.line("from urllib.parse import urlencode")
    w.gap()
    w.line("import pytest")
    w.line("from fastapi.testclient import TestClient")
    w.gap()
    w.line(f"_HARNESS_MODULE = {_lit(harness_module)}")
    w.line(f"MAX_LIMIT = {plan.max_limit}")
    w.line('_COLON_PARAM = re.compile(r":([A-Za-z_][A-Za-z0-9_]*)")')
    w.line('_BRACE_PARAM = re.compile(r"\\{[^}]+\\}")')
    w.line('_FASTAPI_DOC_PATHS = frozenset({"/openapi.json", "/docs", "/docs/oauth2-redirect", "/redoc"})')
    w.gap()
    w.open("EXPECTED_ROUTES: tuple[tuple[str, str], ...] = (")
    for r in plan.routes:
        w.line(f"({_lit(r.method)}, {_lit(r.path)}),")
    w.close(")")
    w.gap()

    w.text('''
        def _load_harness() -> Any:
            return importlib.import_module(_HARNESS_MODULE)


        def _normalize_route_path(path: str) -> str:
            normalized = _BRACE_PARAM.sub("{}", _COLON_PARAM.sub("{}", path))
            return normalized.rstrip("/") if len(normalized) > 1 else normalized


        def _route_key(method: str, path: str) -> str:
            return f"{method.upper()} {_normalize_route_path(path)}"


        def _parse_allow_entry(entry: str) -> tuple[str, str]:
            parts = entry.strip().split(None, 1)
            if len(parts) != 2:
                raise ValueError(
                    f"security-tests: harness.allow() entry {entry!r} must be 'METHOD /path'"
                )
            return parts[0], parts[1].strip()


        def read_fastapi_routes(app: Any) -> list[tuple[str, str]]:
            out: list[tuple[str, str]] = []
            for route in getattr(app, "routes", ()):
                path = getattr(route, "path", None)
                methods = getattr(route, "methods", None)
                if not isinstance(path, str) or not methods:
                    continue
                if path in _FASTAPI_DOC_PATHS:
                    continue
                for method in sorted(methods):
                    out.append((str(method).upper(), path))
            return out


        def _resolve_path(
            harness: Any,
            template: str,
            entity: str,
            method: str,
            defaults: dict[str, str],
        ) -> str:
            sample_id_fn = getattr(harness, "sample_id", None)
            out = template
            for key, fallback in defaults.items():
                custom = sample_id_fn(entity, key, method) if callable(sample_id_fn) else None
                out = out.replace("{" + key + "}", fallback if custom is None else str(custom))
            return out


        def _with_query(path: str, query: dict[str, str]) -> str:
            if not query:
                return path
            sep = "&" if "?" in path else "?"
            return path + sep + urlencode(query)


        def _headers_for(harness: Any, grants: list[str] | None) -> dict[str, str]:
            fn = getattr(harness, "as_actor", None)
            if not callable(fn):
                raise RuntimeError(
                    f"security-tests: harness module {_HARNESS_MODULE!r} must define as_actor(grants)"
                )
            headers = fn(grants)
            return dict(headers) if headers else {}


        def _allow_entries(harness: Any) -> list[str]:
            allow = getattr(harness, "allow", None)
            if callable(allow):
                return list(allow())
            if isinstance(allow, (list, tuple, set, frozenset)):
                return list(allow)
            return []


        @pytest.fixture(scope="module")
        def _security_ctx() -> Any:
            harness = _load_harness()
            created = harness.create_app()
            app = getattr(created, "app", created)
            close_fn = getattr(created, "close", None)
            routes_fn = getattr(created, "routes", None)
            with TestClient(app, raise_server_exceptions=False) as client:
                yield harness, app, client, routes_fn
            if callable(close_fn):
                close_fn()


        def _send(
            harness: Any,
            client: TestClient,
            method: str,
            url: str,
            grants: list[str] | None,
            body_json: str | None,
        ) -> Any:
            headers = _headers_for(harness, grants)
            if body_json is not None:
                headers.setdefault("content-type", "application/json")
                return client.request(method, url, headers=headers, content=body_json)
            return client.request(method, url, headers=headers)
    ''')

    case_index = 0
    for r in plan.routes:
        if r.permission is not None:
            perm = r.permission
            fn_401 = _case_name(case_index, r.method, r.path, "unauthenticated_returns_401")
            case_index += 1
            w.gap()
            w.open(f"def {fn_401}(_security_ctx: Any) -> None:")
            w.line("harness, _app, client, _routes_fn = _security_ctx")
            w.line(f"res = _send(harness, client, {_lit(r.method)}, {_url_expr(r)}, None, {_body_expr(r)})")
            w.line(
                f"assert res.status_code == 401, {_lit(f'{r.method} {r.path} (no actor): expected 401, got ')} + f\"{{res.status_code}} ({{res.text}})\""
            )
            w.dedent()

            fn_403 = _case_name(case_index, r.method, r.path, "forbidden_returns_403")
            case_index += 1
            w.gap()
            w.open(f"def {fn_403}(_security_ctx: Any) -> None:")
            w.line("harness, _app, client, _routes_fn = _security_ctx")
            w.line(f"res = _send(harness, client, {_lit(r.method)}, {_url_expr(r)}, [], {_body_expr(r)})")
            w.line(
                f"assert res.status_code == 403, {_lit(f'{r.method} {r.path} (no grants): expected 403, got ')} + f\"{{res.status_code}} ({{res.text}})\""
            )
            w.dedent()

            fn_ok = _case_name(case_index, r.method, r.path, "granted_not_401_or_403")
            case_index += 1
            w.gap()
            w.open(f"def {fn_ok}(_security_ctx: Any) -> None:")
            w.line("harness, _app, client, _routes_fn = _security_ctx")
            w.line(f"res = _send(harness, client, {_lit(r.method)}, {_url_expr(r)}, [{_lit(perm)}], {_body_expr(r)})")
            w.line(
                f"assert res.status_code not in (401, 403), {_lit(f'{r.method} {r.path} (with {perm}): expected non-401/403, got ')} + f\"{{res.status_code}} ({{res.text}})\""
            )
            w.dedent()

        if r.paginated:
            over = plan.max_limit + 1
            fn_lim = _case_name(case_index, r.method, r.path, "limit_too_large_returns_400")
            case_index += 1
            grants_expr = f"[{_lit(r.permission)}]" if r.permission is not None else "None"
            w.gap()
            w.open(f"def {fn_lim}(_security_ctx: Any) -> None:")
            w.line("harness, _app, client, _routes_fn = _security_ctx")
            w.line(f"res = _send(harness, client, {_lit(r.method)}, {_url_expr(r, ('limit', str(over)))}, {grants_expr}, None)")
            w.line(
                f"assert res.status_code == 400, {_lit(f'{r.method} {r.path}?limit={over}: expected 400, got ')} + f\"{{res.status_code}} ({{res.text}})\""
            )
            w.line('assert res.json().get("error") == "limit_too_large"')
            w.dedent()

    if plan.routes:
        w.gap()
        w.text('''
            def test_route_inventory_every_served_route_is_declared_or_allowed(_security_ctx: Any) -> None:
                harness, app, _client, routes_fn = _security_ctx
                allowed = {_route_key(m, p) for m, p in EXPECTED_ROUTES}
                for entry in _allow_entries(harness):
                    m, p = _parse_allow_entry(entry)
                    allowed.add(_route_key(m, p))
                served = list(routes_fn()) if callable(routes_fn) else read_fastapi_routes(app)
                unexpected: list[str] = []
                for method, path in served:
                    upper = method.upper()
                    key = _route_key(upper, path)
                    if key in allowed:
                        continue
                    if upper == "HEAD" and _route_key("GET", path) in allowed:
                        continue
                    unexpected.append(f"{upper} {path}")
                assert not unexpected, (
                    "route inventory: undeclared route(s) served "
                    "(declare an operation in the model or add to harness.allow()): "
                    + ", ".join(unexpected)
                )
        ''')

    return w.to_string()


class SecurityTestsGenerator:
    """Emits a standalone pytest HTTP security suite over FastAPI ``TestClient`` and ``app.routes``."""

    name = GENERATOR_NAME

    def __init__(
        self,
        *,
        api_prefix: str | None = None,
        harness_module: str = DEFAULT_HARNESS_MODULE,
        expose: Sequence[str] | None = None,
        surface: str = "routes",
    ) -> None:
        if not _DOTTED_MODULE_RE.match(harness_module):
            raise ValueError(
                f"security-tests: harness_module must be a dotted Python module name, got {harness_module!r}"
            )
        if surface not in SURFACES:
            raise ValueError(f"security-tests: surface must be one of {SURFACES}, got {surface!r}")
        self._api_prefix = api_prefix
        self._harness_module = harness_module
        self._expose = tuple(expose) if expose is not None else None
        self._surface = surface

    def generate(self, ctx: GenContext) -> list[EmittedFile]:
        if ctx.loaded_root is None:
            return []
        entity_filter = [e.name for e in ctx.entities if ctx.matches(e)] if ctx.entities is not None else None
        prefix = (
            self._api_prefix
            if self._api_prefix is not None
            else (ctx.config.api_prefix if ctx.config.api_prefix is not None else DEFAULT_API_PREFIX)
        )
        plan = security_tests_plan(
            ctx.loaded_root,
            api_prefix=prefix,
            expose=self._expose,
            surface=self._surface,
            entity_filter=entity_filter,
        )
        if not plan.routes:
            return []
        return [
            EmittedFile(
                path=OUTPUT_FILENAME,
                content=_render(plan, self._harness_module),
            )
        ]


def security_tests_generator(
    *,
    api_prefix: str | None = None,
    harness_module: str = DEFAULT_HARNESS_MODULE,
    expose: Sequence[str] | None = None,
    surface: str = "routes",
) -> Generator:
    """Factory for :class:`SecurityTestsGenerator`."""
    return SecurityTestsGenerator(
        api_prefix=api_prefix,
        harness_module=harness_module,
        expose=expose,
        surface=surface,
    )
