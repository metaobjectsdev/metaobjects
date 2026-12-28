- **library, runtime-ts: `timers` library and TypeScript read endpoint (preview).** Opting into
  `"libraries": ["timers"]` in `.metaobjects/config.json` adds `metaobjects::timers` (`TimerQuestion`,
  `TimerRow`, and the `Timers` operational API declaring `GET /timers` with permission `timers.read`)
  across all six language ports, with no new metamodel words and no database tables. Separate from
  `"timers": { "generate": true }`: works with hand-written `timed()` calls alone. In TypeScript,
  `@metaobjectsdev/runtime-ts` adds `createTimersGuard`, `queryTimers`, `formatTimersText`,
  `formatTimersJson`, `mountTimersRoute` (`@metaobjectsdev/runtime-ts/fastify`) and
  `mountTimersRouteHono` (`@metaobjectsdev/runtime-ts/hono`): the key is read by environment variable
  name from a declared secret, an unset key leaves the route unregistered, a missing or wrong key
  is compared in constant time and answered with the framework's own 404, never logging the key;
  supports `includeZero`, `slowerThanMs`, `minCalls`, `changedSince` and `top` (default first 50 by
  share of total time, no zero rows), answering compact text by default or JSON via `Accept`, without
  resetting counters. See `docs/ports/typescript.md` and `docs/features/libraries.md`.
