- **csharp (MetaObjects, MetaObjects.AspNetCore, MetaObjects.Codegen): opt-in call timers (`timers.generate`).**
  Adding `"timers": { "generate": true }` to `.metaobjects/config.json` wires in-process call timing
  into generated ASP.NET Core minimal-API routes (`RoutesGenerator`) via `CallTimerEndpointFilter`
  and declared-operation services (`ServiceGenerator`) via `CallTimers.OpenLayer`. Absent or `false`
  leaves generated code byte-identical; nothing about timers is metadata. `MetaObjects.AspNetCore`
  (`TimerRegistry`, `CallTimers`, `CallTimerEndpointFilter`, also copied by `dotnet meta eject`)
  ships the dependency-free, thread- and async-safe, AOT/trimming-safe (no reflection) timer core
  with fixed-size 100-bucket logarithmic histograms, a 10,000-name cap with one overflow row
  (`__other__` / `overflow`), non-resetting snapshots, failure counting (including cancelled async
  calls) with exception passthrough, single-layer deduplication via `AsyncLocal`, and one-line
  `CallTimers.Timed` / `CallTimers.TimedAsync` helpers for hand-written code (also active when
  `timers.generate` is off). See `docs/ports/csharp.md`.
