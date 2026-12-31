# Call timers

In-process call timers record calls, failures, min/max/total time, and 100 logarithmic
histogram buckets (`p50`, `p95`, `p99`) per `(name, kind)` pair in fixed memory — no background
thread, no growing sample list, and reading never resets counters. Nothing about timers is
metadata.

## Contents
- Turning timers on and reading timings
- What is timed by itself
- When the project has its own generators
- When to wrap by hand — and when not to
- Order of work
- Naming rules
- Nesting and failures
- Per-language API and mount

## Turning timers on and reading timings

- **Automatic timers:** off by default (absent or `false` leaves generated code
  byte-identical). Add `"timers": { "generate": true }` to `.metaobjects/config.json`, then
  regenerate.
- **Reading timings:** add `"libraries": ["timers"]` to `.metaobjects/config.json` (or declare
  `timers` under `<loader><libraries>` in `pom.xml` for Java and Kotlin, where the Maven plugin
  ignores the `config.json` key) and mount
  the `GET /timers` read address in your application (passing the environment variable name
  holding the secret key; when unset or empty, the address is not mounted). This is
  independent of `"timers": { "generate": true }` and works with manual timer calls alone.
  Compact text (`text/plain; charset=utf-8`) is the default; send
  `Accept: application/json` for a bare `TimerRow[]` JSON array, or (in the next release)
  `Accept: application/vnd.metaobjects.timers+json` for one JSON object
  `{ "startedAt", "copyId", "rows": [...] }` carrying the UTC process start time to the second
  (`YYYY-MM-DDTHH:MM:SSZ`), the process copy id, and the same rows (send
  `Accept: application/vnd.metaobjects.timers+json, text/plain;q=0.9` to fall back to text on
  older servers).
- **Timings page (TypeScript only):** optionally mount `GET <prefix>/timers/page` beside
  `GET <prefix>/timers` with `mountTimersPageRoute` (`@metaobjectsdev/runtime-ts/fastify`) or
  `mountTimersPageRouteHono` (`@metaobjectsdev/runtime-ts/hono`), using the same `keyEnv` and
  `prefix` (unregistered when `keyEnv` is unset or empty). The page reads `GET <prefix>/timers`
  in one `application/vnd.metaobjects.timers+json` request and sends its own strict SHA-256
  `Content-Security-Policy`; if your application sets its own CSP header on every page, leave
  `<prefix>/timers/page` out or the browser blocks the page.
- **Cloudflare Workers and custom `env`:** pass `env` (for example the Worker bindings object)
  to `mountTimersRoute` / `mountTimersRouteHono` and `mountTimersPageRoute` /
  `mountTimersPageRouteHono` when keys are not in `process.env`. On Cloudflare, each running
  copy keeps its own counts (lost when that copy stops), and pure computing shows as about
  `0 ms` because Workers does not advance clocks during CPU-only work.

## What is timed by itself

When `"timers": { "generate": true }` is enabled, only generated web routes, declared service
operations, and the generated database calls listed here are timed automatically. Nothing else
is timed automatically.

Built-in generators and runtimes that emit or run timers on `main`:

- **TypeScript:** `routesFile()` (`routes`), `routesFileHono()` (`routes-hono`),
  `serviceFile()` (`service`, which also times requests routed through `serviceRoutesFile()`
  and `serviceRoutesHonoFile()`), `queriesFile()` (`queries`), and `iamPolicyFile()`
  (`iam-policy`, `allows(...)`).
- **Java:** `SpringControllerGenerator`, `SpringServiceGenerator` (which also times
  `SpringServiceRoutesGenerator` calls), and `ObjectManagerDB`.
- **Kotlin:** `KotlinSpringControllerGenerator`, `KotlinServiceGenerator` (which also times
  `KotlinServiceRoutesGenerator` calls), `KotlinRepositoryGenerator`, and `ObjectManagerDB`.
- **C#:** `RoutesGenerator` and `ServiceGenerator` (which also times `ServiceRoutesGenerator`
  calls).
- **Python:** `routes` (`router_generator`), `service` (`service_generator`), and
  `ObjectManager` / `ObjectManagerDb`.
- **Rust:** `repository` (`meta_store`), `service` (`meta_service`), and `service-routes`
  (`meta_http`).

Generated callers that emit no timer (wrap calls to them by hand when they matter): TypeScript
`nodeSqliteQueriesFile()` (`node-sqlite-queries`), `callableFile()` (`callable`),
`apiClientFile()` (`api-client`), `auditEventsFile()` (`audit-events`), `traceHelperFile()`
(`trace-helper`), and `iamPolicyFile()`'s startup/deploy helpers (`missingPermissions`,
`seedPermissions`); C# `CallableGenerator` (and EF Core `DbContext` outside timed routes or
services); Java Spring Data `repository` outside timed controllers/services and `trace-helper`;
Kotlin `KotlinStoredProcGenerator` and `relations`; Python `trace-helper`; and Rust `client`.

## When the project has its own generators

A project whose own or ejected generator writes the routes, repositories, or queries gets no
timers from `"timers": { "generate": true }` unless that generator reads the setting too.
Either copy the same timer call the built-in generator emits into your own template, or wrap
those calls by hand (or resync an unmodified ejected copy with `eject --force`, spelled
`-Dforce=true` on `mvn metaobjects:eject`).

## When to wrap by hand — and when not to

- **Wrap by hand only:**
  - Calls that leave the process: an outside HTTP or RPC service, an AI provider, a
    hand-written database query, a file or object-store read/write, or a queue call.
  - Calls to the generated database callers that emit no timer (see "What is timed by itself").
  - Jobs or heavy steps that can take long (batch runs, imports, report rendering).
  - Wrap the slow call itself, not the whole operation around it: in Java, Kotlin, C#, Python,
    and Rust a manual timer hides the automatic rows inside it, so a timer around a whole job
    also hides its database calls; for a job whose inner calls matter, time those calls and
    leave the job alone.
- **Never wrap:**
  - Fast pure in-memory code (mappers, formatting, simple calculations) — it wastes CPU and
    memory without revealing real slowness.
  - Anything inside a tight loop — wrap the whole loop once on the outside instead.

## Order of work

1. Ensure the timer package is a **run-time dependency**, not only a development dependency
   (for example `@metaobjectsdev/runtime-ts` in `dependencies`, `MetaObjects.AspNetCore`,
   `metaobjects-metadata` / `metaobjects-core-spring`, `metaobjects`).
2. Add `"timers": { "generate": true }` and `"libraries": ["timers"]` to
   `.metaobjects/config.json` (Java and Kotlin: declare `timers` under `<loader><libraries>` in
   `pom.xml` instead of the `"libraries"` key), then regenerate.
3. Mount the `GET /timers` read address with the environment variable name holding the secret.
4. Find the calls in custom code that leave the process (HTTP clients, AI providers, own SQL,
   untimed generated database callers, queues, files) and long jobs.
5. Wrap each slow call itself, once, with the model name and a fixed operation name; not the
   whole operation around it.
6. Run the application, exercise a normal call and one that fails with a server error, read
   `GET /timers`, and verify that the rows appear and that the failed call is counted.

## Naming rules

Pass the **full model name** as a string (`"acme::shipping::Shipment"`) and a **fixed operation
name** (`"priceCheck"`), so custom rows match generated rows. For a call that belongs to no
model object (an outside API client, auth helper, webhook, or queue), pick a fixed
`package::Component` name (such as `"acme::billing::Stripe"` or `"acme::auth::Session"`) and
a fixed operation name. Never put an id, an address with values, a customer or user name, or
any request or row data in a name: each distinct `(name, kind)` pair allocates its own record
(capped at 10,000 per process, after which new names collapse into one `__other__` / `overflow`
row), and names are shown to whoever reads the timings.

## Nesting and failures

- **Nested calls and share of time:** In TypeScript today, every timed call records (an
  automatic route calling a service, policy, or query records each layer). In Java, Kotlin,
  C#, Python, and Rust, inner automatic layers are suppressed while an outer timer is active
  so a call crossing generated layers is timed once at the outermost layer; an explicit manual
  timer call still records its own row (and suppresses automatic layers inside it). Whenever
  both an outer timer and an inner timer record, "share of time" (`share`) counts the inner
  call's time in its own row and again inside the outer row's total.
- **Failures:** Every timed call counts as a call; errors pass through unchanged, and timer
  internals never make a call fail. What also counts as a failure depends on the timer:
  - Generated routes and services, the Rust generated repository, and every TypeScript timer
    (manual ones included): a client refusal (HTTP status below 500) is not a failure; a 5xx
    error or uncaught exception is. The Rust repository also does not count constraint
    violations.
  - Manual timers in Java, Kotlin, C#, and Python, and the automatic timers of
    `ObjectManagerDB`, the Kotlin repository, and Python `ObjectManager` / `ObjectManagerDb`:
    anything thrown is a failure, including a 404 thrown by an HTTP client.
  - Rust manual timers: `try_timed` / `try_timed_async` count every returned `Err` as a
    failure; `try_timed_with` / `try_timed_async_with` take a predicate so refusals under 500
    can be skipped; `timed` / `timed_async` never count `Err`. Panics and cancelled (dropped)
    futures count.

## Per-language API and mount

See your server language's reference page ("Call timers") for its manual timer call and
read-address mount.

**Rust** (`metaobjects::timers` and `meta_http::timers_router` — full reference in
`docs/ports/rust.md`):

```rust
use metaobjects::timers::try_timed_async;

let quote = try_timed_async("acme::shipping::Shipment", "priceCheck", price_order(&order)).await?;

// Mount GET /api/timers on axum (generated into meta_http when routes exist and either
// "libraries" includes "timers" or "timers": { "generate": true } is on):
let app = routes.merge(meta_http::timers_router("TIMERS_KEY", "/api"));
```

Use `try_timed` / `try_timed_async` (or `try_timed_with` / `try_timed_async_with` to filter
client refusals) for anything returning `Result`, and `timed` / `timed_async` only for calls
that cannot fail that way; manual calls work whether `timers.generate` is on or off. Without
generated routes, mount `GET /timers` with `metaobjects::timers_endpoint` or read in code with
`default_timers().snapshot()`.
