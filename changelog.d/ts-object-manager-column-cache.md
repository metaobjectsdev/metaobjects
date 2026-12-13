- **TypeScript: `ObjectManager` spends less time around each statement, with the same statements and
  rows.** Against a real Postgres, a 50-row `findMany` is about 2 times faster (about 2.0 ms to 0.8 ms),
  and a `create`, `findById` or `update` about 1.1 to 1.4 times. Counting only the library's own CPU, with
  no database, reads and writes are 2 to 4 times cheaper: on a 22-field entity a 50-row `findMany` went
  from 0.27-0.38 ms to 0.10-0.11 ms, and a `findById` from 30-38 µs to 14-16 µs. It worked out every
  column name for every statement, and looked through every field several times for every row. Both are
  now kept per entity. Only loaded (frozen) metadata is remembered, per naming strategy, so a reloaded
  model is read afresh and a discarded one is freed.
