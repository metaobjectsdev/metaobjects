# Capability sheet — what each port ships (never promise across these lines)

## Contents
- Metadata only: the model, its documentation and the systems view
- Contract-only generation, per port
- Seams inside one app: files, a page, command output, messages
- What contract-only does not do
- Full-stack caps per port
- Reporting, requirements and the wire setting (1.1)
- Per-port capability table
- Not shipped, never promise

Paths are relative to the MetaObjects repository on GitHub.

<!-- shared:start release-line — generated from agent-context/servers (the newer of the CLI package version and the last published release); edit that, not this block -->
Written for MetaObjects 1.4.1 / Maven 8.4.1.
<!-- shared:end release-line -->

**Metadata only (the model declared beside the code; no generated code compiled or shipped)** —
the METADATA ONLY tier. It works on any stack, because the metadata is plain files and the
application never imports MetaObjects.

- **The model loads and is checked.** Objects, fields, relationships, identities, value objects
  and requirements load in every port. The loader refuses an unknown attribute and an unresolved
  reference, and `meta verify` reports a requirement whose `@implementedBy` names nothing
  (`docs/features/requirements.md`). `meta types` lists the vocabulary the installed build
  registers.
- **Generated documentation.** The `docs-site` generator writes the model explorer as static
  files: a model map of every top-level node and the edges between them, a page per object, a
  generic page for every other top-level node, and requirement and gap pages
  (`docs/features/explorer-site.md`). `api-docs` and `agent-docs` write Markdown pages for people
  and for coding agents (`docs/features/docs-view.md`). Each is a generator in the project's
  list, run by `meta gen`; the output is documentation, not application code.
- **The systems view.** `system.software`, its apps (`app.service`, `app.job`, `app.client`),
  its resources (`resource.*`), roles, grants and the APIs between apps are declared in the
  same model, checked by `meta verify`, and shown on the model map and the generic pages. This
  vocabulary is **experimental since metamodel 1.4** (ADR-0070): it may change in a minor
  release, the core generates no application code from it, and a build that does not register
  it (`meta types system` lists no `system.software`) gives the documentation of the objects alone.
- **What it does not do.** Nothing compares the metadata to the application code. The model is
  as true as its author made it until the application compiles against one generated type,
  which is the first step of the next tier: `docs/features/adopting-existing-models.md` proves a
  generated shape equal to an existing hand-written one without moving a call site.

**Contract-only generation (types, DTOs, validators; no ORM, no routes)** — the CONTRACT SPINE
building block. Every generator is a reference helper an adopter selects, ejects and owns
(`docs/features/own-your-codegen.md`); none is run unless wired.

| Port | Select | Emits for a contract | Source |
|---|---|---|---|
| TypeScript | the `entity` reference generator in a target with `runtime: false`; or `plain-contracts` for zero dependencies | `entity`: Zod schemas + inferred TS types, for entities, value objects and projections alike; the validators need `zod` at run time, and there is no `drizzle-orm` or `runtime-ts` import. `plain-contracts`: interfaces + `parse<Name>()` validators with the same rules, needing nothing at run time | `server/typescript/packages/codegen-ts/src/metaobjects-config.ts` (`TargetConfig.runtime`), `.../src/templates/entity-file.ts`, `.../src/templates/plain-contracts.ts` |
| Java | `SpringDtoGenerator` (a record per concrete entity or projection, whatever its source, with jakarta validation annotations) and `SpringValueObjectGenerator` (a record per value object) | Java 21 records; your JPA/JDBC entity stays hand-written | `server/java/codegen-spring/src/main/java/com/metaobjects/generator/spring/` |
| Kotlin | `KotlinEntityGenerator` | plain Jackson-compatible data classes per entity and value object | `server/java/codegen-kotlin/src/main/kotlin/com/metaobjects/generator/kotlin/` |
| C# | `EntityGenerator`, with the contract declared **sourceless** | a POCO with DataAnnotations and no EF mapping (a sourced entity gets `[Table]`/`[Key]`/`[Column]`) | `server/csharp/MetaObjects.Codegen/Generators/EntityGenerator.cs` |
| Python | the `entity` generator | Pydantic models (no ORM of any kind) | `server/python/src/metaobjects/codegen/generator_registry.py` |
| Rust | the `entity` generator (`cargo meta gen`; `cargo install metaobjects-cli`) | `pub struct`s, `serde` derives and `validate()` (no ORM or routes) | `docs/ports/rust.md` |

- **A sourceless object is shape only.** Declared without a `source.rdb`, an object generates its
  type and nothing else: no table, no migration, no routes (`docs/features/libraries.md`).
  A TypeScript model of only value objects and sourceless projections needs no `dialect`
  (`server/typescript/packages/codegen-ts/src/db-emitting.ts`).
- **A TypeScript package that may add no run-time dependency**: `meta init --with-plain-contracts`
  scaffolds `plain-contracts` (preview) with MetaObjects in `devDependencies` only
  (`docs/features/business-rules.md`). For its SQLite access, see TS under the full-stack caps.
- **The drift gate per port** — regenerate in memory and diff: `meta verify --codegen`
  (TS); `mvn metaobjects:verify` (Java/Kotlin; unset `meta.verify.mode` runs both the codegen and the template gate); `dotnet meta
  verify --codegen` (C#; bare `verify` runs it when `csharp.outDir` (or `--out`) and `codegen/Generators.cs` are present);
  `metaobjects verify` (Python; `--codegen` is part of the default); `cargo meta verify --codegen`
  (Rust). Since 1.2 a bare `verify` runs codegen drift, prompt templates, the business-rules gate,
  and the requirement ledger, skipping with a note any gate it has no
  configuration for. Source: `docs/features/cli.md`, `docs/ports/rust.md`.
- **Generated code compiles**: a codegen-compile gate compiles every port's emitted model tier
  with its real compiler in CI (`docs/CONFORMANCE.md`, "Split coverage").
- **Sharing a model** (`docs/features/metadata-dependencies.md`): in one repository, every port
  reads the same metadata directory (`sources`), so a TS service and a Java, C# or Python
  service can generate from one declaration today. **Across repositories**, a published model
  with a hash-locked snapshot works in every port: **TypeScript, Python, Java, Kotlin, C# and Rust
  publish** it (`sharedModelFile()`, or the `shared-model` generator through `metaobjects gen`,
  `metaobjects:generate`, `dotnet meta gen` and `cargo meta gen`, all ejectable); **TypeScript,
  Python, Java, Kotlin, C# and Rust consume** it at
  build time (a committed `.metaobjects/deps/` snapshot loaded ahead of the project's own files;
  `extends`/overlay onto a dependency's node resolves; imported nodes are not generated unless
  `scope.include` names their package), and the Spring runtime auto-loads the snapshot. Every port
  can check drift (`meta deps check`, `metaobjects deps check`, `mvn metaobjects:verify
  -Dmeta.verify.mode=deps`, `dotnet meta verify --deps`, `cargo meta verify --deps`). The Node `meta deps sync` is the only
  writer of the lock and snapshot, so a Java, Kotlin, C#, Python or Rust consumer needs Node to sync.
  Dependencies come from a `path`, an npm or Python package, a Maven artifact (a JAR in the local
  repository) or a NuGet package; only Node resolves the package transports in `check`.
  A JVM classpath read with no committed snapshot is not built. Plain vendoring (`docs/features/metadata-sources.md`, "Vendoring") still works and
  carries no upstream hash check. Source: `docs/features/metadata-dependencies.md`, "Phase 2".
- **Libraries** (`docs/features/libraries.md`): `iam` (preview) and `ai` (stable) ship as
  declared designs; the core layer is sourceless and adds no tables. Mention one only when the
  target is hand-building the same design.

**Seams inside one app: files, a page, command output, messages.** A seam does not need a
second service. `examples/small-app/` is a working one with no database: a shell script appends
JSON lines, a TypeScript server reads them and serves JSON to a browser page, a command prints
the same JSON, and a notice is rendered from a template
(`docs/recipes/small-app-file-store.md`).

- **A file or record one program writes and another reads.** Declare the record as an
  `object.value` (or a sourceless `object.entity` when it has an identity). The contract
  generators in the table above write its type and validator, so a reader checks each line as
  it enters the program. A shell script pipes a document, or JSON lines with `--jsonl`, through
  the Node CLI's `meta validate <Object>` (preview). Use it where Node is at hand and the JSON is
  in the TypeScript port's wire form; use JSON Schema (below) for a reader or writer in a language
  with no generator, or for JSON another port writes in its own form.
- **There are no generated file readers, writers or appenders**, for JSON Lines, CSV,
  `key=value` or any other format, and no file locking. No source subtype for a file is
  registered. The few lines that read and write the file are hand-written over the generated
  validator, or come from a generator the project writes.
- **JSON a server sends to a browser page.** With a TS build step, the page imports the
  generated type (`import type`, zero runtime bytes) or Zod schema and the server builds the
  response as the same type. A page with no build step cannot import types or a validator: the
  server still compiles against the generated type, and the page uses generated JSON Schema or
  an owned generator (record any missing browser artifact as a work item). Routes, TanStack
  hooks, grids, forms and the typed `api-client` are generators (the per-port table below).
- **JSON a command prints.** The same generated type on the producing side, and the JSON
  Schema for whatever reads it.
- **A store with no database.** Sourceless entities generate types and create/PATCH validators
  and need no `dialect`. `meta migrate` and `verify --db` have nothing to do.
- **A message, notice or email built from objects.** `template.output` with a typed payload:
  the text lives in a file, the `render-helper` generator writes a typed render function (which
  imports `@metaobjectsdev/render` at run time), and `verify --templates` fails when the text
  names a field the payload does not declare. In TypeScript `meta gen` always reads template
  bodies from `templates/` while `meta verify` defaults to `prompts/`, so put the files in
  `templates/` and pass `--prompts templates` to `meta verify` so both read one folder.

**Out of the box, contract-only does not** (say so when it matters, and say the fix):
- ship a generator for TypeORM entities, SQLAlchemy/Django models or JPA entities — alongside
  those ORMs the shipped contract is Zod/TS types, records, POCOs or Pydantic models *next to*
  the ORM model. **Prisma is the exception (TypeScript):** under `orm: "prisma"`, `prisma-schema`
  generates `schema.prisma` from the model for Postgres, MySQL or SQLite, `verify --codegen` fails
  on a hand edit, and `verify --db` checks the database Prisma pushed (Postgres, SQLite).
  Views, expression/partial indexes and SQLite CHECKs are refused, not dropped
  (`docs/recipes/prisma.md`);
- ship an AsyncAPI generator;
- reach a consumer outside the six ports (Go, Ruby, PHP, Swift…) directly. (Rust is the sixth
  port, generating crates with `cargo meta gen`; its own crates are on crates.io:
  `docs/ports/rust.md`.)

**Each of those is a generator the project writes**, and that is the primary codegen path, not
a workaround: a generator is a function from the loaded model to files, a few dozen lines, and
`verify --codegen` gates its output like any other. `meta generator new <name>` scaffolds one in
TypeScript; `docs/recipes/write-your-own-generator.md` shows every port. Price it in the wedge (a
day or two for a first generator), and do not report it as impossible.

**OpenAPI and JSON Schema are stock TypeScript generators since 1.3.0.** `openapi` writes one
OpenAPI 3.1 document for the generated REST surface, and `contract-schema` writes JSON Schema 2020-12
for each object's read, create and update shapes, plus a strict structured-output subset. A project
on any port runs them through the Node `meta` CLI. They reach the languages outside the six
ports through those languages' own OpenAPI tooling, and oasdiff over two emitted documents checks a change
against the last release (`docs/features/contract-emitters.md`). An assessment of an estate pinned
before 1.3.0 counts these as generators the project writes, from the examples in
`docs/recipes/write-your-own-generator.md`.

**Contract-only cannot:**
- bind a shape to a queue, topic or transport as declared vocabulary (the declared-API
  vocabulary is experimental, and only `binding.rest` has generators: `binding.messaging` and
  `binding.file` load and verify, and no generator reads them); a generator can still emit
  per-transport code from the shapes;
- promise byte-identical JSON from type-only output: field-name casing on the wire follows each
  consumer's serializer settings (the byte-identical REST wire is a property of the *generated
  routes*, gated by every port's API-contract conformance tests). Check it in the wedge.

- **Reporting** (`docs/features/reporting.md`, metamodel 1.1; relative `startOf` windows 1.2): `dimension.*`,
  `measure.*`, `segment.filter` and `object.report` load and validate in every port. A report with
  a read-only `source.rdb @kind: view` is lowered to a SQL view by `meta migrate` (Postgres, SQLite,
  D1; MySQL SQL from `buildReportViews`), and the TypeScript, C#, Java, Kotlin and Python generators
  serve it as one read-only list route (rows past a 10,000 cap answer `report_too_large`). The
  `report-export` generator adds `?format=csv|json|xml` in the same five. Rust has no
  `report-export`: its `service-routes` report list pages like an entity list and answers
  `?format=csv` (`docs/features/reporting.md`, "Exporting a report"). The TypeScript `cube-model` reference
  generator exports it to Cube. TanStack gets a list hook only: no grid or form for a report.
- **Requirements** (`docs/features/requirements.md`): `requirement.functional` / `.architectural`
  load in every port. The `verify` requirement gate runs in all six ports (TypeScript, C#, Java,
  Kotlin, Python and Rust), including `--requirement-results` JUnit XML verification
  (`WARN_REQUIREMENT_LIVE_NOT_VERIFIED`, error under `--require-verified` or
  `"verify": { "requirements": { "verified": "required" } }`). The strict implementer form is
  `--require-implementers` (TS, Python, C#, Rust), `-Dmeta.verify.requireImplementers=true`
  (Java/Kotlin), or `META_REQUIRE_IMPLEMENTERS=1`. A passing test proves the test ran, not that
  it tests the claim. The `requirement-tests` generator ships in all six ports and scaffolds one
  test per claim, which a hand-written witness fills. A project with writable entities and no
  requirement gets one `verify` warning (`WARN_REQUIREMENT_LEDGER_EMPTY`; off with
  `"verify": { "requirements": { "missing": "off" } }`).
- **Wire setting**: `"wire": {"decimals", "nullMembers"}` in `.metaobjects/config.json`, read by every
  port's codegen (Rust honors `nullMembers` and always emits exact decimal text). Default `native`: each language's standard JSON (C#/Java/Kotlin decimals as numbers,
  Python/TypeScript as strings). `decimals: "string"` + `nullMembers: "omit"` gives the identical
  cross-port form (`docs/features/api-contract.md`, "The wire setting"). Physical names default to
  `snake_case` in every port via `naming` (`literal` keeps field names).
- **Eject** works in all six ports (`meta eject`, `metaobjects eject`, `mvn metaobjects:eject`,
  `dotnet meta eject`, `cargo meta eject`); documentation pages are generators in the generator list in every port.

**Full-stack caps per port:**
- **Schema pillar** (`meta migrate`, `verify --db`): Node `meta` CLI only; Postgres, SQLite, D1
  only. Any other database: out for that database; data access unaffected. On Postgres, drift is
  decided by applying the model to a scratch (shadow) database and diffing catalogs
  (`--shadow-db`, `SHADOW_DATABASE_URL` or `migrate.shadowDatabaseUrl`; else a database `CREATE`d
  on the server when the role may, else a rolled-back probe); SQLite, D1 and offline plans compare
  by text (`docs/features/migrations-and-drift.md`).
- **Credentials and excluded fields** (`docs/features/api-contract.md`, "Credentials and excluded
  fields"): in every port the generated create/PATCH/PUT ignore a `@formExclude` field or a
  `@secret` credential (a `view.password` field without `@secret` is still treated as one, except on a value object's member, whose value is sent), and a credential is never returned; your own code still reads and
  writes it. A `@required` field with either mark makes the generated create fail.
- **TS**: Drizzle/Zod + Fastify or Hono routes with the filter-operator grammar, TanStack/React UI
  codegen + runtime, migrations. The only port with UI codegen + runtime. For SQLite with no added
  package (preview), `node-sqlite-queries` writes the query functions over Node's built-in `node:sqlite` and
  `schema-module` writes the DDL as an importable module (Node 22.13+; no routes run on them), and
  `meta migrate` / `verify --db` open a local file through it when libsql is not installed
  (`docs/ports/typescript.md`).
- **Java/Spring**: DTO records, controllers (full filter grammar via the generated allowlist +
  `FilterParser`), filter/sort allowlists, repository *interfaces* (the consumer implements them;
  the existing ORM sits behind unchanged), payload records, output parsers. The `entity`
  generator (`JavaObjectCodeGenerator`, in `metaobjects-codegen-base`) writes entity classes
  when the project wires it; the Spring lane does not need them. `mvn metaobjects:generate` / `:verify` (no live-DB mode).
- **Kotlin/JVM**: entity + Exposed table + Spring controller + payload + relations + filter
  allowlist + a startup validator that checks the Exposed tables against the model (not field validation) + output parsers.
- **C#**: EF Core entities + `AppDbContext` + CRUD minimal-API routes + render/payload/verify via
  `dotnet meta`; no metadata-driven runtime tier; no migrate surface. Namespaces come from the
  metadata package bindings; with none set, each type takes its own package (`acme::billing` is
  `Acme.Billing`), and `csharp.namespace` forces one flat namespace (`docs/ports/csharp.md`).
- **Python**: Pydantic + router + payload/parsers + `ObjectManager` runtime; the consumer wires the
  FastAPI router and repository; `metaobjects gen`/`verify` (no migrate).
- **Rust**: entities, a `client` (reqwest), `commands` (clap), a `repository` (sqlx), `service` and
  `service-routes` (axum), installed from crates.io with `cargo install metaobjects-cli`
  (`docs/ports/rust.md`). The table below says what it does not generate yet.
- **Prompt pillar**: render + payload codegen + `verify` templates + the reply parser for a
  responding `template.prompt` (`@responseRef`) + the tolerant `extract` + the output-format
  fragment, in TypeScript, C#, Java, Kotlin, Python and Rust (Rust writes the `extract` inside
  `output-parser`, the other ports in a separate `extractor` generator).
  `template.output` emits no parser. A template body may be Jinja (`.jinja`,
  `.j2`, `.jinja2`) in Python and TypeScript only; Java, Kotlin, C# and Rust render Mustache and
  refuse a Jinja-only body with `ERR_TEMPLATE_ENGINE_UNSUPPORTED`. MCP exposure of declared prompts/tools
  is not shipped.
- **Business rules** (ADR-0066, experimental vocabulary): a lifecycle is a `transition.action`
  on a status enum, a named action an `operation.command`, a named read an `operation.query`,
  and each carries a permission point. The vocabulary loads, and the rules gate of `verify` checks
  it, in TypeScript, C#, Java, Kotlin, Python and Rust. The TypeScript `service` generator
  (`serviceFile()`, behind the `service-routes` Fastify or `service-routes-hono` transport;
  `meta init --with-services` wires them) generates
  each package's lifecycles, commands, queries and permission points: a command per transition
  that no declared command claims, a shell per declared command and query whose body you write, and at run time the
  permission check, the state check and the guarded update. Rust's `service` generator does the
  same over its `repository` store crates. Elsewhere a service layer is a generator the project
  writes. On Cloudflare D1
  (`serviceFile({ interactiveTransactions: false })`) a declared command is refused
  (`ERR_STORE_NO_INTERACTIVE_TX`) and generation fails; a package with no declared command still
  generates its transitions and queries.
**Per-port capability table** (each row's ports are derived from each port's real generator list,
or from the conformance tests that prove the behaviour; "—" means that port does not generate or
run it, and the project writes it):

<!-- shared:start port-matrix — generated from agent-context/shared/capabilities.yaml; edit that, not this block -->
| Capability | TypeScript | C# | Java | Kotlin | Python | Rust |
|---|---|---|---|---|---|---|
| Entity classes and their data-transfer shapes | yes | yes | yes | yes | yes | yes |
| Value objects | yes | yes | yes | yes | yes | yes |
| Read-only projections | yes | yes | yes | yes | yes | yes |
| Another name for a field in the JSON (`@jsonName`) | yes | yes | yes | yes | yes | yes |
| Stored procedures and table functions | yes | yes | — | yes | — | — |
| Data grids from a layout | yes | — | — | — | — | — |
| Prompt render, payload and the reply parser | yes | yes | yes | yes | yes | yes |
| Document and email rendering | yes | yes | yes | yes | yes | yes |
| Jinja template bodies | yes | — | — | — | yes | — |
| Typed LLM call trace helpers and cost recording | yes | — | yes | — | yes | — |
| Business rules enforced in a generated service layer | yes | — | — | — | — | yes |
| Declared commands and queries served by generated routes over a hand-written body | yes | yes | yes | yes | yes | yes |
| A typed client of an API's declared operations | yes | — | — | — | — | — |
| Business-rule name constants | yes | yes | yes | yes | yes | yes |
| Persistence-free contract types | yes | yes | — | — | — | yes |
| Deploy settings checked against the model (`meta verify` settings rules) | yes | — | — | — | — | — |
| The names an app reads, derived from the model (`names.json`, `addresses.md`) | yes | — | — | — | — | — |
| Each relational database's roles and grants as a PostgreSQL script that can run again | yes | — | — | — | — | — |
| A Docker Compose project per site, with provisioning from the grants (compose pack) | yes | — | — | — | — | — |
| A throwaway Docker Compose test stack per ephemeral test environment (compose pack `compose.test.yaml`) | yes | — | — | — | — | — |
| A systemd service or timer per app on a Linux host, with a deploy script that checks health and rolls back (systemd pack) | yes | — | — | — | — | — |
| A Railway project as Infrastructure as Code, with its databases, variables, deploy and check scripts, from the same model as Compose and systemd (railway pack) | yes | — | — | — | — | — |
| Cloudflare Workers and Pages projects, with a Worker's D1, KV, R2 and queue bindings from the grants, and its deploy, secret sync and check scripts, from the same model as Railway, Compose and systemd (cloudflare pack) | yes | — | — | — | — | — |
| Secret-store files written from the settings (config pack `keys.manifest.json`, `.keys-axi.toml`) | yes | — | — | — | — | — |
| Terraform for AWS (one stack per environment, target and system - Aurora, S3 and SQS), from the same model as Railway, Compose and systemd (terraform-aws pack, preview) | yes | — | — | — | — | — |
| Readers and writers for record files - JSON, JSONL, key=value and Markdown lists (files pack `recordCodecFile()`, preview) | yes | — | — | — | — | — |
| Declared reports served as read-only list routes | yes | yes | yes | yes | yes | yes |
| CSV, JSON and XML report export | yes | yes | yes | yes | yes | — |
| Cube data model export | yes | — | — | — | — | — |
| Requirement titles and summaries | yes | yes | yes | yes | yes | yes |
| The requirement gate in `verify` | yes | yes | yes | yes | yes | yes |
| One generated test per requirement claim | yes | yes | yes | yes | yes | yes |
| The requirement authoring lint | yes | — | — | — | — | — |
| API providers, carriers, extracts and schedules checked | yes | yes | yes | yes | yes | yes |
| Data residency rules and the address list | yes | — | — | — | — | — |
| Documentation attributes | yes | yes | yes | yes | yes | yes |
| Documentation pages as generators | yes | yes | yes | yes | yes | yes |
| Generated-code API reference | yes | yes | yes | yes | yes | — |
| Web forms, grids and data hooks | yes | — | — | — | — | — |
| Screens places, menus, routes and model-typed navigation | yes | — | — | — | — | — |
| Whole list and record pages with a drawer, tabs and addresses | yes | — | — | — | — | — |
| Declared permission points on operations instead of typed handler checks | yes | yes | yes | yes | yes | yes |
| Guarded stock CRUD mounts and owner-scoped operations | yes | yes | yes | yes | yes | yes |
| Credentials excluded from generated routes and secrets kept out of code | yes | yes | yes | yes | yes | yes |
| Generated HTTP security test suite for guarded routes and route inventory | yes | yes | yes | yes | yes | yes |
| Audit history of the generated services' writes | yes | — | — | — | — | — |
| Generated authorization policy over the iam library's roles | yes | — | — | — | — | — |
| Physical-name constants | yes | yes | yes | yes | yes | yes |
| Generated constants for every metadata-derived value | yes | yes | yes | yes | yes | yes |
| Generated REST routes with the filter, sort and paging grammar | yes | yes | yes | yes | yes | yes |
| The richer list surface (`?search=`, `filter[or]` / `filter[and]`, leading-wildcard gating) | yes | yes | yes | yes | yes | yes |
| ORM tables and data-access wiring | yes | yes | yes | yes | — | yes |
| Contracts and parsers with no run-time dependency | yes | — | — | — | — | — |
| Publishing a model for other repositories | yes | yes | yes | yes | yes | yes |
| OpenAPI 3.1 and JSON Schema contract documents | yes | — | — | — | — | — |
| A metadata-driven runtime data-access tier (ObjectManager) | yes | — | yes | yes | yes | — |
| Hand-edit-preserving regeneration by three-way merge | yes | — | — | — | — | — |
| Schema migrations and live-database drift (`meta migrate`, `verify --db`) | yes | — | — | — | — | — |
| MySQL as a codegen dialect | yes | yes | — | yes | — | — |
| MySQL in the runtime data-access tier | yes | — | yes | yes | yes | — |
| Cloudflare D1 as a migration target | yes | — | — | — | — | — |
| Several kinds of one entity in one table (`@discriminator`) | yes | yes | yes | yes | yes | yes |
| Append-only entities (`@appendOnly`) | yes | yes | yes | yes | yes | yes |
| Which fields a create or update route accepts, from `group.views` | yes | yes | yes | yes | yes | yes |
| List page sizes and the answer to an unknown field (`api.pagination`, `api.unknownFields`) | yes | yes | yes | yes | yes | yes |
| A second check of the stored row before a guarded write (`rowCheck`) | yes | — | — | — | — | — |
| Tenant scoping of generated reads and writes (the `tenancy` block) | yes | — | — | — | — | — |
| Timings of every generated call (`timers.generate`) | yes | yes | yes | yes | yes | yes |
| How decimals, nulls and durations are written to JSON (the `wire` block) | yes | yes | yes | yes | yes | yes |
| Table, column and collection naming rules (the `naming` block) | yes | yes | yes | yes | yes | yes |
| Database CHECK constraints from the model's validators | yes | yes | — | — | — | — |
| The column length of an enum stored as text (`enums.maxLength`) | yes | yes | yes | yes | — | — |
| A project template that reads the documentation view, with pages and assets | yes | — | — | — | — | — |
| Reading and checking a model | yes | yes | yes | yes | yes | yes |
| Which objects a run generates (`scope`), and models that only answer references | yes | yes | yes | yes | yes | yes |
| Using a model another repository published (`dependencies`) | yes | yes | yes | yes | yes | yes |
| Reading a published model from a package manager (`verify --deps`) | yes | — | — | — | — | — |
| Ready-made models switched on by name (`libraries`) | yes | yes | yes | yes | yes | yes |
| One layout for every model file (`fmt`) | yes | yes | yes | yes | yes | — |
| Rewriting a model that an older release accepted (`meta upgrade`) | yes | — | — | — | — | — |
| Generating nothing when nothing changed, and saying what differs (`gen`, `verify --codegen`) | yes | yes | yes | yes | yes | yes |
| A feature a model or a setting turns on changes only the code that uses it | yes | yes | yes | yes | yes | yes |
| Copying a shipped generator into the project, or starting a new one (`eject`, `generator`) | yes | yes | yes | yes | yes | yes |
| The business-rules check in `verify` | yes | yes | yes | yes | yes | yes |
| Advice in `verify` about fields and old names that load with no error | yes | yes | yes | yes | yes | yes |
| Advice in `verify` about names and deprecations in the model | yes | yes | — | — | — | — |
| Advice in `verify` about a hidden field the API still accepts | yes | — | — | — | — | — |
| The pages a coding agent reads in a project (`agent-docs`, `agent-check`, `init`) | yes | yes | yes | yes | yes | yes |
<!-- shared:end port-matrix -->

**Not shipped, never promise.** Declared, loaded and checked in every port, generated in none:

<!-- shared:start not-generated — generated from agent-context/shared/capabilities.yaml; edit that, not this block -->
- **Document-store and search-index sources** (`source.document`, `source.search`). No generator writes from these sources yet; a hand-written adapter is expected.
- **Eventing and batch APIs** (`api.eventing`, `api.batch`, `operation.event`, `operation.export`, `operation.import`, `binding.messaging`, `binding.file`). They load and verify; nothing is generated from them yet.
- **Systems, apps, resources, roles and grants** (`system.software`, `app.service`, `app.job`, `app.client`, `build.image`, `resource.rdb`, `resource.document`, `resource.keyValue`, `resource.objectStore`, `resource.queue`, `resource.search`, `resource.stream`, `resource.volume`, `role.user`, `role.service`, `role.token`, `role.group`, `grant.api`, `grant.rdb`, `grant.document`, `grant.keyValue`, `grant.objectStore`, `grant.queue`, `grant.search`, `grant.stream`, `grant.volume`, `credential.secret`, `organization.company`, `organization.unit`). The vocabulary loads and verifies; the core generates no code from it.
<!-- shared:end not-generated -->

Also never promise: the cut `byte`/`short`/`class` field stubs; `index.fulltext`/`vector`/`spatial`
(reserved names, not registered); native Postgres enums (an enum is a `varchar` with a `CHECK`, or an
`integer` with `@intValueMap`).
