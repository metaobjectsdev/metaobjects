//! Behaviour tests for ADR-0075 build 5: relationships, relationship.group, nested sections,
//! actions (transition.action, operation.command, create/update/delete), @confirm,
//! group_views flattening, group_settable_fields, ERR_GROUP_VIEW_AMBIGUOUS and ERR_GROUP_NESTING_CYCLE.

use metaobjects::errors::{
    ERR_BAD_ATTR_VALUE, ERR_GROUP_NESTING_CYCLE, ERR_GROUP_VIEW_AMBIGUOUS, ERR_UNKNOWN_ATTR,
};
use metaobjects::field_input::InputMode;
use metaobjects::groups::{ACTION_ATTR_CONFIRM, GroupViewActionKind, GroupViewEntryKind};
use metaobjects::loader::{LoadResult, Loader};
use metaobjects::node::NodeId;
use metaobjects::providers::default_registry;
use metaobjects::{group_settable_fields, group_views};
use serde_json::Value;

const SHOP_YAML: &str = r#"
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
"#;

fn load_yaml(yaml: &str) -> LoadResult {
    let reg = default_registry().expect("default registry");
    Loader::new(&reg)
        .strict(true)
        .load_sources(&[("model.yaml".into(), yaml.into())])
}

fn find_object(res: &LoadResult, name: &str) -> NodeId {
    res.tree
        .own_children(res.root)
        .iter()
        .copied()
        .find(|&c| {
            let n = res.tree.node(c);
            n.type_name == "object" && n.name == name
        })
        .unwrap_or_else(|| panic!("object {name} not found"))
}

#[test]
fn group_views_flattens_sections_and_resolves_relationships_actions_and_confirm() {
    let res = load_yaml(SHOP_YAML);
    assert!(res.errors.is_empty(), "unexpected errors: {:?}", res.errors);

    let order = find_object(&res, "Order");
    let list = group_views(&res.tree, order, "list");
    let summary: Vec<(
        &str,
        GroupViewEntryKind,
        Option<GroupViewActionKind>,
        Option<&str>,
    )> = list
        .iter()
        .map(|e| {
            (
                e.text.as_str(),
                e.kind,
                e.action_kind,
                e.section.map(|s| res.tree.node(s).name.as_str()),
            )
        })
        .collect();
    assert_eq!(
        summary,
        vec![
            ("id", GroupViewEntryKind::Field, None, None),
            ("orderNumber", GroupViewEntryKind::Field, None, Some("core")),
            ("customerId", GroupViewEntryKind::Field, None, Some("core")),
            ("customer", GroupViewEntryKind::Relationship, None, None),
            (
                "ship",
                GroupViewEntryKind::Action,
                Some(GroupViewActionKind::Transition),
                None
            ),
            (
                "cancel",
                GroupViewEntryKind::Action,
                Some(GroupViewActionKind::Command),
                None
            ),
            (
                "refund",
                GroupViewEntryKind::Action,
                Some(GroupViewActionKind::Command),
                None
            ),
            (
                "create",
                GroupViewEntryKind::Action,
                Some(GroupViewActionKind::Builtin),
                None
            ),
        ]
    );
    let cancel_node = list[5].action.expect("cancel command node");
    assert_eq!(
        res.tree.attr(cancel_node, ACTION_ATTR_CONFIRM),
        Some(&Value::Bool(true))
    );
    let ship_node = list[4].action.expect("ship transition node");
    assert_eq!(res.tree.attr(ship_node, ACTION_ATTR_CONFIRM), None);

    let view = group_views(&res.tree, order, "view");
    let view_summary: Vec<(&str, GroupViewEntryKind, Option<&str>)> = view
        .iter()
        .map(|e| {
            (
                e.text.as_str(),
                e.kind,
                e.section.map(|s| res.tree.node(s).name.as_str()),
            )
        })
        .collect();
    assert_eq!(
        view_summary,
        vec![
            ("orderNumber", GroupViewEntryKind::Field, Some("core")),
            ("customerId", GroupViewEntryKind::Field, Some("core")),
            ("notes", GroupViewEntryKind::Field, Some("details")),
            ("createdAt", GroupViewEntryKind::Field, Some("stamps")),
            ("updatedAt", GroupViewEntryKind::Field, Some("stamps")),
            (
                "customer.contact",
                GroupViewEntryKind::RelationshipGroup,
                None
            ),
            ("items", GroupViewEntryKind::Relationship, None),
            ("items.brief", GroupViewEntryKind::RelationshipGroup, None),
            ("update", GroupViewEntryKind::Action, None),
            ("delete", GroupViewEntryKind::Action, None),
        ]
    );
    let rel_group = &view[5];
    assert_eq!(
        rel_group
            .relationship
            .map(|r| res.tree.node(r).name.as_str()),
        Some("customer")
    );
    let tg = rel_group.target_group.expect("target group");
    assert_eq!(res.tree.node(tg).name, "contact");
    assert_eq!(
        res.tree
            .node(tg)
            .parent
            .map(|p| res.tree.node(p).name.as_str()),
        Some("Customer")
    );

    let ext = find_object(&res, "OrderExtended");
    let ext_list = group_views(&res.tree, ext, "list");
    let ext_texts: Vec<&str> = ext_list.iter().map(|e| e.text.as_str()).collect();
    assert_eq!(
        ext_texts,
        vec![
            "id",
            "customerName",
            "createdAt",
            "updatedAt",
            "ship",
            "cancel",
            "refund",
            "create"
        ]
    );
    assert_eq!(ext_list[6].action_kind, Some(GroupViewActionKind::Command));
}

#[test]
fn group_settable_fields_counts_section_fields_and_allows_to_many_in_forms() {
    let res = load_yaml(SHOP_YAML);
    assert!(res.errors.is_empty(), "unexpected errors: {:?}", res.errors);
    let order = find_object(&res, "Order");

    let create_names: Vec<&str> = group_settable_fields(&res.tree, order, InputMode::Create)
        .iter()
        .map(|&f| res.tree.node(f).name.as_str())
        .collect();
    assert_eq!(create_names, vec!["orderNumber", "customerId", "notes"]);

    let update_names: Vec<&str> = group_settable_fields(&res.tree, order, InputMode::Update)
        .iter()
        .map(|&f| res.tree.node(f).name.as_str())
        .collect();
    assert_eq!(update_names, vec!["customerId", "notes"]);
}

#[test]
fn validation_reports_ambiguous_entries_and_nesting_cycles() {
    let ambig = load_yaml(
        r#"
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
"#,
    );
    assert_eq!(
        ambig.errors.iter().map(|e| e.code).collect::<Vec<_>>(),
        vec![ERR_GROUP_VIEW_AMBIGUOUS]
    );
    assert!(
        ambig.errors[0]
            .message
            .contains("field \"stamps\", group \"stamps\"")
    );

    let cycle = load_yaml(
        r#"
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Order
        children:
          - field.long: id
          - group: { name: a, views: [b] }
          - group: { name: b, views: [a] }
"#,
    );
    assert_eq!(
        cycle.errors.iter().map(|e| e.code).collect::<Vec<_>>(),
        vec![ERR_GROUP_NESTING_CYCLE]
    );
    assert!(
        cycle.errors[0]
            .message
            .contains("Order.a -> Order.b -> Order.a")
    );
}

#[test]
fn confirm_rejects_bad_type_on_command_and_is_unknown_on_query() {
    let reg = default_registry().expect("default registry");
    let bad_cmd = Loader::new(&reg).strict(true).load_sources(&[(
        "bad-cmd.json".into(),
        r#"{
          "metadata.root": {
            "package": "demo",
            "children": [
              { "object.entity": { "name": "Order", "children": [ { "field.long": { "name": "id" } } ] } },
              { "api.operational": { "name": "shopApi", "children": [ { "operation.command": { "name": "refund", "@objectRef": "Order", "@confirm": "yes" } } ] } }
            ]
          }
        }"#
        .into(),
    )]);
    assert_eq!(
        bad_cmd.errors.iter().map(|e| e.code).collect::<Vec<_>>(),
        vec![ERR_BAD_ATTR_VALUE]
    );

    let bad_query = load_yaml(
        r#"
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
"#,
    );
    assert_eq!(
        bad_query.errors.iter().map(|e| e.code).collect::<Vec<_>>(),
        vec![ERR_UNKNOWN_ATTR]
    );
}
