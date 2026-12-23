- **Kotlin (`codegen-kotlin`): four optional additions to the generated repository.** In the `<args>` of
  `KotlinRepositoryGenerator`: `emitIndexFinders` writes one `findBy…` per key and lookup index the
  model declares, `emitFindAll` writes `findAll()`, `emitColumnWriter` writes a public
  `writeColumns(stmt, dto)` for your own inserts and upserts, and `emitTransactionHook` runs every
  method in an `inTransaction` you can override. Each is off by default, and generated output is
  unchanged when all are off. See `docs/ports/kotlin.md`.
