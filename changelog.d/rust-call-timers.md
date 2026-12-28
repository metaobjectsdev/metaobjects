- **rust (metaobjects, metaobjects-codegen): opt-in call timers (`timers.generate`).**
  Adding `"timers": { "generate": true }` to `.metaobjects/config.json` wires in-process call timing
  into generated stores (`repository` / `meta_store`), services (`service` / `meta_service`), and
  axum routes (`service-routes` / `meta_http`) at the one shared place each layer already uses.
  Absent or `false` leaves generated code byte-identical; wrong shapes are refused at config load;
  nothing about timers is metadata. `metaobjects::timers` (`TimerRegistry`, `TimerSnapshotRow`,
  `default_timers`, `timed`, `try_timed`, `timed_async`, `try_timed_async`, `time_layer`) ships the
  zero-new-dependency, `forbid(unsafe_code)`, thread- and async-safe timer core with fixed-size
  100-bucket logarithmic histograms, a 10,000-name cap with one overflow row (`__other__` /
  `overflow`), non-resetting snapshots, poisoned-lock recovery, single-layer deduplication,
  cancellation and failure counting (skipping refusals with status under 500, broken constraints
  included), and one-line helpers for hand-written plain and async code (also active when
  `timers.generate` is off). See `docs/ports/rust.md`.
