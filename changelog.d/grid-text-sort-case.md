- **Configurable text sort case (`@textSortCase`) on `layout.dataGrid` across all six ports (ADR-0068 Amendment 2).**
  `layout.dataGrid` now admits `@textSortCase` with closed values `"insensitive"` (`apple, Apricot, banana, Banana`)
  and `"sensitive"` (`Apricot, Banana, apple, banana`), registered in `spec/metamodel/ui.json`, every port's embedded
  metamodel, `fixtures/registry-conformance/expected-registry.json`, and the generated metamodel docs under
  `metamodelVersion` `1.4`. List routes in TypeScript, C#, Java, Kotlin, Python, and Rust accept the optional third
  segment `sort=<field>:asc|desc:insensitive|sensitive` only for scalar text columns (`field.string` excluding
  `uuid`/`jsonb`, `field.uri`, and string-backed `field.enum`) when a `layout.dataGrid` on that entity declares the
  requested mode, answering `400 invalid_sort` otherwise. Both orders are independent of database collation across
  PostgreSQL (`COLLATE "C"`), SQLite (`COLLATE BINARY`), and MySQL (`COLLATE utf8mb4_bin`). `insensitive` ignores the case
  of A to Z, and other letters follow by code point. Multi-key sorts and
  `withNext`/`after` keyset cursors comparing on the same expression and encoding the mode into the cursor signature. TypeScript's `meta verify` `unindexed-query-field`
  advisory names the exact `index.lookup @expr` to declare, `migrate-ts` introspects Postgres non-default index
  collations with zero drift, and the generated TypeScript TanStack grid hook sends the mode for text columns only.
  Shared parse cases extend `fixtures/list-query-conformance/` (125 cases) and shared HTTP contract scenarios live in
  `fixtures/api-contract-conformance/text-sort-case/`. Projects that do not declare `@textSortCase` receive
  byte-for-byte unchanged generated output. Whole generated React forms also now release their save lock when a
  validator or `words` callback throws, replace the saved baseline from built-in fetcher full-record answers (clearing
  omitted entity fields to `null` while keeping extra `defaultValues` keys and merging custom `onSubmit` answers), and
  preserve fields typed back to their previous baseline while a save is in flight.
