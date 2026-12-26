- **cli (`meta verify`): missing-index advice now covers `@sortable`/`@filterable` fields and
  symmetric many-to-many junction tables.** Extending the existing expected-schema index advisory
  (`fk-index-advisory`), `meta verify` now advises on two additional missing-index patterns (never
  a failure, and never creates an index):
  - `unindexed-query-field`: `@sortable` or `@filterable` fields on a concrete table with no
    primary key, unique key (`@unique` / `identity.secondary`), or full (non-expression,
    non-partial) index leading with that column. Skips views, objects with no table,
    `@db.indexed: true` fields, and fields already reported by `unindexed-foreign-key`. Text
    output folds all findings into one summary line naming the fields (up to `--limit`), naming
    an exact `index.lookup` edit (none for a TPH subtype-only field, see below), noting that a
    small table does not need an index, and pointing to `meta verify --format json`;
    `--format json`, declines and advisory baselines judge every field individually. A field
    declared only on a single-table (TPH) subtype has no declarable `index.lookup` today, so its
    finding is informational and can be declined.
  - `unindexed-symmetric-m2m`: symmetric many-to-many junction tables (`@symmetric: true`) with
    no full (non-expression, non-partial) index leading with the reverse FK column, printed on its own line with the exact
    `index.lookup` edit and small-table note (skipped on MySQL and when
    `migrate.foreignKeyIndexes` already indexes the reverse FK).
