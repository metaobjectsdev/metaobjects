//! The generated names of operations, permissions, errors, lifecycles, jobs and resources, and
//! code that uses one stops compiling when the model renames the node.
//!
//! The model and the expected names are `fixtures/rules-names-conformance/`, which every port
//! reads. The oracle is the Rust compiler and what a program built on the generated crates prints.

#[path = "../../test-support/proof.rs"]
mod proof;

mod common;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use common::{Scratch, assert_builds, assert_formatted, cargo, generated_workspace, run_probe};
use metaobjects_codegen::engine::{RunOptions, run};
use metaobjects_codegen::generator::Generator;
use metaobjects_codegen::layers::rules::permission_variant;
use metaobjects_codegen::names::{crate_name, snake, type_ident};
use metaobjects_codegen::{EntityGenerator, RulesNamesGenerator};
use serde_json::Value;

const MODELS: [&str; 3] = [
    "meta.shipping.json",
    "meta.warehouse.json",
    "meta.returns.json",
];

fn fixture(rel: &str) -> String {
    let p = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/rules-names-conformance")
        .join(rel);
    std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

/// The shared model, its text changed by `edit`.
fn project(tag: &str, edit: impl Fn(String) -> String) -> Scratch {
    let p = Scratch::project(tag, &[]);
    for name in MODELS {
        p.write(
            &format!("metaobjects/{name}"),
            &edit(fixture(&format!("model/{name}"))),
        );
    }
    p
}

/// Writes the names, and the model crates whose state enums they use.
fn generate(project: &Scratch) -> Result<(), String> {
    let mut opts = RunOptions::new(project.path());
    opts.out_dir = PathBuf::from("generated");
    let generators: Vec<Box<dyn Generator>> =
        vec![Box::new(EntityGenerator), Box::new(RulesNamesGenerator)];
    run(&opts, &generators)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap()
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v[key].as_array().unwrap()
}

fn strs<'a>(v: &'a Value, key: &str) -> Vec<&'a str> {
    list(v, key).iter().map(|s| s.as_str().unwrap()).collect()
}

fn rules_crate(v: &Value) -> String {
    format!("{}_rules", crate_name(text(v, "package")))
}

/// A program printing names through the generated crates, and what it must print.
#[derive(Default)]
struct Probe {
    crates: BTreeMap<String, String>,
    main: String,
    printed: String,
}

impl Probe {
    fn line(&mut self, expr: &str, expected: &str) {
        self.main
            .push_str(&format!("    println!(\"{{}}\", {expr});\n"));
        self.printed.push_str(expected);
        self.printed.push('\n');
    }

    fn joined(&mut self, items: &str, method: &str, expected: &[&str]) {
        self.line(
            &format!("{items}.iter().map(|x| x.{method}()).collect::<Vec<_>>().join(\",\")"),
            &expected.join(","),
        );
    }
}

fn probe_of(expected: &Value) -> Probe {
    let mut p = Probe::default();
    for pkg in list(expected, "packages") {
        let krate = rules_crate(pkg);
        p.crates.insert(
            krate.clone(),
            format!("{krate} = {{ path = \"../out/{krate}\" }}\n"),
        );
        p.joined(
            &format!("{krate}::ShellError::ALL"),
            "code",
            &strs(expected, "shellErrors"),
        );
        p.joined(
            &format!("{krate}::Permission::ALL"),
            "name",
            &strs(pkg, "permissions"),
        );
        p.joined(
            &format!("{krate}::BusinessError::ALL"),
            "code",
            &strs(pkg, "businessErrors"),
        );
    }
    for api in list(expected, "apis") {
        let krate = rules_crate(api);
        for o in list(api, "operations") {
            let op = format!("{krate}::Operation::{}", type_ident(text(o, "name")));
            p.line(&format!("{op}.name()"), text(o, "name"));
            p.line(&format!("{op}.api()"), text(api, "fullName"));
            p.line(
                &format!("{op}.permission().map_or(\"-\", |p| p.name())"),
                o["permission"].as_str().unwrap_or("-"),
            );
            p.joined(&format!("{op}.errors()"), "code", &strs(o, "errors"));
        }
    }
    for l in list(expected, "lifecycles") {
        let entity = format!("{}::{}", rules_crate(l), snake(text(l, "entity")));
        for t in list(l, "transitions") {
            let variant = type_ident(text(t, "name"));
            let name = format!("{entity}::{}::Transition::{variant}", text(l, "field"));
            p.line(&format!("{name}.name()"), text(t, "name"));
            if t["command"].as_bool().unwrap() {
                let permission = t["permission"].as_str();
                p.line(
                    &format!(
                        "{entity}::Command::{variant}.permission().map_or(\"-\", |p| p.name())"
                    ),
                    permission.unwrap_or("-"),
                );
                if let Some(v) = permission {
                    let krate = rules_crate(l);
                    p.line(
                        &format!("{krate}::Permission::{}.name()", permission_variant(v)),
                        v,
                    );
                }
            }
        }
    }
    for s in list(expected, "systems") {
        let system = format!("{}::{}", rules_crate(s), snake(text(s, "name")));
        for j in list(s, "jobs") {
            let job = format!(
                "{system}_jobs::WarehouseJobs::{}",
                type_ident(text(j, "name"))
            );
            let stem = snake(text(j, "name")).to_uppercase();
            p.line(&format!("{job}.name()"), text(j, "name"));
            p.line(&format!("{job}.schedule()"), text(j, "schedule"));
            p.line(&format!("{job}.time_zone()"), text(j, "timeZone"));
            p.line(
                &format!("{system}_jobs::{stem}_FULL_NAME"),
                text(j, "fullName"),
            );
        }
        for r in list(s, "resources") {
            let stem = format!(
                "{system}_resources::{}",
                snake(text(r, "name")).to_uppercase()
            );
            p.line(&format!("{stem}_NAME"), text(r, "name"));
            p.line(&format!("{stem}_KIND"), text(r, "kind"));
            p.line(&format!("{stem}_FULL_NAME"), text(r, "fullName"));
        }
    }
    p.main = format!("fn main() {{\n{}}}\n", p.main);
    p
}

#[test]
fn every_name_is_generated_and_a_rename_breaks_code_that_used_the_old_ones() {
    let expected: Value = serde_json::from_str(&fixture("expected.json")).unwrap();
    let probe = probe_of(&expected);
    let deps: String = probe.crates.values().cloned().collect();

    let p = project("rules-names-all", |t| t);
    generate(&p).unwrap();
    let ws = generated_workspace("rules-names-all-ws", &p, Some((&deps, &probe.main)));
    assert_formatted(&ws);
    assert_builds(&ws, "the rules crates");
    assert_eq!(run_probe(&ws), probe.printed);
    // It holds the shared target directory until it drops, and a second one waits for that.
    drop(ws);

    // The same program over the renamed model: the old names are gone.
    let renamed = project("rules-names-renamed", |t| {
        t.replace("\"priceCheck\"", "\"quotePrice\"")
            .replace("\"drops\"", "\"uploads\"")
            .replace("\"nightlyExport\"", "\"eveningExport\"")
    });
    generate(&renamed).unwrap();
    let ws = generated_workspace(
        "rules-names-renamed-ws",
        &renamed,
        Some((&deps, &probe.main)),
    );
    let check = cargo(ws.path(), &["check", "-q", "-p", "probe"]);
    let err = String::from_utf8_lossy(&check.stderr);
    assert!(!check.status.success(), "the old names still compile");
    for old in ["PriceCheck", "DROPS_FULL_NAME", "NIGHTLY_EXPORT_FULL_NAME"] {
        assert!(err.contains(old), "{old}: {err}");
    }
    proof::prove("rules-names-conformance/expected");
}

/// Two names that become one constant are refused by name, before a file is written.
#[test]
fn names_that_fold_together_are_refused() {
    let p = project("rules-names-fold", |t| {
        t.replace("\"labelJobs\"", "\"drops_full\"")
    });
    let err = generate(&p).unwrap_err();
    assert!(
        err.contains("drops_full") && err.contains("DROPS_FULL_NAME"),
        "{err}"
    );
}
