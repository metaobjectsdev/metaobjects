- **TypeScript: `ObjectManager` reads and writes are 2 to 4 times cheaper, with the same statements and
  rows.** It worked out every column name for every statement, and looked through every field several
  times for every row. Both are now kept per entity. On a 22-field entity, not counting the
  database, a 50-row `findMany` went from 0.27-0.38 ms to 0.10-0.11 ms of CPU, and a `findById` from
  30-38 µs to 14-16 µs. Only loaded (frozen) metadata is remembered, per naming strategy, so a
  reloaded model is read afresh and a discarded one is freed.
