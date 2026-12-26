"""Unknown filter and sort names are refused by ObjectManagerDb before any SQL is sent.

Before this fix, both ``_compile_filter`` and the ``sort`` loop in ``ObjectManagerDb.find_many``
fell back to quoting the raw name when ``entity.find_field`` returned ``None``, so a mistyped or
renamed field reached SQL as a quoted column. Now:

* A name that matches a field of the object (own or inherited), or that is the exact physical
  database column of one of its fields, resolves to that field and encodes its filter values
  through that field's codec.
* Any other name raises ``ValueError`` before any driver call, naming the object's full name,
  the name given, and whether it was a filter or a sort — with no spelling guesses.
* Nested ``and`` and ``or`` filters are checked recursively.
* Through a generated FastAPI router, unknown names keep the API contract's 400 refusals and
  never turn into a 500 even when a name passes the route allowlist and reaches ObjectManagerDb.
"""
from __future__ import annotations

import datetime as _dt
import importlib.util
import json
import sqlite3
import sys
import uuid
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from metaobjects import load_string
from metaobjects.codegen.generators.entity_model import render_entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import render_filter_allowlist
from metaobjects.codegen.generators.router_generator import render_router
from metaobjects.codegen.runtime.filter_parser import FilterPredicate
from metaobjects.codegen.runtime.list_query import FilterLeaf, ListQuery
from metaobjects.codegen.runtime.m2m_codegen import build_object_index
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.naming import NamingRules
from metaobjects.runtime import ObjectManagerDb, SqliteDriver
from metaobjects.runtime.drivers import SelectResult
from metaobjects.shared.base_types import TYPE_OBJECT

_MODEL = {
    "metadata.root": {
        "package": "acme::sales",
        "children": [
            {
                "object.entity": {
                    "name": "BaseRecord",
                    "abstract": True,
                    "children": [
                        {"field.long": {"name": "id"}},
                        {"field.timestamp": {"name": "createdAt"}},
                        {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                    ],
                }
            },
            {
                "object.entity": {
                    "name": "Order",
                    "extends": "BaseRecord",
                    "children": [
                        {"source.rdb": {"@table": "orders"}},
                        {"field.string": {"name": "title", "@filterable": True}},
                        {
                            "field.enum": {
                                "name": "status",
                                "@column": "order_status",
                                "@filterable": True,
                                "@values": ["DRAFT", "PUBLISHED"],
                                "@intValueMap": {"DRAFT": 0, "PUBLISHED": 1},
                            }
                        },
                        {"dimension.attribute": {"name": "status", "@of": "Order.status"}},
                        {"measure.aggregate": {"name": "orderCount", "@agg": "count", "@of": "Order.id"}},
                    ],
                }
            },
            {
                "object.report": {
                    "name": "OrderSummary",
                    "@from": "Order",
                    "@dimensions": ["status"],
                    "@measures": ["orderCount"],
                    "children": [
                        {"source.rdb": {"@kind": "view", "@view": "v_order_summary"}},
                    ],
                }
            },
            {
                "object.entity": {
                    "name": "Auth",
                    "@discriminator": "kind",
                    "children": [
                        {"source.rdb": {"@table": "auths"}},
                        {"field.long": {"name": "id"}},
                        {"field.string": {"name": "kind", "@filterable": True}},
                        {"field.string": {"name": "reference", "@filterable": True}},
                        {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                    ],
                }
            },
            {
                "object.entity": {
                    "name": "BridgeAuth",
                    "extends": "Auth",
                    "@discriminatorValue": "Bridge",
                    "children": [
                        {"field.int": {"name": "bridgeLevel", "@filterable": True}},
                    ],
                }
            },
            {
                "object.entity": {
                    "name": "CouponAuth",
                    "extends": "Auth",
                    "@discriminatorValue": "Coupon",
                    "children": [
                        {"field.string": {"name": "couponCode", "@filterable": True}},
                    ],
                }
            },
        ],
    }
}

_BARENAME_MODEL = {
    "metadata.root": {
        "children": [
            {
                "object.entity": {
                    "name": "Item",
                    "children": [
                        {"source.rdb": {"@table": "items"}},
                        {"field.long": {"name": "id"}},
                        {"field.string": {"name": "label"}},
                        {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                    ],
                }
            }
        ]
    }
}


class RecordingDriver:
    """Records every SQL statement sent; fails loudly on unexpected writes."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, tuple[Any, ...]]] = []

    def select(self, sql: str, params: tuple[Any, ...] = ()) -> SelectResult:
        self.calls.append(("select", sql, params))
        return SelectResult([], {})

    def scalar(self, sql: str, params: tuple[Any, ...] = ()) -> Any:
        self.calls.append(("scalar", sql, params))
        return 0

    def insert_returning(self, sql: str, params: tuple[Any, ...] = ()) -> SelectResult:
        self.calls.append(("insert", sql, params))
        return SelectResult([{"id": 1}], {})

    def update_returning(self, sql: str, params: tuple[Any, ...] = ()) -> SelectResult:
        self.calls.append(("update", sql, params))
        return SelectResult([{"id": 1}], {})

    def execute_rowcount(self, sql: str, params: tuple[Any, ...] = ()) -> int:
        self.calls.append(("execute", sql, params))
        return 0


def _om(model: dict[str, Any] = _MODEL, *, columns: str = "snake_case") -> tuple[ObjectManagerDb, RecordingDriver]:
    result = load_string(json.dumps(model))
    assert result.errors == [], [e.message for e in result.errors]
    result.root.naming = NamingRules(columns=columns)
    drv = RecordingDriver()
    return ObjectManagerDb(result.root, drv), drv  # type: ignore[arg-type]


# --- Refusal of unknown filter names --------------------------------------------------------


@pytest.mark.parametrize(
    "flt",
    [
        {"bogus": "x"},
        {"bogus": {"eq": "x"}},
        {"bogus": {"isNull": True}},
        {"bogus": {"in": ["a", "b"]}},
        {"and": [{"title": "ok"}, {"bogus": "x"}]},
        {"or": [{"title": "ok"}, {"bogus": {"eq": "x"}}]},
        {"and": [{"title": "ok"}, {"or": [{"id": 1}, {"bogus": {"gt": 5}}]}]},
        {"and": [{"title": "ok"}], "bogus": "x"},
    ],
)
def test_find_many_refuses_unknown_filter_before_sql(flt: dict[str, Any]) -> None:
    om, drv = _om()
    with pytest.raises(ValueError) as exc:
        om.find_many("Order", flt)
    msg = str(exc.value)
    assert "acme::sales::Order" in msg
    assert "bogus" in msg
    assert "filter" in msg.lower()
    assert drv.calls == []


@pytest.mark.parametrize(
    "flt",
    [
        {"bogus": "x"},
        {"and": [{"title": "ok"}, {"bogus": "x"}]},
        {"or": [{"title": "ok"}, {"bogus": {"eq": "x"}}]},
    ],
)
def test_count_refuses_unknown_filter_before_sql(flt: dict[str, Any]) -> None:
    om, drv = _om()
    with pytest.raises(ValueError) as exc:
        om.count("Order", flt)
    msg = str(exc.value)
    assert "acme::sales::Order" in msg
    assert "bogus" in msg
    assert "filter" in msg.lower()
    assert drv.calls == []


def test_filter_error_makes_no_spelling_guesses() -> None:
    om, drv = _om()
    with pytest.raises(ValueError) as exc:
        om.find_many("Order", {"titl": "x"})
    msg = str(exc.value)
    assert "acme::sales::Order" in msg
    assert "titl" in msg
    assert "filter" in msg.lower()
    assert "title" not in msg
    assert "did you mean" not in msg.lower()
    assert drv.calls == []


# --- Refusal of unknown sort names ----------------------------------------------------------


@pytest.mark.parametrize(
    "sort",
    [
        [("bogus", "asc")],
        [("title", "asc"), ("bogus", "desc")],
    ],
)
def test_find_many_refuses_unknown_sort_before_sql(sort: list[tuple[str, str]]) -> None:
    om, drv = _om()
    with pytest.raises(ValueError) as exc:
        om.find_many("Order", sort=sort)
    msg = str(exc.value)
    assert "acme::sales::Order" in msg
    assert "bogus" in msg
    assert "sort" in msg.lower()
    assert drv.calls == []


def test_sort_error_makes_no_spelling_guesses() -> None:
    om, drv = _om()
    with pytest.raises(ValueError) as exc:
        om.find_many("Order", sort=[("titl", "asc")])
    msg = str(exc.value)
    assert "acme::sales::Order" in msg
    assert "titl" in msg
    assert "sort" in msg.lower()
    assert "title" not in msg
    assert "did you mean" not in msg.lower()
    assert drv.calls == []


def test_packageless_entity_uses_its_full_name() -> None:
    om, drv = _om(_BARENAME_MODEL)
    with pytest.raises(ValueError) as exc:
        om.find_many("Item", {"missing": 1})
    msg = str(exc.value)
    assert "Item" in msg
    assert "missing" in msg
    assert "filter" in msg.lower()
    assert drv.calls == []


def test_report_refuses_unknown_filter_and_sort_before_sql() -> None:
    om, drv = _om()
    with pytest.raises(ValueError) as exc_f:
        om.find_many("OrderSummary", {"nope": 1})
    assert "acme::sales::OrderSummary" in str(exc_f.value)
    assert "nope" in str(exc_f.value)
    assert "filter" in str(exc_f.value).lower()
    with pytest.raises(ValueError) as exc_s:
        om.find_many("OrderSummary", sort=[("nope", "desc")])
    assert "acme::sales::OrderSummary" in str(exc_s.value)
    assert "nope" in str(exc_s.value)
    assert "sort" in str(exc_s.value).lower()
    assert drv.calls == []


def test_tph_subtype_refuses_sibling_subtype_field() -> None:
    om, drv = _om()
    with pytest.raises(ValueError) as exc:
        om.find_many("BridgeAuth", {"couponCode": "SAVE10"})
    msg = str(exc.value)
    assert "acme::sales::BridgeAuth" in msg
    assert "couponCode" in msg
    assert "filter" in msg.lower()
    assert drv.calls == []


# --- Valid `or` combinator works ------------------------------------------------------------


def test_valid_or_filter_compiles_with_both_branches() -> None:
    om, drv = _om()
    om.find_many("Order", {"or": [{"title": "a"}, {"status": "PUBLISHED"}]})
    assert len(drv.calls) == 1
    _, sql, params = drv.calls[0]
    assert '("title" = %s) OR ("order_status" = %s)' in sql
    assert params == ("a", 1)


def test_valid_or_filter_runs_against_sqlite() -> None:
    result = load_string(json.dumps(_MODEL))
    assert result.errors == []
    result.root.naming = NamingRules(columns="snake_case")
    conn = sqlite3.connect(":memory:")
    conn.execute(
        'CREATE TABLE "orders" ("id" INTEGER PRIMARY KEY, "created_at" TEXT, "title" TEXT, "order_status" INTEGER)'
    )
    conn.execute(
        'INSERT INTO "orders" VALUES (1, "2026-01-01T00:00:00Z", "alpha", 0), '
        '(2, "2026-01-02T00:00:00Z", "beta", 1), (3, "2026-01-03T00:00:00Z", "gamma", 0)'
    )
    om = ObjectManagerDb(result.root, SqliteDriver(conn))
    rows = om.find_many(
        "Order",
        {"or": [{"title": "alpha"}, {"order_status": "PUBLISHED"}]},
        sort=[("id", "asc")],
    )
    assert [r["id"] for r in rows] == [1, 2]
    assert om.count("Order", {"or": [{"title": "alpha"}, {"order_status": "PUBLISHED"}]}) == 2


# --- Exact physical column names still work and encode like their field ---------------------


def test_exact_declared_column_name_works_and_encodes_like_its_field() -> None:
    om, drv = _om()
    om.find_many("Order", {"order_status": "PUBLISHED"}, sort=[("order_status", "desc")])
    assert len(drv.calls) == 1
    _, sql, params = drv.calls[0]
    assert '"order_status" = %s' in sql
    assert 'ORDER BY "order_status" DESC NULLS FIRST' in sql
    # Mapped to field `status`, so @intValueMap encoded "PUBLISHED" -> 1.
    assert params == (1,)


def test_exact_declared_column_name_with_in_op_and_count() -> None:
    om, drv = _om()
    om.count("Order", {"order_status": {"in": ["DRAFT", "PUBLISHED"]}})
    assert len(drv.calls) == 1
    _, sql, params = drv.calls[0]
    assert '"order_status" IN (%s, %s)' in sql
    assert params == (0, 1)


def test_exact_strategy_column_name_on_inherited_field_encodes_like_its_field() -> None:
    om, drv = _om(columns="snake_case")
    om.find_many("Order", {"created_at": {"gte": "2026-01-01T00:00:00Z"}}, sort=[("created_at", "asc")])
    assert len(drv.calls) == 1
    _, sql, params = drv.calls[0]
    assert '"created_at" >= %s' in sql
    assert 'ORDER BY "created_at" ASC NULLS LAST' in sql
    assert params == (_dt.datetime(2026, 1, 1, 0, 0, tzinfo=_dt.timezone.utc),)


# --- Writes also refuse unknown fields before SQL -------------------------------------------


def test_create_and_update_refuse_unknown_fields_before_sql() -> None:
    om, drv = _om()
    with pytest.raises(ValueError, match="bogus"):
        om.create("Order", {"bogus": "x"})
    with pytest.raises(ValueError, match="bogus"):
        om.insert_preserving("Order", {"bogus": "x"})
    with pytest.raises(ValueError, match="bogus"):
        om.update("Order", 1, {"bogus": "x"})
    assert drv.calls == []


# --- Generated Python routes stay 400 (never 500) -------------------------------------------


def _build_generated_app(
    om: ObjectManagerDb,
    entity_name: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    use_list_query: bool = False,
) -> TestClient:
    root = om._root
    objects = [c for c in root.children() if c.type == TYPE_OBJECT and isinstance(c, MetaObject)]
    index = build_object_index(objects)
    target = next(o for o in objects if o.name == entity_name)

    pkg_name = f"genunk_{uuid.uuid4().hex[:8]}"
    pkg_dir = tmp_path / pkg_name
    pkg_dir.mkdir()
    (pkg_dir / "__init__.py").write_text("")
    snake = entity_name.lower()
    (pkg_dir / f"{snake}_filter_allowlist.py").write_text(render_filter_allowlist(target, index) or "")
    for o in objects:
        if o.sub_type == "entity":
            (pkg_dir / f"{o.name}.py").write_text(render_entity_model(o, index))
    (pkg_dir / f"{snake}_router.py").write_text(render_router(target, index) or "")

    monkeypatch.syspath_prepend(str(tmp_path))
    pkg_spec = importlib.util.spec_from_file_location(
        pkg_name, pkg_dir / "__init__.py", submodule_search_locations=[str(pkg_dir)]
    )
    assert pkg_spec is not None and pkg_spec.loader is not None
    pkg_mod = importlib.util.module_from_spec(pkg_spec)
    monkeypatch.setitem(sys.modules, pkg_name, pkg_mod)
    pkg_spec.loader.exec_module(pkg_mod)

    spec = importlib.util.spec_from_file_location(
        f"{pkg_name}.{snake}_router", pkg_dir / f"{snake}_router.py"
    )
    assert spec is not None and spec.loader is not None
    router_mod = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, f"{pkg_name}.{snake}_router", router_mod)
    spec.loader.exec_module(router_mod)

    if entity_name == "Auth":
        subtype_entity = {"Bridge": "BridgeAuth", "Coupon": "CouponAuth"}

        if use_list_query:
            class _TphListQueryRepo:
                def list_query(self, subtype: str | None, query: ListQuery) -> list[Any]:
                    ent = subtype_entity[subtype] if subtype is not None else "Auth"
                    flt = (
                        {query.filter.field: {query.filter.op: query.filter.value}}
                        if isinstance(query.filter, FilterLeaf)
                        else None
                    )
                    order = [(s.field, s.order) for s in query.sort] or None
                    return om.find_many(ent, flt, sort=order, limit=query.limit, offset=query.offset)

                def count_query(self, subtype: str | None, query: ListQuery) -> int:
                    ent = subtype_entity[subtype] if subtype is not None else "Auth"
                    flt = (
                        {query.filter.field: {query.filter.op: query.filter.value}}
                        if isinstance(query.filter, FilterLeaf)
                        else None
                    )
                    return om.count(ent, flt)

            repo: Any = _TphListQueryRepo()
        else:
            class _TphRepo:
                def list(self, subtype: str | None, limit: int, offset: int, sort: Any, filters: list[FilterPredicate]) -> list[Any]:
                    ent = subtype_entity[subtype] if subtype is not None else "Auth"
                    flt = {"and": [{p.field: {p.op: p.value}} for p in filters]} if filters else None
                    order = [(sort.field, sort.direction)] if sort is not None else None
                    return om.find_many(ent, flt, sort=order, limit=limit, offset=offset)

                def count(self, subtype: str | None, filters: list[FilterPredicate]) -> int:
                    ent = subtype_entity[subtype] if subtype is not None else "Auth"
                    flt = {"and": [{p.field: {p.op: p.value}} for p in filters]} if filters else None
                    return om.count(ent, flt)

            repo = _TphRepo()
    else:
        class _Repo:
            def list(self, limit: int, offset: int, sort: Any, filters: list[FilterPredicate]) -> list[Any]:
                flt = {"and": [{p.field: {p.op: p.value}} for p in filters]} if filters else None
                order = [(sort.field, sort.direction)] if sort is not None else None
                return om.find_many(entity_name, flt, sort=order, limit=limit, offset=offset)

            def count(self, filters: list[FilterPredicate]) -> int:
                flt = {"and": [{p.field: {p.op: p.value}} for p in filters]} if filters else None
                return om.count(entity_name, flt)

        repo = _Repo()

    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[router_mod.get_repository] = lambda: repo
    return TestClient(app, raise_server_exceptions=False)


def test_generated_route_keeps_its_own_400_refusals_for_unknown_names(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    om, drv = _om()
    client = _build_generated_app(om, "Order", tmp_path, monkeypatch)

    r_filter = client.get("/api/orders?filter[bogus][eq]=x")
    assert r_filter.status_code == 400
    assert r_filter.json()["error"] == "invalid_filter_field"
    assert r_filter.json()["field"] == "bogus"

    r_sort = client.get("/api/orders?sort=bogus:asc")
    assert r_sort.status_code == 400
    assert r_sort.json()["error"] == "invalid_sort"
    assert r_sort.json()["field"] == "bogus"
    assert drv.calls == []


@pytest.mark.parametrize("use_list_query", [False, True])
def test_unknown_name_reaching_runtime_through_generated_route_is_400_not_500(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, use_list_query: bool
) -> None:
    """In a TPH router the route allowlist is the union of all subtypes' fields, so a sibling
    subtype's field passes parse_list_query and reaches ObjectManagerDb on the subtype route.
    It must still answer 400 (never 500) and send no SQL."""
    om, drv = _om()
    client = _build_generated_app(om, "Auth", tmp_path, monkeypatch, use_list_query=use_list_query)

    r_filter = client.get("/api/auths/bridge?filter[couponCode][eq]=SAVE10&withCount=1")
    assert r_filter.status_code == 400
    assert r_filter.json()["error"] == "invalid_filter_field"
    assert r_filter.json()["field"] == "couponCode"

    r_sort = client.get("/api/auths/bridge?sort=couponCode:asc&withCount=1")
    assert r_sort.status_code == 400
    assert r_sort.json()["error"] == "invalid_sort"
    assert r_sort.json()["field"] == "couponCode"
    assert drv.calls == []
