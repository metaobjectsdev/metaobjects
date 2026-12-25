"""Unit tests for the screens vocabulary (ADR-0075): group_views(), view validators, and load checks."""
from __future__ import annotations

import pytest

from metaobjects import ErrorCode, InMemoryStringSource, MetaDataLoader, group_views


def _load_yaml(yaml_text: str):
    return MetaDataLoader().load(
        [InMemoryStringSource(yaml_text, "model.yaml", format="yaml")]
    )


def _get_obj(root, name: str):
    for c in root.own_children():
        if c.type == "object" and c.name == name:
            return c
    raise AssertionError(f"object {name!r} not found")


def test_group_views_same_field_twice_inherited_view_validator_and_defaults() -> None:
    res = _load_yaml(
        """
metadata.root:
  package: shop
  children:
    - object.entity:
        name: Tracked
        abstract: true
        children:
          - field.long:
              name: id
              children:
                - view.text: { name: plain }
                - view.hotlink: { name: link }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.timestamp: { name: createdAt, autoSet: onCreate }
          - field.timestamp: { name: updatedAt, autoSet: onUpdate }
          - group:
              name: stamps
              title: Timestamps
              description: Inherited audit stamps.
              views: [createdAt, updatedAt]
    - object.entity:
        name: Order
        extends: Tracked
        children:
          - source.rdb: { table: orders }
          - field.string:
              name: orderNumber
              required: true
              mutability: writeOnce
          - field.string:
              name: email
              children:
                - view.text:
                    name: entry
                    children:
                      - validator.regex: { name: looksLikeEmail, pattern: "^[^@ ]+@[^@ ]+$" }
          - field.string: { name: notes }
          - group: { name: list, title: Orders, views: [id, id.link, orderNumber, email] }
          - group: { name: update, views: [email.entry, notes] }
          - group: { name: compact, extends: Order.list }
    - object.entity:
        name: Widget
        children:
          - source.rdb: { table: widget }
          - field.uuid: id
          - identity.primary: { name: pk, fields: [id], generation: uuid }
          - field.string: { name: code, mutability: writeOnce }
          - field.string: { name: title, required: true, children: [view.text: heading] }
          - field.string: { name: secretToken, secret: true, required: true }
          - field.string: { name: internalNotes, formExclude: true }
          - field.string: { name: computedLabel, mutability: readOnly }
          - field.timestamp: { name: stampedAt, dbDefault: CURRENT_TIMESTAMP }
          - layout.dataGrid: { name: list, columns: [title, code] }
    - object.entity:
        name: OptionalTextOnly
        children:
          - source.rdb: { table: opt_text }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.string: { name: label }
    - object.entity:
        name: NumericOnly
        children:
          - source.rdb: { table: num_only }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.int: { name: qty }
"""
    )
    assert res.errors == []
    order = _get_obj(res.root, "Order")

    list_entries = group_views(order, "list")
    assert [
        (e.text, e.field.name if e.field else None, e.view.name if e.view else None, e.view.sub_type if e.view else None)
        for e in list_entries
    ] == [
        ("id", "id", "plain", "text"),
        ("id.link", "id", "link", "hotlink"),
        ("orderNumber", "orderNumber", None, None),
        ("email", "email", "entry", "text"),
    ]

    update_entries = group_views(order, "update")
    assert [(e.text, e.view.name if e.view else None) for e in update_entries] == [
        ("email.entry", "entry"),
        ("notes", None),
    ]
    entry_view = update_entries[0].view
    assert entry_view is not None
    validators = [c for c in entry_view.children() if c.type == "validator"]
    assert [(v.sub_type, v.name, v.get_meta_attr("pattern")) for v in validators] == [
        ("regex", "looksLikeEmail", "^[^@ ]+@[^@ ]+$")
    ]

    assert [e.text for e in group_views(order, "stamps")] == ["createdAt", "updatedAt"]
    assert [e.text for e in group_views(order, "compact")] == ["id", "id.link", "orderNumber", "email"]
    assert [e.text for e in group_views(order, "choice")] == ["orderNumber"]
    assert group_views(order, "unknown") == []

    widget = _get_obj(res.root, "Widget")
    assert [(e.text, e.view.name if e.view else None) for e in group_views(widget, "create")] == [
        ("code", None),
        ("title", "heading"),
    ]
    assert [(e.text, e.view.name if e.view else None) for e in group_views(widget, "update")] == [
        ("title", "heading"),
    ]
    assert [e.text for e in group_views(widget, "list")] == ["title", "code"]
    assert [e.text for e in group_views(widget, "choice")] == ["title"]
    assert [e.text for e in group_views(_get_obj(res.root, "OptionalTextOnly"), "choice")] == ["label"]
    assert [e.text for e in group_views(_get_obj(res.root, "NumericOnly"), "choice")] == ["id"]


def test_group_validation_errors() -> None:
    unresolved = _load_yaml(
        """
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Order
        children:
          - field.long: id
          - field.string:
              name: status
              children:
                - view.text: { name: plain }
          - group: { name: stamps, views: [id] }
          - group: { name: list, views: [missing, status.nope, stamps] }
"""
    )
    assert [e.code for e in unresolved.errors] == [
        ErrorCode.ERR_GROUP_VIEW_UNRESOLVED,
        ErrorCode.ERR_GROUP_VIEW_UNRESOLVED,
        ErrorCode.ERR_GROUP_VIEW_UNRESOLVED,
    ]
    for err in unresolved.errors:
        assert 'field of "Order"' in err.message
        assert '"<field>.<view>"' in err.message

    not_group = _load_yaml(
        """
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Other
        children:
          - field.string: name
    - object.entity:
        name: Client
        children:
          - field.string: name
          - group: { name: list, extends: Other }
"""
    )
    assert [e.code for e in not_group.errors] == [ErrorCode.ERR_GROUP_EXTENDS_NOT_GROUP]

    cycle = _load_yaml(
        """
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Client
        children:
          - field.string: name
          - group: { name: a, extends: Client.b }
          - group: { name: b, extends: Client.a }
"""
    )
    assert [e.code for e in cycle.errors] == [ErrorCode.ERR_GROUP_EXTENDS_CYCLE]
