//! Unit tests for the screens vocabulary (ADR-0075): `group_views`, view validators, and load checks.

use metaobjects::errors::{
    ERR_GROUP_EXTENDS_CYCLE, ERR_GROUP_EXTENDS_NOT_GROUP, ERR_GROUP_VIEW_UNRESOLVED,
};
use metaobjects::groups::group_views;
use metaobjects::loader::{LoadResult, Loader};
use metaobjects::node::NodeId;
use metaobjects::providers::default_registry;

fn load_yaml(yaml: &str) -> LoadResult {
    let reg = default_registry().expect("default registry composes");
    Loader::new(&reg)
        .strict(true)
        .load_sources(&[("model.yaml".into(), yaml.into())])
}

fn find_obj(res: &LoadResult, name: &str) -> NodeId {
    res.tree
        .own_children(res.root)
        .iter()
        .copied()
        .find(|&id| {
            let n = res.tree.node(id);
            n.type_name == "object" && n.name == name
        })
        .unwrap_or_else(|| panic!("object {name:?} not found"))
}

#[test]
fn group_views_same_field_twice_inherited_view_validator_and_defaults() {
    let res = load_yaml(
        r#"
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
"#,
    );
    assert!(res.errors.is_empty(), "errors: {:?}", res.errors);
    let tree = &res.tree;
    let order = find_obj(&res, "Order");

    let list_entries = group_views(tree, order, "list");
    let list_summary: Vec<(&str, Option<&str>, Option<&str>, Option<&str>)> = list_entries
        .iter()
        .map(|e| {
            (
                e.text.as_str(),
                e.field.map(|id| tree.node(id).name.as_str()),
                e.view.map(|id| tree.node(id).name.as_str()),
                e.view.map(|id| tree.node(id).sub_type.as_str()),
            )
        })
        .collect();
    assert_eq!(
        list_summary,
        vec![
            ("id", Some("id"), Some("plain"), Some("text")),
            ("id.link", Some("id"), Some("link"), Some("hotlink")),
            ("orderNumber", Some("orderNumber"), None, None),
            ("email", Some("email"), Some("entry"), Some("text")),
        ]
    );

    let update_entries = group_views(tree, order, "update");
    let entry_view = update_entries[0].view.expect("entry view");
    let validators: Vec<(&str, &str)> = tree
        .children(entry_view)
        .iter()
        .filter(|&&c| tree.node(c).type_name == "validator")
        .map(|&c| (tree.node(c).sub_type.as_str(), tree.node(c).name.as_str()))
        .collect();
    assert_eq!(validators, vec![("regex", "looksLikeEmail")]);

    let texts = |obj: NodeId, name: &str| -> Vec<String> {
        group_views(tree, obj, name)
            .into_iter()
            .map(|e| e.text)
            .collect()
    };
    assert_eq!(texts(order, "stamps"), vec!["createdAt", "updatedAt"]);
    assert_eq!(
        texts(order, "compact"),
        vec!["id", "id.link", "orderNumber", "email"]
    );
    assert_eq!(texts(order, "choice"), vec!["orderNumber"]);
    assert!(texts(order, "unknown").is_empty());

    let widget = find_obj(&res, "Widget");
    assert_eq!(texts(widget, "create"), vec!["code", "title"]);
    assert_eq!(texts(widget, "update"), vec!["title"]);
    assert_eq!(texts(widget, "list"), vec!["title", "code"]);
    assert_eq!(texts(widget, "choice"), vec!["title"]);

    let opt_text = find_obj(&res, "OptionalTextOnly");
    assert_eq!(texts(opt_text, "choice"), vec!["label"]);

    let num_only = find_obj(&res, "NumericOnly");
    assert_eq!(texts(num_only, "choice"), vec!["id"]);
}

#[test]
fn group_validation_errors() {
    let unresolved = load_yaml(
        r#"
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
"#,
    );
    let codes: Vec<&str> = unresolved.errors.iter().map(|e| e.code).collect();
    assert_eq!(
        codes,
        vec![
            ERR_GROUP_VIEW_UNRESOLVED,
            ERR_GROUP_VIEW_UNRESOLVED,
            ERR_GROUP_VIEW_UNRESOLVED
        ]
    );
    for err in &unresolved.errors {
        assert!(err.message.contains("field of \"Order\""));
        assert!(err.message.contains("\"<field>.<view>\""));
    }

    let not_group = load_yaml(
        r#"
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
"#,
    );
    assert_eq!(
        not_group
            .errors
            .iter()
            .map(|e| e.code)
            .collect::<Vec<_>>(),
        vec![ERR_GROUP_EXTENDS_NOT_GROUP]
    );

    let cycle = load_yaml(
        r#"
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Client
        children:
          - field.string: name
          - group: { name: a, extends: Client.b }
          - group: { name: b, extends: Client.a }
"#,
    );
    assert_eq!(
        cycle
            .errors
            .iter()
            .map(|e| e.code)
            .collect::<Vec<_>>(),
        vec![ERR_GROUP_EXTENDS_CYCLE]
    );
}
