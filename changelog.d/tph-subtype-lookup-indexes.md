- **migrate-ts, codegen-ts & cli (`meta migrate`, `meta gen`, `meta verify`): build `index.lookup`
  indexes declared on TPH subtypes on the shared table.** When subtypes share one table under a
  `@discriminator` base, `buildExpectedSchema` and the generated Drizzle table now share
  `tableLookupIndexesOf` to include `index.lookup` declarations from every folded subtype at any
  depth (including abstract intermediate levels) on the base table, building inherited indexes
  once and refusing colliding index names with `ERR_DUPLICATE_SQL_NAME`. Previously those indexes
  loaded without error but were silently omitted from migrations, generated Drizzle tables, and
  drift checks. `meta migrate` creates the missing index on Postgres and SQLite (including for
  databases migrated before this fix), `meta verify --db` detects it until applied, and
  `meta verify`'s missing-index advice now prints the working `index.lookup` edit on the subtype
  and goes silent once declared. `identity.secondary` and `@unique` declared on a subtype or abstract
  intermediate level are still not created in the database, and `meta verify` does not check them.
