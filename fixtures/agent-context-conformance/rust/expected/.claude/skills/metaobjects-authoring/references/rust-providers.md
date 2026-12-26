# Your own vocabulary in Rust — a provider

> Part of the `metaobjects-authoring` skill, "Your own vocabulary". Read it when the project
> needs a subtype or an attribute the core does not ship, and `cargo meta` loads the metadata.
> Shape the vocabulary first: `semantic-modelling.md`.

A provider is a `metaobjects::providers::Provider`: an id, the provider ids it depends on, a
description and a `register` function that declares the words. Rust is compiled, so it lives in
the crate the project owns, `codegen/`. Write that crate once:

```bash
cargo meta eject --provider    # writes codegen/providers.rs, with an empty provider
```

Then fill in the definition. This one registers `layout.picker` and adds `@searchable` and
`@valueLabels` to `field.string`:

```rust
// codegen/providers.rs
use metaobjects::errors::MetaError;
use metaobjects::providers::Provider;
use metaobjects::registry::{AttrSchema, ChildRule, TypeDefinition, TypeRegistry};

/// Every provider this project adds.
pub fn providers() -> Vec<Provider> {
    vec![Provider::new(
        "acme-vocabulary",
        &["metaobjects-core-types"],
        "Acme's own types and attributes.",
        register,
    )]
}

fn register(registry: &mut TypeRegistry) -> Result<(), MetaError> {
    // A new subtype, with its own attribute (an own attribute may be required).
    let mut picker = TypeDefinition::new("layout", "picker", "A picker.");
    picker.attributes = vec![AttrSchema::simple("displayField", Some("string"), "The field a row shows.")];
    picker.child_rules = vec![ChildRule::wildcard("attr")];
    registry.register(picker)?;
    // Attributes on a type another provider owns: always optional.
    let searchable = AttrSchema::simple("searchable", Some("boolean"), "A list can be searched on it.");
    let mut labels = AttrSchema::simple("valueLabels", Some("string"), "One label per value.");
    labels.is_array = Some(true);
    registry.extend("field", "string", vec![searchable, labels], Vec::new())
}
```

There is nothing else to wire: while `codegen/` exists, `cargo meta gen` and `cargo meta
verify` build and run it, and every load in both composes the built-in providers plus these.
Editing the file regenerates. In a crate that already owns a generator, `eject --provider`
leaves `codegen/main.rs` alone and prints the two lines to change. Code that loads a model
itself passes `metaobjects::providers::registry_with(&providers())?` to `Loader::new`.

The file the command writes uses the other form, `apply_provider_definition` with the same JSON
definition the built-in providers have. Its header shows a **checked link** in that form: an
attribute with `"ref": { "targetType": "constant" }`. A value that names nothing is then refused
at load with `ERR_REF_UNRESOLVED`, one that names another kind of node with `ERR_REF_WRONG_KIND`.

The metadata uses it like core vocabulary:

<!-- meta-example: external-provider -->
```json
{ "field.string": { "name": "name", "@searchable": true } }
{ "layout.picker": { "name": "contactPicker", "@displayField": "name" } }
```

Without the provider the same file fails `cargo meta verify` with `ERR_UNKNOWN_SUBTYPE` on
`layout.picker` and `ERR_UNKNOWN_ATTR` on `@searchable`. If another port's tools load this
metadata too, that port needs its own copy of the provider (the same vocabulary). Each port's
`verify` loads strict, so a clean run there proves that port's copy is complete.
Full contract: `docs/features/extending-with-providers.md`.
