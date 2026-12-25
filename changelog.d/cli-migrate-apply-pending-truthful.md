- **cli, migrate-ts: `meta migrate status` and truthful `meta migrate apply-pending` across SQLite
  and Postgres.** Adds the read-only `meta migrate status` subcommand (and `migrationStatus` /
  `ledgerExists` in `@metaobjectsdev/migrate-ts`) and fixes three bugs in `meta migrate
  apply-pending`:
  - `meta migrate status` compares the committed migrations directory against
    `_metaobjects_migrations` without writing anything (never creates the ledger table, Postgres
    schema, or a missing SQLite file, and takes no lock). It connects through the same owner rule
    as `apply-pending`, takes the database from `--db`, `DATABASE_URL`, or `migrate.databaseUrl`,
    prints the database name and where the address came from (the same first line `apply-pending`
    now prints), exits `0` when up to date for this code (including when the database is ahead;
    `--format json` exposes `ahead` for scripts that must stop on extra migrations), `1` when
    behind, tampered, or missing the migrations directory, and `2` when no database was given, on
    a database permission error, or when targeting D1 (`wrangler d1 migrations list`) or Flyway
    (`flyway validate`).
  - When the migrations directory is missing, `meta migrate apply-pending` now refuses with exit
    code 1 and names the directory it looked for, rather than reporting `already up to date`. An
    existing empty migrations directory still exits 0. The refusal lives in the CLI commands so
    `meta verify --replay` and `meta migrate --apply` keep their behaviour.
  - When `_metaobjects_migrations` contains migrations that are absent from the code's migrations
    directory, `apply-pending` now lists them (and returns them as `unknown` in `ApplyPendingResult`
    and structured `--format json`/`toon` output) instead of reporting `already up to date`, changes
    nothing for them, and exits 0 — listing the extra migrations first and then applying any pending
    ones when the database is also behind. The message notes that this is expected after rolling
    back to older code or when two projects share one ledger table.
  - `--dry-run` now writes nothing: `applyPending(..., { dryRun: true })` reads the ledger if it
    exists (via `ledgerExists`) and treats an absent ledger as empty without taking an advisory lock
    or creating `_metaobjects_migrations` or its Postgres schema.

  Upgrading: a project whose deploy runs `meta migrate apply-pending` without a migrations folder on
  disk — for example, before authoring its first migration, or when a container image or deploy
  archive omits the hidden `.metaobjects/` directory — will now fail with exit code 1 naming the
  missing folder instead of succeeding silently. Include the migrations folder in the deploy
  artifact, create an empty migrations folder if no migrations exist yet, or pass `--out-dir` to
  point at it. Scripts that previously matched the words `already up to date` when the database
  ledger held migrations absent from the deployed code will now see the unknown migration names
  listed instead (the exit code remains 0).
