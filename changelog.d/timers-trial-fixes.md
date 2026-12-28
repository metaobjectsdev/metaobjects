- **TypeScript call timers (`codegen-ts`, `runtime-ts`, agent guide, client docs): trial fixes.**
  - `securityTests()` (`security-tests-walk`, `generators/security-tests`, and the reference template)
    recognizes declared operations owned by a library whose manifest declares a TypeScript `runtime`
    (such as `GET /timers` from `"libraries": ["timers"]`), omitting generated 401/403 assertions,
    keeping the route in `EXPECTED_ROUTES` for route inventory, and noting in plain words in the
    generated file why it is not covered there; ordinary guarded operations keep their 401/403 tests.
  - `TimerRegistry.startedAt` (`@metaobjectsdev/runtime-ts`) defers start-time capture when the
    load-time clock returns `0` (Cloudflare Workers), fixing it on the first recorded call or first
    list read with a non-zero clock instead of reporting `1970-01-01`.
  - `iamPolicyFile()` wraps `allows(...)` once under `metaobjects::iam::Permission` / `"allows"`
    when `"timers": { "generate": true }` (byte-identical when off; refused checks count as calls,
    not failures).
  - The dark-mode share-of-time bar track on `/timers/page` now meets >= 3:1 contrast against every
    row background (`#6A7AA4` track / `#CFE1FF` bar; light mode unchanged).
  - Updated `agent-context/skills/metaobjects-codegen/references/call-timers.md` (and `typescript.md`
    plus shipped copies) with the timings page mount and CSP note, custom `env` / Cloudflare Workers
    behavior, non-model timer naming, nested share-of-time accounting, and the corrected timed and
    untimed generator lists; corrected the `apiPrefix` sentence in `docs/ports/typescript-client.md`.
