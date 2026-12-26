- **migrate-ts, cli: accurate declared-rename refusals, table+column rename hints, and named
  ambiguous messages.** Improves every refusal and hint along `meta migrate`'s rename path so
  flags and messages consistently speak database names:
  - **Field or object name passed to `--rename-column` / `--rename-table`:** `buildExpectedSchemaWithProvenance`
    now records per-column provenance (`columnProvenance`, mapping each qualified database column to
    its full `pkg::Object.field` model path). Passing a model field name (such as `contactEmail`) or
    a model object name (such as `Customer` or `Client`) to a rename flag is no longer reported as
    "not in the metadata" or "already applied": the refusal identifies the full model node, names
    the database column and table it maps to, and prints the working command.
  - **Table renamed together with one of its columns:** `suggestTableRenames`, `BlockedChangesError`,
    and the CLI's blocked/ambiguous output now offer `--rename-table` together with `--rename-column`
    (using the new database table name) ahead of `--allow drop-table`. Passing the old table name in
    `--rename-column` alongside `--rename-table` also prints the working flag with the new table name.
  - **Ambiguous renames:** offline, live-DB, and D1 outputs now name every table, column, and model
    object or field behind each ambiguous rename, alongside the working rename flag before
    `--on-ambiguous drop-add`.
  - **"Already applied" only when possible:** `"If the rename was already applied, drop the flag"`
    is now emitted only when the old name is absent from both model and database and the new name
    exists in both.
  - **Docs, command help, and agent instructions:** `meta --help`, `meta migrate --help`,
    `agent-context/templates/always-on.md.mustache`, `metaobjects-verify/references/migration.md`,
    and `docs/features/migrations-and-drift.md` now state that `--rename-table` and
    `--rename-column` take database table and column names.
