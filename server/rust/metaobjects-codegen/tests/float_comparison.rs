//! Compiled-code tests for cross-field comparison rules involving `field.float`.
//!
//! A `field.float` (`f32`) must be compared by its own shortest decimal digits (`0.7`), not
//! its raw `f64::from` widening (`0.699999988079071`), against `field.double`, `field.decimal`,
//! and numeric literals. Each test generates real crates, checks formatting, compiles them with
//! `cargo`, and runs a probe binary over the generated `validate()` methods.

mod common;

use common::{
    Scratch, assert_builds, assert_formatted, generate_all, generated_workspace, run_probe,
};

const FLOAT_DOUBLE_MODEL: &str = r#"{ "metadata.root": { "package": "acme::num", "children": [
  { "object.entity": { "name": "EqPair", "children": [
    { "field.long":   { "name": "id" } },
    { "field.float":  { "name": "reqF", "@required": true } },
    { "field.float":  { "name": "optF" } },
    { "field.double": { "name": "d", "@required": true } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
    { "validator.comparison": { "name": "reqEq", "@left": "reqF", "@op": "eq", "@right": "d" } },
    { "validator.comparison": { "name": "optEq", "@left": "optF", "@op": "eq", "@right": "d" } }
  ] } },
  { "object.entity": { "name": "GtePair", "children": [
    { "field.long":   { "name": "id" } },
    { "field.float":  { "name": "reqF", "@required": true } },
    { "field.float":  { "name": "optF" } },
    { "field.double": { "name": "d", "@required": true } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
    { "validator.comparison": { "name": "reqGte", "@left": "reqF", "@op": "gte", "@right": "d" } },
    { "validator.comparison": { "name": "optGte", "@left": "optF", "@op": "gte", "@right": "d" } }
  ] } },
  { "object.entity": { "name": "LtePair", "children": [
    { "field.long":   { "name": "id" } },
    { "field.float":  { "name": "reqF", "@required": true } },
    { "field.float":  { "name": "optF" } },
    { "field.double": { "name": "d", "@required": true } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
    { "validator.comparison": { "name": "reqLte", "@left": "reqF", "@op": "lte", "@right": "d" } },
    { "validator.comparison": { "name": "optLte", "@left": "optF", "@op": "lte", "@right": "d" } }
  ] } },
  { "object.entity": { "name": "LtPair", "children": [
    { "field.long":   { "name": "id" } },
    { "field.float":  { "name": "reqF", "@required": true } },
    { "field.float":  { "name": "optF" } },
    { "field.double": { "name": "d", "@required": true } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
    { "validator.comparison": { "name": "reqLt", "@left": "reqF", "@op": "lt", "@right": "d" } },
    { "validator.comparison": { "name": "optLt", "@left": "optF", "@op": "lt", "@right": "d" } }
  ] } },
  { "object.entity": { "name": "GtPair", "children": [
    { "field.long":   { "name": "id" } },
    { "field.float":  { "name": "reqF", "@required": true } },
    { "field.float":  { "name": "optF" } },
    { "field.double": { "name": "d", "@required": true } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
    { "validator.comparison": { "name": "reqGt", "@left": "reqF", "@op": "gt", "@right": "d" } },
    { "validator.comparison": { "name": "optGt", "@left": "optF", "@op": "gt", "@right": "d" } }
  ] } },
  { "object.entity": { "name": "NePair", "children": [
    { "field.long":   { "name": "id" } },
    { "field.float":  { "name": "reqF", "@required": true } },
    { "field.float":  { "name": "optF" } },
    { "field.double": { "name": "d", "@required": true } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
    { "validator.comparison": { "name": "reqNe", "@left": "reqF", "@op": "ne", "@right": "d" } },
    { "validator.comparison": { "name": "optNe", "@left": "optF", "@op": "ne", "@right": "d" } }
  ] } },
  { "object.entity": { "name": "GateFloat", "children": [
    { "field.long":   { "name": "id" } },
    { "field.float":  { "name": "score" } },
    { "field.string": { "name": "note" } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
    { "validator.requiredWhen": { "name": "noteAtPointSeven", "@field": "note", "@when": "score", "@equals": "0.7" } }
  ] } }
] } }"#;

const FLOAT_DECIMAL_MODEL: &str = r#"{ "metadata.root": { "package": "acme::dec", "children": [
  { "object.entity": { "name": "EqDec", "children": [
    { "field.long":    { "name": "id" } },
    { "field.float":   { "name": "reqF", "@required": true } },
    { "field.float":   { "name": "optF" } },
    { "field.decimal": { "name": "dec", "@required": true } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
    { "validator.comparison": { "name": "reqEq", "@left": "reqF", "@op": "eq", "@right": "dec" } },
    { "validator.comparison": { "name": "optEq", "@left": "optF", "@op": "eq", "@right": "dec" } }
  ] } },
  { "object.entity": { "name": "GteDec", "children": [
    { "field.long":    { "name": "id" } },
    { "field.float":   { "name": "reqF", "@required": true } },
    { "field.float":   { "name": "optF" } },
    { "field.decimal": { "name": "dec", "@required": true } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
    { "validator.comparison": { "name": "reqGte", "@left": "reqF", "@op": "gte", "@right": "dec" } },
    { "validator.comparison": { "name": "optGte", "@left": "optF", "@op": "gte", "@right": "dec" } }
  ] } },
  { "object.entity": { "name": "LteDec", "children": [
    { "field.long":    { "name": "id" } },
    { "field.float":   { "name": "reqF", "@required": true } },
    { "field.float":   { "name": "optF" } },
    { "field.decimal": { "name": "dec", "@required": true } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
    { "validator.comparison": { "name": "reqLte", "@left": "reqF", "@op": "lte", "@right": "dec" } },
    { "validator.comparison": { "name": "optLte", "@left": "optF", "@op": "lte", "@right": "dec" } }
  ] } },
  { "object.entity": { "name": "LtDec", "children": [
    { "field.long":    { "name": "id" } },
    { "field.float":   { "name": "reqF", "@required": true } },
    { "field.float":   { "name": "optF" } },
    { "field.decimal": { "name": "dec", "@required": true } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
    { "validator.comparison": { "name": "reqLt", "@left": "reqF", "@op": "lt", "@right": "dec" } },
    { "validator.comparison": { "name": "optLt", "@left": "optF", "@op": "lt", "@right": "dec" } }
  ] } },
  { "object.entity": { "name": "GtDec", "children": [
    { "field.long":    { "name": "id" } },
    { "field.float":   { "name": "reqF", "@required": true } },
    { "field.float":   { "name": "optF" } },
    { "field.decimal": { "name": "dec", "@required": true } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
    { "validator.comparison": { "name": "reqGt", "@left": "reqF", "@op": "gt", "@right": "dec" } },
    { "validator.comparison": { "name": "optGt", "@left": "optF", "@op": "gt", "@right": "dec" } }
  ] } },
  { "object.entity": { "name": "NeDec", "children": [
    { "field.long":    { "name": "id" } },
    { "field.float":   { "name": "reqF", "@required": true } },
    { "field.float":   { "name": "optF" } },
    { "field.decimal": { "name": "dec", "@required": true } },
    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
    { "validator.comparison": { "name": "reqNe", "@left": "reqF", "@op": "ne", "@right": "dec" } },
    { "validator.comparison": { "name": "optNe", "@left": "optF", "@op": "ne", "@right": "dec" } }
  ] } }
] } }"#;

#[test]
fn float_compares_by_own_digits_against_double() {
    let project = Scratch::project(
        "float-double",
        &[("metaobjects/meta.num.json", FLOAT_DOUBLE_MODEL)],
    );
    generate_all(&project, &[]);
    let deps = "acme_num = { path = \"../out/acme_num\" }\n";
    let main = r##"
use acme_num::{
    EqPairCreate, GateFloatCreate, GtPairCreate, GtePairCreate, LtPairCreate, LtePairCreate,
    NePairCreate,
};

fn assert_ok<T: std::fmt::Debug>(label: &str, violations: Vec<T>) {
    assert!(violations.is_empty(), "{label}: expected valid, got {violations:?}");
}

fn assert_both_fail(label: &str, violations: Vec<meta_support::validation::Violation>) {
    assert_eq!(
        violations.len(),
        2,
        "{label}: expected violations for both reqF and optF, got {violations:?}"
    );
}

fn main() {
    // 0.7_f32 widens to 0.699999988079071 (< 0.7_f64); by its own digits it equals 0.7_f64.
    assert_ok("0.7 eq 0.7", EqPairCreate { req_f: 0.7, opt_f: Some(0.7), d: 0.7 }.validate());
    assert_ok("0.7 gte 0.7", GtePairCreate { req_f: 0.7, opt_f: Some(0.7), d: 0.7 }.validate());
    assert_ok("0.7 lte 0.7", LtePairCreate { req_f: 0.7, opt_f: Some(0.7), d: 0.7 }.validate());
    assert_both_fail("0.7 lt 0.7", LtPairCreate { req_f: 0.7, opt_f: Some(0.7), d: 0.7 }.validate());
    assert_both_fail("0.7 gt 0.7", GtPairCreate { req_f: 0.7, opt_f: Some(0.7), d: 0.7 }.validate());
    assert_both_fail("0.7 ne 0.7", NePairCreate { req_f: 0.7, opt_f: Some(0.7), d: 0.7 }.validate());

    // 0.3_f32 widens in the opposite direction to 0.30000001192092896 (> 0.3_f64).
    assert_ok("0.3 eq 0.3", EqPairCreate { req_f: 0.3, opt_f: Some(0.3), d: 0.3 }.validate());
    assert_ok("0.3 lte 0.3", LtePairCreate { req_f: 0.3, opt_f: Some(0.3), d: 0.3 }.validate());
    assert_ok("0.3 gte 0.3", GtePairCreate { req_f: 0.3, opt_f: Some(0.3), d: 0.3 }.validate());
    assert_both_fail("0.3 gt 0.3", GtPairCreate { req_f: 0.3, opt_f: Some(0.3), d: 0.3 }.validate());
    assert_both_fail("0.3 lt 0.3", LtPairCreate { req_f: 0.3, opt_f: Some(0.3), d: 0.3 }.validate());
    assert_both_fail("0.3 ne 0.3", NePairCreate { req_f: 0.3, opt_f: Some(0.3), d: 0.3 }.validate());

    // Widening hides or reverses a real difference against nearby doubles.
    let widened_07 = f64::from(0.7_f32);
    assert_both_fail("0.7 eq widened(0.7)", EqPairCreate { req_f: 0.7, opt_f: Some(0.7), d: widened_07 }.validate());
    assert_ok("0.7 gt widened(0.7)", GtPairCreate { req_f: 0.7, opt_f: Some(0.7), d: widened_07 }.validate());
    assert_ok("0.7 ne widened(0.7)", NePairCreate { req_f: 0.7, opt_f: Some(0.7), d: widened_07 }.validate());
    assert_ok("0.7 gt 0.69999999", GtPairCreate { req_f: 0.7, opt_f: Some(0.7), d: 0.69999999 }.validate());
    assert_both_fail("0.7 lt 0.69999999", LtPairCreate { req_f: 0.7, opt_f: Some(0.7), d: 0.69999999 }.validate());

    let widened_03 = f64::from(0.3_f32);
    assert_both_fail("0.3 eq widened(0.3)", EqPairCreate { req_f: 0.3, opt_f: Some(0.3), d: widened_03 }.validate());
    assert_ok("0.3 lt widened(0.3)", LtPairCreate { req_f: 0.3, opt_f: Some(0.3), d: widened_03 }.validate());
    assert_ok("0.3 ne widened(0.3)", NePairCreate { req_f: 0.3, opt_f: Some(0.3), d: widened_03 }.validate());
    assert_ok("0.3 lt 0.30000001", LtPairCreate { req_f: 0.3, opt_f: Some(0.3), d: 0.30000001 }.validate());
    assert_both_fail("0.3 gt 0.30000001", GtPairCreate { req_f: 0.3, opt_f: Some(0.3), d: 0.30000001 }.validate());

    // Zero and minus zero compare equal in both directions, matching TypeScript.
    for (f, d) in [(0.0_f32, -0.0_f64), (-0.0_f32, 0.0_f64)] {
        assert_ok("0 eq -0", EqPairCreate { req_f: f, opt_f: Some(f), d }.validate());
        assert_ok("0 gte -0", GtePairCreate { req_f: f, opt_f: Some(f), d }.validate());
        assert_ok("0 lte -0", LtePairCreate { req_f: f, opt_f: Some(f), d }.validate());
        assert_both_fail("0 lt -0", LtPairCreate { req_f: f, opt_f: Some(f), d }.validate());
        assert_both_fail("0 gt -0", GtPairCreate { req_f: f, opt_f: Some(f), d }.validate());
        assert_both_fail("0 ne -0", NePairCreate { req_f: f, opt_f: Some(f), d }.validate());
    }

    // Absent optional float passes (SQL NULL).
    assert_ok("opt None passes", EqPairCreate { req_f: 0.7, opt_f: None, d: 0.7 }.validate());

    // NaN never panics during conversion or comparison.
    let _ = EqPairCreate { req_f: f32::NAN, opt_f: Some(f32::NAN), d: 0.7 }.validate();
    let _ = NePairCreate { req_f: f32::NAN, opt_f: Some(f32::NAN), d: 0.7 }.validate();

    // requiredWhen gating on a field.float literal of 0.7 opens when score is 0.7_f32.
    let gate_missing = GateFloatCreate { score: Some(0.7), note: None }.validate();
    assert_eq!(gate_missing.len(), 1, "expected requiredWhen violation at score=0.7, got {gate_missing:?}");
    assert_ok("gate satisfied", GateFloatCreate { score: Some(0.7), note: Some("ok".into()) }.validate());

    println!("ok");
}
"##;
    let deps_with_support = format!("{deps}meta_support = {{ path = \"../out/meta_support\" }}\n");
    let ws = generated_workspace(
        "float-double-ws",
        &project,
        Some((&deps_with_support, main)),
    );
    assert_formatted(&ws);
    assert_builds(&ws, "float-vs-double comparison model");
    assert_eq!(run_probe(&ws).trim(), "ok");
}

#[test]
fn float_compares_by_own_digits_against_decimal() {
    let project = Scratch::project(
        "float-decimal",
        &[("metaobjects/meta.dec.json", FLOAT_DECIMAL_MODEL)],
    );
    generate_all(&project, &[]);
    let deps = "acme_dec = { path = \"../out/acme_dec\" }\n\
        meta_support = { path = \"../out/meta_support\" }\n";
    let main = r##"
use acme_dec::{
    EqDecCreate, GtDecCreate, GteDecCreate, LtDecCreate, LteDecCreate, NeDecCreate,
};
use meta_support::wire::Decimal;

fn dec(s: &str) -> Decimal {
    Decimal::parse(s).unwrap()
}

fn assert_ok<T: std::fmt::Debug>(label: &str, violations: Vec<T>) {
    assert!(violations.is_empty(), "{label}: expected valid, got {violations:?}");
}

fn assert_both_fail(label: &str, violations: Vec<meta_support::validation::Violation>) {
    assert_eq!(
        violations.len(),
        2,
        "{label}: expected violations for both reqF and optF, got {violations:?}"
    );
}

fn main() {
    // 0.7_f32 equals Decimal("0.7") and Decimal("0.70").
    for d in ["0.7", "0.70"] {
        assert_ok("0.7 eq dec", EqDecCreate { req_f: 0.7, opt_f: Some(0.7), dec: dec(d) }.validate());
        assert_ok("0.7 gte dec", GteDecCreate { req_f: 0.7, opt_f: Some(0.7), dec: dec(d) }.validate());
        assert_ok("0.7 lte dec", LteDecCreate { req_f: 0.7, opt_f: Some(0.7), dec: dec(d) }.validate());
        assert_both_fail("0.7 lt dec", LtDecCreate { req_f: 0.7, opt_f: Some(0.7), dec: dec(d) }.validate());
        assert_both_fail("0.7 gt dec", GtDecCreate { req_f: 0.7, opt_f: Some(0.7), dec: dec(d) }.validate());
        assert_both_fail("0.7 ne dec", NeDecCreate { req_f: 0.7, opt_f: Some(0.7), dec: dec(d) }.validate());
    }

    // 0.3_f32 widens upward (> 0.3), so lte and gt failed before the fix.
    assert_ok("0.3 eq 0.3", EqDecCreate { req_f: 0.3, opt_f: Some(0.3), dec: dec("0.3") }.validate());
    assert_ok("0.3 lte 0.3", LteDecCreate { req_f: 0.3, opt_f: Some(0.3), dec: dec("0.3") }.validate());
    assert_ok("0.3 gte 0.3", GteDecCreate { req_f: 0.3, opt_f: Some(0.3), dec: dec("0.3") }.validate());
    assert_both_fail("0.3 gt 0.3", GtDecCreate { req_f: 0.3, opt_f: Some(0.3), dec: dec("0.3") }.validate());
    assert_both_fail("0.3 lt 0.3", LtDecCreate { req_f: 0.3, opt_f: Some(0.3), dec: dec("0.3") }.validate());
    assert_both_fail("0.3 ne 0.3", NeDecCreate { req_f: 0.3, opt_f: Some(0.3), dec: dec("0.3") }.validate());

    // Widening hides or reverses a real difference against nearby decimals.
    assert_both_fail("0.7 eq 0.699999988079071", EqDecCreate { req_f: 0.7, opt_f: Some(0.7), dec: dec("0.699999988079071") }.validate());
    assert_ok("0.7 gt 0.69999999", GtDecCreate { req_f: 0.7, opt_f: Some(0.7), dec: dec("0.69999999") }.validate());
    assert_both_fail("0.7 lt 0.69999999", LtDecCreate { req_f: 0.7, opt_f: Some(0.7), dec: dec("0.69999999") }.validate());
    assert_both_fail("0.3 eq 0.300000011920929", EqDecCreate { req_f: 0.3, opt_f: Some(0.3), dec: dec("0.300000011920929") }.validate());
    assert_ok("0.3 lt 0.30000001", LtDecCreate { req_f: 0.3, opt_f: Some(0.3), dec: dec("0.30000001") }.validate());
    assert_both_fail("0.3 gt 0.30000001", GtDecCreate { req_f: 0.3, opt_f: Some(0.3), dec: dec("0.30000001") }.validate());

    // Zero and minus zero compare equal, matching TypeScript.
    for (f, d) in [(0.0_f32, "-0"), (-0.0_f32, "0")] {
        assert_ok("0 eq -0", EqDecCreate { req_f: f, opt_f: Some(f), dec: dec(d) }.validate());
        assert_ok("0 gte -0", GteDecCreate { req_f: f, opt_f: Some(f), dec: dec(d) }.validate());
        assert_ok("0 lte -0", LteDecCreate { req_f: f, opt_f: Some(f), dec: dec(d) }.validate());
        assert_both_fail("0 lt -0", LtDecCreate { req_f: f, opt_f: Some(f), dec: dec(d) }.validate());
        assert_both_fail("0 gt -0", GtDecCreate { req_f: f, opt_f: Some(f), dec: dec(d) }.validate());
        assert_both_fail("0 ne -0", NeDecCreate { req_f: f, opt_f: Some(f), dec: dec(d) }.validate());
    }

    // Absent optional float passes (SQL NULL).
    assert_ok("opt None passes", EqDecCreate { req_f: 0.7, opt_f: None, dec: dec("0.7") }.validate());

    // NaN never panics during conversion or comparison.
    let _ = EqDecCreate { req_f: f32::NAN, opt_f: Some(f32::NAN), dec: dec("0.7") }.validate();
    let _ = NeDecCreate { req_f: f32::NAN, opt_f: Some(f32::NAN), dec: dec("0.7") }.validate();

    println!("ok");
}
"##;
    let ws = generated_workspace("float-decimal-ws", &project, Some((deps, main)));
    assert_formatted(&ws);
    assert_builds(&ws, "float-vs-decimal comparison model");
    assert_eq!(run_probe(&ws).trim(), "ok");
}
