//! The shared corpus `fixtures/field-input-conformance/`: which fields take caller input on
//! create and on update.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::path::PathBuf;

use metaobjects::field_input::{InputMode, takes_input, takes_input_on};
use metaobjects::loader::Loader;
use metaobjects::providers::default_registry;
use serde_json::Value;

fn read(name: &str) -> String {
    let dir =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/field-input-conformance");
    std::fs::read_to_string(dir.join(name)).unwrap()
}

#[test]
fn every_field_matches_expected() {
    let registry = default_registry().expect("the built-in providers compose");
    let loaded = Loader::new(&registry)
        .strict(true)
        .load_sources(&[("model.json".to_string(), read("model.json"))]);
    assert!(loaded.errors.is_empty(), "{:?}", loaded.errors);

    let expected: Value = serde_json::from_str(&read("expected.json")).unwrap();
    let cases = expected["cases"].as_array().unwrap();
    assert!(!cases.is_empty());

    for row in cases {
        let obj_name = row["object"].as_str().unwrap();
        let field_name = row["field"].as_str().unwrap();
        let want_create = row["create"].as_bool().unwrap();
        let want_update = row["update"].as_bool().unwrap();

        let obj = *loaded
            .tree
            .own_children(loaded.root)
            .iter()
            .find(|&&n| {
                loaded.tree.node(n).type_name == "object" && loaded.tree.node(n).name == obj_name
            })
            .unwrap_or_else(|| panic!("no object {obj_name}"));
        let field = *loaded
            .tree
            .children(obj)
            .iter()
            .find(|&&n| {
                loaded.tree.node(n).type_name == "field" && loaded.tree.node(n).name == field_name
            })
            .unwrap_or_else(|| panic!("no field {obj_name}.{field_name}"));

        assert_eq!(
            takes_input(&loaded.tree, field, InputMode::Create),
            want_create,
            "{obj_name}.{field_name} create"
        );
        assert_eq!(
            takes_input(&loaded.tree, field, InputMode::Update),
            want_update,
            "{obj_name}.{field_name} update"
        );
        assert_eq!(
            takes_input_on(&loaded.tree, Some(obj), field, InputMode::Create),
            want_create,
            "{obj_name}.{field_name} create (owner)"
        );
        assert_eq!(
            takes_input_on(&loaded.tree, Some(obj), field, InputMode::Update),
            want_update,
            "{obj_name}.{field_name} update (owner)"
        );
    }
    proof::prove("field-input-conformance/expected");
}
