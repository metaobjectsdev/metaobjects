"""Behaviour tests for ADR-0075 build 5: relationships, relationship.group, nested sections,
actions (transition.action, operation.command, create/update/delete), @confirm,
group_views flattening, group_settable_fields, ERR_GROUP_VIEW_AMBIGUOUS and ERR_GROUP_NESTING_CYCLE.
"""
from __future__ import annotations

from metaobjects import (
    ErrorCode,
    InMemoryStringSource,
    MetaDataLoader,
    group_settable_fields,
    group_views,
)
from metaobjects.meta.presentation.screens.screens_constants import ACTION_ATTR_CONFIRM

SHOP_YAML = """
metadata.root:
  package: shop
  children:
    - object.entity:
        name: Customer
        children:
          - source.rdb: { name: tbl, table: customers }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.string: { name: name, required: true }
          - field.string: email
          - group: { name: contact, title: Contact, views: [name, email] }
    - object.entity:
        name: LineItem
        children:
          - source.rdb: { name: tbl, table: line_items }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.long: orderId
          - identity.reference: { name: fkOrder, fields: [orderId], references: Order }
          - field.string: sku
          - group: { name: brief, views: [sku] }
    - object.entity:
        name: Order
        children:
          - source.rdb: { name: tbl, table: orders }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.string: { name: orderNumber, required: true, mutability: writeOnce }
          - field.long: customerId
          - identity.reference: { name: fkCustomer, fields: [customerId], references: Customer }
          - field.string: notes
          - field.timestamp: { name: createdAt, autoSet: onCreate }
          - field.timestamp: { name: updatedAt, autoSet: onUpdate }
          - field.enum:
              name: status
              values: [draft, placed, shipped, cancelled]
              default: draft
              children:
                - transition.action: { name: ship, from: [placed], to: shipped }
                - transition.action: { name: cancel, from: [draft, placed], to: cancelled, confirm: true }
          - relationship.association: { name: customer, objectRef: Customer, cardinality: one }
          - relationship.composition: { name: items, objectRef: LineItem, cardinality: many }
          - group: { name: core, title: Core, views: [orderNumber, customerId] }
          - group: { name: stamps, title: Timestamps, views: [createdAt, updatedAt] }
          - group: { name: details, title: Details, views: [core, notes] }
          - group: { name: list, views: [id, core, customer, ship, cancel, refund, create] }
          - group: { name: view, views: [details, stamps, customer.contact, items, items.brief, update, delete] }
          - group: { name: create, views: [core, notes, items] }
          - group: { name: update, views: [details, orderNumber, stamps, customer.contact, items, ship] }
    - object.entity:
        name: OrderExtended
        extends: Order
        children:
          - source.rdb: { name: tbl, role: primary, table: orders }
          - source.rdb: { name: readView, role: replica, kind: view, view: v_order_extended }
          - field.string:
              name: customerName
              children:
                - origin.passthrough: { name: fromCustomer, from: Customer.name, via: Order.customer }
          - group: { name: list, views: [id, customerName, stamps, ship, cancel, refund, create] }
    - api.operational:
        name: shopApi
        children:
          - operation.command: { name: cancel, objectRef: Order, transitions: [cancel], confirm: true }
          - operation.command: { name: refund, objectRef: Order, confirm: true }
"""


def _load_yaml(yaml_text: str):
    return MetaDataLoader(strict=True).load(
        [InMemoryStringSource(yaml_text, "model.yaml", format="yaml")]
    )


def _get_obj(root, name: str):
    for c in root.own_children():
        if c.type == "object" and c.name == name:
            return c
    raise AssertionError(f"object {name!r} not found")


def test_group_views_flattens_sections_and_resolves_relationships_actions_and_confirm() -> None:
    res = _load_yaml(SHOP_YAML)
    assert res.errors == []

    order = _get_obj(res.root, "Order")
    entries = group_views(order, "list")
    assert [(e.text, e.kind, e.action_kind, e.section.name if e.section else None) for e in entries] == [
        ("id", "field", None, None),
        ("orderNumber", "field", None, "core"),
        ("customerId", "field", None, "core"),
        ("customer", "relationship", None, None),
        ("ship", "action", "transition", None),
        ("cancel", "action", "command", None),
        ("refund", "action", "command", None),
        ("create", "action", "builtin", None),
    ]
    cancel_entry = next(e for e in entries if e.text == "cancel")
    assert cancel_entry.action is not None
    assert cancel_entry.action.get_meta_attr(ACTION_ATTR_CONFIRM) is True
    ship_entry = next(e for e in entries if e.text == "ship")
    assert ship_entry.action is not None
    assert ship_entry.action.get_meta_attr(ACTION_ATTR_CONFIRM) is None

    view_entries = group_views(order, "view")
    assert [(e.text, e.kind, e.section.name if e.section else None) for e in view_entries] == [
        ("orderNumber", "field", "core"),
        ("customerId", "field", "core"),
        ("notes", "field", "details"),
        ("createdAt", "field", "stamps"),
        ("updatedAt", "field", "stamps"),
        ("customer.contact", "relationshipGroup", None),
        ("items", "relationship", None),
        ("items.brief", "relationshipGroup", None),
        ("update", "action", None),
        ("delete", "action", None),
    ]
    rel_group = next(e for e in view_entries if e.text == "customer.contact")
    assert rel_group.relationship is not None and rel_group.relationship.name == "customer"
    assert rel_group.target_group is not None and rel_group.target_group.name == "contact"
    assert rel_group.target_group.parent is not None and rel_group.target_group.parent.name == "Customer"

    ext = _get_obj(res.root, "OrderExtended")
    ext_list = group_views(ext, "list")
    assert [e.text for e in ext_list] == [
        "id", "customerName", "createdAt", "updatedAt", "ship", "cancel", "refund", "create"
    ]
    assert next(e for e in ext_list if e.text == "refund").action_kind == "command"


def test_group_settable_fields_counts_section_fields_and_allows_to_many_in_forms() -> None:
    res = _load_yaml(SHOP_YAML)
    assert res.errors == []
    order = _get_obj(res.root, "Order")

    assert [f.name for f in group_settable_fields(order, "create")] == [
        "orderNumber",
        "customerId",
        "notes",
    ]
    assert [f.name for f in group_settable_fields(order, "update")] == [
        "customerId",
        "notes",
    ]


def test_validation_reports_ambiguous_entries_and_nesting_cycles() -> None:
    ambig = _load_yaml(
        """
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Order
        children:
          - field.long: id
          - field.string: stamps
          - group: { name: stamps, views: [id] }
          - group: { name: list, views: [stamps] }
"""
    )
    assert [e.code for e in ambig.errors] == [ErrorCode.ERR_GROUP_VIEW_AMBIGUOUS]
    assert 'field "stamps", group "stamps"' in ambig.errors[0].message

    cycle = _load_yaml(
        """
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Order
        children:
          - field.long: id
          - group: { name: a, views: [b] }
          - group: { name: b, views: [a] }
"""
    )
    assert [e.code for e in cycle.errors] == [ErrorCode.ERR_GROUP_NESTING_CYCLE]
    assert "Order.a -> Order.b -> Order.a" in cycle.errors[0].message


def test_confirm_rejects_bad_type_on_command_and_is_unknown_on_query() -> None:
    bad_cmd = MetaDataLoader(strict=True).load(
        [
            InMemoryStringSource(
                """{
                  "metadata": {
                    "package": "demo",
                    "children": [
                      { "object": { "subType": "entity", "name": "Order", "children": [ { "field": { "subType": "long", "name": "id" } } ] } },
                      { "api": { "subType": "operational", "name": "shopApi", "children": [ { "operation": { "subType": "command", "name": "refund", "objectRef": "Order", "confirm": "yes" } } ] } }
                    ]
                  }
                }""",
                "bad-cmd.json",
                format="json",
            )
        ]
    )
    assert [e.code for e in bad_cmd.errors] == [ErrorCode.ERR_BAD_ATTR_VALUE]

    bad_query = _load_yaml(
        """
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Order
        children:
          - field.long: id
    - api.operational:
        name: shopApi
        children:
          - operation.query: { name: findOrders, objectRef: Order, confirm: true }
"""
    )
    assert [e.code for e in bad_query.errors] == [ErrorCode.ERR_UNKNOWN_ATTR]
