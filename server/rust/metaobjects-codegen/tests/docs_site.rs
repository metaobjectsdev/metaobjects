//! The `docs-site` generator: the model explorer app over the docs view, the same bytes as the
//! other ports write (`fixtures/explorer-conformance/`, the repository's `explorer-app/`).

mod common;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use common::Scratch;
use metaobjects_codegen::docs_site::{
    APP_FILES, MODEL_FILE, STAMP_FILE, SiteInput, THEME_ASSETS, VIEW_FILE, emit, model_script,
    read_prompt_texts,
};
use metaobjects_codegen::sha256::sha256_hex;
use metaobjects_codegen::{Outcome, RunOptions, run, shipped_generators, verify};
use serde_json::Value;

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn fixture(name: &str) -> PathBuf {
    repo().join("fixtures/explorer-conformance").join(name)
}

fn expected_view(name: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(fixture(name).join("expected.json")).unwrap())
        .unwrap()
}

fn read(p: &Path) -> String {
    std::fs::read_to_string(p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

#[test]
fn the_model_script_is_typescripts_bytes() {
    let texts = BTreeMap::from([
        ("b".to_string(), "B\n".to_string()),
        ("a".to_string(), "A é".to_string()),
    ]);
    let templates = BTreeMap::from([("explorer-head.mustache".to_string(), "<h>".to_string())]);
    let (script, stamp) = model_script(
        "Shop \u{2028}<x>",
        "v1",
        &texts,
        &templates,
        &expected_view("shop"),
    );
    // The title carries U+2028, which JSON.stringify leaves unescaped.
    // explorerModelScript({ title: "Shop \u2028<x>", footer: "v1", texts, templates, view }) in
    // @metaobjectsdev/docs-site, over the same shop view, gives this stamp and these bytes.
    assert_eq!(stamp, "33fd741544d5a480");
    assert_eq!(
        sha256_hex(script.as_bytes()),
        "c649aa99ef4c570149d6ce06f102738524db766915829a889b39f884af061070"
    );
    assert_eq!(
        metaobjects::docs_view::stamp_script(&stamp),
        "window.MO_STAMP = \"33fd741544d5a480\";\n"
    );
}

#[test]
fn the_site_is_the_shared_app_and_the_views_bytes() {
    let view = expected_view("model-alone");
    let files = emit(&SiteInput {
        view: &view,
        title: "t",
        footer: "",
        texts: &BTreeMap::new(),
        assets_dir: None,
        templates_dir: None,
    })
    .unwrap();
    let by_path: BTreeMap<&str, &str> = files
        .iter()
        .map(|(p, t)| (p.as_str(), t.as_str()))
        .collect();
    for (path, _) in APP_FILES {
        assert_eq!(
            by_path[path],
            read(&repo().join("explorer-app").join(path)),
            "{path}: the crate's copy is the repository's"
        );
    }
    assert_eq!(
        by_path[VIEW_FILE],
        read(&fixture("model-alone").join("expected.json"))
    );
    let order: Vec<&str> = files.iter().map(|(p, _)| p.as_str()).collect();
    assert_eq!(
        order,
        [
            "index.html",
            "assets/explorer-app.js",
            "assets/cytoscape.min.js",
            "assets/3d-force-graph.min.js",
            "assets/explorer.css",
            "assets/explorer.js",
            MODEL_FILE,
            STAMP_FILE,
            VIEW_FILE,
        ]
    );
}

#[test]
fn an_owned_theme_replaces_the_shipped_one() {
    let s = Scratch::new("docs-site-theme");
    s.write("assets/explorer.css", "body{}");
    s.write("templates/explorer-head.mustache", "<owned>");
    let view = expected_view("model-alone");
    let files: BTreeMap<String, String> = emit(&SiteInput {
        view: &view,
        title: "t",
        footer: "",
        texts: &BTreeMap::new(),
        assets_dir: Some(s.path().join("assets")),
        templates_dir: Some(s.path().join("templates")),
    })
    .unwrap()
    .into_iter()
    .collect();
    assert_eq!(files["assets/explorer.css"], "body{}");
    assert_eq!(
        files["assets/explorer.js"],
        read(&repo().join("explorer-app/assets/explorer.js")),
        "a theme file the project does not own stays the shipped one"
    );
    assert!(
        files[MODEL_FILE].contains("\"templates\":{\"explorer-head.mustache\":\"<owned>\"}"),
        "the owned template is carried"
    );
    assert_eq!(THEME_ASSETS, ["explorer.css", "explorer.js"]);
}

#[test]
fn prompt_texts_are_read_by_text_ref_and_never_outside_the_dirs() {
    let view = expected_view("shop");
    let dirs = [fixture("shop").join("project/prompts")];
    let texts = read_prompt_texts(&view, &dirs);
    assert_eq!(texts.len(), 1, "{texts:?}");
    assert_eq!(
        texts.values().next().unwrap(),
        &read(&fixture("shop").join("project/prompts/shop/order-note.mustache"))
    );
    let climbing: Value = serde_json::json!({ "nodes": [
        { "id": "x", "attrs": [{ "name": "textRef", "value": "../shop/order-note" }] },
        { "id": "y", "attrs": [{ "name": "textRef", "value": "/etc/passwd" }] }
    ] });
    assert!(
        read_prompt_texts(&climbing, &[fixture("shop").join("project/prompts/shop")]).is_empty()
    );
}

/// Copy a directory tree.
fn copy_dir(from: &Path, to: &Path) {
    for e in std::fs::read_dir(from).unwrap().flatten() {
        let dest = to.join(e.file_name());
        if e.path().is_dir() {
            std::fs::create_dir_all(&dest).unwrap();
            copy_dir(&e.path(), &dest);
        } else {
            std::fs::copy(e.path(), dest).unwrap();
        }
    }
}

#[test]
fn a_run_writes_the_explorer_over_the_files_the_manifest_records() {
    let p = Scratch::project("docs-site-run", &[]);
    copy_dir(&fixture("shop").join("project"), p.path());
    for f in ["verify.json", "routes.json"] {
        std::fs::copy(fixture("shop").join(f), p.path().join(f)).unwrap();
    }
    // The fixture's hashes.json, as the legacy single-file manifest a project may still hold:
    // its files are under src/, outside this run's output directory, so the site lists them.
    p.write(
        ".metaobjects/.gen-state/.hashes.json",
        &read(&fixture("shop").join("hashes.json")),
    );
    p.write(
        "metaobjects.config.json",
        r#"{ "generators": [{ "name": "docs-site", "options": {
            "subDir": "", "prompts": "prompts", "verifyFile": "verify.json", "routesFile": "routes.json"
        } }] }"#,
    );
    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    run(&opts, &shipped_generators()).unwrap_or_else(|e| panic!("gen failed: {e}"));

    assert_eq!(
        p.read("generated/explorer.json"),
        read(&fixture("shop").join("expected.json")),
        "the run's explorer.json is the conformance view"
    );
    let model = p.read("generated/explorer-model.js");
    assert!(
        model.starts_with("window.MO_MODEL = {\"stamp\":"),
        "{}",
        &model[..40]
    );
    assert!(model.contains("\"title\":\""), "a title");
    assert!(
        model.contains("\"texts\":{\""),
        "the prompt text is carried"
    );
    for (path, _) in APP_FILES {
        assert!(p.exists(&format!("generated/{path}")), "{path}");
    }
    let report =
        verify(&opts, &shipped_generators()).unwrap_or_else(|e| panic!("verify failed: {e}"));
    assert!(
        report.drifted.is_empty() && report.missing.is_empty(),
        "verify lists the same files the run wrote: {:?} {:?}",
        report.drifted,
        report.missing
    );
}

#[test]
fn an_unchanged_run_skips_and_an_edited_prompt_regenerates_the_site() {
    // (case, the `sources` path, where the prompt lives): the default metadata directory,
    // `templates/`, and a model whose source is a file at the project root.
    for (case, source, dir) in [
        ("metaobjects", None, "metaobjects"),
        ("templates", None, "templates"),
        ("root-file", Some("meta.shop.json"), ""),
    ] {
        let p = Scratch::project(&format!("docs-site-prompt-{case}"), &[]);
        copy_dir(&fixture("shop").join("project"), p.path());
        std::fs::remove_dir_all(p.path().join("prompts")).unwrap();
        if let Some(source) = source {
            std::fs::rename(
                p.path().join("metaobjects/meta.shop.json"),
                p.path().join("meta.shop.json"),
            )
            .unwrap();
            std::fs::remove_dir_all(p.path().join("metaobjects")).unwrap();
            p.write(
                ".metaobjects/config.json",
                &format!(r#"{{ "schema_version": 1, "sources": [{{ "path": "{source}" }}] }}"#),
            );
        }
        let prompt = format!(
            "{dir}{}shop/order-note.mustache",
            if dir.is_empty() { "" } else { "/" }
        );
        p.write(&prompt, "first text");
        p.write(
            "metaobjects.config.json",
            r#"{ "generators": [{ "name": "docs-site", "options": { "subDir": "" } }] }"#,
        );
        let mut opts = RunOptions::new(p.path());
        opts.out_dir = PathBuf::from("generated");
        run(&opts, &shipped_generators()).unwrap_or_else(|e| panic!("{case}: gen failed: {e}"));
        assert!(
            p.read("generated/explorer-model.js").contains("first text"),
            "{case}: the site carries the prompt"
        );
        let again = run(&opts, &shipped_generators()).unwrap_or_else(|e| panic!("{case}: {e}"));
        assert_eq!(again.outcome, Outcome::Skipped, "{case}: nothing changed");

        p.write(&prompt, "second text");
        let r = run(&opts, &shipped_generators()).unwrap_or_else(|e| panic!("{case}: {e}"));
        assert_ne!(
            r.outcome,
            Outcome::Skipped,
            "{case}: an edited prompt is an input"
        );
        let model = p.read("generated/explorer-model.js");
        assert!(
            model.contains("second text") && !model.contains("first text"),
            "{case}: the site carries the edited prompt"
        );
    }
}

#[test]
fn a_project_with_no_list_does_not_run_it() {
    let p = Scratch::project("docs-site-unlisted", &common::shop_files());
    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    run(&opts, &shipped_generators()).unwrap_or_else(|e| panic!("gen failed: {e}"));
    assert!(
        !p.exists("generated/site/explorer.json"),
        "docs-site is opt-in"
    );
}
