- **Python: reading many rows and preparing them for JSON takes less time, with the same output.** Against
  a real Postgres, 600 reads of 50 rows, each made ready for a JSON response, went from 143-185 ms to
  98-108 ms, and process CPU from 118-142 ms to 75-79 ms. Over HTTP only a sorted list showed a gain, from
  4.1-5.0 ms to 3.5-4.0 ms a request with eight clients. Other requests, the default list and reads of one
  row included, showed no clear difference on a shared, busy machine. Plain string enums and rows that
  hold only simple values now skip work they never needed. Each row returned is still its own copy, so
  changing one does not change another. Generated output is unchanged.
