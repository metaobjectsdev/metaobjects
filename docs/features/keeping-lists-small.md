# Keeping lists and responses small

Application screens often load whole tables to fill a drop-down, add up totals, or keep a
page fresh. Generated list routes are bounded, so a screen that asks for everything breaks as
soon as a table grows.

This page shows how to build each of those three screens with what MetaObjects ships today,
the limits a generated list already enforces, who compresses HTTP responses, and two
application requirements you can copy into your model.

## A drop-down for a related record

Never load an entire table to populate a drop-down. A default list returns 50 rows, and asking
for more than 1,000 is refused with `400 limit_too_large`.

Instead:

1. **Search as the user types**, with a filter and a small `limit` (such as 20).
2. **Read the already-chosen record by its key** (`GET /<entity>/:id`), so an edit form always
   shows the current label even when that row is not in the first 20 search matches.

```http
GET /api/customers?filter[name][like]=Ada%25&limit=20&sort=name:asc
GET /api/customers/42
```

In a React + TanStack app, pass the filter and limit to the generated list hook and guard both
queries with `enabled`:

```tsx
const matches = useCustomers(
  { name: { like: `${term}%` }, limit: 20, sort: "name:asc" },
  { enabled: term.trim().length >= 2 },
);

const chosen = useCustomer(selectedId ?? 0, {
  enabled: selectedId !== undefined,
});
```

Two details of `like` and `search`:

- `like` is case-sensitive SQL `LIKE` in every port, and a leading unescaped `%` is refused with
  `400 filter.leading_wildcard_disallowed`. Put `%` at the end (`Ada%`, encoded as `Ada%25`)
  so the database can use an index on `name`.
- In every port (TypeScript, C#, Java, Kotlin, Python and Rust; see
  [api-contract.md](api-contract.md#the-list-query-search-combinators-and-refusals)),
  `GET /api/customers?search=ada&limit=20&sort=name:asc` runs a case-insensitive substring
  match across every `@filterable` text field.

## Totals

Never load rows and sum them in the browser. Compute totals in the database and return one
small answer.

### Option 1: a view-backed `object.report`

Declare measures on the entity and an `object.report` with no `@dimensions` and a
`source.rdb` of `@kind: view`. A report with no dimensions always returns one row.

```yaml
metadata.root:
  package: acme::shop
  children:
    - object.entity:
        name: Order
        children:
          - source.rdb: { table: orders }
          - field.long: { name: id }
          - field.enum:
              name: status
              values: [open, paid, cancelled]
              default: open
              required: true
              filterable: true
          - field.currency: { name: amountCents, currency: USD, required: true }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - measure.aggregate: { name: orders, agg: count, of: Order.id }
          - measure.aggregate: { name: openOrders, agg: count, of: Order.id, filter: { status: open } }
          - measure.aggregate: { name: totalCents, agg: sum, of: Order.amountCents, default: 0 }

    - object.report:
        name: OrderTotals
        from: Order
        measures: [orders, openOrders, totalCents]
        children:
          - source.rdb: { kind: view, view: v_order_totals }
```

Every port serves `OrderTotals` at `GET /api/order_totals`. Over 10,000 orders, the response
is one row and 59 bytes:

```json
[{"orders":10000,"openOrders":2000,"totalCents":500232000}]
```

In TypeScript, `tanstackQuery()` generates the report's list hook (`useOrderTotalsList()` —
`OrderTotals` is already plural, so the hook adds `List`; see
[reporting.md](reporting.md#how-a-report-is-served)).

### Option 2: a declared `operation.query`

When a total needs logic a SQL view cannot express, declare an `operation.query` in
`api.operational` that returns an `object.value`, and serve it through `service` and
`service-routes` (see [business-rules.md](business-rules.md)):

```yaml
metadata.root:
  package: acme::shop
  children:
    - object.entity:
        name: Order
        children:
          - source.rdb: { table: orders }
          - field.long: { name: id }
          - identity.primary: { name: pk, fields: [id], generation: increment }

    - object.value:
        name: OrderSummary
        children:
          - field.long: { name: orders, required: true }
          - field.long: { name: openOrders, required: true }
          - field.currency: { name: totalCents, currency: USD, required: true }

    - api.operational:
        name: Shop
        children:
          - operation.query:
              name: orderSummary
              objectRef: Order
              outputRef: OrderSummary
              public: true
```

That query is served at `GET /api/orders/orderSummary` and returns the same summary as one
57-byte JSON object.

## Refresh

No generated hook sets a timer. Generated mutation hooks invalidate the entity's queries after
every write, so a screen that only reflects its own edits needs no polling at all. If a screen
needs push updates from other users, prefer a live connection (see
[screen-events.md](../recipes/screen-events.md)).

When a screen does poll:

- **Refresh only what changes and stays small.** Poll a 1-row totals report or a filtered
  slice of active rows (such as 20 open orders), never an unfiltered table.
- **Poll slowly.** Every 30 seconds (120 times an hour) or slower is enough for most
  dashboards.
- **Poll only while the page is visible.** Keep TanStack Query's
  `refetchIntervalInBackground: false` (the default) so a hidden tab sends zero requests. If
  you write your own timer without TanStack Query, skip the fetch unless
  `document.visibilityState === "visible"`.

```tsx
const totals = useOrderTotalsList(undefined, {
  refetchInterval: 30_000,
  refetchIntervalInBackground: false,
});

const openOrders = useOrders(
  { status: "open", sort: "updatedAt:desc", limit: 20 },
  { refetchInterval: 30_000, refetchIntervalInBackground: false },
);
```

### Measured against a generated server with 10,000 rows

We generated the TypeScript Fastify routes (`entityFile()`, `routesFile()`) and SQLite view
(`buildReportViews`) from the `Order` and `OrderTotals` model above (with `customerId`,
`reference`, `status`, `amountCents`, and `updatedAt` on `Order`), seeded 10,000 `Order` rows
(2,000 `open`, 6,000 `paid`, 2,000 `cancelled`), started the generated server on `127.0.0.1`,
and requested each URL over HTTP with `Accept-Encoding: gzip, br`.

All sizes below are **uncompressed response body bytes**. The generated server sent no
`Content-Encoding` header.

| Request | Rows | Bytes per answer (uncompressed) | Refreshes per hour (every 30 s) | Bytes per hour (uncompressed) |
|---|---|---|---|---|
| `GET /api/order_totals` | 1 | 59 B | 120 | 7,080 B (~7 KB) |
| `GET /api/orders?filter[status]=open&sort=updatedAt:desc&limit=20` | 20 | 2,501 B | 120 | 300,120 B (~293 KB) |
| Both together | 21 | 2,560 B | 120 | 307,200 B (~300 KB) |
| *(Comparison)* `GET /api/orders?limit=1000` | 1,000 | 123,656 B | 120 | 14,838,720 B (~14.2 MB) |

Both example refreshes together send **307,200 bytes an hour (~300 KB)** uncompressed — less
than a third of 1 MB (1,048,576 bytes), even before proxy compression. When the tab is hidden,
polling stops and traffic drops to 0 bytes.

## The limits a generated list already has

Every generated list route enforces bounds across all six ports (see
[api-contract.md](api-contract.md#sort--pagination)):

- **Entity and projection lists (`GET /<apiPrefix>/<entity>`):** **50 rows** by default when
  `limit` is omitted. An explicit `limit` above **1,000** is refused with
  `400 limit_too_large` (naming `maxLimit`, `?limit=` and `?offset=`, and
  `api.pagination.maxLimit`). Both numbers are configured with `api.pagination`
  (`defaultLimit` and `maxLimit`) in `.metaobjects/config.json`.
- **Many-to-many lists (`GET /<apiPrefix>/<source>/{id}/<relation>`):** the same **1,000**-row
  ceiling (`api.pagination.maxLimit`), since 1.4.0
  ([PR #893](https://github.com/metaobjectsdev/metaobjects/pull/893); see
  [m2m-list-limit-of-thousand.md](migrations/m2m-list-limit-of-thousand.md)). With no `limit`,
  the route returns the whole related set up to 1,000 rows and refuses 1,001 or more with
  `400 limit_too_large` — it never cuts silently. Pass `?limit=` and `?offset=` to read in
  pages.
- **View-backed reports (`GET /<apiPrefix>/<report>`):** with no `limit`, returns all rows up
  to **10,000** and refuses above that with `400 report_too_large` (configurable via
  `reportMaxRows`).
- **Filter safety caps:** a leading unescaped `%` in `like` is refused
  (`400 filter.leading_wildcard_disallowed`), and an `in` list caps at 100 values.

## Limit sorting to marked fields

Sorting a large table by an unindexed column reads the whole table. A list route can be limited to
sorting only on the fields your metadata marks sortable: `@sortable: true`, or `@filterable: true`
with no `@sortable`. Any other field — including an unmarked column and a field that says
`@sortable: false` — answers `400 {"error": "invalid_sort", "field": "<field>"}`. Credentials are
never sortable.

This narrows entities, projections and single-table hierarchies; a view-backed `object.report`
continues to sort on every derived field that has filter operators. TypeScript and Rust work this
way as shipped. C#, Java, Kotlin and Python still sort every non-credential scalar field by default
(until 2.0) and offer an opt-in setting on their route generator:

| Language | How to enable declared-only sort |
|---|---|
| **TypeScript** | As shipped (no setting needed) |
| **Rust** | As shipped (no setting needed) |
| **C#** | `new RoutesGenerator { Sort = RoutesSort.Declared }` in `codegen/Generators.cs` |
| **Java** | `<listSort>declared</listSort>` in `SpringControllerGenerator`'s `<args>` in `pom.xml` |
| **Kotlin** | `<listSort>declared</listSort>` in `KotlinSpringControllerGenerator`'s `<args>` in `pom.xml` |
| **Python** | `{ name: routes, options: { sort: declared } }` in `metaobjects.config.yaml` (or `router_generator(sort="declared")`) |

**C# (`codegen/Generators.cs`):**

```csharp
new RoutesGenerator { Sort = RoutesSort.Declared }
```

**Java (`pom.xml`):**

```xml
<generator>
  <classname>com.metaobjects.generator.spring.SpringControllerGenerator</classname>
  <args>
    <outputDir>${project.build.directory}/generated-sources/java</outputDir>
    <listSort>declared</listSort>
  </args>
</generator>
```

**Kotlin (`pom.xml`):**

```xml
<generator>
  <classname>com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator</classname>
  <args>
    <outputDir>${project.build.directory}/generated-sources/kotlin</outputDir>
    <listSort>declared</listSort>
  </args>
</generator>
```

**Python (`metaobjects.config.yaml`):**

```yaml
generators:
  - entity
  - filter-allowlist
  - name: routes
    options:
      sort: declared
```

Give each sortable field an index (an `index.lookup` starting with it). Before enabling the setting
on a live API, check which fields its clients already sort by: a screen that sends `?sort=` on an
unmarked column starts receiving `400 invalid_sort`. Shared contract scenarios:
[`fixtures/api-contract-conformance/declared-sort/`](../../fixtures/api-contract-conformance/declared-sort/)
(all six ports).

## Who compresses

**The reverse proxy, CDN, or hosting platform in front of the application compresses HTTP
responses.**

None of MetaObjects' generated servers (TypeScript Fastify or Hono, C# ASP.NET, Java or Kotlin
Spring, Python FastAPI, Rust axum) enables HTTP compression middleware. In the measurement
above, even the 123 KB response carried no `Content-Encoding` header when the client sent
`Accept-Encoding: gzip, br`.

Turn on `gzip` or `br` on the proxy or host in front of your app (such as Caddy, nginx,
Cloudflare, or your platform ingress). The systemd and Compose deployment packs do not generate
a reverse proxy either; configure compression on the proxy or tunnel you point at the app's
port. Only if an application serves browsers directly with no proxy in front should you wire
compression in your own server startup code (not inside generated route files).

## Two requirements your application can copy

You can record both rules in your own model as `requirement.architectural` nodes (see
[requirements.md](requirements.md)). Replace the `@implementedBy` entries with your own
entities or operational APIs:

```json
{ "metadata.root": {
    "package": "acme::shop",
    "children": [
      { "requirement.architectural": {
          "name": "answersOverOneKbAreCompressed",
          "@status": "live",
          "@statement": "Every HTTP response larger than 1 KB is served compressed when the client accepts gzip or br.",
          "@counterexample": "A deployed endpoint returns an uncompressed body larger than 1,024 bytes when requested with Accept-Encoding: gzip, br.",
          "@implementedBy": ["acme::shop::Order", "acme::shop::Customer"]
      }},
      { "requirement.architectural": {
          "name": "idlePageSendsAtMostOneMbPerHour",
          "@status": "live",
          "@statement": "An idle page transfers at most 1 MB of API responses per hour and stops polling while hidden.",
          "@counterexample": "Leaving a page open for 60 seconds with no input transfers more than 17,476 bytes of API responses, or keeps polling while the tab is hidden.",
          "@implementedBy": ["acme::shop::Order", "acme::shop::OrderTotals"]
      }}
    ]
}}
```

`meta verify` checks that these requirements resolve to real nodes in your model; it does not
call your deployed server. Check the numbers in a test against your deployed address (for
example, in the witness scaffolded by `requirement-tests`).

### Testing compression against a deployed address

Request a deployed list route whose uncompressed body is larger than 1,024 bytes (such as 50
rows) with `Accept-Encoding: gzip, br`, and assert that `Content-Encoding` is `gzip` or `br`:

```bash
curl -sS -D - -o /dev/null \
  -H 'Accept-Encoding: gzip, br' \
  'https://app.example.com/api/orders?limit=50' | grep -i '^content-encoding:'
```

If the uncompressed body is over 1,024 bytes and `Content-Encoding` is missing (or not `gzip`
or `br`), fail the test.

### Testing idle page traffic against a deployed address

Open the deployed page in a browser test (such as Playwright), wait for the initial load to
finish, and record every API response's byte size for 60 seconds with no user input:

```ts
let bytesIn60s = 0;
page.on("response", async (res) => {
  if (!res.url().includes("/api/")) return;
  const body = await res.body();
  bytesIn60s += body.byteLength;
});

await page.waitForTimeout(60_000);
expect(bytesIn60s * 60).toBeLessThanOrEqual(1_048_576);
```

For a page that polls, also check that no API requests fire while the tab is hidden
(`document.visibilityState === "hidden"`).

## See also

- [api-contract.md](api-contract.md#sort--pagination) — full list, filter, sort, and
  pagination contract across all six ports
- [reporting.md](reporting.md) — declaring and serving view-backed reports
- [business-rules.md](business-rules.md) — declared `operation.query` endpoints
- [requirements.md](requirements.md) — `requirement.architectural`, `meta verify`, and
  `requirement-tests`
- [screen-events.md](../recipes/screen-events.md) — live connections and event ordering for
  hand-written screens
