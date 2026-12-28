- **Cross-port list contract (1.4.0): multi-sort, `withMore`, keyset cursor (`withNext`/`after`),
  entity/projection CSV export, and six-port list-query parity.** Java, Kotlin and Python now pass
  the 1.3 list-query contract (`?search`, `filter[or]`/`filter[and]`, nesting cap, bare-field and
  leading-`%` refusals, filter-value format checks, and pinned bad-request/constraint envelopes),
  and all six ports (TypeScript, C#, Java, Kotlin, Python and Rust) now pass the extended
  `fixtures/list-query-conformance/` (112 cases) and `fixtures/api-contract-conformance/list-query/`
  (28 scenarios, plus 14 in `projection/`) against real databases:
  - **Multi-key sort (`sort=a:asc,b:desc`):** up to 3 keys (`400 sort.too_many_keys` on a fourth;
    `400 invalid_sort` on a repeated field), with nulls sorting as larger and the object's primary
    identity appended last, ascending. A single sort
    key keeps the same primary order as before; adding the primary identity only settles ties
    deterministically so pages never overlap.
  - **`withMore=1`:** reads `limit + 1` rows and returns `{ rows, more }` without a `COUNT(*)`,
    combining additively with `withCount` and `withNext` in `{ rows, total?, more?, next? }`.
  - **Keyset cursor (`withNext=1`, `after=<marker>`):** returns `{ rows, next }` (`next: null` on
    the last page) using an opaque marker built from the effective sort keys and identity (nulls
    included), refusing `after`+`offset` (`pagination.after_with_offset`), broken or wrong-sort
    markers (`pagination.invalid_value`), `limit=0` with `withNext`/`after`, and keyless lists
    (`pagination.no_identity`).
  - **Entity and projection CSV export (`?format=csv`):** exports filtered and sorted rows using
    `layout.dataGrid @columns` when present else all declared fields (never credentials), reusing
    `report-export`'s RFC 4180 writer, formula-injection guard, `maxRows` cap and refusals
    (`invalid_format`, `export_with_count`, `export_with_paging`, `export_too_large`). Rust's
    generated list routes include the CSV writer directly.
  - **Breaking for Java, Kotlin, and Python list callers:** adopting the 1.3 list-query contract
    means bare field query parameters (`?status=active`, previously ignored) now answer
    `400 filter.bare_field` (send `?filter[status]=active` instead), and `like` patterns starting
    with `%` (unless `@leadingWildcard: true` is declared) now answer
    `400 filter.leading_wildcard_disallowed` (use `?search=` or remove the leading `%`).
  - The TypeScript web client (`@metaobjectsdev/runtime-web`, `@metaobjectsdev/tanstack`, and
    generated client hooks) exposes `sort` (single or multi-key), `withMore`, `withNext`, `after`,
    `ListPageResponse`, and the `format` parameter in the filter query builder, and the generated
    TypeScript `<Entity>Filter` type also gained `search` and `withCount` alongside those options,
    with `format` accepting `"csv" | "json" | "xml"`. Generated-output change — regenerate to pick
    it up; three-way merge preserves hand edits.

  Upgrading: in `MetaObjects.Codegen.Generators.RoutesGenerator` (C#), the removed protected
  helpers `NullsLargestSort` and `WriteListPage` are replaced by `WriteListQuery` and
  `WriteListPageAndAnswer` (with `EfCoreFilterDispatch.ApplySort` / `ListMarker.PageBody`), and
  the unused `SortFields` and `DecimalSortFields` properties on `StandardRoutesPlan` and
  `TphRoutesPlan` are removed (`SortFieldNodes` holds the sortable fields). Regenerate C# routes
  to pick up `ListQueryParser.Parse(..., servesExport: true)` and `ListMarker.PageBody`. On the
  JVM, `SpringControllerGenerator` (Java) replaces the removed protected helpers `PARAM_SORT`,
  `filterAllowlistArgs`, `writeFilterParse`, `writeParseSortHelper`, `writeSortParse`, and
  `writeTphListHead` with the shared `ListQuery` parser emitted alongside each controller, and
  `KotlinSpringControllerGenerator` (Kotlin) drops the removed `emitTypedCoercer` helper and its
  empty synthetic file-facade class `KotlinSpringControllerGeneratorKt` now that typed filter
  coercion and multi-key sorting live in the emitted `ListQuery` runtime. Regenerate Java and Kotlin
  controllers to pick up the shared `ListQuery` parser.
