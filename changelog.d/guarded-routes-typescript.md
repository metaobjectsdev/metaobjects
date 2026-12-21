- **TypeScript: guarded CRUD routes, `api.guard`, and the 401 rule.** Implements
  [ADR-0066 Amendment 1](spec/decisions/ADR-0066-business-rules-operations-and-lifecycles.md#amendment-1-2026-12-19-derived-crud-permission-points-apiguard-and-the-401-rule)
  in the TypeScript port:
  - `.metaobjects/config.json` accepts `api.guard: "required" | "open"` (refusing any other value
    or type); `meta init` writes `"guard": "required"`; `meta verify` emits the advisory
    `WARN_ROUTES_UNGUARDED` when a routes or service-routes generator is wired and `api.guard` is
    absent.
  - `checkPermission` in `@metaobjectsdev/runtime-ts/service` answers `401 {"error": "unauthenticated"}`
    when no actor is present and `403 {"error": "forbidden"}` when an actor is refused.
  - Under `api.guard: required`, `serviceFile` calls `checkPermission` with `<package>.<Entity>.<verb>`
    (and target `list` on M:N traversals, passing no row) and lists all CRUD permission names in
    `<Pkg>Permission`; `serviceRoutesFile` and `serviceRoutesHonoFile` require `getActor`.
  - Under `api.guard: required`, flat `routesFile`, `routesFileHono`, and `routes.index` require
    `policy` and `getActor` at compile time, enforced per verb by `@metaobjectsdev/runtime-ts`
    (`drizzle-fastify` and `hono`, keeping read-only write verbs at `405` before permission checks).
  - `openApiFile` documents `security` (default bearer scheme, overridable via `securitySchemes`
    and `security`), `401`, and `403` on every guarded route, pinned by
    `fixtures/contract-conformance/guarded/`.
  - TypeScript generated lanes (flat Fastify, flat Hono, service Fastify, service Hono) pass
    `fixtures/api-contract-conformance/guarded/`, plus positive and negative compile gates.
