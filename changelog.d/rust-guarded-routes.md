- **Rust: guarded CRUD routes (`api.guard`), the 401 rule, `init` default and `verify` advisory.**
  `metaobjects` now parses and validates `api.guard: "required" | "open"` in
  `.metaobjects/config.json`. Under `api.guard: "required"`, `rules-names` emits a `<pkg>_rules`
  crate with derived CRUD `Permission` variants (`<package>.<Entity>.<verb>` for entities,
  projections, reports and TPH subtypes, plus `<targetPackage>.<TargetEntity>.list` for M:N
  traversals, exempt from `rules.permissions.names: require`), `service` requires `<Stem>Policy`
  at compile time and checks the permission on every derived CRUD method with no row passed, and
  `service-routes` passes the resolved actor into every guarded route handler. Across every
  permission point (derived CRUD, derived transition commands and declared operations), a refusal
  with no actor now answers `401 {"error": "unauthenticated"}` (`ServiceError::Unauthenticated`,
  `ErrorCode::Unauthenticated`) and a refusal with an actor answers `403 {"error": "forbidden"}`.
  `cargo meta init` writes `"api": { "guard": "required" }` for new projects, and `cargo meta
  verify` emits the non-failing advisory `WARN_ROUTES_UNGUARDED` when `service-routes` is wired
  and `api.guard` is absent (`"open"` is silent). The Rust API-contract runner now runs all 12
  scenarios of `fixtures/api-contract-conformance/guarded/`.
