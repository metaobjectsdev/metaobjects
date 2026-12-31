//! The docs page corpus (`fixtures/docs-page-conformance/`): the pages every port writes from
//! its docs view, `requirements.toon`, `agent/requirements.md` and the model-only
//! `agent/schema.md`. Per case, in order: the rows the builders read off the view, the page data,
//! then the bytes the `requirements` and `agent-docs` generators write through the engine. The
//! set of pages is pinned too: a page the case does not list must not be written.

#[path = "../../test-support/proof.rs"]
mod proof;

mod common;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use metaobjects::docs_view;
use metaobjects::loader::Loader;
use metaobjects::providers::{compose_registry, core_providers};
use metaobjects_codegen::docs_pages::{
    REQUIREMENTS_PAGE_REF, agent_requirements_page_data, agent_schema_page_data, requirement_rows,
    requirements_ledger_data, requirements_toon_data, schema_rows,
};
use metaobjects_codegen::plan::shipped_template;
use metaobjects_codegen::render::{Body, Provider, RenderRequest, render};
use serde_json::Value;

fn corpus() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/docs-page-conformance/cases")
}

struct Shipped;
impl Provider for Shipped {
    fn resolve(&self, reference: &str) -> Option<String> {
        shipped_template(reference).map(str::to_string)
    }
}

fn walk(dir: &Path, prefix: &str, out: &mut BTreeMap<String, String>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.map(Result::unwrap) {
        let name = entry.file_name().to_string_lossy().to_string();
        if entry.path().is_dir() {
            walk(&entry.path(), &format!("{prefix}{name}/"), out);
        } else {
            out.insert(
                format!("{prefix}{name}"),
                std::fs::read_to_string(entry.path()).unwrap(),
            );
        }
    }
}

fn meta_files(input: &Path) -> Vec<(String, String)> {
    let mut files: Vec<(String, String)> = std::fs::read_dir(input)
        .unwrap()
        .map(Result::unwrap)
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.starts_with("meta.") && n.ends_with(".json"))
        .map(|n| (n.clone(), std::fs::read_to_string(input.join(&n)).unwrap()))
        .collect();
    files.sort();
    files
}

fn json(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}

fn view_of_case(input: &Path) -> Value {
    let mut registry = compose_registry(&core_providers()).unwrap();
    registry.seal();
    let loaded = Loader::new(&registry)
        .strict(true)
        .load_sources(&meta_files(input));
    assert!(loaded.errors.is_empty(), "{:?}", loaded.errors);
    docs_view::build(&loaded.tree, loaded.root, None, None, None)
}

fn page(reference: &str, data: &Value) -> String {
    render(&RenderRequest::new(Body::Ref(reference), data, &Shipped).format("markdown")).unwrap()
}

/// The rows and the page data, by path under `expected/`, as the builders make them.
fn built(view: &Value, has_migrate: bool) -> BTreeMap<String, Value> {
    let mut out = BTreeMap::new();
    let rows = requirement_rows(view);
    if !rows.is_empty() {
        out.insert("rows/requirements.json".into(), Value::Array(rows.clone()));
        out.insert(
            "data/ledger.md.json".into(),
            requirements_ledger_data(&rows, true),
        );
        out.insert(
            "data/requirements.toon.json".into(),
            requirements_toon_data(&rows),
        );
    }
    let ledger = |d: &Value| Ok::<_, String>(page(REQUIREMENTS_PAGE_REF, d));
    if let Some(d) = agent_requirements_page_data(view, ledger).unwrap() {
        out.insert("data/agent-requirements.md.json".into(), d);
    }
    if let Some(d) = agent_schema_page_data(view, has_migrate, &Default::default()) {
        out.insert("data/agent-schema.md.json".into(), d);
        out.insert("rows/schema.json".into(), schema_rows(view));
    }
    out
}

#[test]
fn every_case_reproduces_its_rows_data_and_pages() {
    let mut cases: Vec<PathBuf> = std::fs::read_dir(corpus())
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.is_dir())
        .collect();
    cases.sort();
    assert!(cases.len() >= 4, "the corpus has its cases: {cases:?}");
    let mut failures = Vec::new();
    for case in &cases {
        let name = case.file_name().unwrap().to_string_lossy().to_string();
        let before = failures.len();
        let input = case.join("input");
        let config = std::fs::read_to_string(input.join(".metaobjects/config.json")).ok();
        let has_migrate = config
            .as_deref()
            .is_some_and(|c| json(c)["migrate"]["dialect"].is_string());
        let mut expected = BTreeMap::new();
        walk(&case.join("expected"), "", &mut expected);

        // 1 and 2: rows, then page data, as JSON values.
        let view = view_of_case(&input);
        let built = built(&view, has_migrate);
        for (path, value) in &built {
            match expected.get(path) {
                Some(text) if json(text) == *value => {}
                Some(_) => failures.push(format!("{name}: {path} differs")),
                None => failures.push(format!("{name}: {path} is built but not expected")),
            }
        }
        for path in expected.keys().filter(|p| p.ends_with(".json")) {
            if !built.contains_key(path) {
                failures.push(format!("{name}: {path} is expected but not built"));
            }
        }

        // 3: the bytes the generators write, through the engine.
        let p = common::Scratch::project("docs-page", &[]);
        for (file, text) in meta_files(&input) {
            p.write(&format!("metaobjects/{file}"), &text);
        }
        if let Some(c) = &config {
            // The corpus config carries only the setting a case sets; this port's config reader
            // also wants the `schema_version` every real config has.
            let mut c = json(c);
            c["schema_version"] = 1.into();
            p.write(".metaobjects/config.json", &c.to_string());
        }
        p.write(
            "metaobjects.config.json",
            r#"{ "generators": ["requirements", "agent-docs"] }"#,
        );
        let mut opts = metaobjects_codegen::RunOptions::new(p.path());
        opts.out_dir = PathBuf::from("generated");
        metaobjects_codegen::run(&opts, &metaobjects_codegen::shipped_generators())
            .unwrap_or_else(|e| panic!("{name}: gen failed: {e}"));
        let mut written = BTreeMap::new();
        walk(&p.path().join("generated"), "", &mut written);
        let pages: BTreeMap<&String, &String> = expected
            .iter()
            .filter(|(k, _)| !k.starts_with("data/") && !k.starts_with("rows/"))
            .collect();
        let got: Vec<&String> = written.keys().collect();
        let want: Vec<&String> = pages.keys().copied().collect();
        if got != want {
            failures.push(format!("{name}: pages written {got:?}, expected {want:?}"));
        }
        for (path, text) in pages {
            if written.get(path) != Some(text) {
                failures.push(format!("{name}: {path} bytes differ"));
            }
        }
        if failures.len() == before {
            proof::prove(&format!("docs-page-conformance/cases/{name}"));
        }
    }
    assert!(failures.is_empty(), "{failures:#?}");
}
