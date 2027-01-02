- **codegen-ts & rust: read-view keyed queries, unused command `outcome` local, and Rust
  `get_for_update` view reads.** Three fixes in generated service and store code:
  - TypeScript (`serviceFile()`): keyed declared queries on write-through entities now load
    `ctx.row` (and `ctx.rows`) through the replica read view whether `api.rowCheck` is on or off,
    so view-only derived fields are present under both settings.
  - TypeScript (`serviceFile()`): declared commands whose body return value is never read (those
    with no `@transitions` that answer their target row or return void) no longer declare an unused
    `const outcome` local, so generated files compile cleanly under `noUnusedLocals`.
  - Rust (`repository` / `meta_store::get_for_update`): for write-through entities (`table.read`
    present), `get_for_update` now locks the base table row with `SELECT 1 ... FOR UPDATE` (on
    PostgreSQL) without decoding base-table columns into the full entity type before reading the
    row from the replica view, so required view-only fields succeed while keeping the base-table
    row lock.
  Generated-output change — regenerate to pick it up; three-way merge preserves hand edits (run
  `cargo meta gen` in Rust projects).
