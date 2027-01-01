- **codegen-ts: circular composite foreign keys compile cleanly across SQLite, Postgres, and MySQL.**
  Generated Drizzle tables with a composite foreign key now annotate the extra-config callback return
  type (`SQLiteTableExtraConfigValue[]`, `PgTableExtraConfigValue[]`, or
  `MySqlTableExtraConfigValue[]`, imported as a type from the matching `drizzle-orm/*-core` module)
  so TypeScript can resolve circular references between composite-keyed tables under `strict` and
  `verbatimModuleSyntax`. Tables without a composite foreign key stay byte-for-byte unchanged.
  Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.
