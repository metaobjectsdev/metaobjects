"""A repository with only ``list()`` / ``count()`` answers a query it cannot express with a 400."""
from __future__ import annotations

from typing import Any

import pytest

from metaobjects.codegen.runtime.list_query import (
    FilterRule,
    ListQueryRefusal,
    ListRules,
    parse_list_query,
    repository_rows,
    simple_leaves,
)

_RULES = ListRules(filters={"title": FilterRule(ops=("eq", "like"))})


class _OldStyleRepository:
    def list(self, limit: int, offset: int, sort: Any, predicates: list[Any]) -> list[Any]:
        raise AssertionError("read before the refusal")


@pytest.mark.parametrize(
    ("raw_query", "param"),
    [("search=x", "search"), ("filter[or][0][title][eq]=a&filter[or][1][title][eq]=b", "filter[or]")],
)
def test_unsupported_query_is_refused_before_any_read(raw_query: str, param: str) -> None:
    query = parse_list_query(raw_query, _RULES)
    with pytest.raises(ListQueryRefusal) as refused:
        repository_rows(_OldStyleRepository(), query, 50, 0, lambda q: (None, list(simple_leaves(q))))
    assert refused.value.body["error"] == "filter.unsupported"
    assert refused.value.body["param"] == param
