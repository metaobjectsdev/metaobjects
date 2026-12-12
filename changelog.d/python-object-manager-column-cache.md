- **Python: `ObjectManager` reads are 1.6 to 2.4 times cheaper, and writes about 1.3 times, with the
  same statements and rows.** A column name is now worked out once per field name, and a read of many
  rows looks only at the columns whose stored value needs decoding. On a 22-field entity, not
  counting the database, a 50-row `find_many` went from about 0.38 ms to 0.16 ms of CPU. No metadata
  is kept, so a reloaded or discarded model is unaffected.
