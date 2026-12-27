- **cross-port REST: opt-in declared-only sort across all ports and six-language request-key filters.**
  Java (`SpringControllerGenerator` `<listSort>declared</listSort>`), Kotlin
  (`KotlinSpringControllerGenerator` `<listSort>declared</listSort>`) and Python
  (`routes` `options: { sort: declared }` / `router_generator(sort="declared")`) join C#
  (`RoutesSort.Declared`) in running the shared `fixtures/api-contract-conformance/declared-sort/`
  scenarios over HTTP, with entity, TPH, projection and report coverage documented in
  `docs/features/keeping-lists-small.md`. Defaults remain unchanged until 2.0 (TypeScript and Rust
  already sort declared fields only as shipped). In addition, C#, Java, Kotlin, Python and Rust now
  match TypeScript's request-key filter rule: on an `object.entity`, an unmarked single-field
  primary key and any reference field that another entity's to-many relationship points back through
  accept `eq` and `in` only (never credentials, never ordinary unmarked references, and without
  widening `?sort=` or `?search=`). Each single-table (TPH) route answers for its own entity, so a
  base route refuses a key that only a relationship to a subtype justifies. Pinned across all six ports by the new
  `fixtures/api-contract-conformance/request-key-filters/` sub-corpus. Generated-output change —
  regenerate to pick it up; three-way merge preserves hand edits.

  Upgrading: `id` (the single-field primary key of any `object.entity`) is now filterable (`eq` and
  `in`) on every entity with a single key — including entities where no field was marked
  `@filterable`. Regenerate routes, filter allowlists, client filter types, and OpenAPI docs to pick
  up the added primary-key filter.
