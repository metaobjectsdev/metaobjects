# Security-tests conformance corpus

Every port's `security-tests` generator emits an idiomatic HTTP test suite in its own language and
test framework ([ADR-0066 Amendment 1](../../spec/decisions/ADR-0066-business-rules-operations-and-lifecycles.md#amendment-1-2026-12-19-derived-crud-permission-points-apiguard-and-the-401-rule)).
The generated test files differ between ports and are meant to. This corpus pins what must not
differ: **which routes** belong to the generated API surface, **which permission** each route asks
the policy about, **which test cases** exist for each route, and the **pagination limit** each
paginated list case asserts.

TypeScript is the reference (`securityTestPlan` / `toSecurityTestConformancePlan` in
`server/typescript/packages/codegen-ts/src/security-tests-walk.ts`). Each port runs this corpus
against its own security-test plan builder so all six ports emit the same coverage.

## Fixture format

Each case is a directory under `fixtures/security-tests-conformance/`:

- `meta.json` — the metadata model, loaded **strict** with zero load errors.
- `.metaobjects/config.json` (optional) — project settings (`api.guard`, `api.pagination`, `rules.*`).
  Absent, defaults apply (`api.guard` absent/open, `maxLimit = 1000`).
- `options.json` (optional) — generator options passed into the plan builder:
  - `apiPrefix` (string, optional, default `""`) — mount prefix prepended to every route path.
  - `expose` (array of CRUD verbs `list|get|create|update|delete`, optional) — narrows mounted CRUD verbs.
- `expected.json` — `{ "guarded": boolean, "maxLimit": number, "routes": [...], "cases": [...] }`.

## Rules pinned by this corpus

### 1. Routes (`routes`)

Every generated route in canonical form (`{param}` placeholders, `apiPrefix` prepended with no
trailing slash), sorted by `(path, method)` where `path` uses ASCII code-unit order and `method`
uses `GET < POST < PATCH < PUT < DELETE`:

- **Writable `object.entity` (non-TPH, non-abstract, writable `source.rdb`):**
  - `list`: `GET <path>` (`paginated: true`, permission `<pkg>.<Entity>.list`)
  - `create`: `POST <path>` (`paginated: false`, permission `<pkg>.<Entity>.create`)
  - `get`: `GET <path>/{id}` (`paginated: false`, permission `<pkg>.<Entity>.get`)
  - `update`: `PATCH <path>/{id}` and `PUT <path>/{id}` (`paginated: false`, permission `<pkg>.<Entity>.update`)
  - `delete`: `DELETE <path>/{id}` (`paginated: false`, permission `<pkg>.<Entity>.delete`)
  - Narrowed by `options.expose` when present.
- **TPH discriminator base + concrete subtypes:**
  - Base gets polymorphic `list` (`GET <path>`, `paginated: true`) and `get` (`GET <path>/{id}`),
    narrowed by `options.expose`, asking `<pkg>.<Base>.<verb>`.
  - Each concrete subtype gets its exposed CRUD verbs under `<path>/<routeSegment>`, asking
    `<pkg>.<Subtype>.<verb>`.
- **M:N traversals (on entities, TPH bases, and TPH subtypes):**
  - `GET <sourcePath>/{id}/<relationName>` (`paginated: false`), asking `<targetPkg>.<Target>.list`.
- **Read-only `object.projection` (not `object.report`):**
  - `GET <path>` (`paginated: true`, permission `<pkg>.<Projection>.list`).
  - When keyed (`hasItemRoute`): `GET <path>/{id}` (`paginated: false`, permission `<pkg>.<Projection>.get`).
  - Explicit 405 refusal routes (`permission: null`, `paginated: false`, `readOnlyRefusal: true`):
    `POST <path>`, plus when keyed `PATCH <path>/{id}`, `PUT <path>/{id}`, `DELETE <path>/{id}`.
    These are in `routes` for route-inventory completeness and receive no 401/403 cases because
    405 answers before any permission check.
- **View-backed `object.report`:**
  - `GET <path>` (`paginated: false`, permission `<pkg>.<Report>.list`). Reports use `reportMaxRows`
    (`400 report_too_large`), not `api.pagination` (`400 limit_too_large`), so `paginated` is `false`.
  - Explicit 405 refusal route (`permission: null`, `paginated: false`, `readOnlyRefusal: true`):
    `POST <path>`.
- **Effect of `api.guard`:**
  - Under `api.guard: "required"`, derived CRUD, projection, report, M:N and TPH routes carry their
    derived permission name.
  - Under `api.guard: "open"` or absent, those derived routes carry `permission: null` (still listed
    in `routes` for inventory and still getting `limit_too_large` when paginated).
- **Derived lifecycle commands (`transition.action` deriving a command):**
  - `POST <entityPath>/{id}/<transitionName>` (`paginated: false`), permission
    `commandPermission(entity, transition)` (or `null` when `@public: true`). Always guarded unless
    `@public: true`, regardless of `api.guard`.
- **Declared operations (`api.operational` → `operation.command` / `operation.query`):**
  - Method from `binding.rest @method`, else `GET` (query) or `POST` (command).
  - Path from `binding.rest @path`, else `<targetPath>/{<keyField>}/<op>` (keyed) or
    `<targetPath>/<op>` (unkeyed), with `apiPrefix` prepended.
  - Permission `operationPermission(op)` (or `null` when `@public: true`), `paginated: false`.
    Always guarded unless `@public: true`, regardless of `api.guard`.

### 2. Test cases (`cases`)

For each route in `routes` (in `routes` order):

1. When `route.permission !== null`:
   - `unauthenticated`: `{ method, path, case: "unauthenticated", permission: null }` — no actor → `401`.
   - `forbidden`: `{ method, path, case: "forbidden", permission: null }` — actor with no permissions → `403`.
   - `granted`: `{ method, path, case: "granted", permission: route.permission }` — actor with exact permission → status not in `(401, 403)`.
2. When `route.paginated === true`:
   - `limit_too_large`: `{ method, path, case: "limit_too_large", permission: route.permission, limit: maxLimit + 1 }` — `limit = maxLimit + 1` → `400 {"error": "limit_too_large"}`.
     (`permission` tells the test which grant to present so a guarded list passes auth before hitting the ceiling.)

Finally, when `routes.length > 0`:

3. `route_inventory`: `{ method: null, path: null, case: "route_inventory", permission: null }` —
   every route served by the framework must match a route in `routes` or the adopter's harness
   allowlist (with `HEAD <path>` covered whenever `GET <path>` is covered).

**Rust exception:** Rust's axum router exposes no route table, so Rust omits the final
`route_inventory` case and asserts all preceding cases against `expected.json`.

## Cases

| Case | What it pins |
|---|---|
| `guarded-full` | `api.guard: required`, `apiPrefix: "/api"`, default `maxLimit: 1000` (`limit: 1001`): entities, composite-key entity, M:N traversal (target's `list`, not paginated), keyed projection (paginated + 405 refusals in inventory), report (not paginated + POST 405 in inventory), TPH base (read-only) + concrete subtypes (full CRUD). |
| `operations-and-rules` | `api.guard: required`, custom `api.pagination` (`maxLimit: 100` → `limit: 101`), lifecycle with claimed and derived transitions, `@public` query (inventory only, no 401/403), declared `@permission` command, derived-permission query, and custom `binding.rest`. |
| `open-with-operations` | `api.guard: open` with an entity and declared operations: derived CRUD routes get `permission: null` (no 401/403, still in inventory and `limit_too_large`), while non-`@public` operations stay guarded. |
| `expose-narrowed` | `api.guard: required` with `options.expose: ["list", "get"]`: only `GET` collection/item and M:N routes appear in `routes` and `cases`. |
| `empty-sourceless` | Sourceless entity and value object only: `routes: []`, `cases: []` (no `route_inventory`). |

## Port coverage

- **TypeScript**: wired (`server/typescript/packages/codegen-ts/test/security-tests-conformance.test.ts`).
- **C#**: wired (`server/csharp/MetaObjects.Codegen.Tests/SecurityTestsConformanceTests.cs`).
- **Java & Kotlin**: wired (`server/java/codegen-base/src/test/java/com/metaobjects/generator/util/SecurityTestsConformanceTest.java`; shared JVM `SecurityTestsWalk`).
- **Python**: wired (`server/python/tests/conformance/test_security_tests_conformance.py`).
- **Rust**: wired (`server/rust/metaobjects-codegen/tests/security_tests_conformance.rs`; omits `route_inventory` because axum exposes no route table).
