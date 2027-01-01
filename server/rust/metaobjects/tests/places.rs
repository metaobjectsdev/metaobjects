//! Unit and shared-corpus tests for the screens places/flows vocabulary in Rust.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::path::PathBuf;

use metaobjects::errors::ERR_PLACE_UNRESOLVED;
use metaobjects::providers::{
    CORE_TYPES_ID, Provider, apply_provider_definition, compose_registry, core_providers,
};
use metaobjects::{Loader, screen_map};
use serde_json::{Value, json};

fn repo_root() -> PathBuf {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    manifest_dir
        .ancestors()
        .find(|p| p.join("fixtures/screen-map-conformance").is_dir())
        .expect("locate repo root")
        .to_path_buf()
}

fn load_yaml(yaml: &str, extra: Vec<Provider>) -> metaobjects::LoadResult {
    let mut providers = core_providers();
    providers.extend(extra);
    let mut registry = compose_registry(&providers).expect("compose registry");
    registry.seal();
    Loader::new(&registry)
        .strict(true)
        .load_sources(&[("model.yaml".into(), yaml.into())])
}

#[test]
fn shared_screen_map_conformance_fixture_matches_expected() {
    let dir = repo_root().join("fixtures/screen-map-conformance");
    let model_json = std::fs::read_to_string(dir.join("model.json")).expect("read model.json");
    let expected_raw =
        std::fs::read_to_string(dir.join("expected.json")).expect("read expected.json");
    let expected: Value = serde_json::from_str(&expected_raw).expect("parse expected screen map");

    let mut registry = compose_registry(&core_providers()).expect("compose registry");
    registry.seal();
    let res = Loader::new(&registry)
        .strict(true)
        .load_sources(&[("model.json".into(), model_json)]);
    assert!(res.errors.is_empty(), "unexpected errors: {:?}", res.errors);

    let actual = screen_map(&res.tree, res.root);
    let actual_json = json!({
        "places": actual.places.iter().map(|p| json!({
            "name": p.name,
            "kind": p.kind,
            "title": p.title,
            "parent": p.parent,
            "object": p.object,
            "group": p.group,
        })).collect::<Vec<_>>(),
        "arrows": actual.arrows.iter().map(|a| json!({
            "from": a.from,
            "to": a.to,
            "kind": a.kind,
        })).collect::<Vec<_>>(),
    });
    assert_eq!(actual_json, expected);
    proof::prove("screen-map-conformance/expected");
}

#[test]
fn err_place_unresolved_codes_and_messages() {
    let res = load_yaml(
        r#"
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
"#,
        Vec::new(),
    );

    let codes: Vec<&str> = res.errors.iter().map(|e| e.code).collect();
    assert_eq!(codes, vec![ERR_PLACE_UNRESOLVED; 6]);
    let msgs: Vec<&str> = res.errors.iter().map(|e| e.message.as_str()).collect();
    assert_eq!(
        msgs,
        vec![
            r#"place "today" opens "nowhere", which does not resolve to any place"#,
            r#"place "today" opens "Base.list", which does not resolve — "Base" is abstract and has no places"#,
            r#"place "today" opens "NoStore.list", which does not resolve — "NoStore" has no store and has no places"#,
            r#"place "today" opens "OrderSummary.update", which does not resolve — "OrderSummary" has no place "update""#,
            r#"place "today" opens "Order.stamps", which does not resolve — "Order" has no place "stamps""#,
            r#"view "code.bad" on "Order" opens "missingLink", which does not resolve to any place"#,
        ]
    );
}

#[test]
fn group_place_entry_object_member_wins_over_written_place() {
    let res = load_yaml(
        r#"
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
"#,
        Vec::new(),
    );
    assert!(res.errors.is_empty(), "unexpected errors: {:?}", res.errors);
    let m = screen_map(&res.tree, res.root);
    assert!(
        !m.arrows
            .iter()
            .any(|a| a.from == "Order.list" && a.to == "summary")
    );
    assert!(
        m.arrows
            .iter()
            .any(|a| a.from == "Order.list" && a.to == "importOrders" && a.kind == "written")
    );
}

#[test]
fn app_own_page_vocabulary_loads_untouched_beside_place_page() {
    let app_provider = Provider::new(
        "test-app-own-page",
        &[CORE_TYPES_ID],
        "Test-only app page.* provider.",
        |r| {
            let def = json!({
                "provider": "test-app-own-page",
                "types": [{
                    "type": "page",
                    "subType": "summary",
                    "description": "App-owned board page.",
                    "children": [
                        { "type": "attr", "subType": "string", "name": "layout", "min": 0, "max": 1 }
                    ]
                }],
                "extends": [{
                    "type": "metadata",
                    "subType": "root",
                    "children": [
                        { "type": "page", "subType": "*", "name": "*", "min": 0, "max": null }
                    ]
                }]
            });
            apply_provider_definition(r, &def)
        },
    );

    let res = load_yaml(
        r#"
metadata.root:
  package: app
  children:
    - page.summary: { name: board, layout: grid }
    - place: { name: board, title: Today board }
"#,
        vec![app_provider],
    );
    assert!(res.errors.is_empty(), "unexpected errors: {:?}", res.errors);
    let root = res.root;
    let pages = res
        .tree
        .own_children(root)
        .iter()
        .filter(|&&c| res.tree.node(c).type_name == "page")
        .count();
    let places = res
        .tree
        .own_children(root)
        .iter()
        .filter(|&&c| res.tree.node(c).type_name == "place")
        .count();
    assert_eq!(pages, 1);
    assert_eq!(places, 1);
}
