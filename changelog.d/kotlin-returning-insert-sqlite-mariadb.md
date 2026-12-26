- **Kotlin (`codegen-kotlin`): one-statement returning inserts now cover SQLite (Exposed 0.x
  and 1.x) and MariaDB (Exposed 1.x).** Generated controllers and repositories previously ran
  `insertReturning` only on `PostgreSQLDialect`. They now also use `insertReturning` on
  `SQLiteDialect` (both Exposed 0.x and 1.x) and on `MariaDBDialect` when generating for
  Exposed 1.x (`exposedApi=1`), avoiding the follow-up `SELECT` by primary key. Stores where
  Exposed cannot return the row (MySQL, H2, Oracle, SQL Server, and MariaDB under Exposed 0.x),
  and write-through entities read through a view, keep the insert-then-read-back path. Generated-output
  change — regenerate to pick it up; three-way merge preserves hand edits.

  Upgrading: regenerated Kotlin controllers and repositories import `SQLiteDialect` (and
  `MariaDBDialect` under `exposedApi=1`) and call Exposed's `insertReturning` on SQLite (requires
  SQLite 3.35+, bundled by modern `sqlite-jdbc`). If you run against an older SQLite without
  `INSERT … RETURNING`, upgrade `sqlite-jdbc` before regenerating.
