"""Cross-port corpus ``fixtures/shared-table-conformance/``: when an entity that extends a
stored entity keeps its rows in the base's table."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from metaobjects import MetaDataLoader
from metaobjects.loader.sources import InMemoryStringSource
from metaobjects.shared_table import shared_table_base
from tests.proof import prove_case

CORPUS = next(
    p / "fixtures" / "shared-table-conformance"
    for p in Path(__file__).resolve().parents
    if (p / "fixtures" / "shared-table-conformance").is_dir()
)
CASES = json.loads((CORPUS / "cases.json").read_text())["cases"]


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_extension_shares_the_table_when_the_corpus_says_so(case: dict[str, Any]) -> None:
    listing = {"object.entity": {"name": "OrderListing", "extends": "Order", "children": case["children"]}}
    result = MetaDataLoader().load(
        [
            InMemoryStringSource((CORPUS / "meta.orders.json").read_text(), id="meta.orders.json"),
            InMemoryStringSource(
                json.dumps({"metadata.root": {"package": "acme", "children": [listing]}}), id="meta.listing.json"
            ),
        ]
    )
    assert not result.errors
    obj = next(o for o in result.root.own_children() if o.name == "OrderListing")
    owner = shared_table_base(obj)
    assert (owner.name if owner else None) == ("Order" if case["shares"] else None)
    prove_case(f"shared-table-conformance/cases#{case['name']}")
