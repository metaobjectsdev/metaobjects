//! Rust lane of `fixtures/json-name-conformance` (ADR-0077):
//! loads, generates (`entity`, `names`, `client`), runs `rustfmt --check` and `cargo check`,
//! runs a probe binary that reads and writes `payload.json` verifying `@jsonName` wire keys
//! (`content-type`, `@type`, resolved clashes, inherited `created_at`), database column names,
//! and client filter/sort allowlists, and verifies duplicate JSON names fail at load with
//! `ERR_JSON_NAME_COLLISION` naming both fields.

mod common;

use std::path::{Path, PathBuf};

use common::{Scratch, assert_builds, assert_formatted, generated_workspace, run_probe};
use metaobjects_codegen::engine::{RunOptions, run};
use metaobjects_codegen::generator::Generator;
use metaobjects_codegen::{ClientGenerator, EntityGenerator, ObjectNamesGenerator};

fn corpus_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/json-name-conformance")
}

fn fixture(rel: &str) -> String {
    let p = corpus_dir().join(rel);
    std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

const LIST: (&str, &str) = (
    "metaobjects.config.json",
    r#"{ "generators": ["entity", "names", "client"] }"#,
);

const PROBE_DEPENDENCIES: &str = "acme_jsonname = { path = \"../out/acme_jsonname\" }\n\
    acme_jsonname_names = { path = \"../out/acme_jsonname_names\" }\n\
    acme_jsonname_client = { path = \"../out/acme_jsonname_client\" }\n\
    serde_json = \"1\"\n";

#[test]
fn loads_generates_compiles_and_round_trips_json_names() {
    let p = Scratch::project("json-name", &[LIST]);
    p.write(
        "metaobjects/meta.json-name.json",
        &fixture("model/meta.json-name.json"),
    );

    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    let generators: Vec<Box<dyn Generator>> = vec![
        Box::new(EntityGenerator),
        Box::new(ObjectNamesGenerator),
        Box::new(ClientGenerator),
    ];
    let outcome = run(&opts, &generators).expect("generate Rust crates for json-name");
    let unexpected: Vec<&String> = outcome
        .warnings
        .iter()
        .filter(|w| !w.contains("filterable-without-index"))
        .collect();
    assert!(
        unexpected.is_empty(),
        "unexpected warnings: {:?}",
        unexpected
    );

    let payload_raw = fixture("payload.json");
    let probe_main = format!(
        r##"
use acme_jsonname::{{ApiEnvelope, ApiRecord}};
use acme_jsonname_client::ApiRecordQuery;
use acme_jsonname_names::api_record as record_names;

const PAYLOAD: &str = {payload_raw:?};

fn main() {{
    let doc: serde_json::Value = serde_json::from_str(PAYLOAD).expect("parse payload.json");

    let env_json = &doc["ApiEnvelope"];
    let env: ApiEnvelope = serde_json::from_value(env_json.clone()).expect("deserialize ApiEnvelope");
    let env_roundtrip = serde_json::to_value(&env).expect("serialize ApiEnvelope");
    assert_eq!(&env_roundtrip, env_json, "ApiEnvelope JSON round-trip mismatch");

    let rec_json = &doc["ApiRecord"];
    let rec: ApiRecord = serde_json::from_value(rec_json.clone()).expect("deserialize ApiRecord");
    let rec_roundtrip = serde_json::to_value(&rec).expect("serialize ApiRecord");
    assert_eq!(&rec_roundtrip, rec_json, "ApiRecord JSON round-trip mismatch");

    // Database columns stay derived from model field names (or @column), never @jsonName.
    let expected_cols = doc["expectedColumns"].as_object().expect("expectedColumns object");
    let actual_cols: &[(&str, &str)] = &[
        ("id", record_names::column::ID),
        ("createdAt", record_names::column::CREATED_AT),
        ("contentType", record_names::column::CONTENT_TYPE),
        ("atType", record_names::column::AT_TYPE),
        ("statusCode", record_names::column::STATUS_CODE),
        ("class", record_names::column::CLASS),
        ("classRaw", record_names::column::CLASS_RAW),
        ("from", record_names::column::FROM),
        ("fromRaw", record_names::column::FROM_RAW),
        ("self", record_names::column::SELF_),
        ("selfRaw", record_names::column::SELF_RAW),
        ("default", record_names::column::DEFAULT),
        ("defaultRaw", record_names::column::DEFAULT_RAW),
        ("apiRecord", record_names::column::API_RECORD),
        ("apiRecordRaw", record_names::column::API_RECORD_RAW),
    ];
    for (field, col) in expected_cols {{
        let actual = actual_cols
            .iter()
            .find(|(f, _)| *f == field.as_str())
            .map(|(_, c)| *c)
            .unwrap_or_else(|| panic!("missing column entry for field {{field}}"));
        assert_eq!(actual, col.as_str().unwrap(), "column mismatch for {{field}}");
    }}

    // Filter and sort allowlists use @jsonName.
    for f in doc["expectedFilterFields"].as_array().expect("expectedFilterFields") {{
        let name = f.as_str().unwrap();
        assert!(
            ApiRecordQuery::FILTERS.iter().any(|(k, _)| *k == name),
            "missing filter field {{name}} in {{:?}}",
            ApiRecordQuery::FILTERS
        );
    }}
    for s in doc["expectedSortFields"].as_array().expect("expectedSortFields") {{
        let name = s.as_str().unwrap();
        assert!(
            ApiRecordQuery::SORTS.contains(&name),
            "missing sort field {{name}} in {{:?}}",
            ApiRecordQuery::SORTS
        );
    }}

    println!("OK");
}}
"##
    );

    let ws = generated_workspace(
        "json-name-ws",
        &p,
        Some((PROBE_DEPENDENCIES, &probe_main)),
    );
    assert_formatted(&ws);
    assert_builds(&ws, "json-name conformance");
    let out = run_probe(&ws);
    assert_eq!(out.trim(), "OK");
}

#[test]
fn rejects_duplicate_json_names_at_load_naming_both_fields() {
    let p = Scratch::project(
        "json-name-collision",
        &[("metaobjects.config.json", r#"{ "generators": ["entity"] }"#)],
    );
    p.write(
        "metaobjects/duplicate-json-name.json",
        &fixture("collisions/duplicate-json-name.json"),
    );

    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    let generators: Vec<Box<dyn Generator>> = vec![Box::new(EntityGenerator)];
    let err = run(&opts, &generators)
        .expect_err("expected ERR_JSON_NAME_COLLISION for duplicate JSON name")
        .to_string();
    assert!(
        err.contains("ERR_JSON_NAME_COLLISION") && err.contains("code") && err.contains("statusCode"),
        "collision error must report ERR_JSON_NAME_COLLISION and name both fields: {err}"
    );
}
