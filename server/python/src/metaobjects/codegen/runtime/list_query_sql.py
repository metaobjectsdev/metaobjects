"""A parsed list query as Postgres SQL, for a repository written over a DB-API driver.

Placeholders are ``%s`` (pg8000, psycopg). Only columns named by *columns* reach the text, and
every value is a bound parameter. Nulls sort as larger than any value.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from string import ascii_uppercase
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

_COMPARISONS = {"eq": "=", "ne": "<>", "gt": ">", "gte": ">=", "lt": "<", "lte": "<="}
_ORDERS = {"asc": "ASC NULLS LAST", "desc": "DESC NULLS FIRST"}


def _normalize_like_pattern(pattern: str) -> str:
    """Prepare a contract ``like`` pattern for SQL ``LIKE ... ESCAPE '\\'``."""
    out: list[str] = []
    i = 0
    n = len(pattern)
    while i < n:
        ch = pattern[i]
        if ch == "\\":
            if i + 1 < n and pattern[i + 1] in "%_\\":
                out.append("\\" + pattern[i + 1])
                i += 2
            else:
                out.append("\\\\")
                i += 1
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def _like_to_glob(pattern: str) -> str:
    """Translate a contract ``like`` pattern to a case-sensitive SQLite ``GLOB`` pattern."""
    out: list[str] = []
    i = 0
    n = len(pattern)
    while i < n:
        ch = pattern[i]
        if ch == "\\":
            if i + 1 < n and pattern[i + 1] in "%_\\":
                out.append(pattern[i + 1])
                i += 2
            else:
                out.append("\\")
                i += 1
        elif ch == "%":
            out.append("*")
            i += 1
        elif ch == "_":
            out.append("?")
            i += 1
        elif ch in "*?[":
            out.append(f"[{ch}]")
            i += 1
        else:
            out.append(ch)
            i += 1
    return "".join(out)


@dataclass(frozen=True)
class ListSql:
    #: ``""`` or ``" WHERE ..."``.
    where: str = ""
    params: list[Any] = field(default_factory=list)
    #: ``""`` or ``" ORDER BY ..."``.
    order_by: str = ""


def _column(columns: Mapping[str, str], name: str, dialect: str = "postgres") -> str:
    if dialect == "mysql":
        return "`" + columns[name].replace("`", "``") + "`"
    return '"' + columns[name].replace('"', '""') + '"'


def _placeholder(dialect: str) -> str:
    return "?" if dialect == "sqlite" else "%s"


def _fold_ascii(operand: str, dialect: str) -> str:
    """*operand* with A to Z in lower case and every other character unchanged."""
    if dialect == "sqlite":
        return f"LOWER({operand})"
    if dialect == "mysql":
        for letter in ascii_uppercase:
            operand = f"REPLACE({operand}, '{letter}', '{letter.lower()}')"
        return operand
    return f'LOWER({operand} COLLATE "C")'


def _sort_expr(col: str, text_case: str | None, dialect: str) -> str:
    if text_case is None:
        return col
    insensitive = text_case == "insensitive"
    operand = _fold_ascii(col, dialect) if insensitive else col
    if dialect == "sqlite":
        return f"{operand} COLLATE BINARY"
    if dialect == "mysql":
        return f"{operand} COLLATE utf8mb4_bin"
    return operand if insensitive else f'{operand} COLLATE "C"'


def _bound_sort_param(text_case: str | None, dialect: str) -> str:
    ph = _placeholder(dialect)
    if text_case is None:
        return ph
    if dialect == "postgres":
        ph = f"CAST({ph} AS TEXT)"
    return _sort_expr(ph, text_case, dialect)


def _order_term(col: str, key: ListSort, dialect: str) -> str:
    expr = _sort_expr(col, key.text_case, dialect)
    if dialect == "mysql":
        direction = "ASC" if key.order == "asc" else "DESC"
        return f"({col} IS NULL) {direction}, {expr} {direction}"
    return f"{expr} {_ORDERS[key.order]}"


def _bound(name: str, value: Any, stored: Mapping[str, Mapping[str, int]]) -> Any:
    numbers = stored.get(name)
    return value if numbers is None else numbers[value]


def _condition(
    node: FilterNode,
    columns: Mapping[str, str],
    stored: Mapping[str, Mapping[str, int]],
    params: list[Any],
    dialect: str = "postgres",
) -> str:
    ph = _placeholder(dialect)
    if isinstance(node, FilterLeaf):
        column = _column(columns, node.field, dialect)
        if node.op == "isNull":
            return f"{column} IS NULL" if node.value else f"{column} IS NOT NULL"
        if node.op == "in":
            params.extend(_bound(node.field, v, stored) for v in node.value)
            return f"{column} IN ({', '.join([ph] * len(node.value))})"
        if node.op == "like":
            pattern = str(node.value)
            if dialect == "sqlite":
                params.append(_like_to_glob(pattern))
                return f"{column} GLOB {ph}"
            params.append(_normalize_like_pattern(pattern))
            if dialect == "mysql":
                return f"{column} LIKE {ph} COLLATE utf8mb4_bin ESCAPE '\\\\'"
            return f"{column} LIKE {ph} ESCAPE '\\'"
        params.append(_bound(node.field, node.value, stored))
        return f"{column} {_COMPARISONS[node.op]} {ph}"
    joiner = " AND " if isinstance(node, FilterAnd) else " OR "
    return "(" + joiner.join(_condition(n, columns, stored, params, dialect) for n in node.nodes) + ")"


def _keyset_condition(
    keys: Sequence[ListSort],
    values: Sequence[Any],
    columns: Mapping[str, str],
    non_null_fields: frozenset[str],
    params: list[Any],
    dialect: str = "postgres",
) -> str:
    """Disjunctive keyset predicate matching nulls-as-larger (ASC NULLS LAST, DESC NULLS FIRST)."""
    start = len(params)
    branches: list[str] = []
    for i, (key, val) in enumerate(zip(keys, values)):
        raw_col = _column(columns, key.field, dialect)
        col = _sort_expr(raw_col, key.text_case, dialect)
        rhs = _bound_sort_param(key.text_case, dialect)
        if key.order == "asc" and val is None:
            # In ASC NULLS LAST nothing is strictly larger than NULL; only deeper tie-break keys can step.
            continue
        conjuncts: list[str] = []
        branch_params: list[Any] = []
        for prev_key, prev_val in zip(keys[:i], values[:i]):
            prev_raw = _column(columns, prev_key.field, dialect)
            if prev_val is None:
                conjuncts.append(f"{prev_raw} IS NULL")
            else:
                prev_col = _sort_expr(prev_raw, prev_key.text_case, dialect)
                prev_rhs = _bound_sort_param(prev_key.text_case, dialect)
                conjuncts.append(f"{prev_col} = {prev_rhs}")
                branch_params.append(prev_val)
        if key.order == "asc":
            # val is not None here
            if key.field in non_null_fields:
                conjuncts.append(f"{col} > {rhs}")
            else:
                conjuncts.append(f"({col} > {rhs} OR {raw_col} IS NULL)")
            branch_params.append(val)
        else:
            # desc (NULLS FIRST)
            if val is None:
                conjuncts.append(f"{raw_col} IS NOT NULL")
            else:
                conjuncts.append(f"{col} < {rhs}")
                branch_params.append(val)
        params.extend(branch_params)
        branches.append("(" + " AND ".join(conjuncts) + ")")
    if not branches:
        return "1 = 0"
    body = "(" + " OR ".join(branches) + ")"
    if len(keys) > 1:
        first_key, first_val = keys[0], values[0]
        first_raw = _column(columns, first_key.field, dialect)
        first_col = _sort_expr(first_raw, first_key.text_case, dialect)
        first_rhs = _bound_sort_param(first_key.text_case, dialect)
        if first_val is None:
            if first_key.order == "asc":
                return f"({first_raw} IS NULL AND {body})"
        elif first_key.order == "desc":
            params.insert(start, first_val)
            return f"({first_col} <= {first_rhs} AND {body})"
        elif first_key.field in non_null_fields:
            params.insert(start, first_val)
            return f"({first_col} >= {first_rhs} AND {body})"
    return body


def render_list_sql(
    query: ListQuery,
    columns: Mapping[str, str],
    *,
    identity: Sequence[str] = (),
    non_null_fields: frozenset[str] = frozenset(),
    include_after: bool = True,
    dialect: str = "postgres",
) -> ListSql:
    """The ``WHERE`` and ``ORDER BY`` of *query*; *columns* maps field name to column name.
    ``limit`` and ``offset`` are left to the caller. Pass ``include_after=False`` for ``COUNT(*)``
    so ``total`` ignores ``after``."""
    params: list[Any] = []
    conditions: list[str] = []
    ph = _placeholder(dialect)
    if query.filter is not None:
        conditions.append(_condition(query.filter, columns, query.stored, params, dialect))
    if query.search is not None:
        if dialect == "postgres":
            matches = [f"{_column(columns, f, dialect)} ILIKE {ph}" for f in query.search.fields]
        elif dialect == "mysql":
            matches = [f"LOWER({_column(columns, f, dialect)}) LIKE LOWER({ph})" for f in query.search.fields]
        else:
            matches = [f"{_column(columns, f, dialect)} LIKE {ph}" for f in query.search.fields]
        params.extend([f"%{query.search.term}%"] * len(matches))
        conditions.append("(" + " OR ".join(matches) + ")")
    keys = effective_sort(query.sort, identity)
    if include_after and query.after is not None:
        decoded = decode_marker(query.after, query.sort, identity, non_null_fields)
        values = [None if v is None else _bound(k.field, v, query.stored) for k, v in zip(keys, decoded)]
        conditions.append(_keyset_condition(keys, values, columns, non_null_fields | frozenset(identity), params, dialect))
    order = ", ".join(_order_term(_column(columns, s.field, dialect), s, dialect) for s in keys)
    return ListSql(
        where=" WHERE " + " AND ".join(conditions) if conditions else "",
        params=params,
        order_by=" ORDER BY " + order if order else "",
    )
