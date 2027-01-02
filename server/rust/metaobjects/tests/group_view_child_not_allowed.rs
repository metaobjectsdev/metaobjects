//! A `view.*` child directly under `group.views` is refused with `ERR_CHILD_NOT_ALLOWED`
//! in both default (non-strict) and strict loads, naming the view, group and object and
//! telling the author to declare the view under its field and name it in `@views`. A view
//! declared under its field keeps working in both modes.

use std::path::PathBuf;

use metaobjects::errors::ERR_CHILD_NOT_ALLOWED;
use metaobjects::loader::Loader;
use metaobjects::providers::default_registry;
use serde_json::Value;

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/conformance/error-group-view-child-not-allowed")
}

#[test]
fn view_under_group_views_is_refused_in_default_and_strict_loads() {
    let fixture = fixture_dir();
    let expected: Value = serde_json::from_str(
        &std::fs::read_to_string(fixture.join("expected-errors.json"))
            .expect("expected-errors.json"),
    )
    .expect("valid expected-errors.json");
    let expected_err = &expected["errors"][0];
    let expected_code = expected_err["code"].as_str().unwrap();
    let expected_path = expected_err["source"]["jsonPath"].as_str().unwrap();
    let needles: Vec<&str> = expected_err["messageIncludes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();

    let reg = default_registry().expect("default registry composes");
    for strict in [false, true] {
        let res = Loader::new(&reg)
            .strict(strict)
            .load_dir(&fixture.join("input"))
            .expect("fixture readable");
        assert_eq!(
            res.errors.len(),
            1,
            "strict={strict}: expected 1 error, got {:?}",
            res.errors
        );
        let err = &res.errors[0];
        assert_eq!(err.code, expected_code, "strict={strict}");
        assert_eq!(err.code, ERR_CHILD_NOT_ALLOWED, "strict={strict}");
        assert_eq!(
            err.source.json_path(),
            Some(expected_path),
            "strict={strict}"
        );
        for needle in &needles {
            assert!(
                err.message.contains(needle),
                "strict={strict}: expected {needle:?} in {:?}",
                err.message
            );
        }
    }
}

#[test]
fn view_under_field_still_loads_in_default_and_strict_loads() {
    let valid = r#"{
      "metadata.root": {
        "package": "demo",
        "children": [
          {
            "object.entity": {
              "name": "Order",
              "children": [
                { "field.long": { "name": "id" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
                { "field.string": { "name": "code", "children": [{ "view.text": { "name": "summary" } }] } },
                { "group.views": { "name": "list", "@views": ["code.summary"] } }
              ]
            }
          }
        ]
      }
    }"#;
    let reg = default_registry().expect("default registry composes");
    for strict in [false, true] {
        let res = Loader::new(&reg)
            .strict(strict)
            .load_sources(&[("valid.json".into(), valid.into())]);
        assert!(
            res.errors.is_empty(),
            "strict={strict}: expected no errors, got {:?}",
            res.errors
        );
    }
}
