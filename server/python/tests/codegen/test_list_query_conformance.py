"""``fixtures/list-query-conformance``: query string in, parsed list query or 400 body out.

The rules are the ``_LIST_RULES`` the routes generator emits for the corpus entity, with
``sort="declared"`` (the corpus pins the declared sort allowlist).
"""
from __future__ import annotations

import json
from typing import Any

import pytest

from metaobjects.codegen.runtime.list_query import (
    FilterAnd,
    FilterLeaf,
    FilterNode,
    ListQuery,
    ListQueryRefusal,
    parse_list_query,
)

from tests.integration.list_query_app import fixture_dir, generated_router
from tests.proof import prove_case

_CORPUS = fixture_dir("list-query-conformance")
_CASES = json.loads((_CORPUS / "cases.json").read_text())["cases"]
_RULES = generated_router(_CORPUS / "meta.json", "Ticket", sort="declared")._LIST_RULES


def _node(node: FilterNode) -> dict[str, Any]:
    if isinstance(node, FilterLeaf):
        return {"field": node.field, "op": node.op, "value": node.value}
    key = "and" if isinstance(node, FilterAnd) else "or"
    return {key: [_node(n) for n in node.nodes]}


def _sort_form(s: Any) -> dict[str, Any]:
    d: dict[str, Any] = {"field": s.field, "order": s.order}
    if s.text_case is not None:
        d["textCase"] = s.text_case
    return d


def _form(query: ListQuery) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if query.filter is not None:
        out["filter"] = _node(query.filter)
    if query.search is not None:
        out["search"] = {"term": query.search.term, "fields": list(query.search.fields)}
    if query.sort:
        out["sort"] = _sort_form(query.sort[0])
        if len(query.sort) > 1:
            out["thenBy"] = [_sort_form(s) for s in query.sort[1:]]
    if query.limit is not None:
        out["limit"] = query.limit
    if query.offset is not None:
        out["offset"] = query.offset
    if query.with_more:
        out["withMore"] = True
    if query.with_next:
        out["withNext"] = True
    if query.after is not None:
        out["after"] = query.after
    return out


@pytest.mark.parametrize("case", _CASES, ids=[f"{c['group']}-{c['name']}" for c in _CASES])
def test_list_query_case(case: dict[str, Any]) -> None:
    try:
        actual: dict[str, Any] = {"list": _form(parse_list_query(case["query"], _RULES))}
    except ListQueryRefusal as refusal:
        actual = {"error": refusal.body}
    # As JSON text, so a boolean never passes for a number.
    assert json.dumps(actual, sort_keys=True) == json.dumps(case["expect"], sort_keys=True)
    prove_case(f"list-query-conformance/cases#{case['name']}")
