- **C#: filtered lists answer faster when the filter value changes, with the same results.** Against a
  real Postgres with 20,000 rows and one client, a whole HTTP request that filters on a different value
  each time went from 2.3-5.4 ms to 0.5-1.6 ms with `eq`, and from 2.5-4.1 ms to 0.8-1.2 ms with `in`. The
  machine was shared and busy, so read the figures as ranges. `EfCoreFilterDispatch` wrote each filter
  value into the query as a constant, so EF Core compiled the query again for every new value. It now
  passes the value as a parameter, and the compiled query is reused. Lists without a filter, filters that
  repeat the same value, `search`, sorting and reads of one row showed no clear difference. Responses were
  identical, and each request still sends one SQL statement. Generated output is unchanged.
