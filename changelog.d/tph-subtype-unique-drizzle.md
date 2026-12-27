- **codegen-ts & migrate-ts (Drizzle schema): emit TPH subtype filtered unique indexes on Postgres
  and SQLite, and refuse them on MySQL.** Extracted `subtypeUniqueIndexesOf` in
  `@metaobjectsdev/migrate-ts/expected` so `drizzle-schema.ts` reuses `meta migrate`'s single
  source of truth for TPH subtype `@unique` fields and subtype `identity.secondary` rules (same
  index name, column list and order or `@expr`, `@orders`/`@using` on Postgres, and discriminator
  `WHERE` filter). On `dialect: "mysql"`, where partial indexes do not exist, Drizzle codegen now
  refuses subtype unique keys with `CodegenError` (`ERR_DRIZZLE_UNSUPPORTED_INDEX`) naming the
  base entity, declaring subtype, and rule instead of silently omitting them. Models without TPH
  subtype unique keys emit byte-identical files.
