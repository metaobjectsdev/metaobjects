- **The C# loader reads and enforces the reference facet** (`ref` on a `type: "attr"` entry of a
  provider definition, `spec/metamodel-definitions.md`), matching the TypeScript loader: the spec
  reader validates the facet and carries it to `AttrSchema.Ref`, the lookup is typed by the target,
  a dotted value resolves `System.child` and `pkg::System.child`, a bare value is looked for in the
  referrer's own containers first, and a value that names nothing (`ERR_REF_UNRESOLVED`), the wrong
  kind of node (`ERR_REF_WRONG_KIND`) or a node of another system (the facet's own code) is
  refused. A canonical value is the path the lookup walked, and a value whose canonical spelling
  would not look up the same target is kept as written. The registry manifest writes `ref` only on
  an attribute that has one. A provider's own code that is not an `ErrorCode` member now keeps its
  spelling in `MetaError.ProviderCode` (`Code` stays `ERR_UNKNOWN`; `CodeName` gives either). A
  parent-relative `@references` value (`..::Address.id`) now resolves its owner instead of reading
  the `..` as one.

  Upgrading: C# `ReferenceDescriptor` is now `(Attr, Facet)`. A provider that sets
  `TypeDefinition.References` in code builds `new ReferenceDescriptor(attr, new ReferenceFacet(...))`.
  `TargetType` (now the list `TargetTypes`, since a facet may name several types; a constructor taking one type name remains) and `ErrorCode` move onto `ReferenceFacet` (where `ErrorCode` is optional),
  `TargetSubType` becomes the list `ReferenceFacet.TargetSubTypes`, and `DottedFieldPath` becomes
  `ReferenceFacet.FieldPath`.
