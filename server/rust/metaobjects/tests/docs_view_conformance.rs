//! The docs view corpus (`fixtures/explorer-conformance/`, `docs/features/docs-view.md`): each
//! fixture's project is loaded strictly, its committed optional inputs are read, and
//! [`docs_view::build`] must reproduce the fixture's `expected.json` byte for byte, as the
//! TypeScript reference does. A fixture's `provider.json` is registered before loading.
//!
//! Set `DOCS_VIEW_ACTUAL_DIR` to write each actual view there, for diffing.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::path::{Path, PathBuf};

use serde_json::Value;

use metaobjects::collection::resolve_collection;
use metaobjects::docs_view;
use metaobjects::loader::Loader;
use metaobjects::naming::NamingRegistry;
use metaobjects::providers::{apply_provider_definition, compose_registry, core_providers};

fn corpus() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/explorer-conformance")
}

fn read_json(dir: &Path, name: &str) -> Option<Value> {
    let text = std::fs::read_to_string(dir.join(name)).ok()?;
    Some(serde_json::from_str(&text).expect("a fixture input is JSON"))
}

fn actual(dir: &Path) -> String {
    let mut registry = compose_registry(&core_providers()).expect("the core providers compose");
    if let Some(def) = read_json(dir, "provider.json") {
        let id = def["provider"].as_str().unwrap_or("fixture").to_string();
        registry
            .run_as_provider(&id, |r| apply_provider_definition(r, &def))
            .expect("the fixture's provider registers");
    }
    registry.seal();
    let project = dir.join("project");
    let collection = resolve_collection(&project, None, &NamingRegistry::builtin())
        .expect("the fixture's project resolves");
    let (sources, read_errors) = collection.read_sources();
    assert!(read_errors.is_empty(), "{read_errors:?}");
    let loaded = Loader::new(&registry).strict(true).load_sources(&sources);
    assert!(
        loaded.errors.is_empty(),
        "{}: {:?}",
        dir.display(),
        loaded.errors
    );
    let view = docs_view::build(
        &loaded.tree,
        loaded.root,
        read_json(dir, "verify.json").as_ref(),
        read_json(dir, "hashes.json").as_ref(),
        read_json(dir, "routes.json").as_ref(),
    );
    docs_view::serialize(&view)
}

#[test]
fn every_fixture_reproduces_its_expected_view() {
    let mut names: Vec<String> = std::fs::read_dir(corpus())
        .expect("the corpus exists")
        .filter_map(Result::ok)
        .filter(|e| e.path().is_dir())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert!(names.len() >= 3, "the corpus has its fixtures: {names:?}");
    let out_dir = std::env::var_os("DOCS_VIEW_ACTUAL_DIR").map(PathBuf::from);
    let mut failed = Vec::new();
    for name in &names {
        let dir = corpus().join(name);
        let got = actual(&dir);
        if let Some(out) = &out_dir {
            std::fs::create_dir_all(out).unwrap();
            std::fs::write(out.join(format!("{name}.json")), &got).unwrap();
        }
        let want = std::fs::read_to_string(dir.join("expected.json")).unwrap();
        if got != want {
            failed.push(name.clone());
        } else {
            proof::prove(&format!("explorer-conformance/{name}"));
        }
    }
    assert!(
        failed.is_empty(),
        "docs view differs from expected.json for {failed:?}"
    );
}

#[test]
fn the_view_is_deterministic() {
    let dir = corpus().join("shop");
    assert_eq!(actual(&dir), actual(&dir));
}

/// `GET /_meta/docs` is the docs view of the loaded model alone: over the fixture with no build
/// inputs, the route's body is that fixture's expected view, and its ETag is TypeScript's.
#[test]
fn the_docs_route_serves_the_model_alone_view() {
    use metaobjects::meta_endpoint::{META_DOCS_ROUTE_PATH, META_ROUTE_PATH, docs, meta_json};
    let dir = corpus().join("model-alone");
    let registry = {
        let mut r = compose_registry(&core_providers()).unwrap();
        r.seal();
        r
    };
    let collection =
        resolve_collection(&dir.join("project"), None, &NamingRegistry::builtin()).unwrap();
    let (sources, _) = collection.read_sources();
    let loaded = Loader::new(&registry).strict(true).load_sources(&sources);
    let d = docs(&loaded.tree, loaded.root, None);
    assert_eq!(
        d.body,
        std::fs::read_to_string(dir.join("expected.json")).unwrap()
    );
    // metaDocsEtag(body) in @metaobjectsdev/runtime-ts over the same bytes.
    assert_eq!(d.etag, "\"5c90-d00d12d4\"");
    assert!(d.matches(Some("\"5c90-d00d12d4\"")));
    assert_eq!(META_DOCS_ROUTE_PATH, format!("{META_ROUTE_PATH}/docs"));
    assert!(meta_json(&loaded.tree, loaded.root).starts_with('{'));
}

#[test]
fn meta_and_docs_endpoints_serve_view_groups_and_view_validators() {
    use metaobjects::meta_endpoint::{meta_docs_json, meta_json};
    let dir = corpus().join("groups");
    let mut registry = compose_registry(&core_providers()).unwrap();
    registry.seal();
    let collection =
        resolve_collection(&dir.join("project"), None, &NamingRegistry::builtin()).unwrap();
    let (sources, read_errors) = collection.read_sources();
    assert!(read_errors.is_empty(), "{read_errors:?}");
    let loaded = Loader::new(&registry).strict(true).load_sources(&sources);
    assert!(loaded.errors.is_empty(), "{:?}", loaded.errors);

    let meta: Value = serde_json::from_str(&meta_json(&loaded.tree, loaded.root)).unwrap();
    let children = meta["metadata.root"]["children"].as_array().unwrap();
    let order = children
        .iter()
        .find_map(|c| {
            let e = c.get("object.entity")?;
            (e["name"].as_str() == Some("Order")).then_some(e)
        })
        .unwrap();
    let group_names: Vec<&str> = order["children"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|c| c.get("group.views")?.get("name")?.as_str())
        .collect();
    assert_eq!(group_names, vec!["stamps", "list", "create", "update"]);

    let tag = children
        .iter()
        .find_map(|c| {
            let e = c.get("object.entity")?;
            (e["name"].as_str() == Some("Tag")).then_some(e)
        })
        .unwrap();
    assert!(
        tag["children"]
            .as_array()
            .unwrap()
            .iter()
            .all(|c| c.get("group.views").is_none())
    );

    let expected_docs = std::fs::read_to_string(dir.join("expected.json")).unwrap();
    assert_eq!(
        meta_docs_json(&loaded.tree, loaded.root, None),
        expected_docs
    );
}

#[test]
fn meta_json_serves_screens_groups_views_and_places_on_screen_map_conformance() {
    use metaobjects::meta_endpoint::meta_json;
    use metaobjects::serializer::canonical_serialize_effective;

    let model_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/screen-map-conformance/model.json");
    let text = std::fs::read_to_string(&model_path).unwrap();
    let mut registry = compose_registry(&core_providers()).unwrap();
    registry.seal();
    let loaded = Loader::new(&registry)
        .strict(true)
        .load_sources(&[("model.json".to_string(), text)]);
    assert!(loaded.errors.is_empty(), "{:?}", loaded.errors);

    let served = meta_json(&loaded.tree, loaded.root);
    assert_eq!(
        served,
        canonical_serialize_effective(&loaded.tree, loaded.root)
    );

    let parsed: Value = serde_json::from_str(&served).unwrap();
    let top = parsed["metadata.root"]["children"].as_array().unwrap();
    let order = top
        .iter()
        .find_map(|c| {
            let e = c.get("object.entity")?;
            (e["name"].as_str() == Some("Order")).then_some(e)
        })
        .unwrap();
    let groups: Vec<&Value> = order["children"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|c| c.get("group.views"))
        .collect();
    let group_names: Vec<&str> = groups.iter().map(|g| g["name"].as_str().unwrap()).collect();
    assert_eq!(group_names, vec!["stamps", "list", "brief", "extras"]);
    let list_views: Vec<&str> = groups
        .iter()
        .find(|g| g["name"].as_str() == Some("list"))
        .unwrap()["@views"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    assert_eq!(
        list_views,
        vec![
            "id",
            "id.link",
            "orderNumber.open",
            "customerId",
            "email.customer",
            "externalUrl",
            "importOrders",
        ]
    );

    let places: Vec<&Value> = top.iter().filter_map(|c| c.get("place.page")).collect();
    let place_names: Vec<&str> = places.iter().map(|p| p["name"].as_str().unwrap()).collect();
    assert_eq!(
        place_names,
        vec!["create", "today", "customer", "importOrders"]
    );
    let today_opens: Vec<&str> = places
        .iter()
        .find(|p| p["name"].as_str() == Some("today"))
        .unwrap()["@opens"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    assert_eq!(
        today_opens,
        vec![
            "Order.list",
            "Order.brief",
            "OrderSummary.list",
            "importOrders"
        ]
    );
    let steps: Vec<&str> = places
        .iter()
        .find(|p| p["name"].as_str() == Some("importOrders"))
        .unwrap()["children"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["place.page"]["name"].as_str().unwrap())
        .collect();
    assert_eq!(steps, vec!["importUpload", "importCheck", "importDone"]);
}
