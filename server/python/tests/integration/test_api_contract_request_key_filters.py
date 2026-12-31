"""``fixtures/api-contract-conformance/request-key-filters``: the GENERATED FastAPI routers over
HTTP (in-memory SQLite), proving unmarked single-field primary keys and to-many back-references
accept ``eq`` and ``in`` only, while other operators, ordinary unmarked references and credentials
are refused.
"""
from __future__ import annotations

import importlib.util
import json
import shutil
import sqlite3
import sys
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import yaml
from fastapi import FastAPI
from fastapi.testclient import TestClient

from metaobjects import MetaDataLoader
from metaobjects.apidocs.naming import snake_case
from metaobjects.codegen.generators.entity_model import render_entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import render_filter_allowlist
from metaobjects.codegen.generators.router_generator import render_router
from metaobjects.codegen.runtime.list_query import ListQuery
from metaobjects.codegen.runtime.list_query_sql import render_list_sql
from metaobjects.codegen.runtime.m2m_codegen import build_object_index
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.shared.base_types import TYPE_OBJECT

from . import api_contract_assertions
from .corpus_config import attach_corpus_wire
from .list_query_app import fixture_dir
from tests.proof import prove_scenario

_CORPUS = fixture_dir("api-contract-conformance", "request-key-filters")
_SEED = json.loads((_CORPUS / "seed.json").read_text())
_SUBTYPES = frozenset({"CouponAuth", "PermitAuth"})
_SCENARIOS = [
    (raw["name"], raw)
    for raw in (yaml.safe_load(p.read_text()) for p in sorted((_CORPUS / "scenarios").glob("*.yaml")))
]

_DDL = """
CREATE TABLE "programs" ("id" INTEGER PRIMARY KEY, "name" TEXT NOT NULL);
CREATE TABLE "instructors" ("id" INTEGER PRIMARY KEY, "name" TEXT NOT NULL);
CREATE TABLE "vaults" ("id" INTEGER PRIMARY KEY, "name" TEXT NOT NULL);
CREATE TABLE "lessons" (
    "id" INTEGER PRIMARY KEY,
    "programId" INTEGER NOT NULL,
    "instructorId" INTEGER NULL,
    "secretVaultId" INTEGER NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL
);
CREATE TABLE "customers" ("id" INTEGER PRIMARY KEY, "name" TEXT NOT NULL);
CREATE TABLE "auths" (
    "id" INTEGER PRIMARY KEY,
    "type" TEXT NOT NULL,
    "customerId" INTEGER NOT NULL,
    "name" TEXT NOT NULL
);
CREATE VIEW "coupon_auths" AS SELECT * FROM "auths" WHERE "type" = 'Coupon';
CREATE VIEW "permit_auths" AS SELECT * FROM "auths" WHERE "type" = 'Permit';
"""


def _sqlite_sql(sql: str) -> str:
    return sql.replace("%s", "?")


class _SqliteRepo:
    def __init__(
        self,
        conn: sqlite3.Connection,
        table: str,
        fields: tuple[str, ...],
        non_null: frozenset[str],
    ) -> None:
        self._conn = conn
        self._table = table
        self._fields = fields
        self._columns = {f: f for f in fields}
        self._non_null = non_null
        self._select = "SELECT " + ", ".join(f'"{f}"' for f in fields) + f' FROM "{table}"'

    def list_query(self, query: ListQuery) -> list[dict[str, Any]]:
        rendered = render_list_sql(
            query, self._columns, identity=("id",), non_null_fields=self._non_null
        )
        sql = f"{self._select}{_sqlite_sql(rendered.where)}{rendered.order_by} LIMIT ? OFFSET ?"
        cur = self._conn.execute(sql, [*rendered.params, query.limit, query.offset])
        return [dict(zip(self._fields, row)) for row in cur.fetchall()]

    def count_query(self, query: ListQuery) -> int:
        rendered = render_list_sql(query, self._columns, include_after=False)
        cur = self._conn.execute(
            f'SELECT COUNT(*) FROM "{self._table}"{_sqlite_sql(rendered.where)}',
            rendered.params,
        )
        return int(cur.fetchone()[0])

    def list(self, *args: Any) -> list[Any]:
        raise AssertionError("the route calls list_query")

    def count(self, *args: Any) -> int:
        raise AssertionError("the route calls count_query")

    def find_by_id(self, id: int) -> dict[str, Any] | None:
        return None


class _SqliteTphRepo:
    def __init__(self, by_subtype: dict[str | None, _SqliteRepo]) -> None:
        self._by_subtype = by_subtype

    def list_query(self, subtype: str | None, query: ListQuery) -> list[dict[str, Any]]:
        return self._by_subtype[subtype].list_query(query)

    def count_query(self, subtype: str | None, query: ListQuery) -> int:
        return self._by_subtype[subtype].count_query(query)


def _build_app(
    meta_tmp: Path, gen_tmp: Path
) -> tuple[FastAPI, sqlite3.Connection, str]:
    shutil.copy(_CORPUS / "meta.json", meta_tmp / "meta.json")
    result = MetaDataLoader.from_directory(str(meta_tmp))
    attach_corpus_wire(result.root, _CORPUS / "meta.json")
    assert not result.errors
    entities = [c for c in result.root.children() if c.type == TYPE_OBJECT and isinstance(c, MetaObject)]
    index = build_object_index(entities)

    pkg_name = f"rkf_gen_{uuid.uuid4().hex[:8]}"
    pkg_dir = gen_tmp / pkg_name
    pkg_dir.mkdir()
    (pkg_dir / "__init__.py").write_text("")
    routed = []
    for entity in entities:
        snake = snake_case(entity.name)
        (pkg_dir / f"{entity.name}.py").write_text(render_entity_model(entity, index))
        allow_src = render_filter_allowlist(entity, index)
        router_src = render_router(entity, index)
        if entity.name in _SUBTYPES:
            continue
        assert allow_src is not None and router_src is not None
        (pkg_dir / f"{snake}_filter_allowlist.py").write_text(allow_src)
        (pkg_dir / f"{snake}_router.py").write_text(router_src)
        routed.append(entity)

    sys.path.insert(0, str(gen_tmp))
    pkg_spec = importlib.util.spec_from_file_location(
        pkg_name, pkg_dir / "__init__.py", submodule_search_locations=[str(pkg_dir)]
    )
    assert pkg_spec is not None and pkg_spec.loader is not None
    pkg_mod = importlib.util.module_from_spec(pkg_spec)
    sys.modules[pkg_name] = pkg_mod
    pkg_spec.loader.exec_module(pkg_mod)

    conn = sqlite3.connect(":memory:", check_same_thread=False)
    conn.executescript(_DDL)
    for row in _SEED["programs"]:
        conn.execute('INSERT INTO "programs" VALUES (?, ?)', [row["id"], row["name"]])
    for row in _SEED["instructors"]:
        conn.execute('INSERT INTO "instructors" VALUES (?, ?)', [row["id"], row["name"]])
    for row in _SEED["vaults"]:
        conn.execute('INSERT INTO "vaults" VALUES (?, ?)', [row["id"], row["name"]])
    for row in _SEED["lessons"]:
        conn.execute(
            'INSERT INTO "lessons" VALUES (?, ?, ?, ?, ?, ?)',
            [
                row["id"],
                row["programId"],
                row["instructorId"],
                row["secretVaultId"],
                row["name"],
                row["status"],
            ],
        )
    for row in _SEED["customers"]:
        conn.execute('INSERT INTO "customers" VALUES (?, ?)', [row["id"], row["name"]])
    for row in _SEED["auths"]:
        conn.execute(
            'INSERT INTO "auths" VALUES (?, ?, ?, ?)',
            [row["id"], row["type"], row["customerId"], row["name"]],
        )
    conn.commit()

    auth_fields = ("id", "type", "customerId", "name")
    repos = {
        "Customer": _SqliteRepo(conn, "customers", ("id", "name"), frozenset({"id", "name"})),
        "Auth": _SqliteTphRepo(
            {
                subtype: _SqliteRepo(conn, table, auth_fields, frozenset(auth_fields))
                for subtype, table in (
                    (None, "auths"),
                    ("Coupon", "coupon_auths"),
                    ("Permit", "permit_auths"),
                )
            }
        ),
        "Program": _SqliteRepo(conn, "programs", ("id", "name"), frozenset({"id", "name"})),
        "Instructor": _SqliteRepo(conn, "instructors", ("id", "name"), frozenset({"id", "name"})),
        "Vault": _SqliteRepo(conn, "vaults", ("id", "name"), frozenset({"id", "name"})),
        "Lesson": _SqliteRepo(
            conn,
            "lessons",
            ("id", "programId", "instructorId", "secretVaultId", "name", "status"),
            frozenset({"id", "programId", "name", "status"}),
        ),
    }

    app = FastAPI()
    for entity in routed:
        snake = snake_case(entity.name)
        mod_name = f"{pkg_name}.{snake}_router"
        spec = importlib.util.spec_from_file_location(mod_name, pkg_dir / f"{snake}_router.py")
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        sys.modules[mod_name] = mod
        spec.loader.exec_module(mod)
        app.include_router(mod.router)
        repo = repos[entity.name]
        def _override(r: Any = repo) -> Callable[[], Any]:
            return lambda: r
        app.dependency_overrides[mod.get_repository] = _override()
    return app, conn, pkg_name


@pytest.fixture(scope="module")
def _client(tmp_path_factory: pytest.TempPathFactory):
    meta_tmp = tmp_path_factory.mktemp("rkf-meta")
    gen_tmp = tmp_path_factory.mktemp("rkf-gen")
    app, conn, pkg_name = _build_app(meta_tmp, gen_tmp)
    try:
        with TestClient(app) as client:
            yield client
    finally:
        conn.close()
        gen_str = str(gen_tmp)
        if gen_str in sys.path:
            sys.path.remove(gen_str)
        for name in [k for k in sys.modules if k == pkg_name or k.startswith(f"{pkg_name}.")]:
            sys.modules.pop(name, None)


@pytest.mark.parametrize(
    "scenario_name,scenario",
    _SCENARIOS,
    ids=[name for name, _ in _SCENARIOS],
)
def test_api_contract_request_key_filters(
    _client: TestClient, scenario_name: str, scenario: dict[str, Any]
) -> None:
    for req in scenario.get("requests", []):
        method = str(req["method"]).upper()
        path = str(req["path"])
        body = req.get("body")
        expect = req["expect"]
        kwargs: dict[str, Any] = {"json": body} if body is not None else {}
        response = _client.request(method, path, **kwargs)
        parsed = (
            api_contract_assertions.parse_body(response.text)
            if response.text
            else None
        )
        api_contract_assertions.assert_response(
            scenario_name=scenario_name,
            request_id=str(req.get("id", "?")),
            expect_status=int(expect["status"]),
            expect_body=expect.get("body"),
            status=response.status_code,
            body=parsed,
        )
    prove_scenario(scenario_name, _CORPUS / "scenarios")
