# Capability sheet — what each port ships (never promise across these lines)

## Contents
- Metadata only: the model and its documentation
- Contract-only generation, per port
- Seams inside one app: files, a page, command output, messages
- What contract-only does not do
- Full-stack caps per port
- Reporting, requirements and the wire setting (1.1)
- Not shipped, never promise

Paths are relative to the MetaObjects repository on GitHub.

Describes the MetaObjects 1.3.5 / Maven 8.3.5 release this sheet ships with (not a claim about
what is newest on npm or other registries if read from a branch or pre-release).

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
| Rust | the `entity` generator (`cargo meta gen`; from a checkout until crates.io release) | `pub struct`s, `serde` derives and `validate()` (no ORM or routes) | `docs/ports/rust.md` |

- **A sourceless object is shape only.** Declared without a `source.rdb`, an object generates its
  type and nothing else: no table, no migration, no routes (#248; `docs/features/libraries.md`).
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
  and (in all ports except Rust) the requirement ledger, skipping with a note any gate it has no
  configuration for. Source: `docs/features/cli.md`, `docs/ports/rust.md`.
- **Generated code compiles**: a codegen-compile gate compiles every port's emitted model tier
  with its real compiler in CI (`docs/CONFORMANCE.md`, "Split coverage").
- **Sharing a model** (`docs/features/metadata-dependencies.md`): in one repository, every port
  reads the same metadata directory (`sources`), so a TS service and a Java, C# or Python
  service can generate from one declaration today. **Across repositories**, a published model
  with a hash-locked snapshot works in every port: **TypeScript, Java, Kotlin and C# publish** it
  (`sharedModelFile()`, or the `shared-model` generator through `metaobjects:generate` and
  `dotnet meta gen`, all ejectable); **TypeScript, Python, Java, Kotlin and C# consume** it at
  build time (a committed `.metaobjects/deps/` snapshot loaded ahead of the project's own files;
  `extends`/overlay onto a dependency's node resolves; imported nodes are not generated unless
  `scope.include` names their package), and the Spring runtime auto-loads the snapshot. Every port
  can check drift (`meta deps check`, `metaobjects deps check`, `mvn metaobjects:verify
  -Dmeta.verify.mode=deps`, `dotnet meta verify --deps`). The Node `meta deps sync` is the only
  writer of the lock and snapshot, so a Java, Kotlin, C# or Python consumer needs Node to sync.
  Dependencies come from a `path`, an npm or Python package, a Maven artifact (a JAR in the local
  repository) or a NuGet package; only Node resolves the package transports in `check`. Python
  cannot publish, and a JVM classpath read with no committed snapshot is not built. Plain vendoring (`docs/features/metadata-sources.md`, "Vendoring") still works and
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
  port, generating crates with `cargo meta gen` from a checkout until its crates are published
  on crates.io: `docs/ports/rust.md`.)

**Each of those is a generator the project writes**, and that is the primary codegen path, not
a workaround: a generator is a function from the loaded model to files, a few dozen lines, and
`verify --codegen` gates its output like any other. `meta generator new <name>` scaffolds one in
TypeScript; `docs/recipes/write-your-own-generator.md` shows every port. Price it in the wedge (a
day or two for a first generator), and do not report it as impossible.

**OpenAPI and JSON Schema are stock generators (TypeScript, since 1.3.0).** `openapi` (`openApiFile()`)
writes one OpenAPI 3.1 document for the generated REST surface and declared operations, and
`contract-schema` (`jsonSchemaFile()`) writes JSON Schema 2020-12 for each object's read, create and
update shapes, plus a strict structured-output subset. A project on any port runs them through the Node
`meta` CLI. They reach the languages outside the six ports through those languages' own
OpenAPI tooling, and oasdiff over two emitted documents checks a change against the last release
(`docs/features/contract-emitters.md`).

**Contract-only cannot:**
- bind a shape to a queue, topic or transport as declared vocabulary (the declared-API
  vocabulary is experimental, its only protocol binding is `binding.rest`, and a messaging
  binding is reserved); a generator can still emit per-transport code from the shapes;
- promise byte-identical JSON from type-only output: field-name casing on the wire follows each
  consumer's serializer settings (the byte-identical REST wire is a property of the *generated
  routes*, gated by `fixtures/api-contract-conformance/`). Check it in the wedge.

- **Reporting** (`docs/features/reporting.md`, metamodel 1.1; relative `startOf` windows 1.2): `dimension.*`,
  `measure.*`, `segment.filter` and `object.report` load and validate in all six ports. A report with
  a read-only `source.rdb @kind: view` is lowered to a SQL view by `meta migrate` (Postgres, SQLite,
  D1; MySQL SQL from `buildReportViews`) and served as one read-only list route (rows past a 10,000
  cap answer `report_too_large`) with `report-export` (`?format=csv|json|xml`) in TS, C#, Java, Kotlin
  and Python (not Rust yet; `docs/features/reporting.md`, "Exporting a report"). The TypeScript `cube-model` reference
  generator exports it to Cube. TanStack gets a list hook only: no grid or form for a report.
- **Requirements** (`docs/features/requirements.md`): `requirement.functional` / `.architectural`
  load in all six ports, and the `verify` gate runs in TS, Python, C#, Java and Kotlin (not Rust yet). The strict form is
  `--require-implementers` (TS, Python, C#), `-Dmeta.verify.requireImplementers=true` (Java/Kotlin),
  or `META_REQUIRE_IMPLEMENTERS=1`. A green run proves links resolve, not that a claim is true.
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
  `view.password` credential, and a credential is never returned; your own code still reads and
  writes it. A `@required` field with either mark makes the generated create fail.
- **TS**: Drizzle/Zod + Fastify or Hono routes with the filter-operator grammar, TanStack/React UI
  codegen + runtime, migrations. The only port with UI codegen + runtime. For SQLite with no added
  package, `node-sqlite-queries` writes the query functions over Node's built-in `node:sqlite` and
  `sqlite-schema` writes the DDL as an importable module (Node 22.13+; no routes run on them), and
  `meta migrate` / `verify --db` open a local file through it when libsql is not installed
  (`docs/ports/typescript.md`).
- **Java/Spring**: DTO records, controllers (full filter grammar via the generated allowlist +
  `FilterParser`), filter/sort allowlists, repository *interfaces* (the consumer implements them;
  the existing ORM sits behind unchanged), payload records, output parsers. Entities stay
  hand-written on this lane. `mvn metaobjects:generate` / `:verify` (no live-DB mode).
- **Kotlin/JVM**: entity + Exposed table + Spring controller + payload + relations + filter
  allowlist + a startup validator that checks the Exposed tables against the model (not field validation) + output parsers.
- **C#**: EF Core entities + `AppDbContext` + CRUD minimal-API routes + render/payload/verify via
  `dotnet meta`; no metadata-driven runtime tier; no migrate surface. Namespaces come from the
  metadata package bindings; with none set, each type takes its own package (`acme::billing` is
  `Acme.Billing`), and `csharp.namespace` forces one flat namespace (`docs/ports/csharp.md`).
- **Python**: Pydantic + router + payload/parsers + `ObjectManager` runtime; the consumer wires the
  FastAPI router and repository; `metaobjects gen`/`verify` (no migrate).
- **Rust**: `entity`, `client` (reqwest), `commands` (clap), `repository` (sqlx), `service`,
  `service-routes` (axum), prompt/parser helpers, `security-tests`, `metamodel-docs`/`docs-site`;
  `cargo meta gen`/`verify`/`eject`/`agent-docs` from a checkout until crates.io release (no
  `migrate`, no metadata-driven runtime, no requirement gate, no projection/report routes yet;
  `docs/ports/rust.md`).
- **Prompt pillar** (all six ports): render + payload codegen + `verify` templates + the reply
  parser for a responding `template.prompt` (`@responseRef`) + the output-format fragment and
  tolerant `extract`. `template.output` emits no parser. A template body may be Jinja (`.jinja`,
  `.j2`, `.jinja2`) in Python and TypeScript only; Java, Kotlin, C# and Rust render Mustache and
  refuse a Jinja-only body with `ERR_TEMPLATE_ENGINE_UNSUPPORTED`. MCP exposure of declared
  prompts/tools is not shipped.
- **Declared operations and lifecycles** (experimental, ADR-0066): `api.operational`,
  `operation.command`, `operation.query`, `binding.rest` and `transition.action` load and verify in
  all six ports. Business rules enforced in a generated service layer ship in TypeScript and Rust;
  declared commands and queries served by generated routes over a hand-written body ship in
  all six ports (TypeScript, C#, Java, Kotlin, Python and Rust).
- **Security**: declared permission points on operations instead of typed handler checks, guarded
  stock CRUD mounts (`api.guard: required`) and owner-scoped operations, generated HTTP security
  tests (`security-tests`, omitting route inventory on Rust/axum), and credentials (`view.password`)
  excluded from generated routes across all six ports.
- **Not shipped, never promise**: eventing/batch APIs (`api.eventing`, `api.batch`); the cut
  `byte`/`short`/`class` field stubs; `index.fulltext`/`vector`/`spatial`; native PG enums.
