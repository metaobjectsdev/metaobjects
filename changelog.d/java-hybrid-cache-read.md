- **Java: a metadata cache read does one map lookup.** `HybridCache`, behind
  `MetaData.getCacheValue`, looked a string key up twice, took a lock on every miss, and kept its
  hit counts in fields that threads contend for. In a microbenchmark a hit went from 12 to 6 ns (a plain
  `ConcurrentHashMap` takes 4), a miss from 19 to 5 ns, and a hit under eight threads from over
  120 to 6 ns. The weak-key map is unchanged. Two side effects: `getOptimizationStats().internHits()`
  now counts stored keys, not reads, and `remove(Object)` also drops the string entry of that
  name from the weak-key map, so a removed value no longer comes back.
