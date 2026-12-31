"""Unit and shared-corpus tests for the screens places/flows vocabulary in Python."""
from __future__ import annotations

import json
from pathlib import Path

from metaobjects import (
    InMemoryStringSource,
    MetaDataLoader,
    MetaPlace,
    ScreenArrow,
    ScreenMap,
    ScreenPlace,
    screen_map,
)
from metaobjects.core_types import core_providers
from metaobjects.errors import ErrorCode
from metaobjects.meta.meta_data import MetaData
from metaobjects.provider import Provider, compose_registry
from metaobjects.registry import AttrSchema, ChildRule, TypeDefinition, TypeRegistry
from metaobjects.shared.base_types import SUBTYPE_ROOT, TYPE_ATTR, TYPE_METADATA
from tests.proof import prove_case

REPO_ROOT = Path(__file__).resolve().parents[4]


def _load_yaml(yaml_text: str, extra_providers: list[Provider] | None = None):
    providers = [*core_providers, *(extra_providers or [])]
    loader = MetaDataLoader(providers=providers, strict=True)
    return loader.load([InMemoryStringSource(yaml_text, "model.yaml", format="yaml")])


def test_shared_screen_map_conformance_fixture_matches_expected() -> None:
    fixture_dir = REPO_ROOT / "fixtures" / "screen-map-conformance"
    model_json = (fixture_dir / "model.json").read_text(encoding="utf-8")
    expected_raw = json.loads((fixture_dir / "expected.json").read_text(encoding="utf-8"))

    expected = ScreenMap(
        places=tuple(
            ScreenPlace(
                name=p["name"],
                kind=p["kind"],
                title=p["title"],
                parent=p["parent"],
                object=p["object"],
                group=p["group"],
            )
            for p in expected_raw["places"]
        ),
        arrows=tuple(
            ScreenArrow(
                from_place=a["from"],
                to_place=a["to"],
                kind=a["kind"],
            )
            for a in expected_raw["arrows"]
        ),
    )

    loader = MetaDataLoader(strict=True)
    res = loader.load([InMemoryStringSource(model_json, "model.json", format="json")])
    assert res.errors == []
    assert screen_map(res.root) == expected
    prove_case("screen-map-conformance/expected")


def test_meta_place_exposes_opens_and_steps() -> None:
    res = _load_yaml(
        """
metadata.root:
  package: shop
  children:
    - object.entity:
        name: Order
        children:
          - source.rdb: { table: orders }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
    - place:
        name: importOrders
        title: Import orders
        children:
          - place: { name: importUpload, title: Choose a file, opens: [importCheck] }
          - place: { name: importCheck, title: Check the rows, opens: [Order.list] }
"""
    )
    assert res.errors == []
    places = [c for c in res.root.own_children() if c.type == "place"]
    assert len(places) == 1
    mp = places[0]
    assert isinstance(mp, MetaPlace)
    assert mp.opens() == []
    assert [s.name for s in mp.steps()] == ["importUpload", "importCheck"]
    assert mp.steps()[0].opens() == ["importCheck"]


def test_err_place_unresolved_codes_and_messages() -> None:
    res = _load_yaml(
        """
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Base
        abstract: true
        children:
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
    - object.entity:
        name: NoStore
        children:
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
    - object.entity:
        name: Order
        extends: Base
        children:
          - source.rdb: { table: orders }
          - field.string:
              name: code
              children:
                - view.hotlink: { name: bad, opens: missingLink }
          - group: { name: stamps, views: [id] }
    - object.projection:
        name: OrderSummary
        children:
          - source.rdb: { kind: view, view: v_orders }
          - field.long: { name: id, extends: Order.id }
          - identity.primary: { name: pk, extends: Order.pk }
    - place:
        name: today
        opens: [nowhere, Base.list, NoStore.list, OrderSummary.update, Order.stamps]
"""
    )
    assert [e.code for e in res.errors] == [ErrorCode.ERR_PLACE_UNRESOLVED] * 6
    assert [e.message for e in res.errors] == [
        'place "today" opens "nowhere", which does not resolve to any place',
        'place "today" opens "Base.list", which does not resolve — "Base" is abstract and has no places',
        'place "today" opens "NoStore.list", which does not resolve — "NoStore" has no store and has no places',
        'place "today" opens "OrderSummary.update", which does not resolve — "OrderSummary" has no place "update"',
        'place "today" opens "Order.stamps", which does not resolve — "Order" has no place "stamps"',
        'view "code.bad" on "Order" opens "missingLink", which does not resolve to any place',
    ]


def test_group_place_entry_object_member_wins_over_written_place() -> None:
    res = _load_yaml(
        """
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Order
        children:
          - source.rdb: { table: orders }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.string: summary
          - group: { name: list, views: [id, summary, importOrders] }
    - place: { name: summary, opens: [Order.list] }
    - place: { name: importOrders, opens: [Order.list] }
"""
    )
    assert res.errors == []
    m = screen_map(res.root)
    assert not any(a.from_place == "Order.list" and a.to_place == "summary" for a in m.arrows)
    assert any(
        a.from_place == "Order.list" and a.to_place == "importOrders" and a.kind == "written"
        for a in m.arrows
    )


def test_app_own_page_vocabulary_loads_untouched_beside_place_page() -> None:
    app_provider = Provider("test-app-own-page", dependencies=("metaobjects-core-types",))
    app_provider.add(
        TypeDefinition(
            type="page",
            sub_type="summary",
            factory=MetaData,
            attrs=[AttrSchema(name="layout", value_type="string", required=False)],
            child_rules=[ChildRule(TYPE_ATTR, "*")],
        )
    )

    def _ext(reg: TypeRegistry) -> None:
        reg.extend(
            TYPE_METADATA,
            SUBTYPE_ROOT,
            child_rules=[ChildRule("page", "*", "*", min=0, max=None, max_is_null=True)],
        )

    app_provider.on_register(_ext)

    res = _load_yaml(
        """
metadata.root:
  package: app
  children:
    - page.summary: { name: board, layout: grid }
    - place: { name: board, title: Today board }
""",
        extra_providers=[app_provider],
    )
    assert res.errors == []
    assert [c.name for c in res.root.own_children() if c.type == "page"] == ["board"]
    assert [c.name for c in res.root.own_children() if c.type == "place"] == ["board"]
