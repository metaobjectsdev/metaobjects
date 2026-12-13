- **Python: `ObjectManager` spends less time on each row it reads, with the same statements and rows.**
  Against a real Postgres, a 50-row `find_many` is about 1.2 times faster, and the change to a one-row
  read or a write is within measurement noise. Counting only the library's own CPU, with no database,
  reads are 1.5 to 2.3 times cheaper and writes 1.4 to 1.8 times: on a 22-field entity a 50-row
  `find_many` went from 0.33-0.35 ms to 0.15-0.17 ms. A column name is now worked out once per field name,
  and a read of many rows looks only at the columns whose stored value needs decoding. No metadata is
  kept, so a reloaded or discarded model is unaffected.
