- **Constraint-error classifiers no longer mistake written values for database constraints**
  (TypeScript, Python, Java, Kotlin, C#; verified in Rust).
  Each link in the error chain is now inspected on its own using exact driver error codes
  (Postgres SQLSTATE `23503`/`23505`/`23514`/`23502`, extended SQLite codes, and MySQL codes
  and numbers) instead of searching concatenated error messages that can hold SQL and bound
  parameter values. Message text is consulted only on the driver's own error when the code
  does not identify the constraint kind (generic `SQLITE_CONSTRAINT` / D1) and only at the
  database's fixed opening words. In TypeScript, `drizzle-driver` and `kysely-driver` now
  share `constraintKindOf` from `constraint-errors.ts`.
  Generated-output change for Kotlin controllers — regenerate to pick it up.
