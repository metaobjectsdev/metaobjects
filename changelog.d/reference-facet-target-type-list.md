- **The reference facet's `targetType` may list several types, in every port, and
  `role.token @heldBy` names an organization or a system (ADR-0070, call 9).** A definition file
  may now write `"targetType": ["organization", "system"]`: a list of two or more distinct types,
  never `*`, where a value resolves to a node of any listed type and `targetSubTypes` still
  narrows whichever type it found. One type stays a plain string. When nodes of two listed types
  share the name at the step that finds the target (two children of one container, or one
  top-level key), the value is ambiguous and raises the facet's `errorCode`, else
  `ERR_REF_UNRESOLVED`; a value naming another kind of node keeps `ERR_REF_WRONG_KIND`. The
  TypeScript, C#, Java and Kotlin, Python and Rust readers, resolvers and registry manifests all
  take the list, and the manifest writes it sorted. `spec/metamodel-definitions.md` and
  `spec/metamodel-definition.schema.json` describe it. `role.token @heldBy` moves from
  `organization` to `[organization, system]`, so a token held by a system now loads. New
  conformance fixtures `ref-target-type-list-heldby`, `error-ref-wrong-kind-heldby` and
  `error-ref-ambiguous-heldby` pin the three cases. `metamodelVersion` stays `1.4`: 1.4 is not
  yet published.

  Upgrading: TypeScript code that reads `ReferenceFacet.targetType` now gets `string | readonly
  string[]`; `referenceTargetTypes(facet)` returns it as a list.
