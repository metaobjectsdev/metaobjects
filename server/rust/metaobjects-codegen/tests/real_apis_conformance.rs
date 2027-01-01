//! Rust lane of `fixtures/real-apis-conformance`: loads the seven published
//! vendor API models, generates (`entity`, `names`, `rules-names`, `contract-types`,
//! `repository`, `service`, `service-routes`), runs `rustfmt --check`
//! and `cargo check`, and verifies that adding `calls-with-path-key.json`
//! refuses exactly those calls by name with `ERR_BINDING_PATH_MISMATCH`.

mod common;

use std::path::{Path, PathBuf};
use std::process::Command;

use common::{Scratch, cargo, generated_workspace};
use metaobjects::loader::Loader;
use metaobjects::providers::core_providers;
use metaobjects::registry::TypeRegistry;
use metaobjects_codegen::engine::{RunOptions, run};
use metaobjects_codegen::generator::Generator;
use metaobjects_codegen::{
    ContractTypesGenerator, EntityGenerator, ObjectNamesGenerator, RepositoryGenerator,
    RulesNamesGenerator, ServiceGenerator, ServiceRoutesGenerator,
};
use serde_json::Value;

const APIS: &[&str] = &[
    "gmail", "calendar", "resend", "openai", "slack", "github", "stripe",
];

const LIST: (&str, &str) = (
    "metaobjects.config.json",
    r#"{ "generators": ["entity", "names", "rules-names", "contract-types", "repository", "service", "service-routes"] }"#,
);

fn corpus_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/real-apis-conformance")
}

fn fixture(rel: &str) -> String {
    let p = corpus_dir().join(rel);
    std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

fn load_known_faults(api: &str) -> Vec<String> {
    let doc: Value = serde_json::from_str(&fixture("known-faults.json")).unwrap();
    let mut out: Vec<String> = doc["faults"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|f| f["language"].as_str() == Some("rust") && f["api"].as_str() == Some(api))
        .map(|f| f["error"].as_str().unwrap().to_string())
        .collect();
    out.sort();
    out
}

fn keyed_operations(api: &str) -> Vec<String> {
    let doc: Value =
        serde_json::from_str(&fixture(&format!("{api}/calls-with-path-key.json"))).unwrap();
    let mut out = Vec::new();
    for child in doc["metadata.root"]["children"].as_array().unwrap() {
        for (kind, node) in child.as_object().unwrap() {
            if !kind.starts_with("api.") {
                continue;
            }
            let api_name = node["name"].as_str().unwrap_or("");
            if let Some(calls) = node["children"].as_array() {
                for call in calls {
                    for (ck, cv) in call.as_object().unwrap() {
                        if ck.starts_with("operation.") {
                            let op_name = cv["name"].as_str().unwrap_or("");
                            out.push(format!("{api_name}.{op_name}"));
                        }
                    }
                }
            }
        }
    }
    out.sort();
    out
}

fn named_operation(message: &str) -> Option<String> {
    if let Some((_, tail)) = message.split_once("; \"")
        && let Some((op, _)) = tail.split_once("\" addresses no row by key")
    {
        return Some(op.to_string());
    }
    if let Some((_, tail)) = message.split_once("on \"")
        && let Some((op, _)) = tail.split_once('"')
    {
        return Some(op.to_string());
    }
    None
}

fn collect_rustfmt_errors(ws: &Scratch) -> Vec<String> {
    let mut crates: Vec<PathBuf> = std::fs::read_dir(ws.path().join("out"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    crates.sort();
    assert!(!crates.is_empty(), "nothing was generated");
    let mut errors = Vec::new();
    for dir in crates {
        let mut roots = Vec::new();
        for candidate in ["src/lib.rs", "src/main.rs"] {
            if dir.join(candidate).is_file() {
                roots.push(candidate.to_string());
            }
        }
        assert!(!roots.is_empty(), "{} has no crate root", dir.display());
        let out = Command::new("rustfmt")
            .args(["--check", "--edition", "2021"])
            .args(&roots)
            .current_dir(&dir)
            .output()
            .expect("rustfmt runs");
        if !out.status.success() {
            let name = dir
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            errors.push(format!("rustfmt: {name} is not formatted"));
        }
    }
    errors
}

fn collect_cargo_errors(ws: &Scratch) -> Vec<String> {
    let check = cargo(
        ws.path(),
        &[
            "check",
            "--workspace",
            "--all-targets",
            "--message-format=json",
            "-q",
        ],
    );
    if check.status.success() {
        return Vec::new();
    }
    let stdout = String::from_utf8_lossy(&check.stdout);
    let mut errors = Vec::new();
    for line in stdout.lines() {
        let Ok(val) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if val["reason"].as_str() != Some("compiler-message") {
            continue;
        }
        let msg = &val["message"];
        if msg["level"].as_str() != Some("error") {
            continue;
        }
        let text = msg["message"].as_str().unwrap_or("");
        if text.starts_with("aborting due to") {
            continue;
        }
        let formatted = match msg["code"]["code"].as_str() {
            Some(code) => format!("{code}: {text}"),
            None => text.to_string(),
        };
        errors.push(formatted);
    }
    if errors.is_empty() {
        let stderr = String::from_utf8_lossy(&check.stderr).trim().to_string();
        errors.push(format!("cargo check failed: {stderr}"));
    }
    errors
}

#[test]
fn vendor_models_load_generate_and_compile() {
    for &api in APIS {
        let p = Scratch::project(&format!("real-apis-{api}"), &[LIST]);
        p.write(
            "metaobjects/meta.vendor.json",
            &fixture(&format!("{api}/meta.vendor.json")),
        );

        let mut opts = RunOptions::new(p.path());
        opts.out_dir = PathBuf::from("generated");
        let generators: Vec<Box<dyn Generator>> = vec![
            Box::new(EntityGenerator),
            Box::new(ObjectNamesGenerator),
            Box::new(RulesNamesGenerator),
            Box::new(ContractTypesGenerator),
            Box::new(RepositoryGenerator),
            Box::new(ServiceGenerator),
            Box::new(ServiceRoutesGenerator),
        ];

        let mut found = Vec::new();
        match run(&opts, &generators) {
            Ok(_) => {
                let ws = generated_workspace(&format!("real-apis-{api}-ws"), &p, None);
                found.extend(collect_rustfmt_errors(&ws));
                found.extend(collect_cargo_errors(&ws));
            }
            Err(err) => {
                found.push(err.to_string());
            }
        }
        found.sort();
        let expected = load_known_faults(api);
        assert_eq!(found, expected, "{api}: compile diagnostics mismatch");
    }
}

#[test]
fn calls_with_path_key_are_refused_by_name() {
    let mut reg = TypeRegistry::new();
    for p in core_providers() {
        (p.register)(&mut reg).unwrap();
    }

    for &api in APIS {
        let sources = vec![
            (
                "meta.vendor.json".to_string(),
                fixture(&format!("{api}/meta.vendor.json")),
            ),
            (
                "calls-with-path-key.json".to_string(),
                fixture(&format!("{api}/calls-with-path-key.json")),
            ),
        ];
        let res = Loader::new(&reg).strict(true).load_sources(&sources);

        let want = keyed_operations(api);
        let actual_codes: Vec<&str> = res.errors.iter().map(|e| e.code).collect();
        let want_codes: Vec<&str> = vec!["ERR_BINDING_PATH_MISMATCH"; want.len()];
        assert_eq!(actual_codes, want_codes, "{api}: error codes");

        let mut actual_ops: Vec<String> = res
            .errors
            .iter()
            .filter_map(|e| named_operation(&e.message))
            .collect();
        actual_ops.sort();
        assert_eq!(actual_ops, want, "{api}: refused operations");
    }
}
