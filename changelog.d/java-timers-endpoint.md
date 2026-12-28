- **java (metadata, core-spring): `GET /timers` read endpoint and shared conformance cases.**
  Adds `TimersEndpoint` (`com.metaobjects.timers` in `metaobjects-metadata`) and the Spring Web MVC
  mount `TimersRoute` (`com.metaobjects.spring` in `metaobjects-core-spring`) for the `timers`
  library (`metaobjects::timers`): constant-time `timers.read` key guard reading the secret by
  environment variable name only (unregistered when unset or empty, exact framework 404 on missing
  or wrong key, never logging the key), five validated query filters (`includeZero`,
  `slowerThanMs`, `minCalls`, `changedSince`, `top` defaulting to 50), non-resetting reads, and
  compact text (default) or JSON via `Accept`. Adds the shared endpoint fixture
  `fixtures/timers-endpoint-conformance/cases.json` verified by both TypeScript and Java. See
  `docs/ports/java.md`.
