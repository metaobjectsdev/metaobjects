# What differs by language

One model, six ports. The metamodel, the loader, the drift gates and the cross-port REST
contract behave the same everywhere, and the shared conformance corpora check that they do.
Most of what a port *generates* follows its own language's conventions instead, and in a few
places the ports differ in behaviour or coverage. This page lists those differences so you can
find them here rather than discover them in production.

The tables under [What works in which language](#what-works-in-which-language) are written from one
list, `agent-context/shared/capabilities.yaml`, by `bun scripts/build-port-answers.ts`. A check on every
pull request compares that list with the tests that ran in each language, so a feature cannot be missing
in a language without a line here ([ADR-0078](../../spec/decisions/ADR-0078-language-answers-come-from-test-runs.md)).
The port pages link to this page rather than repeating it. The page describes the code on this branch;
[the changelog](../../CHANGELOG.md) says which release a change is in.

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

## What each language does its own way

| | TypeScript | C# | Java | Kotlin | Python | Rust |
|---|---|---|---|---|---|---|
| **Generate code** | `npx meta gen` | `dotnet meta gen` | `mvn metaobjects:generate` | `mvn metaobjects:generate` | `metaobjects gen` | `cargo meta gen` |
| **Codegen drift check** | `npx meta verify --codegen` | `dotnet meta verify` | `mvn metaobjects:verify` | `mvn metaobjects:verify` | `metaobjects verify` | `cargo meta verify` |
| **Own a generator (`eject`)** | `npx meta eject` | `dotnet meta eject` | `mvn metaobjects:eject` | `mvn metaobjects:eject` | `metaobjects eject` | `cargo meta eject` |
| **Hand edits to a generated file** | Merged (three-way); on a fresh clone, merged when the last output can be rebuilt from HEAD, else refused by name | Refused by name, or overwritten with `WithHandEdits(HandEdits.Overwrite)` | Refused by name, or overwritten with `<handEdits>overwrite</handEdits>` | Same as Java | Refused by name, or overwritten with `handEdits: overwrite` | Refused by name |
| **`verify --codegen` on a hand-edited file** | Set by `verify.handEdits`: `"fail"` (what `meta init` writes) exits 1, `"notice"` or no key reports and exits 0; `--allow-hand-edits` / `--forbid-hand-edits` override one run | Byte comparison: any edit fails | Same as C# | Same as C# | Same as C# | Same as C# |
| **Schema migrations** | `npx meta migrate` (reference helper), or your own tool | `dotnet ef migrations add` over `AppDbContext` ([C# port](../ports/csharp.md)), or `npx meta migrate` (Node) | Your tool (Flyway, Liquibase) fed by `npx meta schema`, or `npx meta migrate` (Node; `--migration-format flyway`) | Your tool (Exposed, Flyway) fed by `npx meta schema`, or as for Java | Your tool (Alembic) fed by `npx meta schema`, or `npx meta migrate` (Node) | Your tool (`sqlx`) fed by `npx meta schema`, or `npx meta migrate` (Node) |
| **Database drift check** | `npx meta verify --db` | `npx meta verify --db` (Node) | `npx meta verify --db` (Node) | `npx meta verify --db` (Node) | `npx meta verify --db` (Node) | `npx meta verify --db` (Node; `cargo meta verify --db` exits 2) |
| **Generated data access** | Drizzle tables and row types (`entityFile()`), CRUD queries (`queriesFile()`), `node:sqlite` (`nodeSqliteQueriesFile()`), Prisma (`prismaSchemaFile()`) | EF Core entities and `AppDbContext` | Spring DTOs and a repository interface (consumer implements JPA/JDBC/jOOQ) | Exposed tables and a `RepositoryBase` | Missing: router calls a repository `Protocol` you implement (no generated ORM/SQL) | `sqlx` store crates (Postgres and SQLite; no MySQL) |
| **Generated REST routes** | Fastify (`routesFile()`, `serviceRoutesFile()`), Hono (`routesFileHono()`, `serviceRoutesHonoFile()`) | ASP.NET minimal API (`routes`, `service-routes`) | Spring `@RestController` (`routes`, `service-routes`) | Spring `@RestController` (`routes`, `service-routes`) | FastAPI `APIRouter` (`routes`, `service-routes`) | axum (`service-routes`) |
| **Field names in code** | Model's names (`createdAt`) | PascalCase properties (`CreatedAt`) | Model's names | Model's names | Model's names, not `snake_case` (`createdAt`) | `snake_case` fields |
| **List with no `api.pagination`** | First 50, max 1000 (`limit_too_large` above 1000) | First 50, max 1000 | First 50, max 1000 | First 50, max 1000 | First 50, max 1000 | First 50, max 1000 |
| **Many-to-many list with no `limit` (`@through`)** | Whole related set up to `maxLimit` (1000), `limit_too_large` above | Same | Same | Same | Same (via repository `Protocol`) | Same (routes generated) |
| **Decimals and null members on the wire** | Serializer defaults; `wire` setting makes ports identical ([api-contract.md](api-contract.md#the-wire-setting)) | Same as TypeScript | Same as TypeScript | Same as TypeScript | Same as TypeScript | Honors `wire.nullMembers`; `meta_support::wire::Decimal` always writes canonical decimal strings (no native decimal mode) |

The REST rows are the detail behind the [cross-port REST contract](api-contract.md): what that
contract pins is identical in every port, and these rows are what it leaves open. When an
agent or a client talks to a generated API, the safe subset is the one every port shares:
`filter[<field>][<op>]=<value>` with the nine operators, an explicit `limit`, write bodies that
carry only declared fields, and a 400 that carries `error` (and `field` for a filter or sort
error).

Points that no table shows:

- **Libraries.** C# stops on a library until `csharp.namespace` is set. In Python, `iam/db` also needs
  `pip install 'pydantic[email]'`.
- **Deployment packs.** The other five tools refuse the deployment vocabulary with `ERR_UNKNOWN_TYPE`.
  Keep those files in a `deployment/` folder that only the Node `meta` reads.
- **Append-only objects.** In TypeScript, `routesFile()` and `routesFileHono()` stop on an `@appendOnly`
  entity. Use the generated service routes.
- **Reports.** A report page holds at most 10,000 rows, then the route answers 400 `report_too_large`. In
  Rust a report list pages like an entity list. `?format=csv` needs the `report-export` generator, except in
  Rust, where it is built in.
- **Sorting.** The C# routes sort on fields that are not marked, unless you choose `RoutesSort.Declared`.
- **Call timers.** `GET /timers` works in every language. Only TypeScript has the HTML page `/timers/page`.
  TypeScript records nested layers; the others record the outer layer only.

## What works in which language

"Works" means a test passed in that language's own test run. The other words have a reason under the
table, with what to use instead.

- **Partly**: a part is missing.
- **Refused**: the tool stops with a message that names the feature.
- **Missing**: the language does not have it. Its tool says so when you name it.
- **Not tested**: the code is there, and no test proves it.
- **Reads the model**: every language loads it, and nothing is generated from it yet.

<!-- shared:start language-differences — generated from agent-context/shared/capabilities.yaml; edit that, not this block -->
### Object — `object.*`

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| [Entity classes and their data-transfer shapes](#object-entity) | Works | Works | Works | Works | Works | Partly |
| [Value objects](#object-value) | Works | Works | Works | Works | Works | Partly |
| [Read-only projections](#object-projection) | Works | Works | Works | Works | Works | Partly |
| [Abstract bases and `extends`](#object-base) | Works | Works | Works | Works | Works | Not tested |

- <a id="object-entity"></a>**Entity classes and their data-transfer shapes**
  - Partly in Rust: The generated store has no update with a filter, and the shared object case is not run yet. Update the rows by key, or with your own SQL.
- <a id="object-value"></a>**Value objects**
  - Partly in Rust: The shared case of a value object in another package is not run yet.
- <a id="object-projection"></a>**Read-only projections**
  - Partly in Rust: The generated routes exist. The shared API cases are not run in Rust yet.
- <a id="object-base"></a>**Abstract bases and `extends`**
  - Not tested in Rust: The shared cases for abstract objects are not run against the Rust generators yet.

### Field — `field.*`

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| <a id="field-string"></a>String fields | Works | Works | Works | Works | Works | Works |
| <a id="field-numeric"></a>Integer and floating-point fields | Works | Works | Works | Works | Works | Works |
| [Exact decimals](#field-decimal) | Works | Works | Works | Works | Works | Partly |
| <a id="field-boolean"></a>Boolean fields | Works | Works | Works | Works | Works | Works |
| <a id="field-currency"></a>Currency amounts | Works | Works | Works | Works | Works | Works |
| <a id="field-temporal"></a>Dates, times and timestamps | Works | Works | Works | Works | Works | Works |
| [Durations](#field-duration) | Works | Works | Works | Works | Works | Partly |
| [Enumerations](#field-enum) | Works | Works | Works | Works | Partly | Partly |
| <a id="field-uuid"></a>UUIDs | Works | Works | Works | Works | Works | Works |
| <a id="field-uri-inet"></a>URIs and IP addresses | Works | Works | Works | Works | Works | Works |
| [Owned value-object fields](#field-object) | Works | Works | Partly | Partly | Partly | Partly |
| [Typed maps](#field-map) | Works | Works | Works | Works | Works | Partly |
| [Another name for a field in the JSON (`@jsonName`)](#field-json-name) | Works | Works | Works | Works | Works | Partly |
| [Common field attributes](#field-common-attrs) | Works | Partly | Works | Partly | Works | Partly |

- <a id="field-decimal"></a>**Exact decimals**
  - Partly in Rust: The generated routes exist. The shared API cases are not run in Rust yet.
- <a id="field-duration"></a>**Durations**
  - Partly in Rust: The generated routes exist. The shared API cases are not run in Rust yet.
- <a id="field-enum"></a>**Enumerations**
  - Partly in Python: A create request that sends null for a field with a `@default` is refused. It should store null. Leave the field out, or make the column nullable without a default.
  - Partly in Rust: The generated code exists. The shared cases for generated enums and for a default on create are not run in Rust yet.
- <a id="field-object"></a>**Owned value-object fields**
  - Partly in Java and Kotlin: The generated Spring code leaves the table to you, so it writes no column per nested field. Map the columns in your own repository.
  - Partly in Python: The generated code holds no table definition, so it writes no column per nested field. Map the columns in your own repository.
  - Partly in Rust: Generation stops when the value is stored as one column per nested field. A value stored as JSON is generated, but its shared API cases are not run in Rust yet. Store the value as JSON.
- <a id="field-map"></a>**Typed maps**
  - Partly in Rust: The field is generated. The shared API case is not run in Rust yet.
- <a id="field-json-name"></a>**Another name for a field in the JSON (`@jsonName`)**
  - Partly in Rust: Four shared cases use routes that Rust does not have in full, with or without `@jsonName`: a GET query reads its input from the body, the routes of a whole table and of a many-to-many relationship answer only the members every kind has, and a report has no XML export. Bind the query to POST, read a row through the route of its kind, and ask a report for CSV.
- <a id="field-common-attrs"></a>**Common field attributes**
  - Partly in C#: `AppDbContext` does not fill `@autoSet` columns. The generated routes do. Fill the columns in your own code when you write without the routes.
  - Partly in Kotlin: The generated tables do not fill `@autoSet` columns. The generated routes do. Fill the columns in your own code when you write without the routes.
  - Partly in Rust: The generated store does not fill `@autoSet` columns. The generated service does. Write through the generated service.

### Source — `source.*`

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| <a id="source-rdb"></a>Relational sources and physical names | Works | Works | Works | Works | Works | Works |
| <a id="source-views"></a>Declared views and read-views | Works | Works | Works | Works | Works | Works |
| [Stored procedures and table functions](#callable-sources) | Works | Works | Missing | Partly | Missing | Missing |
| <a id="source-sql-escape"></a>Registered SQL bodies and unmanaged objects | Works | Works | Works | Works | Works | Works |
| [Multi-source write-through](#source-write-through) | Works | Works | Not tested | Works | Not tested | Works |
| <a id="source-document-search"></a>Document-store and search-index sources | Reads the model | Reads the model | Reads the model | Reads the model | Reads the model | Reads the model |

- <a id="callable-sources"></a>**Stored procedures and table functions**
  - Missing in Java, Python and Rust: No code is written that calls a stored procedure or a table function. Call it with your own database code.
  - Partly in Kotlin: Only a stored procedure gets a wrapper. A table function gets none. Call the table function with your own database code.
- <a id="source-write-through"></a>**Multi-source write-through**
  - Not tested in Java and Python: The generated routes exist. No test runs the shared cases against them yet.

### Relationship — `relationship.*`

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| [One-to-many and many-to-one relationships](#relationship-fk) | Works | Works | Partly | Partly | Partly | Missing |
| [Many-to-many relationships](#relationship-m2m) | Works | Works | Works | Works | Works | Partly |
| <a id="relationship-self"></a>Self-relationships | Works | Works | Works | Works | Works | Works |
| <a id="relationship-actions"></a>Referential actions | Works | Works | Works | Works | Works | Works |
| <a id="relationship-kinds"></a>Association, aggregation and composition | Works | Works | Works | Works | Works | Works |

- <a id="relationship-fk"></a>**One-to-many and many-to-one relationships**
  - Partly in Java and Python: The generated code leaves joins to your own repository. A relationship over several columns is yours to write. Join on every column of the key in your repository.
  - Partly in Kotlin: The table generator skips a relationship over several columns, with a warning. Write the join on those columns yourself.
  - Missing in Rust: Rust generates no way to move from one record to its related records. Read the related records through their own store.
- <a id="relationship-m2m"></a>**Many-to-many relationships**
  - Partly in Rust: The generated routes exist. A related row of a table with several kinds answers only the members every kind has, and those shared cases are not run in Rust yet.

### Identity — `identity.*`

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| <a id="identity-primary"></a>Primary keys | Works | Works | Works | Works | Works | Works |
| <a id="identity-secondary"></a>Unique alternate keys | Works | Works | Works | Works | Works | Works |
| <a id="identity-reference"></a>Foreign-key references | Works | Works | Works | Works | Works | Works |

### Index — `index.*` (non-unique retrieval)

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| [Lookup indexes](#index-lookup) | Works | Works | Missing | Works | Missing | Missing |

- <a id="index-lookup"></a>**Lookup indexes**
  - Missing in Java and Python: The generated code holds no table definition, so it declares no index. Run `npx meta migrate`, which creates the indexes, or read them from `npx meta schema`.
  - Missing in Rust: The generated store holds no table definition, so it declares no index. Run `npx meta migrate`, which creates the indexes, or read them from `npx meta schema`.

### Origin — `origin.*` (derived fields — on projections AND entity read-views)

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| <a id="origin-aggregate"></a>Aggregate derived fields | Works | Works | Works | Works | Works | Works |
| <a id="origin-passthrough"></a>Passthrough derived fields | Works | Works | Works | Works | Works | Works |
| <a id="origin-computed"></a>Computed derived fields | Works | Works | Works | Works | Works | Works |
| <a id="origin-first"></a>First-row derived fields | Works | Works | Works | Works | Works | Works |
| <a id="origin-function"></a>Function-call derived fields | Works | Works | Works | Works | Works | Works |

### Validator — `validator.*`

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| [Field validators](#validator-field) | Works | Partly | Partly | Partly | Works | Partly |
| <a id="validator-cross-field"></a>Cross-field validators | Works | Works | Works | Works | Works | Works |

- <a id="validator-field"></a>**Field validators**
  - Partly in C#, Java, Kotlin and Rust: The shared case of validation at run time is not run here. The generated validators are tested.

### View / Layout — `view.*`, `layout.*`

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| <a id="view-currency"></a>Currency display | Works | Works | Works | Works | Works | Works |
| [Web form widgets](#view-widgets) | Works | Missing | Missing | Missing | Missing | Missing |
| [Data grids from a layout](#layout-data-grid) | Works | Missing | Missing | Missing | Missing | Missing |

- <a id="view-widgets"></a>**Web form widgets**
  - Missing in C#, Java, Kotlin, Python and Rust: Forms for the web are written by the TypeScript tool only. Run `npx meta gen` for the web client. It works beside any backend.
- <a id="layout-data-grid"></a>**Data grids from a layout**
  - Missing in C#, Java, Kotlin, Python and Rust: The grid generators write React code, and only the TypeScript tool has them. Generate the web client with the Node tool. It works against the API of every language.

### Template — `template.*` (prompt pillar)

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| <a id="template-prompt"></a>Prompt render, payload and the reply parser | Works | Works | Works | Works | Works | Works |
| <a id="template-output"></a>Document and email rendering | Works | Works | Works | Works | Works | Works |
| <a id="template-toolcall"></a>Tool-call schemas | Works | Works | Works | Works | Works | Works |

### Attr — `attr.*`

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| <a id="attr-properties"></a>The properties bag | Works | Works | Works | Works | Works | Works |
| <a id="attr-filter"></a>Preset filters | Works | Works | Works | Works | Works | Works |
| <a id="attr-class"></a>Type-binding facets and value-type primitives | Works | Works | Works | Works | Works | Works |
| [Project-registered vocabulary](#custom-provider) | Works | Partly | Partly | Partly | Works | Works |

- <a id="custom-provider"></a>**Project-registered vocabulary**
  - Partly in C#, Java and Kotlin: The strict check of an unknown attribute has a shared case, and its test does not read it yet.

### Business rules — `transition.*`, `api.*`, `operation.*`, `binding.*`

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| [Business rules enforced in a generated service layer](#business-rules-services) | Works | Refused | Refused | Refused | Refused | Works |
| [Declared commands and queries served by generated routes over a hand-written body](#declared-operation-routes) | Works | Works | Works | Works | Works | Partly |
| [A typed client of an API's declared operations](#api-client) | Works | Missing | Missing | Missing | Missing | Missing |
| <a id="rules-names"></a>Business-rule name constants | Works | Works | Works | Works | Works | Works |
| [Persistence-free contract types](#contract-types) | Works | Partly | Missing | Missing | Missing | Works |
| <a id="eventing-batch"></a>Eventing and batch APIs | Reads the model | Reads the model | Reads the model | Reads the model | Reads the model | Reads the model |

- <a id="business-rules-services"></a>**Business rules enforced in a generated service layer**
  - Refused in C#, Java, Kotlin and Python: The service generator stops on a lifecycle and on an operation that returns an entity. Services for other operations are generated. Write that service by hand, or generate it with the TypeScript or Rust tool.
- <a id="declared-operation-routes"></a>**Declared commands and queries served by generated routes over a hand-written body**
  - Partly in Rust: A GET query reads its input from the body, and an undeclared input field is dropped without an error. Bind the query to POST, and check the input in the operation body.
- <a id="api-client"></a>**A typed client of an API's declared operations**
  - Missing in C#, Java, Kotlin, Python and Rust: No client is written for the declared operations of an API. Write the client by hand, or use the TypeScript one.
- <a id="contract-types"></a>**Persistence-free contract types**
  - Partly in C#: Only the create and update types of each entity are written, not those of the declared operations. Write the input and output types of each operation by hand.
  - Missing in Java, Kotlin and Python: No types without a database mapping are written. Write the input and output types of each operation by hand.

### Reporting — `object.report`, `dimension.*`, `measure.*`, `segment.filter`

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| [Declared reports served as read-only list routes](#reports) | Works | Works | Works | Works | Works | Partly |
| [CSV, JSON and XML report export](#report-export) | Works | Works | Works | Works | Works | Missing |
| [Cube data model export](#cube-model) | Works | Missing | Missing | Missing | Missing | Missing |

- <a id="reports"></a>**Declared reports served as read-only list routes**
  - Partly in Rust: The generated routes exist. The shared API cases are not run in Rust yet.
- <a id="report-export"></a>**CSV, JSON and XML report export**
  - Missing in Rust: No export module is written. The list route of a report answers CSV with `?format=csv`. Ask the list route for CSV, and write a JSON or XML export by hand.
- <a id="cube-model"></a>**Cube data model export**
  - Missing in C#, Java, Kotlin, Python and Rust: Only the TypeScript tool writes Cube models. Run `npx meta gen` for this generator. It reads the same model.

### Requirement — `requirement.*` (capability ledger)

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| <a id="requirement-functional"></a>Functional requirements | Works | Works | Works | Works | Works | Works |
| <a id="requirement-architectural"></a>Architectural requirements | Works | Works | Works | Works | Works | Works |
| <a id="requirement-links"></a>Implementation links and dispositions | Works | Works | Works | Works | Works | Works |
| <a id="requirement-doc-slots"></a>Requirement titles and summaries | Works | Works | Works | Works | Works | Works |

### Systems and estate — `system.*`, `app.*`, `resource.*`, `role.*`, `grant.*`, `credential.*`, `organization.*`, `build.*`

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| <a id="systems-estate"></a>Systems, apps, resources, roles and grants | Reads the model | Reads the model | Reads the model | Reads the model | Reads the model | Reads the model |
| [API providers, carriers, extracts and schedules checked](#systems-rules) | Works | Partly | Partly | Partly | Partly | Partly |

- <a id="systems-rules"></a>**API providers, carriers, extracts and schedules checked**
  - Partly in C#, Java, Kotlin, Python and Rust: The cases about grants, owners and tokens run only against the TypeScript tool. Run `npx meta verify` for a model that describes systems.

### Common documentation attrs (any node)

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| <a id="doc-attrs"></a>Documentation attributes | Works | Works | Works | Works | Works | Works |

### Client tier — forms, grids, hooks

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| [Web forms, grids and data hooks](#web-forms-grids-hooks) | Works | Missing | Missing | Missing | Missing | Missing |
| [Screens places, menus, routes and model-typed navigation](#screens-routes) | Works | Missing | Missing | Missing | Missing | Missing |
| [Whole list and record pages with a drawer, tabs and addresses](#screens-pages) | Works | Missing | Missing | Missing | Missing | Missing |

- <a id="web-forms-grids-hooks"></a>**Web forms, grids and data hooks**
  - Missing in C#, Java, Kotlin, Python and Rust: Forms, grids and hooks for the web are written by the TypeScript tool only. Run `npx meta gen` for the web client. It works beside any backend.
- <a id="screens-routes"></a>**Screens places, menus, routes and model-typed navigation**
  - Missing in C#, Java, Kotlin, Python and Rust: The screen generators write React code, and only the TypeScript tool has them. Generate the web client with the Node tool. It works against the API of every language.
- <a id="screens-pages"></a>**Whole list and record pages with a drawer, tabs and addresses**
  - Missing in C#, Java, Kotlin, Python and Rust: Pages for the web are written by the TypeScript tool only. Run `npx meta gen` for the web client. It works beside any backend.

### Security — guards, operation permissions and credentials

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| <a id="operation-permissions"></a>Declared permission points on operations instead of typed handler checks | Works | Works | Works | Works | Works | Works |
| <a id="stock-route-guards"></a>Guarded stock CRUD mounts and owner-scoped operations | Works | Works | Works | Works | Works | Works |
| [Credentials excluded from generated routes and secrets kept out of code](#credential-exclusion) | Works | Works | Works | Works | Works | Partly |
| [Generated HTTP security test suite for guarded routes and route inventory](#security-tests) | Works | Works | Works | Works | Works | Partly |
| [Audit history of the generated services' writes](#audit-history) | Works | Missing | Missing | Missing | Missing | Missing |
| [Generated authorization policy over the iam library's roles](#iam-policy) | Works | Missing | Missing | Missing | Missing | Missing |

- <a id="credential-exclusion"></a>**Credentials excluded from generated routes and secrets kept out of code**
  - Partly in Rust: The case with an entity that extends another in one table is not run in Rust yet.
- <a id="security-tests"></a>**Generated HTTP security test suite for guarded routes and route inventory**
  - Partly in Rust: An axum router cannot list its routes, so the generated tests hold no list of all routes. Check by hand that no route is missing a guard.
- <a id="audit-history"></a>**Audit history of the generated services' writes**
  - Missing in C#, Java, Kotlin, Python and Rust: The audit table can be used, but no code is written that fills it. Write the audit row yourself, in the same transaction as the change.
- <a id="iam-policy"></a>**Generated authorization policy over the iam library's roles**
  - Missing in C#, Java, Kotlin, Python and Rust: The tables for users and roles can be used, but no policy is written that reads them. Write the policy behind the generated guard yourself.

### Cross-cutting

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| [Typed JSON columns instead of open bags](#json-bag) | Works | Works | Works | Works | Works | Not tested |
| <a id="second-spelling"></a>Generated constants for every metadata-derived value | Works | Works | Works | Works | Works | Works |
| [Inheritance through extends](#extends-inheritance) | Works | Works | Works | Works | Works | Not tested |
| <a id="single-source-config"></a>One home for project configuration | Works | Works | Works | Works | Works | Works |
| <a id="rest-routes"></a>Generated REST routes with the filter, sort and paging grammar | Works | Works | Works | Works | Works | Works |
| [The richer list surface (`?search=`, `filter[or]` / `filter[and]`, leading-wildcard gating)](#list-surface) | Works | Works | Partly | Works | Partly | Works |

- <a id="json-bag"></a>**Typed JSON columns instead of open bags**
  - Not tested in Rust: The shared cases for JSON columns are not run in Rust yet.
- <a id="extends-inheritance"></a>**Inheritance through extends**
  - Not tested in Rust: The shared cases for inheritance are not run against the Rust generators yet.
- <a id="list-surface"></a>**The richer list surface (`?search=`, `filter[or]` / `filter[and]`, leading-wildcard gating)**
  - Partly in Java: The generated route reads the parameters. You write the repository that runs them. Use `ListQuerySql` in your repository.
  - Partly in Python: The generated route reads the parameters. The default repository stops on search, `or` and `and` filters, and several sorts. Write `list_query` and `count_query` in your repository.

### Commands and settings

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| <a id="requirement-gate"></a>The requirement gate in `verify` | Works | Works | Works | Works | Works | Works |
| <a id="docs-generators"></a>Documentation pages as generators | Works | Works | Works | Works | Works | Works |
| <a id="shared-model"></a>Publishing a model for other repositories | Works | Works | Works | Works | Works | Works |
| [Hand-edit-preserving regeneration by three-way merge](#three-way-merge) | Works | Missing | Missing | Missing | Missing | Missing |
| [Schema migrations and live-database drift (`meta migrate`, `verify --db`)](#schema-migrate) | Works | Missing | Missing | Missing | Missing | Missing |
| [Checking a JSON document against an object from the command line (`meta validate`)](#validate-document) | Works | Missing | Missing | Missing | Missing | Missing |
| [Cloudflare D1 as a migration target](#d1) | Works | Missing | Missing | Missing | Missing | Missing |
| [List page sizes and the answer to an unknown field (`api.pagination`, `api.unknownFields`)](#api-settings) | Works | Works | Works | Works | Works | Partly |
| [A second check of the stored row before a guarded write (`rowCheck`)](#row-check) | Works | Refused | Refused | Refused | Refused | Refused |
| [Tenant scoping of generated reads and writes (the `tenancy` block)](#tenancy) | Works | Refused | Refused | Refused | Refused | Refused |
| [Timings of every generated call (`timers.generate`)](#call-timers) | Works | Partly | Works | Works | Partly | Works |
| <a id="wire-format"></a>How decimals, nulls and durations are written to JSON (the `wire` block) | Works | Works | Works | Works | Works | Works |
| <a id="naming-rules"></a>Table, column and collection naming rules (the `naming` block) | Works | Works | Works | Works | Works | Works |
| [The column length of an enum stored as text (`enums.maxLength`)](#enum-length) | Works | Works | Works | Works | Missing | Missing |
| <a id="model-scope"></a>Which objects a run generates (`scope`), and models that only answer references | Works | Works | Works | Works | Works | Works |
| <a id="model-dependencies"></a>Using a model another repository published (`dependencies`) | Works | Works | Works | Works | Works | Works |
| [Reading a published model from a package manager (`verify --deps`)](#dependency-packages) | Works | Missing | Missing | Missing | Missing | Missing |
| [Ready-made models switched on by name (`libraries`)](#libraries) | Works | Works | Partly | Partly | Works | Works |
| [One layout for every model file (`fmt`)](#format-metadata) | Works | Works | Works | Works | Works | Missing |
| [Rewriting a model that an older release accepted (`meta upgrade`)](#upgrade-metadata) | Works | Missing | Missing | Missing | Missing | Missing |
| [Generating nothing when nothing changed, and saying what differs (`gen`, `verify --codegen`)](#skip-unchanged) | Works | Works | Works | Works | Partly | Partly |
| [Copying a shipped generator into the project, or starting a new one (`eject`, `generator`)](#own-a-generator) | Works | Partly | Partly | Partly | Works | Partly |
| <a id="rules-gate"></a>The business-rules check in `verify` | Works | Works | Works | Works | Works | Works |
| <a id="agent-pages"></a>The pages a coding agent reads in a project (`agent-docs`, `agent-check`, `init`) | Works | Works | Works | Works | Works | Works |

- <a id="three-way-merge"></a>**Hand-edit-preserving regeneration by three-way merge**
  - Missing in C#, Java, Kotlin, Python and Rust: `gen` does not merge your edit into the new file. It stops and names the file. Copy the generator into your project with `eject`, and change it there.
- <a id="schema-migrate"></a>**Schema migrations and live-database drift (`meta migrate`, `verify --db`)**
  - Missing in C#, Java, Kotlin, Python and Rust: Only the Node tool compares the model with a database. Run `npx meta migrate`, or give the output of `npx meta schema` to your own migration tool.
- <a id="validate-document"></a>**Checking a JSON document against an object from the command line (`meta validate`)**
  - Missing in C#, Java, Kotlin, Python and Rust: The tool has no command that checks a JSON document. Run `npx meta validate`, which reads the same model.
- <a id="d1"></a>**Cloudflare D1 as a migration target**
  - Missing in C#, Java, Kotlin, Python and Rust: The tool has no `migrate` command. Run `npx meta migrate`, which reads the same model.
- <a id="api-settings"></a>**List page sizes and the answer to an unknown field (`api.pagination`, `api.unknownFields`)**
  - Partly in Rust: The generated routes exist. The shared API cases are not run in Rust yet.
- <a id="row-check"></a>**A second check of the stored row before a guarded write (`rowCheck`)**
  - Refused in C#, Java, Kotlin, Python and Rust: The generators stop while `api.rowCheck` is set, because no code would check the loaded row. Write the check in your own service, or generate the service with the TypeScript tool.
- <a id="tenancy"></a>**Tenant scoping of generated reads and writes (the `tenancy` block)**
  - Refused in C#, Java, Kotlin, Python and Rust: The generators stop while `tenancy` is set, because the generated queries would not be limited to one tenant. Limit the queries in your own data access, or generate it with the TypeScript tool.
- <a id="call-timers"></a>**Timings of every generated call (`timers.generate`)**
  - Partly in C#: The routes and services are timed. Database calls are not. Read the database times from the logging of EF Core.
  - Partly in Python: The routes, the services and the run-time library are timed. Python generates no data access, so your own repository is not. Use the run-time library in your repository, or time its calls yourself.
- <a id="enum-length"></a>**The column length of an enum stored as text (`enums.maxLength`)**
  - Missing in Python: The generated code names no column type, so it holds no length. Set the length in your own migration, or run `npx meta migrate`.
  - Missing in Rust: The generated store names no column length. The setting is only read and checked. Run `npx meta migrate`, which writes the length.
- <a id="dependency-packages"></a>**Reading a published model from a package manager (`verify --deps`)**
  - Missing in C#, Java, Kotlin, Python and Rust: Only the Node tool finds a dependency in a package manager. This tool compares one it can reach by `path`, and reports any other as `unresolved`. Run `npx meta deps sync` to write the snapshot, and `npx meta deps check` to compare it.
- <a id="libraries"></a>**Ready-made models switched on by name (`libraries`)**
  - Partly in Java and Kotlin: The Maven plugin does not read `libraries` in `.metaobjects/config.json`. List the library under `<loader><libraries>` in `pom.xml`.
- <a id="format-metadata"></a>**One layout for every model file (`fmt`)**
  - Missing in Rust: There is no `fmt` command in the Rust tool. Run `npx meta fmt`.
- <a id="upgrade-metadata"></a>**Rewriting a model that an older release accepted (`meta upgrade`)**
  - Missing in C#, Java, Kotlin, Python and Rust: The tool has no `upgrade` command. Run `npx meta upgrade`, which rewrites the same model files.
- <a id="skip-unchanged"></a>**Generating nothing when nothing changed, and saying what differs (`gen`, `verify --codegen`)**
  - Partly in Python: A hand edit stops the run, so there is no kept edit to skip over.
  - Partly in Rust: A hand edit stops the run, so there is no kept edit to skip over. There is no `template` generator, so the case that uses it cannot run.
- <a id="own-a-generator"></a>**Copying a shipped generator into the project, or starting a new one (`eject`, `generator`)**
  - Partly in C#, Java, Kotlin and Rust: No command starts a new, empty generator. Copy a shipped generator with `eject`, and change it.

### Other generators

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| [Expression indexes beside the ORM model](#expression-indexes) | Missing | Works | Missing | Missing | Missing | Missing |
| [A startup check of the generated ORM tables against the model (not field validation)](#orm-startup-validator) | Missing | Missing | Missing | Works | Missing | Missing |
| [The typed extract helper for a raw model reply](#template-extract) | Works | Works | Works | Works | Works | Partly |
| [The generic Mustache walk-and-render generator](#template-primitive) | Works | Works | Works | Missing | Works | Missing |
| [One aggregated prompt render module](#prompt-render-module) | Works | Missing | Missing | Missing | Missing | Missing |
| [Typed LLM call trace helpers](#trace-helper) | Works | Missing | Works | Missing | Works | Missing |
| <a id="requirement-tests"></a>One generated test per requirement claim | Works | Works | Works | Works | Works | Works |
| [Generated-code API reference](#sdk-api-docs) | Works | Works | Works | Works | Works | Missing |
| [PlantUML, HTML, AI and JSON Schema references of the metamodel](#java-metamodel-docs) | Missing | Missing | Works | Missing | Missing | Missing |
| [A typed Rust HTTP client and command-line tool](#rust-http-client) | Missing | Missing | Missing | Missing | Missing | Works |
| [One module re-exporting every generated entity](#entity-barrel) | Works | Missing | Missing | Missing | Missing | Missing |
| <a id="physical-names"></a>Physical-name constants | Works | Works | Works | Works | Works | Works |
| [ORM tables and data-access wiring](#orm-wiring) | Works | Works | Works | Works | Missing | Works |
| [A Prisma schema from the model](#prisma-schema) | Works | Missing | Missing | Missing | Missing | Missing |
| [Contracts and parsers with no run-time dependency](#plain-contracts) | Works | Missing | Missing | Missing | Missing | Missing |
| [SQLite queries and DDL with no added package (`node:sqlite`)](#node-sqlite) | Works | Missing | Missing | Missing | Missing | Missing |
| [Spring wiring for the generated surface](#kotlin-spring-startup) | Missing | Missing | Missing | Works | Missing | Missing |
| [OpenAPI 3.1 and JSON Schema contract documents](#contract-emitters) | Works | Missing | Missing | Missing | Missing | Missing |

- <a id="expression-indexes"></a>**Expression indexes beside the ORM model**
  - Missing in TypeScript, Java, Kotlin, Python and Rust: The generated code does not declare an index on an expression. Run `npx meta migrate`, which creates the index.
- <a id="orm-startup-validator"></a>**A startup check of the generated ORM tables against the model (not field validation)**
  - Missing in TypeScript, C#, Java, Python and Rust: No check of the tables is generated for when the app starts. Run `npx meta verify --db`, which compares a live database with the model.
- <a id="template-extract"></a>**The typed extract helper for a raw model reply**
  - Partly in Rust: No extract function is written per prompt. Use the generated reply parser, which reads the same replies.
- <a id="template-primitive"></a>**The generic Mustache walk-and-render generator**
  - Missing in Kotlin: The Kotlin generators have no `template` entry. Name the Java class `TemplateScopeGenerator` in the Maven plugin. It reads the same templates.
  - Missing in Rust: There is no `template` generator in the Rust tool. Write a generator in Rust, or run this one with the TypeScript tool.
- <a id="prompt-render-module"></a>**One aggregated prompt render module**
  - Missing in C#, Java, Kotlin, Python and Rust: No single module with every prompt is written. Use the render helper that `render-helper` writes for each prompt.
- <a id="trace-helper"></a>**Typed LLM call trace helpers**
  - Missing in C#, Kotlin and Rust: No function that records a model call is written. Write one small function that saves each call to your trace entity.
- <a id="sdk-api-docs"></a>**Generated-code API reference**
  - Missing in Rust: There is no `api-docs` generator in the Rust tool. Use `cargo doc` on the generated crates.
- <a id="java-metamodel-docs"></a>**PlantUML, HTML, AI and JSON Schema references of the metamodel**
  - Missing in TypeScript, C#, Python and Rust: These four Java page formats are not written. Use `metamodel-docs`, which writes the reference of the metamodel in every language.
  - Missing in Kotlin: Kotlin has no generator of its own for these pages. Name the Java generator class in the Maven plugin.
- <a id="rust-http-client"></a>**A typed Rust HTTP client and command-line tool**
  - Missing in TypeScript: The client is a Rust library. Use the generated hooks, or `api-client` for declared operations.
  - Missing in C#, Java, Kotlin and Python: The client is a Rust library. Write the client by hand.
- <a id="entity-barrel"></a>**One module re-exporting every generated entity**
  - Missing in C#, Java, Kotlin, Python and Rust: No one file that gives every entity again is written. Import each entity from its own file.
- <a id="orm-wiring"></a>**ORM tables and data-access wiring**
  - Missing in Python: Python generates no data-access layer. The routes call a repository you write. Use the run-time library (`ObjectManagerDb`), which reads and writes from the model.
- <a id="prisma-schema"></a>**A Prisma schema from the model**
  - Missing in C#, Java, Kotlin, Python and Rust: Prisma is a TypeScript library. Use the generated data access of this language.
- <a id="plain-contracts"></a>**Contracts and parsers with no run-time dependency**
  - Missing in C#, Java, Kotlin, Python and Rust: No types and parsers that import nothing are written. Use the generated types and validators of this language.
- <a id="node-sqlite"></a>**SQLite queries and DDL with no added package (`node:sqlite`)**
  - Missing in C#, Java, Kotlin, Python and Rust: `node:sqlite` is part of Node.js. Use the generated data access of this language.
- <a id="kotlin-spring-startup"></a>**Spring wiring for the generated surface**
  - Missing in TypeScript, C#, Python and Rust: Spring is a library for Java and Kotlin. Mount the generated routes where your app starts.
  - Missing in Java: No Spring configuration is written. Register the generated classes in your own Spring configuration.
- <a id="contract-emitters"></a>**OpenAPI 3.1 and JSON Schema contract documents**
  - Missing in C#, Java, Kotlin, Python and Rust: Only the TypeScript tool writes JSON Schema and OpenAPI files. Run `npx meta gen` for these generators. They read the same model.

### Other behaviour

| Feature | TypeScript | C# | Java | Kotlin | Python | Rust |
| --- | --- | --- | --- | --- | --- | --- |
| [Jinja template bodies](#jinja-bodies) | Works | Refused | Refused | Refused | Works | Refused |
| [The requirement authoring lint](#requirement-authoring-lint) | Works | Missing | Missing | Missing | Missing | Missing |
| [A metadata-driven runtime data-access tier (ObjectManager)](#object-manager) | Works | Missing | Works | Works | Works | Missing |
| [MySQL as a codegen dialect](#mysql-codegen) | Works | Works | Missing | Works | Missing | Missing |
| [MySQL in the runtime data-access tier](#mysql-runtime) | Works | Missing | Works | Works | Works | Missing |
| [Several kinds of one entity in one table (`@discriminator`)](#table-per-hierarchy) | Works | Works | Works | Partly | Partly | Partly |
| <a id="append-only"></a>Append-only entities (`@appendOnly`) | Works | Works | Works | Works | Works | Works |
| <a id="view-groups"></a>Which fields a create or update route accepts, from `group.views` | Works | Works | Works | Works | Works | Works |
| [Database CHECK constraints from the model's validators](#database-checks) | Works | Works | Missing | Missing | Missing | Missing |
| [A project template that reads the documentation view, with pages and assets](#template-docs-view) | Works | Missing | Missing | Missing | Missing | Missing |
| [Reading and checking a model](#load-model) | Works | Partly | Works | Works | Works | Works |
| [A feature a model or a setting turns on changes only the code that uses it](#unused-features-inert) | Works | Partly | Partly | Partly | Partly | Partly |
| [Advice in `verify` about fields and old names that load with no error](#authoring-checks) | Works | Works | Works | Works | Works | Partly |
| [Advice in `verify` about names and deprecations in the model](#model-advice) | Works | Works | Missing | Missing | Missing | Missing |
| [Advice in `verify` about a hidden field the API still accepts](#hidden-field-advice) | Works | Missing | Missing | Missing | Missing | Missing |

- <a id="jinja-bodies"></a>**Jinja template bodies**
  - Refused in C#, Java, Kotlin and Rust: A Jinja template stops with `ERR_TEMPLATE_ENGINE_UNSUPPORTED`. Write the template in Mustache.
- <a id="requirement-authoring-lint"></a>**The requirement authoring lint**
  - Missing in C#, Java, Kotlin, Python and Rust: `verify` gives no advice on how a requirement is written. Run `npx meta verify`, which reads the same model.
- <a id="object-manager"></a>**A metadata-driven runtime data-access tier (ObjectManager)**
  - Missing in C#: C# reads and writes through EF Core. Use the generated `AppDbContext`.
  - Missing in Rust: Rust reads and writes through its generated store. Use the generated store.
- <a id="mysql-codegen"></a>**MySQL as a codegen dialect**
  - Missing in Java: Java generates no data access that runs SQL. Use the run-time library (`ObjectManagerDB`), which runs on MySQL.
  - Missing in Python: Python generates no data access. Use the run-time library (`ObjectManagerDb`), which runs on MySQL.
  - Missing in Rust: The generated store runs on PostgreSQL and SQLite only. Use PostgreSQL or SQLite.
- <a id="mysql-runtime"></a>**MySQL in the runtime data-access tier**
  - Missing in C#: C# has no run-time data access (`ObjectManager`). Use the generated `AppDbContext` with an EF Core provider for MySQL.
  - Missing in Rust: The store runs on PostgreSQL and SQLite only. Use PostgreSQL or SQLite.
- <a id="table-per-hierarchy"></a>**Several kinds of one entity in one table (`@discriminator`)**
  - Partly in Kotlin: Generation stops when the field that names the kind is text. Use `field.enum` for that field.
  - Partly in Python: The run-time library has no delete with a filter. Delete the rows by key, or with your own SQL.
  - Partly in Rust: The generated store has no update or delete with a filter. The routes of the whole table answer only the members every kind has. Their shared cases are not run in Rust yet. Update and delete the rows by key. Read a row through the route of its kind to get every member.
- <a id="database-checks"></a>**Database CHECK constraints from the model's validators**
  - Missing in Java, Kotlin, Python and Rust: The generated code declares no CHECK constraint. Run `npx meta migrate`, which creates the constraints, or read them from `npx meta schema`.
- <a id="template-docs-view"></a>**A project template that reads the documentation view, with pages and assets**
  - Missing in C#, Java, Kotlin, Python and Rust: Only the TypeScript tool gives a project template the documentation view. Run the template with `npx meta gen`.
- <a id="load-model"></a>**Reading and checking a model**
  - Partly in C#: A YAML text value that YAML reads as a hexadecimal number is not reported. Put quotes around the value.
- <a id="unused-features-inert"></a>**A feature a model or a setting turns on changes only the code that uses it**
  - Partly in C#, Java, Kotlin and Python: Row checks and tenancy are refused here, so there is no output to compare.
  - Partly in Rust: Row checks and tenancy are refused here, and the reporting case is not run yet.
- <a id="authoring-checks"></a>**Advice in `verify` about fields and old names that load with no error**
  - Partly in Rust: The Rust tool does not give the advice about fields. Run `npx meta verify`. The advice is about the model, not about one language.
- <a id="model-advice"></a>**Advice in `verify` about names and deprecations in the model**
  - Missing in Java, Kotlin, Python and Rust: Only the TypeScript and C# tools give this advice. Run `npx meta verify`. The advice is about the model, not about one language.
- <a id="hidden-field-advice"></a>**Advice in `verify` about a hidden field the API still accepts**
  - Missing in C#, Java, Kotlin, Python and Rust: Only `npx meta verify` gives this advice. Run `npx meta verify`. The advice is about the model, not about one language.

### Packs

A pack is no language's own. The Node `meta` runs it for an app in any of the six languages.

- <a id="deploy-settings-rules"></a>Deploy settings checked against the model (`meta verify` settings rules)
- <a id="deploy-names"></a>The names an app reads, derived from the model (`names.json`, `addresses.md`)
- <a id="deploy-provisioning"></a>Each relational database's roles and grants as a PostgreSQL script that can run again
- <a id="deploy-compose"></a>A Docker Compose project per site, with provisioning from the grants (compose pack)
- <a id="deploy-compose-test"></a>A throwaway Docker Compose test stack per ephemeral test environment (compose pack `compose.test.yaml`)
- <a id="deploy-systemd"></a>A systemd service or timer per app on a Linux host, with a deploy script that checks health and rolls back (systemd pack)
- <a id="deploy-railway"></a>A Railway project as Infrastructure as Code, with its databases, variables, deploy and check scripts, from the same model as Compose and systemd (railway pack)
- <a id="deploy-cloudflare"></a>Cloudflare Workers and Pages projects, with a Worker's D1, KV, R2 and queue bindings from the grants, and its deploy, secret sync and check scripts, from the same model as Railway, Compose and systemd (cloudflare pack)
- <a id="secret-store-files"></a>Secret-store files written from the settings (config pack `keys.manifest.json`, `.keys-axi.toml`)
- <a id="deploy-terraform-aws"></a>Terraform for AWS (one stack per environment, target and system - Aurora, S3 and SQS), from the same model as Railway, Compose and systemd (terraform-aws pack, preview)
- <a id="record-codecs"></a>Readers and writers for record files - JSON, JSONL, key=value and Markdown lists (files pack `recordCodecFile()`, preview)
- <a id="estate-residency"></a>Data residency rules and the address list
<!-- shared:end language-differences -->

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

The remaining differences are known gaps rather than design. Each has its reason above, and when one
closes, its line in the list goes in the same pull request.

## See also

- [Cross-port REST API contract](api-contract.md): the shared contract and its gates.
- [CLI architecture](cli.md): which commands each port's own CLI carries.
- [Migrations and drift](migrations-and-drift.md): the schema workflow every port uses.
- The port pages: [TypeScript](../ports/typescript.md), [C#](../ports/csharp.md),
  [Java](../ports/java.md), [Kotlin](../ports/kotlin.md), [Python](../ports/python.md),
  [Rust](../ports/rust.md).
