- **rust (metaobjects, metaobjects-codegen): `GET /timers` read endpoint for `metaobjects::timers` and predicate-aware fallible timer helpers.**
  Adds framework-free `metaobjects::timers_endpoint` (`TimersGuard`, `create_timers_guard`,
  `parse_query`, `query_timers`, `wants_timers_json`, `format_timers_text`, `format_timers_json`,
  `evaluate_timers_request`) and the generated axum mount `meta_http::timers_router` /
  `timers_router_with` (emitted into `meta_http` when the project has generated routes and either
  `"libraries"` includes `"timers"` or `"timers": { "generate": true }`; projects with neither stay
  byte-identical). Reads the bearer key by environment variable
  name only, omits the route when unset or empty, answers missing/wrong keys and non-GET probes
  with the same empty `404` as any unknown address using constant-time salted SHA-256 comparison
  (`forbid(unsafe_code)`, zero new dependencies, never logs or stores the plaintext key), supports
  all five filters (`includeZero`, `slowerThanMs`, `minCalls`, `changedSince`, `top` defaulting to
  50), refuses invalid/unknown/duplicate query parameters with `400`, serves compact text by default
  or JSON via `Accept`, and passes all 28 cases of `fixtures/timers-endpoint-conformance/cases.json`.
  Also adds `try_timed_with` and `try_timed_async_with` (generated hooks skip refusals under 500,
  plain `try_timed`/`try_timed_async` count every `Err`, and the `_with` helpers take a failure
  predicate) and narrows `TimerRegistry::record_at` to `pub(crate)`. See `docs/ports/rust.md`.
