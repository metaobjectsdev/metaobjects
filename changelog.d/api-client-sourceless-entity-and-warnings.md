- **codegen-ts: `api-client` and `contract-types` emit for sourceless entities and warn on skipped
  operations.** An operation whose target or `@outputRef` is a concrete `object.entity` with a
  single-field primary key and no `source.rdb` now gets its contract module (`<Entity>.contract.ts`,
  with its primary key fields required on the answer interface),
  its operation output type in `operations.contract.ts`, and its client method in `<Api>Client.ts`.
  When an operation still cannot get a client method or contract output type (such as a composite
  primary key, no primary identity, or an abstract entity), `api-client` and `contract-types` now
  emit a warning naming the API, operation, target or output, and reason instead of skipping it
  silently. Generated-output change — regenerate to pick it up; three-way merge preserves hand
  edits.
