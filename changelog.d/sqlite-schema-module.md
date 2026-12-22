- **codegen-ts: `sqliteSchemaFile()` writes the model's SQLite DDL as a module your package can
  import.** It is a new, opt-in generator (`sqlite-schema`) for `dialect: "sqlite"`. It writes
  `sqlite-schema.ts` with `SCHEMA_SQL`, the text `meta schema --dialect sqlite` prints, and the table
  and view names. Run it once on an empty database; use `meta migrate` to change an existing one.
  `package`, `file` and `prefix` narrow and name the output. `@metaobjectsdev/migrate-ts/offline` now
  also exports `planOffline` and `emit`.
