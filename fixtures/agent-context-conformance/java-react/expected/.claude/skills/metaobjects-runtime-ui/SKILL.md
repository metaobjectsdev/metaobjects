---
name: metaobjects-runtime-ui
description: Use when writing application code that reads or writes data a MetaObjects model declares — a query, an insert or update, a status or state change, comparing or assigning an enum value, an event or message name, a hand-written repository, a page or screen that shows data — and when calling or serving the generated REST API (collection URLs, filters, sort, pagination, wire format) or wiring the web client (fetcher and base URL, forms, grids).
---

# Wiring MetaObjects runtime + web client

How generated code is put to work: querying and persisting through the runtime tier, serving
the REST contract, and consuming it from the web client. The contracts here hold in every port;
the imports and types for this project's stack are in the reference files.

## Essentials

- **Read your stack's reference file before wiring anything.** This file has the contracts;
  the names you type (imports, generated symbols, generator names) are per language.
- **Generated finders and CRUD helpers take the persistence context as a parameter.** They
  never import a module-level `db`, so you own the connection and pass it in.
- **One screen, one read.** Load a page with one declared read, never with a read per row, and
  store a result that is costly to work out.
- **A table or column name comes from the generated names artifact, never a string literal.**
  `@column` is free-form, so a name guessed from the field is wrong silently. The artifact is
  opt-in: check it exists first.
- **An enum member comes from the generated enum, never a string literal**, and a status write
  goes through its declared transition or names the state it moves from.
- **A collection URL is the entity NAME `snake_case`d, then pluralized** (`PostCategory` →
  `/post_categories`), never the physical table.
- **Currency is integer minor units on the wire.** Format it in the client; never do float
  arithmetic on it.
- **The client's base URL is `baseUrl` on the fetcher provider, not the server's `apiPrefix`.**
  Omit it and every generated hook drops the prefix while compiling clean.
- **Grids are opt-in per entity** (`layout.dataGrid`). No grid files for an entity without one
  is expected, not a broken build.
- **Guard stock routes and declare access rules.** Guard stock CRUD mounts with your
  framework's hook; for any rule beyond "is the caller signed in" (including user-owned rows),
  declare an `operation.command` or `operation.query` with `@permission` (served by `service`
  and `service-routes`) and read the actor in its body — never type a permission check into a
  handler.

## Reference files — open the ones for your stack

Only the files for the servers and clients in this project's stack are installed.

| File | Open it when |
|---|---|
| TypeScript `references/typescript.md`, Java `references/java.md`, Kotlin `references/kotlin.md`, C# `references/csharp.md`, Python `references/python.md` (only the stack's are installed; Rust has none) | the project's server language is that one: the runtime and REST specifics |
| `references/screen-reads.md` | a page shows a list, joined columns, counts, totals or a costly result |
| `references/react.md` | the web client is React |
| `references/tanstack.md` | the web client uses TanStack Query or Table (grids, hooks, filters) |

## The runtime returns native types

A port's runtime returns the language's own in-process types, never wire strings:

- `field.decimal` → the exact-decimal type (`BigDecimal` / `decimal` / `Decimal`), lossless end
  to end. **TypeScript is the exception: `field.decimal` is a `string`**, because JS has no
  exact decimal.
- temporal fields → native date and instant types.
- `field.object` (jsonb) → a native map or object.

Wire encoding (integer minor units, ISO-8601 strings, canonical UUID hex) is applied only where
a row leaves over HTTP. Compute with native types in-process and let the HTTP layer encode.

## One screen, one read

Load the rows of a screen with one declared read. Never call a finder, a route, a hook or a file
read once per row, and never load the rows of another object to count or add them up in code: each
row then makes the page slower. The declared read joins and adds up in the database, so a page
costs the same number of reads with 5 rows and with 500.

| The screen shows | Declare | Load it with |
|---|---|---|
| a list | the entity | its list: `GET /authors?sort=name:asc&limit=50` |
| a list with a column of another entity | a read-view on the entity, `origin.passthrough` | the same list: `GET /posts` returns `authorName` |
| a count or a total on each row | a read-view on the entity, `origin.aggregate` | the same list: `GET /authors?sort=postCount:desc` |
| totals per month, status or person | an `object.report` | its list: `GET /views_by_months` |
| a result that is costly to work out (a score, a summary, anything read from files or another service) | an entity that stores the result, joined into the read-view | the same list: `GET /posts` returns `readingLevel` |

- **Server code uses the generated list or finder over the same view**, not a query per row.
- **A screen with separate parts makes one read per part**, never one per row.
- **Ask for a permission once per request**, before the rows load. When a person may see only some
  rows, put that condition in the read, so the other rows never load.
- **Store a costly result. The page only reads the stored one.** Store it with a key that holds
  everything the answer depends on: the version of the input and the version of the calculation. Do
  not join a result that differs per person into a shared list. Read it in its own part, only for the
  signed-in person. Work it out again when the key changes: when the input is saved, and in a regular
  job over all rows. The job also catches a changed calculation. Until then the page shows the last
  result, or "not worked out yet". MetaObjects does not work out, store or refresh a result for you:
  that part is ordinary code.

The model and the code behind each row: `references/screen-reads.md`. How to write a read-view,
projection or report: the `metaobjects-authoring` skill.

## The persistence context is a parameter

```
const rows = await findPostsForAuthor(db, authorId);   // db is passed, not imported
```

That keeps generated code free of global state, testable, and able to talk to more than one
database (tenants, a read replica). Build the context in your app and thread it through every
generated call.

## Physical names come from the names artifact

The runtime tier is where you write the code codegen leaves to you (a repository, a raw query,
a migration script), and that is where a table or column name gets respelled. A physical name
is declared once, in metadata (`@table` / `@view` / `@column` / `@schema`), and every port can
emit it per object: `ProgramNames.fields.createdAt.column` on TypeScript,
`ProgramNames.CreatedAtColumn` on C#, `ProgramNames.CREATED_AT_COLUMN` on the JVM,
`PROGRAM_CREATED_AT_COLUMN` on Python. Reference that. A literal is a second spelling of a fact
the metadata owns: rename the column in metadata and the constant follows, the literal does
not, and nothing reports it. `callPurpose` may well live in `purpose_code`.

**Three rungs, in order. Stop at the first that can express the query.**

1. The generated query or repository helper, or the `ObjectManager`.
2. The ORM's typed handle: a Drizzle column object, an Exposed `Column`, an EF Core property.
   The compiler checks it against the schema.
3. Raw SQL, only for what the first two cannot express. Every identifier comes from the names
   artifact and every value is a bound parameter, an enum value fed from its generated constant.
   Java and Python have no second rung: their generated models carry no persistence binding.

Dropping to rung 3 because it is quicker to type is how names drift. A literal table, column or
enum value inside SQL text is a defect on every rung.

**Check the artifact exists first.** No port generates it by default: every port's generator
list is the complete list, and upgrading never edits a config written earlier. Look for
`<Entity>.names.ts` / `<Entity>Names` in the generated output. If it is missing, wiring the
`names` generator is the first step (the `metaobjects-codegen` skill says how), not writing the
literal because there is no constant.

## Enum members come from the generated enum, never a literal

Use the generated constant wherever a member is written or compared: an insert, an update, a
filter, a `switch`, an event or message name. For an entity `Order` with an enum `status`:

| Port | Generated | Reads as |
|---|---|---|
| TypeScript | `<Entity><Field>Enum` (a Zod enum) beside the union type; a shared one in `enums.ts` | `OrderStatusEnum.enum.PAID`, `OrderStatusEnum.options` |
| C# | a nested `enum` on the entity; a shared one in `Enums.g.cs` | `Order.OrderStatus.PAID` |
| Java | a nested `enum` on the generated DTO; a shared one is its own type | `OrderDto.OrderStatus.PAID` |
| Kotlin | an `enum class` | `OrderStatus.PAID` |
| Python | a `str` `Enum` class, `<Entity><Field>Enum`, in the entity's module, member names upper-cased; a shared one in `enums.py` | `OrderStatusEnum.PAID` (`.value` is the declared member) |
| Rust | an `enum` | `OrderStatus::Paid` |

Shared means a package-level abstract `field.enum` the field `extends`. On Python the
field of an enum declared inline is still typed `Literal[...]`, so assign it `.value`.

A literal the compiler checks against the generated type (`const s: OrderStatus = "PAID"`)
breaks the build on a rename and is safe. A literal nothing checks is not: an object spread into
`.set(...)`, a `Record<string, unknown>`, a `dict`, a JSON body, an event name, SQL text. When
in doubt, use the constant.

## A status write names the state it moves from

A write to a lifecycle column (`status`, `state`, `phase`) is a transition. **Declare it first**:
a `transition.action` on the enum, or an `operation.command` that claims it (the
`metaobjects-authoring` skill, `references/business-rules.md`). The `service` generators of
TypeScript and Rust enforce the declared moves, so call the generated command there. Java,
Kotlin, Python and C# verify the declaration but refuse to generate an operation with
`@transitions`, so on those ports, and wherever the model has no transition, you write the guard.

The guard makes the write conditional on the current value, in one statement, and checks how
many rows it changed. Zero rows means the row was not in the state you assumed: handle it. A
write by id alone lets a retry or a late callback move a row backwards.

| Port | Guarded write |
|---|---|
| TypeScript | `om.guardedUpdate("Order", id, { field, from: [...], to })`, `om.updateMany("Order", filter, data)`, or a Drizzle `update` with the state in its `where` |
| C# | EF Core `Where(id and state).ExecuteUpdateAsync(...)` |
| Kotlin | Exposed `OrderTable.update({ id and state }) { ... }` |
| Java | `om.updateObjects(oc, order, <id and state Expression>, values)` |
| Python | `om.update_many("Order", {"id": id, "status": from_state}, {"status": to_state})` |

Your server reference has each one in full. The generated update helpers, a single `update` and `PATCH` routes are
by primary key, so they are not guards. Several source states use `IN`. An insert's initial
value is not a transition. Keep hand-written moves in one module, so the rule is not scattered
across `where` clauses.

## The REST contract

Generated CRUD routes and declared-operation routes speak one HTTP contract in every port, so
one web client serves any backend language.

### URLs

`apiPrefix` in the project config is where the server mounts the routes. The collection segment
is the entity name `snake_case`d and then pluralized, derived from the name and never from
`@table`:

| Name | Segment | Rule |
|---|---|---|
| `Author` | `authors` | a single regular word takes `s` |
| `PostCategory` | `post_categories` | multi-word: the capitals carry the word boundary |
| `Address` | `addresses` | ending `s`/`x`/`z`/`ch`/`sh` takes `es` |
| `Category` | `categories` | consonant + `y` becomes `ies` |
| `Day` | `days` | a vowel before the `y` does not |
| `HTTPServer` | `http_servers` | a run of capitals stays together until the last one that begins a word |

An `object.projection` and a view-backed `object.report` use the same rule (`OrderSummary` is
`/order_summaries`). A report has a list route only and, in TypeScript, a list hook named `use`
+ the plural of its name (`useMemberUtilizations`; `use<Report>List` when the plural is the
name itself); it has no grid, form or detail hook. Any other spelling of the segment
(`/order-summaries`, `/ordersummaries`) is a 404.

| Verb | Path | Purpose |
|---|---|---|
| `GET` | `/<apiPrefix>/<entity>?filter[...][...]=...&sort=...&limit=N&offset=N&withCount=1` | List |
| `GET` | `/<apiPrefix>/<entity>/:id` | Get by id |
| `POST` | `/<apiPrefix>/<entity>` | Create (201) |
| `PATCH` | `/<apiPrefix>/<entity>/:id` | Partial update |
| `PUT` | `/<apiPrefix>/<entity>/:id` | The same partial update as `PATCH`, not a replace |
| `DELETE` | `/<apiPrefix>/<entity>/:id` | Delete (204) |

### Filters, by field subtype

`filter[<field>][<op>]=<value>`; a bare `filter[<field>]=<value>` means `eq`. The generated
`<Entity>FilterAllowlist` gates the operators by subtype, and an operator a field does not
support is HTTP 400.

| Operator | Strings | Numbers / Dates | Booleans |
|---|---|---|---|
| `eq`, `ne`, `isNull` | yes | yes | `eq` + `isNull` only |
| `in`, `like` | yes | `in` only | – |
| `gt`, `gte`, `lt`, `lte` | – | yes | – |

These nine are the whole set, in every port. `like` is case-sensitive SQL `LIKE`: the caller
supplies `%` and `_`.

### Sort and pagination

- `sort=<field>:asc|desc`: one sort key, which must be in `<Entity>SortAllowlist`.
- `limit=N` / `offset=N`.
- `withCount=1` changes the list body from `[<row>...]` to `{ rows: [...], total: N }` (grids
  always send it).

### Wire format

JSON bodies. A single-row response (`GET /:id`, `POST`, `PATCH`, `PUT`) has no envelope: the
body is the row.

| Field type | JSON | Notes |
|---|---|---|
| `field.string` / `field.uuid` / `field.enum` | string | UUID is canonical hex `8-4-4-4-12` |
| `field.int` / `field.long` / `field.double` | number | `long` may be a string on overflow (per port) |
| `field.boolean` | boolean | |
| `field.date` | string | ISO 8601 `YYYY-MM-DD` |
| `field.timestamp` | string | ISO 8601 with timezone |
| `field.currency` | **integer minor units** | cents, yen; the server never formats it |
| `field.object` | object | per the value object's schema |

Errors are `{ "error": "<short_code>", "message"?: "..." }`: 400 for a validation or filter
error, 404 `not_found`, 409 for a unique or foreign-key conflict. Treat a 4xx as user-facing
and a 5xx as retryable.

## The web client: one fetcher, one base URL

Every generated hook, grid and form goes through one `EntityFetcher` you supply at the app root
with its `baseUrl`. It attaches auth, parses the JSON and **throws on a non-2xx response**.

```tsx
// EntityFetcher, from @metaobjectsdev/runtime-web:
//   <T>(path: string, init?: RequestInit) => Promise<T>
<EntityFetcherProvider fetcher={fetcher} baseUrl="/api">   {/* from @metaobjectsdev/tanstack */}
  <App />
</EntityFetcherProvider>
```

For a working fetcher with auth and error handling, see `references/tanstack.md`, "The
`EntityFetcher` contract" (TanStack client stacks only).

## Grids are opt-in per entity

Read and CRUD hooks are generated for every entity. Grid artifacts are generated only for an
entity that declares a `layout.dataGrid` child or a `list` view group, and `meta gen` says so in its
warnings. A `list` group gives the whole list (filters, paging, selection, actions); your client's
reference shows it. A `layout.dataGrid` gives a plain grid:

```jsonc
{ "layout.dataGrid": { "name": "default", "@columns": ["name", "email"] } }
```

A generated grid component is fully controlled: it needs row-count, sort, pagination and
filter state on top of the column definitions. Pair the columns generator with the grid-hook
generator, which emits that state plumbing. Your client's reference has the generator names
and a rendered example.
