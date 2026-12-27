- **runtime-ts, sdk, codegen-ts: opt-in call timers (`timers.generate`).** Adding
  `"timers": { "generate": true }` to `.metaobjects/config.json` wires in-process call timing into
  generated TypeScript routes (`routesFile()`, `routesFileHono()`), services (`serviceFile()`) and
  queries (`queriesFile()`). Absent or `false` leaves generated code byte-identical; nothing about
  timers is metadata. `@metaobjectsdev/runtime-ts` (and `@metaobjectsdev/runtime-ts/timers`) ships
  the dependency-free `TimerRegistry`, `timed()`, and `getTimerSnapshot()`: fixed-size records with
  100 logarithmic buckets for percentiles, a 10,000-name cap with one overflow row, monotonic
  non-resetting reads, failure counting with error passthrough, and one-line hand instrumentation
  that works whether `timers.generate` is on or off. `timed()` adds about 0.16 microseconds
  (158 ns) per synchronous call and 0.21 microseconds (213 ns) per asynchronous call (5-round median
  overhead over an untimed baseline across 1,000,000 sync and 200,000 async JIT-warmed calls on
  Bun 1.4.5, Linux x64, AMD Ryzen 9 9950X). See `docs/ports/typescript.md`.
