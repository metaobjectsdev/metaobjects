- **Python: `ObjectManager` reads are 1.5 to 2.3 times cheaper, and writes 1.4 to 1.8 times, with the
  same statements and rows.** A column name is now worked out once per field name, and a read of many
  rows looks only at the columns whose stored value needs decoding. On a 22-field entity, not
  counting the database, a 50-row `find_many` went from 0.33-0.35 ms to 0.15-0.17 ms of CPU. No metadata
  is kept, so a reloaded or discarded model is unaffected.
