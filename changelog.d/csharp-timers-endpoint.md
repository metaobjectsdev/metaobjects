- **csharp (MetaObjects.AspNetCore): `GET /timers` read endpoint and shared conformance cases.**
  Adds `TimersEndpoint` (`TimersGuard`, `CreateGuard`, `ParseQuery`, `Query`, `WantsJson`,
  `FormatText`, `FormatJson`, `Evaluate`) and the ASP.NET Core minimal-API extension
  `MapTimersRoute` (also copied by `dotnet meta eject`) for the `timers` library
  (`metaobjects::timers`): constant-time `timers.read` key guard reading the secret by environment
  variable name only (unregistered when unset or empty, empty 404 identical to any unknown address
  on missing/wrong key or non-GET request, never storing or logging the key), five validated query
  filters (`includeZero`, `slowerThanMs`, `minCalls`, `changedSince`, `top` defaulting to 50),
  non-resetting reads, and compact text (default) or JSON via `Accept` (trimming/AOT-safe via
  `Utf8JsonWriter`, zero reflection). Verified against all 28 shared cases in
  `fixtures/timers-endpoint-conformance/cases.json`. See `docs/ports/csharp.md`.
