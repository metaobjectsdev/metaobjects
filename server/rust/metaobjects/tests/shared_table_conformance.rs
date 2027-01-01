//! The shared corpus `fixtures/shared-table-conformance/`: when an entity that extends a stored
//! entity keeps its rows in the base's table.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::path::PathBuf;

use metaobjects::loader::Loader;
use metaobjects::naming::{NamingCtx, NamingRegistry, PhysicalNaming, top_level_objects};
use metaobjects::providers::default_registry;
use metaobjects::shared_table::shared_table_base;
use serde_json::{Value, json};

fn read(name: &str) -> String {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/shared-table-conformance");
    std::fs::read_to_string(dir.join(name)).unwrap()
}

#[test]
fn the_extension_shares_the_table_when_the_corpus_says_so() {
    let registry = default_registry().expect("the built-in providers compose");
    let corpus: Value = serde_json::from_str(&read("cases.json")).unwrap();
    let cases = corpus["cases"].as_array().unwrap();
    assert!(!cases.is_empty());

    for case in cases {
        let name = case["name"].as_str().unwrap();
        let listing = json!({"metadata.root": {"package": "acme", "children": [
            {"object.entity": {"name": "OrderListing", "extends": "Order", "children": case["children"]}}
        ]}});
        let loaded = Loader::new(&registry).strict(true).load_sources(&[
            ("meta.orders.json".to_string(), read("meta.orders.json")),
            ("meta.listing.json".to_string(), listing.to_string()),
        ]);
        assert!(loaded.errors.is_empty(), "{name}: {:?}", loaded.errors);

        let (names, naming) = (NamingRegistry::builtin(), PhysicalNaming::default());
        let obj = top_level_objects(&loaded.tree, loaded.root)
            .into_iter()
            .find(|&o| loaded.tree.node(o).name == "OrderListing")
            .expect("the object loaded");
        let owner = shared_table_base(&loaded.tree, obj, &NamingCtx::new(&names, &naming))
            .map(|o| loaded.tree.node(o).name.as_str());
        let want = case["shares"].as_bool().unwrap().then_some("Order");
        assert_eq!(owner, want, "{name}");
        proof::prove(&format!("shared-table-conformance/cases#{name}"));
    }
}
