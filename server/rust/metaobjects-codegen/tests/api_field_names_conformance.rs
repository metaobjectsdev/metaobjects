//! Rust lane of `fixtures/api-field-names-conformance`:
//! loads, generates (`entity` + `names`), runs `rustfmt --check` and `cargo check`, runs a probe
//! binary that deserializes and serializes `payload.json` verifying original wire keys/values and
//! database column names, and refuses post-escape field collisions naming both fields.

#[path = "../../test-support/proof.rs"]
mod proof;

mod common;

use std::path::{Path, PathBuf};

use common::{Scratch, assert_builds, assert_formatted, generated_workspace, run_probe};
use metaobjects_codegen::engine::{RunOptions, run};
use metaobjects_codegen::generator::Generator;
use metaobjects_codegen::{EntityGenerator, ObjectNamesGenerator};

fn corpus_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/api-field-names-conformance")
}

fn fixture(rel: &str) -> String {
    let p = corpus_dir().join(rel);
    std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

const LIST: (&str, &str) = (
    "metaobjects.config.json",
    r#"{ "generators": ["entity", "names"] }"#,
);

const PROBE_DEPENDENCIES: &str = "acme_api = { path = \"../out/acme_api\" }\n\
    acme_api_names = { path = \"../out/acme_api_names\" }\n\
    serde_json = \"1\"\n";

#[test]
fn loads_generates_compiles_and_round_trips_original_wire_names() {
    let p = Scratch::project("api-field-names", &[LIST]);
    p.write(
        "metaobjects/meta.api-fields.json",
        &fixture("model/meta.api-fields.json"),
    );

    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    let generators: Vec<Box<dyn Generator>> =
        vec![Box::new(EntityGenerator), Box::new(ObjectNamesGenerator)];
    let outcome = run(&opts, &generators).expect("generate Rust crates for api-field-names");
    assert!(
        outcome.warnings.is_empty(),
        "unexpected warnings: {:?}",
        outcome.warnings
    );

    let payload_raw = fixture("payload.json");
    let probe_main = format!(
        r##"
use acme_api::{{Item, Record}};
use acme_api_names::record as record_names;

const PAYLOAD: &str = {payload_raw:?};

fn main() {{
    let doc: serde_json::Value = serde_json::from_str(PAYLOAD).expect("parse payload.json");

    let item_json = &doc["Item"];
    let item: Item = serde_json::from_value(item_json.clone()).expect("deserialize Item");
    let item_roundtrip = serde_json::to_value(&item).expect("serialize Item");
    assert_eq!(&item_roundtrip, item_json, "Item JSON round-trip mismatch");

    let record_json = &doc["Record"];
    let record: Record = serde_json::from_value(record_json.clone()).expect("deserialize Record");
    let record_roundtrip = serde_json::to_value(&record).expect("serialize Record");
    assert_eq!(&record_roundtrip, record_json, "Record JSON round-trip mismatch");

    // Database columns stay as written.
    let expected_cols = doc["expectedColumns"].as_object().expect("expectedColumns object");
    let actual_cols: &[(&str, &str)] = &[
        ("id", record_names::column::ID),
        ("_links", record_names::column::_LINKS),
        ("record", record_names::column::RECORD),
        ("from", record_names::column::FROM),
        ("async", record_names::column::ASYNC),
        ("in", record_names::column::IN),
        ("is", record_names::column::IS),
        ("class", record_names::column::CLASS),
        ("type", record_names::column::TYPE),
        ("match", record_names::column::MATCH),
        ("fn", record_names::column::FN),
        ("object", record_names::column::OBJECT),
        ("val", record_names::column::VAL),
        ("default", record_names::column::DEFAULT),
        ("package", record_names::column::PACKAGE),
    ];
    for (field, col) in expected_cols {{
        let actual = actual_cols
            .iter()
            .find(|(f, _)| *f == field.as_str())
            .map(|(_, c)| *c)
            .unwrap_or_else(|| panic!("missing column entry for field {{field}}"));
        assert_eq!(actual, col.as_str().unwrap(), "column mismatch for {{field}}");
    }}
    println!("OK");
}}
"##
    );

    let ws = generated_workspace(
        "api-field-names-ws",
        &p,
        Some((PROBE_DEPENDENCIES, &probe_main)),
    );
    assert_formatted(&ws);
    assert_builds(&ws, "api-field-names conformance");
    let out = run_probe(&ws);
    assert_eq!(out.trim(), "OK");
    proof::prove("api-field-names-conformance/payload");
}

#[test]
fn refuses_post_escape_member_collision_naming_both_fields() {
    let p = Scratch::project(
        "api-field-collision",
        &[("metaobjects.config.json", r#"{ "generators": ["entity"] }"#)],
    );
    p.write(
        "metaobjects/self-escape-collision.json",
        &fixture("collisions/self-escape-collision.json"),
    );

    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    let generators: Vec<Box<dyn Generator>> = vec![Box::new(EntityGenerator)];
    let err = run(&opts, &generators)
        .expect_err("expected collision error for self + self_")
        .to_string();
    assert!(
        err.contains("'self'") && err.contains("'self_'") && err.contains("Rust field self_"),
        "collision message must name both fields and colliding name: {err}"
    );
    assert!(
        err.contains(
            "Rename one if the names are yours. If they come from an outside API, rename one field in the model and set @jsonName on it to keep its JSON name."
        ),
        "collision message must include outside-API guidance: {err}"
    );
}
