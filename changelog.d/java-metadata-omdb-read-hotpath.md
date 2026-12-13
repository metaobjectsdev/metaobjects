- **Java: OMDB spends less time on each row it reads, with the same statements and rows.** Against a real
  Postgres, server CPU for a request that lists 50 rows, with eight clients, went from 2.3-3.5 ms to
  1.1-1.8 ms. The time of a whole HTTP request showed no clear difference on a shared, busy machine, and
  nor did reads of one row, many-to-many reads, or filtered and counted lists. Counting only the CPU of
  the reading thread, 600 reads of 50 rows went from 97-108 ms to 59-66 ms in four of five rounds; the
  fifth ran during a burst of other work. The library looked through the metadata again for each value it
  read. Fields, accessor methods and the plan for reading a row are now kept with the loaded metadata or
  the class they belong to, so a reloaded model is read afresh and a discarded one can be freed. Generated
  output is unchanged.
