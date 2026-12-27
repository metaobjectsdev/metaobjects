- **migrate-ts & cli (`meta migrate`, `meta verify`): enforce `identity.secondary` and `@unique`
  declared on TPH subtypes with discriminator-filtered unique indexes, and pre-check existing
  duplicates before creating any unique index.** When subtypes share a table under a `@discriminator`
  base, `buildExpectedSchema` now emits each subtype-declared `identity.secondary` (`@fields` or
  `@expr`, including abstract intermediate levels) and subtype `@unique` field as a partial unique
  index filtered by the declaring subtype and its concrete descendants' discriminator values on
  Postgres and SQLite, while base-declared keys remain unfiltered. Adding a concrete descendant
  subtype replaces the generated subtype unique index in one migration without requiring
  `--allow drop-index`, while every other index predicate edit (including hand-written `@where`)
  remains gated. Before writing or applying a migration against a live database, `meta migrate` now
  runs a read-only duplicate pre-check for every unique `add-index` on an existing table (using the
  index's `WHERE` filter when present) and refuses with the index, table, filter, duplicated key
  count, up to 5 offending primary keys, and an inspect `SELECT` without logging duplicated values;
  offline plans carry a matching `add-unique-index` data hazard warning and SQL comment.
  `FkTargetNotUniqueError` now explains that a TPH subtype's unique key is emitted as a filtered
  (partial) unique index and therefore cannot be referenced by a foreign key.
