//! The `shared-model` generator through the run engine: configured from the project's
//! generator list, it publishes the artifact and manifest bytes the shared corpus pins
//! (`fixtures/shared-model-conformance/`), refuses what the engine refuses, and refuses an
//! option it does not take. The engine itself is held to the whole corpus by
//! `metaobjects/tests/shared_model_conformance.rs`.

mod common;

use std::path::PathBuf;

use common::Scratch;
use metaobjects::manifest::METAMODEL_VERSION;
use metaobjects_codegen::shared_model::{CargoVersions, PackageVersion, cargo_versions};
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
fn a_manifest_reports_its_package_and_workspace_versions_apart() {
    let text = "[workspace.package]\nversion = \"2.0.0\"\n\n[package]\nname = \"x\"\nversion = \"1.4.0\"\n";
    assert_eq!(
        cargo_versions(text),
        CargoVersions {
            package: Some(PackageVersion::Static("1.4.0".into())),
            workspace: Some("2.0.0".into()),
        }
    );
}

#[test]
fn both_inheritance_forms_are_reported_as_inheriting() {
    for line in [
        "version.workspace = true",
        "version = { workspace = true }",
        "version . workspace=true # from the root",
    ] {
        let text =
            format!("[package]\nname = \"m\"\n{line}\n\n[workspace.package]\nversion = '0.3.1'\n");
        assert_eq!(
            cargo_versions(&text),
            CargoVersions {
                package: Some(PackageVersion::Workspace),
                workspace: Some("0.3.1".into()),
            },
            "{line}"
        );
    }
}

#[test]
fn a_table_header_with_a_comment_or_inner_spaces_is_read() {
    for header in ["[package] # main crate", "[ package ]"] {
        let text = format!("{header}\nversion = \"1.4.0\"\n");
        assert_eq!(
            cargo_versions(&text).package,
            Some(PackageVersion::Static("1.4.0".into())),
            "{header}"
        );
    }
    for header in [
        "[workspace.package]# shared",
        "[ workspace.package ] # shared",
    ] {
        let text = format!("{header}\nversion = \"1.4.0\"\n");
        assert_eq!(
            cargo_versions(&text).workspace.as_deref(),
            Some("1.4.0"),
            "{header}"
        );
    }
}

#[test]
fn a_manifest_with_no_version_has_none() {
    assert_eq!(
        cargo_versions("[dependencies]\nversion = \"1\"\n"),
        CargoVersions::default()
    );
}

/// A workspace member at `member/` whose `Cargo.toml` inherits its version, under a root that
/// is both a package (0.1.0) and the workspace (2.0.0), with a `package.json` of its own.
fn workspace_member(tag: &str, inherit: &str) -> Scratch {
    let root = Scratch::new(tag);
    root.write(
        "Cargo.toml",
        "[package]\nname = \"root\"\nversion = \"0.1.0\"\n\n[workspace]\nmembers = [\"member\"]\n\n[workspace.package]\nversion = \"2.0.0\"\n",
    );
    root.write(
        "member/Cargo.toml",
        &format!("[package]\nname = \"member\"\n{inherit}\n"),
    );
    root.write("member/package.json", r#"{ "version": "9.9.9" }"#);
    root.write(
        "member/.metaobjects/config.json",
        r#"{ "schema_version": 1 }"#,
    );
    root.write(
        "member/metaobjects/meta.base.json",
        &corpus("source/meta.base.json"),
    );
    root.write(
        "member/metaobjects.config.json",
        r#"{ "generators": [{ "name": "shared-model", "options": {
            "name": "acme-common", "include": ["acme::common::**"] } }] }"#,
    );
    root
}

#[test]
fn a_member_that_inherits_its_version_publishes_the_workspace_one() {
    for (tag, inherit) in [
        ("shared-model-ws-dotted", "version.workspace = true"),
        ("shared-model-ws-inline", "version = { workspace = true }"),
    ] {
        let root = workspace_member(tag, inherit);
        let mut opts = RunOptions::new(root.path().join("member"));
        opts.out_dir = PathBuf::from("generated");
        run(&opts, &shipped_generators()).unwrap();
        let manifest: serde_json::Value =
            serde_json::from_str(&root.read("member/generated/metaobjects.pkg.json")).unwrap();
        assert_eq!(manifest["version"], "2.0.0", "{inherit}");
    }
}

const OWN_LAYER_BEFORE: &str = r#"{ "metadata.root": { "package": "acme::common", "children": [
  { "object.value": { "name": "Address", "children": [
    { "field.string": { "name": "city", "@maxLength": 40 } },
    { "field.string": { "name": "town", "extends": "Address.city", "@maxLength": 40 } }
  ] } }
] } }
"#;

const OWN_LAYER_AFTER: &str = r#"{ "metadata.root": { "package": "acme::common", "children": [
  { "object.value": { "name": "Address", "children": [
    { "field.string": { "name": "city", "@maxLength": 40 } },
    { "field.string": { "name": "town", "extends": "Address.city" } }
  ] } }
] } }
"#;

const OWN_LAYER_LIST: &str = r#"{ "generators": [{ "name": "shared-model", "options": {
    "name": "acme-common", "include": ["acme::common::**"], "version": "1.0.0" } }] }"#;

fn own_layer_project(tag: &str, meta: &str) -> Scratch {
    Scratch::project(
        tag,
        &[
            ("metaobjects/meta.common.json", meta),
            ("metaobjects.config.json", OWN_LAYER_LIST),
        ],
    )
}

#[test]
fn an_edit_to_only_the_own_layer_republishes() {
    let p = own_layer_project("shared-model-own-layer", OWN_LAYER_BEFORE);
    gen_into(&p).unwrap();
    let before = p.read("generated/acme-common.metaobjects.json");
    p.write("metaobjects/meta.common.json", OWN_LAYER_AFTER);
    gen_into(&p).unwrap();

    let fresh = own_layer_project("shared-model-own-layer-fresh", OWN_LAYER_AFTER);
    gen_into(&fresh).unwrap();
    let expected = fresh.read("generated/acme-common.metaobjects.json");
    assert_ne!(before, expected);
    assert_eq!(p.read("generated/acme-common.metaobjects.json"), expected);
    assert_eq!(
        p.read("generated/metaobjects.pkg.json"),
        fresh.read("generated/metaobjects.pkg.json")
    );
}

#[test]
fn naming_an_opt_in_generator_with_no_list_points_at_the_scaffold_only_for_the_transport() {
    let p = publisher("shared-model-flag-no-list", "{}");
    std::fs::remove_file(p.path().join("metaobjects.config.json")).unwrap();
    let flagged = |name: &str| {
        let mut opts = RunOptions::new(p.path());
        opts.out_dir = PathBuf::from("generated");
        opts.generators = Some(vec![name.to_string()]);
        format!("{:?}", run(&opts, &shipped_generators()).unwrap_err())
    };
    let shared = flagged("shared-model");
    assert!(shared.contains("is opt-in"), "{shared}");
    assert!(!shared.contains("init --transport"), "{shared}");
    let transport = flagged("service-routes");
    assert!(transport.contains("init --transport"), "{transport}");
}
