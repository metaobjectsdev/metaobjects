//! Cross-port requirement-test-identity conformance corpus —
//! `fixtures/requirement-test-identity-conformance/`.
//!
//! Runs every case strictly and checks `identities` and `witnessKeyCollisions` against
//! `expected.json`.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use metaobjects::library::library_sources;
use metaobjects::loader::Loader;
use metaobjects::providers::default_registry;
use metaobjects::requirement_walk::{
    RequirementTestGrain, RequirementView, requirement_test_identities, witness_key_collisions,
};

const OPTION_KEYS: &[&str] = &["libraries", "grain", "filter"];

fn corpus() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/requirement-test-identity-conformance")
}

fn case_names() -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(corpus())
        .unwrap()
        .map(|e| e.unwrap())
        .filter(|e| e.path().is_dir())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

fn input_files_map(case: &Path) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for entry in std::fs::read_dir(case.join("input")).unwrap() {
        let p = entry.unwrap().path();
        if p.is_file() {
            out.insert(
                p.file_name().unwrap().to_string_lossy().into_owned(),
                std::fs::read_to_string(&p).unwrap(),
            );
        }
    }
    out
}

#[test]
fn all_requirement_test_identity_conformance_cases_match() {
    let names = case_names();
    assert!(!names.is_empty());

    let mut registry = default_registry().expect("default registry");
    registry.seal();

    for name in names {
        let case = corpus().join(&name);
        let options: Value = std::fs::read_to_string(case.join("options.json"))
            .map(|t| serde_json::from_str(&t).unwrap())
            .unwrap_or_else(|_| json!({}));
        let opts_obj = options.as_object().unwrap();
        let allowed: BTreeSet<&str> = OPTION_KEYS.iter().copied().collect();
        for k in opts_obj.keys() {
            assert!(allowed.contains(k.as_str()), "{name}: unknown option '{k}'");
        }

        let libraries: Vec<String> = opts_obj
            .get("libraries")
            .and_then(Value::as_array)
            .map(|a| a.iter().map(|v| v.as_str().unwrap().to_string()).collect())
            .unwrap_or_default();
        let grain = match opts_obj.get("grain").and_then(Value::as_str) {
            Some(g) => RequirementTestGrain::parse(g).expect("valid grain"),
            None => RequirementTestGrain::Concern,
        };
        let filter_name = opts_obj.get("filter").and_then(Value::as_str);

        let mut sources = library_sources(&libraries);
        for (fname, content) in input_files_map(&case) {
            sources.push((
                case.join("input")
                    .join(fname)
                    .to_string_lossy()
                    .into_owned(),
                content,
            ));
        }
        let loaded = Loader::new(&registry).load_sources(&sources);
        assert!(
            loaded.errors.is_empty(),
            "{name}: expected clean strict load, got: {:?}",
            loaded.errors
        );

        let all_filter = |_v: &RequirementView| true;
        let arch_filter = |v: &RequirementView| v.sub_type == "architectural";
        let live_filter = |v: &RequirementView| v.status.as_deref() == Some("live");
        let level5_filter = |v: &RequirementView| v.level == Some(5);
        let unlevelled_filter = |v: &RequirementView| v.level.is_none();
        let pkg_shop_filter = |v: &RequirementView| v.package == "acme::shop";
        let path_shop_filter =
            |v: &RequirementView| v.path == "Shop" || v.path.starts_with("Shop.");
        let claims_entity_filter =
            |v: &RequirementView| v.implemented_by_types.iter().any(|t| t == "object.entity");
        let filter_opt: Option<&dyn Fn(&RequirementView) -> bool> = match filter_name {
            None | Some("default") => None,
            Some("all") => Some(&all_filter),
            Some("architectural") => Some(&arch_filter),
            Some("live") => Some(&live_filter),
            Some("level-5") => Some(&level5_filter),
            Some("unlevelled") => Some(&unlevelled_filter),
            Some("package-acme-shop") => Some(&pkg_shop_filter),
            Some("path-under-Shop") => Some(&path_shop_filter),
            Some("claims-entity") => Some(&claims_entity_filter),
            Some(other) => panic!("{name}: unknown filter '{other}'"),
        };

        let tests = requirement_test_identities(&loaded.tree, loaded.root, grain, filter_opt, None);
        let collisions = witness_key_collisions(&tests);

        let actual_tests: Vec<Value> = tests
            .iter()
            .map(|t| {
                json!({
                    "package": t.package,
                    "path": t.path,
                    "unit": t.unit,
                    "id": t.id,
                    "witnessKey": t.witness_key,
                    "status": t.status,
                    "skip": t.skip,
                    "digest": t.digest,
                })
            })
            .collect();
        let actual_collisions: Vec<Value> = collisions.iter().map(|(a, b)| json!([a, b])).collect();

        let expected: Value =
            serde_json::from_str(&std::fs::read_to_string(case.join("expected.json")).unwrap())
                .unwrap();
        assert_eq!(
            Value::Array(actual_tests),
            expected["tests"],
            "{name}: tests mismatch"
        );
        assert_eq!(
            Value::Array(actual_collisions),
            expected["collisions"],
            "{name}: collisions mismatch"
        );
        proof::prove(&format!("requirement-test-identity-conformance/{name}"));
    }
}
