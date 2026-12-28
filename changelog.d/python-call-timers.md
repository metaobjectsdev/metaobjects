- **python: opt-in call timers (`timers.generate`).**
  Adding `"timers": { "generate": true }` to `.metaobjects/config.json` wires in-process call
  timing into generated FastAPI routers (`routes`), declared-operation services (`service`), and
  `ObjectManager` / `ObjectManagerDb` persistence calls. Absent or `false` leaves generated code
  byte-identical; nothing about timers is metadata. `metaobjects.timers` (`TimerRegistry`, `timed`,
  `open_layer`, `get_timer_snapshot`) ships the stdlib-only, thread- and async-safe timer core with
  fixed-size 100-bucket logarithmic histograms, a 10,000-name cap with one overflow row
  (`__other__` / `overflow`), non-resetting snapshots, failure counting (including cancelled async
  calls) with exception passthrough, single-layer deduplication via `ContextVar`, and the one-line
  `timed(...)` helper for hand-written sync and async code (also active when `timers.generate` is
  off). See `docs/ports/python.md`.
