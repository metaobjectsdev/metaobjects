- **migrate-ts & cli (`meta migrate`, `meta verify`): build `index.lookup` indexes declared on
  TPH subtypes on the shared table.** When subtypes share one table under a `@discriminator` base,
  `buildExpectedSchema` now includes `index.lookup` declarations from every folded subtype at any
  depth (including abstract intermediate levels) on the base table, building inherited indexes
  once and refusing colliding index names with `ERR_DUPLICATE_SQL_NAME`. Previously those indexes
  loaded without error but were silently omitted from migrations and drift checks. `meta migrate`
  creates the missing index on Postgres and SQLite (including for databases migrated before this
  fix), `meta verify --db` detects it until applied, and `meta verify`'s missing-index advice now
  prints the working `index.lookup` edit on the subtype and goes silent once declared.
