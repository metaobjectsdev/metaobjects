- **Kotlin (`codegen-kotlin`): generated controllers and repositories run fewer queries and check a
  request before they open a transaction.** On PostgreSQL a create is one `INSERT … RETURNING`, not an
  `INSERT` and then a `SELECT`; on another database, and for an entity read through a view, it still
  reads the row back. A many-to-many read selects the target's columns only, not the junction's. A
  request refused with a 400 (a bad body, filter, sort or limit) no longer opens a transaction.
  Response bodies, status codes and error text are unchanged. Generated-output change — regenerate to
  pick it up; three-way merge preserves hand edits.

  Upgrading: the regenerated code calls Exposed's `insertReturning`, which the documented version
  (0.55.0) and 1.x have. On an older 0.x without it, move Exposed up before you regenerate.
