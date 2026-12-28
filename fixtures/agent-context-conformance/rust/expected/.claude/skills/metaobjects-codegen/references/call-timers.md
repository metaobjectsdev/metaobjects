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
- **Reading timings:** add `"libraries": ["timers"]` to `.metaobjects/config.json` and mount
  the `GET /timers` read address in your application (passing the environment variable name
  holding the secret key; when unset or empty, the address is not mounted). This is
  independent of `"timers": { "generate": true }` and works with manual timer calls alone.

## What is timed by itself

When `"timers": { "generate": true }` is enabled, only generated web routes, declared service
operations, and generated database calls are timed automatically. Nothing else is timed
automatically.

Built-in generators and runtimes that emit or run timers on `main`:

- **TypeScript:** `routesFile()` (`routes-file`), `routesFileHono()` (`routes-file-hono`),
  `serviceFile()` (`service-file`, which also times requests routed through `serviceRoutesFile()`
  and `serviceRoutesHonoFile()`), and `queriesFile()` (`queries`). `nodeSqliteQueriesFile()`
  (`node-sqlite-queries`) does not emit timers.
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

## When the project has its own generators

A project whose own or ejected generator writes the routes, repositories, or queries gets no
timers from `"timers": { "generate": true }` unless that generator reads the setting too.
Either copy the same timer call the built-in generator emits into your own template, or wrap
those calls by hand (or resync an unmodified ejected copy with `eject --force`).

## When to wrap by hand — and when not to

- **Wrap by hand only:**
  - Calls that leave the process: an outside HTTP or RPC service, an AI provider, a
    hand-written database query, a file or object-store read/write, or a queue call.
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
   `.metaobjects/config.json`, then regenerate.
3. Mount the `GET /timers` read address with the environment variable name holding the secret.
4. Find the calls in custom code that leave the process (HTTP clients, AI providers, own SQL,
   queues, files) and long jobs.
5. Wrap each slow call itself, once, with the model name and a fixed operation name; not the
   whole operation around it.
6. Run the application, exercise a normal call and a failing call, read `GET /timers`, and
   verify that the rows appear and that the failed call is counted.

## Naming rules

Pass the **full model name** as a string (`"acme::shipping::Shipment"`) and a **fixed operation
name** (`"priceCheck"`), so custom rows match generated rows. Never put an id, an address with
values, a customer or user name, or any request or row data in a name: each distinct
`(name, kind)` pair allocates its own record (capped at 10,000 per process, after which new
names collapse into one `__other__` / `overflow` row), and names are shown to whoever reads the
timings.

## Nesting and failures

- **Nested calls:** In TypeScript today, every timed call records (an automatic route calling a
  service or query records each layer). In Java, Kotlin, C#, Python, and Rust, inner automatic
  layers are suppressed while an outer timer is active so a call crossing generated layers is
  timed once at the outermost layer; an explicit manual timer call still records its own row
  (and suppresses automatic layers inside it).
- **Failures:** A client refusal with HTTP status below 500 counts as a call, not a failure.
  5xx errors, uncaught exceptions, panics, `Err` results (`try_timed*`), and cancelled async
  calls count as calls and failures. Errors pass through unchanged, and timer internals never
  make a call fail.

## Per-language API and mount

See your server language's reference page ("Call timers") for its manual timer call and
read-address mount.

**Rust** (`metaobjects::timers` — full reference in `docs/ports/rust.md`):

```rust
use metaobjects::timers::{default_timers, try_timed_async};

let quote = try_timed_async("acme::shipping::Shipment", "priceCheck", price_order(&order)).await?;
let rows = default_timers().snapshot(); // cumulative; never resets counters
```

Use `timed` / `try_timed` for sync calls and `timed_async` / `try_timed_async` for async calls;
manual calls work whether `timers.generate` is on or off.
