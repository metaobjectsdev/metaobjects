//! Loader behaviour the shared metamodel corpus does not pin, checked against what
//! the TypeScript reference parser does.

use metaobjects::loader::{Loader, metadata_files};
use metaobjects::providers::default_registry;
use metaobjects::serializer::canonical_serialize;

fn load(sources: &[(&str, &str)]) -> metaobjects::LoadResult {
    let registry = default_registry().expect("the built-in providers compose");
    let owned: Vec<(String, String)> = sources
        .iter()
        .map(|(id, text)| (id.to_string(), text.to_string()))
        .collect();
    Loader::new(&registry).load_sources(&owned)
}

fn codes(result: &metaobjects::LoadResult) -> Vec<&'static str> {
    result.errors.iter().map(|e| e.code).collect()
}

#[test]
fn a_schema_key_beside_the_wrapper_is_not_a_wrapper() {
    let r = load(&[(
        "meta.a.json",
        r#"{"$schema": "https://example.invalid/schema.json",
            "metadata.root": {"package": "acme", "children": [
              {"object.entity": {"name": "A"}}]}}"#,
    )]);
    assert!(r.errors.is_empty(), "{:?}", r.errors);
    assert!(canonical_serialize(&r.tree, r.root).contains("\"A\""));
}

#[test]
fn two_wrapper_keys_are_refused() {
    let r = load(&[(
        "meta.a.json",
        r#"{"metadata.root": {}, "object.entity": {"name": "A"}}"#,
    )]);
    assert_eq!(codes(&r), ["ERR_TOP_LEVEL_NOT_OBJECT"]);
}

#[test]
fn malformed_children_are_errors_not_silent_drops() {
    for children in [
        r#"{"object.entity": {"name": "A"}}"#,
        r#"[5]"#,
        r#"[{}]"#,
        r#"[{"object.entity": {"name": "A"}, "object.value": {"name": "B"}}]"#,
    ] {
        let doc = format!(r#"{{"metadata.root": {{"package": "acme", "children": {children}}}}}"#);
        let r = load(&[("meta.a.json", &doc)]);
        assert_eq!(
            codes(&r),
            ["ERR_TOP_LEVEL_NOT_OBJECT"],
            "children: {children}"
        );
    }
}

#[test]
fn structural_keys_take_exact_json_types() {
    let cases = [
        (r#""abstract": "no""#, "ERR_BAD_ATTR_VALUE"),
        (r#""isArray": 1"#, "ERR_BAD_ATTR_VALUE"),
        (r#""package": 7"#, "ERR_BAD_ATTR_VALUE"),
        (r#""extends": 7"#, "ERR_UNRESOLVED_SUPER"),
    ];
    for (key, code) in cases {
        let doc = format!(
            r#"{{"metadata.root": {{"package": "acme", "children": [
                 {{"object.entity": {{"name": "A", {key}}}}}]}}}}"#
        );
        let r = load(&[("meta.a.json", &doc)]);
        assert!(codes(&r).contains(&code), "{key}: {:?}", r.errors);
    }
}

#[test]
fn only_a_literal_true_makes_an_overlay() {
    // `"overlay": "false"` is a plain declaration, so it needs no merge target.
    let r = load(&[(
        "meta.a.json",
        r#"{"metadata.root": {"package": "acme", "children": [
             {"object.entity": {"name": "A", "overlay": "false"}}]}}"#,
    )]);
    assert!(
        !codes(&r).contains(&"ERR_OVERLAY_NO_TARGET"),
        "{:?}",
        r.errors
    );
}

#[test]
fn same_named_siblings_in_one_file_merge() {
    let r = load(&[(
        "meta.a.json",
        r#"{"metadata.root": {"package": "acme", "children": [
             {"object.entity": {"name": "A", "children": [
               {"field.string": {"name": "x", "@maxLength": 5}},
               {"field.string": {"name": "x", "@required": true}}]}}]}}"#,
    )]);
    assert!(r.errors.is_empty(), "{:?}", r.errors);
    let out = canonical_serialize(&r.tree, r.root);
    assert_eq!(out.matches("\"name\": \"x\"").count(), 1, "{out}");
    assert!(out.contains("\"@maxLength\": 5") && out.contains("\"@required\": true"));
}

#[test]
fn unnamed_nodes_never_merge() {
    let file = |attr: &str| {
        format!(
            r#"{{"metadata.root": {{"package": "acme", "children": [
                 {{"object.entity": {{"name": "A", "children": [
                   {{"field.string": {{"name": "x", "children": [
                     {{"validator.length": {{"@max": {attr}}}}}]}}}}]}}}}]}}}}"#
        )
    };
    let (a, b) = (file("5"), file("9"));
    let r = load(&[("meta.a.json", &a), ("meta.b.json", &b)]);
    assert!(r.errors.is_empty(), "{:?}", r.errors);
    let out = canonical_serialize(&r.tree, r.root);
    assert_eq!(out.matches("validator.length").count(), 2, "{out}");
}

#[test]
fn the_loader_reads_pending_directories() {
    let dir = std::env::temp_dir().join(format!("mo-rust-pending-{}", std::process::id()));
    let pending = dir.join("_pending");
    std::fs::create_dir_all(&pending).expect("temp dir");
    std::fs::write(pending.join("meta.p.json"), "{}").expect("write");
    let all = metadata_files(&dir, false).expect("walk");
    let skipped = metadata_files(&dir, true).expect("walk");
    std::fs::remove_dir_all(&dir).expect("clean up");
    assert_eq!((all.len(), skipped.len()), (1, 0));
}

#[cfg(unix)]
#[test]
fn a_symlink_cycle_is_walked_once() {
    let dir = std::env::temp_dir().join(format!("mo-rust-symlink-{}", std::process::id()));
    let sub = dir.join("sub");
    std::fs::create_dir_all(&sub).expect("temp dir");
    std::fs::write(sub.join("meta.a.json"), "{}").expect("write");
    // sub/loop -> .. : a cycle back to the walk's own root.
    std::os::unix::fs::symlink("..", sub.join("loop")).expect("symlink");
    let found = metadata_files(&dir, false);
    std::fs::remove_dir_all(&dir).expect("clean up");
    assert_eq!(found.expect("walk").len(), 1);
}

// The TypeScript reference keeps an empty-object placeholder for a YAML child
// that could not be desugared, so a later sibling's error keeps its source
// index (and its no-wrapper complaint is a warning there, not an error).
#[test]
fn a_bad_yaml_child_keeps_later_sibling_indices_stable() {
    let r = load(&[(
        "meta.a.yaml",
        "metadata.root:\n  name: test\n  package: acme\n  children:\n    - object.entity:\n        name: Thing\n        children:\n          - field.string: a\n            field.int: b\n          - field.nonesuch: c\n",
    )]);
    assert_eq!(codes(&r), ["ERR_MALFORMED_YAML", "ERR_UNKNOWN_SUBTYPE"]);
    assert_eq!(r.errors[0].source.json_path(), Some("$"));
    assert_eq!(
        r.errors[1].source.json_path(),
        Some("$['metadata.root'].children[0]['object.entity'].children[1]['field.nonesuch']")
    );
}

// The TypeScript reference reports one ERR_YAML_COERCION per non-string element
// of a string-array value, not just the first.
#[test]
fn string_array_coercion_reports_every_bad_element() {
    let r = load(&[(
        "meta.a.yaml",
        "metadata.root:\n  name: test\n  package: acme\n  children:\n    - object.entity:\n        name: Thing\n        children:\n          - field.enum:\n              name: color\n              values: [true, false]\n",
    )]);
    assert_eq!(codes(&r), ["ERR_YAML_COERCION", "ERR_YAML_COERCION"]);
    for (i, e) in r.errors.iter().enumerate() {
        assert!(
            e.message.contains(&format!("'@values[{i}]'")),
            "{i}: {}",
            e.message
        );
        assert_eq!(e.source.json_path(), Some("$"), "{i}: {:?}", e.source);
    }
}

#[test]
fn a_load_records_the_time_of_every_phase() {
    use metaobjects::timing::{
        PHASE_FREEZE, PHASE_JSON, PHASE_MERGE, PHASE_REFS, PHASE_SUPERS, PHASE_TREE, PHASE_VALIDATE,
    };
    let r = load(&[(
        "meta.a.json",
        r#"{"metadata.root": {"package": "acme", "children": [
              {"object.entity": {"name": "A"}}]}}"#,
    )]);
    let names: Vec<&str> = r.timings.phases.iter().map(|t| t.name).collect();
    assert_eq!(
        names,
        [
            PHASE_JSON,
            PHASE_TREE,
            PHASE_MERGE,
            PHASE_SUPERS,
            PHASE_VALIDATE,
            PHASE_REFS,
            PHASE_FREEZE
        ]
    );
    assert!(r.timings.total() > std::time::Duration::ZERO);
}

#[test]
fn a_yaml_load_times_its_own_parse_phase() {
    use metaobjects::timing::{PHASE_JSON, PHASE_YAML};
    let r = load(&[(
        "meta.a.yaml",
        "metadata:\n  package: acme\n  children:\n    - object.entity: A\n",
    )]);
    assert!(r.errors.is_empty(), "{:?}", r.errors);
    let names: Vec<&str> = r.timings.phases.iter().map(|t| t.name).collect();
    assert!(names.contains(&PHASE_YAML), "{names:?}");
    assert!(!names.contains(&PHASE_JSON), "{names:?}");
}

#[test]
fn declared_properties_attr_refuses_list_values_and_undeclared_bag_allows_them() {
    // 1. Inline JSON @enumDoc with a list
    let inline = load(&[(
        "meta.ai.json",
        r#"{"metadata.root": {"package": "acme::ai", "children": [
              {"object.value": {"name": "AnswerPayload", "children": [
                {"field.enum": {"name": "confidence", "@values": ["HIGH", "LOW"],
                  "@enumDoc": {"HIGH": ["Directly supported.", "Verified."], "LOW": "A guess."}}}
              ]}}
            ]}}"#,
    )]);
    assert_eq!(codes(&inline), ["ERR_BAD_ATTR_VALUE"]);
    assert!(inline.errors[0].message.contains("field.enum 'confidence'"));
    assert!(inline.errors[0].message.contains("@enumDoc"));
    assert!(inline.errors[0].message.contains("'HIGH'"));
    assert!(
        inline.errors[0]
            .message
            .contains("single text, number or true/false")
    );

    // 2. Explicit attr.properties child for declared @enumAlias with a list
    let child = load(&[(
        "meta.ai.json",
        r#"{"metadata.root": {"package": "acme::ai", "children": [
              {"object.value": {"name": "AnswerPayload", "children": [
                {"field.enum": {"name": "confidence", "@values": ["HIGH", "LOW"], "children": [
                  {"attr.properties": {"name": "enumAlias", "value": {"hi": ["HIGH", "VERY_HIGH"]}}}
                ]}}
              ]}}
            ]}}"#,
    )]);
    assert_eq!(codes(&child), ["ERR_BAD_ATTR_VALUE"]);
    assert!(child.errors[0].message.contains("@enumAlias"));
    assert!(child.errors[0].message.contains("'hi'"));
    assert!(
        child.errors[0]
            .message
            .contains("single text, number or true/false")
    );

    // 3. @stringValueMap with a list emits one ERR_BAD_ATTR_VALUE
    let svm = load(&[(
        "meta.ai.json",
        r#"{"metadata.root": {"package": "acme::ai", "children": [
              {"object.value": {"name": "AnswerPayload", "children": [
                {"field.enum": {"name": "confidence", "@values": ["HIGH", "LOW"],
                  "@stringValueMap": {"HIGH": ["hi"], "LOW": "lo"}}}
              ]}}
            ]}}"#,
    )]);
    assert_eq!(codes(&svm), ["ERR_BAD_ATTR_VALUE"]);
    assert!(svm.errors[0].message.contains("@stringValueMap"));
    assert!(svm.errors[0].message.contains("'HIGH'"));

    // 4. Overlay file adding @enumDoc with a list
    let overlay = load(&[
        (
            "meta.base.json",
            r#"{"metadata.root": {"package": "acme::ai", "children": [
                  {"object.value": {"name": "AnswerPayload", "children": [
                    {"field.enum": {"name": "confidence", "@values": ["HIGH", "LOW"]}}
                  ]}}
                ]}}"#,
        ),
        (
            "meta.overlay.json",
            r#"{"metadata.root": {"package": "acme::ai", "children": [
                  {"object.value": {"name": "AnswerPayload", "overlay": true, "children": [
                    {"field.enum": {"name": "confidence", "overlay": true, "@enumDoc": {"HIGH": ["a", "b"]}}}
                  ]}}
                ]}}"#,
        ),
    ]);
    assert_eq!(codes(&overlay), ["ERR_BAD_ATTR_VALUE"]);
    assert!(overlay.errors[0].message.contains("'HIGH'"));

    // 5. YAML inline enumDoc with a list
    let yaml = load(&[(
        "meta.ai.yaml",
        "metadata:\n  package: acme::ai\n  children:\n    - object.value:\n        name: AnswerPayload\n        children:\n          - field.enum:\n              name: confidence\n              values: [HIGH, LOW]\n              enumDoc:\n                HIGH: [a, b]\n                LOW: A guess.\n",
    )]);
    assert_eq!(codes(&yaml), ["ERR_BAD_ATTR_VALUE"]);
    assert!(yaml.errors[0].message.contains("field.enum 'confidence'"));
    assert!(yaml.errors[0].message.contains("@enumDoc"));
    assert!(yaml.errors[0].message.contains("'HIGH'"));

    // 6. Undeclared attr.properties bag stays free-form and allows lists
    let bag = load(&[(
        "meta.cli.json",
        r#"{"metadata.root": {"package": "acme::ai", "children": [
              {"object.value": {"name": "Cli", "children": [
                {"attr.properties": {"name": "cli", "value": {"bin": "tool", "refused": ["add", "rm"]}}}
              ]}}
            ]}}"#,
    )]);
    assert!(bag.errors.is_empty(), "{:?}", bag.errors);
}

#[test]
fn declared_properties_attr_refuses_object_values_and_undeclared_bag_allows_them() {
    // 1. Inline JSON @enumDoc with a nested object
    let inline = load(&[(
        "meta.ai.json",
        r#"{"metadata.root": {"package": "acme::ai", "children": [
              {"object.value": {"name": "AnswerPayload", "children": [
                {"field.enum": {"name": "confidence", "@values": ["HIGH", "LOW"],
                  "@enumDoc": {"HIGH": {"short": "Direct", "detail": "Verified."}, "LOW": "A guess."}}}
              ]}}
            ]}}"#,
    )]);
    assert_eq!(codes(&inline), ["ERR_BAD_ATTR_VALUE"]);
    assert!(inline.errors[0].message.contains("field.enum 'confidence'"));
    assert!(inline.errors[0].message.contains("@enumDoc"));
    assert!(inline.errors[0].message.contains("'HIGH'"));
    assert!(inline.errors[0].message.contains("cannot be an object"));
    assert!(
        inline.errors[0]
            .message
            .contains("single text, number or true/false")
    );

    // 2. Explicit attr.properties child for declared @enumAlias with a nested object
    let child = load(&[(
        "meta.ai.json",
        r#"{"metadata.root": {"package": "acme::ai", "children": [
              {"object.value": {"name": "AnswerPayload", "children": [
                {"field.enum": {"name": "confidence", "@values": ["HIGH", "LOW"], "children": [
                  {"attr.properties": {"name": "enumAlias", "value": {"hi": {"target": "HIGH"}}}}
                ]}}
              ]}}
            ]}}"#,
    )]);
    assert_eq!(codes(&child), ["ERR_BAD_ATTR_VALUE"]);
    assert!(child.errors[0].message.contains("@enumAlias"));
    assert!(child.errors[0].message.contains("'hi'"));
    assert!(child.errors[0].message.contains("cannot be an object"));

    // 3. @stringValueMap with a nested object emits one ERR_BAD_ATTR_VALUE
    let svm = load(&[(
        "meta.ai.json",
        r#"{"metadata.root": {"package": "acme::ai", "children": [
              {"object.value": {"name": "AnswerPayload", "children": [
                {"field.enum": {"name": "confidence", "@values": ["HIGH", "LOW"],
                  "@stringValueMap": {"HIGH": {"db": "hi"}, "LOW": "lo"}}}
              ]}}
            ]}}"#,
    )]);
    assert_eq!(codes(&svm), ["ERR_BAD_ATTR_VALUE"]);
    assert!(svm.errors[0].message.contains("@stringValueMap"));
    assert!(svm.errors[0].message.contains("'HIGH'"));
    assert!(svm.errors[0].message.contains("cannot be an object"));

    // 4. Overlay file adding @enumDoc with a nested object
    let overlay = load(&[
        (
            "meta.base.json",
            r#"{"metadata.root": {"package": "acme::ai", "children": [
                  {"object.value": {"name": "AnswerPayload", "children": [
                    {"field.enum": {"name": "confidence", "@values": ["HIGH", "LOW"]}}
                  ]}}
                ]}}"#,
        ),
        (
            "meta.overlay.json",
            r#"{"metadata.root": {"package": "acme::ai", "children": [
                  {"object.value": {"name": "AnswerPayload", "overlay": true, "children": [
                    {"field.enum": {"name": "confidence", "overlay": true, "@enumDoc": {"HIGH": {"summary": "Direct"}}}}
                  ]}}
                ]}}"#,
        ),
    ]);
    assert_eq!(codes(&overlay), ["ERR_BAD_ATTR_VALUE"]);
    assert!(overlay.errors[0].message.contains("'HIGH'"));
    assert!(overlay.errors[0].message.contains("cannot be an object"));

    // 5. YAML inline enumDoc with a nested object
    let yaml = load(&[(
        "meta.ai.yaml",
        "metadata:\n  package: acme::ai\n  children:\n    - object.value:\n        name: AnswerPayload\n        children:\n          - field.enum:\n              name: confidence\n              values: [HIGH, LOW]\n              enumDoc:\n                HIGH:\n                  summary: Direct\n                LOW: A guess.\n",
    )]);
    assert_eq!(codes(&yaml), ["ERR_BAD_ATTR_VALUE"]);
    assert!(yaml.errors[0].message.contains("field.enum 'confidence'"));
    assert!(yaml.errors[0].message.contains("@enumDoc"));
    assert!(yaml.errors[0].message.contains("'HIGH'"));
    assert!(yaml.errors[0].message.contains("cannot be an object"));

    // 6. Undeclared attr.properties bag stays free-form and allows nested objects, lists, and numbers
    let bag = load(&[(
        "meta.cli.json",
        r#"{"metadata.root": {"package": "acme::ai", "children": [
              {"object.value": {"name": "Cli", "children": [
                {"attr.properties": {"name": "cli", "value": {"bin": "tool", "retries": 3, "refused": ["add", "rm"], "nested": {"mode": "fast"}}}}
              ]}}
            ]}}"#,
    )]);
    assert!(bag.errors.is_empty(), "{:?}", bag.errors);
}

#[test]
fn declared_properties_attr_refuses_null_values_and_undeclared_bag_allows_them() {
    // 1. Inline JSON @enumDoc with null
    let inline = load(&[(
        "meta.ai.json",
        r#"{"metadata.root": {"package": "acme::ai", "children": [
              {"object.value": {"name": "AnswerPayload", "children": [
                {"field.enum": {"name": "confidence", "@values": ["HIGH", "LOW"],
                  "@enumDoc": {"HIGH": "Direct.", "LOW": null}}}
              ]}}
            ]}}"#,
    )]);
    assert_eq!(codes(&inline), ["ERR_BAD_ATTR_VALUE"]);
    assert!(inline.errors[0].message.contains("field.enum 'confidence'"));
    assert!(inline.errors[0].message.contains("@enumDoc"));
    assert!(inline.errors[0].message.contains("'LOW'"));
    assert!(inline.errors[0].message.contains("cannot be empty (null)"));
    assert!(
        inline.errors[0]
            .message
            .contains("single text, number or true/false")
    );

    // 2. Explicit attr.properties child for declared @enumAlias with null
    let child = load(&[(
        "meta.ai.json",
        r#"{"metadata.root": {"package": "acme::ai", "children": [
              {"object.value": {"name": "AnswerPayload", "children": [
                {"field.enum": {"name": "confidence", "@values": ["HIGH", "LOW"], "children": [
                  {"attr.properties": {"name": "enumAlias", "value": {"hi": null}}}
                ]}}
              ]}}
            ]}}"#,
    )]);
    assert_eq!(codes(&child), ["ERR_BAD_ATTR_VALUE"]);
    assert!(child.errors[0].message.contains("@enumAlias"));
    assert!(child.errors[0].message.contains("'hi'"));
    assert!(child.errors[0].message.contains("cannot be empty (null)"));

    // 3. @stringValueMap with null emits one ERR_BAD_ATTR_VALUE
    let svm = load(&[(
        "meta.ai.json",
        r#"{"metadata.root": {"package": "acme::ai", "children": [
              {"object.value": {"name": "AnswerPayload", "children": [
                {"field.enum": {"name": "confidence", "@values": ["HIGH", "LOW"],
                  "@stringValueMap": {"HIGH": "hi", "LOW": null}}}
              ]}}
            ]}}"#,
    )]);
    assert_eq!(codes(&svm), ["ERR_BAD_ATTR_VALUE"]);
    assert!(svm.errors[0].message.contains("@stringValueMap"));
    assert!(svm.errors[0].message.contains("'LOW'"));
    assert!(svm.errors[0].message.contains("cannot be empty (null)"));

    // 4. Overlay file adding @enumDoc with null
    let overlay = load(&[
        (
            "meta.base.json",
            r#"{"metadata.root": {"package": "acme::ai", "children": [
                  {"object.value": {"name": "AnswerPayload", "children": [
                    {"field.enum": {"name": "confidence", "@values": ["HIGH", "LOW"]}}
                  ]}}
                ]}}"#,
        ),
        (
            "meta.overlay.json",
            r#"{"metadata.root": {"package": "acme::ai", "children": [
                  {"object.value": {"name": "AnswerPayload", "overlay": true, "children": [
                    {"field.enum": {"name": "confidence", "overlay": true, "@enumDoc": {"LOW": null}}}
                  ]}}
                ]}}"#,
        ),
    ]);
    assert_eq!(codes(&overlay), ["ERR_BAD_ATTR_VALUE"]);
    assert!(overlay.errors[0].message.contains("'LOW'"));
    assert!(overlay.errors[0].message.contains("cannot be empty (null)"));

    // 5. YAML inline enumDoc with null
    let yaml = load(&[(
        "meta.ai.yaml",
        "metadata:\n  package: acme::ai\n  children:\n    - object.value:\n        name: AnswerPayload\n        children:\n          - field.enum:\n              name: confidence\n              values: [HIGH, LOW]\n              enumDoc:\n                HIGH: Direct.\n                LOW: null\n",
    )]);
    assert_eq!(codes(&yaml), ["ERR_BAD_ATTR_VALUE"]);
    assert!(yaml.errors[0].message.contains("field.enum 'confidence'"));
    assert!(yaml.errors[0].message.contains("@enumDoc"));
    assert!(yaml.errors[0].message.contains("'LOW'"));
    assert!(yaml.errors[0].message.contains("cannot be empty (null)"));

    // 6. Undeclared attr.properties bag stays free-form and allows null
    let bag = load(&[(
        "meta.cli.json",
        r#"{"metadata.root": {"package": "acme::ai", "children": [
              {"object.value": {"name": "Cli", "children": [
                {"attr.properties": {"name": "cli", "value": {"bin": "tool", "empty": null}}}
              ]}}
            ]}}"#,
    )]);
    assert!(bag.errors.is_empty(), "{:?}", bag.errors);
}

#[test]
fn single_type_subtype_reference_keeps_indefinite_article() {
    let missing_vowel = load(&[(
        "meta.sys.yaml",
        "metadata.root:\n  package: acme\n  children:\n    - system.software:\n        name: S\n        children:\n          - app.job: { name: j, extracts: NoSuchObj }\n",
    )]);
    assert_eq!(codes(&missing_vowel), ["ERR_REF_UNRESOLVED"]);
    assert!(
        missing_vowel.errors[0]
            .message
            .contains("does not resolve to an object.entity or an object.projection."),
        "got: {}",
        missing_vowel.errors[0].message
    );

    let missing_consonant = load(&[(
        "meta.sys.yaml",
        "metadata.root:\n  package: acme\n  children:\n    - system.software:\n        name: S\n        children:\n          - role.service:\n              name: api\n              children:\n                - grant.rdb: { name: g1, resource: Missing, access: read }\n",
    )]);
    assert_eq!(codes(&missing_consonant), ["ERR_REF_UNRESOLVED"]);
    assert!(
        missing_consonant.errors[0]
            .message
            .contains("does not resolve to a resource.rdb."),
        "got: {}",
        missing_consonant.errors[0].message
    );
}

#[test]
fn root_not_metadata_is_refused_in_multi_file_loads_and_valid_roots_keep_loading() {
    for (id, text) in [
        (
            "meta.bare.json",
            r#"{"metadata": {"package": "acme", "children": []}}"#,
        ),
        (
            "meta.root.json",
            r#"{"metadata.root": {"package": "acme", "children": []}}"#,
        ),
        (
            "meta.bare.yaml",
            "metadata:\n  package: acme\n  children: []\n",
        ),
        (
            "meta.root.yaml",
            "metadata.root:\n  package: acme\n  children: []\n",
        ),
    ] {
        let r = load(&[(id, text)]);
        assert!(r.errors.is_empty(), "{id}: {:?}", r.errors);
    }

    let bad_sub = load(&[("meta.bad.json", r#"{"metadata.bogus": {}}"#)]);
    assert_eq!(codes(&bad_sub), ["ERR_UNKNOWN_SUBTYPE"]);

    let multi = load(&[
        (
            "meta.order.json",
            r#"{"metadata.root": {"package": "acme", "children": [{"object.entity": {"name": "Order", "children": [{"field.long": {"name": "id"}}, {"identity.primary": {"name": "id", "@fields": ["id"]}}]}}]}}"#,
        ),
        (
            "meta.customer.yaml",
            "object.entity:\n  name: Customer\n  children:\n    - field.long:\n        name: id\n",
        ),
    ]);
    assert_eq!(codes(&multi), ["ERR_ROOT_NOT_METADATA"]);
    assert!(multi.errors[0].message.contains("meta.customer.yaml"));
    assert!(multi.errors[0].message.contains("object.entity"));
    assert!(multi.errors[0].message.contains("metadata:"));
    assert!(canonical_serialize(&multi.tree, multi.root).contains("\"Order\""));
    assert!(!canonical_serialize(&multi.tree, multi.root).contains("\"Customer\""));
}
