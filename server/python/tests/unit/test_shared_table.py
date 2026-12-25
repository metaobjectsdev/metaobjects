"""``shared_table_base``: which entity's table an extending entity stores its rows in."""
from __future__ import annotations

import json
from typing import Any

from metaobjects.loader.meta_data_loader import MetaDataLoader
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.shared_table import shared_table_base

_TABLE = {"source.rdb": {"@table": "orders"}}
_VIEW = {"source.rdb": {"@role": "replica", "@kind": "view", "@view": "v_order_listing"}}
_DERIVED = {
    "field.string": {
        "name": "customerName",
        "children": [{"origin.passthrough": {"@from": "Customer.name"}}],
    }
}


def _listing(*children: dict[str, Any], sub_type: str = "entity") -> tuple[MetaObject, MetaObject]:
    model = {
        "metadata.root": {
            "package": "acme",
            "children": [
                {"object.entity": {"name": "Customer", "children": [
                    {"source.rdb": {"@table": "customers"}},
                    {"field.long": {"name": "id"}},
                    {"field.string": {"name": "name"}},
                    {"identity.primary": {"name": "pk", "@fields": "id"}},
                ]}},
                {"object.entity": {"name": "Order", "children": [
                    _TABLE,
                    {"field.long": {"name": "id"}},
                    {"field.long": {"name": "customerId"}},
                    {"identity.primary": {"name": "pk", "@fields": "id"}},
                    {"identity.reference": {
                        "name": "refCustomer", "@fields": "customerId", "@references": "Customer"}},
                    {"relationship.association": {
                        "name": "customer", "@cardinality": "one", "@objectRef": "Customer"}},
                ]}},
                {f"object.{sub_type}": {"name": "OrderListing", "extends": "Order", "children": list(children)}},
            ],
        }
    }
    result = MetaDataLoader.from_string(json.dumps(model))
    assert result.errors == []
    by_name = {c.name: c for c in result.root.children()}
    order, listing = by_name["Order"], by_name["OrderListing"]
    assert isinstance(order, MetaObject) and isinstance(listing, MetaObject)
    return order, listing


def test_an_extension_that_adds_only_a_view_shares_the_table() -> None:
    order, listing = _listing(_VIEW, _DERIVED)
    assert listing.is_write_through()
    assert shared_table_base(listing) is order
    assert shared_table_base(order) is None


def test_an_extension_that_repeats_the_table_shares_it_too() -> None:
    order, listing = _listing(_TABLE, _VIEW, _DERIVED)
    assert listing.is_write_through()
    assert shared_table_base(listing) is order


def test_an_extension_that_adds_a_stored_field_does_not_share_the_table() -> None:
    _, listing = _listing(_VIEW, {"field.string": {"name": "note"}})
    assert shared_table_base(listing) is None


def test_an_extension_that_redeclares_a_stored_field_does_not_share_the_table() -> None:
    _, listing = _listing(_VIEW, {"field.long": {"name": "customerId", "@required": True}})
    assert shared_table_base(listing) is None


def test_an_extension_that_adds_an_index_does_not_share_the_table() -> None:
    _, listing = _listing(_VIEW, {"index.lookup": {"name": "byCustomer", "@fields": "customerId"}})
    assert shared_table_base(listing) is None


def test_an_extension_that_moves_a_field_to_another_column_does_not_share_the_table() -> None:
    _, listing = _listing(_VIEW, {"field.long": {"name": "customerId", "@column": "buyer_id"}})
    assert shared_table_base(listing) is None
