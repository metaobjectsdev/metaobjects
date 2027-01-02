- **conformance, rust, docs: shared single-table secret-field list checks across all six ports
  and Rust `secret-fields/tph` coverage.** Rust now runs `fixtures/api-contract-conformance/secret-fields/tph/`
  against its generated `service-routes` transport (closing the Rust gap on `credential-exclusion`;
  the generated Rust server already hid and refused the sibling credential). The shared
  `api-contract-conformance` assertion vocabulary extends `absent` to arrays and adds `rowsAbsent`
  on envelopes across all six language runners so every port now proves that a subtype credential
  is absent from the base list, paged envelope, subtype lists, and subtype write echoes. Documented
  how flat `routesFileHono()` serves `@discriminator` hierarchies vs `serviceRoutesHonoFile()` in
  `docs/ports/typescript.md`, with like-for-like Hono/Fastify parity tests. Generated code is
  unchanged.
