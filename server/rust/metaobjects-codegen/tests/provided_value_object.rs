//! Cross-port ADR-0026 conformance for `@provided` value objects and `@provided` enums in Rust.
//!
//! Runs the shared fixture `fixtures/codegen-conformance/provided-value-object/` through the Rust
//! run engine with `"providedPackages"` in `metaobjects.config.json`, verifies the decision table,
//! checks missing/unmapped errors, verifies `@provided` enums work through the same setting, and
//! compiles + runs the generated crates against hand-written external Rust crates.

mod common;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use metaobjects_codegen::generator_list::GENERATOR_LIST_FILE;
use metaobjects_codegen::plan::is_provided_value_object;
use metaobjects_codegen::project::load_project;
use metaobjects_codegen::{RunError, RunOptions, run, shipped_generators};

const FIXTURE_COMMON: &str = include_str!(
    "../../../../fixtures/codegen-conformance/provided-value-object/input/meta.common.json"
);
const FIXTURE_GEO: &str = include_str!(
    "../../../../fixtures/codegen-conformance/provided-value-object/input/meta.geo.json"
);
const FIXTURE_SHOP: &str = include_str!(
    "../../../../fixtures/codegen-conformance/provided-value-object/input/meta.shop.json"
);
const FIXTURE_PROMPT: &str = include_str!(
    "../../../../fixtures/codegen-conformance/provided-value-object/prompts/summarize-order.mustache"
);
const DECISION_TABLE: &str = include_str!(
    "../../../../fixtures/codegen-conformance/provided-value-object/expected-value-objects.json"
);

const EXT_MONEY_TOML: &str = r#"[package]
name = "ext-money"
version = "0.1.0"
edition = "2021"

[dependencies]
serde = { version = "1", features = ["derive"] }
"#;

const EXT_MONEY_LIB: &str = r#"#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Money {
    pub amount: i64,
    pub currency: String,
}
"#;

const EXT_GEO_TOML: &str = r#"[package]
name = "ext_geo"
version = "0.1.0"
edition = "2021"

[dependencies]
serde = { version = "1", features = ["derive"] }
"#;

const EXT_GEO_LIB: &str = r#"pub mod addr {
    #[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
    pub struct Address {
        pub street: String,
        pub city: String,
    }
}
"#;

const CONFIG_WITH_PROVIDED: &str = r#"{
  "generators": ["entity", "client", "commands", "render-helper", "output-parser", "output-prompt"],
  "providedPackages": {
    "acme::common": { "crate": "ext-money", "path": "./crates/ext-money" },
    "acme::geo": { "crate": "ext_geo", "module": "addr", "path": "./crates/ext_geo" }
  }
}
"#;

fn fixture_project(tag: &str, config_json: &str) -> common::Scratch {
    common::Scratch::project(
        tag,
        &[
            ("metaobjects/meta.common.json", FIXTURE_COMMON),
            ("metaobjects/meta.geo.json", FIXTURE_GEO),
            ("metaobjects/meta.shop.json", FIXTURE_SHOP),
            ("prompts/summarize-order.mustache", FIXTURE_PROMPT),
            (GENERATOR_LIST_FILE, config_json),
            ("crates/ext-money/Cargo.toml", EXT_MONEY_TOML),
            ("crates/ext-money/src/lib.rs", EXT_MONEY_LIB),
            ("crates/ext_geo/Cargo.toml", EXT_GEO_TOML),
            ("crates/ext_geo/src/lib.rs", EXT_GEO_LIB),
        ],
    )
}

#[test]
fn decision_table_matches_own_only_provided_predicate() {
    let project = fixture_project("pvo-table", CONFIG_WITH_PROVIDED);
    let loaded = load_project(project.path(), None, false).expect("fixture must load cleanly");
    assert!(
        loaded.result.errors.is_empty(),
        "fixture must load cleanly: {:?}",
        loaded.result.errors
    );
    let tree = &loaded.result.tree;
    let root = loaded.result.root;
    let expected: serde_json::Value = serde_json::from_str(DECISION_TABLE).unwrap();
    let expected_vos = expected["valueObjects"].as_object().unwrap();

    let mut actual: BTreeMap<String, serde_json::Value> = BTreeMap::new();
    for &id in tree.own_children(root) {
        let n = tree.node(id);
        if n.type_name != "object" || n.sub_type != "value" {
            continue;
        }
        let provided = is_provided_value_object(tree, id);
        actual.insert(
            tree.resolution_key(id),
            serde_json::json!({
                "package": tree.effective_package(id),
                "name": n.name,
                "provided": provided,
                "materialized": !provided,
            }),
        );
    }
    assert_eq!(actual.len(), expected_vos.len());
    for (k, v) in expected_vos {
        assert_eq!(actual.get(k), Some(v), "mismatch for {k}");
    }
}

#[test]
fn missing_or_unmapped_provided_packages_stops_and_names_vo_and_package() {
    // 1. No providedPackages key at all.
    let p1 = fixture_project("pvo-unset", r#"{"generators": ["entity"]}"#);
    let mut opts = RunOptions::new(p1.path());
    opts.out_dir = PathBuf::from("generated");
    let err = run(&opts, &shipped_generators()).unwrap_err();
    let msg = err.to_string();
    assert!(
        msg.contains("Money") && msg.contains("acme::common") && msg.contains("providedPackages"),
        "expected error naming Money, acme::common, and providedPackages; got: {msg}"
    );

    // 2. providedPackages present, but acme::common is omitted.
    let p2 = fixture_project(
        "pvo-unmapped",
        r#"{
          "generators": ["entity"],
          "providedPackages": {
            "acme::geo": { "crate": "ext_geo", "path": "./crates/ext_geo" }
          }
        }"#,
    );
    let mut opts2 = RunOptions::new(p2.path());
    opts2.out_dir = PathBuf::from("generated");
    let err2 = run(&opts2, &shipped_generators()).unwrap_err();
    let msg2 = err2.to_string();
    assert!(
        msg2.contains("Money")
            && msg2.contains("acme::common")
            && msg2.contains("providedPackages"),
        "expected error naming Money and acme::common; got: {msg2}"
    );
}

#[test]
fn generates_no_struct_for_provided_vos_compiles_and_validates_against_hand_written_crates() {
    let project = fixture_project("pvo-build", CONFIG_WITH_PROVIDED);
    let mut opts = RunOptions::new(project.path());
    opts.out_dir = PathBuf::from("generated");
    run(&opts, &shipped_generators()).unwrap_or_else(|e| panic!("gen failed: {e}"));

    // No crates or files are emitted for @provided value objects.
    assert!(!project.exists("generated/acme_common"));
    assert!(!project.exists("generated/acme_geo"));
    assert!(!project.exists("generated/acme_shop/src/money.rs"));
    assert!(!project.exists("generated/acme_shop/src/address.rs"));

    // Non-@provided value objects (including DiscountedMoney extends Money) ARE materialized.
    assert!(project.exists("generated/acme_shop/src/line_item.rs"));
    assert!(project.exists("generated/acme_shop/src/discounted_money.rs"));
    assert!(project.exists("generated/acme_shop/src/order.rs"));
    assert!(project.exists("generated/acme_shop/src/shipment.rs"));
    assert!(project.exists("generated/acme_shop/src/order_summary.rs"));

    // Generated files reference external types directly and declare external Cargo deps.
    let order = project.read("generated/acme_shop/src/order.rs");
    assert!(order.contains("ext_money::Money"), "order.rs:\n{order}");
    assert!(order.contains("fn validate_money("), "order.rs:\n{order}");
    let shipment = project.read("generated/acme_shop/src/shipment.rs");
    assert!(
        shipment.contains("ext_geo::addr::Address"),
        "shipment.rs:\n{shipment}"
    );
    assert!(
        shipment.contains("fn validate_address("),
        "shipment.rs:\n{shipment}"
    );
    let shop_toml = project.read("generated/acme_shop/Cargo.toml");
    assert!(
        shop_toml.contains(r#"ext-money = { path = "../../crates/ext-money" }"#),
        "Cargo.toml:\n{shop_toml}"
    );
    assert!(
        shop_toml.contains(r#"ext_geo = { path = "../../crates/ext_geo" }"#),
        "Cargo.toml:\n{shop_toml}"
    );

    // Prompt render helper + response parser import ext_money::Money directly.
    let prompt_helper = project.read("generated/acme_shop_prompts/src/summarize_order.rs");
    assert!(
        prompt_helper.contains("use ext_money::Money;"),
        "prompt helper:\n{prompt_helper}"
    );
    let parser = project.read("generated/acme_shop_parsers/src/summarize_order.rs");
    assert!(
        parser.contains("use ext_money::Money;"),
        "parser:\n{parser}"
    );

    // Real cargo build + execution against hand-written ext-money and ext_geo crates.
    let probe_deps = r#"
acme_shop = { path = "../out/acme_shop" }
acme_shop_prompts = { path = "../out/acme_shop_prompts" }
acme_shop_parsers = { path = "../out/acme_shop_parsers" }
ext-money = { path = "../crates/ext-money" }
ext_geo = { path = "../crates/ext_geo" }
"#;
    let probe_main = r##"
use std::collections::BTreeMap;
use acme_shop::{DiscountedMoney, LineItem, OrderCreate, OrderSummary, ShipmentCreate};
use acme_shop_parsers::{ExtractOptions, extract_summarize_order, parse_summarize_order};
use acme_shop_prompts::{FilesystemProvider, render_summarize_order};
use ext_geo::addr::Address;
use ext_money::Money;

fn main() {
    let valid_money = Money { amount: 1500, currency: "USD".to_string() };
    let mut breakdown = BTreeMap::new();
    breakdown.insert("tax".to_string(), Money { amount: 120, currency: "USD".to_string() });

    let valid_order = OrderCreate {
        total: valid_money.clone(),
        adjustments: Some(vec![valid_money.clone()]),
        breakdown: Some(breakdown),
        items: Some(vec![LineItem { sku: "SKU-1".to_string(), price: valid_money.clone() }]),
    };
    assert!(valid_order.validate().is_empty(), "valid order failed: {:?}", valid_order.validate());

    // Model rules MUST run on @provided Money in single, array, map, and nested VO positions.
    let mut bad_breakdown = BTreeMap::new();
    bad_breakdown.insert("tax".to_string(), Money { amount: 50, currency: "US".to_string() });
    let bad_order = OrderCreate {
        total: Money { amount: -5, currency: "USD".to_string() },
        adjustments: Some(vec![Money { amount: -1, currency: "EURO".to_string() }]),
        breakdown: Some(bad_breakdown),
        items: Some(vec![LineItem {
            sku: "SKU-1".to_string(),
            price: Money { amount: -10, currency: "U".to_string() },
        }]),
    };
    let violations = bad_order.validate();
    let fields: Vec<&str> = violations.iter().map(|v| v.field.as_str()).collect();
    assert!(fields.contains(&"total.amount"), "missing total.amount in {fields:?}");
    assert!(fields.contains(&"adjustments[0].amount"), "missing adjustments[0].amount in {fields:?}");
    assert!(fields.contains(&"adjustments[0].currency"), "missing adjustments[0].currency in {fields:?}");
    assert!(fields.contains(&"breakdown.tax.currency"), "missing breakdown.tax.currency in {fields:?}");
    assert!(fields.contains(&"items[0].price.amount"), "missing items[0].price.amount in {fields:?}");
    assert!(fields.contains(&"items[0].price.currency"), "missing items[0].price.currency in {fields:?}");

    // Shipment referencing @provided Address in sub-module ext_geo::addr.
    let valid_shipment = ShipmentCreate {
        destination: Address { street: "123 Main".to_string(), city: "Boston".to_string() },
    };
    assert!(valid_shipment.validate().is_empty());
    let bad_shipment = ShipmentCreate {
        destination: Address { street: "".to_string(), city: "Boston".to_string() },
    };
    let ship_violations = bad_shipment.validate();
    let ship_fields: Vec<&str> = ship_violations.iter().map(|v| v.field.as_str()).collect();
    assert!(ship_fields.contains(&"destination.street"), "missing destination.street in {ship_fields:?}");

    // Own-only: DiscountedMoney extends @provided Money and is materialized with inherited fields.
    let dm = DiscountedMoney { amount: 100, currency: "USD".to_string(), discount_bps: 250 };
    assert!(dm.validate().is_empty());
    let bad_dm = DiscountedMoney { amount: -1, currency: "USD".to_string(), discount_bps: 20000 };
    assert!(!bad_dm.validate().is_empty());

    // Projection uses external Money.
    let summary = OrderSummary { id: 1, total: valid_money.clone() };
    assert_eq!(summary.total.currency, "USD");

    // Prompt render helper + output parser round-trip with external Money.
    let provider = FilesystemProvider::new("prompts");
    let rendered = render_summarize_order(&valid_money, &provider).expect("render");
    assert_eq!(rendered.trim(), "Amount: 1500 USD");
    let parsed: Money = parse_summarize_order(r#"{"amount": 2500, "currency": "EUR"}"#).expect("parse");
    assert_eq!(parsed, Money { amount: 2500, currency: "EUR".to_string() });
    let extracted = extract_summarize_order("```json\n{\"amount\": 99, \"currency\": \"GBP\"}\n```", &ExtractOptions::default());
    assert_eq!(extracted.value, Some(Money { amount: 99, currency: "GBP".to_string() }));
}
"##;
    let ws = common::generated_workspace("pvo-ws", &project, Some((probe_deps, probe_main)));
    // Copy the external hand-written crates and prompt into the scratch workspace at the same
    // relative paths (`crates/ext-money`, `crates/ext_geo`, `prompts/`).
    common::copy_tree(&project.path().join("crates"), &ws.path().join("crates"));
    common::copy_tree(&project.path().join("prompts"), &ws.path().join("prompts"));

    // Verify rustfmt cleanliness on generated crates.
    common::assert_formatted(&ws);

    // Run `cargo run -p probe` (compiles every generated crate + external crates + executes runtime assertions).
    let out = common::cargo(ws.path(), &["run", "-p", "probe"]);
    assert!(
        out.status.success(),
        "probe build/run failed:\nstdout:\n{}\nstderr:\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr),
    );
}

#[test]
fn provided_packages_also_serves_provided_enums_and_compiles() {
    let model = r#"{ "metadata.root": { "package": "acme::shop", "children": [
      { "field.enum": { "name": "Currency", "abstract": true, "@provided": true, "@values": ["USD", "EUR"] } },
      { "object.entity": { "name": "Invoice", "children": [
        { "source.rdb": { "@table": "invoices" } },
        { "field.long": { "name": "id" } },
        { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
        { "field.enum": { "name": "currency", "extends": "acme::shop::Currency", "@required": true } }
      ] } }
    ] } }"#;

    // Missing providedPackages entry fails naming Currency and acme::shop.
    let missing = common::Scratch::project(
        "penum-missing",
        &[
            ("metaobjects/meta.shop.json", model),
            (GENERATOR_LIST_FILE, r#"{"generators": ["entity"]}"#),
        ],
    );
    let mut opts = RunOptions::new(missing.path());
    opts.out_dir = PathBuf::from("generated");
    let err = run(&opts, &shipped_generators()).unwrap_err();
    assert!(matches!(err, RunError::Generator(_)));
    let msg = err.to_string();
    assert!(
        msg.contains("Currency") && msg.contains("acme::shop") && msg.contains("providedPackages"),
        "unexpected error: {msg}"
    );

    // With providedPackages configured, Currency is NOT emitted and Invoice imports ext_enums::Currency.
    let ext_enum_toml = r#"[package]
name = "ext_enums"
version = "0.1.0"
edition = "2021"

[dependencies]
serde = { version = "1", features = ["derive"] }
"#;
    let ext_enum_lib = r#"#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum Currency {
    USD,
    EUR,
}
impl Currency {
    pub const fn as_str(self) -> &'static str {
        match self {
            Currency::USD => "USD",
            Currency::EUR => "EUR",
        }
    }
}
"#;
    let ok = common::Scratch::project(
        "penum-ok",
        &[
            ("metaobjects/meta.shop.json", model),
            (
                GENERATOR_LIST_FILE,
                r#"{
                  "generators": ["entity"],
                  "providedPackages": {
                    "acme::shop": { "crate": "ext_enums", "path": "./crates/ext_enums" }
                  }
                }"#,
            ),
            ("crates/ext_enums/Cargo.toml", ext_enum_toml),
            ("crates/ext_enums/src/lib.rs", ext_enum_lib),
        ],
    );
    let mut opts_ok = RunOptions::new(ok.path());
    opts_ok.out_dir = PathBuf::from("generated");
    run(&opts_ok, &shipped_generators()).unwrap_or_else(|e| panic!("gen failed: {e}"));

    assert!(!ok.exists("generated/acme_shop/src/currency.rs"));
    let invoice = ok.read("generated/acme_shop/src/invoice.rs");
    assert!(
        invoice.contains("ext_enums::Currency"),
        "invoice:\n{invoice}"
    );

    let probe_deps = r#"
acme_shop = { path = "../out/acme_shop" }
ext_enums = { path = "../crates/ext_enums" }
"#;
    let probe_main = r#"
use acme_shop::InvoiceCreate;
use ext_enums::Currency;

fn main() {
    let inv = InvoiceCreate { currency: Currency::USD };
    assert!(inv.validate().is_empty());
}
"#;
    let ws = common::generated_workspace("penum-ws", &ok, Some((probe_deps, probe_main)));
    common::copy_tree(&ok.path().join("crates"), &ws.path().join("crates"));
    common::assert_formatted(&ws);
    let out = common::cargo(ws.path(), &["run", "-p", "probe"]);
    assert!(
        out.status.success(),
        "enum probe failed:\nstdout:\n{}\nstderr:\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr),
    );
    let _ = Path::new("ok");
}
