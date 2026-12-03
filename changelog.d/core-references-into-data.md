- **Core's four references are declared in data in every port.** `relationship.* @objectRef`,
  `identity.reference @references` and `field.object` / `field.map @objectRef` now carry the
  reference facet (`ref`) in `spec/metamodel/relationship.json`, `identity.json` and `field.json`,
  and every port (TypeScript, C#, Java and Kotlin, Python, Rust) reads them from there instead of
  declaring them in its own code. Each keeps its error code (`ERR_INVALID_RELATIONSHIP`,
  `ERR_INVALID_REFERENCE`, `ERR_UNRESOLVED_OBJECT_REF`), so a model loads, and fails, exactly as
  before. The registry manifest (`fixtures/registry-conformance/expected-registry.json`) now writes
  `ref` on those seven attributes; `metamodelVersion` does not move.
