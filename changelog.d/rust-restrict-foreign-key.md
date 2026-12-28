- **rust (metaobjects-codegen): classify PostgreSQL `23001` and SQLite `1811` RESTRICT foreign-key errors as `409 constraint_violation`.**
  `sqlx`'s `DatabaseError::kind()` returns `ErrorKind::Other` for PostgreSQL SQLSTATE `23001`
  (`restrict_violation`) and SQLite extended code `1811` (`SQLITE_CONSTRAINT_TRIGGER`, used for
  `ON DELETE/UPDATE RESTRICT`), causing blocked deletes in generated Rust `meta_http` services to
  answer `500 internal`. `meta_http::error` now checks exact driver codes: `23001` classifies as
  `409 constraint_violation` (`foreign_key`), and `1811` classifies as `foreign_key` only when the
  database's own message is exactly `FOREIGN KEY constraint failed` so user-defined SQLite
  triggers continue to answer `500 internal`.
