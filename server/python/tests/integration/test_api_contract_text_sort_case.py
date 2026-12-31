"""``fixtures/api-contract-conformance/text-sort-case``: the GENERATED routers over HTTP,
answering from real PostgreSQL (non-C collation ``en-x-icu``) and SQLite (``BINARY`` and
``NOCASE`` collations).
"""
from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Iterator
from typing import Any
from urllib.parse import quote

import pg8000.dbapi
import pytest
import yaml
from fastapi import FastAPI
from fastapi.testclient import TestClient

from metaobjects.codegen.runtime.list_query import ListQuery
from metaobjects.codegen.runtime.list_query_sql import render_list_sql

from . import api_contract_assertions
from .list_query_app import fixture_dir, generated_router
from .mysql_container import MySqlContainer, connect as connect_mysql, reset_database as reset_mysql
from .postgres_container import PostgresContainer
from tests.proof import prove_scenario

_CORPUS = fixture_dir("api-contract-conformance", "text-sort-case")
_SEED = json.loads((_CORPUS / "seed.json").read_text())
_SCENARIOS = [yaml.safe_load(p.read_text()) for p in sorted((_CORPUS / "scenarios").glob("*.yaml"))]

_ITEM_NAMES = ("id", "name", "aisle", "rank", "note", "memo", "grade", "tier")
_ITEM_NON_NULL = frozenset({"id", "name", "aisle", "rank", "grade", "tier"})
_ITEM_COLS = {n: n for n in _ITEM_NAMES}
_TIER = {"low": 1, "high": 2}
_TIER_NAMES = {1: "low", 2: "high"}

_LABEL_NAMES = ("id", "name")
_LABEL_NON_NULL = frozenset({"id", "name"})
_LABEL_COLS = {n: n for n in _LABEL_NAMES}


class _SqlRepo:
    def __init__(
        self,
        connection: Any,
        table: str,
        names: tuple[str, ...],
        columns: dict[str, str],
        non_null: frozenset[str],
        dialect: str,
        decode_tier: bool = False,
    ) -> None:
        self._conn = connection
        self._table = table
        self._names = names
        self._columns = columns
        self._non_null = non_null
        self._dialect = dialect
        self._decode_tier = decode_tier
        self._ph = "?" if dialect == "sqlite" else "%s"
        q = (lambda s: f"`{s}`") if dialect == "mysql" else (lambda s: f'"{s}"')
        self._q = q
        self._select = "SELECT " + ", ".join(q(n) for n in names) + f" FROM {q(table)}"

    def list_query(self, query: ListQuery) -> list[dict[str, Any]]:
        sql = render_list_sql(
            query,
            self._columns,
            identity=("id",),
            non_null_fields=self._non_null,
            dialect=self._dialect,
        )
        cur = self._conn.cursor()
        cur.execute(
            f"{self._select}{sql.where}{sql.order_by} LIMIT {self._ph} OFFSET {self._ph}",
            [*sql.params, query.limit, query.offset],
        )
        rows = [dict(zip(self._names, row)) for row in cur.fetchall()]
        if self._decode_tier:
            for row in rows:
                row["tier"] = _TIER_NAMES.get(row["tier"])
        return rows

    def count_query(self, query: ListQuery) -> int:
        sql = render_list_sql(query, self._columns, include_after=False, dialect=self._dialect)
        cur = self._conn.cursor()
        cur.execute(f"SELECT COUNT(*) FROM {self._q(self._table)}{sql.where}", sql.params)
        return int(cur.fetchone()[0])

    def list(self, *args: Any) -> list[Any]:
        raise AssertionError("route calls list_query")

    def count(self, *args: Any) -> int:
        raise AssertionError("route calls count_query")


def _run_scenario(client: TestClient, scenario: dict[str, Any]) -> None:
    captured: dict[str, str] = {}
    for request in scenario["requests"]:
        path = re.sub(
            r"\{\{([^}]+)\}\}",
            lambda m: quote(captured[m.group(1)], safe=""),
            str(request["path"]),
        )
        response = client.request(request["method"], path)
        try:
            body = api_contract_assertions.parse_body(response.text) if response.text else None
        except json.JSONDecodeError:
            body = response.text
        api_contract_assertions.assert_response(
            scenario_name=scenario["name"],
            request_id=str(request.get("id", "?")),
            expect_status=int(request["expect"]["status"]),
            expect_body=request["expect"].get("body"),
            status=response.status_code,
            body=body,
            raw_text=response.text,
            headers=dict(response.headers),
            expect_headers=request["expect"].get("headers"),
        )
        if request.get("capture") and isinstance(body, dict):
            for field_name, var_name in request["capture"].items():
                captured[var_name] = str(body[field_name])


def _seed_conn(conn: Any, dialect: str) -> None:
    ph = "?" if dialect == "sqlite" else "%s"
    q = (lambda s: f"`{s}`") if dialect == "mysql" else (lambda s: f'"{s}"')
    cur = conn.cursor()
    if dialect == "sqlite":
        cur.execute('DELETE FROM "items"')
        cur.execute('DELETE FROM "labels"')
    elif dialect == "mysql":
        cur.execute("TRUNCATE TABLE `items`")
        cur.execute("TRUNCATE TABLE `labels`")
    else:
        cur.execute('TRUNCATE TABLE "items", "labels" RESTART IDENTITY')
    item_marks = ", ".join([ph] * len(_ITEM_NAMES))
    item_cols = ", ".join(q(n) for n in _ITEM_NAMES)
    for row in _SEED["items"]:
        enriched = {"memo": None, **row, "tier": _TIER[row["tier"]]}
        cur.execute(
            f"INSERT INTO {q('items')} ({item_cols}) VALUES ({item_marks})",
            [enriched[n] for n in _ITEM_NAMES],
        )
    label_marks = ", ".join([ph] * len(_LABEL_NAMES))
    label_cols = ", ".join(q(n) for n in _LABEL_NAMES)
    for row in _SEED["labels"]:
        cur.execute(f"INSERT INTO {q('labels')} ({label_cols}) VALUES ({label_marks})", [row[n] for n in _LABEL_NAMES])
    if dialect == "mysql":
        conn.commit()


@pytest.fixture(scope="module")
def pg_served() -> Iterator[tuple[TestClient, Any]]:
    item_router = generated_router(_CORPUS / "meta.json", "Item", sort="declared")
    label_router = generated_router(_CORPUS / "meta.json", "Label", sort="declared")
    with PostgresContainer() as container:
        info = container.info()
        conn = pg8000.dbapi.connect(
            host=info.host, port=info.port, database=info.database,
            user=info.user, password=info.password,
        )
        conn.autocommit = True
        try:
            cur = conn.cursor()
            cur.execute(
                'CREATE TABLE "items" ('
                '"id" BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, '
                '"name" VARCHAR(100) COLLATE "en-x-icu" NOT NULL, '
                '"aisle" VARCHAR(40) COLLATE "en-x-icu" NOT NULL, '
                '"rank" INTEGER NOT NULL, '
                '"note" VARCHAR(100) COLLATE "en-x-icu" NULL, '
                '"memo" VARCHAR(100) COLLATE "en-x-icu" NULL, '
                '"grade" VARCHAR(10) COLLATE "en-x-icu" NOT NULL, '
                '"tier" INTEGER NOT NULL)'
            )
            cur.execute(
                'CREATE TABLE "labels" ('
                '"id" BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, '
                '"name" VARCHAR(100) COLLATE "en-x-icu" NOT NULL)'
            )
            item_repo = _SqlRepo(conn, "items", _ITEM_NAMES, _ITEM_COLS, _ITEM_NON_NULL, "postgres", decode_tier=True)
            label_repo = _SqlRepo(conn, "labels", _LABEL_NAMES, _LABEL_COLS, _LABEL_NON_NULL, "postgres")
            app = FastAPI()
            app.include_router(item_router.router)
            app.include_router(label_router.router)
            app.dependency_overrides[item_router.get_repository] = lambda: item_repo
            app.dependency_overrides[label_router.get_repository] = lambda: label_repo
            yield TestClient(app, raise_server_exceptions=False), conn
        finally:
            conn.close()


def test_postgres_default_collation_is_non_c(pg_served: tuple[TestClient, Any]) -> None:
    _, conn = pg_served
    _seed_conn(conn, "postgres")
    cur = conn.cursor()
    cur.execute('SELECT "name" FROM "items" ORDER BY "name" ASC, "id" ASC')
    assert [row[0] for row in cur.fetchall()] == ["apple", "Apricot", "banana", "Banana"]


@pytest.mark.parametrize("scenario", _SCENARIOS, ids=[s["name"] for s in _SCENARIOS])
def test_text_sort_case_postgres(pg_served: tuple[TestClient, Any], scenario: dict[str, Any]) -> None:
    client, conn = pg_served
    _seed_conn(conn, "postgres")
    _run_scenario(client, scenario)
    prove_scenario(scenario["name"], _CORPUS / "scenarios")


@pytest.mark.parametrize("collation", ["BINARY", "NOCASE"])
@pytest.mark.parametrize("scenario", _SCENARIOS, ids=[s["name"] for s in _SCENARIOS])
def test_text_sort_case_sqlite(collation: str, scenario: dict[str, Any]) -> None:
    item_router = generated_router(_CORPUS / "meta.json", "Item", sort="declared")
    label_router = generated_router(_CORPUS / "meta.json", "Label", sort="declared")
    conn = sqlite3.connect(":memory:", check_same_thread=False)
    try:
        conn.executescript(
            f'CREATE TABLE "items" ('
            f'"id" INTEGER PRIMARY KEY AUTOINCREMENT, '
            f'"name" TEXT COLLATE {collation} NOT NULL, '
            f'"aisle" TEXT COLLATE {collation} NOT NULL, '
            f'"rank" INTEGER NOT NULL, '
            f'"note" TEXT COLLATE {collation} NULL, '
            f'"memo" TEXT COLLATE {collation} NULL, '
            f'"grade" TEXT COLLATE {collation} NOT NULL, '
            f'"tier" INTEGER NOT NULL);'
            f'CREATE TABLE "labels" ('
            f'"id" INTEGER PRIMARY KEY AUTOINCREMENT, '
            f'"name" TEXT COLLATE {collation} NOT NULL);'
        )
        _seed_conn(conn, "sqlite")
        item_repo = _SqlRepo(conn, "items", _ITEM_NAMES, _ITEM_COLS, _ITEM_NON_NULL, "sqlite", decode_tier=True)
        label_repo = _SqlRepo(conn, "labels", _LABEL_NAMES, _LABEL_COLS, _LABEL_NON_NULL, "sqlite")
        app = FastAPI()
        app.include_router(item_router.router)
        app.include_router(label_router.router)
        app.dependency_overrides[item_router.get_repository] = lambda: item_repo
        app.dependency_overrides[label_router.get_repository] = lambda: label_repo
        client = TestClient(app, raise_server_exceptions=False)
        _run_scenario(client, scenario)
    finally:
        conn.close()
    prove_scenario(scenario["name"], _CORPUS / "scenarios")


def test_text_sort_case_mysql() -> None:
    """All text-sort-case scenarios on real MySQL 8.4 (utf8mb4_0900_ai_ci default collation),
    using a single tmpfs-backed container torn down immediately when this test ends."""
    item_router = generated_router(_CORPUS / "meta.json", "Item", sort="declared")
    label_router = generated_router(_CORPUS / "meta.json", "Label", sort="declared")
    with MySqlContainer() as container:
        info = container.info()
        reset_mysql(info)
        conn = connect_mysql(info)
        try:
            with conn.cursor() as cur:
                cur.execute(
                    "CREATE TABLE `items` ("
                    "`id` BIGINT AUTO_INCREMENT PRIMARY KEY, "
                    "`name` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL, "
                    "`aisle` VARCHAR(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL, "
                    "`rank` INT NOT NULL, "
                    "`note` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL, "
                    "`memo` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL, "
                    "`grade` VARCHAR(10) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL, "
                    "`tier` INT NOT NULL)"
                )
                cur.execute(
                    "CREATE TABLE `labels` ("
                    "`id` BIGINT AUTO_INCREMENT PRIMARY KEY, "
                    "`name` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL)"
                )
            conn.commit()
            _seed_conn(conn, "mysql")
            with conn.cursor() as cur:
                cur.execute("SELECT `name` FROM `items` ORDER BY `name` ASC, `id` ASC")
                assert [row[0] for row in cur.fetchall()] == ["apple", "Apricot", "banana", "Banana"]

            item_repo = _SqlRepo(conn, "items", _ITEM_NAMES, _ITEM_COLS, _ITEM_NON_NULL, "mysql", decode_tier=True)
            label_repo = _SqlRepo(conn, "labels", _LABEL_NAMES, _LABEL_COLS, _LABEL_NON_NULL, "mysql")
            app = FastAPI()
            app.include_router(item_router.router)
            app.include_router(label_router.router)
            app.dependency_overrides[item_router.get_repository] = lambda: item_repo
            app.dependency_overrides[label_router.get_repository] = lambda: label_repo
            client = TestClient(app, raise_server_exceptions=False)
            for scenario in _SCENARIOS:
                _seed_conn(conn, "mysql")
                _run_scenario(client, scenario)
                prove_scenario(scenario["name"], _CORPUS / "scenarios")
        finally:
            conn.close()
