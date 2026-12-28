- **codegen-ts (`node-sqlite-queries`, preview): server-side `allFields` option, `count<Plural>`,
  `import<Entity>`, `upsert<Entity>By<Key>`, and `onBadRow` list option.**
  - `nodeSqliteQueriesFile({ allFields: true })` (off by default) lets generated SQLite lists and
    counts filter and sort on every stored non-secret field (JSON/array columns take `isNull` only)
    and removes the upper `limit` ceiling, without changing the web API's route allowlists. Secret
    fields (`@secret: true` or `view.password`) remain refused; with `allFields` off, list rules
    stay byte-identical.
  - Every list has a companion `count<Plural>(db, opts?)` taking the same filter (ignoring `limit`,
    `offset` and `sort`) under the same subtype scope and returning a `number`.
  - Entities with generated primary keys (`increment` or `uuid`) emit `import<Entity>(db, data)` to
    keep a caller-supplied id and `@autoSet` timestamps on import, while normal `create<Entity>`
    keeps refusing caller-supplied generated ids and optional fields accept `null`.
  - Writable non-append-only entities emit `upsert<Entity>By<Key>(db, data)` (and read-capable
    objects emit `find<Entity>By<Key>`) for each `identity.secondary` without `@where` or `@expr`
    and each non-derived field marked `@unique: true` (deduplicating when both name the same
    column). Upserts use SQLite `ON CONFLICT` over those exact fields (including single-table
    subtype partial unique indexes and base-key scope guards). Automatic timestamps set `onCreate`
    only on insert and `onUpdate` only on update (unless a `NOT NULL` column requires an initial
    value). Any generated name that would clash with an existing export in the module is omitted.
  - Every list of rows that have a primary key, reverse foreign-key finders
    (`find<Plural>By<Fk>` / `find<Plural>By<Fk>In`) included, ends its `ORDER BY` with that key. A
    report, keyless projection or keyless entity has no such key, so pass a sort that names every row
    before you page through it.
  - Lists and reverse foreign-key finders accept `onBadRow: (key, error) => void` to skip rows that
    fail to decode and report each row's primary key and error; throwing remains the default.
