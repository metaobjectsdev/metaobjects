- **runtime-ts, sdk, codegen-ts: opt-in call timers (`timers.generate`).** Adding
  `"timers": { "generate": true }` to `.metaobjects/config.json` wires in-process call timing into
  generated TypeScript routes (`routesFile()`, `routesFileHono()`), services (`serviceFile()`) and
  queries (`queriesFile()`). Absent or `false` leaves generated code byte-identical; nothing about
  timers is metadata. `@metaobjectsdev/runtime-ts` (and `@metaobjectsdev/runtime-ts/timers`) ships
  the dependency-free `TimerRegistry`, `timed()`, and `getTimerSnapshot()`: fixed-size records with
  100 logarithmic buckets for percentiles, a 10,000-name cap with one overflow row, monotonic
  non-resetting reads, failure counting with error passthrough, and one-line hand instrumentation
  that works whether `timers.generate` is on or off. See `docs/ports/typescript.md`.
