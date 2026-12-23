//! ADR-0062: an attribute folded in from `<type>.base` is the base owner's; one a
//! provider declares itself under the same name is a claim, and is refused — with or
//! without `extendsBase`, as TypeScript and C# refuse it.

use metaobjects::errors::ERR_PROVIDER_ATTR_SHADOW;
use metaobjects::providers::apply_provider_definition;
use metaobjects::registry::{AttrSchema, TypeDefinition, TypeRegistry};
use serde_json::json;

fn with_base() -> TypeRegistry {
    let mut r = TypeRegistry::new();
    r.run_as_provider("core", |r| {
        let mut base = TypeDefinition::new("object", "base", "base");
        base.attributes
            .push(AttrSchema::simple("discriminator", Some("string"), "d"));
        r.register(base).expect("base registers");
    });
    r
}

fn subtype(folded: bool, description: &str) -> TypeDefinition {
    let mut def = TypeDefinition::new("object", "foo", "foo");
    def.attributes.push(AttrSchema::simple(
        "discriminator",
        Some("string"),
        description,
    ));
    if folded {
        def.folded_base_attrs.insert("discriminator".to_string());
    }
    def
}

#[test]
fn a_folded_base_attribute_is_not_a_claim() {
    let mut r = with_base();
    r.run_as_provider("pack", |r| r.register(subtype(true, "d")))
        .expect("a folded attribute is the base owner's");
}

#[test]
fn a_redeclared_base_attribute_is_refused() {
    let mut r = with_base();
    let err = r
        .run_as_provider("pack", |r| r.register(subtype(false, "d")))
        .expect_err("a second provider may not claim the base attribute");
    assert_eq!(err.code, ERR_PROVIDER_ATTR_SHADOW, "{err:?}");
}

#[test]
fn a_folded_mark_on_an_attribute_that_differs_from_the_base_is_still_a_claim() {
    let mut r = with_base();
    let err = r
        .run_as_provider("pack", |r| {
            r.register(subtype(true, "a different attribute"))
        })
        .expect_err("only the base's own attribute, unchanged, is exempt");
    assert_eq!(err.code, ERR_PROVIDER_ATTR_SHADOW, "{err:?}");
}

fn pack_definition(redeclare: bool) -> serde_json::Value {
    let mut children = vec![json!({
        "type": "attr", "subType": "string", "name": "flavour", "min": 0, "max": 1,
        "description": "The pack's own attribute."
    })];
    if redeclare {
        children.push(json!({
            "type": "attr", "subType": "string", "name": "discriminator", "min": 0, "max": 1,
            "description": "d"
        }));
    }
    json!({
        "provider": "pack",
        "types": [{
            "type": "object", "subType": "foo", "extendsBase": true,
            "description": "A pack subtype that folds in object.base.",
            "children": children
        }]
    })
}

#[test]
fn extends_base_folds_the_base_attribute_without_claiming_it() {
    let mut r = with_base();
    let def = pack_definition(false);
    r.run_as_provider("pack", |r| apply_provider_definition(r, &def))
        .expect("an extendsBase subtype may fold in the base attributes");
    let foo = r.find("object", "foo").expect("object.foo registers");
    assert!(foo.attributes.iter().any(|a| a.name == "discriminator"));
    assert!(foo.folded_base_attrs.contains("discriminator"));
}

#[test]
fn extends_base_with_a_redeclared_base_attribute_is_refused() {
    let mut r = with_base();
    let def = pack_definition(true);
    let err = r
        .run_as_provider("pack", |r| apply_provider_definition(r, &def))
        .expect_err("extendsBase does not license a redeclaration of a base attribute");
    assert_eq!(err.code, ERR_PROVIDER_ATTR_SHADOW, "{err:?}");
    assert!(
        r.find("object", "foo").is_none(),
        "a refused registration leaves no trace"
    );
}
