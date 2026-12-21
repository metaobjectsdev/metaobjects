- **The fit assessment no longer has a "do not adopt" answer** (assessment prompt v3). It
  recommends how far to take MetaObjects: metadata only (the model declared beside the code, for
  generated documentation and a view of the system, with no application code changed), a contract
  spine, generators, or full. It counts seams inside one app as fit: a file one program writes and
  another reads, JSON a server sends to a page, JSON a command prints for scripts, a file or
  event-log store, and messages built from objects. A project needs no database, no second
  service and no drift history. Something MetaObjects does not ship is reported as a sized work
  item, and capability claims stay capped to what ships. The JSON twin's `recommended_scope` is
  now `recommended_tier` (`metadata-only | contract-spine | generators | full`), `partial` is
  `generators`, and gaps are listed under `work_items`. The docs say that a new app should start
  its object model in MetaObjects, and `examples/small-app/` is a worked example with no
  database: a shell script writing JSON lines, a TypeScript server, a browser page and a
  command, on one declared model (`docs/recipes/small-app-file-store.md`).
