//! The reference facet (`spec/metamodel-definitions.md`): the spec reader carries `ref` on
//! an attr entry, the registered walk enforces it, the symbol table resolves `System.child`
//! and `pkg::System.child`, the lookup is kind-typed, the reference pass writes the walked
//! path, and the registry manifest writes the facet only when an attr has one.
//!
//! No shipped definition file uses the facet yet, so these tests compose a test provider
//! with a small system vocabulary of its own: the types are registered in code, and the
//! reference attributes come from a provider definition read by the spec reader. Mirrors
//! the TypeScript `reference-facet.test.ts` and the C# `ReferenceFacetTests` case for case.

use serde_json::{Value, json};

use super::*;
use crate::errors::ERR_UNKNOWN;
use crate::loader::{LoadResult, Loader};
use crate::manifest::{build_manifest, emit_manifest};
use crate::providers::{Provider, apply_provider_definition, compose_registry, core_providers};
use crate::registry::{ChildRule, TypeDefinition};
use crate::serializer::canonical_serialize;

const PROVIDER_ID: &str = "test-reference-facet";

/// The reference attributes, as a provider definition: an `extends` entry per type.
fn definition() -> Value {
    json!({
      "provider": PROVIDER_ID,
      "extends": [
        { "type": "app", "subType": "service", "children": [
          { "type": "attr", "subType": "string", "name": "runsAs", "min": 0, "max": 1, "description": "Test.",
            "ref": { "targetType": "role", "sameSystem": true, "wrongSystemCode": "ERR_RUNSAS_OTHER_SYSTEM" } },
          { "type": "attr", "subType": "string", "name": "calls", "isArray": true, "min": 0, "max": 1, "description": "Test.",
            "ref": { "targetType": "app" } },
          { "type": "attr", "subType": "string", "name": "reads", "min": 0, "max": 1, "description": "Test.",
            "ref": { "targetType": "resource", "fieldPath": true } }
        ] },
        { "type": "permit", "subType": "rdb", "children": [
          { "type": "attr", "subType": "string", "name": "resource", "min": 0, "max": 1, "description": "Test.",
            "ref": { "targetType": "resource", "targetSubTypes": ["rdb"], "sameSystem": true,
                     "wrongSystemCode": "ERR_TEST_PERMIT_CROSSES_SYSTEM" } }
        ] },
        { "type": "deployment", "subType": "test", "children": [
          { "type": "attr", "subType": "string", "name": "app", "min": 0, "max": 1, "description": "Test.",
            "ref": { "targetType": "app" } },
          { "type": "attr", "subType": "string", "name": "anyRole", "min": 0, "max": 1, "description": "Test.",
            "ref": { "targetType": "role", "errorCode": "ERR_TEST_ROLE" } },
          { "type": "attr", "subType": "string", "name": "pinnedRole", "min": 0, "max": 1, "description": "Test.",
            "ref": { "targetType": "role", "sameSystem": true, "wrongSystemCode": "ERR_TEST_OUTSIDE" } },
          { "type": "attr", "subType": "string", "name": "via", "min": 0, "max": 1, "description": "Test.",
            "ref": { "targetType": "role" } },
          { "type": "attr", "subType": "string", "name": "either", "min": 0, "max": 1, "description": "Test.",
            "ref": { "targetType": ["role", "app"] } },
          { "type": "attr", "subType": "string", "name": "eitherTop", "min": 0, "max": 1, "description": "Test.",
            "ref": { "targetType": ["resource", "app"] } }
        ] }
      ]
    })
}

fn register_test_types(r: &mut TypeRegistry) -> Result<(), MetaError> {
    let types: &[(&str, &str, &[&str])] = &[
        ("system", "software", &["app", "role", "resource"]),
        ("app", "service", &[]),
        ("role", "service", &["permit", "resource"]),
        ("permit", "rdb", &[]),
        ("resource", "rdb", &[]),
        ("resource", "queue", &[]),
        ("deployment", "test", &[]),
    ];
    for (type_name, sub_type, children) in types {
        let mut def = TypeDefinition::new(type_name, sub_type, &format!("A test {type_name}."));
        def.child_rules = std::iter::once("attr")
            .chain(children.iter().copied())
            .map(ChildRule::wildcard)
            .collect();
        r.register(def)?;
    }
    r.extend(
        "metadata",
        "root",
        Vec::new(),
        ["system", "deployment", "app", "resource"]
            .into_iter()
            .map(ChildRule::wildcard)
            .collect(),
    )?;
    apply_provider_definition(r, &definition())
}

/// The built-in providers without the systems pack, which declares reference facets of its own.
fn core_only_registry() -> TypeRegistry {
    let mut providers = core_providers();
    providers.retain(|p| p.id != crate::providers::SYSTEMS_CORE_ID);
    let mut r = compose_registry(&providers).expect("the core registry composes");
    r.seal();
    r
}

fn registry() -> TypeRegistry {
    // The bundled systems provider registers these same types; this test stands in its own.
    let mut providers = core_providers();
    providers.retain(|p| p.id != crate::providers::SYSTEMS_CORE_ID);
    providers.push(Provider::new(
        PROVIDER_ID,
        &[crate::providers::CORE_TYPES_ID],
        "Test systems vocabulary.",
        register_test_types,
    ));
    let mut r = compose_registry(&providers).expect("the test registry composes");
    r.seal();
    r
}

fn load_as(registry: &TypeRegistry, id: &str, text: &str) -> LoadResult {
    Loader::new(registry)
        .strict(true)
        .load_sources(&[(id.to_string(), text.to_string())])
}

fn load(text: &str) -> (TypeRegistry, LoadResult) {
    let r = registry();
    let result = load_as(&r, "systems.yaml", text);
    (r, result)
}

fn codes(r: &LoadResult) -> Vec<String> {
    r.errors.iter().map(|e| e.code_name().to_string()).collect()
}

fn clean(r: &LoadResult) {
    let errors: Vec<String> = r.errors.iter().map(ToString::to_string).collect();
    assert!(errors.is_empty(), "unexpected errors: {errors:#?}");
}

/// Two systems in package `acme`: Parcels (an app and a role both named `api`) and Ledger.
fn model(parcels_extra: &str, outside: &str) -> String {
    format!(
        "metadata.root:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - resource.rdb: {{ name: db }}
          - resource.queue: {{ name: jobs }}
          - role.service:
              name: api
              children:
                - permit.rdb: {{ name: g1, resource: db }}
          - app.service:
              name: api
              runsAs: api
{parcels_extra}
    - system.software:
        name: Ledger
        children:
          - resource.rdb: {{ name: books }}
          - role.service: {{ name: clerk }}
          - app.service: {{ name: web, runsAs: clerk }}
{outside}
"
    )
}

/// A node by its path from the root; a step is `name` or `type:name`.
fn at(r: &LoadResult, steps: &[&str]) -> NodeId {
    steps.iter().fold(r.root, |n, step| {
        let (type_name, name) = match step.split_once(':') {
            Some((t, n)) => (Some(t), n),
            None => (None, *step),
        };
        // ADR-0039: own: the test addresses the declared layer.
        r.tree
            .own_children(n)
            .iter()
            .copied()
            .find(|&c| {
                let node = r.tree.node(c);
                node.name == name && type_name.is_none_or(|t| node.type_name == t)
            })
            .unwrap_or_else(|| panic!("no node at {steps:?}"))
    })
}

/// The string value of `attr` on `node` (the first, for a list).
fn value_of(r: &LoadResult, node: NodeId, attr: &str) -> String {
    match r.tree.attr(node, attr) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(items)) => items[0].as_str().unwrap().to_string(),
        other => panic!("@{attr} is {other:?}"),
    }
}

/// The node `attr`'s value on `node` (the first, for a list) names under its facet.
fn bound_to(registry: &TypeRegistry, r: &LoadResult, node: NodeId, attr: &str) -> Option<NodeId> {
    let n = r.tree.node(node);
    let facet = facet_of(registry, &n.type_name, &n.sub_type, attr).expect("a facet attribute");
    let declarer = declaring_node_for(&r.tree, node, attr);
    let pkg = effective_package_of(&r.tree, r.tree.top_level_of(declarer)).to_string();
    let symbols = SymbolTable::build(&r.tree, r.root);
    match symbols.lookup(declarer, &value_of(r, node, attr), facet, &pkg) {
        RefMatch::Found(path) => path.last().copied(),
        _ => None,
    }
}

fn type_of(r: &LoadResult, id: Option<NodeId>) -> Option<String> {
    id.map(|i| r.tree.node(i).type_name.clone())
}

// ---- the spec reader ---------------------------------------------------------------

#[test]
fn the_reader_lowers_ref_onto_the_attribute_schema() {
    let r = registry();
    let facet = facet_of(&r, "permit", "rdb", "resource").expect("a facet");
    assert_eq!(facet.target_types, ["resource"]);
    assert_eq!(facet.target_sub_types, Some(vec!["rdb".to_string()]));
    assert!(facet.same_system);
    assert!(!facet.field_path);
    assert_eq!(facet.error_code, None);
    assert_eq!(
        facet.wrong_system_code.as_deref(),
        Some("ERR_TEST_PERMIT_CROSSES_SYSTEM")
    );
}

fn with_ref(reference: Value, sub_type: &str) -> Value {
    json!({ "provider": "bad", "types": [ { "type": "widget", "subType": "x", "description": "x", "children": [
      { "type": "attr", "subType": sub_type, "name": "to", "min": 0, "max": 1, "description": "x", "ref": reference }
    ] } ] })
}

fn apply_err(definition: &Value) -> String {
    let mut r = TypeRegistry::new();
    match r.run_as_provider("bad", |r| apply_provider_definition(r, definition)) {
        Ok(()) => panic!("the definition was accepted"),
        Err(e) => e.message,
    }
}

#[test]
fn the_reader_refuses_a_facet_the_format_does_not_allow() {
    let cases: &[(Value, &str, &str)] = &[
        (json!({ "targetType": "role" }), "int", "only a string attr"),
        (json!({ "targetType": "*" }), "string", "targetType"),
        (json!({ "targetType": [] }), "string", "targetType"),
        (json!({ "targetType": ["role"] }), "string", "targetType"),
        (
            json!({ "targetType": ["role", "role"] }),
            "string",
            "targetType",
        ),
        (
            json!({ "targetType": ["role", "*"] }),
            "string",
            "targetType",
        ),
        (
            json!({ "targetType": ["role", ""] }),
            "string",
            "targetType",
        ),
        (json!({ "targetType": ["role", 3] }), "string", "targetType"),
        (
            json!({ "targetType": "role", "targetSubTypes": [] }),
            "string",
            "targetSubTypes",
        ),
        (
            json!({ "targetType": "role", "targetSubTypes": ["*"] }),
            "string",
            "targetSubTypes",
        ),
        (
            json!({ "targetType": "role", "targetSubTypes": ["a", "a"] }),
            "string",
            "targetSubTypes",
        ),
        (
            json!({ "targetType": "role", "sameSystem": true }),
            "string",
            "wrongSystemCode",
        ),
        (
            json!({ "targetType": "role", "wrongSystemCode": "ERR_X" }),
            "string",
            "wrongSystemCode",
        ),
        (
            json!({ "targetType": "role", "fieldPath": true, "sameSystem": true, "wrongSystemCode": "ERR_X" }),
            "string",
            "fieldPath and sameSystem",
        ),
        (
            json!({ "targetType": "role", "errorCode": "bad" }),
            "string",
            "loader code",
        ),
        (
            json!({ "targetType": "role", "errorCode": "ERR_lower" }),
            "string",
            "loader code",
        ),
        (
            json!({ "targetType": "role", "targetSubType": "rdb" }),
            "string",
            "unknown key \"targetSubType\"",
        ),
        (
            json!({ "targetType": "role", "fieldPath": "yes" }),
            "string",
            "fieldPath must be a boolean",
        ),
        (json!(["role"]), "string", "ref must be an object"),
    ];
    for (reference, sub_type, why) in cases {
        let message = apply_err(&with_ref(reference.clone(), sub_type));
        assert!(message.contains(why), "{reference}: {message}");
        assert!(
            message.contains("attr \"to\" on \"widget.x\""),
            "{reference}: {message}"
        );
    }
}

#[test]
fn the_reader_refuses_a_facet_on_a_structural_child() {
    let message = apply_err(
        &json!({ "provider": "bad", "types": [ { "type": "widget", "subType": "x", "description": "x", "children": [
      { "type": "role", "subType": "*", "name": "*", "min": 0, "max": null, "ref": { "targetType": "role" } }
    ] } ] }),
    );
    assert!(
        message.contains("only an attr may be a reference"),
        "{message}"
    );
}

#[test]
fn the_reader_carries_a_facet_on_a_types_entry_attr() {
    let mut r = TypeRegistry::new();
    r.run_as_provider("good", |r| {
        apply_provider_definition(
            r,
            &with_ref(
                json!({ "targetType": "role", "targetSubTypes": ["b", "a"] }),
                "string",
            ),
        )
    })
    .expect("a valid facet");
    let facet = facet_of(&r, "widget", "x", "to").expect("a facet");
    assert_eq!(
        facet.target_sub_types,
        Some(vec!["b".to_string(), "a".to_string()])
    );
}

/// The seven attributes that carry a facet in the core definitions, with what each says.
/// Only core's four older references carry one (spec/metamodel-definitions.md, "Existing
/// references keep their codes"), each naming its existing code.
fn core_facets() -> Vec<String> {
    let mut v: Vec<String> = [
        ("field.map @objectRef", false, ERR_UNRESOLVED_OBJECT_REF),
        ("field.object @objectRef", false, ERR_UNRESOLVED_OBJECT_REF),
        (
            "identity.reference @references",
            true,
            ERR_INVALID_REFERENCE,
        ),
        (
            "relationship.aggregation @objectRef",
            false,
            ERR_INVALID_RELATIONSHIP,
        ),
        (
            "relationship.association @objectRef",
            false,
            ERR_INVALID_RELATIONSHIP,
        ),
        (
            "relationship.base @objectRef",
            false,
            ERR_INVALID_RELATIONSHIP,
        ),
        (
            "relationship.composition @objectRef",
            false,
            ERR_INVALID_RELATIONSHIP,
        ),
    ]
    .iter()
    .map(|(at, field_path, code)| format!("{at} object {field_path} {code}"))
    .collect();
    v.sort();
    v
}

#[test]
fn the_core_definitions_declare_exactly_the_four_core_references() {
    let r = core_only_registry();
    let mut found = Vec::new();
    for def in r.all() {
        for a in &def.attributes {
            if let Some(f) = &a.reference {
                assert!(
                    f.target_sub_types.is_none() && !f.same_system && f.wrong_system_code.is_none()
                );
                found.push(format!(
                    "{}.{} @{} {} {} {}",
                    def.type_name,
                    def.sub_type,
                    a.name,
                    f.target_types.join("|"),
                    f.field_path,
                    f.error_code.as_deref().unwrap_or("-")
                ));
            }
        }
    }
    found.sort();
    assert_eq!(found, core_facets());
    assert!(r.common_attrs().iter().all(|a| a.reference.is_none()));
}

// ---- the loader ----------------------------------------------------------------------

#[test]
fn a_valid_model_loads_clean() {
    clean(&load(&model("", "")).1);
}

#[test]
fn a_role_and_an_app_both_named_api_the_lookup_is_kind_typed() {
    let (reg, r) = load(&model(
        "          - app.service: { name: worker, runsAs: api, calls: [api, Parcels.api] }",
        "",
    ));
    clean(&r);
    let worker = at(&r, &["Parcels", "worker"]);
    // runsAs targets a role: the role `api`, not the app `api`.
    assert_eq!(
        type_of(&r, bound_to(&reg, &r, worker, "runsAs")).as_deref(),
        Some("role")
    );
    assert_eq!(value_of(&r, worker, "runsAs"), "acme::Parcels.api");
    // calls targets an app: both spellings bind the app `api`.
    assert_eq!(
        r.tree.attr(worker, "calls"),
        Some(&json!(["acme::Parcels.api", "acme::Parcels.api"]))
    );
    assert_eq!(
        bound_to(&reg, &r, worker, "calls"),
        Some(at(&r, &["Parcels", "app:api"]))
    );
}

#[test]
fn unresolved_a_value_naming_no_node() {
    let (_, r) = load(&model(
        "          - app.service: { name: worker, calls: [nobody] }",
        "",
    ));
    assert_eq!(codes(&r), ["ERR_REF_UNRESOLVED"]);
    assert_eq!(r.errors[0].code, ERR_REF_UNRESOLVED);
    assert!(
        r.errors[0].message.contains("@calls \"nobody\""),
        "{}",
        r.errors[0].message
    );
}

#[test]
fn wrong_kind_normative_case_a() {
    let (_, r) = load(&model(
        "          - app.service: { name: worker, runsAs: db }",
        "",
    ));
    assert_eq!(codes(&r), ["ERR_REF_WRONG_KIND"]);
    assert_eq!(r.errors[0].code, ERR_REF_WRONG_KIND);
    assert!(
        r.errors[0].message.contains("resource.rdb"),
        "{}",
        r.errors[0].message
    );
}

#[test]
fn unresolved_normative_case_b() {
    let (_, r) = load(&model(
        "          - app.service: { name: worker, runsAs: nobody }",
        "",
    ));
    assert_eq!(codes(&r), ["ERR_REF_UNRESOLVED"]);
}

#[test]
fn wrong_kind_when_two_top_level_nodes_of_other_types_share_the_name() {
    let outside =
        "    - system.software: { name: Shared }\n    - deployment.test: { name: Shared }";
    let (_, r) = load(&model(
        "          - app.service: { name: worker, runsAs: Shared }",
        outside,
    ));
    assert_eq!(codes(&r), ["ERR_REF_WRONG_KIND"]);
}

const MOVER: &str = "          - role.service:
              name: mover
              children:
                - permit.rdb: { name: g2, resource: jobs }";

const AUDITOR: &str = "          - role.service:
              name: auditor
              children:
                - permit.rdb: { name: g3, resource: Ledger.books }";

#[test]
fn wrong_subtype_a_grant_rdb_naming_a_resource_queue() {
    let (_, r) = load(&model(MOVER, ""));
    assert_eq!(codes(&r), ["ERR_REF_WRONG_KIND"]);
    let m = &r.errors[0].message;
    assert!(m.contains("resource.queue"), "{m}");
    assert!(m.contains("system \"acme::Parcels\""), "{m}");
}

#[test]
fn crosses_system_raises_the_facet_wrong_system_code() {
    let (_, r) = load(&model(AUDITOR, ""));
    assert_eq!(codes(&r), ["ERR_TEST_PERMIT_CROSSES_SYSTEM"]);
    // A provider's own code is not one this crate knows: `code` is ERR_UNKNOWN, the
    // spelling is kept, and the error prints under it.
    let e = &r.errors[0];
    assert_eq!(e.code, ERR_UNKNOWN);
    assert_eq!(
        e.provider_code.as_deref(),
        Some("ERR_TEST_PERMIT_CROSSES_SYSTEM")
    );
    assert!(
        e.to_string()
            .starts_with("ERR_TEST_PERMIT_CROSSES_SYSTEM: "),
        "{e}"
    );
    assert!(
        e.message.contains("system \"acme::Ledger\""),
        "{}",
        e.message
    );
}

#[test]
fn a_facet_error_code_replaces_both_default_codes() {
    let outside = "    - deployment.test: { name: d1, anyRole: Parcels.nobody }
    - deployment.test: { name: d2, anyRole: Parcels.db }";
    assert_eq!(
        codes(&load(&model("", outside)).1),
        ["ERR_TEST_ROLE", "ERR_TEST_ROLE"]
    );
}

#[test]
fn a_facet_error_code_in_the_shared_catalogue_keeps_its_code() {
    let mut e = facet_error_for("ERR_INVALID_RELATIONSHIP");
    assert_eq!(e.code, "ERR_INVALID_RELATIONSHIP");
    assert_eq!(e.provider_code, None);
    e = facet_error_for("ERR_NOT_A_SHARED_CODE");
    assert_eq!(e.code, ERR_UNKNOWN);
    assert_eq!(e.code_name(), "ERR_NOT_A_SHARED_CODE");
}

fn facet_error_for(code: &str) -> MetaError {
    MetaError::at_provider_code(code, "m", crate::source::ErrorSource::Code)
}

#[test]
fn system_child_and_pkg_system_child_resolve_from_outside_any_system() {
    let (reg, r) = load(&model(
        "",
        "    - deployment.test: { name: d1, app: Parcels.api, anyRole: acme::Ledger.clerk }",
    ));
    clean(&r);
    let d1 = at(&r, &["d1"]);
    assert_eq!(
        type_of(&r, bound_to(&reg, &r, d1, "app")).as_deref(),
        Some("app")
    );
    assert_eq!(value_of(&r, d1, "app"), "acme::Parcels.api");
    assert_eq!(value_of(&r, d1, "anyRole"), "acme::Ledger.clerk");
    assert_eq!(
        bound_to(&reg, &r, d1, "anyRole"),
        Some(at(&r, &["Ledger", "clerk"]))
    );
}

#[test]
fn a_bare_value_from_outside_a_system_does_not_see_inside_one() {
    let (_, r) = load(&model("", "    - deployment.test: { name: d1, app: web }"));
    assert_eq!(codes(&r), ["ERR_REF_UNRESOLVED"]);
}

#[test]
fn same_system_from_a_node_outside_any_system_fails_with_wrong_system_code() {
    let (_, r) = load(&model(
        "",
        "    - deployment.test: { name: d1, pinnedRole: Parcels.api }",
    ));
    assert_eq!(codes(&r), ["ERR_TEST_OUTSIDE"]);
}

#[test]
fn an_intermediate_segment_shared_by_two_children_is_ambiguous() {
    // `Parcels.api.g1`: `api` names both a role and an app under Parcels.
    let (_, r) = load(&model(
        "",
        "    - deployment.test: { name: d1, app: Parcels.api.g1 }",
    ));
    assert_eq!(codes(&r), ["ERR_REF_UNRESOLVED"]);
}

#[test]
fn an_over_dropping_parent_relative_value_is_a_bad_attr_value() {
    let (_, r) = load(&model(
        "",
        "    - deployment.test: { name: d1, app: \"..::..::Parcels.api\" }",
    ));
    assert_eq!(codes(&r), ["ERR_BAD_ATTR_VALUE"]);
    assert!(
        r.errors[0]
            .message
            .contains("climbs above the root package")
    );
}

#[test]
fn a_parent_relative_dotted_value_resolves_its_owner() {
    // ADR-0059 §2: from package `acme::ops`, `..::Parcels.api` names `acme::Parcels.api`.
    let text = model("", "")
        + "    - deployment.test: { name: d1, package: \"acme::ops\", app: \"..::Parcels.api\" }\n";
    let (reg, r) = load(&text);
    clean(&r);
    let d1 = at(&r, &["d1"]);
    assert_eq!(value_of(&r, d1, "app"), "acme::Parcels.api");
    assert_eq!(
        bound_to(&reg, &r, d1, "app"),
        Some(at(&r, &["Parcels", "app:api"]))
    );
}

// ---- inheritance and canonical spelling ----------------------------------------------

/// Load, serialize canonically, reload: the reloaded model loads clean and `attr` on the
/// node at `referrer` names the node at `target` in both trees. Returns the value written.
fn round_trip(yaml: &str, referrer: &[&str], attr: &str, target: &[&str]) -> Value {
    let (reg, first) = load(yaml);
    clean(&first);
    assert_eq!(
        bound_to(&reg, &first, at(&first, referrer), attr),
        Some(at(&first, target))
    );
    let second = load_as(
        &reg,
        "systems.json",
        &canonical_serialize(&first.tree, first.root),
    );
    clean(&second);
    assert_eq!(
        bound_to(&reg, &second, at(&second, referrer), attr),
        Some(at(&second, target))
    );
    second
        .tree
        .attr(at(&second, referrer), attr)
        .cloned()
        .unwrap()
}

#[test]
fn an_inherited_reference_is_looked_up_where_it_was_written() {
    // Ledger has no role `api`: `web` inherits `runsAs: api` from Parcels' `base`.
    let (reg, r) = load(
        "metadata.root:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - role.service: { name: api }
          - app.service: { name: base, runsAs: api }
    - system.software:
        name: Ledger
        children:
          - app.service: { name: web, extends: acme::Parcels.base }
",
    );
    clean(&r);
    assert_eq!(
        bound_to(&reg, &r, at(&r, &["Ledger", "web"]), "runsAs"),
        Some(at(&r, &["Parcels", "api"]))
    );
}

#[test]
fn an_inherited_same_system_reference_is_judged_where_it_was_written() {
    // Ledger has its own role `api`, but `web`'s `runsAs: api` was written in Parcels.
    let (reg, r) = load(
        "metadata.root:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - role.service: { name: api }
          - app.service: { name: base, runsAs: api }
    - system.software:
        name: Ledger
        children:
          - role.service: { name: api }
          - app.service: { name: web, extends: acme::Parcels.base }
",
    );
    clean(&r);
    assert_eq!(
        bound_to(&reg, &r, at(&r, &["Ledger", "web"]), "runsAs"),
        Some(at(&r, &["Parcels", "role:api"]))
    );
}

fn inheriting(extra: &str) -> String {
    format!(
        "metadata.root:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - role.service: {{ name: clerk }}
    - system.software:
        name: Ledger
        extends: Parcels
        children:
          - app.service: {{ name: web, runsAs: clerk }}
{extra}
"
    )
}

#[test]
fn an_inherited_child_keeps_the_path_it_was_addressed_by_and_is_in_that_system() {
    let written = round_trip(
        &inheriting("    - deployment.test: { name: d1, anyRole: Ledger.clerk }"),
        &["d1"],
        "anyRole",
        &["Parcels", "clerk"],
    );
    assert_eq!(written, json!("acme::Ledger.clerk"));
    // `web` reaches the inherited `clerk` through its own system, so sameSystem holds.
    let (_, r) = load(&inheriting(""));
    clean(&r);
    assert_eq!(
        value_of(&r, at(&r, &["Ledger", "web"]), "runsAs"),
        "acme::Ledger.clerk"
    );
}

#[test]
fn a_path_through_a_shared_intermediate_name_keeps_the_value_as_written() {
    let written = round_trip(
        "metadata.root:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - app.service: { name: api }
          - role.service:
              name: api
              children:
                - resource.rdb: { name: local }
                - permit.rdb: { name: g1, resource: local }
",
        &["Parcels", "role:api", "g1"],
        "resource",
        &["Parcels", "role:api", "local"],
    );
    assert_eq!(written, json!("local"));
}

#[test]
fn a_top_level_key_shared_by_two_types_keeps_the_value_as_written() {
    let written = round_trip(
        "metadata.root:
  package: acme
  children:
    - deployment.test: { name: Shared }
    - system.software:
        name: Shared
        children:
          - role.service: { name: r }
          - app.service: { name: a, runsAs: r }
",
        &["system:Shared", "a"],
        "runsAs",
        &["system:Shared", "r"],
    );
    assert_eq!(written, json!("r"));
}

#[test]
fn a_root_absolute_value_a_container_child_would_shadow_keeps_its_root_prefix() {
    let written = round_trip(
        "metadata.root:
  children:
    - app.service: { name: api }
    - system.software:
        name: S
        children:
          - app.service: { name: api }
          - app.service: { name: worker, calls: [\"::api\"] }
",
        &["S", "worker"],
        "calls",
        &["app:api"],
    );
    assert_eq!(written, json!(["::api"]));
}

#[test]
fn a_field_path_value_names_a_top_level_target_never_a_container_child() {
    let (reg, r) = load(&model(
        "          - app.service: { name: worker, reads: db.name }",
        "    - resource.rdb: { name: db }",
    ));
    clean(&r);
    let worker = at(&r, &["Parcels", "worker"]);
    assert_eq!(
        bound_to(&reg, &r, worker, "reads"),
        Some(at(&r, &["resource:db"]))
    );
    assert_eq!(value_of(&r, worker, "reads"), "acme::db.name");
}

#[test]
fn a_facet_attribute_named_like_a_core_reference_is_bound_by_its_facet() {
    let (reg, r) = load(&model(
        "",
        "    - deployment.test: { name: d1, via: Parcels.api }",
    ));
    clean(&r);
    let d1 = at(&r, &["d1"]);
    assert_eq!(
        type_of(&r, bound_to(&reg, &r, d1, "via")).as_deref(),
        Some("role")
    );
    assert_eq!(value_of(&r, d1, "via"), "acme::Parcels.api");
}

// ---- the core object references keep their codes and hints ----------------------------

#[test]
fn a_wrong_kind_object_reference_still_suggests_the_object_in_another_package() {
    // `@objectRef: Address` finds the field itself among its containers (wrong kind); the
    // object `Address` exists only in package `common`.
    let (_, r) = load(
        "metadata.root:
  children:
    - object.value: { name: Address, package: common, children: [ { field.string: { name: street } } ] }
    - object.value:
        name: Order
        package: shop
        children:
          - field.object: { name: Address, objectRef: Address }
",
    );
    assert_eq!(codes(&r), ["ERR_UNRESOLVED_OBJECT_REF"]);
    let m = &r.errors[0].message;
    assert!(
        m.contains("An object named \"Address\" exists in: common::Address."),
        "{m}"
    );
}

#[test]
fn a_parent_relative_references_value_still_suggests_the_object_in_another_package() {
    // ADR-0059 §2: `..::Address.id` from `acme::shop` names `acme::Address`; only
    // `common::Address` exists.
    let (_, r) = load(
        "metadata.root:
  children:
    - object.value: { name: Address, package: common, children: [ { field.string: { name: id } } ] }
    - object.entity:
        name: Order
        package: acme::shop
        children:
          - field.long: { name: id }
          - field.string: { name: addressId }
          - identity.primary: { name: pk, fields: [id] }
          - identity.reference: { name: address, fields: [addressId], references: \"..::Address.id\" }
",
    );
    assert_eq!(codes(&r), ["ERR_INVALID_REFERENCE"]);
    let m = &r.errors[0].message;
    assert!(
        m.contains("An object named \"Address\" exists in: common::Address."),
        "{m}"
    );
}

#[test]
fn a_parent_relative_references_value_resolves_its_owner() {
    let (_, r) = load(
        "metadata.root:
  children:
    - object.entity:
        name: Address
        package: acme
        children:
          - field.long: { name: id }
          - identity.primary: { name: pk, fields: [id] }
    - object.entity:
        name: Order
        package: acme::shop
        children:
          - field.long: { name: id }
          - field.long: { name: addressId }
          - identity.primary: { name: pk, fields: [id] }
          - identity.reference: { name: address, fields: [addressId], references: \"..::Address.id\" }
",
    );
    clean(&r);
    let reference = at(&r, &["Order", "address"]);
    assert_eq!(value_of(&r, reference, "references"), "acme::Address.id");
}

// ---- the registry manifest ------------------------------------------------------------

fn manifest_attr(manifest: &Value, type_name: &str, sub_type: &str, name: &str) -> Value {
    manifest["types"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["type"] == type_name && t["subType"] == sub_type)
        .unwrap()["attrs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["name"] == name)
        .unwrap()
        .clone()
}

#[test]
fn the_manifest_writes_ref_only_on_an_attribute_that_has_one_in_the_fixed_key_order() {
    let manifest = build_manifest(&registry());
    let resource = manifest_attr(&manifest, "permit", "rdb", "resource");
    let keys: Vec<&str> = resource
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        keys,
        [
            "name",
            "valueType",
            "isArray",
            "required",
            "ref",
            "description"
        ]
    );
    assert_eq!(
        resource["ref"].to_string(),
        r#"{"targetType":"resource","targetSubTypes":["rdb"],"sameSystem":true,"wrongSystemCode":"ERR_TEST_PERMIT_CROSSES_SYSTEM"}"#
    );
    assert_eq!(
        manifest_attr(&manifest, "deployment", "test", "anyRole")["ref"].to_string(),
        r#"{"targetType":"role","errorCode":"ERR_TEST_ROLE"}"#
    );
    assert_eq!(
        manifest_attr(&manifest, "app", "service", "reads")["ref"].to_string(),
        r#"{"targetType":"resource","fieldPath":true}"#
    );
}

#[test]
fn an_attribute_with_no_facet_writes_no_ref_key() {
    let manifest = emit_manifest(&core_only_registry());
    // One `"ref"` per facet in the core definitions, and none anywhere else.
    assert_eq!(manifest.matches("\"ref\"").count(), core_facets().len());
}

#[test]
fn every_code_is_in_the_shared_catalogue() {
    let raw = include_str!("../../data/ERROR-CODES.json");
    let doc: Value = serde_json::from_str(raw).unwrap();
    let codes = doc["codes"].as_object().unwrap();
    for code in [
        ERR_INVALID_RELATIONSHIP,
        ERR_INVALID_REFERENCE,
        ERR_UNRESOLVED_OBJECT_REF,
        ERR_REF_UNRESOLVED,
        ERR_REF_WRONG_KIND,
    ] {
        assert!(
            codes.contains_key(code),
            "{code} is not in ERROR-CODES.json"
        );
    }
}

// ---- a facet that lists several target types ------------------------------------------

#[test]
fn the_reader_keeps_a_listed_target_type_as_a_list() {
    let r = registry();
    let facet = facet_of(&r, "deployment", "test", "either").expect("a facet");
    assert_eq!(facet.target_types, ["role", "app"]);
}

#[test]
fn a_listed_target_type_resolves_to_either_type() {
    let (reg, r) = load(&model(
        "",
        "    - deployment.test: { name: d1, either: Ledger.clerk }\n    - deployment.test: { name: d2, either: Ledger.web }",
    ));
    clean(&r);
    let d1 = at(&r, &["d1"]);
    let d2 = at(&r, &["d2"]);
    assert_eq!(
        type_of(&r, bound_to(&reg, &r, d1, "either")).as_deref(),
        Some("role")
    );
    assert_eq!(
        type_of(&r, bound_to(&reg, &r, d2, "either")).as_deref(),
        Some("app")
    );
}

#[test]
fn a_listed_target_type_still_refuses_another_kind_and_nothing() {
    let (_, r) = load(&model(
        "",
        "    - deployment.test: { name: d1, either: Ledger.books }\n    - deployment.test: { name: d2, either: Ledger.nope }",
    ));
    assert_eq!(codes(&r), ["ERR_REF_WRONG_KIND", "ERR_REF_UNRESOLVED"]);
}

#[test]
fn a_listed_target_type_is_ambiguous_in_a_container() {
    // `Parcels.api` names both a role and an app.
    let (reg, r) = load(&model(
        "",
        "    - deployment.test: { name: d1, either: Parcels.api }",
    ));
    assert_eq!(codes(&r), ["ERR_REF_UNRESOLVED"]);
    let m = &r.errors[0].message;
    assert!(
        m.contains("ambiguous")
            && m.contains("role.service \"api\"")
            && m.contains("app.service \"api\""),
        "{m}"
    );
    let d1 = at(&r, &["d1"]);
    assert_eq!(bound_to(&reg, &r, d1, "either"), None);
}

#[test]
fn a_listed_target_type_is_ambiguous_at_the_top_level() {
    let (_, r) = load(&model(
        "",
        "    - app.service: { name: Dup }\n    - resource.rdb: { name: Dup }\n    - deployment.test: { name: d1, eitherTop: Dup }",
    ));
    assert_eq!(codes(&r), ["ERR_REF_UNRESOLVED"]);
    assert!(r.errors[0].message.contains("ambiguous"));
}

#[test]
fn the_manifest_writes_a_listed_target_type_sorted() {
    let manifest = build_manifest(&registry());
    assert_eq!(
        manifest_attr(&manifest, "deployment", "test", "either")["ref"].to_string(),
        r#"{"targetType":["app","role"]}"#
    );
}
