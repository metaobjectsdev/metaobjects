//! Behaviour tests for view groups and view validators on Rust create/patch planning and codegen.

mod common;

use std::path::PathBuf;

use common::Scratch;
use metaobjects_codegen::entity::EntityGenerator;
use metaobjects_codegen::generator::ERR_UNSUPPORTED;
use metaobjects_codegen::{Generator, RunError, RunOptions, run};

#[test]
fn refuses_required_field_omitted_from_explicit_create_group() {
    let model = r#"{
      "metadata": {
        "package": "acme::grp",
        "children": [
          {
            "object.entity": {
              "name": "Broken",
              "children": [
                { "source.rdb": { "name": "broken", "@table": "broken" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "title", "@required": true } },
                { "field.string": { "name": "owner", "@required": true } },
                { "group.views": { "name": "create", "@views": ["title"] } }
              ]
            }
          }
        ]
      }
    }"#;
    let p = Scratch::project(
        "write-groups-broken",
        &[
            ("metaobjects/model.json", model),
            ("metaobjects.config.json", r#"{ "generators": ["entity"] }"#),
        ],
    );
    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    let generators: Vec<Box<dyn Generator>> = vec![Box::new(EntityGenerator)];
    match run(&opts, &generators) {
        Err(RunError::Generator(e)) => {
            assert_eq!(e.code, ERR_UNSUPPORTED);
            assert!(e.message.contains("Broken"), "{}", e.message);
            assert!(e.message.contains("owner"), "{}", e.message);
            assert!(e.message.contains("create"), "{}", e.message);
        }
        other => panic!("expected refusal for omitted required field, got {other:?}"),
    }
}

#[test]
fn allows_omitting_required_fields_covered_by_default_autoset_readonly_or_secret() {
    let model = r#"{
      "metadata": {
        "package": "acme::grp",
        "children": [
          {
            "object.entity": {
              "name": "Covered",
              "children": [
                { "source.rdb": { "name": "covered", "@table": "covered" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "title", "@required": true } },
                { "field.string": { "name": "status", "@required": true, "@default": "draft" } },
                { "field.timestamp": { "name": "createdAt", "@required": true, "@autoSet": "onCreate" } },
                { "field.string": { "name": "secretToken", "@required": true, "@secret": true } },
                { "field.string": { "name": "systemFlag", "@required": true, "@mutability": "readOnly" } },
                { "group.views": { "name": "create", "@views": ["title"] } }
              ]
            }
          }
        ]
      }
    }"#;
    let p = Scratch::project(
        "write-groups-covered",
        &[
            ("metaobjects/model.json", model),
            ("metaobjects.config.json", r#"{ "generators": ["entity"] }"#),
        ],
    );
    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    let generators: Vec<Box<dyn Generator>> = vec![Box::new(EntityGenerator)];
    run(&opts, &generators).expect("covered required fields should succeed");
    assert!(p.exists("generated/acme_grp/src/covered.rs"));
}
