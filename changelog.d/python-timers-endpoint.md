- **python: `GET /timers` read endpoint and shared conformance cases.**
  Adds `metaobjects.timers_endpoint` (`TimersGuard`, `create_timers_guard`,
  `parse_timer_question_from_query`, `query_timers`, `format_timers_text`, `format_timers_json`,
  `evaluate_timers_request`) and the FastAPI mount (`timers_router`, `mount_timers_route`) for the
  `timers` library (`metaobjects::timers`): constant-time `timers.read` key guard reading the
  secret by environment variable name only (unregistered when unset or empty, exact FastAPI 404 on
  missing or wrong key, never logging the key), five validated query filters (`includeZero`,
  `slowerThanMs`, `minCalls`, `changedSince`, `top` defaulting to 50), non-resetting reads, and
  compact text (default) or JSON via `Accept`. Verified against all 28 shared cases in
  `fixtures/timers-endpoint-conformance/cases.json`. See `docs/ports/python.md`.
