- **The Java loader reads and enforces the reference facet** (`ref` on a `type: "attr"` entry of
  a provider definition, `spec/metamodel-definitions.md`), matching the TypeScript and C#
  loaders; Kotlin runs on it. The spec reader validates the facet and carries it to the attr's
  `ChildRequirement.getRef()` (or `CommonAttributeDef.ref()`). The lookup is typed by the target.
  A dotted value resolves `System.child` and `pkg::System.child`, and a bare value is looked for
  in the referrer's own containers first. A value that names nothing (`ERR_REF_UNRESOLVED`), the
  wrong kind of node (`ERR_REF_WRONG_KIND`) or a node of another system (the facet's own code) is
  refused. A canonical value is the path the lookup walked; a value whose canonical spelling
  would not look up the same target is kept as written. The registry manifest writes `ref` only
  on an attribute that has one. No definition file uses the facet yet, so no registry, manifest
  or generated output changes. A provider's own code that is not an `ErrorCode` member now keeps
  its spelling in `MetaDataException.getProviderCode()` (`getCode()` stays `ERR_UNKNOWN`;
  `getCodeName()` gives either). A parent-relative `@references` value (`..::Address.id`) now
  resolves its owner instead of reading the `..` as one. As in TypeScript, an `@objectRef` or
  `@references` value whose `..::` climbs above the root package now raises
  `ERR_BAD_ATTR_VALUE` instead of the reference's own code, and an inherited one is checked in
  the package of the node that declares it, not the inheritor's. A dotted `extends` whose owner is a
  top-level node other than an object (`acme::Parcels.base`) now resolves, as it does in
  TypeScript and C#.

  Upgrading: Java `ReferenceDescriptor` is now `(attr, facet)`. A provider that attaches
  references to its type definition in code builds
  `new ReferenceDescriptor(attr, new ReferenceFacet(...))`, or
  `ReferenceFacet.of(targetType, errorCode)`. `targetType` and `errorCode` move onto
  `ReferenceFacet` (where `errorCode` is optional), `targetSubType` becomes the list
  `ReferenceFacet.targetSubTypes()`, and `dottedFieldPath` becomes `ReferenceFacet.fieldPath()`.
  Java `SymbolTable` no longer has its public no-argument constructor (`SymbolTable`), which
  built an empty table; build one from a loaded root with `SymbolTable.build(root)`.
