# `fixtures/api-contract-conformance/` — cross-port REST API contract corpus

Verifies that every backend's emitted CRUD routes — TS Fastify, Kotlin
Spring controllers, Java Spring controllers, ASP.NET Minimal API, FastAPI
routers — answer identically when driven over HTTP. The corpus is the
language-agnostic contract; per-port runners spin up a real HTTP server,
walk the scenarios, and assert each response matches.

Scope: the **URL grammar + wire format** half of the contract from
[`docs/features/api-contract.md`](../../docs/features/api-contract.md).
The persistence-layer half (filter operators, projections) is exercised
separately by `fixtures/persistence-conformance/`.

## Shape

```
fixtures/api-contract-conformance/
├── README.md                   # this file
├── meta.json                   # shared canonical metadata (Author entity)
├── seed.json                   # 5 seed Author rows applied before each scenario
└── scenarios/
    ├── list-empty.yaml
    ├── list-limit-over-default-max.yaml # default page ceiling of 1000 when api.pagination is absent → 400 limit_too_large
    ├── list-with-pagination.yaml
    ├── list-with-withcount.yaml
    ├── sort-asc-desc.yaml
    ├── sort-default-order.yaml  # bare `?sort=<field>` → @sortableDefaultOrder
    ├── get-by-id.yaml
    ├── get-by-id-not-found.yaml
    ├── create-201.yaml
    ├── input-server-owned-dropped.yaml # a client id and a writeOnce change are dropped, never 400
    ├── input-unknown-fields-rejected.yaml # an undeclared key → 400 {error:"unknown_fields", fields}; an echoed read model is not refused
    ├── create-constraint-violation-400.yaml # FR-036 POST field-constraint → 400 {error:"validation"}
    ├── validation-lists-issues.yaml # a 400 validation lists every issue: {error, issues:[{code, path, message}]}
    ├── update-patch-and-put.yaml
    ├── update-constraint-violation-400.yaml # FR-036 PATCH present-value constraint → 400
    ├── update-explicit-null-clears.yaml     # FR-035 tristate: explicit null clears; null on @required → 400
    ├── update-partial-omitted-field-survives.yaml # a PATCH must not clobber a field it OMITS
    ├── patch-empty-noop.yaml       # FR-037 PATCH-5 a patch stripping to zero assignments is a no-op read-back
    ├── writeonce-patch-stripped.yaml # FR-037 R1 @mutability:"writeOnce" — stripped on PATCH, never rejected
    ├── autoset-patch.yaml          # #203 @autoSet — PATCH bumps onUpdate, leaves onCreate alone
    ├── input-server-owned-dropped.yaml # 1.2.x security: a client id / undeclared key never reaches storage
    ├── delete-204-and-404.yaml
    ├── invalid-sort-400.yaml
    ├── filter-eq.yaml             # FR-009 filter operators
    ├── filter-ne.yaml
    ├── filter-gt.yaml
    ├── filter-lt.yaml
    ├── filter-in.yaml
    ├── filter-in-over-cap-400.yaml # `in`-list over the 100-element cap → 400
    ├── filter-like.yaml
    ├── filter-like-raw-percent.yaml # a RAW `%` (and a malformed `%XX`) is kept literal, never a 500/drop
    ├── filter-isnull-true.yaml
    ├── filter-and.yaml
    ├── filter-invalid-field.yaml
    ├── filter-invalid-op.yaml
    └── filter-invalid-value.yaml   # uncoercible value → 400; the fourth envelope, previously ungated
```

Beside the 35 core scenarios above sit twenty-three **sub-corpora**, each a directory with its
own `meta.json`, `seed.json`, `scenarios/` and `README.md` (`declared-sort/` runs over the root model
and seed; 274 scenarios in all, 309 with the core):

| Directory | Scenarios | Gates | Lanes |
|---|---|---|---|
| `tph/` | 14 | single-table inheritance | both |
| `m2m/` | 9 | M:N traversal, and TPH x M:N together | both |
| `jsonb/` | 6 | typed value-object columns, the numbers inside them, and an undeclared nested member dropped (a double stays a JSON number; a decimal is a canonical string, option A of the 1.1.0 review) | both |
| `write-through/` | 2 | an entity that writes a table and reads a view | generated only |
| `extended/` | 5 | an entity that extends another saved entity and adds only a read view: both objects are created, read, changed and deleted over the one table, and the field the view adds is read-only | generated only |
| `groups/` | 5 | ADR-0075 reserved `create`/`update` view groups and view validators: sent field outside the group silently dropped, view validator refusing on create and update, view validator in another group (`review`) not refusing on the server, inherited groups across abstract base and write-through extended objects, and an object without groups unchanged | generated only; all six ports wired |
| `secret-fields/` | 6 | #484: a `@formExclude` or credential (`@secret: true`, or deprecated `view.password`) field is ignored on create, PATCH and PUT, and a credential is never returned; a `readOnly` field is ignored the same way and still returned; a credential is on no filter or sort allowlist, so a filter or sort naming it is `400` (the `tph/` sub-directory checks this for a column one subtype of a single-table hierarchy marks as a credential: no base or subtype list/get route returns it, no filter or sort accepts it, and subtype writes ignore it) | generated only |
| `enum-default/` | 3 | a create that omits a `field.enum` carrying `@default` stores the default (echo and GET by id), a supplied member is kept, and an explicit null stores NULL | generated only |
| `declared-sort/` | 2 | a list that sorts only on the fields the metadata marks sortable: a marked field sorts, one that says `@sortable: false` and an unmarked one are each `400 invalid_sort` | generated only; all six ports (TypeScript and Rust as shipped; C# `RoutesSort.Declared`, Java/Kotlin `listSort=declared`, Python `sort="declared"`) |
| `request-key-filters/` | 6 | filtering on an unmarked single-field primary key or a to-many relationship's back-reference field accepts `eq` and `in` only; other operators answer `400 invalid_filter_op`; ordinary unmarked references and credentials stay `400 invalid_filter_field`; TPH routes answer strictly for their own entity | generated only; all six ports |
| `key-types/` | 12 | generated CRUD routes for a primary key that is not an integer sequence: a `field.uuid` key (`Device`), a natural `field.string` key (`Country`, a code) and a `field.int` key (`Level`), each client-assigned (`@generation: assigned`): list, GET by key, a missing key is `404`, create `201` with the key in the body, PATCH, DELETE `204`, then `404` | generated only |
| `projection/` | 12 | a read-only `object.projection`: reads served, every write `405`; no declared identity means no `/{id}` route; a key not named `id` addresses the row; decimal and float filters. Its `docs-routes.json` pins the routes each port documents | generated only |
| `report/` | 37 | a view-backed `object.report` (FR-044): list, filter, sort and paging on derived fields, `POST` is `405`, no `/{id}` route; a `@spine` report keeps a row with no facts, and a measure with `@default` filters and sorts as its default; a dimension over an array or a map is neither filterable nor sortable. Also carries `schema.postgres.sql`, the TypeScript-produced table and views the C# lane executes | generated only |
| `decimal/` | 11 | `field.decimal` is an exact canonical string on the wire (ADR-0019 Amendment 1): read, filter, sort, write and a report over decimals. A scenario's `engines:` key is exact; the `-15` twins run on SQLite and D1 as well. Also carries `schema.postgres.sql` / `schema.sqlite.sql` / `schema.mysql.sql` | generated only |
| `api-settings/` | 8 | the `api` block in the sub-corpus's own `.metaobjects/config.json`: `api.pagination` (default 2, max 4) — a list with no `limit` answers the default page, `offset` and `withCount=1` page past it, `limit` at the cap is served, one above it is `400 {"error": "limit_too_large", "maxLimit": 4}` and a negative one is `400 pagination.invalid_value`, while `limit=0` is an empty page — and `api.unknownFields: drop`, under which an undeclared body key is ignored rather than refused | generated only |
| `list-query/` | 31 | the REST standard's list handling against a real store, over a 60-row seed: `?search` ignores case and `like` does not, backslash escaping of `%`, `_`, and `\` in `like` (including escaped leading `%`), `filter[or]` / `filter[and]`, the nesting cap, a bare field refused, a leading `%` refused, value formats refused, a default page of 50, paging past 50, multi-key sort with identity tie-break, undeclared `@textSortCase` refusal, `withMore=1`, keyset cursor `withNext=1`/`after=<marker>`, entity `?format=csv`, and the `invalid_json`, `invalid_id`, `pagination.invalid_value` and `constraint_violation` refusals. The parse itself is pinned with no server by `fixtures/list-query-conformance/`. All six ports | generated only |
| `text-sort-case/` | 7 | collation-independent `:insensitive` and `:sensitive` text sorting declared via `layout.dataGrid @textSortCase`, multi-key sorts, keyset cursors with nulls, and refusals on undeclared modes, non-text columns, and unmarked columns under declared-only sort; proved on real PostgreSQL (non-C `en-x-icu` collation) and SQLite (`BINARY` and `NOCASE`) | generated only; all six ports |
| `duration/` | 2 | `field.duration` is a canonical ISO-8601 span on the wire under `"wire": { "durations": "iso" }`: write, read, refuse, and filter and sort as a span on every engine. Also carries `schema.postgres.sql` / `schema.sqlite.sql` / `schema.mysql.sql` | generated only |
| `rules/` | 19 | ADR-0066 through a generated service: a derived transition command and its derived permission name, a declared `@permission`, 401 `unauthenticated` with no actor and 403 `forbidden` with one, the three 409 codes (`invalid_transition`, `transition_condition_failed`, `state_managed` on update and create), a declared command and its declared error, a `@public` command and query, a claimed transition with no command of its own, and a hook's and the event hook's refusal rolling the write back; `settings/` runs `rules.lifecycle.create: any` and `rules.lifecycle.commands: all` and `none` over the same model | generated only, TypeScript only until each port's 1.3.0 service work |
| `operations/` | 12 | declared operations (ADR-0066 §1) mounted as thin shells over a hand-written body: a command and a query at their `binding.rest`, a derived path, input from the body or the query string, a keyed operation whose borrowed key is filled from the path, a command over a list of keys at the many-rows address and all or nothing, `400` `unknown_fields` and `validation` before the permission point, `403 forbidden`, a declared error as `409`, `204` for a command with no output, and an entity answer that leaves out its `@secret` member (one row and a list) | generated only; TypeScript, Java, Kotlin, Python, C# and Rust (ten of the twelve) |
| `guarded/` | 12 | derived CRUD permission points and the 401/403 refusal contract under `api.guard: required` (ADR-0066 Amendment 1, ADR-0067 §7): every entity verb (PUT included asks `update`), M:N traversal asking the target's `list`, read-only projection and view-backed report reads under their own names with writes staying `405 method_not_allowed` before any permission check, and TPH base and subtype verbs under each concrete name | generated only; all six ports wired |
| `guarded/row-check/` | 14 | the row check (ADR-0073): with `api.rowCheck` on the policy is asked again with the loaded row, so one person reads, changes, deletes and files one note and is refused another with `403`; a missing or hidden row stays `404`, and a list asks once. TypeScript only so far | generated only |
| `tenant/` | 30 | tenant scoping (ADR-0072): every read and write of a tenant's row carries the tenant of the signed-in actor, a reference and a junction stay inside one tenant, shared objects are read-only, and built-in rows are readable by everyone and writable by nobody; `401` with no actor, `403` with no tenant, `404` for another tenant's row. TypeScript only so far | generated only |

`meta.json` declares a single canonical `Author` entity in the `acme::blog`
package:

| Field        | Type             | Notes                                |
|--------------|------------------|--------------------------------------|
| `id`         | `field.long`     | `identity.primary @generation=increment` |
| `name`       | `field.string`   | `@required` + `@maxLength 100`       |
| `bio`        | `field.string`   | nullable + `@maxLength 1000`         |
| `createdAt`  | `field.timestamp`| `@required` + `@sortableDefaultOrder=desc` (carrier for `sort-default-order`) |

`source.rdb @table="authors"` — the URL segment per the cross-port grammar
is therefore `/api/authors` (lowercased + pluralized).

`seed.json` is applied fresh before every scenario (truncate-then-insert).
Scenarios that need an empty table opt in via `setup: { truncate: true }`.

## Scenario YAML shape

```yaml
name: <kebab-case-scenario-name>
description: >
  Free-text describing what behavior the scenario verifies.
setup:                     # optional
  truncate: true           # opt-in: empty the table before this scenario's requests
engines: [postgres, mysql] # optional, EXACT when present: only these engines run the file
                           # (postgres | mysql | sqlite | d1); absent = every engine the lane has
requests:
  - id: r1                 # stable id per request (referenced in test logs)
    method: GET            # GET | POST | PATCH | PUT | DELETE
    path: /api/authors?... # path + query string; runner prepends the base URL
    body:                  # optional; JSON-shaped; omitted for GET/DELETE
      name: "..."
    expect:
      status: 200          # exact HTTP status to assert
      body:                # one of: equals | row | rows | length | envelope | error (+field) | empty | hasId | ids | names
        ...
```

### Supported `body.*` assertions

| Key          | Meaning                                                                |
|--------------|------------------------------------------------------------------------|
| `equals`     | deep-equal the response body to the literal value                      |
| `length`     | the response body is an array of this length                           |
| `ids`        | the response body is an array; assert the `id` field of each, in order |
| `names`      | the response body is an array; assert the `name` field of each         |
| `row`        | the response body is an object; assert the listed keys match           |
| `hasId`      | the response body is an object containing a numeric `id`               |
| `envelope`   | the response body is `{ rows, total }` (set `rowsLength` + `total`)    |
| `error`      | the response body has `error: "<value>"`                               |
| `field`      | **only meaningful alongside `error`** — the envelope's `field` names the rejected filter/sort field. Declared as a sibling of `error` and checked inside that branch, because the `error` branch returns; a runner that checked it as an independent key would skip it whenever `error` matched first. |
| `issues`     | **only meaningful alongside `error`**, checked inside that branch like `field` — the envelope carries an `issues` array whose every entry has `code`, `path` and `message`, and each listed `{path, code}` is among them. `code` is Zod's name for the failure (`invalid_type`, `too_small`, `too_big`, `invalid_format`, `invalid_value`, `custom`); `message` is the port's own wording and never asserted. |
| `empty`      | the response body is empty / null (204 No Content)                     |
| `absent`     | the response body is an object or an array of objects; none of the listed keys is present on the object (or on any row of the array), not even as `null`. Inside `envelope: true`, checks the envelope's own keys (`total`, `next`); use `rowsAbsent` for the rows inside an envelope. |
| `rowsAbsent` | **only meaningful alongside `envelope: true`** — none of the listed keys is present on any row in `envelope.rows` (not even as `null`). |
| `fieldsEqual`| the response body is an object; assert the listed field names are all equal to **each other** (raw, field-vs-field — no literal, so timestamp non-determinism is a non-issue). Used by the `@autoSet` gate (#203/ADR-0045). |
| `fieldsNotEqual`| the response body is an object; assert the two listed fields **differ** from each other. Used by the `@autoSet` gate (e.g. after a PATCH, `autoCreatedAt` (onCreate, preserved) != `autoUpdatedAt` (onUpdate, bumped)). |
| `unset`      | the response body is an object; each listed key is **missing or `null`** on it. Used by the input scenarios (`input-server-owned-dropped`, `tph-input-server-owned-dropped`): a value the client was not allowed to set never reached storage, so it never comes back in the echo. Missing and `null` are both accepted because a port's row shape decides whether an unset column is present as `null`. |

Runners are responsible for normalizing `createdAt` (and any other
non-deterministic fields) before comparison. The keys listed above are
the only ones a runner must understand to be conformant.

A consequence worth stating: this corpus does **not** gate the SPELLING of a
`field.timestamp` on the wire (`docs/features/api-contract.md`, "Type
encodings"). No scenario asserts a timestamp literally, and the reference
servers store `createdAt` in whatever column type each port chose. The TS
generated routes shipped Postgres' output text (`2026-09-20 12:00:00+00`)
through a fully green corpus for that reason. TS now gates the spelling in
`server/typescript/packages/runtime-ts/test/timestamp-wire-pg.test.ts`.

## Filter operator coverage (FR-009)

The `filter-*` scenarios pin the 9 cross-port filter operators declared in
[`docs/features/api-contract.md`](../../docs/features/api-contract.md) under
the URL grammar `?filter[<field>][<op>]=<value>` (with bare `?filter[<field>]=<value>`
sugar = `eq`). Coverage:

| Scenario | Operator | Path |
|---|---|---|
| `filter-eq` | `eq` | `?filter[name][eq]=Ada%20Lovelace` |
| `filter-ne` | `ne` | `?filter[name][ne]=Ada%20Lovelace` |
| `filter-gt` | `gt` (numeric) | `?filter[id][gt]=2` |
| `filter-lt` | `lt` (numeric) | `?filter[id][lt]=3` |
| `filter-in` | `in` (comma-sep) | `?filter[name][in]=Ada%20Lovelace,Alan%20Turing` |
| `filter-like` | `like` (SQL `%` wildcard, URL-encoded `%25`) | `?filter[name][like]=A%25` |
| `filter-like-raw-percent` | `like`, wildcard sent as a RAW `%` | `?filter[name][like]=A%` |
| `filter-isnull-true` | `isNull=true` | `?filter[bio][isNull]=true` |
| `filter-and` | implicit-AND combinator across multiple `filter[...]` params | `?filter[name][like]=A%25&filter[id][gt]=1` |
| `filter-invalid-field` | error: unknown field → 400 `{"error":"invalid_filter_field","field":"unknown"}` | `?filter[unknown][eq]=x` |
| `filter-invalid-op` | error: op-subtype mismatch → 400 `{"error":"invalid_filter_op","field":"name"}` | `?filter[name][gt]=Ada` |
| `filter-invalid-value` | error: uncoercible value → 400 `{"error":"invalid_filter_value","field":"bio"}` | `?filter[bio][isNull]=maybe` |

Every filter/sort error envelope carries **`field`**, naming what was rejected
(see `docs/features/api-contract.md` → "Error response"). It is asserted here
rather than left optional because a member the corpus can neither require nor
forbid drifts silently: before this, one port sent it and four did not, and the
subset-matching assertions passed either way.

`gte` and `lte` are derivable from `gt`/`lt` + boundary value; the corpus pins
the 9 listed above to keep the matrix focused. Per the cross-port operator-
subtype matrix (`docs/features/api-contract.md`):

- **string** subtypes accept `eq`, `ne`, `in`, `like`, `isNull`
- **numeric / date / timestamp** subtypes accept `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `isNull`
- **boolean** subtypes accept `eq`, `isNull`

## How a port's runner works

Every per-port runner:

1. Loads `meta.json` and applies it as a fresh schema (via the port's
   migrate engine or hand-rolled DDL for ports that lack migrate).
2. Starts an HTTP server hosting the port's generated CRUD routes for
   `Author` mounted under `/api`.
3. For each scenario file in `scenarios/`:
   - Truncates + re-seeds `authors` from `seed.json` (or empties it when
     `setup.truncate: true`).
   - Walks `requests[]` in order, issuing each over HTTP via the port's
     test client (`fetch` against a listening Fastify, `HttpClient` against
     Kestrel, a raw HTTP/1.0 socket against an embedded Tomcat on the JVM,
     FastAPI `TestClient`).
   - Asserts the response status + body matches `expect`.
4. Tears down (postgres testcontainer, in-memory DB, etc.).

The runner's job is to **map** the cross-port assertion vocabulary
(`row` / `rows` / `envelope` / `error` / `empty`) onto its own port's
test-assertion idioms.

## Two runner lanes per port (hand-rolled reference + GENERATED artifact)

**All five ports** now drive the corpus through **two** lanes: a hand-rolled
reference server (the stable contract reference) **and** the port's **generated**
API artifact booted over HTTP. The generated lane is what proves the *deployed*
artifact — not a re-implementation — implements the contract. (Building these
lanes surfaced and fixed **10 real generated-API bugs** across the ports that
golden-snapshot tests never caught — e.g. C# filter dispatch throwing 500 on
every filter, Spring PATCH/PUT route stacking → PUT 405, timestamp binding
errors, Python error envelopes wrapped as `{"detail": ...}`.)

| Port | Generated artifact | Generated-lane harness | DB |
|---|---|---|---|
| TypeScript | `Author.routes.ts` + `drizzle-fastify` | `runGen` → dynamic-import → Fastify listening on a port + `fetch` | Testcontainers PG |
| C# (ASP.NET) | minimal-API routes + `AppDbContext` | Roslyn-compile → Kestrel `WebApplication` + `HttpClient` | Testcontainers PG |
| Java (Spring) | `@RestController` (`codegen-spring`) | `ToolProvider`-compile → embedded Tomcat (`TomcatHost`) over a real socket + in-memory repo behind the generated repo interface | in-memory |
| Kotlin (Spring) | `@RestController` (`codegen-kotlin`) | kotlin-compile-testing → embedded Tomcat (`TomcatHost`) over a real socket + in-memory H2 behind the generated `Table` | in-memory |
| Python (FastAPI) | `APIRouter` (`router_generator`) | `render_router` → import → `TestClient` + in-memory repo behind the generated DI dependency | in-memory |
| Rust (axum) | the `service-routes` crate over the generated service and `repository` store (`metaobjects-codegen/tests/api_contract.rs`) | `cargo meta gen` → `cargo build` of a probe → axum on a real socket + a raw HTTP client; `core`, `declared-sort`, `request-key-filters`, `write-through`, `extended`, `secret-fields`, `secret-fields/tph`, `list-query`, `text-sort-case`, `key-types`, `guarded` and `rules` only, the rest on the runner's ledger | SQLite in memory (plus real Postgres for `text-sort-case`) |

**Why the JVM generated lanes run a real Tomcat.** They used to drive the controller
through MockMvc, which hands it a request no servlet container ever built — and three
real defects lived exactly in that gap, invisible to every lane: Tomcat 400s a raw `[`
or `]` in a query before the controller runs; Tomcat drops a parameter holding a
malformed escape from the parameter map, so a Kotlin handler reading that map lost the
filter; and `java.net.URLDecoder` throws on the same raw `%`. `TomcatHost` (one per JVM
test module) serves the unmodified generated controller from an embedded Tomcat with
`relaxedQueryChars="[]"` — the documented adopter wiring for clients that send raw
brackets — and sends each scenario path verbatim over a raw HTTP/1.0 socket, because
`java.net.URI` cannot hold a raw `%`.

**Why some ports use a real DB and others in-memory:** TS and C# generate a
*complete* server (routes + generated persistence — Drizzle / `AppDbContext`), so
the whole generated stack runs against Testcontainers Postgres. Java / Kotlin /
Python generate the **controller/router** with a *consumer-supplied* persistence
seam (a repository interface / DI dependency MetaObjects intentionally leaves the
consumer to implement) — so the generated controller is the artifact under test,
hosted with a minimal in-memory repo behind that seam (real DB behavior is owned
by `persistence-conformance`). Each generated lane hosts the EMITTED
controller/routes **unmodified**; the in-memory repo (seam ports) is the only
hand-written piece.

Every generated lane lives beside its port's hand-rolled lane and runs under the
same per-port integration-tests lane of `scripts/ci-local.sh` — no separate opt-in.

### TS lanes (illustrative detail)

On the TypeScript port the corpus is driven by **two** lanes, both
against a Postgres testcontainer over HTTP, and by service lanes beside the second (item 3):

1. **Hand-rolled reference lane** (`test/api-contract.test.ts`) — a server the
   integration-tests package wires up directly. It is the stable reference
   implementation of the contract semantics; it does **not** exercise the
   codegen output.
2. **Generated-routes lane** (`test/api-contract-generated.test.ts`) — runs
   `codegen-ts`'s `runGen` to emit the real `Author.routes.ts` into a temp dir,
   then dynamically imports the **emitted** route file unmodified and mounts it
   on Fastify (the generated routes call `mountCrudRoutes` from
   `@metaobjectsdev/runtime-ts/drizzle-fastify`). This drives the SAME corpus
   over HTTP, so the deployed artifact — not a re-implementation — is what gets
   verified. (Building this lane surfaced and fixed real divergences between the
   generated routes / `drizzle-fastify` mount and the contract.)
3. **Service lanes** (`test/api-contract-service.test.ts`, `src/api-lane.ts`) — the
   generated service (ADR-0067 layer 4) behind its thin Fastify transport, and behind its
   Hono transport (layer 5). The `list-query/`, `api-settings/`, `enum-default/`, `jsonb/`
   and `duration/` corpora, the root corpus and `rules/` run on them, in both output layouts,
   on every engine the generated-routes lane runs for the corpus. D1 generates its service
   with `interactiveTransactions: false`. The `projection/`, `report/` (Postgres, MySQL, SQLite
   and D1), `write-through/`, `tph/`, `m2m/`, `decimal/` and `secret-fields/` corpora run on
   both service lanes too.

Both lanes live in `server/typescript/packages/integration-tests/test/` and are
run by the same `cd server/typescript/packages/integration-tests && bun test`
invocation, so whatever runs the TS integration-tests package gates both — no
separate opt-in.

**When this actually runs.** Four places:

- `pr-ci.yml` — on a **pull request**, for the ports it touches.
- `integration-tests.yml` — the full five-port Testcontainers matrix, on **tag push
  (`v*`)** and **manual dispatch** only. It is deliberately not on every push/PR: the
  matrix is expensive.
- `local-ci.yml` — on **push to `main`**, for the ports the lane selector picks, and
  **nightly** for all of them.
- `scripts/ci-local.sh` — locally, whose `integration-tests` steps run this corpus for
  every port.

It needs a Docker daemon and `--quick` skips it; `pr-ci.yml` runs it on the pull request
for every touched port (required to merge), and `scripts/integration-test.sh <port>` or
the flagless `scripts/ci-local.sh` stay available locally when you want to reproduce a run. See
[`docs/CONFORMANCE.md`](../../docs/CONFORMANCE.md) for the corpus x port matrix and
the per-port runner commands.

### Fan-out — COMPLETE (all 5 ports)

The generated-artifact lane now covers **all five ports** (see the table above);
the original TS-only gap is closed. Each port's deployed CRUD artifact is driven
over HTTP against this corpus alongside its hand-rolled reference lane.

## Adding a scenario

1. Drop a new `<name>.yaml` in `scenarios/`.
2. Make sure each per-port runner's allowed-scenarios list (or auto-discovery
   glob) picks it up.
3. If the scenario needs a new assertion shape beyond the table above, add it
   to **every** runner in lockstep — the corpus is the contract.

## Pass status per port

See [`docs/CONFORMANCE.md`](../../docs/CONFORMANCE.md) for the current
per-port pass count against this corpus.

## Why this is separate from `persistence-conformance/`

`persistence-conformance/` exercises the runtime metadata pillar end-to-end
through the persistence layer (filter operators, projections, view DDL).
`api-contract-conformance/` exercises the URL grammar + HTTP wire shape
above the persistence layer. A port can ship one without the other
(e.g. a port might land routes-only first), so they live in separate
corpora and are gated independently.
