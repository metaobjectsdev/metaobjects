- **The `audit` library: one record of who changed what (preview).** Name `"audit/db"` in `libraries` and wire
  the new `audit-events` generator, and every create, update, delete, lifecycle transition and declared
  command of the generated TypeScript service leaves one row in `audit_entry`: the actor, the
  organisation, the object, the row's key, the values before and after, and an optional reason. The row
  is written in the transaction of the change, so neither is kept without the other. Your own write
  hook still runs. People read the trail through `AuditRecord`, a read-only object; under `tenancy`
  each organisation reads its own rows. Fields the model marks with `view.password` are never recorded,
  and `omit` names any other secret, such as a token's hash. The library does not need `iam`. Every port
  loads it, and only TypeScript writes the rows. What it does not cover is listed in
  `docs/features/audit.md`. A project that does not select the library gets no new table and no new code.
  No vocabulary changed.
