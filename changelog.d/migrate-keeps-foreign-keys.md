- **migrate-ts, cli: refuse colliding foreign-key names and create parent unique indexes before
  table rebuilds.** Fixes two migration bugs where foreign keys could be silently lost or fail
  when applied in one migration:
  - **Colliding foreign-key constraint names:** `buildExpectedSchema` previously skipped any
    second foreign key on the same table whose generated or declared name matched an earlier one
    (for example a single-column FK on `org_id` beside a composite FK on `(org_id, estate_id)`,
    both named `<table>_org_id_fk` under default conventions). Distinct foreign keys on one table
    whose constraint names match (including after PostgreSQL's 63-byte identifier cut) are now
    refused with `ERR_DUPLICATE_SQL_NAME`, naming every colliding `identity.reference` and
    `@constraintName` as the fix, across PostgreSQL, SQLite, and Cloudflare D1. Existing models
    without a clash see no change, and TPH sibling subtypes declaring the exact same foreign key
    still fold into one constraint.
  - **SQLite and Cloudflare D1 rebuild ordering:** a single migration that adds a unique index on
    a parent table and a foreign key on a child table referencing it previously ran the child's
    table rebuild before creating the parent's unique index, failing with `foreign key mismatch`
    when foreign keys are enforced. `renderSqlite` now schedules non-`drop-fk` table rebuilds
    after stage-4 `add-index` (parents-first when multiple tables rebuild), `renderD1` emits
    prerequisite parent table/column/index additions before a D1 FK-cascade rebuild, and
    `emitD1Cascade` creates a temporary unique index on `__f_<parent>` before child row copies
    whenever an affected table's FK targets a non-primary-key unique index on another affected
    table (dropping it once the real index is recreated).
