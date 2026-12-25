//! Which entity's table an extending entity stores its rows in.

use metaobjects::loader::Loader;
use metaobjects::naming::{NamingCtx, NamingRegistry, PhysicalNaming, top_level_objects};
use metaobjects::providers::default_registry;
use metaobjects::shared_table::shared_table_base;

const TABLE: &str = r#"{"source.rdb": {"@table": "orders"}}"#;
const VIEW: &str =
    r#"{"source.rdb": {"@role": "replica", "@kind": "view", "@view": "v_order_listing"}}"#;
const DERIVED: &str = r#"{"field.string": {"name": "noteCopy", "children": [
    {"origin.passthrough": {"@from": "Order.note"}}]}}"#;

/// The name of the entity whose table `of` shares, with `children` on `OrderListing`.
fn owner(of: &str, children: &[&str], more: &str) -> Option<String> {
    let doc = format!(
        r#"{{"metadata.root": {{"package": "acme", "children": [
          {{"object.entity": {{"name": "Order", "children": [{TABLE},
            {{"field.long": {{"name": "id"}}}}, {{"field.string": {{"name": "note"}}}},
            {{"identity.primary": {{"name": "id", "@fields": "id"}}}}]}}}},
          {{"object.entity": {{"name": "OrderListing", "extends": "Order", "children": [{}]}}}}
          {more}]}}}}"#,
        children.join(",")
    );
    let registry = default_registry().expect("the built-in providers compose");
    let r = Loader::new(&registry).load_sources(&[("meta.a.json".to_string(), doc)]);
    assert!(
        r.errors.is_empty(),
        "{:?}",
        r.errors.iter().map(|e| e.code).collect::<Vec<_>>()
    );
    let (names, naming) = (NamingRegistry::builtin(), PhysicalNaming::default());
    let obj = top_level_objects(&r.tree, r.root)
        .into_iter()
        .find(|&o| r.tree.node(o).name == of)
        .expect("the object loaded");
    shared_table_base(&r.tree, obj, &NamingCtx::new(&names, &naming))
        .map(|o| r.tree.node(o).name.clone())
}

#[test]
fn an_extension_that_adds_only_a_view_shares_the_table() {
    let order = Some("Order".to_string());
    assert_eq!(owner("OrderListing", &[VIEW, DERIVED], ""), order);
    assert_eq!(owner("OrderListing", &[TABLE, VIEW, DERIVED], ""), order);
    assert_eq!(owner("Order", &[VIEW], ""), None);
}

#[test]
fn a_chain_of_extensions_shares_the_table_of_the_entity_at_the_top() {
    let second = r#",{"object.entity": {"name": "Wide", "extends": "OrderListing", "children": [
        {"source.rdb": {"@role": "replica", "@kind": "view", "@view": "v_wide"}}]}}"#;
    assert_eq!(owner("Wide", &[VIEW], second), Some("Order".to_string()));
}

#[test]
fn an_extension_that_stores_something_of_its_own_does_not_share() {
    let field = r#"{"field.string": {"name": "extra"}}"#;
    let index = r#"{"index.lookup": {"name": "byNote", "@fields": "note"}}"#;
    let table = r#"{"source.rdb": {"@table": "order_listings"}}"#;
    let moved = r#"{"field.string": {"name": "note", "@column": "remark"}}"#;
    let bounded = r#"{"field.string": {"name": "note", "@maxLength": 10}}"#;
    for own in [field, index, table, moved, bounded] {
        assert_eq!(owner("OrderListing", &[VIEW, own], ""), None, "{own}");
    }
}
