- **TypeScript (`cli`): `meta verify` advises against `SELECT *` in a hand-written view.**
  Postgres expands `*` when the view is created, so a column added to a table later makes the live
  view drift. `meta verify` now names each `@sql` view whose column list has `*` or `alias.*` (rule
  `view-selects-star`) and says to list the columns. It never changes the exit code, can be accepted
  once with the advisory baseline, and is not given for SQLite or D1, which expand `*` on read.
  `migrate-ts` exports `viewSelectsStar`.
