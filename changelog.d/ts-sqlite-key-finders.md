- **TypeScript: the generated `node:sqlite` queries find a row by its unique key, and sorted pages are
  stable.** `nodeSqliteQueriesFile()` (preview) now writes a `find<Entity>By<Key>` for each
  `identity.secondary`, for example `findUserByEmail(db, email)`. A key with a `@where` or an `@expr`
  gets none. A list given a `sort` orders rows with equal values by primary key, so a page never
  repeats or skips one. `node-sqlite-support.ts` and every `<Entity>.sqlite.ts` change.
  Generated-output change — regenerate to pick it
  up; three-way merge preserves hand edits. Lists filter and sort by the fields marked `@filterable` and `@sortable`, which
  the TypeScript guide now explains.
