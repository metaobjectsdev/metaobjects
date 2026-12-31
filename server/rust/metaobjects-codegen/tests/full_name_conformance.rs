//! Every object of the model has a generated full name, and code that uses it stops compiling
//! when the model renames the object.
//!
//! The model and the expected names are `fixtures/full-name-conformance/`, which every port
//! reads: a base with columns, stored objects, a view, value objects, a served and an unserved
//! report, and two objects with one short name in two packages. The oracle is the Rust compiler
//! and what a program built on the generated crates prints.

#[path = "../../test-support/proof.rs"]
mod proof;

mod common;

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use common::{Scratch, assert_builds, assert_formatted, cargo, generated_workspace, run_probe};
use metaobjects_codegen::ObjectNamesGenerator;
use metaobjects_codegen::engine::{RunOptions, run};
use metaobjects_codegen::generator::Generator;
use metaobjects_codegen::names::{crate_name, snake};
use serde_json::Value;

const MODELS: [&str; 3] = [
    "meta.common.json",
    "meta.shipping.json",
    "meta.returns.json",
];

fn fixture(rel: &str) -> String {
    let p = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/full-name-conformance")
        .join(rel);
    std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

/// The generator is opt-in: a project runs it by naming it.
const LIST: (&str, &str) = ("metaobjects.config.json", "{ \"generators\": [\"names\"] }");

/// The shared model, its text changed by `edit`.
fn project(tag: &str, edit: impl Fn(String) -> String) -> Scratch {
    let p = Scratch::project(tag, &[LIST]);
    for name in MODELS {
        p.write(
            &format!("metaobjects/{name}"),
            &edit(fixture(&format!("model/{name}"))),
        );
    }
    p
}

fn try_generate(p: &Scratch, entities: &[&str]) -> Result<(), String> {
    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    opts.entities = entities.iter().map(ToString::to_string).collect();
    let names: Vec<Box<dyn Generator>> = vec![Box::new(ObjectNamesGenerator)];
    run(&opts, &names).map(|_| ()).map_err(|e| e.to_string())
}

fn generate(p: &Scratch, entities: &[&str]) {
    try_generate(p, entities).unwrap_or_else(|e| panic!("gen failed: {e}"));
}

fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap().to_string()
}

/// A probe that prints every expected object's names through the generated constants.
fn probe_of(objects: &[Value]) -> (String, String, String) {
    let mut deps = BTreeMap::new();
    let mut main = String::from("fn main() {\n");
    let mut expected = String::new();
    for o in objects {
        let krate = format!("{}_names", crate_name(&text(o, "package")));
        deps.insert(
            krate.clone(),
            format!("{krate} = {{ path = \"../out/{krate}\" }}\n"),
        );
        let module = format!("{krate}::{}", snake(&text(o, "name")));
        let mut names = vec![
            (format!("{module}::NAME"), text(o, "name")),
            (format!("{module}::FULL_NAME"), text(o, "fullName")),
            (format!("{module}::SUB_TYPE"), text(o, "subType")),
        ];
        if text(o, "form") == "stored" {
            let word = if text(o, "subType") == "entity" {
                "TABLE"
            } else {
                "VIEW"
            };
            names.push((format!("{module}::{word}"), text(o, "physical")));
        }
        for f in o["fields"].as_array().unwrap() {
            let f = f.as_str().unwrap();
            let ident = snake(f).to_uppercase();
            names.push((format!("{module}::field::{ident}"), f.to_string()));
            if text(o, "form") != "names" {
                names.push((format!("{module}::column::{ident}"), snake(f)));
            }
        }
        for (path, value) in names {
            writeln!(main, "    println!(\"{{}}\", {path});").unwrap();
            writeln!(expected, "{value}").unwrap();
        }
    }
    main.push_str("}\n");
    (deps.into_values().collect(), main, expected)
}

fn module<'a>(lib: &'a str, name: &str) -> &'a str {
    let head = format!("\npub mod {name} {{\n");
    let from = lib
        .find(&head)
        .unwrap_or_else(|| panic!("no module {name} in\n{lib}"));
    let body = &lib[from + 1..];
    &body[..body.find("\n}\n").unwrap()]
}

#[test]
fn every_object_has_its_names_and_a_rename_breaks_code_that_used_the_old_ones() {
    let expected: Value = serde_json::from_str(&fixture("expected.json")).unwrap();
    let objects = expected["objects"].as_array().unwrap();
    let p = project("full-name", |t| t);
    generate(&p, &[]);

    let (deps, main, printed) = probe_of(objects);
    let ws = generated_workspace("full-name-ws", &p, Some((&deps, &main)));
    assert_formatted(&ws);
    assert_builds(&ws, "the names crates");
    assert_eq!(run_probe(&ws), printed);
    // It holds the shared target directory until it drops, and a second one waits for that.
    drop(ws);

    // Exactly the expected objects, and nothing physical on one no table holds.
    let mut count = 0;
    for krate in [
        "acme_common_names",
        "acme_shipping_names",
        "acme_shipping_returns_names",
    ] {
        let lib = p.read(&format!("generated/{krate}/src/lib.rs"));
        count += lib.matches("\npub mod ").count();
    }
    assert_eq!(count, objects.len(), "one module per expected object");
    for o in objects {
        let krate = format!("{}_names", crate_name(&text(o, "package")));
        let lib = p.read(&format!("generated/{krate}/src/lib.rs"));
        let m = module(&lib, &snake(&text(o, "name")));
        assert_eq!(m.contains("mod column"), text(o, "form") != "names", "{m}");
        assert_eq!(
            m.contains("const TABLE") || m.contains("const VIEW"),
            text(o, "form") == "stored",
            "{m}"
        );
    }

    // The same program over the renamed model: the old names are gone.
    let renamed = project("full-name-renamed", |t| {
        t.replace("\"Shipment\"", "\"Consignment\"")
            .replace("\"Shipment.", "\"Consignment.")
            .replace("\"Address\"", "\"PostalAddress\"")
    });
    generate(&renamed, &[]);
    let ws = generated_workspace("full-name-renamed-ws", &renamed, Some((&deps, &main)));
    let check = cargo(ws.path(), &["check", "-q", "-p", "probe"]);
    let err = String::from_utf8_lossy(&check.stderr);
    assert!(!check.status.success(), "the old names still compile");
    for old in ["shipment", "address"] {
        assert!(
            err.contains(&format!("`{old}` in `acme_shipping_names`"))
                && err.contains(&format!("`{old}` in `acme_shipping_returns_names`")),
            "{err}"
        );
    }
    proof::prove("full-name-conformance/expected");
}

/// Selecting one object writes the bytes a whole run writes for its package, and no other crate.
#[test]
fn a_run_limited_to_one_object_writes_its_package_as_a_whole_run_does() {
    let whole = project("full-name-whole", |t| t);
    generate(&whole, &[]);
    let one = project("full-name-one", |t| t);
    generate(&one, &["CarrierVolume"]);
    let lib = "generated/acme_shipping_names/src/lib.rs";
    assert_eq!(one.read(lib), whole.read(lib));
    assert!(!one.exists("generated/acme_common_names"));
    assert!(!one.exists("generated/acme_shipping_returns_names"));
    let err = try_generate(&one, &["Nowhere"]).unwrap_err();
    assert!(err.contains("no object named Nowhere"), "{err}");
}

/// A value object a stored entity extends has columns, though no table is its own.
#[test]
fn a_value_object_a_stored_entity_extends_keeps_its_columns() {
    let model = r#"{ "metadata.root": { "package": "acme::probe", "children": [
      { "object.value": { "name": "Audit", "children": [
        { "field.string": { "name": "createdBy" } } ] } },
      { "object.entity": { "name": "Order", "extends": "Audit", "children": [
        { "source.rdb": { "@table": "orders", "@schema": "sales" } },
        { "field.long": { "name": "id" } },
        { "identity.primary": { "name": "pk", "@fields": ["id"] } } ] } } ] } }"#;
    let p = Scratch::project(
        "full-name-ancestor",
        &[LIST, ("metaobjects/meta.probe.json", model)],
    );
    generate(&p, &[]);
    let lib = p.read("generated/acme_probe_names/src/lib.rs");
    let audit = module(&lib, "audit");
    assert!(
        audit.contains("CREATED_BY: &str = \"created_by\""),
        "{audit}"
    );
    assert!(!audit.contains("TABLE"), "{audit}");
    let order = module(&lib, "order");
    assert!(
        order.contains("pub const TABLE: &str = \"orders\";"),
        "{order}"
    );
    assert!(
        order.contains("pub const SCHEMA: &str = \"sales\";"),
        "{order}"
    );
}

/// Two names that become one constant or one module are refused by name, before a file is written.
#[test]
fn names_that_fold_together_are_refused() {
    let p = project("full-name-fields", |t| {
        t.replace("\"street\"", "\"street_line\"")
            .replace("\"postCode\"", "\"streetLine\"")
    });
    let err = try_generate(&p, &[]).unwrap_err();
    assert!(
        err.contains("streetLine") && err.contains("street_line"),
        "{err}"
    );
    let p = project("full-name-modules", |t| {
        t.replace("\"CarrierVolume\"", "\"Shipment_Summary\"")
    });
    let err = try_generate(&p, &[]).unwrap_err();
    assert!(
        err.contains("both become the module shipment_summary"),
        "{err}"
    );
}

#[test]
fn a_flattened_value_objects_members_carry_the_columns() {
    let p = project("full-name-flat", |t| {
        t.replace("\"@storage\": \"jsonb\"", "\"@storage\": \"flattened\"")
    });
    generate(&p, &[]);
    let lib = p.read("generated/acme_shipping_names/src/lib.rs");
    let m = module(&lib, "shipment");
    assert!(m.contains("DESTINATION: &str = \"destination\""), "{m}");
    assert!(
        m.contains("DESTINATION_POST_CODE: &str = \"destination_post_code\""),
        "{m}"
    );
    assert_eq!(m.matches(" DESTINATION:").count(), 1, "{m}");
}
