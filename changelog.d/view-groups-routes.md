- **Generated server create and update routes honour `create`/`update` view groups and view
  validators across all six ports (ADR-0075).** When an entity declares (or inherits via `extends`)
  a `group.views` named `create` or `update`, generated write shapes and routes in TypeScript, C#,
  Java, Kotlin, Python and Rust accept only the distinct settable fields named by that group;
  declared fields outside the group are silently dropped (never `400 unknown_fields`), while
  undeclared keys keep `api.unknownFields`. An explicit `create` group on a concrete writable
  entity that omits a required caller-supplied field with no default or generated value is refused
  at codegen naming the entity, field and `create` group. Generated routes also run validators
  attached to the views resolved by `groupViews(object, "create")` and `groupViews(object, "update")`
  alongside field validators; validators on views in non-reserved groups remain form checks only.
  Models without groups or view validators emit byte-identical output. Gated across all six ports
  by the new `fixtures/api-contract-conformance/groups/` sub-corpus (5 scenarios).
