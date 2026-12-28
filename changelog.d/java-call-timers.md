- **java (metadata, omdb, codegen-spring, core-spring): opt-in call timers (`timers.generate`).**
  Adding `"timers": { "generate": true }` to `.metaobjects/config.json` wires in-process call timing
  into generated Spring controllers (`SpringControllerGenerator`), declared-operation services
  (`SpringServiceGenerator`), and `ObjectManagerDB` persistence operations. Absent or `false` leaves
  generated code byte-identical; nothing about timers is metadata. `com.metaobjects.timers`
  (`TimerRegistry` and `CallTimers` in `metaobjects-metadata`) ships the dependency-free,
  thread-safe timer core with fixed-size 100-bucket logarithmic histograms, a 10,000-name cap with
  one overflow row (`__other__` / `overflow`), non-resetting snapshots, failure counting with
  exception passthrough, single-layer deduplication across controller/service/DB layers, and the
  one-line `CallTimers.timed(...)` helper for hand-written code (also active when `timers.generate`
  is off). See `docs/ports/java.md`.
