# What differs by language

One model, six ports. The metamodel, the loader, the drift gates and the cross-port REST
contract behave the same everywhere, and the shared conformance corpora check that they do.
Most of what a port *generates* follows its own language's conventions instead, and in a few
places the ports also differ in behaviour. This page lists those differences, so you can find
them here rather than discover them in production.

This is the one place the list is kept. When a release changes a row, it changes it here, and
the port pages link to this page rather than repeating it. The table describes `main`.

## Where Node comes in

**Migrate with your language's own tool, or with the reference migration helper.** The expected
schema is the contract: `meta schema` prints it as DDL or as a neutral JSON document, and any
migration tool can apply it (EF Core Migrations, Flyway, Liquibase, Alembic, sqlx). The Node
`meta migrate` is the reference migration helper, one option
([ADR-0015](../../spec/decisions/ADR-0015-single-shared-migrate-engine.md)). A .NET, Java, Kotlin or Python
team generates code with its own build tool (`dotnet meta`, `mvn metaobjects:*`,
`metaobjects`), but `meta schema`, `meta migrate`, `meta migrate apply-pending`, `meta migrate status`, `meta verify --db` and
`meta verify --replay` exist only in the Node CLI. So does `meta deps sync`, and so does
`meta agent-docs`, which writes the agent instructions. Install it per project with
`npm i -D @metaobjectsdev/cli` and run it as `npx meta`. Node is needed on the machine that
runs those commands (a developer machine, CI, the deploy step), not in your running
service. **Your own migration tool does not remove that need:** the schema it applies is printed by
`meta schema`, which is one of those commands. The exception is a tool that reads the generated code
itself, as EF Core Migrations reads the generated `AppDbContext`.

The [deployment packs](deployments.md) are the other place: they are npm packages the Node CLI loads,
so generating a deployment needs Node on the machine that generates, whatever language the app is
written in. `npx meta init --config-only` writes just `.metaobjects/config.json`, so a Maven- or
pip-rooted project can point the Node CLI at its metadata without gaining a TypeScript
project.

## The table

| | TypeScript | C# | Java | Kotlin | Python |
|---|---|---|---|---|---|
| **Generate code** | `npx meta gen` | `dotnet meta gen` | `mvn metaobjects:generate` | `mvn metaobjects:generate` | `metaobjects gen` |
| **Codegen drift check** | `npx meta verify --codegen` | `dotnet meta verify` | `mvn metaobjects:verify` | `mvn metaobjects:verify` | `metaobjects verify` |
| **Schema migrations** | `npx meta migrate` (the reference helper), or your own tool | `dotnet ef migrations add` over the generated `AppDbContext` ([C# port](../ports/csharp.md)), or the reference helper `npx meta migrate` (Node) | Your tool (Flyway, Liquibase) fed by `npx meta schema`, or the reference helper `npx meta migrate` (Node; `--migration-format flyway` writes Flyway-named files) | Your tool (Exposed, Flyway) fed by `npx meta schema`, or the reference helper as for Java | Your tool (Alembic) fed by `npx meta schema`, or the reference helper `npx meta migrate` (Node) |
| **Database drift check** | `npx meta verify --db` | `npx meta verify --db` (Node) | `npx meta verify --db` (Node) | `npx meta verify --db` (Node) | `npx meta verify --db` (Node) |
| **Generated data access** | Drizzle tables and row types (`entityFile()`), CRUD queries (`queriesFile()`) | EF Core entities and `AppDbContext` | Spring DTOs and a repository interface | Exposed tables and a repository base | None: the generated router calls a repository `Protocol` you implement |
| **Runtime metadata access** | `ObjectManager` on Kysely (`@metaobjectsdev/runtime-ts`) | None yet (roadmap) | OMDB (JDBC, Spring transactions) | Through Java's OMDB | `ObjectManager` on DB-API 2; not wired to the generated router |
| **Generated REST routes** | Fastify (`routesFile()`; Hono and Drizzle mounts in `runtime-ts`) | ASP.NET minimal API | Spring `@RestController` | Spring `@RestController` | FastAPI `APIRouter` |
| **List with no `api.pagination`** | First 50, max 1000 (`limit_too_large` above 1000) | First 50, max 1000 | First 50, max 1000 | First 50, max 1000 | First 50, max 1000 |
| **Many-to-many list with no `limit`** | Whole related set up to `maxLimit` (1000), `limit_too_large` above | Same | Same | Same | Same |
| **Largest report page** | 10,000 rows, then 400 `report_too_large` | Same | Same | Same | Same |
| **`api.pagination`, `api.unknownFields`, the validation `issues` list** | The same in every port; defined once in [api-contract.md](api-contract.md) ([page size](api-contract.md#sort--pagination), [unknown fields](api-contract.md#unknown-request-fields-apiunknownfields), [validation issues](api-contract.md#a-validation-error-lists-every-issue)) | | | | |
| **Tenant scoping (`tenancy`)** | The generated service keeps each read and write to the actor's tenant ([tenancy.md](tenancy.md)) | Refuses to generate data access while it is set | Same as C# | Same as C# | Same as C# |
| **Row check (`api.rowCheck`)** | The generated service asks the policy again with the loaded row ([api-contract](api-contract.md#one-record-at-a-time-apirowcheck-adr-0073)) | Refuses to generate data access while it is `"on"` | Same as C# | Same as C# | Same as C# |
| **Append-only objects (`@appendOnly`)** | Supported in all six languages: generated code omits update, delete and transitions and answers `405`; runtime `ObjectManager`s refuse update/delete; generated DB rights omit `UPDATE`/`DELETE`/`TRUNCATE` and `meta verify --db` checks them ([audit.md](audit.md#append-only-objects)) | | | | |
| **Filtering on a primary key or a relationship's back-reference field without `@filterable`** | Accepted with `eq` and `in`, because the generated screens send it ([api-contract](api-contract.md#filters-the-generated-screens-send)) | Same as TypeScript | Same as TypeScript | Same as TypeScript | Same as TypeScript |
| **Filter and sort errors** | 400 with `field`, plus `op`, `expected` and the allowed fields | Same as TypeScript | Same as TypeScript | Same as TypeScript | Same as TypeScript |
| **`?status=active` (a bare field, not `filter[status][eq]`)** | 400 `filter.bare_field`, naming the form that works | Same as TypeScript | Same as TypeScript | Same as TypeScript | Same as TypeScript |
| **Filter and list query extras** | `?search=`, `filter[or]` / `filter[and]`, leading-`%` refusal, filter-value format check, multi-sort (up to 3 keys + identity tie-break), `withMore=1`, keyset `withNext=1`/`after=`, entity/projection `?format=csv` | Same as TypeScript | Same as TypeScript | Same as TypeScript | Same as TypeScript |
| **Malformed JSON, a malformed id, a bad page bound, a database constraint, a server error** | Pinned bodies: `invalid_json`, `invalid_id`, `pagination.invalid_value`, `constraint_violation`, 500 `internal` | Same as TypeScript | Same as TypeScript | Same as TypeScript | Same as TypeScript |
| **Field names in code** | The model's names (`createdAt`) | PascalCase properties (`CreatedAt`) | The model's names | The model's names | The model's names, not snake_case (`createdAt`) |
| **Field names on the wire** | The model's names, in every port | | | | |
| **Decimals and null members on the wire** | Each port writes its serializer's default; a `wire` setting makes them identical. The per-port table is under [The wire setting](api-contract.md#the-wire-setting) | | | | |
| **Hand edits to a generated file** | Merged (three-way); on a fresh clone, merged when the last output can be rebuilt from HEAD, else refused by name | Refused by name, or overwritten with `WithHandEdits(HandEdits.Overwrite)` | Refused by name, or overwritten with `<handEdits>overwrite</handEdits>` | Same as Java | Refused by name, or overwritten with `handEdits: overwrite` |
| **`verify --codegen` on a hand-edited generated file** | Set by `verify.handEdits`: `"fail"` (what `meta init` writes) exits 1, `"notice"` or no key reports the file and exits 0; `--allow-hand-edits` / `--forbid-hand-edits` change it for one run | Byte comparison: any edit is drift and fails | Same as C# | Same as C# | Same as C# |
| **Foreign-key indexes (`migrate.foreignKeyIndexes`)** | `meta migrate` creates them; the Drizzle and Prisma mappings declare them | The `AppDbContext` declares them | No index mapping to declare | The Exposed tables declare them | No index mapping to declare |
| **Own a generator** | `npx meta eject` | `dotnet meta eject` | `mvn metaobjects:eject` | `mvn metaobjects:eject` | `metaobjects eject` |
| **Requirement authoring lint** | Yes (advisory) | No | No | No | No |

The REST rows are the detail behind the [cross-port REST contract](api-contract.md): what that
contract pins is identical in every port, and these rows are what it leaves open. When an
agent or a client talks to a generated API, the safe subset is the one every port shares:
`filter[<field>][<op>]=<value>` with the nine operators, an explicit `limit`, write bodies that
carry only declared fields, and a 400 that carries `error` (and `field` for a filter or sort
error).

## Why these differ

Two rules produce most of the table. First, **each port writes its own language's idiom**:
EF Core in C#, Spring in Java, Exposed in Kotlin, Pydantic and FastAPI in Python. Identical
output is something a project opts into (the `wire` setting), not a default the ports are
bent to fit ([ADR-0019 Amendment 2](../../spec/decisions/ADR-0019-runtime-return-type-contract.md)).
Second, **generated application code is a reference helper**, not a guarantee
([ADR-0034 Amendments 3 and 11](../../spec/decisions/ADR-0034-codegen-scaffold-and-own.md)): a route,
a repository or a DTO is real code you can run as shipped, or eject and change, so a difference in what
the reference writes is a difference you can remove in your own copy. Parity between ports is
capability parity: every port gets every capability unless a ruling says it differs, and the output
stays idiomatic to each language.

The rest (the list default of a project without `api.pagination`, Python's field names and data access) are
known gaps rather than design, and the roadmap closes several of them. When one closes, its row
here changes in the same pull request.

## See also

- [Cross-port REST API contract](api-contract.md): the shared contract and its gates.
- [CLI architecture](cli.md): which commands each port's own CLI carries.
- [Migrations and drift](migrations-and-drift.md): the schema workflow every port uses.
- The port pages: [TypeScript](../ports/typescript.md), [C#](../ports/csharp.md),
  [Java](../ports/java.md), [Kotlin](../ports/kotlin.md), [Python](../ports/python.md); the
  Rust port is not in this comparison yet: [Rust](../ports/rust.md).
