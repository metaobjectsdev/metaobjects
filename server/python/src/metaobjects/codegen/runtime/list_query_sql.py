"""A parsed list query as Postgres SQL, for a repository written over a DB-API driver.

Placeholders are ``%s`` (pg8000, psycopg). Only columns named by *columns* reach the text, and
every value is a bound parameter. Nulls sort as larger than any value.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from .list_query import FilterAnd, FilterLeaf, FilterNode, ListQuery

_COMPARISONS = {"eq": "=", "ne": "<>", "gt": ">", "gte": ">=", "lt": "<", "lte": "<=", "like": "LIKE"}
_ORDERS = {"asc": "ASC NULLS LAST", "desc": "DESC NULLS FIRST"}


@dataclass(frozen=True)
class ListSql:
    #: ``""`` or ``" WHERE ..."``.
    where: str = ""
    params: list[Any] = field(default_factory=list)
    #: ``""`` or ``" ORDER BY ..."``.
    order_by: str = ""


def _column(columns: Mapping[str, str], name: str) -> str:
    return '"' + columns[name].replace('"', '""') + '"'


def _condition(node: FilterNode, columns: Mapping[str, str], params: list[Any]) -> str:
    if isinstance(node, FilterLeaf):
        column = _column(columns, node.field)
        if node.op == "isNull":
            return f"{column} IS NULL" if node.value else f"{column} IS NOT NULL"
        if node.op == "in":
            params.extend(node.value)
            return f"{column} IN ({', '.join(['%s'] * len(node.value))})"
        params.append(node.value)
        return f"{column} {_COMPARISONS[node.op]} %s"
    joiner = " AND " if isinstance(node, FilterAnd) else " OR "
    return "(" + joiner.join(_condition(n, columns, params) for n in node.nodes) + ")"


def render_list_sql(query: ListQuery, columns: Mapping[str, str]) -> ListSql:
    """The ``WHERE`` and ``ORDER BY`` of *query*; *columns* maps field name to column name.
    ``limit`` and ``offset`` are left to the caller."""
    params: list[Any] = []
    conditions: list[str] = []
    if query.filter is not None:
        conditions.append(_condition(query.filter, columns, params))
    if query.search is not None:
        matches = [f"{_column(columns, f)} ILIKE %s" for f in query.search.fields]
        params.extend([f"%{query.search.term}%"] * len(matches))
        conditions.append("(" + " OR ".join(matches) + ")")
    order = ", ".join(f"{_column(columns, s.field)} {_ORDERS[s.order]}" for s in query.sort)
    return ListSql(
        where=" WHERE " + " AND ".join(conditions) if conditions else "",
        params=params,
        order_by=" ORDER BY " + order if order else "",
    )
