# What differs by language

One model, six ports. The metamodel, the loader, the drift gates and the cross-port REST
contract behave the same everywhere, and the shared conformance corpora check that they do.
Most of what a port *generates* follows its own language's conventions instead, and in a few
places the ports differ in behaviour or coverage. This page lists those differences so you can
find them here rather than discover them in production.

This is the one place the list is kept. When a release changes a row, it changes it here, and
the port pages link to this page rather than repeating it. The tables below describe the released
**1.4.0 / Maven 8.4.0** packages, noting where a fix is already merged **in the next release**.

## Where Node comes in

**Migrate with your language's own tool, or with the reference migration helper.** The expected
schema is the contract: `meta schema` prints it as DDL or as a neutral JSON document, and any
migration tool can apply it (EF Core Migrations, Flyway, Liquibase, Alembic, sqlx). The Node
`meta migrate` is the reference migration helper, one option
([ADR-0015](../../spec/decisions/ADR-0015-single-shared-migrate-engine.md)). A .NET, Java, Kotlin,
Python or Rust team generates code with its own build tool (`dotnet meta`, `mvn metaobjects:*`,
`metaobjects`, `cargo meta`), but `meta schema`, `meta migrate`, `meta migrate apply-pending`,
`meta migrate status`, `meta verify --db`, `meta verify --replay` and `meta metadata-snapshot`
exist only in the Node CLI. So does `meta deps sync` (and `meta deps check` for package
transports), and so does `meta agent-docs` for the Node workflow (each port also ships its own
`agent-docs` command or generator). Install the Node CLI per project with
`npm i -D @metaobjectsdev/cli` and run it as `npx meta`. Node is needed on the machine that
runs those commands (a developer machine, CI, the deploy step), not in your running
service. **Your own migration tool does not remove that need:** the schema it applies is printed by
`meta schema`, which is one of those commands. The exception is a tool that reads the generated code
itself, as EF Core Migrations reads the generated `AppDbContext`.

The [deployment packs](deployments.md) (`@metaobjectsdev/pack-*`) are the other place: they are
npm packages the Node CLI loads, so generating a deployment needs Node on the machine that
generates, whatever language the app is written in. `npx meta init --config-only` writes just
`.metaobjects/config.json`, so a Maven-, .NET-, pip- or Cargo-rooted project can point the Node
CLI at its metadata without gaining a TypeScript project.

## CLI, codegen tooling and config

| | TypeScript | C# | Java | Kotlin | Python | Rust |
|---|---|---|---|---|---|---|
| **Generate code** | `npx meta gen` | `dotnet meta gen` | `mvn metaobjects:generate` | `mvn metaobjects:generate` | `metaobjects gen` | `cargo meta gen` |
| **Codegen drift check** | `npx meta verify --codegen` | `dotnet meta verify` | `mvn metaobjects:verify` | `mvn metaobjects:verify` | `metaobjects verify` | `cargo meta verify` |
| **Own a generator (`eject`)** | `npx meta eject` | `dotnet meta eject` | `mvn metaobjects:eject` | `mvn metaobjects:eject` | `metaobjects eject` | `cargo meta eject` |
| **Format metadata (`fmt`)** | `npx meta fmt` | `dotnet meta fmt` | `mvn metaobjects:fmt` | `mvn metaobjects:fmt` | `metaobjects fmt` | Missing |
| **Scaffold a custom generator (`generator new`)** | `npx meta generator new` | Missing | Missing | Missing | `metaobjects generator new` | Missing |
| **Generated `api-docs`** | Works | Works | Works | Works | Works | Missing |
| **`metadata-snapshot` command** | Works | Missing | Missing | Missing | Missing | Missing |
| **Hand edits to a generated file** | Merged (three-way); on a fresh clone, merged when the last output can be rebuilt from HEAD, else refused by name | Refused by name, or overwritten with `WithHandEdits(HandEdits.Overwrite)` | Refused by name, or overwritten with `<handEdits>overwrite</handEdits>` | Same as Java | Refused by name, or overwritten with `handEdits: overwrite` | Refused by name |
| **`verify --codegen` on a hand-edited file** | Set by `verify.handEdits`: `"fail"` (what `meta init` writes) exits 1, `"notice"` or no key reports and exits 0; `--allow-hand-edits` / `--forbid-hand-edits` override one run | Byte comparison: any edit fails | Same as C# | Same as C# | Same as C# | Same as C# |
| **Libraries via `.metaobjects/config.json` `"libraries"`** | Works | Works, but stops unless `csharp.namespace` / `Namespace` is set explicitly | Missing: Maven plugin ignores `"libraries"` in `config.json`; declare `<loader><libraries>` in `pom.xml` | Same as Java | Works (`iam/db` also needs `pip install 'pydantic[email]'`) | Works |
| **Shared-model `verify --deps` transports** | Works for `path`, `npm`, `python`, `maven`, `nuget` (`meta deps sync` is Node-only) | `path` only; package transports report `unresolved` and name Node `meta deps check` | Same as C# | Same as C# | Same as C# | `path` only; package transports report `unresolved` and name Node `meta deps check`; no Cargo package transport |
| **Deployment packs (`@metaobjectsdev/pack-*`)** | Works via Node CLI (`meta gen` / `meta verify`) | Refuses deploy vocabulary with `ERR_UNKNOWN_TYPE` unless isolated in a separate `deployment/` folder | Same as C# | Same as C# | Same as C# | Same as C# |
| **Requirement authoring lint** | Works (advisory) | Missing | Missing | Missing | Missing | Missing |

## Data access, schema and modeling

| | TypeScript | C# | Java | Kotlin | Python | Rust |
|---|---|---|---|---|---|---|
| **Schema migrations** | `npx meta migrate` (reference helper), or your own tool | `dotnet ef migrations add` over `AppDbContext` ([C# port](../ports/csharp.md)), or `npx meta migrate` (Node) | Your tool (Flyway, Liquibase) fed by `npx meta schema`, or `npx meta migrate` (Node; `--migration-format flyway`) | Your tool (Exposed, Flyway) fed by `npx meta schema`, or as for Java | Your tool (Alembic) fed by `npx meta schema`, or `npx meta migrate` (Node) | Your tool (`sqlx`) fed by `npx meta schema`, or `npx meta migrate` (Node) |
| **Database drift check** | `npx meta verify --db` | `npx meta verify --db` (Node) | `npx meta verify --db` (Node) | `npx meta verify --db` (Node) | `npx meta verify --db` (Node) | `npx meta verify --db` (Node; `cargo meta verify --db` exits 2) |
| **Generated data access** | Drizzle tables and row types (`entityFile()`), CRUD queries (`queriesFile()`), `node:sqlite` (`nodeSqliteQueriesFile()`), Prisma (`prismaSchemaFile()`) | EF Core entities and `AppDbContext` | Spring DTOs and a repository interface (consumer implements JPA/JDBC/jOOQ) | Exposed tables and a `RepositoryBase` | Missing: router calls a repository `Protocol` you implement (no generated ORM/SQL) | `sqlx` store crates (Postgres and SQLite; no MySQL) |
| **Runtime metadata access (`ObjectManager`)** | `ObjectManager` on Kysely (`@metaobjectsdev/runtime-ts`) | Missing (roadmap; `MetaObjects` has no DB runtime) | OMDB (JDBC, Spring transactions) | Through Java's OMDB + Exposed | `ObjectManager` / `ObjectManagerDb` on DB-API 2; not wired to generated router | None by design: uses generated `sqlx` store crates ([ADR-0065](../../spec/decisions/ADR-0065-rust-port.md)) |
| **Foreign-key indexes (`migrate.foreignKeyIndexes`)** | `meta migrate` creates them; Drizzle and Prisma mappings declare them | `AppDbContext` declares them | No index mapping to declare | Exposed tables declare them | No index mapping to declare | `meta migrate` / `meta schema` creates them |
| **Field names in code** | Model's names (`createdAt`) | PascalCase properties (`CreatedAt`) | Model's names | Model's names | Model's names, not `snake_case` (`createdAt`) | `snake_case` fields |
| **Single-table inheritance (TPH `@discriminator`)** | Works (`field.string` or `field.enum`) | Works (VO cols skipped on PATCH) | Works | Works with `field.enum` only; stops on `field.string` (`discriminator field ... is not an enum`) | Works | Routes generated (`service-routes`); the shared `tph/` API tests are not run on Rust yet |
| **Composite primary & foreign keys** (no port generates single-item routes for a composite-key entity) | Works | Works | Works | Missing composite-FK relationships (`KotlinExposedTableGenerator` skips them) | Partial: no generated ORM joins | Works |
| **Flattened value objects (`@storage: flattened`)** | Works | Works (EF Core `OwnsOne`) | Works | Works | Partial: Pydantic compiles; no ORM flattening | Model works; `repository` stops with `ERR_RUST_UNSUPPORTED` |
| **JSONB value objects (`@storage: jsonb`) & decimal/duration HTTP** | Works | Works | Works | Works (JSONB needs `jackson-module-kotlin`) | Works | Routes generated; the shared `jsonb`, `decimal` and `duration` API tests are not run on Rust yet |
| **Stored procedures & table functions (`storedProc` / `tableFunction`)** | Works (`callable`) | Works (`callable`) | Loader only; no generator | Partial: `storedProc` only (`stored-proc`); no `tableFunction` generator | Loader only; no generator | Loader only; no generator |

## HTTP routes, list queries and wire format

| | TypeScript | C# | Java | Kotlin | Python | Rust |
|---|---|---|---|---|---|---|
| **Generated REST routes** | Fastify (`routesFile()`, `serviceRoutesFile()`), Hono (`routesFileHono()`, `serviceRoutesHonoFile()`) | ASP.NET minimal API (`routes`, `service-routes`) | Spring `@RestController` (`routes`, `service-routes`) | Spring `@RestController` (`routes`, `service-routes`) | FastAPI `APIRouter` (`routes`, `service-routes`) | axum (`service-routes`) |
| **List with no `api.pagination`** | First 50, max 1000 (`limit_too_large` above 1000) | First 50, max 1000 | First 50, max 1000 | First 50, max 1000 | First 50, max 1000 | First 50, max 1000 |
| **Many-to-many list with no `limit` (`@through`)** | Whole related set up to `maxLimit` (1000), `limit_too_large` above | Same | Same | Same | Same (via repository `Protocol`) | Same (routes generated; the TPH-scoped shared API tests are not run on Rust yet) |
| **Projection & report HTTP routes; largest report page** | Works; 10,000-row cap then 400 `report_too_large`; `?format=csv` needs `report-export` (`reportExport()`) | Works; 10,000-row cap; `?format=csv` needs `report-export` | Same as C# | Same as C# | Same as C# | Routes generated (`service-routes`) with `?format=csv` built in; no `report-export`, so no XML report export; a report list pages like an entity list (no `report_too_large`); the shared projection and report API tests are not run on Rust yet |
| **Filter and list query extras (`?search=`, `filter[or]`/`[and]`, multi-sort, keyset, `?format=csv`)** | Works; `?format=csv` needs `report-export` (`reportExport()`) | Works; **caveat:** sorts unmarked fields by default unless opted into `RoutesSort.Declared`; `?format=csv` needs `report-export` | Partial: parses and binds `ListQuery` (`ListQueryParser` / `ListQuerySql`), consumer implements repository; `?format=csv` needs `report-export` | Works (`ListQueryExposed.kt` WHERE + search + keyset); `?format=csv` needs `report-export` | Partial/missing default impl: router parses params, then calls user repo whose default raises `UnsupportedListQuery`; `?format=csv` needs `report-export` | Works (`meta_http/src/list_query.rs` + store), with `?format=csv` on entity, projection and report lists and no `report-export` |
| **Filtering on PK or back-reference without `@filterable`; filter/sort errors; bare `?status=active`; pinned error bodies** | Accepted with `eq`/`in`; 400 with `field`; 400 `filter.bare_field`; pinned `invalid_json`, `invalid_id`, `pagination.invalid_value`, `constraint_violation`, 500 `internal` | Same as TypeScript | Same as TypeScript | Same as TypeScript | Same as TypeScript | Same as TypeScript |
| **`api.pagination`, `api.unknownFields`, validation `issues` list, field names on the wire** | Identical in every port — see [api-contract.md](api-contract.md) ([page size](api-contract.md#sort--pagination), [unknown fields](api-contract.md#unknown-request-fields-apiunknownfields), [validation issues](api-contract.md#a-validation-error-lists-every-issue)) | Same | Same | Same | Same | Same |
| **Decimals and null members on the wire** | Serializer defaults; `wire` setting makes ports identical ([api-contract.md](api-contract.md#the-wire-setting)) | Same as TypeScript | Same as TypeScript | Same as TypeScript | Same as TypeScript | Honors `wire.nullMembers`; `meta_support::wire::Decimal` always writes canonical decimal strings (no native decimal mode) |

## Business rules, security and observability

| | TypeScript | C# | Java | Kotlin | Python | Rust |
|---|---|---|---|---|---|---|
| **Business-rules service layer (`transition.action` & entity-returning commands)** | Works (`state_managed`, guarded update, `ctx.rows` on bulk keys) | Stops cleanly (`FR-024`) on `@transitions` and entity-returning `@outputRef`; value-object operations work | Same as C# | Same as C# | Same as C# | Works (`state_managed`, guarded update, `rows` on bulk keys) |
| **Tenant scoping (`tenancy`)** | Works: generated service scopes reads and writes to the actor's tenant ([tenancy.md](tenancy.md)) | Stops cleanly: refuses data-access generators | Stops cleanly: refuses data-access generators | Stops cleanly: refuses data-access generators | Stops cleanly: refuses data-access generators | Stops cleanly (`ERR_TENANCY_UNSUPPORTED`) |
| **Row check (`api.rowCheck`)** | Works: generated service asks the policy again with the loaded row ([api-contract](api-contract.md#one-record-at-a-time-apirowcheck-adr-0073)) | Stops cleanly: refuses data-access generators | Stops cleanly: refuses data-access generators | Stops cleanly: refuses data-access generators | Stops cleanly: refuses data-access generators | Stops cleanly (`ERR_ROW_CHECK_UNSUPPORTED`) |
| **Append-only objects (`@appendOnly`)** | Service omits update/delete/transitions and answers `405`; runtime `ObjectManager` refuses update/delete; DB grants drop `UPDATE`/`DELETE`/`TRUNCATE`. **Caveat:** flat `routesFile()` / `routesFileHono()` stop on `@appendOnly` entities even with read-only `expose` | Omits update/delete/transitions and answers `405`; no runtime `ObjectManager` | Omits update/delete/transitions and answers `405`; OMDB refuses update/delete | Same as Java | Omits update/delete/transitions and answers `405`; `ObjectManager` refuses update/delete | Omits update/delete/transitions and answers `405`; no runtime `ObjectManager` |
| **Guarded CRUD (`api.guard: "required"`) & `security-tests`** | Works | Works | Works | Works | Works | Works; omits route inventory on axum |
| **Audit library (`audit/db`) & `audit-events` writer** | Works: loads tables and writes audit rows in the write's transaction ([audit.md](audit.md)) | Partial: loads tables/models only (with explicit Namespace); no `audit-events` generator | Partial: loads tables/models via `<loader><libraries>`; no `audit-events` generator | Same as Java | Partial: loads tables/routes only; `audit-events` unknown generator | Partial: loads/compiles crates only; no `audit-events` generator |
| **IAM library (`iam/db`, `iam/signin-db`) & `iam-policy` generator** | Works (`policy.forRequest()` in the next release) | Partial: loads/compiles with explicit Namespace; no `iam-policy` generator | Partial: loads/compiles via `<loader><libraries>`; no `iam-policy` generator | Same as Java | Partial: loads/imports with `pip install 'pydantic[email]'`; no `iam-policy` generator | Partial: loads/compiles crates; no `iam-policy` generator |
| **Call timers (`timers.generate`) & `GET /timers`** | Works on routes, service, queries, `iam-policy`; records nested layers; `GET /timers` + optional `/timers/page` | Routes and service only — **missing** data-access timing (`AppDbContext.g.cs` has 0 timer calls); suppresses inner auto layers; `GET /timers`, no HTML page | Works on controller, service, `ObjectManagerDB`; suppresses inner auto layers; `GET /timers`, no HTML page | Works on controller, service, Exposed `RepositoryBase`, `ObjectManagerDB`; suppresses inner auto layers; `GET /timers`, no HTML page | Routes, service, runtime `ObjectManager` (no generated data access); suppresses inner auto layers; `GET /timers`, no HTML page | Works on `meta_http`, `meta_service`, `meta_store`; suppresses inner auto layers; `GET /timers`, no HTML page |

*Call timers notes:* `application/vnd.metaobjects.timers+json` whole-envelope JSON ships in all six ports **in the next release**. In `1.4.0`, `"libraries": ["timers"]` emits unused `timers` service files in all six ports (skipped in TypeScript **in the next release**).

## Prompts, templates, contracts and names

| | TypeScript | C# | Java | Kotlin | Python | Rust |
|---|---|---|---|---|---|---|
| **`names` generator** | Works (`FULL_NAME` in the next release) | Works (`FULL_NAME` in the next release) | Works (`FULL_NAME` in the next release) | Works (`FULL_NAME` in the next release) | Works (`FULL_NAME` in the next release) | Missing in `1.4.0` (unknown generator); **in the next release** |
| **`rules-names` generator** | Works | Works | Missing in `8.4.0` (`ClassNotFoundException`); **in the next release** | Missing in `8.4.0` (`ClassNotFoundException`); **in the next release** | Missing in `1.4.0` (unknown generator); **in the next release** | Works |
| **Persistence-free `contract-types`** | Works (full entity + operation contracts) | Partial (entity create/update records only) | Missing (uses `dto` + `value-object`) | Missing (uses `entity`) | Missing (unknown generator) | Partial (emits `<pkg>_contract` only for packages declaring rules) |
| **Typed API client for declared/outside APIs (`api-client`)** | Works | Missing | Missing | Missing | Missing | Missing (`client` covers entity routes only) |
| **Declarative Mustache `template` generator** | Works | Works | Works | No `codegen-kotlin` entry; shares Java's `TemplateScopeGenerator` in Maven | Works | Missing |
| **Jinja template bodies (`.jinja`/`.j2`/`.jinja2`)** | Works (`nunjucks`) | Stops cleanly (`ERR_TEMPLATE_ENGINE_UNSUPPORTED`) | Stops cleanly (`ERR_TEMPLATE_ENGINE_UNSUPPORTED`) | Stops cleanly via Java (`ERR_TEMPLATE_ENGINE_UNSUPPORTED`) | Works (`jinja2`) | Stops cleanly (`ERR_TEMPLATE_ENGINE_UNSUPPORTED`) |
| **LLM `trace-helper` (`ai` library)** | Works (`record*` + `call<Entity>` loop) | Missing (`ai/db` loads only) | Works (`LlmTraceHelperGenerator`, `record*`) | Missing in `codegen-kotlin` (can call Java's `LlmTraceHelperGenerator` on the JVM) | Works (`record*`) | Missing (`ai/db` loads only) |
| **OpenAPI 3.1 (`openapi`), JSON Schema (`contract-schema`), Cube (`cube-model`), Prisma (`prisma-schema`), `plain-contracts`** | Works | Run via Node `meta` CLI | Run via Node `meta` CLI (Java also has legacy `json-schema`) | Run via Node `meta` CLI | Run via Node `meta` CLI | Run via Node `meta` CLI |
| **Generated browser screens (React/TanStack; Angular source-only)** | Works (`screens-pages` in the next release) | Universal TS web client consumes this port's REST API | Same as C# | Same as C# | Same as C# | Same as C# |

The REST rows are the detail behind the [cross-port REST contract](api-contract.md): what that
contract pins is identical in every port, and these rows are what it leaves open. When an
agent or a client talks to a generated API, the safe subset is the one every port shares:
`filter[<field>][<op>]=<value>` with the nine operators, an explicit `limit`, write bodies that
carry only declared fields, and a 400 that carries `error` (and `field` for a filter or sort
error).

## Why these differ

Two rules produce most of the tables. First, **each port writes its own language's idiom**:
EF Core in C#, Spring in Java, Exposed in Kotlin, Pydantic and FastAPI in Python, `sqlx` and
axum in Rust. Identical output is something a project opts into (the `wire` setting), not a
default the ports are bent to fit
([ADR-0019 Amendment 2](../../spec/decisions/ADR-0019-runtime-return-type-contract.md)).
Second, **generated application code is a reference helper**, not a guarantee
([ADR-0034 Amendments 3 and 11](../../spec/decisions/ADR-0034-codegen-scaffold-and-own.md)): a route,
a repository or a DTO is real code you can run as shipped, or eject and change, so a difference in what
the reference writes is a difference you can remove in your own copy. Parity between ports is
capability parity: every port gets every capability unless a ruling says it differs, and the output
stays idiomatic to each language.

The remaining differences (such as missing generators, Python's data-access seam, the shared API
tests Rust does not run yet, and Kotlin's composite-FK and TPH discriminator limits) are known gaps rather
than design. When one closes, its row here changes in the same pull request.

## See also

- [Cross-port REST API contract](api-contract.md): the shared contract and its gates.
- [CLI architecture](cli.md): which commands each port's own CLI carries.
- [Migrations and drift](migrations-and-drift.md): the schema workflow every port uses.
- The port pages: [TypeScript](../ports/typescript.md), [C#](../ports/csharp.md),
  [Java](../ports/java.md), [Kotlin](../ports/kotlin.md), [Python](../ports/python.md),
  [Rust](../ports/rust.md).
