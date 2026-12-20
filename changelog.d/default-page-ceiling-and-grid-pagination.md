- **Default page ceiling of 1000 across all six ports, OpenAPI `maximum`, and server-paged grids.**
  A generated entity or projection list route in a project that sets no `api.pagination` now
  enforces a default maximum of 1000 rows (alongside the existing default page size of 50) in
  TypeScript (`@metaobjectsdev/runtime-ts` Fastify, Hono, ObjectManager and service mounts), C#,
  Java, Kotlin, Python and Rust (`DEFAULT_MAX_PAGE_LIMIT = 1000` / `DEFAULT_MAX_LIMIT = 1000`):
  an explicit `?limit=` above 1000 answers `400 { "error": "limit_too_large", "maxLimit": 1000 }`,
  reusing the existing `api.pagination` refusal path, and negative limits are refused with
  `400 pagination.invalid_value` in every port. The OpenAPI document now always writes `maximum`
  and the `limit_too_large` description on every non-report list `limit` parameter (1000 by
  default, or `api.pagination.maxLimit` when configured). The retired `unbounded-list-pages`
  advisory is removed from Python (`metaobjects verify`) and Maven (`mvn metaobjects:verify`),
  matching TypeScript and C#. On the UI tier: generated TanStack and Angular grids and
  `@metaobjectsdev/runtime-web`'s `buildGrid()` clamp their page size to the server ceiling;
  `@metaobjectsdev/tanstack`'s `<EntityGrid>` displays the total row count beside its pager;
  `@metaobjectsdev/angular`'s `<mo-entity-grid>` adds server-driven page controls (`pageIndex`,
  `pageSize`, `pageChange`, Prev/Next and total count), `codegen-ts-angular`'s generated services
  add `listPage()` (`withCount=1`) and generated `<Entity>GridComponent` loads pages from the
  server by default; and `examples/dynamic-grid` enforces the 50/1000 defaults when `api.pagination`
  is absent. Pinned across all six ports by the new `api-contract-conformance` core scenario
  `list-limit-over-default-max`. Generated-output change — regenerate to pick it up; three-way
  merge preserves hand edits. No metadata vocabulary changes.
