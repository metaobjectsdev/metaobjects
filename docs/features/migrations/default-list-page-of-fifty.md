# Migration — a list with no `limit` answers 50 rows, and a list caps at 1000 (`1.3.0`)

**Check any client that reads a whole list.** A generated list route (entity or projection) in a
project that sets no `api.pagination` used to answer **every** matching row when the request carried
no `limit`, and an explicit `limit` of any size was served as asked. From 1.3.0 every port answers the
first **50** when `limit` is omitted, and refuses an explicit `limit` above **1000** with
`400 { "error": "limit_too_large", "maxLimit": 1000 }`. The TypeScript (Fastify, Hono, ObjectManager and
service mounts) and C# routes changed from unbounded to 50/1000 here; Java, Kotlin, Python and Rust
gained the 1000 ceiling.

A project that sets `api.pagination` (every project `meta init` has scaffolded since the setting
shipped) sees no change: its `defaultLimit` and `maxLimit` apply as before.

## What to change

| Before | After |
|---|---|
| `GET /api/items` returns the whole table | it returns 50 rows; send `?limit=N`, or page with `offset` and `withCount=1` |
| `GET /api/items?limit=100000` returns every row asked for | `400 limit_too_large` above 1000; page with `offset`, or set `api.pagination.maxLimit` |
| a client that reads `rows.length` as the total | read `total` from `?withCount=1` |
| `meta verify` or `dotnet meta verify --codegen` advises `unbounded-list-pages` | the advisory is gone: the lists are bounded |
| C#: `?limit=abc` or `?offset=-1` is ignored | it is `400 pagination.invalid_value`, as it already was with `api.pagination` set |

**The generated TanStack list hooks are affected unless the caller passes a `limit`.** The grid hook always
sends one, so a grid pages as before. The plural list hooks (`useOrders(filter?)`, `useWidgetSummaries()`)
build the query string from the filter they are given, so a call with no `limit` now gets 50 rows: a screen
that listed a whole table that way (a picker, an editor that loads every child) shows the first 50. Pass
`limit` in the filter (`useOrders({ limit: 500 })`), page with `offset`, or raise the project's default below.

**An owned runtime copy** (copied by `meta eject routes` or `meta eject routes-hono`) keeps the behaviour of the copy you took. Take a
fresh copy with `meta eject routes --force` (or `routes-hono`) to get the default, or change `pageLimit` in your
copy's `drizzle-fastify/list-params.ts`. In C#, an owned copy of the routes generator (`dotnet meta eject
routes`) keeps writing what it wrote; take a fresh copy with `--force`, or change `WriteOffsetLimit` in it.
Regenerate (`dotnet meta gen`) to move the packaged routes onto the default.

To keep a larger default page, set it:

```json
{ "api": { "pagination": { "defaultLimit": 500, "maxLimit": 5000 } } }
```

## Why

The default page size is 50 in every port (the REST standard, `docs/features/api-contract.md`),
and a list that returns the whole table is a failure waiting for the table to grow.
