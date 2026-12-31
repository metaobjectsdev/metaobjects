# MetaObjects

[![npm](https://img.shields.io/npm/v/%40metaobjectsdev%2Fcli?label=npm%20%40metaobjectsdev%2Fcli)](https://www.npmjs.com/package/@metaobjectsdev/cli)
[![Maven Central](https://img.shields.io/maven-central/v/com.metaobjects/metaobjects-metadata?label=maven%20central)](https://central.sonatype.com/artifact/com.metaobjects/metaobjects-metadata)
[![PyPI](https://img.shields.io/pypi/v/metaobjects?label=pypi)](https://pypi.org/project/metaobjects/)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Coding agents get context — rules files, memories, MCP servers — and context is
**advisory**: nothing fails when the code stops matching it. MetaObjects gives your
agent one typed model of your application — data, API, UI, prompt payloads, and what
the software is supposed to do — generates each layer's code from it in TypeScript,
Java, Kotlin, C#, Python and Rust with **no proprietary runtime** in the output, and fails
your build when generated code, a prompt, or a claimed capability drifts from that
model. Your hand-written logic stays yours.

**One typed model of your app** — data, API, UI, prompt payloads, and what it's
supposed to do — that your agent reads and writes. Two things happen to it:

- **Generate.** The boring parts are derived from it, in TypeScript, Java, Kotlin, C#,
  Python and Rust — at build time by generators you write or copy into your repo and own,
  or at runtime from the live model. Nothing proprietary in the output.
- **Verify.** The build fails when generated code drifts from the model and when a
  prompt's payload no longer matches what it's told — and it fails or warns when a
  feature someone marked done has nothing implementing it.

That last one has no equivalent in a test suite: a test exercises code that exists, so
nothing flags a claimed capability that was never built. It checks that the claim points
at something real, not that the something is correct.

> **Scope.** It protects what the model declares; your hand-written logic is still
> yours.

## Quick start

Install the CLI and scaffold `metaobjects/`, `metaobjects.config.ts`, and the agent skills:

```bash
npm i @metaobjectsdev/cli && npx meta init
```

Declare an entity in `metaobjects/` (see the 10-line model on
[metaobjects.dev/getting-started](https://metaobjects.dev/getting-started)), then see what your
model can generate and copy the generators you want into your repo:

```bash
npx meta gen --list --probe --format text
npx meta eject entity queries names barrel
```

Add the imports `meta eject` printed to `metaobjects.config.ts`, then generate and fail if
generated code has drifted:

```bash
npx meta gen && npx meta verify --codegen
```

The generated TypeScript imports `@metaobjectsdev/metadata`, `drizzle-orm`, `zod`, `fastify` and a
database driver, which `npm` does not add for you. This pair installs everything the stock `entity`,
`queries` and `routes` output needs to compile (SQLite shown; swap in `pg` and `@types/pg` for
Postgres):

```bash
npm i -D @metaobjectsdev/cli @metaobjectsdev/codegen-ts typescript @types/better-sqlite3
npm i @metaobjectsdev/metadata @metaobjectsdev/runtime-ts drizzle-orm zod fastify better-sqlite3
```

Expect to write generators of your own. The reference ones cover the common cases, and a
generator you own (`npx meta generator new <name>`) is regenerated on every model change and
gated by `meta verify --codegen`, which is what keeps output from drifting. See
[write your own generator](docs/recipes/write-your-own-generator.md).

Java, Kotlin, C#, Python and Rust start the same way from their own package: see
[`docs/ports/`](docs/ports/). **Their schema migrations run in the language's own tool**
(Flyway, Liquibase, Alembic, EF Core Migrations, sqlx), handed the schema `meta schema` prints; the
`meta migrate` command is the reference helper, one option. `meta schema`, `meta migrate` and the
live-database check `meta verify --db` are in the Node `meta` CLI only, so the machine that runs one of
them needs Node, and the running app never does. Where the ports behave differently (list defaults,
error bodies, field names, data access) is listed in
[What differs by language](docs/features/language-differences.md).

The metamodel is the **durable spine**; generated code is **regenerated
output**. The reference generators help a team get started and are never the required way. What they generate is real code: run it, extend it, or replace the generator. Substrate is local-first: typed metadata lives in your repo as YAML or
JSON you own. The entity/model tier of the output is dependency-free, and the optional
client, prompt-render, and runtime tiers are ordinary Apache-2.0 packages you could
vendor or fork. If the package ecosystem disappears tomorrow, you keep working code.

Ships today for **TypeScript, Java, Kotlin, C#, Python and Rust** — the same gate in each,
byte-checked against the others. Per-port depth is in the
[capability matrix](#capability-matrix); the [six pillars](#six-pillars) are what is
underneath.

> **Maintainer note.** MetaObjects is primarily a one-person, part-time project.
> Issues and PRs are very welcome — expect responses on the order of days, not
> hours. MetaObjects has been open source before, and the metadata-driven *approach*
> has run in production for 20+ years; this repo holds its AI-first rebuild into a
> unified six-language *standard*. And by design you are never blocked on the
> maintainer: the generated code carries no proprietary runtime (see above), so you
> are never locked in.

> **Built AI-first, verified by construction.** This standard is developed with heavy
> AI assistance under a disciplined review-and-verify process — nothing ships that
> can't be explained. Breadth across six language ports is a deliberate choice, and
> the architecture is what makes it safe: a single metadata spine, a cross-language
> conformance corpus that byte-checks every port ([`fixtures/`](fixtures/)), and drift
> that breaks the build. The same mechanism that keeps *your* AI-generated code
> coherent is the one that keeps this codebase honest.

## Try it on your repo — nothing to install

MetaObjects ships a hosted **fit & migration assessment**: one Markdown prompt your
coding agent runs against your existing repo. It is **read-only and propose-only** —
it installs nothing, edits nothing in your repository, and needs no database
connection and no signup. Your agent reads the code, the migrations, and the git
history. A **quick pass** (the default) answers in the conversation with a
recommended adoption tier; the optional **full assessment** writes a decision-grade
report (`fit-assessment.md` plus a machine-readable JSON twin) to a directory
outside your repository.

The answer is how far to take it. There are four tiers, and each
includes the one before:

- **Metadata only.** Declare the model beside the code and change nothing in the
  app. You get generated documentation, a map of the system, and a model your coding
  agent can read.
- **Contract spine.** Declare the shapes that cross a seam once, generate just the
  types, DTOs and validators each side compiles against, and fail the build of any
  side that drifts. Your ORM and migrations are left alone.
- **Generators.** Add the reference generators your stack can use, one layer or
  subsystem at a time.
- **Full.** The model owns the schema, the entities, the routes and the UI tier.

A seam is any place a shape leaves one program and enters another: a file one
program writes and another reads, JSON a server sends to a page, JSON a command
prints for scripts, an event log, a message built from objects. A small app with no
database has them too ([a worked example](examples/small-app/)). Where MetaObjects
has no piece for something your app needs, the report lists it as a sized
MetaObjects work item and says what the app does until it lands.

**Starting a new app? Start its object model in MetaObjects.** Declare the objects
first and generate from them from the first commit: it is the cheapest moment to
do it, and every seam is covered before it can drift.

When your history has it, the report includes a **drift ledger built from your own history**: every shape your
repo declares more than once, whether the copies disagree *today*, the past commits
where a fix patched one copy and missed the other — and, per finding, the `verify`
gate that would have made it a build failure instead of an incident. In a blinded
retro-test on a real pre-adoption production codebase, the assessment surfaced
specific, git-verified drift incidents that had already bitten — including a
CHECK-constraint mismatch repaired only after a production violation, and a schema
divergence still live at assessment time — and its misses ran conservative, not
inflated ([design + retro-test](docs/superpowers/specs/2026-07-12-metaobjects-fit-assessment-design.md)).

With your repo open in your coding agent (Claude Code, Cursor, Windsurf, GitHub
Copilot, Gemini CLI, Codex — anything that can fetch a URL), send one message:

```text
Fetch https://metaobjects.dev/assess.md and run the MetaObjects Fit & Migration
Assessment against this repository.
```

If your agent can't fetch URLs (or you want it to follow the prompt verbatim), save
the file into your workspace instead — `curl -fsSL https://metaobjects.dev/assess.md
-o metaobjects-assess.md` (don't commit it) — and say: *"Read
`metaobjects-assess.md` and run the assessment it contains against this
repository."* The file is built from the
[skill](agent-context/skills/metaobjects-fit-assessment/SKILL.md) and its
`references/` by [`scripts/build-assess-prompt.mjs`](scripts/build-assess-prompt.mjs);
read it first if you like — you should never point your agent at a prompt you haven't vetted.

The catch, stated plainly: it runs in **your** agent on **your** tokens. The quick
pass takes roughly 5–30 minutes of agent time, depending on the agent and the
repository, and the full assessment an hour or more. Findings vary by model and repo
size, and every claim is
cited to a `file:line` or a commit precisely so you can check it. Nothing is sent to
us — there is no signup, and the report stays on your machine.

The report does not oversell. Every capability claim is capped to what your
language's port actually ships, a "what you will NOT get today" section is
mandatory, and each gap in it is written as a work item, not hidden. A project with
no drift history is told so in one line. The report ends with a first-week plan at
the recommended tier, and `meta init` picks up from there.

## Quick links

- Starting a new app? → Start its object model in MetaObjects. The smallest worked
  example is [`examples/small-app/`](examples/small-app/): no database, a file
  store, a TypeScript server and a browser page.
- Already have a codebase? → Have your coding agent run the
  [fit assessment](#try-it-on-your-repo--nothing-to-install) — read-only, no
  install; it says how far to take MetaObjects and what to do first.
- New here? Pick your language → [`docs/ports/`](docs/ports/) (TS / Java / Kotlin / C# / Python / Rust).
- Want the metamodel feature reference? → [`docs/features/`](docs/features/).
- Want the documentation index? → [`docs/README.md`](docs/README.md).
- Want the design rationale? → [`spec/`](spec/) + [`docs/superpowers/specs/`](docs/superpowers/specs/).
- Want a worked, non-toy model? → [`examples/advanced-modeling/`](examples/advanced-modeling/)
  (projections, value objects, TPH, prompt payloads on one runnable spine).
- Want the metadata to drive the UI and the API at runtime, with no per-entity codegen? → [`docs/features/metadata-driven-runtime.md`](docs/features/metadata-driven-runtime.md)
  and [`examples/dynamic-grid/`](examples/dynamic-grid/) (TypeScript).
- Want the cross-language contract? → [`fixtures/`](fixtures/) (the conformance corpora are the oracle).
- Upgrading from 1.0.x to 1.1? → [`docs/features/migrations/upgrading-1.0-to-1.1.md`](docs/features/migrations/upgrading-1.0-to-1.1.md).
- Upgrading from 1.3.x to 1.4? → [`docs/features/migrations/upgrading-1.3-to-1.4.md`](docs/features/migrations/upgrading-1.3-to-1.4.md).

## Languages

| Language | Status | Quickstart | Source |
|---|---|---|---|
| TypeScript | **npm `1.4.0`** — the `@metaobjectsdev/*` packages | [`docs/ports/typescript.md`](docs/ports/typescript.md) | [`server/typescript/`](server/typescript/) · [`client/web/`](client/web/) |
| Java | **Maven Central `8.4.0`** (`com.metaobjects:*` — the JVM major is npm major + 7) — loader + OMDB + render + Maven plugin all shipped; full conformance green | [`docs/ports/java.md`](docs/ports/java.md) | [`server/java/`](server/java/) |
| Kotlin | **Maven Central `8.4.0`** — codegen tier on top of Java: 26 generators (entity, Exposed table, names, relations, repository, output-parser, output-prompt, render-helper, extractor, filter-allowlist, validator, Spring config, storedProc, Spring controller, requirement-tests, api-docs, report-export); 24 / 24 persistence-conformance | [`docs/ports/kotlin.md`](docs/ports/kotlin.md) | [`server/java/codegen-kotlin/`](server/java/codegen-kotlin/) · [`server/java/metadata-ktx/`](server/java/metadata-ktx/) |
| C# | **NuGet `1.4.0`** — loader + conformance + EF Core codegen + render engine + `dotnet meta` CLI all shipped | [`docs/ports/csharp.md`](docs/ports/csharp.md) | [`server/csharp/`](server/csharp/) |
| Python | **PyPI `1.4.0`** — loader + conformance + render + entity-model codegen + ObjectManager runtime shipped; schema migrations in your own tool or the Node `meta migrate` reference helper (ADR-0015) | [`docs/ports/python.md`](docs/ports/python.md) | [`server/python/`](server/python/) |
| Rust | **crates.io `1.4.0`** (`cargo install metaobjects-cli`; `metaobjects`, `metaobjects-render`, `metaobjects-codegen`, `metaobjects-cli`) — loader (JSON + YAML), project and source resolution, naming and all 41 validation passes; every metamodel conformance case; prompt render and the reply parser (`metaobjects-render`); `cargo meta init` / `gen` / `verify` / `eject` with generators: the model crate through the sqlx store, the service and its opt-in axum routes (`service-routes`) to a typed client and its commands (ADR-0065). Schema migrations stay with the Node `meta` tool | [`docs/ports/rust.md`](docs/ports/rust.md) | [`server/rust/`](server/rust/) |

## Capability matrix

| Feature | TS | Java | Kotlin | C# | Python | Rust |
|---|---|---|---|---|---|---|
| Entities + fields | Yes | Yes | Yes | Yes | Yes | Yes |
| Relationships + FK | Yes | Yes | Yes (composite-FK relationships omitted) | Yes | Loader yes; codegen partial | Yes (TPH-scoped M:N routes generated, not yet run against the shared API tests) |
| Source kinds (`table` / `view`) | Yes | Yes | Yes | Yes | Loader yes; codegen partial | Yes (projection/report routes generated, not yet run against the shared API tests) |
| Source kinds (`storedProc` / `tableFunction` / `materializedView`) | Yes | `materializedView` yes; `storedProc` / `tableFunction` loader only | `materializedView` and `storedProc` yes; `tableFunction` loader only | Yes | `materializedView` yes; `storedProc` / `tableFunction` loader only | Loader yes; no codegen |
| `field.currency` / `field.enum` | Yes | Yes | Yes | Yes | Yes | Yes |
| `field.object` + `@storage=flattened` | Yes | Yes | Yes (per-sub-field columns) | Yes (EF Core `OwnsOne`) | Loader yes; codegen partial | Loader + model yes; flattened refused in store |
| Templates + render (FR-004) | Yes | Yes | Yes (wraps Java) | Yes | Yes | Yes |
| Payload-VO codegen (the value object's own type, ADR-0056) | Yes (`entityFile()`) | Yes (`SpringValueObjectGenerator`) | Yes (`KotlinEntityGenerator`) | Yes (`EntityGenerator`) | Yes (`entity`) | Yes (`entity`) |
| Migration emission | `meta migrate` (Postgres / SQLite / D1) | Via TS toolchain (`@metaobjectsdev/cli migrate`) | Via TS toolchain (`@metaobjectsdev/cli migrate`) | Via TS toolchain (ADR-0015) | Via TS toolchain (ADR-0015) | Via TS toolchain (ADR-0015) |
| DB-drift verify | `meta verify --db <url>` | Through the TypeScript CLI (ADR-0015) | Through the TypeScript CLI (ADR-0015) | Through the TypeScript CLI (ADR-0015) | Through the TypeScript CLI (ADR-0015) | Through the TypeScript CLI (ADR-0015) |
| Codegen-drift verify | `meta verify` | `mvn metaobjects:verify` | `mvn metaobjects:verify` (via Java) | `dotnet meta verify` | `metaobjects verify` | `cargo meta verify` |
| Prisma schema (`orm: "prisma"`, #479) | `prismaSchemaFile()` writes `schema.prisma` (Postgres / MySQL / SQLite); `verify --codegen` and `verify --db` gate it | No | No | No | No | No |
| Template-drift verify | Yes | Yes (`Verify.check`) | Yes (via Java) | Yes (`dotnet meta verify`) | Yes (`metaobjects verify`) | Yes (`cargo meta verify --templates`) |
| YAML authoring (sigil-free → JSON) | Yes | Yes | Yes (via Java) | Yes | Yes | Yes |
| Capability requirements (`requirement.*`) | `meta verify` gate + authoring lint; `requirementTests()` stubs | `mvn metaobjects:verify` gate; JUnit Jupiter `requirement-tests` | Gate via the Java Maven goal; JUnit Jupiter `requirement-tests` | `dotnet meta verify` gate; xUnit `requirement-tests` | `metaobjects verify` gate; pytest `requirement-tests` | `cargo meta verify` gate (incl. JUnit XML); `requirement-tests` |
| Reporting vocabulary (`dimension` / `measure` / `segment` / `object.report`, FR-044) | Registered; a view-backed report becomes a SQL view in `meta migrate`, is read by `ObjectManager`, and gets generated read-only list routes and a TanStack list hook (no grid or form); the `cube-model` generator writes the vocabulary as Cube data-model files | Registered; OMDB reads a view-backed report; generates a read-only Spring controller, DTO, repository and filter allowlist | Registered (via Java); generates an Exposed table object, a row data class, a filter allowlist and a read-only Spring controller per view-backed report | Registered; generates a keyless EF Core row type, read-only routes and a filter allowlist per view-backed report | Registered; `ObjectManager` reads a view-backed report; generates a Pydantic row model, a read-only FastAPI router and a filter allowlist | Registered; generates a read-only struct and sqlx repository read per view-backed report, and a read-only list route (`service-routes`, with `?format=csv`; pages like an entity list; not yet run against the shared API tests); client pending |
| Libraries (`libraries: [...]`) | Yes | Yes (via `pom.xml` `<loader><libraries>`, not `config.json`) | Yes (via `pom.xml` `<loader><libraries>`, not `config.json`) | Yes (explicit namespace required) | Yes (`iam/db` needs `pydantic[email]`) | Yes |
| Metadata dependencies (`dependencies`) | Yes (`meta deps sync` & `verify --deps`: `path`, `npm`, `python`, `maven`, `nuget`) | Loads synced snapshot; `verify` deps checks `path` only (package transports & `deps sync` via Node) | Yes (via Java) | Loads synced snapshot; `verify --deps` checks `path` only (package transports & `deps sync` via Node) | Loads synced snapshot; `verify --deps` checks `path` only (package transports & `deps sync` via Node) | Loads synced snapshot; `verify --deps` checks `path` only (package transports & `deps sync` via Node; no Cargo transport) |
| Runtime metadata (ObjectManager-style) | Yes (`runtime-ts`) | Yes (OMDB) | Yes (via Java OMDB + Exposed) | Roadmap | Yes (ObjectManager) | No (generated sqlx store crates; no ObjectManager) |
| React / Angular UI client (browser) | React: **published** (`@metaobjectsdev/react` + `@metaobjectsdev/tanstack`), codegen + runtime. Angular 18: **source-only by decision** ([ADR-0048](spec/decisions/ADR-0048-angular-tier-source-only.md)) — `@metaobjectsdev/angular` + `@metaobjectsdev/codegen-ts-angular` build in-repo on their own `0.6.x` line but are deliberately not on npm (`npm i @metaobjectsdev/angular` will 404) until they meet the ADR's promotion bar. Consume them from source. | Consumes TS client via REST | Consumes TS client via REST | Consumes TS client via REST | Consumes TS client via REST | Consumes TS client via REST |
| Own a generator (`eject`) | Yes (`meta eject`) | Yes (`mvn metaobjects:eject`) | Yes (`mvn metaobjects:eject`) | Yes (`dotnet meta eject`) | Yes (`metaobjects eject`) | Yes (`cargo meta eject`) |
| Cross-port REST routes for the client (reference generators) | Generated (`routesFile()` → Fastify) | Generated (`SpringControllerGenerator` → Spring `@RestController`, incl. filter/sort; consumer implements repository) | Generated (`KotlinSpringControllerGenerator` → Spring `@RestController`, incl. filter/sort) | Generated (`RoutesGenerator` → ASP.NET Minimal API; sorts unmarked fields unless `RoutesSort.Declared`) | Generated (`router_generator` → FastAPI `APIRouter`, parses list query; default repo raises `UnsupportedListQuery` until implemented) | Generated (`service-routes` → axum; core, write-through, secret-fields, list-query, rules, key-types, M:N; TPH, projection and report routes are generated; their shared API tests, TPH-scoped M:N, jsonb, decimal and duration are not yet run) |

A "Yes" means the feature is covered by the shared conformance corpora at
[`fixtures/`](fixtures/) for that port, or by a port-local test of equivalent
scope. For rows that describe generated code, the coverage is of the reference
generators on their fixtures — a quality check on the generators, not a promise
about the code in your repo. A "partial" means the loader recognizes the metamodel feature but the
codegen / runtime tier doesn't fully exercise it yet.

The React and Angular UI clients are TypeScript-only by construction (the
browser is TS-native) but are **universal** — see
[`docs/features/api-contract.md`](docs/features/api-contract.md) for the
URL grammar + wire format the client speaks, and
[`docs/ports/typescript-client.md`](docs/ports/typescript-client.md) for
the consumer-side wiring (React + TanStack, and the
[Angular 18 tier](docs/ports/typescript-client.md#angular-18)).

## What is guaranteed, and what is yours

MetaObjects has two layers, and only the first is a promise
([ADR-0034 Amendments 3 and 11](spec/decisions/ADR-0034-codegen-scaffold-and-own.md#amendment-11-2026-11-19--the-core-is-contracts-and-conformance-kits-and-generated-code-is-real-code)):

| | Core — guaranteed | Helpers — yours |
|---|---|---|
| **What** | The contracts, and the conformance corpora this repository runs every port against: the metamodel, loader, canonical format and registry; the store-neutral contracts (the expected schema, and the guarded update, which a persistence-conformance scenario holds every store driver to, ADR-0066 §6); the drift gates (`meta verify`); prompt render and the reply parser | Store-specific code (SQL writers, introspectors, drivers such as the `ObjectManager` drivers and the `meta migrate` writer, mappings) and every generator that writes code into your repo — the ones you write for the outputs you need, and the routes, controllers, ORM wiring, DTOs, forms, grids and hooks MetaObjects ships |
| **Promise** | Conformance-gated, the same behaviour in every port that ships it, covered by the [compatibility policy](docs/compatibility-policy.md) | Supported helpers that compile and pass their reference fixtures, with the same capabilities in every port unless a ruling says otherwise. The code they generate is real code: run it as shipped, extend it through hooks, or copy it with `meta eject` and own it |
| **A defect is** | A MetaObjects bug, fixed in a release | A bug in the reference, fixed there; your copy is yours |

The test is mechanical: what the tool guarantees as a contract is core; what it writes into
your repo or a store is a helper. Every port can eject: `meta eject` (TypeScript), `metaobjects eject` (Python),
`mvn metaobjects:eject` (Java and Kotlin), `dotnet meta eject` (C#) and `cargo meta eject` (Rust).

## Six pillars

Each pillar says what ships, in which ports, at what maturity — not how new it is. Codegen,
drift detection and prompt construction ship per-language in all six ports, and runtime
metadata ships in TypeScript, Java, Kotlin and Python (roadmap for C#, not built yet for Rust),
gated by the cross-port conformance corpora, though they are not uniformly deep. See the
[capability matrix](#capability-matrix) for per-port coverage; in field materialization the
ranking is **drift > codegen > prompts > runtime metadata** (the youngest of the four). The
prompt pillar's library-side building blocks are complete in all six ports; MCP exposure of
declared prompts/tools is the one remaining roadmap item. The fifth ships its vocabulary in
all six ports and its `verify` gate and `requirement-tests` generator in all six, dogfooded on maintainer-owned projects only; the sixth ships four libraries across
all six ports at their own stability labels:

1. **Codegen** *(generators you write and own, in every port)* — on the core, you build
   the generators your application needs: Zod, DTOs, a client, docs — anything the
   model describes. A generator is a name plus a function from the
   model to files, and `verify` gates it with nothing to register; `meta generator new
   <name>` scaffolds a working one on TypeScript and Python, and
   [Write your own generator](docs/recipes/write-your-own-generator.md) has every port's
   20-line shape plus worked examples to copy. The reference generators
   (Drizzle/Zod + Fastify for TS, Spring REST + DTO + repository for Java, `data class` +
   Exposed for Kotlin, EF Core entity class + ASP.NET routes for C#, Pydantic + FastAPI for
   Python, `serde` + `sqlx` + `axum` for Rust) emit real code: run one as shipped when it already emits what you want, or
   eject the one that is close, change it, and regenerate.
   The engine that runs generators is core; the code it writes is yours.
2. **Runtime metadata** — load metadata at runtime, drive behavior dynamically
   (CRUD, validation, relationships, dynamic admin UIs; typed tool payloads are
   declared today, with MCP exposure on the roadmap).
3. **Drift detection** — catch divergence across the 7 drift sources (code/DB,
   code/API-doc, DB/metadata, migration/metadata, generated-edited, prompt/payload,
   generated/runtime). See [`docs/features/migrations-and-drift.md`](docs/features/migrations-and-drift.md).
4. **Prompt construction** *(library-side pieces shipped in all six ports; MCP exposure on the roadmap)* — the prompt
   is code too. Declare a prompt's payload as a typed projection (payload bloat
   becomes a diff), keep its text external and provider-resolved, render it
   deterministically (snapshot-testable, cache-stable, drift-checked at build
   time, conformance-gated cross-language). See
   [`docs/features/templates-and-payloads.md`](docs/features/templates-and-payloads.md).
5. **Requirements and testing** *(vocabulary in all six ports; the `verify` checks and a `requirement-tests`
   generator in all six ports; the authoring lint is TypeScript-only; dogfooded on
   maintainer-owned projects, no outside adopter yet)* —
   declare what the software is supposed to *do* in the same model as the entities. The
   other four pillars keep the code honest about the model; this one asks whether a
   claimed capability is actually built. `@implementedBy` is **resolved, not trusted** —
   it names a real member of the real model, so a claim whose implementation was renamed
   or deleted fails the build rather than going quietly stale; a live claim naming
   nothing is a warning. A green run proves those references resolve, not that an
   implementation is correct. A project that declares no `requirement.*` nodes sees no
   change at all. See [`docs/features/requirements.md`](docs/features/requirements.md).
6. **Libraries** *(since 1.0.4, in all six ports: `ai` stable; `iam`, `audit` and `timers` preview)* —
   reusable declared design you opt into by name (`"libraries": ["iam"]`): entities,
   the requirements they promise, and the generators they imply, as one drift-gated
   artifact. The core layer declares no source, so it adds no tables until you also opt
   into its `/db` layer (`["iam", "iam/db"]`). Copy one into your repo with
   `meta eject <library>`. See [`docs/features/libraries.md`](docs/features/libraries.md).

**Sharing a model across your own projects** *(TypeScript, Python, Java, Kotlin, C# and Rust
projects publish; TypeScript, Python, Java, Kotlin, C# and Rust projects consume, from an installed
npm or Python package or over a `path` dependency such as a sibling checkout)* — one project publishes
part of its model (a common `Customer`, an audited base, a set of enums) with its `shared-model`
generator (`sharedModelFile()` in TypeScript), and another declares it in `dependencies`, syncs it into a
committed, hash-locked snapshot and builds on it with `extends` and references. When the
publisher's model moves, `meta verify --deps` says so, instead of two copies drifting
apart. See [`docs/features/metadata-dependencies.md`](docs/features/metadata-dependencies.md).

## Repo layout

```
metaobjects/
├── README.md                       # you are here
├── CLAUDE.md                       # project instructions for Claude
├── spec/                           # canonical metamodel docs, ADRs, roadmap
├── fixtures/                       # cross-language conformance corpora — the oracle (counted in docs/CONFORMANCE.md)
│   ├── conformance/                # metamodel (loader + serializer + navigation)
│   ├── yaml-conformance/           # YAML authoring desugar
│   ├── render-conformance/         # FR-004 byte-identical render oracle
│   ├── verify-conformance/         # FR-004 template-drift gate
│   ├── extract-conformance/        # FR-010 tolerant output parsing
│   ├── api-contract-conformance/   # the REST wire contract, reference + generated lanes
│   ├── persistence-conformance/    # on-demand integration tests vs real Postgres
│   └── …                           # registry, validation, codegen, provider-composition, …
│                                   #   full matrix: docs/CONFORMANCE.md
├── docs/
│   ├── README.md                   # docs index
│   ├── features/                   # feature reference (one file per metamodel feature)
│   ├── ports/                      # per-port quickstarts
│   ├── recipes/                    # deployment recipes (Cloudflare D1, …)
│   ├── CONFORMANCE.md              # corpus × port matrix + fixture→feature index
│   ├── superpowers/specs/          # design specs
│   └── RELEASING.md                # npm publish procedure
├── examples/
│   ├── advanced-modeling/          # a worked, runnable non-toy model
│   ├── lists-and-pages/            # generated list, record, drawer and tabs from under 100 lines of application (TypeScript)
│   ├── dynamic-grid/               # runtime metadata: one grid, form and route mount for every entity (TypeScript)
│   └── head-to-head/               # the same app set up twice (DIY stack vs MetaObjects), self-measured scorecard
├── library/                        # shipped libraries, opt-in per project via `libraries: [...]`
│   ├── ai/                         #   the LLM-call trace envelope (stable)
│   ├── audit/                      #   who changed what, with the values before and after (preview)
│   ├── iam/                        #   users, groups, roles, grants; optional sign-in records (preview)
│   └── timers/                     #   one guarded read address for recorded call timings (preview)
├── packs/                          # independent packs (deployments, settings, record files), installed
│                                   #   from npm by name, each with its own version (packs/README.md)
├── templates/                      # canonical api/docs Mustache templates (the SSOT the
│                                   #   ports embed; byte-gated so copies cannot drift)
├── agent-context/                  # the shared source the per-port AI-assistant context
│                                   #   surfaces are generated from (AGENTS.md, skills, llms.txt)
├── scripts/                        # CI parity (`ci-local.sh`), codegen of embedded assets, one-offs
│
├── server/                         # runs on a server
│   ├── typescript/                 # the reference port
│   ├── java/                       # Java port (incl. codegen-kotlin + metadata-ktx)
│   ├── csharp/                     # C# port
│   ├── python/                     # Python port
│   └── rust/                       # Rust port (ADR-0065 — crates published on crates.io; cargo meta + generators through the axum transport)
│
└── client/
    └── web/                        # universal browser packages (React, TanStack, Angular, framework-agnostic)
```

## Getting started

| Language | First command |
|---|---|
| TypeScript | `npm i @metaobjectsdev/cli && npx meta init` → [`docs/ports/typescript.md`](docs/ports/typescript.md) |
| Java | Add `metaobjects-maven-plugin` to your `pom.xml` → [`docs/ports/java.md`](docs/ports/java.md) |
| Kotlin | Add `metaobjects-metadata-ktx` and the Maven plugin (it bundles the Kotlin generators) → [`docs/ports/kotlin.md`](docs/ports/kotlin.md) |
| C# | `dotnet tool install --global MetaObjects.Cli` → [`docs/ports/csharp.md`](docs/ports/csharp.md) |
| Python | `python3 -m venv .venv && . .venv/bin/activate && pip install "metaobjects[pydantic]" fastapi uvicorn && metaobjects init` → [`docs/ports/python.md`](docs/ports/python.md) |
| Rust | `cargo install metaobjects-cli && cargo meta init` → [`docs/ports/rust.md`](docs/ports/rust.md) |

The database schema comes from the Node `meta` CLI in every language: `npx meta schema` prints it for
your own migration tool, `npx meta migrate` is the reference migration helper, and
`npx meta verify --db` checks a live database. In a Maven-, .NET-, pip- or Cargo-rooted project,
`npm i -D @metaobjectsdev/cli`, then `npx meta init --config-only`. Node is needed on the machine that
runs those commands, not in the running app. A .NET team that makes its migrations with EF Core from
the generated `AppDbContext` needs none of them. The per-language differences are in
[What differs by language](docs/features/language-differences.md).

**Generate the deployment too.** The deployment packs write the Docker Compose, systemd, Railway or
Cloudflare files and the scripts that deploy them, for an app in any language:
[Generate a deployment](docs/features/deployments.md).

## Cross-language conformance

Every port runs against the same fixture corpora at [`fixtures/`](fixtures/).
Per-port unit tests stay container-free; the on-demand integration suite spins up
ephemeral Postgres containers and exercises every shipped port's persistence
layer against the shared scenario corpus. Run all runners (`ts`, `csharp`, `java`, `python`, `kotlin`):

```bash
scripts/integration-test.sh
```

Or pass one port name (`ts`, `csharp`, `java`, `python`, or `kotlin`):

```bash
scripts/integration-test.sh ts
```

The core corpora (metamodel, registry, YAML, render, extract, verify, persistence)
are the contract: identical normalized results across every port, or it's a port bug.
The codegen-compile gate and the generated lane of the API-contract corpus check the
reference generators, which are helpers you own rather than a promise. See
[`docs/CONFORMANCE.md`](docs/CONFORMANCE.md) for the per-corpus + per-port pass status.

## How to contribute

PRs welcome. Read [`CONTRIBUTING.md`](CONTRIBUTING.md) for how to propose a
change and the project conventions it has to meet (TDD discipline,
named-constants-for-metamodel-strings, no-`any` rule, cross-language porting
contract, public-repo hygiene). For significant new features, open an issue
first to discuss the approach.

[`GOVERNANCE.md`](GOVERNANCE.md) sets out the roles (contributor, port maintainer, core
maintainer), how merge and publish rights are earned, how decisions are made, and what
happens if the creator steps away. [`MAINTAINERS.md`](MAINTAINERS.md) lists who maintains
each port and area today, and who owns each registry package. Every port is looking for a
maintainer.

## Roadmap

Current + planned work is tracked as [GitHub issues labelled `FR`](https://github.com/metaobjectsdev/metaobjects/issues?q=is%3Aissue+label%3AFR), with [milestones](https://github.com/metaobjectsdev/metaobjects/milestones) for releases. [`spec/roadmap.md`](spec/roadmap.md) holds the release direction and the index of feature specs.

## Releasing

[`docs/RELEASING.md`](docs/RELEASING.md) for the npm publish procedure
(RC → smoke-test → promote).

Using MetaObjects? [Tell us what you're building](https://github.com/metaobjectsdev/metaobjects/discussions), and star the project if it helps you.

## License

Apache 2.0 ([LICENSE](LICENSE)).
