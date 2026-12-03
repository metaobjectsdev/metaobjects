- **The Rust loader reads and enforces the reference facet** (`ref` on a `type: "attr"` entry of
  a provider definition, `spec/metamodel-definitions.md`), matching the TypeScript, C# and Java
  loaders. The spec reader in `providers.rs` validates the facet (refusing a bad facet, or one on
  a structural child) and carries it to `AttrSchema::reference`. The registered walk enforces it
  through a kind-typed symbol table: a dotted value resolves `System.child` and
  `pkg::System.child`, a bare value is looked for in the referrer's own containers first, and a
  value that names nothing (`ERR_REF_UNRESOLVED`), the wrong kind of node (`ERR_REF_WRONG_KIND`)
  or a node of another system (the facet's own code) is refused, with `sameSystem` judged on the
  path the lookup walked. The reference pass writes a canonical value as that walked path, and
  keeps a value as written when its canonical spelling would not look up the same target. The
  registry manifest writes `ref` only on an attribute that has one. No definition file uses the
  facet yet, so no registry, manifest or generated output changes. A provider's own code that is
  not in the shared catalogue keeps its spelling in `MetaError::provider_code` (`code` stays
  `ERR_UNKNOWN`; `MetaError::code_name()` gives either, and the error prints under it). A
  parent-relative `@references` value (`..::Address.id`) now resolves its owner instead of
  reading the `..` as one. A root-level node and a same-named node in a package, declared in one
  document, are now two nodes rather than one merged node, as in every other port and the
  loader's cross-file merge; this closes the last ledgered `yaml-conformance` fixture
  (`yaml-ref-root-escape`), so Rust passes 19 of 19.

  Upgrading: Rust `ReferenceDescriptor` is now `{ attr, facet }`. A provider that sets
  `TypeDefinition::references` in code builds `ReferenceDescriptor { attr, facet: ReferenceFacet { .. } }`,
  or `ReferenceFacet::of(target_type, error_code)`. `target_type` and `error_code` move onto
  `ReferenceFacet` (where `error_code` is optional), and `dotted_field_path` becomes
  `ReferenceFacet::field_path`. `AttrSchema` gains the field `reference` and `MetaError` the field
  `provider_code`, so code that builds either with a struct literal sets them (`None`).
