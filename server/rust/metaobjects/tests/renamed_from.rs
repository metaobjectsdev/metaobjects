//! `@renamedFrom` (ADR-0076) with a project's own provider: a marked attribute becomes a
//! legal key, an unmarked one is refused with the legal key list. The shared load checks
//! are the `*renamed-from-*` fixtures in `fixtures/conformance`.

use metaobjects::errors::MetaError;
use metaobjects::loader::Loader;
use metaobjects::providers::{Provider, apply_provider_definition, registry_with};
use metaobjects::registry::TypeRegistry;
use metaobjects::{NameFacet, former_name_hints, old_names_of};
use serde_json::{Value, json};

fn topic_definition(names: Option<Value>) -> Value {
    let mut attr = json!({
        "type": "attr", "subType": "string", "name": "topic", "min": 1, "max": 1,
        "description": "The topic's name."
    });
    if let Some(names) = names {
        attr["names"] = names;
    }
    json!({
        "provider": "acme-topics",
        "types": [{ "type": "source", "subType": "topic", "description": "A topic.", "children": [attr] }]
    })
}

fn marked(r: &mut TypeRegistry) -> Result<(), MetaError> {
    apply_provider_definition(r, &topic_definition(Some(json!({ "form": "topic" }))))
}

fn unmarked(r: &mut TypeRegistry) -> Result<(), MetaError> {
    apply_provider_definition(r, &topic_definition(None))
}

fn registry(register: fn(&mut TypeRegistry) -> Result<(), MetaError>) -> TypeRegistry {
    let own = Provider::new("acme-topics", &["metaobjects-core-types"], "", register);
    let mut registry = registry_with(&[own]).expect("composes");
    registry.seal();
    registry
}

const MODEL: &str = r#"{ "metadata.root": { "package": "acme::crm", "children": [
  { "object.entity": { "name": "Order", "children": [
    { "source.topic": { "@topic": "orders", "@renamedFrom": { "topic": "purchases" } } }
  ] } }
] } }"#;

fn load(registry: &TypeRegistry) -> metaobjects::LoadResult {
    Loader::new(registry)
        .strict(true)
        .load_sources(&[("meta.crm.json".into(), MODEL.into())])
}

#[test]
fn a_marked_attribute_of_a_projects_own_provider_is_a_legal_key() {
    let registry = registry(marked);
    let attr = registry
        .find("source", "topic")
        .and_then(|d| d.attr("topic"));
    assert_eq!(
        attr.and_then(|a| a.names.clone()),
        Some(NameFacet {
            form: "topic".to_string()
        })
    );
    let result = load(&registry);
    assert!(result.errors.is_empty(), "{:?}", result.errors);
    let tree = &result.tree;
    let object = tree.own_children(result.root)[0];
    let source = tree.own_children(object)[0];
    assert_eq!(old_names_of(tree, source, "topic"), [["purchases"]]);
}

#[test]
fn an_unmarked_attribute_is_refused_with_the_legal_key_list() {
    let result = load(&registry(unmarked));
    let got: Vec<(&str, &str)> = result
        .errors
        .iter()
        .map(|e| (e.code, e.message.as_str()))
        .collect();
    assert_eq!(
        got,
        [(
            "ERR_BAD_ATTR_VALUE",
            "source.topic of 'acme::crm::Order' attribute '@renamedFrom' has the key 'topic', which is not a name of this item. Legal keys: none."
        )]
    );
}

#[test]
fn the_definition_reader_refuses_a_name_facet_the_format_does_not_allow() {
    for (names, why) in [
        (json!({}), "form must be labels joined by dots"),
        (json!({ "form": "schema..table" }), "form must be labels"),
        (
            json!({ "form": "topic", "other": true }),
            "unknown key \"other\"",
        ),
        (json!("topic"), "names must be an object"),
    ] {
        let mut registry = registry_with(&[]).expect("composes");
        let error = apply_provider_definition(&mut registry, &topic_definition(Some(names)))
            .expect_err("refused");
        assert!(error.message.contains(why), "{}", error.message);
    }
}

// ---- what an old name is called now, for any error that quotes one ----------------

const CRM: &str = r#"{ "metadata.root": { "package": "acme::crm", "children": [
  { "object.value": { "name": "Client", "@renamedFrom": { "name": "acme::crm::Customer" }, "children": [
    { "field.string": { "name": "workEmail", "@renamedFrom": { "name": "acme::crm::Client.email" } } },
    { "field.string": { "name": "phone" } }
  ] } },
  { "object.value": { "name": "Lead", "extends": "Client", "children": [ { "field.int": { "name": "score" } } ] } },
  { "object.value": { "name": "Order", "children": [ { "field.int": { "name": "total" } } ] } }
] } }"#;

fn hints(files: &[&str], message: &str) -> String {
    let mut registry = registry_with(&[]).expect("composes");
    registry.seal();
    let sources: Vec<(String, String)> = files
        .iter()
        .enumerate()
        .map(|(i, f)| (format!("meta.{i}.json"), f.to_string()))
        .collect();
    let result = Loader::new(&registry).load_sources(&sources);
    assert!(result.errors.is_empty(), "{:?}", result.errors);
    former_name_hints(&result.tree, result.root).hint(message)
}

#[test]
fn a_quoted_former_name_gets_the_name_it_has_now() {
    let object = " 'Customer' is an old name: it was renamed to 'acme::crm::Client'.";
    let email = " 'email' is an old name: it was renamed to 'acme::crm::Client.workEmail'.";
    for (message, expected) in [
        (r#""Customer" does not resolve."#, object.to_string()),
        ("'..::crm::Customer' does not resolve.", object.to_string()),
        (
            r#""Customer.phone" does not resolve."#,
            " 'Customer.phone' is an old name: it was renamed to 'acme::crm::Client.phone'."
                .to_string(),
        ),
        (
            r#""Client.email.size" does not resolve."#,
            " 'Client.email' is an old name: it was renamed to 'acme::crm::Client.workEmail'."
                .to_string(),
        ),
        (r#""Client" has no field "email""#, format!(".{email}")),
        (
            r#""Lead" has no field "email"."#,
            " 'email' is an old name: it was renamed to 'acme::crm::Lead.workEmail'.".to_string(),
        ),
        (r#""Order" has no field "email"."#, String::new()),
        (r#""Client" has no field "fax"."#, String::new()),
        ("Client has no email.", String::new()),
        (
            "'@renamedFrom' key 'name' names 'acme::crm::Client.email'.",
            String::new(),
        ),
    ] {
        assert_eq!(hints(&[CRM], message), expected, "{message}");
    }
}

#[test]
fn a_name_that_is_in_use_gets_no_hint() {
    const SHOP: &str = r#"{ "metadata.root": { "package": "acme::shop", "children": [
      { "object.value": { "name": "Customer", "children": [ { "field.string": { "name": "nick" } } ] } }
    ] } }"#;
    assert_eq!(hints(&[CRM, SHOP], r#""Customer" is an object.value."#), "");
    let hint = hints(&[CRM, SHOP], r#""acme::crm::Customer" does not resolve."#);
    assert!(hint.contains("'acme::crm::Client'"), "{hint}");
}

#[test]
fn a_model_with_no_renames_gets_no_hint() {
    const PLAIN: &str = r#"{ "metadata.root": { "package": "acme", "children": [
      { "object.value": { "name": "A", "children": [ { "field.string": { "name": "b" } } ] } }
    ] } }"#;
    assert_eq!(hints(&[PLAIN], r#""A" has no field "c"."#), "");
}
