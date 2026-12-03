//! The `shared-model` generator through the run engine: configured from the project's
//! generator list, it publishes the artifact and manifest bytes the shared corpus pins
//! (`fixtures/shared-model-conformance/`), refuses what the engine refuses, and refuses an
//! option it does not take. The engine itself is held to the whole corpus by
//! `metaobjects/tests/shared_model_conformance.rs`.

mod common;

use std::path::PathBuf;

use common::Scratch;
use metaobjects::manifest::METAMODEL_VERSION;
use metaobjects_codegen::shared_model::cargo_version;
use metaobjects_codegen::{RunOptions, run, shipped_generators};

const CORPUS: &str = "../../../fixtures/shared-model-conformance";

fn corpus(rel: &str) -> String {
    std::fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join(CORPUS)
            .join(rel),
    )
    .unwrap()
}

/// A project holding the corpus's `meta.base.json` and `meta.customer.json` as its metadata.
fn publisher(tag: &str, generator_list: &str) -> Scratch {
    let base = corpus("source/meta.base.json");
    let customer = corpus("source/meta.customer.json");
    Scratch::project(
        tag,
        &[
            ("metaobjects/meta.base.json", base.as_str()),
            ("metaobjects/meta.customer.json", customer.as_str()),
            ("metaobjects.config.json", generator_list),
        ],
    )
}

fn gen_into(p: &Scratch) -> Result<(), String> {
    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    run(&opts, &shipped_generators())
        .map(|_| ())
        .map_err(|e| format!("{e:?}"))
}

#[test]
fn a_configured_entry_publishes_the_pinned_artifact_and_manifest() {
    let p = publisher(
        "shared-model-publish",
        r#"{ "generators": [{ "name": "shared-model", "options": {
            "name": "acme-common", "include": ["acme::common::**"],
            "exclude": ["acme::common::Secret"], "version": "1.0.0" } }] }"#,
    );
    gen_into(&p).unwrap();
    assert_eq!(
        p.read("generated/acme-common.metaobjects.json"),
        corpus("../dependency-conformance/artifacts/acme-common-v1.json")
    );
    assert_eq!(
        p.read("generated/metaobjects.pkg.json"),
        corpus("expected/acme-common-v1/metaobjects.pkg.json")
            .replace("@@METAMODEL_VERSION@@", METAMODEL_VERSION)
    );
}

#[test]
fn files_narrow_what_may_contribute_and_the_version_comes_from_cargo_toml() {
    let p = publisher(
        "shared-model-files",
        r#"{ "generators": [{ "name": "shared-model", "options": {
            "name": "acme-common", "include": ["acme::common::**"],
            "files": ["metaobjects/meta.base.json"] } }] }"#,
    );
    p.write(
        "Cargo.toml",
        "[package]\nname = \"publisher\"\nversion = \"1.0.0\"\n",
    );
    gen_into(&p).unwrap();
    assert_eq!(
        p.read("generated/acme-common.metaobjects.json"),
        corpus("expected/address-audited/acme-common.metaobjects.json")
    );
    assert_eq!(
        p.read("generated/metaobjects.pkg.json"),
        corpus("expected/address-audited/metaobjects.pkg.json")
            .replace("@@METAMODEL_VERSION@@", METAMODEL_VERSION)
    );
}

#[test]
fn a_selection_that_is_not_closed_fails_the_run_naming_the_pair() {
    let p = publisher(
        "shared-model-not-closed",
        r#"{ "generators": [{ "name": "shared-model", "options": {
            "name": "acme-common", "include": ["acme::common::Secret"], "version": "1.0.0" } }] }"#,
    );
    let err = gen_into(&p).unwrap_err();
    assert!(err.contains("ERR_SHARED_MODEL"), "{err}");
    assert!(
        err.contains("acme::common::Secret -> acme::common::Address"),
        "{err}"
    );
    assert!(!p.exists("generated/metaobjects.pkg.json"));
}

#[test]
fn an_unknown_or_missing_option_is_refused_by_name() {
    let p = publisher(
        "shared-model-unknown",
        r#"{ "generators": [{ "name": "shared-model", "options": {
            "name": "acme-common", "include": ["acme::**"], "target": "out" } }] }"#,
    );
    let err = gen_into(&p).unwrap_err();
    assert!(
        err.contains("\\\"target\\\"") || err.contains("\"target\""),
        "{err}"
    );

    let p = publisher(
        "shared-model-missing",
        r#"{ "generators": [{ "name": "shared-model", "options": { "include": ["acme::**"] } }] }"#,
    );
    let err = gen_into(&p).unwrap_err();
    assert!(
        err.contains("needs \\\"name\\\"") || err.contains("needs \"name\""),
        "{err}"
    );
}

#[test]
fn an_entry_without_options_fails_the_run_naming_the_required_ones() {
    for (tag, list) in [
        ("shared-model-bare", r#"{ "generators": ["shared-model"] }"#),
        (
            "shared-model-empty",
            r#"{ "generators": [{ "name": "shared-model", "options": {} }] }"#,
        ),
    ] {
        let p = publisher(tag, list);
        let err = gen_into(&p).unwrap_err().replace('\\', "");
        assert!(err.contains("ERR_SHARED_MODEL"), "{err}");
        assert!(err.contains("\"name\" and \"include\""), "{err}");
        assert!(!p.exists("generated/metaobjects.pkg.json"));
    }
}

#[test]
fn a_project_with_no_list_does_not_publish() {
    let p = publisher(
        "shared-model-opt-in",
        r#"{ "generators": ["shared-model"] }"#,
    );
    std::fs::remove_file(p.path().join("metaobjects.config.json")).unwrap();
    gen_into(&p).unwrap();
    assert!(!p.exists("generated/metaobjects.pkg.json"));
}

#[test]
fn the_package_version_wins_over_the_workspace_one() {
    let text = "[workspace.package]\nversion = \"2.0.0\"\n\n[package]\nname = \"x\"\nversion = \"1.4.0\"\n";
    assert_eq!(cargo_version(text).as_deref(), Some("1.4.0"));
}

#[test]
fn an_inherited_version_falls_back_to_the_workspace_table() {
    let text = "[package]\nversion.workspace = true\n\n[workspace.package]\nversion = '0.3.1'\n";
    assert_eq!(cargo_version(text).as_deref(), Some("0.3.1"));
}

#[test]
fn a_table_header_with_a_comment_or_inner_spaces_is_read() {
    for header in [
        "[package] # main crate",
        "[ package ]",
        "[workspace.package]# shared",
        "[ workspace.package ] # shared",
    ] {
        let text = format!("{header}\nversion = \"1.4.0\"\n");
        assert_eq!(cargo_version(&text).as_deref(), Some("1.4.0"), "{header}");
    }
}

#[test]
fn a_manifest_with_no_version_has_none() {
    assert_eq!(cargo_version("[dependencies]\nversion = \"1\"\n"), None);
}
