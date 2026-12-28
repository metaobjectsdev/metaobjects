- **runtime-ts: self-contained timings page (`GET /timers/page`).** Added `mountTimersPageRoute`
  (`@metaobjectsdev/runtime-ts/fastify`), `mountTimersPageRouteHono`
  (`@metaobjectsdev/runtime-ts/hono`), `TIMERS_PAGE_ROUTE_PATH`, `TIMERS_PAGE_HTML` and
  `timersPageResponse`. The page is opt-in, stays unregistered when `keyEnv` is unset or empty,
  serves one self-contained HTML document with strict CSP (SHA-256 hashes for its inline style and
  script, `connect-src 'self'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer` and `Cache-Control: no-store`, and carries no names, numbers or
  application title until the user enters the key in memory to read `GET /timers` with a Bearer
  header (never resetting counters). Shows sortable columns (default share of time over all rows),
  find box, zero-call toggle, row limit, Refresh, light/dark system theme and fixed red/yellow/grey
  status marks (never green). See `docs/ports/typescript.md`.
