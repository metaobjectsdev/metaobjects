- **TypeScript (`migrate-ts`): Postgres introspection batches catalog queries across all tables.**
  `introspectPostgres` previously issued seven sequential catalog queries per table plus a
  quadratic `information_schema.key_column_usage` primary-key query. It now runs seven schema-wide
  queries grouped by schema and table name in memory, reading primary keys from `pg_constraint`
  with an `information_schema` fallback for `pg-mem`. Snapshots are byte-identical (including
  reordered composite primary keys, multi-column foreign keys, partial and expression indexes,
  check constraints, multiple schemas, same-named tables across schemas, and quoted mixed-case
  identifiers). Across five alternating rounds against Postgres 16, introspection dropped from
  `147.9–167.2 ms` (`219` queries) to `21.7–27.2 ms` (`37` queries) on `fitness` (22 tables, 27
  views), `121.8–132.4 ms` to `14.8–16.9 ms` on 20 tables (`175` to `10` queries),
  `613.4–711.2 ms` to `21.7–28.8 ms` on 100 tables (`863` to `10` queries), and
  `1,448.3–1,508.8 ms` to `38.8–42.6 ms` on 250 tables (`2,153` to `10` queries). Generated output
  is unchanged.
