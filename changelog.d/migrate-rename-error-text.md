- **migrate-ts, cli: accurate declared-rename refusals, table+column rename hints, and named
  ambiguous messages.** Improves every refusal and hint along `meta migrate`'s rename path so
  flags and messages consistently speak database names:
  - **Field or object name passed to `--rename-column` / `--rename-table`:** `buildExpectedSchemaWithProvenance`
    now records per-column provenance (`columnProvenance`, mapping each qualified database column to
    its full `pkg::Object.field` model path). Passing a model field name (such as `contactEmail`) or
    a model object name (such as `Client`) to a rename flag is no longer reported as
    "not in the metadata" or "already applied": the refusal identifies the full model node, names
    the database column and table it maps to, and prints the working command.
  - **Table renamed together with one of its columns:** `suggestTableRenames`, `BlockedChangesError`,
    and the CLI's blocked/ambiguous output now offer `--rename-table` together with `--rename-column`
    (using the new database table name) ahead of `--allow drop-table`. Passing the old table name in
    `--rename-column` alongside `--rename-table` also prints the working flag with the new table name.
  - **No guessed commands:** a runnable rename command is printed only when the pair is certain by
    structure — for a column, a single dropped and added column of the same shape in that table;
    for a table, more than half of the non-primary-key columns of each table matching the other by
    exact name and shape (primary-key columns never count) and a single best match in both
    directions — and always states the `if <old> became <new>` condition. In every other case the
    output lists the dropped and added names with their model names, shows the flag with `<old>`
    and `<new>` to fill in, and says the author must choose. A pair that also changes its default
    or identity carries the two-step migration next to it.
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
