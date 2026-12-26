"""A parsed list query as Postgres SQL, for a repository written over a DB-API driver.

Placeholders are ``%s`` (pg8000, psycopg). Only columns named by *columns* reach the text, and
every value is a bound parameter. Nulls sort as larger than any value.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from .list_query import (
    FilterAnd,
    FilterLeaf,
    FilterNode,
    ListQuery,
    ListSort,
    decode_marker,
    effective_sort,
)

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


def _bound(name: str, value: Any, stored: Mapping[str, Mapping[str, int]]) -> Any:
    numbers = stored.get(name)
    return value if numbers is None else numbers[value]


def _condition(
    node: FilterNode,
    columns: Mapping[str, str],
    stored: Mapping[str, Mapping[str, int]],
    params: list[Any],
) -> str:
    if isinstance(node, FilterLeaf):
        column = _column(columns, node.field)
        if node.op == "isNull":
            return f"{column} IS NULL" if node.value else f"{column} IS NOT NULL"
        if node.op == "in":
            params.extend(_bound(node.field, v, stored) for v in node.value)
            return f"{column} IN ({', '.join(['%s'] * len(node.value))})"
        params.append(_bound(node.field, node.value, stored))
        return f"{column} {_COMPARISONS[node.op]} %s"
    joiner = " AND " if isinstance(node, FilterAnd) else " OR "
    return "(" + joiner.join(_condition(n, columns, stored, params) for n in node.nodes) + ")"


def _keyset_condition(
    keys: Sequence[ListSort],
    values: Sequence[Any],
    columns: Mapping[str, str],
    non_null_fields: frozenset[str],
    params: list[Any],
) -> str:
    """Disjunctive keyset predicate matching nulls-as-larger (ASC NULLS LAST, DESC NULLS FIRST)."""
    start = len(params)
    branches: list[str] = []
    for i, (key, val) in enumerate(zip(keys, values)):
        col = _column(columns, key.field)
        if key.order == "asc" and val is None:
            # In ASC NULLS LAST nothing is strictly larger than NULL; only deeper tie-break keys can step.
            continue
        conjuncts: list[str] = []
        branch_params: list[Any] = []
        for prev_key, prev_val in zip(keys[:i], values[:i]):
            prev_col = _column(columns, prev_key.field)
            if prev_val is None:
                conjuncts.append(f"{prev_col} IS NULL")
            else:
                conjuncts.append(f"{prev_col} = %s")
                branch_params.append(prev_val)
        if key.order == "asc":
            # val is not None here
            if key.field in non_null_fields:
                conjuncts.append(f"{col} > %s")
            else:
                conjuncts.append(f"({col} > %s OR {col} IS NULL)")
            branch_params.append(val)
        else:
            # desc (NULLS FIRST)
            if val is None:
                conjuncts.append(f"{col} IS NOT NULL")
            else:
                conjuncts.append(f"{col} < %s")
                branch_params.append(val)
        params.extend(branch_params)
        branches.append("(" + " AND ".join(conjuncts) + ")")
    if not branches:
        return "1 = 0"
    body = "(" + " OR ".join(branches) + ")"
    if len(keys) > 1:
        first_key, first_val = keys[0], values[0]
        first_col = _column(columns, first_key.field)
        if first_val is None:
            if first_key.order == "asc":
                return f"({first_col} IS NULL AND {body})"
        elif first_key.order == "desc":
            params.insert(start, first_val)
            return f"({first_col} <= %s AND {body})"
        elif first_key.field in non_null_fields:
            params.insert(start, first_val)
            return f"({first_col} >= %s AND {body})"
    return body


def render_list_sql(
    query: ListQuery,
    columns: Mapping[str, str],
    *,
    identity: Sequence[str] = (),
    non_null_fields: frozenset[str] = frozenset(),
    include_after: bool = True,
) -> ListSql:
    """The ``WHERE`` and ``ORDER BY`` of *query*; *columns* maps field name to column name.
    ``limit`` and ``offset`` are left to the caller. Pass ``include_after=False`` for ``COUNT(*)``
    so ``total`` ignores ``after``."""
    params: list[Any] = []
    conditions: list[str] = []
    if query.filter is not None:
        conditions.append(_condition(query.filter, columns, query.stored, params))
    if query.search is not None:
        matches = [f"{_column(columns, f)} ILIKE %s" for f in query.search.fields]
        params.extend([f"%{query.search.term}%"] * len(matches))
        conditions.append("(" + " OR ".join(matches) + ")")
    keys = effective_sort(query.sort, identity)
    if include_after and query.after is not None:
        decoded = decode_marker(query.after, query.sort, identity, non_null_fields)
        values = [None if v is None else _bound(k.field, v, query.stored) for k, v in zip(keys, decoded)]
        conditions.append(_keyset_condition(keys, values, columns, non_null_fields | frozenset(identity), params))
    order = ", ".join(f"{_column(columns, s.field)} {_ORDERS[s.order]}" for s in keys)
    return ListSql(
        where=" WHERE " + " AND ".join(conditions) if conditions else "",
        params=params,
        order_by=" ORDER BY " + order if order else "",
    )
