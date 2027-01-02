- **codegen-ts: load declared command `ctx.row` / `ctx.rows` through the replica read view
  regardless of `api.rowCheck`.** In `serviceFile()`, keyed and key-list declared commands on
  write-through entities (a primary table plus a replica read view) now lock and check row
  existence on the base table with `loadForWrite`, then read `ctx.row` (and each row in
  `ctx.rows`) through `readThroughView` inside the same transaction whether `api.rowCheck` is on
  or off — matching keyed queries and Rust's `get_for_update`. Rows filtered out of the view fall
  back to the locked base-table row (matching the existing `api.rowCheck: on` path), state
  transitions and writes remain on the base table, and entities without a read view generate
  unchanged code. Generated-output change — regenerate to pick it up; three-way merge preserves
  hand edits.
