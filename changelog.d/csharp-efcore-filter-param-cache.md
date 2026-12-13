- **C#: `EfCoreFilterDispatch` parameterizes filter values and caches reflection lookups, avoiding EF Core query-cache misses.**
  Filter predicates (`eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `like`, and `search`) now pass
  values through closure-style parameter boxes instead of embedding `Expression.Constant` literals,
  and per-type reflection metadata is cached with weak type keys (`ConditionalWeakTable`). Distinct
  filter values now reuse the compiled EF Core query across PostgreSQL (`= ANY`), SQLite
  (`json_each`), and MySQL (`IN`), with identical results. Across five alternating rounds on a
  20,000-row Postgres 16 table (ASP.NET Core + EF Core 8), whole-request latency improved with zero
  overlap on rotating `eq` (`1.600–4.167 ms` to `0.554–0.954 ms` at `c=1`; `1.417–2.482 ms` to
  `0.921–1.149 ms` at `c=8`), compound category/range (`1.852–2.854 ms` to `0.690–0.983 ms` at
  `c=1`; `1.485–2.793 ms` to `0.963–1.268 ms` at `c=8`), rotating `in` (`2.377–3.033 ms` to
  `1.523–1.659 ms` at `c=1`; `2.816–3.159 ms` to `1.589–1.840 ms` at `c=8`), and `or`/`and`
  filters (`1.629–2.623 ms` to `0.700–0.954 ms` at `c=1`; `1.471–2.172 ms` to `0.985–1.264 ms` at
  `c=8`). Constant-value `eq` and `search` overlapped within run noise (`search` at `c=1`:
  `0.713–1.542 ms` to `0.822–2.133 ms`). Generated output is unchanged.
