//! The `contract-types` generator (ADR-0067 layer 1): what a package's declared operations take,
//! return and answer an error with, and the wire error contract.
//!
//! The model is `fixtures/codegen-noop/rules/with`: the command `decide` takes the value object
//! `DecisionInput` and declares the business errors `over_budget` and `already_decided`; the
//! query `openRequests` returns a list of the projection `RequestSummary` (`id`, `title`), and
//! `requestSummary` returns one. The wire codes and statuses are the REST contract's
//! (docs/features/api-contract.md, ADR-0066 §6). A probe crate reads and writes JSON through the
//! generated types, so the oracle is the compiler and serde, not the generator's text.

mod common;
#[path = "../../test-support/proof.rs"]
mod proof;

use common::{
    Scratch, assert_builds, assert_formatted, generate_all, generated_workspace, run_probe,
};

const MODEL_FILE: &str = "meta.purchasing.json";

fn project(tag: &str, variant: &str) -> Scratch {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/codegen-noop/rules")
        .join(variant)
        .join(MODEL_FILE);
    let model =
        std::fs::read_to_string(&fixture).unwrap_or_else(|e| panic!("{}: {e}", fixture.display()));
    Scratch::project(tag, &[(&format!("metaobjects/{MODEL_FILE}"), &model)])
}

const PROBE_DEPENDENCIES: &str = "acme_purchasing = { path = \"../out/acme_purchasing\" }\n\
    acme_purchasing_contract = { path = \"../out/acme_purchasing_contract\" }\n\
    meta_contract = { path = \"../out/meta_contract\" }\n\
    serde_json = \"1\"\n";

const PROBE_MAIN: &str = r##"
use acme_purchasing_contract::operations::{
    DecideBusinessError, DecideError, DecideInput, OpenRequestsError, OpenRequestsOutput,
    RequestSummaryOutput,
};
use meta_contract::{ConstraintKind, ErrorCode, OperationCode, ValidationErrorBody};

fn main() {
    // The input is the model's value object, with its own validate().
    let input: DecideInput = serde_json::from_str(r#"{"requestId": 7, "comment": "ok"}"#).unwrap();
    println!("input {:?} {:?} {}", input.request_id, input.comment, input.validate().len());

    let rows: OpenRequestsOutput = serde_json::from_str(r#"[{"id": 1, "title": "Desk"}, {"id": 2}]"#).unwrap();
    println!("rows {} {:?}", rows.len(), rows[0].title);
    // A view-backed projection's read shape is the model crate's, not a second copy.
    let _: &acme_purchasing::RequestSummary = &rows[0];
    let one: RequestSummaryOutput = serde_json::from_str(r#"{"id": 3, "title": "Chair"}"#).unwrap();
    println!("one {}", one.id);

    // An operation's error code is a fixed one or one of its own, and both are the bare code.
    let business: DecideError = serde_json::from_str(r#"{"error": "over_budget"}"#).unwrap();
    println!("business {:?} {}", business.error, serde_json::to_string(&business).unwrap());
    let fixed: DecideError = serde_json::from_str(r#"{"error": "not_found", "message": "gone"}"#).unwrap();
    println!("fixed {:?} {:?}", fixed.error, fixed.message);
    assert_eq!(business.error, OperationCode::Business(DecideBusinessError::OverBudget));
    assert!(serde_json::from_str::<DecideError>(r#"{"error": "nonsense"}"#).is_err());
    // A query that declares no business error takes only the fixed codes.
    let forbidden: OpenRequestsError = serde_json::from_str(r#"{"error": "forbidden"}"#).unwrap();
    let unauth: OpenRequestsError = serde_json::from_str(r#"{"error": "unauthenticated"}"#).unwrap();
    println!("query {:?} {:?}", forbidden.error, unauth.error);
    assert!(serde_json::from_str::<OpenRequestsError>(r#"{"error": "over_budget"}"#).is_err());
    println!("codes {:?}", DecideBusinessError::ALL.iter().map(|e| e.code()).collect::<Vec<_>>());

    for c in ErrorCode::SHELL.iter().chain(ErrorCode::CONTRACT) {
        println!("status {} {:?}", c.code(), c.status());
    }
    for k in [ConstraintKind::Unique, ConstraintKind::ForeignKey, ConstraintKind::Check, ConstraintKind::NotNull] {
        println!("constraint {} {}", serde_json::to_string(&k).unwrap(), k.status());
    }
    let v: ValidationErrorBody = serde_json::from_str(
        r#"{"error": "validation", "issues": [{"code": "too_big", "path": ["lines", 0, "qty"], "message": "too big"}]}"#,
    )
    .unwrap();
    println!("validation {:?} {}", v.error, serde_json::to_string(&v.issues[0].path).unwrap());
}
"##;

const EXPECTED: &str = "\
input Some(7) Some(\"ok\") 0
rows 2 Some(\"Desk\")
one 3
business Business(OverBudget) {\"error\":\"over_budget\"}
fixed Fixed(NotFound) Some(\"gone\")
query Fixed(Forbidden) Fixed(Unauthenticated)
codes [\"over_budget\", \"already_decided\"]
status not_found Some(404)
status unauthenticated Some(401)
status forbidden Some(403)
status invalid_transition Some(409)
status transition_condition_failed Some(409)
status state_managed Some(409)
status validation Some(400)
status invalid_json Some(400)
status invalid_id Some(400)
status method_not_allowed Some(405)
status constraint_violation None
status internal Some(500)
constraint \"unique\" 409
constraint \"foreign_key\" 409
constraint \"check\" 400
constraint \"not_null\" 400
validation Validation [\"lines\",0,\"qty\"]
";

#[test]
fn the_contract_crate_builds_is_formatted_and_reads_the_wire_forms_the_contract_names() {
    let p = project("contract-types", "with");
    generate_all(&p, &[]);
    let ws = generated_workspace(
        "contract-types-ws",
        &p,
        Some((PROBE_DEPENDENCIES, PROBE_MAIN)),
    );
    assert_formatted(&ws);
    assert_builds(&ws, "the contract crate");
    assert_eq!(run_probe(&ws), EXPECTED);
    proof::prove("own/contract-types");
    proof::prove("own/contract-types-operations");
}

#[test]
fn a_model_without_declared_operations_gets_no_contract_crate() {
    let p = project("contract-types-without", "without");
    generate_all(&p, &[]);
    assert!(p.exists("generated/acme_purchasing/Cargo.toml"));
    assert!(!p.exists("generated/acme_purchasing_contract"));
    assert!(!p.exists("generated/meta_contract"));
}

#[test]
fn a_contract_projection_with_float_fields_uses_wire_float_and_compiles() {
    let model = r#"{ "metadata.root": { "package": "acme::scores", "children": [
      { "object.entity": { "name": "Item", "children": [
        { "source.rdb": { "@table": "items" } },
        { "field.long": { "name": "id" } },
        { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
      ] } },
      { "object.projection": { "name": "ScoreCard", "children": [
        { "field.float": { "name": "single", "@required": true } },
        { "field.float": { "name": "optional" } },
        { "field.float": { "name": "samples", "isArray": true, "@required": true } },
        { "field.map": { "name": "weights", "@valueType": "float", "@required": true } }
      ] } },
      { "api.operational": { "name": "Scores", "children": [
        { "operation.query": { "name": "getScore", "@outputRef": "ScoreCard" } }
      ] } }
    ] } }"#;
    let p = Scratch::project(
        "contract-types-float",
        &[("metaobjects/meta.scores.json", model)],
    );
    generate_all(&p, &[]);
    let card_src = p.read("generated/acme_scores_contract/src/score_card.rs");
    assert!(
        card_src.contains("serialize_with = \"meta_support::wire::float\""),
        "{card_src}"
    );
    assert!(card_src.contains("pub single: f32,"), "{card_src}");
    let deps = "acme_scores_contract = { path = \"../out/acme_scores_contract\" }\n\
        serde_json = \"1\"\n";
    let main = r#"
use std::collections::BTreeMap;
use acme_scores_contract::ScoreCard;
fn main() {
    let c = ScoreCard {
        single: 0.7_f32,
        optional: Some(0.3_f32),
        samples: vec![0.7_f32, 0.1_f32],
        weights: BTreeMap::from([("a".into(), 0.7_f32)]),
    };
    println!("{}", serde_json::to_value(&c).unwrap());
}
"#;
    let ws = generated_workspace("contract-types-float-ws", &p, Some((deps, main)));
    assert_formatted(&ws);
    assert_builds(&ws, "contract projection with float");
    let got: serde_json::Value = serde_json::from_str(run_probe(&ws).trim()).unwrap();
    assert_eq!(
        got,
        serde_json::json!({
            "single": 0.7,
            "optional": 0.3,
            "samples": [0.7, 0.1],
            "weights": { "a": 0.7 }
        })
    );
}
