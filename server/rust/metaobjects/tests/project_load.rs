//! A whole project read the way the other ports read it: find the collection,
//! read its config, gather its files (YAML and JSON, plus the opted-in
//! libraries), and hand the text to the loader.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

use serde_json::json;

use metaobjects::collection::resolve_collection;
use metaobjects::loader::Loader;
use metaobjects::naming::NamingRegistry;
use metaobjects::providers::default_registry;

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        static N: AtomicU32 = AtomicU32::new(0);
        let base = std::env::var_os("DEV_SCRATCH")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let dir = base.join(format!(
            "mo-project-load-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }
    fn write(&self, rel: &str, text: &str) {
        let p = self.0.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

const USERS_YAML: &str = "\
metadata:
  package: shop
  children:
    - object.entity:
        name: User
        children:
          - field.long: id
          - field.string[]: tags
          - field.string:
              name: email
              required: true
";

const ORDERS_JSON: &str = r#"{ "metadata.root": { "package": "shop", "children": [
  { "object.entity": { "name": "Order", "children": [
    { "field.long": { "name": "id" } },
    { "field.long": { "name": "userId", "@required": true } }
  ] } }
] } }"#;

fn load(dir: &Scratch) -> metaobjects::loader::LoadResult {
    let mut registry = default_registry().expect("the built-in providers compose");
    registry.seal();
    let collection =
        resolve_collection(&dir.0, None, &NamingRegistry::builtin()).expect("the project resolves");
    let (sources, read_errors) = collection.read_sources();
    assert!(read_errors.is_empty(), "{read_errors:?}");
    Loader::new(&registry).load_sources(&sources)
}

#[test]
fn a_project_of_yaml_and_json_files_loads_as_one_model() {
    let s = Scratch::new();
    s.write(
        ".metaobjects/config.json",
        &json!({ "schema_version": 1 }).to_string(),
    );
    s.write("metaobjects/meta.users.yaml", USERS_YAML);
    s.write("metaobjects/meta.orders.json", ORDERS_JSON);
    // A file under `_pending` is not part of the model.
    s.write("metaobjects/_pending/meta.draft.yaml", "not: [valid");
    let result = load(&s);
    assert!(result.errors.is_empty(), "{:?}", result.errors);
    let canonical = metaobjects::serializer::canonical_serialize(&result.tree, result.root);
    assert!(canonical.contains("\"User\""), "{canonical}");
    assert!(canonical.contains("\"Order\""), "{canonical}");
    assert!(
        canonical.contains("\"isArray\": true"),
        "the `[]` key suffix becomes isArray: {canonical}"
    );
}

#[test]
fn a_bad_yaml_file_reports_its_own_path_and_position() {
    let s = Scratch::new();
    s.write(
        ".metaobjects/config.json",
        &json!({ "schema_version": 1 }).to_string(),
    );
    s.write(
        "metaobjects/meta.bad.yaml",
        "metadata:\n  children:\n    - object.entity:\n        name: A\n        children:\n          - field.nonesuch: x\n",
    );
    let result = load(&s);
    let err = result
        .errors
        .first()
        .expect("an unknown subtype is an error");
    assert_eq!(err.source.format(), "yaml");
    assert!(
        err.source.files()[0].ends_with("meta.bad.yaml"),
        "{:?}",
        err.source.files()
    );
    let pos = err.source.yaml_position().expect("a position");
    assert_eq!(
        (pos.line, pos.col),
        (6, 13),
        "the wrapper key's line and column"
    );
}

#[test]
fn the_shipped_libraries_load_clean_from_their_embedded_yaml() {
    let s = Scratch::new();
    s.write(
        ".metaobjects/config.json",
        &json!({ "schema_version": 1, "libraries": ["iam", "iam/db", "iam/signin", "iam/signin-db", "ai", "ai/db", "audit", "audit/db", "timers"] }).to_string(),
    );
    s.write("metaobjects/meta.users.yaml", USERS_YAML);
    let result = load(&s);
    assert!(result.errors.is_empty(), "{:?}", result.errors);
    let canonical = metaobjects::serializer::canonical_serialize(&result.tree, result.root);
    assert!(
        canonical.contains("\"User\""),
        "the project's own entity is there"
    );
    assert!(
        canonical.len() > 20_000,
        "the libraries added their design to the model ({} bytes)",
        canonical.len()
    );
}

/// `iam/db` beside an operation guarded by `permission`.
fn load_iam(permission: &str) -> metaobjects::loader::LoadResult {
    load_iam_layer("iam/db", permission)
}

fn load_iam_layer(layer: &str, permission: &str) -> metaobjects::loader::LoadResult {
    let s = Scratch::new();
    s.write(
        ".metaobjects/config.json",
        &json!({ "schema_version": 1, "libraries": [layer] }).to_string(),
    );
    s.write(
        "metaobjects/meta.app.json",
        &json!({ "metadata.root": { "package": "acme::purchasing", "children": [
            { "api.operational": { "name": "Purchasing", "children": [
                { "operation.command": { "name": "approve", "@permission": permission } }
            ] } }
        ] } })
        .to_string(),
    );
    load(&s)
}

/// The loader refuses a malformed many-to-many junction, so a clean load also says that
/// `GroupMember` is still a `through` with its status and source.
#[test]
fn iam_groups_roles_memberships_and_permission_keys_fit_an_organisation() {
    let result = load_iam("purchasing.approve");
    assert!(result.errors.is_empty(), "{:?}", result.errors);
    let tree = &result.tree;
    let child = |parent, name: &str| {
        *tree
            .children(parent)
            .iter()
            .find(|&&c| tree.node(c).name == name)
            .unwrap_or_else(|| panic!("no child {name}"))
    };
    let attr = |path: [&str; 2], name: &str| {
        let node = child(child(result.root, path[0]), path[1]);
        tree.attr(node, name).cloned()
    };

    assert_eq!(
        attr(["Group", "uqGroupKey"], "fields"),
        Some(json!(["organisationId", "key"]))
    );
    assert_eq!(
        attr(["Group", "organisationId"], "required"),
        Some(json!(true))
    );
    assert_eq!(
        attr(["Role", "uqRoleKey"], "fields"),
        Some(json!(["organisationId", "key"]))
    );
    assert_eq!(attr(["Role", "organisationId"], "required"), None);
    assert_eq!(
        attr(["Role", "uqBuiltInRoleKey"], "where"),
        Some(json!("organisation_id IS NULL"))
    );
    assert_eq!(
        attr(["GroupMember", "status"], "default"),
        Some(json!("active"))
    );
    assert_eq!(
        attr(["GroupMember", "source"], "default"),
        Some(json!("manual"))
    );

    let description = attr(["Permission", "key"], "description").unwrap();
    assert!(
        description
            .as_str()
            .unwrap()
            .contains("such as `purchasing.approve`")
    );
    // The colon form is refused, so the clean load above is not vacuous.
    assert!(!load_iam("purchasing:approve").errors.is_empty());
}

#[test]
fn iam_sign_in_layers_add_six_records_that_hold_only_a_token_hash() {
    let objects = |layer: &str| {
        let result = load_iam_layer(layer, "purchasing.approve");
        assert!(result.errors.is_empty(), "{layer}: {:?}", result.errors);
        let tree = &result.tree;
        tree.children(result.root)
            .iter()
            .filter(|&&c| tree.node(c).type_name == "object")
            .map(|&c| {
                let members: Vec<String> = tree
                    .children(c)
                    .iter()
                    .map(|&m| tree.node(m).name.clone())
                    .collect();
                (tree.node(c).name.clone(), members)
            })
            .collect::<std::collections::BTreeMap<_, _>>()
    };
    for (base, layer) in [("iam", "iam/signin"), ("iam/db", "iam/signin-db")] {
        let (before, after) = (objects(base), objects(layer));
        let added: Vec<&str> = after
            .keys()
            .filter(|name| !before.contains_key(*name))
            .map(String::as_str)
            .collect();
        assert_eq!(
            added,
            [
                "ApiToken",
                "EmailDomain",
                "Invitation",
                "Session",
                "SignInConnection",
                "UserIdentity"
            ]
        );
        for (name, members) in &before {
            assert_eq!(&after[name], members, "{layer} changed {name}");
        }
        for name in ["ApiToken", "Invitation", "Session"] {
            let token_fields: Vec<&str> = after[name]
                .iter()
                .map(String::as_str)
                .filter(|m| m.starts_with("token"))
                .collect();
            assert_eq!(token_fields, ["tokenHash", "tokenPrefix"], "{name}");
        }
    }
}

/// `audit` alone says nothing about storage; `audit/db` adds one table and the read-only view
/// over it. Neither references another library.
#[test]
fn audit_is_one_table_and_the_view_people_read_it_through() {
    for (layer, sources) in [("audit", 0), ("audit/db", 1)] {
        let result = load_iam_layer(layer, "purchasing.approve");
        assert!(result.errors.is_empty(), "{layer}: {:?}", result.errors);
        let tree = &result.tree;
        let objects: Vec<_> = tree
            .children(result.root)
            .iter()
            .copied()
            .filter(|&c| tree.node(c).type_name == "object")
            .collect();
        let names: Vec<&str> = objects
            .iter()
            .map(|&o| tree.node(o).name.as_str())
            .collect();
        assert_eq!(names, ["AuditEntry", "AuditRecord"]);
        for object in objects {
            let named = |type_name: &str| -> Vec<&str> {
                tree.children(object)
                    .iter()
                    .filter(|&&m| tree.node(m).type_name == type_name)
                    .map(|&m| tree.node(m).name.as_str())
                    .collect()
            };
            assert_eq!(
                named("field"),
                [
                    "id",
                    "occurredAt",
                    "actorKind",
                    "actorId",
                    "organisationId",
                    "objectName",
                    "recordKey",
                    "action",
                    "operation",
                    "valuesBefore",
                    "valuesAfter",
                    "reason"
                ]
            );
            assert_eq!(named("source").len(), sources, "{layer}");
            assert_eq!(named("identity"), ["pk"]);
        }
    }
}

/// `timers` declares TimerQuestion, TimerRow and the GET /timers query with permission
/// `timers.read`, and declares no storage source.
#[test]
fn timers_declares_question_row_and_guarded_read_query() {
    let result = load_iam_layer("timers", "purchasing.approve");
    assert!(result.errors.is_empty(), "{:?}", result.errors);
    let tree = &result.tree;
    let objects: Vec<_> = tree
        .children(result.root)
        .iter()
        .copied()
        .filter(|&c| tree.node(c).type_name == "object")
        .collect();
    let names: Vec<&str> = objects
        .iter()
        .map(|&o| tree.node(o).name.as_str())
        .collect();
    assert_eq!(names, ["TimerQuestion", "TimerRow"]);
    for &object in &objects {
        assert!(
            tree.children(object)
                .iter()
                .all(|&m| tree.node(m).type_name != "source")
        );
    }
    let fields_of = |name: &str| -> Vec<&str> {
        let obj = *objects
            .iter()
            .find(|&&o| tree.node(o).name == name)
            .unwrap();
        tree.children(obj)
            .iter()
            .filter(|&&m| tree.node(m).type_name == "field")
            .map(|&m| tree.node(m).name.as_str())
            .collect()
    };
    assert_eq!(
        fields_of("TimerQuestion"),
        [
            "includeZero",
            "slowerThanMs",
            "minCalls",
            "changedSince",
            "top"
        ]
    );
    assert_eq!(
        fields_of("TimerRow"),
        [
            "name", "kind", "calls", "failed", "totalMs", "p50Ms", "p95Ms", "maxMs"
        ]
    );
    let api = *tree
        .children(result.root)
        .iter()
        .find(|&&c| tree.node(c).type_name == "api" && tree.node(c).name == "Timers")
        .expect("Timers api.operational");
    let op = *tree
        .children(api)
        .iter()
        .find(|&&c| tree.node(c).type_name == "operation" && tree.node(c).name == "timers")
        .expect("timers operation.query");
    assert_eq!(tree.attr(op, "permission"), Some(&json!("timers.read")));
    assert_eq!(tree.attr(op, "many"), Some(&json!(true)));
}
