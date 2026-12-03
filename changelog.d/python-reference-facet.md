- **The Python loader reads and enforces the reference facet** (`ref` on a `type: "attr"` entry
  of a provider definition, `spec/metamodel-definitions.md`), matching the TypeScript and C#
  loaders: the spec reader validates the facet and carries it to `AttrSchema.ref`, the lookup is
  typed by the target, a dotted value resolves `System.child` and `pkg::System.child`, a bare
  value is looked for in the referrer's own containers first, and a value that names nothing
  (`ERR_REF_UNRESOLVED`), the wrong kind of node (`ERR_REF_WRONG_KIND`) or a node of another
  system (the facet's own code) is refused. A canonical value is the path the lookup walked, and
  a value whose canonical spelling would not look up the same target is kept as written. The
  registry manifest writes `ref` only on an attribute that has one. No definition file uses the
  facet yet, so no registry, manifest or generated output changes. A provider's own code that is
  not an `ErrorCode` member now keeps its spelling in `MetaError.provider_code` (`code` stays
  `ERR_UNKNOWN`; `code_name` gives either), and the CLI and `build_shared_model` report that
  spelling.

  Upgrading: Python `ReferenceDescriptor` is now `(attr, facet)`. A provider that sets
  `TypeDefinition.references` in code builds `ReferenceDescriptor(attr, ReferenceFacet(...))`.
  `target_type` and `error_code` move onto `ReferenceFacet` (where `error_code` is optional),
  `target_sub_type` becomes the tuple `ReferenceFacet.target_sub_types`, and `dotted_field_path`
  becomes `ReferenceFacet.field_path`.
  `SymbolTable` moved out of `metaobjects.loader.registered_validation` into
  `metaobjects.loader.symbol_table`; import it from there.
