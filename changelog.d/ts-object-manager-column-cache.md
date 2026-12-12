- **TypeScript: `ObjectManager` reads and writes are 2 to 7 times cheaper, with the same statements and
  rows.** It worked out every column name for every statement, and looked through every field several
  times for every row. Both are now kept per entity. On a 22-field entity, not counting the
  database, a 50-row `findMany` went from about 0.73 ms to 0.10 ms of CPU, and a `findById` from
  about 42 µs to 19 µs. Only loaded (frozen) metadata is remembered, per naming strategy, so a
  reloaded model is read afresh and a discarded one is freed.
