- **Spec: ADR-0070 records the 1.4.0 design for systems, estates and APIs, and the provider
  definition format gains a reference facet.** ADR-0070 records the seventeen accepted calls
  (one `system.software` kind with an owner, organizations, locations, `environment.stage`,
  deployment and provision nodes with no platform, product or size, grants that stay inside
  their system, the eventing and batch API vocabulary, and core versus pack placement), and
  GOVERNANCE.md records the exception for promoting the systems vocabulary into core.
  `spec/metamodel-definitions.md` specifies the `ref` facet a reference attribute carries
  (`targetType`, `targetSubTypes`, `fieldPath`, `sameSystem`, `errorCode`, `wrongSystemCode`)
  and the kind-typed `Parent.child` lookup, and `spec/metamodel-definition.schema.json` is the
  format's JSON Schema, which every core definition file validates against unchanged.
  Specification only: no port reads the facet yet, and `metamodelVersion` does not move.
