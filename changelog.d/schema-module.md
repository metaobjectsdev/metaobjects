- **codegen-ts: `schemaModuleFile()` writes the model's SQLite DDL as a module your package can
  import.** It is a new, opt-in generator (`schema-module`), in preview, for `dialect: "sqlite"`, the
  only dialect it supports so far. It writes
  `schema-module.ts` with `SCHEMA_SQL`, the text `meta schema --dialect sqlite` prints, and the table
  and view names. Run it once on an empty database; use `meta migrate` to change an existing one.
  `package`, `file` and `prefix` narrow and name the output. `@metaobjectsdev/migrate-ts/offline` now
  also exports `planOffline` and `emit`.
