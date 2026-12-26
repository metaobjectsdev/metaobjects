- **migrate-ts, cli: accurate declared-rename refusals, table+column rename hints, and named
  ambiguous messages.** Improves every refusal and hint along `meta migrate`'s rename path so
  flags and messages consistently speak database names:
  - **Four-form declared-rename refusals (`rename-diagnostics.ts`):** `buildExpectedSchemaWithProvenance`
    now records per-column provenance (`columnProvenance`, mapping each qualified database column to
    its full `pkg::Object.field` model path). A declared `--rename-column` / `--rename-table` flag
    that does not apply is now refused in one of four forms, never guessing pairs and never making
    untested claims about where a name lives:
    1. **Replace:** when a new-side metadata field or object name (or an old table name paired with
       `--rename-table`) uniquely resolves to a database name and the corrected flag passes the
       diff's own test, the refusal identifies the full model node and prints that single
       replacement flag.
    2. **Choose:** otherwise (an old model name already gone from the model, an ambiguous field
       name, an out-of-scope table, a column flag on a table whose rename was not declared yet, or
       nothing left to drop or add), the refusal states which check failed and lists the dropped
       and added names of that table — or the run's dropped and added tables (so an undeclared
       table rename takes two runs: add `--rename-table` first, then `--rename-column`) — and tells
       the author to fill in `<dropped>` / `<added>` or remove the flag.
    3. **Already used:** when an earlier flag in the same command already uses that table or
       column, the refusal says so and asks to remove the duplicate flag.
    4. **Two-step reshape:** when the pair exists but also changes type, nullability, default, or
       identity, the refusal explains that one migration cannot rename and reshape a column.
  - **Table renamed together with one of its columns:** `suggestTableRenames`, `BlockedChangesError`,
    and the CLI's blocked/ambiguous output now offer `--rename-table` together with `--rename-column`
    (using the new database table name) ahead of `--allow drop-table`, gated on strict structural
    certainty (more than half of non-primary-key columns of each table matching by exact name and
    shape, single best match in both directions, and a unique same-shape column pair) and always
    stating the `if <old> became <new>` condition.
  - **Ambiguous renames:** offline, live-DB, and D1 outputs now name every table, column, and model
    object or field behind each ambiguous rename, alongside the working rename flag before
    `--on-ambiguous drop-add`.
  - **Docs, command help, and agent instructions:** `meta --help`, `meta migrate --help`,
    `server/typescript/packages/cli/README.md`, `agent-context/templates/always-on.md.mustache`,
    `agent-context/skills/metaobjects-verify/references/migration.md`, and
    `docs/features/migrations-and-drift.md` now state that `--rename-table` and `--rename-column`
    take database table and column names and document the refusal forms and two-run table case.
