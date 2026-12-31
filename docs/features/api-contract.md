# Cross-port REST API contract

The browser-side TypeScript client (`@metaobjectsdev/runtime-web` +
`@metaobjectsdev/react` + `@metaobjectsdev/tanstack`) is **universal**: it
ships with the React + TanStack runtime and the generated query hooks +
column defs, but it makes **no assumption about which language wrote the
backend**. Any HTTP server — TypeScript Fastify, Java Spring, Kotlin Spring,
C# ASP.NET, Python FastAPI — that speaks the URL grammar and JSON wire
format on this page can serve the same React app, with the same generated
hooks and grids.

This page is the contract. Implementations that pass it interoperate with
the TS client; implementations that don't, don't.

Throughout the doc the worked example is an `Author` entity in the
`acme::blog` package.

## What this is

The contract has two halves: the **URL grammar** (paths + query-string
shape) and the **wire format** (JSON request / response bodies). Both
halves are language-agnostic and stable across all six shipped
language ports. Every port ships a generated route implementation today
(see "Per-port route codegen status" below). That route code is a
[reference helper](own-your-codegen.md): it implements this contract on the
reference fixtures, and you eject it and own the copy when you need to change
it. The contract is what stays fixed.

## The `EntityFetcher` contract

The browser client never calls `fetch` directly. Every generated hook
delegates to a single `EntityFetcher` function pulled from React
context:

```ts
// from @metaobjectsdev/runtime-web
export type EntityFetcher = <T>(path: string, init?: RequestInit) => Promise<T>;
```

Responsibilities of the fetcher (supplied by the consumer's app, not
generated):

- Resolve the `path` argument (always starts with `apiPrefix`, e.g.
  `/api/author?...`) to a fully-qualified URL.
- Attach auth (cookies / bearer token / API key) per the app's policy.
- Parse the JSON response and return it typed as `T`. Return the text of an answer that is not
  JSON, so a list can download its CSV through the same fetcher.
- Surface non-2xx as a thrown `Error` (hooks rely on this for React Query's
  `error` state).

The fetcher is supplied once via `<EntityFetcherProvider fetcher={fetcher} baseUrl="/api">`
at the React tree root; every generated hook reads it via
`useEntityPathFetcher()` from `@metaobjectsdev/tanstack`, which prepends `baseUrl`
to the ENTITY-relative path the hook passes it. (`useEntityFetcher()` is a
deprecated alias — it rewrites paths too, which its name did not say, so handing it
an application-absolute path produces `<baseUrl>` + that path and a silent 404.)

## URL grammar

These are the routes a generated TanStack hook calls, **relative to the
client's base URL**. `apiPrefix` in `metaobjects.config.ts` mounts the
generated *server* routes; the *client* base is supplied once at runtime as
`baseUrl` on the fetcher provider. The two must agree, and saying so is the
app's job — see the policy section below.

### Routes per entity

| Verb | Path | Purpose |
|---|---|---|
| `GET`    | `/<apiPrefix>/<entity>?filter[...][...]=...&sort=...&limit=N&offset=N&withCount=1` | List (with filter / sort / pagination; the paging parameters are in [Sort + pagination](#sort--pagination), and `format=csv` is in [Entity and projection list export](#entity-and-projection-list-export-formatcsv)) |
| `GET`    | `/<apiPrefix>/<entity>/:id` | Get by id |
| `POST`   | `/<apiPrefix>/<entity>` | Create |
| `PATCH`  | `/<apiPrefix>/<entity>/:id` | Update (partial) |
| `PUT`    | `/<apiPrefix>/<entity>/:id` | **An alias of `PATCH`** — same handler, same partial semantics, in every port (see below) |

**`PUT` is not a full replace.** Every port routes `PUT` to the same update handler as
`PATCH`, so a field the body omits keeps its stored value under either verb, and an
explicit `null` clears it under either verb. The contract has always meant it that way
(the `update-patch-and-put` scenario gates that both verbs reach the update path); only
this table's wording used to say "replace". A client that wants replace semantics sends
every field. The TS mounts can restrict the update to one verb with
`updateMethod: "patch" | "put"`.
| `DELETE` | `/<apiPrefix>/<entity>/:id` | Delete |

### Other endpoints

| Verb | Path | Purpose |
|---|---|---|
| `GET` | `/<apiPrefix>/_meta` | Serves the loaded model's shape (entities, fields, types, validators, layouts) as JSON — a separate contract, see [`docs/features/metadata-api.md`](metadata-api.md) |

#### Operations and transitions (ADR-0066)

A generated service (ADR-0067) adds the routes of a model's rules: `POST
/<apiPrefix>/<entity>/{id}/<transition>` for each transition that derives a command, and each
declared command or query at its `binding.rest` method and path or its derived one. They answer
five codes of their own: 401 `unauthenticated` (the policy refused with no actor), 403 `forbidden` (the policy refused an actor), 409 `invalid_transition` (the row
is in no `@from` state), 409 `transition_condition_failed` (the `@condition` did not hold) and 409
`state_managed` (a write named a lifecycle field). A declared business error is 409 with its code.
Each is `{ "error": "<code>" }`. The rules are [business-rules.md](business-rules.md); the
`rules/` sub-corpus pins the answers, generated lane, TypeScript only until each port's 1.3.0
service work.

#### A tenant's rows: `tenancy` (ADR-0072)

Under `tenancy` in `.metaobjects/config.json`, the generated TypeScript service keeps every read and
write to the signed-in actor's tenant. Another tenant's row answers `404 { "error": "not_found" }`, a
request with no actor `401 { "error": "unauthenticated" }`, and an actor with no tenant
`403 { "error": "forbidden" }`. URLs do not change. The other ports refuse to generate data access
while it is set. The setting, and every answer, is [tenancy.md](tenancy.md); the shared scenarios are
[`fixtures/api-contract-conformance/tenant/`](../../fixtures/api-contract-conformance/tenant/).

#### Append-only objects: `@appendOnly` (ADR-0074)

An `object.entity` with `@appendOnly: true` (inherited through `extends`) keeps its reads and its
`POST` create across all six languages. Its `PATCH`, `PUT` and `DELETE` routes answer
`405 { "error": "method_not_allowed" }`, and its update, delete and lifecycle transitions are not
generated. See [append-only objects](audit.md#append-only-objects); the shared scenarios are
[`fixtures/api-contract-conformance/append-only/`](../../fixtures/api-contract-conformance/append-only/).

#### Guarded CRUD routes: `api.guard` (ADR-0066 Amendment 1)

Under `"api": { "guard": "required" }` in `.metaobjects/config.json`, every derived CRUD route
is a permission point asking the project's policy for `<package>.<Entity>.<verb>` (`list`,
`get`, `create`, `update`, `delete`; `PUT` asks `update`) with the permission name and the actor
— never a row, unless [`api.rowCheck`](#one-record-at-a-time-apirowcheck-adr-0073) is on:

- A read-only projection or view-backed report asks `list` (and `get` when keyed) under its own
  name; write verbs on projections and reports still answer `405 { "error": "method_not_allowed" }`
  before any permission check.
- A many-to-many traversal route (`GET /<source>/{id}/<relation>`) asks the target entity's
  `list` permission.
- A single-table inheritance (TPH) subtype route asks under the subtype's own concrete entity
  name (`<package>.<Subtype>.<verb>`), and polymorphic base routes ask under the base's name.
- On any permission point (derived CRUD, derived transition commands, or declared operations), a
  refusal with **no actor** answers `401 { "error": "unauthenticated" }`, and a refusal **with an
  actor** answers `403 { "error": "forbidden" }`. `@public` operations still skip the policy.
- `"api": { "guard": "open" }` leaves derived CRUD routes unguarded silently; omitting `api.guard`
  keeps open behaviour for existing projects while `verify` advises `WARN_ROUTES_UNGUARDED`.

- Every port's `init` (`meta init`, `cargo meta init`, `dotnet meta init`, `mvn metaobjects:init`,
  `metaobjects init`) writes `"api": { "guard": "required" }` for a new project. Under `required`,
  the generated mount requires a policy and an actor resolver (TypeScript and C# fail to compile
  without them, Spring fails to start, FastAPI raises `TypeError` at import, and Rust's router
  requires an `ActorSource`), and the OpenAPI document carries `security`, `401` and `403` on every
  guarded route.

Contract and shared scenarios:
[`fixtures/api-contract-conformance/guarded/`](../../fixtures/api-contract-conformance/guarded/)
(generated lane, all six ports wired: TypeScript on flat Fastify, flat Hono, service Fastify and
service Hono; Rust; C# on the generated guarded `routes` and `service`, see
[the C# port](../ports/csharp.md#declared-operations-and-guarded-crud--service-service-routes-and-apiguard);
Java and Kotlin on the generated guarded Spring controllers and `service`; Python on the generated
`service` and `routes` in both output layouts),
[`fixtures/contract-conformance/guarded/`](../../fixtures/contract-conformance/guarded/) for the OpenAPI document, and
[`fixtures/security-tests-conformance/`](../../fixtures/security-tests-conformance/) for the generated HTTP security test suite (`security-tests`, wired in all six ports: TypeScript, C#, Java, Kotlin, Python and Rust; Rust/axum omits route inventory).

#### One record at a time: `api.rowCheck` (ADR-0073)

The questions above carry no row, so a policy cannot let an author edit their own note and refuse
someone else's. Switch the row check on and it can:

```json
{ "api": { "guard": "required", "rowCheck": "on" } }
```

It is `"off"` when absent, and `"on"` needs `"guard": "required"`. A route for one record then asks
the same `policy` twice. The first question is the one above, with no row. The second comes after the
row is read:

```ts
const policy: Policy<Actor> = {
  allows: (permission, actor, row, input) => {
    if (!holds(actor, permission)) return false;            // both questions
    if (permission === "acme::notes.Note.update" && row !== undefined) {
      return (row as Note).authorId === actor.id;           // the second one
    }
    return true;
  },
};
```

Answer the question with no row from the permission alone, because it is also the only one a list
asks. A policy that never looks at the row answers as it did before.

| Route | The second question gets |
|---|---|
| `GET /{id}`, a projection's included | the row |
| `PATCH` and `PUT /{id}` | the row before the change, and the validated change as the input |
| `DELETE /{id}` | the row |
| A transition, or a declared operation that finds its target by key | the row, and the input if it has one |
| A declared command that takes a list of the target's keys | each row in turn, and the input; one refusal refuses the whole request |
| `POST` | no row; the validated input |

- **Order.** Permission, then the row. A missing row, or one `tenancy` hides, answers `404`. An
  invalid body answers `400`. Then a row the policy refuses answers
  `403 { "error": "forbidden" }`, before the state of a lifecycle is checked (`409`) and before any
  hook, body or write runs.
- **One transaction.** A write reads the row under a lock and asks inside the transaction that
  writes. When the object also declares a read-only view (an extended object or write-through
  entity), update, delete, transitions and keyed commands lock the base table row and then read
  the row through that read source in the same transaction, so the policy sees the joined and
  derived fields on every verb. With `serviceFile({ interactiveTransactions: false })` (Cloudflare
  D1) there is none, so the row the policy saw can be out of date by one concurrent write; the
  generated file says so.
- **Hooks.** With the setting on, a create or update body is validated before the before hook runs,
  so a hook can no longer complete a body that is invalid without it. What the hook changes is
  validated again, and the policy is not asked about it.
- **Lists are not narrowed.** A list, a search, a report and a many-to-many traversal ask once, with
  no row, and return every row they would have returned before.
- **`@public` operations** ask neither question.
- **Use the service.** `serviceFile()` with `serviceRoutesFile()` or `serviceRoutesHonoFile()` asks
  the second question. `routesFile()` and `routesFileHono()` hand their policy no row, so with the
  setting on they refuse an object that has a route for one record.
- **Generated tests.** `securityTests()` adds a case for each such route that addresses one row: a
  row the policy refuses answers `403`. A command over a list of keys gets no such case yet. Your harness gains `rowCheck`, which names a refused and an allowed row per entity;
  answer `null` for an entity your policy has no row limit for. On a derived `GET /{id}` the allowed
  row must answer `200`; on a keyed declared `GET` operation any non-`401`, non-`403`, non-`5xx`
  answer passes so a hand-written body may rightly answer `404` or `409`. For declared operations
  with an `@inputRef`, the generator builds sample input from required fields, length, numeric range
  and precision, formats (`email`, `hostname`, `uri`, dates), enums, and array bounds, and checks
  plain candidates against any declared pattern; a pattern none of them matches, or a cross-field
  validator the plain sample breaks, is emitted as `test.skip` naming the operation and reason
  rather than failing with `400` or passing silently.
- **Over the `iam` library**, give `iamPolicyFile()`'s policy your limit as
  [`allowsRow`](libraries.md#iam-the-generated-policy).

TypeScript only so far. In the other languages every generator that writes data access refuses to run
while the setting is on. The shared scenarios are
[`fixtures/api-contract-conformance/guarded/row-check/`](../../fixtures/api-contract-conformance/guarded/row-check/).

#### The `<entity>` segment

`<entity>` is the **entity name** `snake_case`d and then pluralized. One rule, the
same in all six ports, and derived from the NAME — never from the physical
`@table`. An object that declares `@collectionName` (or a project that configures
`naming.collections`) names its segment instead, in every port; the rule and what
each port names with it live in
[physical-naming.md](migrations/physical-naming.md#collection-names).

| Name | Segment | Why |
|---|---|---|
| `Author` | `authors` | a single regular word takes `s` |
| `PostCategory` | `post_categories` | multi-word: the capitals carry the word boundary |
| `Address` | `addresses` | ending `s`/`x`/`z`/`ch`/`sh` takes `es` |
| `Category` | `categories` | consonant + `y` becomes `ies` |
| `Day` | `days` | a VOWEL before the `y` does not |
| `HTTPServer` | `http_servers` | a run of capitals stays together until the final one that begins a word |
| `Stats` | `stats` | already-plural (a final `s` NOT preceded by s/u/i/a) is left unchanged |

The same rule serves an `object.projection`, so `OrderSummary` is at
`/order_summaries` whether it is an entity or a projection.

> **Already-plural names don't double.** An entity whose name is already a
> plural noun — `Stats`, `Settings`, `Series` — used to be served at
> `/statses`, `/settingses`, `/serieses`. The pluralizer now treats a final
> `s` as already-plural unless the character before it is one of s/u/i/a
> (which still keeps `Status` → `/statuses`, `Address` → `/addresses`,
> `Alias` → `/aliases` pluralizing normally — those endings are a genuinely
> singular word, not an already-plural one). This is the API/code-surface
> rule only: a sourceless entity's DEFAULT PHYSICAL table name is a
> **separate, intentionally unchanged** derivation, so an adopter's existing
> database never sees a migration propose a rename for an already-plural
> entity it didn't touch. `fixtures/naming-conformance/` gates both rules,
> for the same input set, in every port.

Generated TS hooks read `$path` from the entity-constants file, so the client and
the server agree on the path segment without hand-coordination.

> **This changed.** Each port used to spell this differently, and they only agreed
> on single regular words like `Author` — which is every collection base the
> corpus had, so every lane was green while `OrderSummary` was served at four
> different URLs: `/order_summaries` (TS entity), `/order-summaries` (TS
> projection), `/ordersummaries` (C#) and `/ordersummarys` (Java, Kotlin,
> Python). If your entity names are all single regular words, nothing moves. If
> any is multi-word or takes an irregular plural, **its collection URL changes**
> and clients must follow. `fixtures/api-contract-conformance/m2m/`'s
> `PostCategory` now gates it in every port, on both lanes.

### Filter operators (9)

Filters use a **bracketed qs** shape: `filter[<field>][<op>]=<value>`.
A bare value (`filter[<field>]=<value>`) is sugar for `eq`. Multiple
filters AND together.

> **`filter[or]` / `filter[and]` nesting, `?search` and the refusals that go with them are part
> of the contract** since 1.3.0 — see "The list query: search, combinators and refusals" below.

| Operator | Strings | Numbers / Dates | Booleans |
|---|---|---|---|
| `eq`, `ne`, `isNull` | yes | yes | yes (eq + isNull only) |
| `in`, `like` | yes | `in` only | – |
| `gt`, `gte`, `lt`, `lte` | – | yes | – |

The operator set is gated by field subtype in the generated
`<Entity>FilterAllowlist`. A request with an operator that the field
subtype doesn't support → HTTP 400. The operator list is a Tier 1
cross-port invariant — every port's parser must implement these nine
and only these nine.

**`like` is case-SENSITIVE SQL LIKE**
([ADR-0049](../../spec/decisions/ADR-0049-filter-like-is-case-sensitive-sql-like.md)):
in the author-supplied pattern, `%` (any run) and `_` (any
single character) are the only wildcards, there is no `%`-wrapping and no
case folding — identically on every port and every engine. **Backslash
escape:** a backslash (`\`) makes the immediately following `%`, `_`, or `\`
a plain literal character (`\%`, `\_`, `\\`); a backslash before anything
else, or at the end of the pattern, is a plain backslash; an unescaped `%`
or `_` keeps its wildcard meaning. Every server passes the escape character
to the database explicitly (or lowers to SQLite `GLOB` with the same rule)
and in-memory drivers follow the same rule. Engines whose
native LIKE is not case-sensitive are lowered around, not deferred to: on
SQLite/D1 (whose built-in LIKE folds ASCII case) the TS runtime lowers
`like` to GLOB with an exactly-translated pattern; on MySQL, whose LIKE follows the column's
collation, the comparison names `utf8mb4_bin`. Case-insensitive
matching is deliberately NOT in the operator vocabulary (FR-009 §7 /
ADR-0036 reserve `ilike` as a future additive operator, gated on real
consumer demand); until then, normalize case in the data or the pattern —
or use `?search`, which IS case-insensitive (and keeps its own unescaped
behaviour).

### The list query: search, combinators and refusals

Until 1.3.0 these were TypeScript-only extensions. **They are now part of the contract**, with
TypeScript's wire names unchanged. Two corpora hold every port to them:

- [`fixtures/list-query-conformance/`](../../fixtures/list-query-conformance/) — the parse.
  A query string goes in, and a filter tree or the named 400 body comes out, with no server
  and no database. It also pins the order faults are reported in.
- [`fixtures/api-contract-conformance/list-query/`](../../fixtures/api-contract-conformance/list-query/)
  — what a parsed query matches in a real store, over HTTP, in the generated lane: search
  ignores case and `like` does not, plus or/and, the nesting cap, bare fields, paging past 50,
  and the body, id and constraint refusals below.

The decision is recorded in [ADR-0068](../../spec/decisions/ADR-0068-list-query-cross-port-contract.md).

**Conformance status:** All six ports — TypeScript, C#, Java, Kotlin, Python and Rust — pass
both corpora against real databases ([`docs/CONFORMANCE.md`](../CONFORMANCE.md)).

| Behaviour | What it does |
|---|---|
| `?search=<term>` | ORs a case-INSENSITIVE substring match (`%term%`) across the entity's `@filterable` text fields whose operator band includes `like`. That is plain strings and string-backed enums; it excludes a uuid or other formatted string and an int-backed enum, whose columns have no text match. It is deliberately looser than the case-sensitive `like` operator, because it is a human search box: ILIKE on Postgres, LIKE on SQLite, `LOWER() LIKE LOWER()` on MySQL. An empty `search` is no search. With `withCount`, the total counts the rows the search and filter match |
| `filter[or][N]` / `filter[and][N]` | Boolean combinators, nesting recursively. Branches are taken in index order, not the order sent. A combinator with one branch is that branch. Conditions side by side (`filter[a][eq]=1&filter[or][0]…`) AND together. A branch that names no field (`filter[or][0]=x`) or an `or` that is not a list → `400 { "error": "invalid_filter_value", "field": "or" }` |
| filter nesting-depth cap | Five levels of `or`/`and` are served; the sixth → `400 { "error": "filter.nesting_too_deep", "limit": 5 }`. A query-string parser has to be able to reach the cap: `qs`'s default depth of 5 keeps the sixth bracket pair as part of the key, so before 1.3.0 an over-deep TypeScript filter answered an unknown field named `[0][a][eq]` |
| leading-wildcard gating | A `like` pattern starting with an **unescaped** `%` → `400 { "error": "filter.leading_wildcard_disallowed", "field": "<field>" }`. An escaped leading `\%` is allowed and matches rows starting with a literal `%` |
| bare field parameter | `?priority=low` where `priority` is in the allowlist → HTTP 400 `{ "error": "filter.bare_field", "field": "priority", "expected": "filter[priority][eq]=low" }` instead of silently returning every row. A bare parameter named after a field of the entity that is NOT filterable (a column of the table or view the mount reads, off the allowlist) → HTTP 400 `{ "error": "filter.bare_field", "field": "kind", "filterable": false, "expected": "a filterable field — \"kind\" is not @filterable", "allowed": [<the filterable fields>] }` — declare `@filterable: true` on the field to filter by it. Any other unknown parameter (a cache-buster, a tracking tag) is still ignored, and the reserved list parameters (`filter`, `sort`, `limit`, `offset`, `search`, `withCount`, `withMore`, `withNext`, `after`) are never claimed |
| filter-value format check | a comparison value (`eq`/`ne`/`gt`/`gte`/`lt`/`lte`, and every element of an `in` list) that cannot be the field's type → HTTP 400 `{ "error": "invalid_filter_value", "field": "publishedOn", "op": "gte", "expected": "date (YYYY-MM-DD)" }` instead of reaching SQL, where SQLite compared the text and silently returned `[]` and Postgres failed the cast. Checked per field: `field.date` (a real calendar day), `field.time` (`HH:MM[:SS[.fff]]`), `field.timestamp` (a date, optionally with a time and a `Z`/offset), `field.uuid` (`8-4-4-4-12` hex), `field.enum` (a declared member — the response adds `allowed`), numbers (an empty value is not `0`; on `field.int` / `field.long` / `field.currency` a fractional value such as `40.5` → `"expected": "integer (a whole number)"`) and booleans. A timestamp value whose offset arrived as a space — `…T00:00:00+00:00` sent unencoded, where `+` decodes to a space — adds `"hint"` saying to URL-encode the `+` as `%2B` or to use `Z`. A comparison value on a `field.timestamp` that is not `@localTime` is compared as an instant in the stored UTC spelling: a zoned value at its instant, a zoneless one read as UTC and a date alone as midnight UTC — the same rule the generated insert/update schemas store such a field by (`"2026-10-06"` is stored as `2026-10-06T00:00:00Z`: the canonical wire spelling, no fraction when it is zero; a value already spelled `YYYY-MM-DDTHH:MM:SS[.f]Z` is kept byte-for-byte), because SQLite and D1 compare the text; an `@localTime` value is kept as sent on both paths. The generated `<Entity>FilterAllowlist` carries the `format` / `enumValues` / `instant` / `integer` this needs; an allowlist generated before them still has a temporal value checked against all three temporal formats and an enum checked against the Drizzle column's own members. Before 1.3.0 only TypeScript refused a malformed comparison value; the other ports passed it through to the database |

**Leading-wildcard gating is fail-closed with no metadata opt-in.** The
generated filter allowlist refuses an unescaped leading `%` on every field, because an unanchored LIKE
(`"%@example.com"`) cannot use a btree index; an escaped leading `\%` (`"\%off%"`) is anchored on a literal `%` and is allowed. The runtime honours a per-field opt-in
(`leadingWildcard: true` in TypeScript's `<Entity>FilterAllowlist`), but codegen never emits
it. To opt a field in, own the generator that writes the allowlist: `meta eject entity` copies
it into your repo with its templates, and `codegen/templates/filter-allowlist.ts` is the one to
change. An edit in the generated allowlist itself is merged on the next `meta gen`, but
`meta verify --codegen` reports it, and fails on it if `verify.handEdits` is `fail`. There is
deliberately no `@`-attribute for this (ADR-0037/ADR-0023): it is a property of the generated
route, not metamodel semantics.

#### Filters the generated screens send

The generated screens read a referenced record with `filter[<primary key>][in]`, and filter a
related list and its "See all" by the parent. Every port's generated filter allowlist —
TypeScript, C#, Java, Kotlin, Python and Rust — therefore accepts, besides the `@filterable`
fields, `eq` and `in` (and no other operator) on an `object.entity`'s:

- single-field primary key (`identity.primary` with one field);
- reference fields that a to-many relationship (`@cardinality: "many"`, without `@through`) of
  another entity points back through.

Nothing else widens. An ordinary unmarked reference field with no to-many relationship pointing
back through it stays refused (`400 invalid_filter_field`), another operator on a request key is
refused (`400 invalid_filter_op`), a credential (`@secret: true` or `view.password`, including a
column a sibling single-table subtype marks as a credential) is never added, and projections and
reports are unaffected. `?search=` and `?sort=` still read only `@filterable` and `@sortable`
fields, permissions, row rules and tenancy apply to the request as to any other, and a
`@filterable` field keeps all its operators.

Shared scenarios: [`fixtures/api-contract-conformance/request-key-filters/`](../../fixtures/api-contract-conformance/request-key-filters/)
(generated lane, all six ports).

The **`in`-list size cap** (reject an `in` list longer than 100 → HTTP 400) is a
safety limit, not a feature, and every port enforces it: TypeScript
(`DEFAULT_MAX_IN_LIST` in the `runtime-ts` list parser), Python (`MAX_IN_LIST`),
Java (`FilterParser.MAX_IN_LIST`), C# (`ListQueryParser.DefaultMaxInList`) and Kotlin (a generated
file-private constant that matches the TypeScript default).

### Error responses for a bad request or a failed write

Before 1.3.0 these were TypeScript-only. They are now part of the contract, and
`api-contract-conformance/list-query/` sends each one (`invalid-json`, `invalid-id`,
`pagination-invalid-value`, `constraint-violation`). All of them use the contract's
`{ "error": "<code>" }` envelope. In TypeScript they come from the mount helpers
(`@metaobjectsdev/runtime-ts/drizzle-fastify`, `/fastify` and `/hono`) and apply only to the
routes those helpers mount: an adopter's own routes, and a Fastify `setErrorHandler` or Hono
`onError` the adopter installed, answer exactly as they did before.

| Response | When |
|---|---|
| malformed JSON body | a `POST`/`PATCH`/`PUT` body that does not parse as JSON (an empty body sent as `application/json` included) → HTTP 400 `{ "error": "invalid_json" }`. An EMPTY body on a method that takes none (`GET`, `DELETE`, `HEAD`) is accepted even when the request declares `content-type: application/json`, as many clients do on every request; a non-empty `DELETE` body is still parsed. Before, Fastify answered its own `{ "statusCode": 400, "code": "FST_ERR_CTP_INVALID_JSON_BODY", … }` and Hono a Zod `validation` error about a missing object |
| malformed id | a `:id` the key column cannot hold (a malformed uuid on a Postgres uuid key, a non-numeric id on an integer key, or numeric text that is not the canonical spelling of a number, such as `0x1` or `1e0`) → HTTP 400 `{ "error": "invalid_id" }` on GET, PATCH, PUT and DELETE. A malformed uuid in a POST or PATCH body's foreign key → HTTP 400 `{ "error": "validation" }`, from the insert/update schema's `8-4-4-4-12` hex check. Postgres used to answer 500 for both. The TypeScript, Java and Python ObjectManagers apply the numeric rule to a key passed as text to `findById`, `update`, `delete` and `load`: an optional `-` and ASCII digits with no leading zero (a decimal key may add `.` and digits), and no exponent, hex, plus sign, whitespace or negative zero, so the caller passes the decimal spelling. A string or uuid key is untouched |
| malformed page bound | a `?limit=` or `?offset=` that is not a non-negative integer (`abc`, `-5`, `1.5`, an empty value) → HTTP 400 `{ "error": "pagination.invalid_value", "param": "limit", "value": "abc", "expected": "a non-negative integer (0 or more)" }`. Before, a non-numeric bound was dropped (every row came back) and a negative or fractional one reached SQL. An entity or a projection with declared columns enforces a default ceiling of 1000 rows unless the project sets `api.pagination` (see "A page size is a project setting" below, which answers `limit_too_large`); an opaque view (no declared columns, served by raw SQL) pages to at most 1000 rows, so there a `limit` above 1000 is refused too, with `"expected": "an integer from 0 to 1000"` (it used to be clamped silently). The same answer comes from the Drizzle mounts and the ObjectManager Fastify mount. The corpus pins it on an entity (`list-query/pagination-invalid-value`) and on a report (`report/bad-page-bound`, where `limit=0` is refused too) |
| database constraint violation | a write the database itself rejects → `{ "error": "constraint_violation", "constraint": "<kind>" }`, HTTP **409** for `unique` and `foreign_key` (a conflict with another row) and HTTP **400** for `check` and `not_null` (the request's own value), per the status rule under "Error response". The body names the constraint KIND only — never the SQL, the table or the bound values. A `CHECK` the model derives (an enum, a `validator.numeric`/`length`/`regex` range) is normally refused earlier by the route's own validation, as the corpus's `{ "error": "validation" }` 400; this row is the database's backstop |
| schema validation failure | a body that fails the insert/update schema → HTTP 400 `{ "error": "validation", "issues": [...] }` (see "A validation error lists every issue" below). In TypeScript each issue is as Zod reports it **minus `pattern`**: Zod 4 attaches a failed `.regex()` check's source there, which for a generated `field.date` / `field.time` / `field.timestamp` check is a ~300-character calendar regex (and an authored `validator.regex` pattern is the server's to keep). The generated temporal checks carry a short `message` naming the expected format instead (`"must be an ISO date (YYYY-MM-DD)"`) |
| unexpected server error | anything that is not a filter, validation, not-found or constraint answer — a query against a column the database no longer has, a driver failure → HTTP 500 `{ "error": "internal" }`, the code the cross-port reference servers already use (the 5xx body is otherwise implementation-defined; see "Error response"). The body names no SQL, table, column or bound parameter; the full error goes to the server log (`console.error`). Before, Fastify's default handler echoed the driver message, which for Drizzle is the query text and its parameter values |

How each TypeScript framework scopes it: on Fastify, the helpers pass a **route-level**
`errorHandler` in the options of each route they register (Fastify applies it to
that route only). A deliberate 4xx raised on such a route — an auth `preHandler`'s
401, schema validation, 413, 415 — is rethrown to the enclosing scope's handler
untouched, and an `errorHandler` you pass in `routeOptions` replaces the helpers'
own. Hono has no per-route handler (`app.onError` is app-wide), so the helpers wrap
each handler they register instead; an `HTTPException` is rethrown to your
`onError`.

### Sort + pagination

- `sort=<field>[:asc|desc[:insensitive|sensitive]][,...]` — up to **3** comma-separated sort keys
  (since 1.4.0; [ADR-0068 Amendments 1–2](../../spec/decisions/ADR-0068-list-query-cross-port-contract.md#amendment-1-2026-12-25--140-list-additions-and-six-port-completion)).
  A fourth key answers `400 { "error": "sort.too_many_keys", "limit": 3 }`. Each field must appear
  in `<Entity>SortAllowlist` and may appear at most once — a repeated field answers
  `400 { "error": "invalid_sort", "field": "<field>", "expected": "each field at most once", "allowed": [...] }`.
  TypeScript and Rust sort only declared fields as shipped (`@sortable: true`, or
  `@filterable: true` with no `@sortable`). C#, Java, Kotlin and Python sort every scalar field
  that is not a credential by default, and each provides an opt-in declared-only setting
  ([`RoutesSort.Declared`](../ports/csharp.md#which-fields-a-list-sorts-on) in C#,
  `listSort=declared` in [Java](../ports/java.md#which-fields-a-list-sorts-on) and
  [Kotlin](../ports/kotlin.md#which-fields-a-list-sorts-on), and `sort: declared` in
  [Python](../ports/python.md#which-fields-a-list-sorts-on) — see
  [keeping-lists-small.md](keeping-lists-small.md#limit-sorting-to-marked-fields)).
- **Text sort case (`:insensitive` | `:sensitive`).** An optional third segment on a sort key
  controls letter-case ordering independently of the database's collation
  ([ADR-0068 Amendment 2](../../spec/decisions/ADR-0068-list-query-cross-port-contract.md#amendment-2-2026-12-26--text-sort-case-textsortcase)):
  - `:insensitive` ignores the case of A to Z and other letters follow by code point
    (`LOWER(col COLLATE "C")` on PostgreSQL, `LOWER(col) COLLATE BINARY` on SQLite, a `REPLACE` of
    each of A to Z under `utf8mb4_bin` on MySQL) — `apple, Apricot, banana, Banana`, with ties
    settled on the next sort key and finally on the primary identity ascending.
  - `:sensitive` orders by code point (`col COLLATE "C"` / `COLLATE BINARY` / `COLLATE utf8mb4_bin`)
    — `Apricot, Banana, apple, banana`.
  - **Allowlist gating.** A route accepts a mode only when a `layout.dataGrid` on that entity
    declares `@textSortCase` with that exact value AND the field is a sortable text column
    (`field.string` without `@dbColumnType` `uuid`/`jsonb`, `field.uri`, or a string-backed
    `field.enum`). Any undeclared mode, unknown or non-lowercase value, mode on a non-text field
    (number, date, uuid, int-backed enum), omitted direction (`name::insensitive`), or extra
    segment answers `400 { "error": "invalid_sort", "field": "<field>", "expected": "sort=<field>:asc|desc", "allowed": [...] }`.
    Omitting the third segment keeps the database's default sort order unchanged.
  - **Keyset paging (`withNext` / `after`).** The cursor comparison uses the exact same sort
    expression as `ORDER BY`, preserves nulls-as-larger semantics, and includes each key's text
    case mode in the marker signature so a marker cut under one mode is refused under another
    (`400 pagination.invalid_value`).
  - Guarded cross-port by `fixtures/list-query-conformance/` and
    `fixtures/api-contract-conformance/text-sort-case/`.
- **Identity tie-break.** Every keyed list (entities and keyed projections) appends its primary
  identity field(s) last — unless already named in `sort` — ascending, whatever the direction of the
  requested keys. A single sort key produces the same primary order as before and only settles ties
  deterministically so pages never overlap.
- `sort=<field>` — the `:asc|desc` half is OPTIONAL, and when omitted the
  direction comes from that field's `@sortableDefaultOrder`, defaulting to
  `asc` for a field that declares none. An order the caller DOES supply always
  wins: the declaration fills in a missing direction, it never overrides a
  present one. Applies per named field, so `?sort=name` on a model where
  `createdAt` declares `desc` still sorts `name` ascending.
  Guarded cross-port by the `sort-default-order` scenario
  (`fixtures/api-contract-conformance/scenarios/`), whose three arms cover the
  declared field, an explicit order beating it, and an undeclared field falling
  back to `asc`.
- <a id="null-ordering"></a>**Null ordering — nulls sort as larger than any value, on every
  engine.** `sort=<field>:asc` puts null rows last and `sort=<field>:desc` puts them first, in
  every port (TypeScript, C#, Java, Kotlin, Python), on every engine each supports
  (Postgres, SQLite and D1, MySQL), for entity lists, projections and served reports alike. That
  is Postgres's own default; a bare `ORDER BY col` put nulls first ascending on SQLite and
  MySQL, so the same request used to answer a different order per engine. Each port now pins
  it: native `NULLS LAST` / `NULLS FIRST` where the engine has the clause, a leading
  `col IS NULL` key (or the ORM's equivalent) where it does not. Guarded cross-port by the
  `sort-null-ordering` scenario (`fixtures/api-contract-conformance/report/scenarios/`), an
  ascending and a descending sort over a column with a null row.
- **Known limit — enums sort by stored value, not declared order.** A
  string-backed `field.enum` sorts alphabetically (`high` < `low` < `medium`
  < `urgent`), not in `@values` order; an int-backed (`@intValueMap`) enum
  sorts by its mapped integers. To sort by declared order, back the enum with
  an `@intValueMap` whose integers follow that order.
- **Two rules govern every list route** (entity lists, projections, reports and many-to-many
  traversals), held by the shared API conformance corpus in every port:
  1. **Every list has a limit.** No list route returns an unbounded number of rows.
  2. **No list is cut without a sign.** A route either pages explicitly (`limit` / `offset`, or the
     documented 50-row default page on entity and projection lists) or returns the complete set up
     to its ceiling and refuses any larger set with a `400` naming the ceiling — never silently
     truncating a response the caller thinks is complete.
- `limit=N` — page size.
- `offset=N` — page offset. Both are non-negative integers, and anything else is refused
  with `400 pagination.invalid_value` (see "Error responses for a bad request or a failed write").
- **A report is the exception: one cap in every port.** A served `object.report` list returns every
  row when `limit` is omitted, up to 10,000 (a generator option), and answers
  `400 { "error": "report_too_large", "maxRows": N }` for one row more, or for a `limit` above the cap.
  A `limit` below 1, a negative `offset` or a value that is not an integer is
  `400 { "error": "pagination.invalid_value", "param": "limit" | "offset", "value", "expected" }` on
  a report in every port. See [reporting.md](reporting.md#how-a-report-is-served).
- **A report list can be exported: `?format=csv|json|xml`.** See
  [Report export](#report-export) below. Without `format` the response is byte-identical to the list
  route described here.
- **A page size is a project setting: `api.pagination`.** In `.metaobjects/config.json`:

  ```json
  { "api": { "pagination": { "defaultLimit": 50, "maxLimit": 1000 } } }
  ```

  With it set, a generated entity or projection list with `limit` **omitted** answers the first
  `defaultLimit` rows, and an explicit `limit` above `maxLimit` answers
  `400 { "error": "limit_too_large", "maxLimit": N, "message": "At most N rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit." }`.
  The request is refused, not clamped:
  a client that asked for more than the server serves is told so rather than handed a short page
  it cannot tell from the end of the list. A negative `limit` answers the malformed-bound
  envelope above (`pagination.invalid_value`) in every port, so it never reaches a store that
  reads `LIMIT -1` as no limit (SQLite). The generated C# routes also answer that envelope for a
  `limit` or `offset` that is present but not a whole number (`limit=abc`, `offset=x`) instead of
  serving the default page; TypeScript does the same, Java and Kotlin answer Spring's type-mismatch
  400 and Python FastAPI's 422, so the corpus pins only the negative limit on entity lists.
  `limit=0` is a page of zero rows, not "no limit" (`api-settings/limit-zero`). `offset` and `withCount=1` page past the default as
  usual, with `total` counting every row. `meta init` writes the block above for a new project;
  both sizes must be positive whole numbers (`50.0` reads as `50`) no larger than 2147483647, and
  `defaultLimit` may not exceed `maxLimit`; a block that breaks a rule is refused when the config
  is read, in every port (shared cases: `api-settings/config-blocks.json`). A report
  keeps its own row cap (above) and an opaque view its 1000, whatever the setting says.

  **Many-to-many traversal lists (`GET /<source>/{id}/<relation>`) share the ceiling, never
  cut silently, and accept `limit` and `offset`.** Ordered stably by the target entity's primary
  key ascending:
  - With `limit` omitted, the route returns the whole related set up to `api.pagination.maxLimit`
    (1,000 by default). To detect a larger set without loading every row, the store is asked for
    `maxLimit + 1` rows; if more than `maxLimit` rows exist, the route answers
    `400 { "error": "limit_too_large", "maxLimit": N, "message": "At most N rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit." }`.
  - With `limit` and/or `offset` supplied, the route returns that page in target primary-key
    ascending order (`limit=0` returns `[]`). An explicit `limit` above `maxLimit` answers the
    same `400 limit_too_large`; a negative or non-integer `limit` or `offset` answers
    `400 pagination.invalid_value`.
  - Guarded in TypeScript, C#, Java, Kotlin and Python by `fixtures/api-contract-conformance/m2m/scenarios/`
    (`m2m-limit-at-max`, `m2m-limit-over-max-refused`, `m2m-limit-and-offset`, `m2m-bad-limit`; Rust's full `m2m` HTTP sub-corpus is ledgered in `api_contract.rs`).
    See the 1.4.0 upgrade guide: [m2m-list-limit-of-thousand](migrations/m2m-list-limit-of-thousand.md).

  **Without the setting a list still pages: 50 rows by default, and a ceiling of 1000.** With `limit` omitted, an entity or projection
  list answers the first **50** matching rows (`list-query/default-page-of-fifty`, over a 60-row
  seed), a many-to-many list answers the whole related set up to **1000** rows (refusing 1001+ with `limit_too_large`),
  and an explicit `limit` above **1000** is refused with
  `400 { "error": "limit_too_large", "maxLimit": 1000, "message": "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit." }`
  in every port (`list-limit-over-default-max`). A client that needs larger pages raises `maxLimit`
  explicitly in `api.pagination`, or pages with `limit` and `offset` (and `withCount=1` on entity/projection lists). Every port has retired
  the `unbounded-list-pages` advisory, because no generated list route is unbounded.

  **Every port reads it:** the TypeScript Fastify and Hono routes, the C# minimal-API routes, the
  Java and Kotlin Spring controllers, the Python FastAPI routers and the Rust axum routes
  (`service-routes`), packaged and ejected (an owned
  copy picks it up when it is re-ejected). `fixtures/api-contract-conformance/api-settings/` pins
  it in the generated lane of every port (Rust's api-settings scenarios are on its runner's
  ledger for now). Every per-port difference of this kind is collected in
  [What differs by language](language-differences.md). For application patterns around these
  limits — drop-downs, totals, refresh intervals, proxy compression, and copyable requirements —
  see [Keeping lists and responses small](keeping-lists-small.md).
- `withCount=1` — opt-in flag that switches the list response from
  `[<row>...]` to `{ rows: [<row>...], total: <N> }` (needed for grid
  pagination). A generated grid sends `withCount=1`
  unless its way of paging is `more` (`withMore=1`) or `cursor` (`withNext=1`); see
  [Lists](screens-shared-file.md#lists).
- `withMore=1` (or `true`) — opt-in flag (since 1.4.0) that switches the list response to
  `{ rows: [<row>...], more: <boolean> }`. The server reads `limit + 1` rows and answers
  `more: true` when a further row exists, without paying for a `COUNT(*)`.
- `withNext=1` (or `true`) and `after=<marker>` — opt-in keyset pagination (since 1.4.0) that answers
  `{ rows: [<row>...], next: <string | null> }` (`next` is `null` on the last page; sending
  `after=<marker>` without `withNext=1` also returns `{ rows, next }`). The marker is opaque and
  built from the effective sort keys and primary identity (null values included); its bytes need
  not match between languages, only what each port accepts and returns. Because the generated
  predicate compares the sort keys with nulls-as-larger semantics (`ASC NULLS LAST` /
  `DESC NULLS FIRST`) and uses a composite index on those sort keys, a row inserted or deleted
  between pages never causes another row to appear twice or be skipped.
  - `after` combined with `offset` → `400 { "error": "pagination.after_with_offset" }`.
  - An empty, repeated, tampered, malformed, or wrong-sort `after` →
    `400 { "error": "pagination.invalid_value", "param": "after", "value": "<raw>", "expected": "a marker from this list's `next`, sent with the same sort" }`.
  - `limit=0` with `withNext=1` or `after=<marker>` →
    `400 { "error": "pagination.invalid_value", "param": "limit", "value": "0", "expected": "an integer of 1 or more when paging with withNext or after" }`.
  - A keyless list (a served `object.report` or a projection with no `identity.primary`) →
    `400 { "error": "pagination.no_identity", "param": "withNext" | "after" }`.
- **Additive page envelopes (`{ rows, total?, more?, next? }`).** `withCount=1`, `withMore=1`
  and `withNext=1` / `after=<marker>` combine additively in one response object: only the keys
  asked for are present, and `total` always counts the full filtered set (ignoring `after`).
  Combining them rather than refusing `withMore` alongside `withCount` keeps every future
  optional envelope field a pure addition without introducing a matrix of mutually-exclusive
  flags, and lets a caller fetch a total and a cursor in one round-trip. When none of these flags
  (and no `after`) is sent, the route answers a bare JSON array `[<row>...]` exactly as before.

### Report export

One selector on the existing report list route: `GET <apiPrefix>/<segment>?format=csv|json|xml`.
The route accepts `format` only when a `report-export` generator is wired for the project (see
[reporting.md](reporting.md#exporting-a-report)); a project that wires none sees no change at all,
and `?format=` is then ignored exactly as any unknown query parameter is today. **Accept headers are
never consulted**: the selector is the query parameter, in every port.

| Request | Answer |
|---|---|
| no `format` | Exactly the list route above: same body, same headers, same caps. |
| `format=json` | The list route's JSON body, unchanged, plus `Content-Disposition`: the array, or with `withCount=1` the `{ rows, total }` envelope. `Content-Type: application/json`. |
| `format=csv` | RFC 4180 CSV. `Content-Type: text/csv; charset=utf-8`. |
| `format=xml` | `application/xml`, shape below. |
| any other value (`xlsx`, `pdf`, `CSV`, empty) | `400 { "error": "invalid_format", "expected": ["csv", "json", "xml"] }`. `expected` lists the formats this route wires, in that order. `xlsx` is reserved for a later generator (`report-export-xlsx`) and is refused today like any unknown value. Matching is case-sensitive. |
| `format=csv` or `format=xml` and `withCount` truthy | `400 { "error": "export_with_count" }` (`message` is free prose). Only JSON carries the `{ rows, total }` envelope. |
| `format=csv` or `format=xml` and `withMore`, `withNext` or `after` | `400 { "error": "export_with_paging", "param": "withMore" \| "withNext" \| "after" }`. Only JSON carries paging envelopes or markers. |
| more rows than `maxRows` | `400 { "error": "export_too_large", "maxRows": N }` before a byte of the body is written. |

- **Header comparison.** Header names are case-insensitive. A runner compares `Content-Type` with the whitespace around `;` normalized (`text/csv;charset=utf-8` equals `text/csv; charset=utf-8`), because some servers re-spell it; every other header is compared exactly.
- **Headers.** Every successful export carries
  `Content-Disposition: attachment; filename="<segment>.<ext>"` with `<ext>` one of `csv`, `json`,
  `xml`. A response without `format` carries none.
- **Filters, sort, `limit` and `offset`** use the list route's parser, allowlists and 400 envelopes
  unchanged. In export mode an absent `limit` means every row up to `maxRows`; an explicit `limit` or
  `offset` is honoured.
- **One cap, two names.** `maxRows` is an option of the `report-export` generator, default 100,000.
  The route fetches `maxRows + 1` rows and refuses with `export_too_large` rather than truncate, and
  an explicit `limit` above `maxRows` is refused the same way. With `?format` set the export cap
  governs and `report_too_large` never answers; without it the list route's own cap
  (`report_too_large`, default 10,000) is untouched. A report is materialised up to the cap; there is
  no streaming in this version.
- **CSV.** UTF-8, no BOM unless the generated constant `EXPORT_CSV_BOM` is flipped to true, CRLF after
  every record including the last. One header row with the report's derived field names, in derived-field
  order (dimensions, then measures, as `reportShape` lists them). A value is written in its wire
  form: currency as integer minor units, a date as `YYYY-MM-DD`, a decimal as the `wire` setting spells
  it, a boolean as `true`/`false`, null as an empty cell. A cell containing `"`, `,`, CR or LF is
  quoted with embedded quotes doubled. **The formula-injection guard applies to every string-valued
  cell** (`field.string`, an enum symbol, a uri): a value starting with `=`, `+`, `-`, `@`, TAB or CR is
  prefixed with `'` before quoting. This is the render escapers' rule
  (`render-csv-injection` fixture). Numbers, decimals, dates and booleans are never guarded, so a
  negative number stays a number.
- **XML.** `<{ReportName}><row><{field}>value</{field}>...</row>...</{ReportName}>`, no XML declaration,
  no indentation, UTF-8, values in the same wire form as CSV, text and attribute content escaped
  (`&amp; &lt; &gt;`). There is no injection guard in XML. A null follows the generator option
  `xmlNulls`: `"nil"` writes the field as an empty element with `xsi:nil="true"` and declares
  `xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"` on the root; `"empty"` writes an empty element
  and declares nothing. **The default is each port's own standard** (ADR-0019 Amendment 2): see the
  per-port table in [reporting.md](reporting.md#exporting-a-report). The corpus pins `"nil"` in every lane
  and compares the body as an XML infoset (names, attributes, text, order), not byte for byte.
- **JSON** is whatever the list route's standard serializer writes in that port, so a `wire` setting
  applies to it exactly as it does to the list route.

The report-export scenarios (`report/scenarios/export-*.yaml`) use three assertion keys the rest of the
corpus does not: `headers` on `expect` (a map of lower-cased header name to its exact value, or `null` for
"the header is absent"), `text` on the body (the exact body, compared as UTF-8 text), and `xml` on the body
(compared as an XML infoset). A request may also carry `headers` (a map sent with the request).

### Entity and projection list export (`?format=csv`)

Since 1.4.0, entity and projection list routes also accept `?format=csv` when `report-export` is
wired (and in Rust's generated entity list routes — Rust does not emit projection HTTP routes yet), returning the filtered and sorted rows as RFC 4180
CSV using the same writer, escaping, formula-injection guard, `maxRows` cap and refusals as
report export above:

- **Formats:** `csv` (attachment download) and `json` (answers the normal list response). Any other
  value (`xml`, `xlsx`, empty, `CSV`) answers
  `400 { "error": "invalid_format", "expected": ["csv", "json"] }`.
- **Refusals:** `withCount` truthy answers `400 export_with_count`; `withMore`, `withNext` or
  `after` answers `400 { "error": "export_with_paging", "param": "<param>" }`; more than `maxRows`
  rows (or an explicit `limit` above `maxRows`) answers `400 { "error": "export_too_large", "maxRows": N }`.
  `limit=0` with `format=csv` answers `200` with the header line only.
- **Scope:** When `report-export` is wired with a `filter`, only entities and projections covered
  by that generator offer `format=csv` (an object outside the set refuses `format=csv` with
  `invalid_format` and imports no export module). Tenant-scoped entities and projections are
  excluded from list CSV export for now; tenant-scoped reports keep their existing codegen refusal.
- **Columns:** When the entity or projection declares a `layout.dataGrid` with `@columns`, those
  columns are exported in order; otherwise every declared field is exported. Credentials
  (`@secret` or `view.password`) are never exported in either case. Each port keeps this column
  selection in one helper function so a later change can add view-group column lists in one place.
- **Client filter fields:** In the TypeScript web client, a declared filter field that shares a
  list-option name (`format`, `after`, `withMore`, `withNext`, `search`, `withCount`) stays a
  filter field and that matching option is not offered through the typed filter object.
- **Headers:** `Content-Type: text/csv; charset=utf-8` and
  `Content-Disposition: attachment; filename="<segment>.csv"`.

### Base-URL policy

The two sides are configured **separately, and deliberately so**.

`apiPrefix` in `metaobjects.config.ts` is a *server* setting: the generated
routes mount under it, baked in as a literal, because the code that registers
`/api/authors` is the server.

```ts
export default defineConfig({
  apiPrefix: "/api",     // server mounts /api/authors
});
```

The client's base is a *deployment* fact, so it is supplied at runtime rather
than frozen at `meta gen` time. Generated hooks and Angular services emit
entity-relative paths (`${Author.$path}/${id}`), and the provider prepends the
base:

```tsx
<EntityFetcherProvider fetcher={fetcher} baseUrl="/api">
```

```ts
// Angular
provideEntityFetcher({ fetcher, baseUrl: "/api" })
```

`baseUrl` is optional and defaults to `""` — correct for an app served from the
same origin with routes at the root, which is what `meta init` scaffolds
(`apiPrefix: ""`). Because it is runtime configuration, one client bundle can be
served against a dev proxy, a preview environment, or a separate API host
(`baseUrl: "https://api.example.com/v1"`) without regenerating.

Before 0.25.0 the prefix was baked into every generated entity descriptor. See
[the migration guide](migrations/api-base-url-leaves-the-entity-descriptor.md)
for the one-line change.

## Wire format

### Encoding

- **JSON** for all request and response bodies (`application/json;
  charset=utf-8`).
- No envelope on single-row responses (`GET /:id`, `POST`, `PATCH`, `PUT`)
  — the body is the row.
- List responses are either `[<row>...]` (default) or
  `{ rows, total }` (when `withCount=1`).

### Type encodings (Tier 1 invariant)

| Metadata field type | JSON type | Notes |
|---|---|---|
| `field.string`, `field.uuid`, `field.enum` | string | UUID is canonical hex (`8-4-4-4-12`). |
| `field.int`, `field.long`, `field.double` | number | `long` MAY be string on overflow; defer to per-port docs. |
| `field.boolean` | boolean | – |
| `field.date` | string | ISO 8601 calendar date (`YYYY-MM-DD`). Asserted literally by the `report/` sub-corpus (a time dimension's bucket), the first corpus to do so. |
| `field.decimal` | per [the wire setting](#the-wire-setting) | **Out:** by default, the port's language-standard form (a JSON number in C#, Java and Kotlin; a string in Python and TypeScript). Under `"wire": { "decimals": "string" }`, the canonical string of ADR-0019 Amendment 1: plain notation, no exponent, no trailing fraction zeros, zero as `"0"`, matching `^-?(0\|[1-9][0-9]*)(\.[0-9]*[1-9])?$` (`12.50` is sent `"12.5"`). **In, in every mode:** a string in JSON-number grammar or a JSON number, read exactly (TypeScript reads a JSON number exactly to 15 significant digits, so send a string for more); anything else is `400 validation`, and so is a value with more fraction digits than `@scale` or more integer digits than `@precision - @scale` (nothing is rounded). A filter operand uses the same grammar, is compared exactly, and a bad one is `400 invalid_filter_value`. Postgres and MySQL are exact to the declared precision; SQLite and D1 to 15 significant digits. The setting covers every decimal (entity, projection, report row) in every port; the `decimal/` sub-corpus asserts the string form, which the corpus pins. |
| `field.time` | string | `HH:MM:SS[.fff]`. |
| `field.timestamp` | string | Instant, tz-aware by default (ADR-0036 Wave 2) — `YYYY-MM-DDTHH:MM:SS[.fff]Z`, **always UTC**. |
| `field.timestamp` (`@localTime: true`) | string | Naive wall clock — `YYYY-MM-DDTHH:MM:SS[.fff]`, **no `Z`**. |
| `field.currency` | **integer minor units** | Cents for USD, yen for JPY. Float arithmetic is forbidden. Server never formats. |
| `field.object` (`@storage: jsonb`) | object | Nested per the sub-object schema. A null member is written per [the wire setting](#the-wire-setting) (`nullMembers`). |
| `field.object` (`@storage: flattened`) | object | Same JSON shape in the contract — only the storage differs. The TypeScript generator exposes the members as flat keys instead (`shipToStreet`); see [field-types.md](field-types.md#what-each-port-generates). |

The currency invariant is the load-bearing one: every port emits and
expects integer minor units on the wire, and the
[`features/field-types.md`](field-types.md) reference enforces this for
each port's codegen output. Float arithmetic for money has bitten
every language at least once.

The temporal spellings above are **not** this document's to define — they are
the cross-port wire forms pinned by
[`fixtures/persistence-conformance/normalization.md`](../../fixtures/persistence-conformance/normalization.md),
which every port byte-matches. Two properties of that rule are easy to get
wrong and are restated here only because they decide whether a response
compares equal:

- **The `Z` discriminates the two timestamp kinds.** Never elide it for a
  default (tz-aware) `field.timestamp`, and never add it for an
  `@localTime: true` one. The suffix is what tells `TIMESTAMPTZ` from
  `TIMESTAMP`.
- **Sub-seconds are millisecond resolution, truncated, with no trailing
  zeros** — and the fractional component *and its `.`* are **omitted
  entirely when zero**. A whole-second instant is `2026-05-25T14:30:00Z`,
  never `2026-05-25T14:30:00.000Z`.

### The wire setting

What a generated API writes for a decimal, a duration and a value object's null member is a project
setting, `wire` in `.metaobjects/config.json`, read by every port's codegen the way `naming` is
([ADR-0019 Amendment 2](../../spec/decisions/ADR-0019-runtime-return-type-contract.md)):

```json
{ "schema_version": 1, "wire": { "decimals": "native", "nullMembers": "native", "durations": "native" } }
```

Every key defaults to `native`: **each port writes what its language's standard serializer
writes**, so a C# API looks like a C# API and a Python API like a Python API. Identical output
across ports is something you opt into:

```json
{ "schema_version": 1, "wire": { "decimals": "string", "nullMembers": "omit", "durations": "iso" } }
```

For decimals and null members that is the form 1.1.0 and 1.1.1 wrote, and it is the form the
cross-port conformance corpora pin in their own config. Choose it when clients written in several languages share one contract, or when
a browser client must read a decimal exactly: `JSON.parse` turns a JSON number into a double
before your code sees it.

| Port | `decimals: native` (default) | `decimals: string` | `nullMembers: native` (default) | `emit` | `omit` | Change from 1.1.1 with no setting |
|---|---|---|---|---|---|---|
| C# | JSON number, as System.Text.Json writes a `decimal` (`12.50`, `0.0000001`) | `"12.5"` | `null`, key present | same as native | left out | decimals are numbers again, null members are written again (the 1.0.x output) |
| Java | JSON number, as the host's Jackson `ObjectMapper` writes a `BigDecimal` (Spring Boot: `12.50`, `1E-7`) | `"12.5"` | `null`, key present | same as native | left out | the same: the 1.0.x output |
| Kotlin | same as Java | `"12.5"` | `null`, key present | same as native | left out | the same: the 1.0.x output |
| Python | string, as Pydantic writes a `Decimal` (`"12.50"`, `"1E-7"`) | `"12.5"` | as stored: a stored `null` is `null`, a missing member is absent | every declared member, `null` when unset | left out | decimals keep their scale (`"12.50"`, not `"12.5"`) |
| TypeScript | string, as the runtime holds it: the driver's text on Postgres and MySQL (`"12.50"`); the stored number at 15 significant digits on SQLite and D1 | `"12.5"` | as stored: a stored `null` is `null`, a missing member is absent | every declared member, `null` when unset | left out | decimals keep their scale (`"12.50"`, not `"12.5"`) |

- **Input never follows the setting.** A decimal in a request body is a string in the
  JSON-number grammar or a JSON number in every mode. Garbage, and a value past the field's
  `@scale` or `@precision`, is `400 validation`, never rounded. A filter operand is compared
  exactly.
- `nullMembers` covers the members of an `object.value` only, and so also the jsonb that a typed
  serializer writes. A top-level entity field that is null is always written as `null`.
- `durations` covers `field.duration` in a request and response body, both ways:

| Port | `durations: native` (default) | `durations: iso` |
|---|---|---|
| C# | System.Text.Json's `TimeSpan` form, both ways: `"01:30:00"`, `"1.02:00:00"`, `"-00:01:30"` | the canonical ISO-8601 form: `"PT1H30M"`, `"PT26H"`, `"-PT1M30S"` |
| Java | `Duration.toString()` and `Duration.parse`, as Spring Boot configures Jackson (`WRITE_DURATIONS_AS_TIMESTAMPS` off): `"PT1H30M"`, `"PT26H"`, `"PT-1M-30S"` | the canonical form |
| Kotlin | same as Java | the canonical form |
| Python | ISO-8601 as Pydantic v2 writes a `timedelta`, which folds 24 hours into a day: `"PT1H30M"`, `"P1DT2H"`, `"-PT1M30S"`; it also reads `"01:30:00"` | the canonical form |
| TypeScript | the canonical form: a duration is a `string` in TypeScript, so there is no other standard spelling | the canonical form |

  A filter operand (`?filter[timeout][gt]=PT1H`) is an ISO-8601 duration in every mode, because it
  is the query grammar, not the body serializer. The canonical form and the accepted one are in
  [`fixtures/duration-wire/`](../../fixtures/duration-wire/). Choose `iso` when clients written in
  several languages share one contract.
- There is no `"number"` value for `decimals`. In C#, Java and Kotlin, `native` already is a
  number; in Python and TypeScript, a number would be a lossy spelling those languages do not
  use.
- An unknown key or value is refused when the config is read. Every port's codegen drift gate
  (`meta verify --codegen`, `dotnet meta verify --codegen`, `mvn metaobjects:verify`,
  `metaobjects verify`) says which `wire` block reproduces committed output that was generated
  under another setting, instead of telling you to regenerate.
- Changing the setting changes generated code (converters, annotations, serializers), so
  regenerate after you change it, and commit the result.

### Error response

Non-2xx responses MUST return:

```json
{ "error": "<short_code>", "message": "<optional human string>" }
```

- HTTP 400 — validation and filter/sort-parser errors.
- HTTP 404 — `{ "error": "not_found" }`.
- HTTP 409 — a declared constraint conflicting with existing state (a uniqueness or referential violation); a constraint rejecting the request's own value — a `CHECK` or `NOT NULL` violation — stays a 400, because resending the same body can never succeed while a 409 can clear once the other row changes (the body is under "Error responses for a bad request or a failed write").
- HTTP 5xx — implementation-defined (the TS mount helpers answer
  `{ "error": "internal" }` and nothing more — see "Error responses for a bad request or a failed write").

#### A validation error lists every issue

A body that fails the create or update rules answers HTTP 400 with every problem, not the first
one, in one shape in every port:

```json
{
  "error": "validation",
  "issues": [
    { "code": "too_big", "path": ["name"], "message": "..." },
    { "code": "invalid_type", "path": ["createdAt"], "message": "..." }
  ]
}
```

- `path` is the field's location as an array of keys (a value-object member is
  `["address", "city"]`).
- `code` uses Zod's names, the vocabulary TypeScript already reported: `invalid_type` (a missing
  required field, an explicit `null` on one, or a value of the wrong type), `too_small` /
  `too_big` (a length, size or numeric range), `invalid_format` (a pattern, an email, a date
  shape), `invalid_value` (a value outside an enum), and `custom` for anything else (a
  class-level rule, for instance). A port whose validator reports a finer failure may use another
  Zod name for it (`not_multiple_of`, `unrecognized_keys`, `invalid_union`); a client that does not
  know a code should treat it as `custom`.
- `message` is the port's own wording and is not part of the contract.
- A port may add keys to an issue (TypeScript keeps Zod's `minimum`, `maximum`, `origin` and so
  on, minus `pattern`; see "Error responses for a bad request or a failed write"), and a client must ignore keys it does not
  know.

Before 1.3.0 only TypeScript listed issues; the C#, Java, Kotlin and Python routes answered a
bare `{ "error": "validation" }`. The corpus pins the list in `validation-lists-issues` and
`tph/tph-validation-lists-issues` (two failing fields on a create, and on a PATCH an explicit
null on a required field beside an over-long value), in both lanes.

#### Filter and sort errors name the field

These four codes are a hard cross-port invariant, and each one MUST carry
**`field`** — the filter or sort field the request was rejected for:

| `error` | Raised when | Example |
|---|---|---|
| `invalid_filter_field` | the field is not on the entity's filter allowlist | `{ "error": "invalid_filter_field", "field": "unknown" }` |
| `invalid_filter_op` | the operator is not valid for that field's subtype | `{ "error": "invalid_filter_op", "field": "name" }` |
| `invalid_filter_value` | the value will not coerce for that field and operator | `{ "error": "invalid_filter_value", "field": "bio" }` |
| `invalid_sort` | the sort field is off the sort allowlist, or the order is not `asc`/`desc` | `{ "error": "invalid_sort", "field": "unknownfield" }` |

`field` is REQUIRED, not optional. An optional member is un-gateable — the
corpus can neither require nor forbid it — which is exactly how one port came
to send it while four did not, invisibly, for several releases. A code that is
*not* about a particular field (an implementation-specific guard such as filter
nesting depth or in-list size) carries no `field`, and those guards are outside
this contract: a port may emit them under its own code.

Responses may carry additional diagnostic members beyond `field` (TS adds `op`,
`expected` and the allowlist — an `invalid_sort` answer carries
`"expected": "sort=<field>:asc|desc"` and `allowed`, the sortable fields, so a
`?sort=-createdAt` names the spelling that works); a consumer must tolerate them. Gated by
`fixtures/api-contract-conformance/scenarios/filter-invalid-*.yaml` and
`invalid-sort-400.yaml` in both the reference and generated lanes of every port.

Outside those four, treat any 4xx as user-facing and any 5xx as retryable /
log-only.

## Per-port route codegen status

| Port | Route codegen | Notes |
|---|---|---|
| TypeScript | shipped — `@metaobjectsdev/codegen-ts` `routesFile()` → Fastify (`@metaobjectsdev/runtime-ts/drizzle-fastify`) AND `routesFileHono()` → Hono (`@metaobjectsdev/runtime-ts/hono`) | Reference implementation; full filter/sort + `withCount` support. Both flavors emit byte-identical on-the-wire responses for the same metadata (same envelopes, same status codes, same filter operator parser), so consumers can pick the server framework that matches their runtime (Fastify for long-lived Node, Hono for Workers / Bun / edge). |
| C# | shipped — `MetaObjects.Codegen` `RoutesGenerator` → ASP.NET Minimal API | `MapGet` / `MapPost` / `MapPut` / `MapDelete` mounted under `apiPrefix`; full CRUD and list query (`?format=csv` when `report-export` is wired). Sorts unmarked fields by default unless opted into `RoutesSort.Declared`. |
| Java | shipped — `metaobjects-codegen-spring` `SpringControllerGenerator` + `SpringDtoGenerator` + `SpringRepositoryGenerator` → Spring `@RestController` (Spring Boot 3.x / Spring Web MVC) | One controller per writable entity (`source.rdb @kind="table"`) plus a READ-ONLY one per view-kind `object.projection` (F22, see "Read-only projections" below); 5 CRUD endpoints (GET list / GET by id / POST / PATCH + PUT / DELETE); full list query (multi-sort, `?limit/?offset`, `?withCount=1`, `?withMore=1`, `?withNext=1`/`?after=`, `?search=`, `filter[or]`/`filter[and]`, `?format=csv` when `report-export` is wired), 404 + 400 envelopes per the contract. Java 21 record DTOs for request/response; a `<Entity>Repository` interface the consumer implements against their persistence layer (JPA / jOOQ / JDBC). Filter and sort rules ship via the generated `<Entity>FilterAllowlist` (`SpringFilterAllowlistGenerator`) + `ListQueryParser` / `ListMarker` / `ListQuerySql`. |
| Kotlin | shipped — `metaobjects-codegen-kotlin` `KotlinSpringControllerGenerator` → Spring `@RestController` | One controller per writable entity (`source.rdb @kind="table"`) plus a READ-ONLY one per view-kind `object.projection` (F22, see "Read-only projections" below); 5 CRUD endpoints (GET list / GET by id / POST / PATCH+PUT / DELETE); full list query (multi-sort, `?limit/?offset`, `?withCount=1`, `?withMore=1`, `?withNext=1`/`?after=`, `?search=`, `filter[or]`/`filter[and]`, `?format=csv` when `report-export` is wired), 404 + 400 envelopes per the contract. Filter and sort rules ship via the generated `<Entity>FilterAllowlist` (`KotlinFilterAllowlistGenerator`) + the emitted `ListQueryParser` / `ListMarker` / `ListQueryExposed`. |
| Python | shipped — `metaobjects.codegen.generators.router_generator` → FastAPI `APIRouter` | One router per writable entity (`source.rdb @kind="table"`) plus a READ-ONLY one per view-kind `object.projection` (F22, see "Read-only projections" below); 5 CRUD endpoints (GET list / GET by id / POST / PATCH+PUT / DELETE); 404 + 400 envelopes per the contract; `?format=csv` when `report-export` is wired. The router parses the full list query (multi-sort, `?limit/?offset`, `?withCount=1`, `?withMore=1`, `?withNext=1`/`?after=`, `?search=`, `filter[or]`/`filter[and]`) via `<entity>_filter_allowlist.py` + `list_query` and passes it to the consumer's repository `Protocol`, whose default raises `UnsupportedListQuery` until implemented (consumer wires the repository via FastAPI `app.dependency_overrides`). |
| Rust | shipped — `metaobjects-codegen` `service-routes` → axum (`meta_http` + `meta_service` + `meta_store`) | Per-entity CRUD, write-through, secret-fields, full entity list query (`meta_http/src/list_query.rs` + store: multi-sort, `?search=`, `filter[or]`/`filter[and]`, `?withCount=1`, `?withMore=1`, `?withNext=1`/`?after=`, entity `?format=csv`), key-types, guarded routes, declared operations, and business-rules lifecycle enforcement (`state_managed`, guarded updates). Projection HTTP routes, report HTTP routes, `report-export`, M:N traversal routes, TPH HTTP routes, and `jsonb`/`decimal`/`duration` HTTP sub-corpora are not built yet (ledgered in `api_contract.rs`). |

## Credentials and excluded fields

Two marks narrow what the generated routes accept and send, in every port (#484):

| Mark | Create, PATCH, PUT | List, get, and the echo of a write |
|---|---|---|
| `@formExclude: true` | the field is **ignored** | returned |
| `@secret: true` (or deprecated child `view.password`, a credential) | the field is **ignored** | **never returned** (the key is absent, not `null`) |

Declare credentials on the field with `@secret: true`; keep `view.password` only when a UI form should
mask an input. Marking a credential through `view.password` alone still works during the deprecation window,
but every port's `verify` advises `WARN_CREDENTIAL_BY_VIEW` on any field with `view.password` and no
`@secret: true`, and `meta upgrade --apply` adds `@secret: true` (JSON) / `secret: true` (YAML) beside each
`view.password`, except on a value object's member, which it reports instead (see
[value objects](#a-secret-inside-a-value-object)).

A value for an ignored field is dropped, never rejected: the request answers `200` or `201` as if the key
were absent, and a present `null` does not clear it. That is the rule for every key outside the settable
set (`@mutability: writeOnce` on PATCH, the TPH discriminator, `@autoSet: onCreate`), and it is load-bearing:
a generated edit form submits every field it was given, so a `400` would fail every save. A required field
that is also ignored can never be created through the API, so mark such a field optional.

The generated TypeScript client tier follows the same marks. The React and Angular forms render no control
for a credential or a `@formExclude` field. The TanStack and Angular grids never emit a column for a
credential, even when a `layout.dataGrid`'s `@columns` names it, and a `@defaultSortField` naming one gives
the grid no initial sort. A `@filter` preset over a credential fails `meta gen`, because the server would
refuse that filter on every request. On a single-table (TPH) base's grid, a column that any subtype marks as
a credential counts. The agent UI page (`agent/ui.md`) lists a grid's columns and default sort on the same terms.

The same rule covers every key a client never sets, in every port, on the plain and the TPH per-subtype
routes:

| Key in the body | Create | PATCH, PUT |
|---|---|---|
| a server-generated primary key (`@generation`) | dropped | dropped (the URL names the row) |
| an assigned primary key | **kept** (the caller chooses it) | dropped (the URL names the row) |
| `@mutability: readOnly`, a derived field | dropped | dropped |
| `@mutability: writeOnce` | kept | dropped |
| the TPH discriminator | dropped (the route's subtype is its only source) | dropped |
| a column only a sibling TPH subtype declares | dropped | dropped |

None of these is a `400`, and none reaches the repository. Each port does it in its own idiom: TypeScript
parses with the Zod input schema (which drops keys it does not list) and writes the parsed value; Python keeps only
the keys its input model validated; Java nulls the dropped components of the bound DTO before
`repository.create` and its request-body DTOs carry `@JsonIgnoreProperties(ignoreUnknown = true)`, so the answer does not
depend on the host's `ObjectMapper`; Kotlin writes only the route's settable columns; C# resets the bound
entity's generated key, TPH discriminator and M:N navigations before `Add`, and gives a `readOnly` property
a private setter, which System.Text.Json never binds. The shared scenarios `input-server-owned-dropped` and
`tph/tph-input-server-owned-dropped` pin it, and `secret-fields/` pins a `readOnly` column beside the
credential.

### Unknown request fields: `api.unknownFields`

A key the entity does **not** declare is a different case, and a project setting decides it. In
`.metaobjects/config.json`:

```json
{ "api": { "unknownFields": "reject" } }
```

- **`reject`, the default** (also when the key is absent). A create, PUT or PATCH body with any
  undeclared top-level key answers `400 { "error": "unknown_fields", "fields": ["isAdmin", "role"] }`,
  the keys sorted, and nothing is written. The check runs before validation, so a body that is both
  misspelled and invalid is told about the spelling first.
- **`drop`.** Undeclared keys are ignored and the rest of the body is written, which is what every
  port did before 1.3.

A key is undeclared when no field of the entity has that name; on a TPH subtype's routes, when no
field of the base or of any subtype has it. Every key in the table above is declared, so it is
**dropped, not refused, under either value**: a client that sends back a row it read (with its `id`,
its `@autoSet` stamps and its `writeOnce` field) keeps working, and a sibling subtype's column on
another subtype's route is dropped. Only the top level is checked; a value object's members are
validated as before, and a member a value object does not declare is dropped silently, never
refused and never stored, on create and on PATCH (`jsonb/jsonb-nested-undeclared-key-dropped`,
both lanes of every port). The open JSON bag keeps every key. A key is matched the way the port
binds it: the C# routes bind with the app's System.Text.Json options, whose ASP.NET web default
ignores case, so there `Title` is the declared `title`, not an unknown key; the other ports
match the exact name. `meta init` writes `"unknownFields": "reject"` for a new project.

Each port checks the raw body before it binds it, so the answer is the same whatever the host
framework would do with an unknown property: Java and Kotlin read the keys from the request's JSON
tree, not from Jackson's binding, and answer identically with `FAIL_ON_UNKNOWN_PROPERTIES` on or
off. The shared scenarios `input-unknown-fields-rejected` and `tph/tph-unknown-fields-rejected`
pin `reject` in both lanes of every port, and `api-settings/unknown-fields-dropped` pins `drop` in
the generated lane.

Only the generated HTTP boundary changes. The entity, its DTO and the generated queries still carry the
field, so your own code writes a hash or token and reads it back. A credential is also never on a filter or sort
allowlist, whatever `@filterable` or `@sortable` say on it (a filter on a secret answers whether a guess is right,
and its order leaks it): the allowlist is built without it, so a request that names it is refused as any other field
the allowlist does not hold (`400` `invalid_filter_field` or `invalid_sort`, naming the field). On a single-table (TPH) hierarchy the mark holds for the shared column: a column one subtype marks as a credential is on no allowlist of the base or of any subtype. A generated route will not return a credential. If the
design needs one, record the need as a requirement with a test before you add any route for it. Generated forms and the api docs omit both kinds of field as well.

A declared operation is held to the same rule. When its `@outputRef` is an entity, a projection or a report, the
generated operation route leaves that object's credentials out of the answer, for each row of a `@many` answer.

#### A secret inside a value object

Generated routes leave credentials out of the row's own fields. An object nested in the row, or a value object an
operation answers with, is sent whole. So every port **refuses to generate** a route whose answer would carry a
`@secret` member of such an object, at any depth and inside arrays and maps too:

```
Account would send the @secret member "pin" of "Settings" (settings.pin): an object inside an
answer, or a value object, is sent whole. Move the secret to the entity, as a field of its own,
where the generated routes leave it out.
```

Two ways out: move the secret to the entity, or mark the whole object field `@secret: true` on the entity, which
leaves the object out. Loading such a model, and generating anything that sends no answer (the entity, its DTO, the
queries, the `service` shells), stay allowed.

The deprecated mark does not do this. A `view.password` on a value object's member still generates, and **its value
is sent**: the view only masks a form input. `verify` says so under `WARN_CREDENTIAL_BY_VIEW`, and
`meta upgrade --apply` does not add `@secret` there, because that would turn a working build into a refusal; it
names the member so that you can move it.

A prompt is covered at load: a `template.prompt` whose payload reaches a credential is
`ERR_PROMPT_PAYLOAD_CREDENTIAL` ([templates-and-payloads.md](templates-and-payloads.md#a-prompts-payload-may-not-reach-a-credential)).

A served report is covered too. A report column is derived from its `@of` field, and a derived column keeps
that field's credential mark, so a report that groups by a credential (or takes its `min` or `max`) never
returns the column, its `report-export` output has no column for it, and it is neither filterable nor sortable
(a report's other columns all are, so this one is taken out). `count` over a credential is a number and is returned.

`fixtures/api-contract-conformance/secret-fields/` pins this in the generated lane of every port, and
`operations/secret-left-out` pins the operation answers.

#### Logs and text

A database error on a table that holds a credential is thrown and logged without the driver's text, because that
text can quote the row (Postgres adds `Failing row contains (...)`). What is left is the entity, the kind of
error, the SQLSTATE or driver code, and the original stack trace. In Kotlin the generated controller and
repository replace the error inside the transaction, because Exposed logs every failed attempt itself; what they
throw is a `java.sql.SQLException` with the same SQLSTATE, not an `ExposedSQLException`.

The generated types leave credentials out of their text form (Java, Kotlin and C# records, Python models, Rust
`Debug`), so a logged object does not show one.

Libraries under your own code log for themselves, and the generated code cannot stop them:

- **Java.** Your repository is yours. If its library logs the driver's message, as Hibernate does, set
  `logServerErrorDetail=false` on the Postgres JDBC URL.
- **Kotlin.** Exposed prints each statement with its values when its logger is at `DEBUG`. Keep it above that in
  production.
- **C#.** EF Core leaves values out unless you call `EnableSensitiveDataLogging()`, and Npgsql leaves the row out
  unless you set `Include Error Detail=true`. Use neither in production.

## Write groups and view validators (ADR-0075)

When an entity declares (or inherits via `extends`) a reserved `group.views` named `create` or
`update`, generated server write types and routes in all six ports follow it:

- **Settable set.** `POST` accepts only the distinct settable fields named by the `create` group;
  `PATCH` and `PUT` accept only the distinct settable fields named by the `update` group.
  Non-settable fields (derived `origin.*`, `@autoSet`, `@mutability: readOnly`, generated primary
  keys, `@formExclude`, credentials, and on update `@mutability: writeOnce`, primary keys and the
  TPH discriminator) stay non-settable even if named in a group. An entity without an explicit
  `create` or `update` group keeps the default settable fields unchanged. Projections have no
  writes (`405 method_not_allowed`).
- **Sent field outside the group.** A declared field of the entity that is omitted from the active
  `create` or `update` group is still a known field: sending it (including `null` on a `@required`
  field outside `update`) is **silently dropped**, never `400 unknown_fields`. A key the entity
  does not declare keeps the `api.unknownFields` behaviour (`400 unknown_fields` under `reject`).
- **Required field omitted from `create`.** When an explicit `create` group on a concrete writable
  entity omits a required caller-supplied field (`@required`, `validator.required`, or an assigned
  primary key) that has no `@default`, `@dbDefault`, `@autoSet`, generated key, `@mutability: readOnly`,
  `origin.*`, TPH discriminator, `@formExclude` or credential mark, code generation **refuses**
  with a plain message naming the entity, the field and the `create` group.
- **View validators.** On `POST`, the server runs each accepted field's own validators together
  with the validators attached to the view resolved by `groupViews(object, "create")`; on `PATCH`
  and `PUT`, it runs the field's validators together with the validators attached to the view
  resolved by `groupViews(object, "update")` (first entry wins when a field appears twice in one
  group). **A validator attached to a view in any other group (for example, a custom `review`
  group) is a form check only** and is never enforced by generated server routes.

Gated across all six languages by
[`fixtures/api-contract-conformance/groups/`](../../fixtures/api-contract-conformance/groups/)
(generated lane).

## Defaults on create

A create body may leave out a field that declares a literal `@default` (an enum member, a boolean, a
number, a string). The stored row then holds the default, never `null` and never the type's zero value.
Java and Kotlin fill it in the generated handler; TypeScript, C# and Python leave the column out of the
INSERT, so the column default that `meta migrate` writes applies. A value the body does supply is
kept.

An explicit `null` is a supplied value, not an omission. On a field that is not `@required` the create
stores `NULL`, even when the field declares a `@default`, as a `PATCH` does; on a `@required` field it is
`400 {"error":"validation"}`. A null `@autoSet` timestamp is ignored, and the server stamps it.

`fixtures/api-contract-conformance/enum-default/` pins this for an enum in the generated lane of every port.
A port that does not yet store the `null` is listed in that corpus's README.

## Read-only projections

**All five ports serve an `object.projection` whose only source is a read-only
view.** This used to be a 2-vs-3 split — TypeScript and C# mounted routes for one,
Java, Kotlin and Python emitted nothing — and the split was *documented* rather than
decided, because no corpus scenario ever asked. F22 ruled it: a projection's routes
are derivable from declared metadata exactly as a table entity's are, so they are
codegen, and scoping them out would have dropped a capability two ports shipped.

The surface:

- `GET /<plural>` is mounted, and `GET /<plural>/{id}` when the projection can be
  addressed by key (the keyless rule below), through whatever identity it declares or
  inherits.
- `?filter[...]` and `?sort=` apply, against allowlists generated from the
  **projection's own** declared field set — not the base entity's.
- **Every write verb answers `405` with `{"error": "method_not_allowed"}`** — `POST`
  on the collection, `PATCH` / `PUT` / `DELETE` on the item. 405 rather than 404
  because the resource plainly exists: the same path answers `GET`. `message` is free
  prose and is not part of the contract.
- A **keyless** projection, one that declares and inherits no `identity.primary`, mounts no
  `/{id}` route of any verb in any port, so it refuses only the collection verb —
  refusing an item verb would advertise an address the port never serves. A field that
  happens to be named `id` is a convention, not a key: a projection with an `id` field and
  no declared identity is keyless. `GET /<plural>/1` on one answers the framework's own
  `404`, never a row. A projection with a declared identity addresses a row by the field
  that identity names, which need not be called `id` and which the view's column must
  match: `GET /<plural>/{key}` answers that row, or the `404 {"error": "not_found"}`
  envelope. Item routes (`/{id}` and `/{id}/<relation>`) exist only for a
  **single-column** primary identity: an entity or projection with a composite primary key
  mounts no `/{id}` routes (collection `GET` and, for writable entities, `POST` stay),
  because a single path segment cannot name a multi-column key without matching other rows
  that share the first column. Omitting those routes emits no warning: TypeScript, Java and
  Python write a comment above the entity's routes naming the omitted routes and the
  multi-column lookup helpers, C# writes the same kind of comment in its routes file, and
  Kotlin logs at `INFO`.
- Filters apply to a projection's `field.decimal` and `field.float` fields as they do to
  an entity's. A decimal is written as "Type encodings" and [the wire setting](#the-wire-setting)
  say, as for an entity.
- **The api docs list the same routes.** A projection's api page documents `GET <path>`,
  and `GET <path>/{id}` only when the item route exists. The `405` refusals are not
  operations a caller can use, so no write verb is documented. Pinned in every port by
  `projection/docs-routes.json`.

Every port mounts those refusals **explicitly**. Left to the framework, ASP.NET and
Spring each answer an unmatched method on a matched path with an empty-bodied 405 and
FastAPI with `{"detail": ...}` — three more body shapes on a wire the contract spells
one way.

Gated by [`fixtures/api-contract-conformance/projection/`](../../fixtures/api-contract-conformance/projection/),
which runs the **generated lane only, on all five ports**: what is under test is
whether a port's generator emits the routes, and a hand-rolled reference server would
answer every scenario by construction.

## Reports

**All five ports serve a view-backed `object.report`** (a concrete report whose read source
is a `source.rdb` of `@kind: view`) exactly as a keyless read-only projection is served. A
report with no source, an abstract one, and one over a `materializedView`, `storedProc` or
`tableFunction` mount nothing. `<segment>` is the object rule above: `InvoicesByMonth` is at
`/invoices_by_months`.

| Request | Answer |
|---|---|
| `GET /<apiPrefix>/<segment>` | `200`, a JSON array of rows, one per distinct dimension tuple. `?filter[...]`, `?sort=`, `limit` and `offset` apply as on any list route; `withCount=1` answers `{ "rows": [...], "total": N }`, `N` being the number of groups after filtering. |
| `POST /<apiPrefix>/<segment>` | `405 {"error": "method_not_allowed"}`. `message` is free prose. |
| any verb on `/<apiPrefix>/<segment>/{id}` | Not mounted, in every port: a report has no identity. The framework's own `404`; its body is outside the contract. |
| a filter or sort error | The field-naming envelopes above, unchanged. |

Every derived field whose type has filter operators is filterable and sortable, dimension
and measure alike; the allowlists are the report's own derived fields, never the `@from`
entity's. No request parameter picks dimensions, measures or a grain. TypeScript generates a
list hook for a report; no port generates a grid or form for one.

A report with `@spine` lists the rows that have no facts too (a count of `0` there), and
`withCount=1` counts them; `?filter[<count>][gt]=0` removes them on request. A measure with
`@default` reads its default on such a row and is never `null`: `?filter[<m>][eq]=0` matches
the empty rows, `isNull=true` matches nothing, and a sort on it orders the same on every
engine.

Gated by [`fixtures/api-contract-conformance/report/`](../../fixtures/api-contract-conformance/report/)
(37 scenarios), **generated lane only, on all five ports**, for the reason `projection/`
gives. The columns, their types and the per-port generated files are in
[reporting.md](reporting.md#how-a-report-is-served).

## Hand-writing a conforming controller (escape hatch only)

Do not hand-write a route. Every port ships a route generator (see the status
table above), and a custom API shape or an owner-scoped rule is a declared
`operation.command` or `operation.query` with `@permission`. See
[guarding-generated-routes.md](../recipes/guarding-generated-routes.md) and the
[URL grammar](#url-grammar) and [wire format](#wire-format) sections above.

A hand-written controller is an escape hatch for a framework no generator
targets. It must:

- Speak the URL grammar and wire format above.
- Return `401` when no actor is present and `403` when the actor lacks the
  declared `@permission`.
- Pass the shared corpora: `fixtures/api-contract-conformance/` and
  `fixtures/api-contract-conformance/operations/`.
- Parse the list query with the same rules as the TS `parseListQuery` in
  `@metaobjectsdev/runtime-ts`, pinned by `fixtures/list-query-conformance/`,
  and gate it with the generated `<Entity>FilterAllowlist`.

## Future direction

Cross-port route + filter codegen (Java, Kotlin, Python), the shared
route-shape oracle (`fixtures/api-contract-conformance/`), and a
browser-side Angular client have all shipped — see "Per-port route
codegen status" above and "Verified by" below, and
[`docs/ports/typescript-client.md#angular-18`](../ports/typescript-client.md#angular-18).

What's still genuinely open:

- The `error` code vocabulary is not yet a hard cross-port invariant
  beyond `not_found`, the list-query codes and the bad-request codes above.

It does not block adoption on any port today.

## Verified by

The query semantics behind these routes — filter operators, sort,
`withCount`, identity-by-id, projection read-only-ness — are exercised
by the shared corpus at
[`fixtures/persistence-conformance/queries/`](../../fixtures/persistence-conformance/queries/),
which every port runs against an ephemeral Postgres container via
`scripts/integration-test.sh`. Identical normalized results across every
port is the contract; deviation is a port bug.

The URL-grammar half (qs parsing, route mounting, status codes, JSON
envelope shape) is exercised by the cross-port corpus at
[`fixtures/api-contract-conformance/`](../../fixtures/api-contract-conformance/)
The scenario count is deliberately not restated here — it was stale in this
sentence the last time it was written, and `ls
fixtures/api-contract-conformance/scenarios/` is always right. Representative
cases: `list-empty`, `list-with-pagination`, `list-with-withcount`,
`sort-asc-desc`, `sort-default-order`, `get-by-id`, `create-201`,
`update-patch-and-put`, `delete-204-and-404`, `invalid-sort-400`, and the
`filter-*` operator family. Each
port's runner spins up a real HTTP server hosting its emitted routes for the
canonical `Author` entity, walks the scenarios, and asserts byte-shape
identical responses against the cross-port `expect.body.*` vocabulary.
All five ports ship a runner — TypeScript, Java, Kotlin, C#, and Python
each spin up their generated routes and pass every scenario. See
[`docs/CONFORMANCE.md`](../CONFORMANCE.md) for per-port pass status.

Filter operator coverage (`eq` / `ne` / `gt` / `gte` / `lt` / `lte` / `in` /
`like` / `isNull`) is part of the corpus: filter scenarios run on top of
the base CRUD scenarios, and all five ports satisfy the full
api-contract-conformance suite today (see
[`docs/CONFORMANCE.md`](../CONFORMANCE.md)).

## See also

- [`docs/features/keeping-lists-small.md`](keeping-lists-small.md) —
  drop-downs, totals, refresh intervals, list limits, proxy compression, and
  copyable application requirements
- [`docs/features/language-differences.md`](language-differences.md) — what this
  contract leaves open, port by port (list defaults, error bodies, filter extensions)
- [`docs/features/metadata-api.md`](metadata-api.md) — the `GET /_meta`
  model-shape contract this page's row-data contract complements
- [`docs/features/loaders.md`](loaders.md) — how metadata maps to the
  entity shapes referenced by these routes
- [`docs/features/field-types.md`](field-types.md) — wire-format
  encoding per field subtype (currency minor units, date / timestamp,
  enum)
- [`docs/ports/typescript-client.md`](../ports/typescript-client.md) —
  the universal browser client that consumes this contract
- [`docs/ports/typescript.md`](../ports/typescript.md) — server-side TS
  reference implementation of route codegen
- [`docs/ports/csharp.md`](../ports/csharp.md) — C# reference
  implementation of route codegen
