- **Java (`metadata`, `omdb`): remove hot-path allocations and linear scans during row reads.**
  `MetaData.hasMetaAttr`/`getMetaAttr` now use type-indexed lookup, `MetaObject` caches resolved
  fields once frozen, `AbstractObjectRepresentation` caches absent `@objectAdapter` once frozen
  and stores reflection method caches in per-class `ClassValue` slots so unloaded classes are not
  retained, `DataObjectBase` resolves field metadata once on write and allocates `valueProperties`
  lazily, and `GenericSQLDriver` caches each frozen field's read plan on the field rather than on
  the driver so long-lived drivers do not retain metadata across reloads. Across five alternating
  rounds against a 20,000-row Postgres 16 table (Spring MVC + Tomcat + OMDB, identical responses),
  whole-request latency improved with zero overlap on 50-row `list` at `c=1` (`0.308–0.464 ms` to
  `0.235–0.288 ms`), filtered list at `c=1` (`0.350–0.383 ms` to `0.250–0.332 ms`), projection
  list at `c=1` (`0.201–0.239 ms` to `0.142–0.199 ms`), and counted list at `c=8`
  (`1.068–1.135 ms` to `0.991–1.045 ms`); single-row lookups, `c=8` lists, and CRUD cycles
  overlapped within host noise (`crud_cycle` at `c=1`: `0.887–1.471 ms` to `0.959–1.549 ms`). In
  JFR profiling of the request mix, MetaObjects self-CPU fell from 29.4% to 9.4%. Generated output
  is unchanged.
