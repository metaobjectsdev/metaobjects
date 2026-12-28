- **kotlin (codegen-kotlin), runtime-ts: opt-in call timers for generated Kotlin, Kotlin `GET /timers` endpoint conformance, and TypeScript `timed()` 4xx status handling.**
  Adding `"timers": { "generate": true }` to `.metaobjects/config.json` emits in-process call timers
  into generated Kotlin Spring controllers (`KotlinSpringControllerGenerator`), declared-operation
  services (`KotlinServiceGenerator`), and persistence repositories (`KotlinRepositoryGenerator`),
  reusing `com.metaobjects.timers.CallTimers` from `metaobjects-metadata`. Absent or `false` leaves
  generated Kotlin byte-identical; calls crossing multiple layers are timed once at the outermost
  layer; refusals with status under 500 count as calls, not failures; exceptions pass through
  unchanged. Kotlin Spring applications mount the shared `TimersRoute.route(...)` (`metaobjects-core-spring`),
  verified against all 28 shared cases of `fixtures/timers-endpoint-conformance/cases.json`.
  In TypeScript (`@metaobjectsdev/runtime-ts`), `timed()` now reads HTTP error status (`statusCode`
  or `status`) and counts 400–499 errors as calls rather than failures while still counting 5xx and
  status-less errors as failures and rethrowing unchanged. See `docs/ports/kotlin.md`.
