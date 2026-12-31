//! ADR-0078: a user who asks `cargo meta` for a feature that only another language has is told
//! so. This asks the tool for every entry of its message file and checks that the answer names
//! the feature, the language and its row of the public page.

#[path = "../../test-support/proof.rs"]
mod proof;

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use metaobjects_cli::main_with;
use serde_json::Value;

const ITEM: &str = r#"{ "object.entity": { "name": "Item", "children": [
    { "source.rdb": { "@table": "items" } },
    { "field.long": { "name": "id" } },
    { "field.long": { "name": "parentId" } },
    { "identity.primary": { "name": "pk", "@fields": ["id"] } },
    { "identity.reference": { "name": "refParent", "@fields": ["parentId"], "@references": "Item" } }
  ] } }"#;

/// A model that asks for each feature a word of the model asks for, by its row of the page.
const WORDS: &[(&str, &str, &str)] = &[
    (
        "callable-sources",
        "Totals and 1 more uses",
        r#"{ "object.projection": { "name": "Totals", "children": [
            { "source.rdb": { "@kind": "storedProc" } }, { "field.long": { "name": "total" } } ] } },
           { "object.projection": { "name": "Sums", "children": [
            { "source.rdb": { "@kind": "tableFunction" } }, { "field.long": { "name": "total" } } ] } }"#,
    ),
    (
        "relationship-fk",
        "Box uses",
        r#"{ "object.entity": { "name": "Box", "children": [
            { "source.rdb": { "@table": "boxes" } },
            { "field.long": { "name": "id" } },
            { "field.long": { "name": "itemId" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"] } },
            { "identity.reference": { "name": "refItem", "@fields": ["itemId"], "@references": "Item" } },
            { "relationship.association": { "name": "item", "@cardinality": "one", "@objectRef": "Item" } }
          ] } }"#,
    ),
];

/// What a project writes to ask for each setting.
fn setting(name: &str) -> &'static str {
    match name {
        "tenancy" => {
            r#""tenancy": { "tenant": "shop::Item" }, "verify": { "tenancy": { "globalKeys": [] } }"#
        }
        "api.rowCheck" => r#""api": { "guard": "required", "rowCheck": "on" }"#,
        other => panic!("say here what a project writes to ask for {other}"),
    }
}

struct Project(PathBuf);

impl Project {
    fn new(tag: &str) -> Self {
        let base = std::env::var_os("DEV_SCRATCH").map_or_else(std::env::temp_dir, PathBuf::from);
        let dir = base.join(format!("mo-port-gaps-{tag}-{}", std::process::id()));
        for folder in [".metaobjects", "metaobjects"] {
            std::fs::create_dir_all(dir.join(folder)).unwrap();
        }
        let p = Project(dir);
        p.write("", "");
        p
    }

    /// The project's settings and the objects it has beside `Item`.
    fn write(&self, settings: &str, objects: &str) {
        let comma = |more: &str| if more.is_empty() { "" } else { "," }.to_string() + more;
        std::fs::write(
            self.0.join(".metaobjects/config.json"),
            format!("{{ \"schema_version\": 1{} }}", comma(settings)),
        )
        .unwrap();
        std::fs::write(
            self.0.join("metaobjects/meta.shop.json"),
            format!(
                r#"{{ "metadata.root": {{ "package": "shop", "children": [{ITEM}{}] }} }}"#,
                comma(objects)
            ),
        )
        .unwrap();
    }

    fn run(&self, args: &[&str]) -> (i32, String) {
        let args: Vec<String> = args.iter().map(ToString::to_string).collect();
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let code = main_with(&args, &self.0, &mut out, &mut err);
        (code, String::from_utf8(err).unwrap())
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The row of the public page `answer` names, after checking that it is clear.
fn clear(asked: &str, answer: &str) -> String {
    const PAGE: &str = "/docs/features/language-differences.md#";
    assert!(answer.contains(asked), "{asked}: {answer}");
    assert!(answer.contains("available in Rust"), "{asked}: {answer}");
    let rows: Vec<&str> = answer.split(PAGE).skip(1).collect();
    assert_eq!(rows.len(), 1, "{asked}: {answer}");
    let row: String = rows[0]
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    assert!(!row.is_empty(), "{asked}: {answer}");
    row
}

#[test]
fn every_feature_another_language_has_gets_a_clear_answer() {
    let file =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../metaobjects-codegen/src/port-gaps.json");
    let texts: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    let names =
        |part: &str| -> Vec<String> { texts[part].as_object().unwrap().keys().cloned().collect() };
    let p = Project::new("all");
    let list = p.0.join("metaobjects.config.json");
    let mut rows = BTreeSet::new();

    assert!(!names("generators").is_empty() && !names("commands").is_empty());
    for name in names("generators") {
        let quoted = format!("\"{name}\"");
        let (code, err) = p.run(&["gen", "--generators", &name]);
        assert_eq!(code, 2);
        rows.insert(clear(&quoted, &err));
        let (code, err) = p.run(&["eject", &name]);
        assert_eq!(code, 2);
        clear(&quoted, &err);
        std::fs::write(&list, format!("{{ \"generators\": [{quoted}] }}")).unwrap();
        let (code, err) = p.run(&["gen"]);
        assert_eq!(code, 1);
        clear(&quoted, &err);
        std::fs::remove_file(&list).unwrap();
    }
    for name in names("commands") {
        let (code, err) = p.run(&[&name]);
        assert_eq!(code, 2);
        rows.insert(clear(&format!("\"{name}\""), &err));
    }
    assert!(
        names("settings").is_empty(),
        "a new setting needs a check in port_gaps.rs"
    );
    for name in names("stops") {
        p.write(setting(&name), "");
        std::fs::write(
            &list,
            r#"{ "generators": ["entity", "rules-names", "contract-types", "repository"] }"#,
        )
        .unwrap();
        let (code, err) = p.run(&["gen"]);
        assert_eq!(code, 1, "{err}");
        rows.insert(clear(&format!("\"{name}\""), &err));
        assert!(err.contains("Stopped: repository."), "{err}");
        std::fs::remove_file(&list).unwrap();
    }
    assert_eq!(
        texts["words"].as_array().unwrap().len(),
        WORDS.len(),
        "a new word needs a model"
    );
    for (row, users, objects) in WORDS {
        p.write("", objects);
        let (code, err) = p.run(&["gen", "--generators", "entity"]);
        assert_eq!(code, 0, "{err}");
        assert_eq!(clear(&format!("{users} a feature"), &err), *row);
        rows.insert(row.to_string());
    }
    for row in rows {
        proof::prove(&format!("asks/{row}"));
    }
}

#[test]
fn a_misspelled_name_keeps_the_plain_answer_and_a_plain_model_says_nothing() {
    let p = Project::new("plain");
    let (_, err) = p.run(&["gen", "--generators", "entitty"]);
    assert!(err.contains("unknown generator entitty"), "{err}");
    let (_, err) = p.run(&["migrat"]);
    assert!(err.contains("unknown command migrat"), "{err}");
    assert_eq!(
        p.run(&["gen", "--generators", "entity"]),
        (0, String::new())
    );
}
