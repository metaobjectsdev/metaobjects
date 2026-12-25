# TypeScript server runtime

The Node-side runtime tier is `@metaobjectsdev/runtime-ts`. It supplies both the
helpers the generated routes lean on (`parseFilterParams`) and a metadata-driven
`ObjectManager` for full-runtime CRUD / validation / relationship traversal.

## Contents
- Two ways to persist
- Drivers
- Physical names: the column object first, `<Entity>Names` where there is none
- Getting the name INTO a query is a per-driver question
- Enum members and guarded status writes
- Return-type contract
- Serving the REST contract
- Granular routes — narrow stock CRUD with `expose` (don't read `node_modules`)
- Guarding generated routes and declaring access rules

## Two ways to persist

**1. Generated query helpers (the common path).** `queriesFile()` emits a
`<Entity>.queries.ts` per entity with typed CRUD. Per ADR-0008 every generated
helper takes the Drizzle/Kysely `db` as its **first parameter** — no module-level
`db` singleton:

```ts
import { findAuthorById, createAuthor, listAuthors } from "./generated/Author.queries";

const author = await findAuthorById(db, 42);            // db passed, not imported
const created = await createAuthor(db, { name: "Ada" });
const page = await listAuthors(db, { limit: 25 });
```

You own the connection lifecycle and thread `db` through every call — that keeps
the code testable and lets one process talk to multiple databases.

**2. The `ObjectManager` runtime (dynamic CRUD / admin UIs / MCP tools).** Drives
behavior directly off loaded metadata, no per-entity generated file needed:

```ts
import { MetaDataLoader } from "@metaobjectsdev/metadata";
import { FileSource } from "@metaobjectsdev/metadata/core";
import { ObjectManager } from "@metaobjectsdev/runtime-ts";
import { kyselyDriver } from "@metaobjectsdev/runtime-ts/drivers";

const { root } = await new MetaDataLoader().load([
  new FileSource("metaobjects/meta.blog.json"),
]);

const om = new ObjectManager({
  metadata: root,
  driver: kyselyDriver({ db: kyselyInstance, dialect: "postgres" }),
});

const post  = await om.create("Post", { title: "Hello", authorId: 1 });
const found = await om.findById("Post", post.id, { include: ["author"] });
const list  = await om.findMany("Post", { authorId: 1 }, { limit: 10 });
await om.update("Post", post.id, { title: "Updated" });
await om.delete("Post", post.id);

const result = om.validate("Post", { title: "x" });      // pure, no DB hit
if (!result.ok) console.log(result.errors);

await om.transaction(async (tx) => { /* ... */ });
```

### Drivers

- `kyselyDriver({ db, dialect })` — real DBs (SQLite/libsql/Turso, Postgres via
  `pg` / Neon). You provide the Kysely instance.
- `inMemoryDriver({ seed?, pkFields? })` — Map-backed; unit tests, prototyping, MCP
  sandboxing.

`findMany` filters take a Mongo-style object: `{ field: value }` (eq),
`{ field: null }` (IS NULL), `{ field: [a, b] }` (IN), or explicit operators
`{ field: { $gte, $like, $in, ... } }`.

> Driver note: generated CRUD uses Kysely's `.returning()`. Works on libsql/Turso,
> `node-postgres`, `@neondatabase/serverless`; NOT on `better-sqlite3` / `bun:sqlite`
> (no native RETURNING) — use a custom driver or `inMemoryDriver` there.

### Physical names: the column object first, `<Entity>Names` where there is none

The generated query helpers and `ObjectManager` never make you spell a table or column.
Where you drop below them, bind to the Drizzle column object (`programs.createdAt` —
checked against the schema at compile time), never a string. What Drizzle does not
reach — a `sql` template fragment, a string-keyed Kysely identifier, a migration script,
a log line — takes the generated `<Entity>.names.ts` (opt-in: list `namesFile()` in
`generators`):

```ts
import { sql } from "drizzle-orm";
import { ProgramNames } from "./generated/Program.names.js";

sql`SELECT ${sql.identifier(ProgramNames.fields.createdAt.column)}
    FROM ${sql.identifier(ProgramNames.sources.primary.table)}`
```

A literal is a second spelling of a fact the metadata owns: `@column` is free-form, and a
rename in metadata moves the constant, not the string.

**`excluded.<column>` has no handle.** In an `ON CONFLICT … DO UPDATE SET`, Drizzle maps the
`set` keys (they are FIELD names) but the value on the right is raw SQL, and `excluded` is a
pseudo-table Postgres binds to the row the INSERT proposed — there is no column object for it.
That is the one place a physical name is unavoidable in otherwise-typed Drizzle code, so it is
where the constant earns the most:

```ts
const excluded = (column: string) => sql`excluded.${sql.identifier(column)}`;
// …
.onConflictDoUpdate({ target: programs.slug, set: {
  title: excluded(ProgramNames.fields.title.column),
} })
```

The existing row, by contrast, IS reachable: Postgres exposes it under the table's own name
inside `ON CONFLICT`, and a Drizzle column object renders as exactly that qualified name — so
`${programs.updatedBy}` is `"program"."updated_by"` with nothing spelled by hand.

### Getting the name INTO a query is a per-driver question

The artifact hands you a string. Every driver has its own way to place a string in identifier
position, and they are not interchangeable — a value placeholder there is a syntax error, and a
bare interpolation is an injection hole the moment the name stops being a constant. **Find your
driver's identifier form once, wrap it in a one-line local helper, and use the helper
everywhere**; that is the whole integration, and it is the same shape whether you are on Drizzle,
Kysely, `postgres.js`, `node-postgres`, `mysql2`, or a query builder this page has never heard of.

Two properties decide whether a form is the right one:

- **It escapes.** A physical name is free-form (`@column` takes whatever you declare), so the
  helper must quote and escape rather than concatenate. Most drivers ship this; `pg` exposes it as
  `Client.prototype.escapeIdentifier`, `mysql2` as `escapeId`.
- **It means the same thing in every clause.** This is the one that bites, because a form can work
  in `SELECT` and fail in `INSERT`. Test your helper in `SELECT`, `FROM`, `WHERE`, `INSERT INTO`,
  a column list, `UPDATE … SET` and inside a transaction before you commit to it — against a real
  engine, not a snapshot.

`postgres.js` is the worked example of the second property going wrong, and it is worth reading
even if you are on another driver, because the failure is silent until it is a syntax error in
production. Its `sql(name)` builder is **not** an identifier: it dispatches on the SQL text BEFORE
the interpolation. In `INSERT INTO ${sql("audit_entry")} (…)` it matches the library's
insert-builder, which reads the value as a row object and emits a column list, and the statement
dies with `syntax error at or near "("`. `sql([name])` survives that one and is the same trapdoor
a clause away. The form that is inert in every clause is a quoted identifier through `unsafe`:

```ts
const ident = (name: string) => sql.unsafe(`"${name.replace(/"/g, '""')}"`);

await sql`SELECT ${ident(ProgramNames.fields.createdAt.column)}
            FROM ${ident(ProgramNames.sources.primary.table)}`;
```

`unsafe` names the one thing the caller must guarantee — that the string is a name you authored,
never user input — and a generated constant is exactly that. Built once on the pooled client, the
fragment carries no per-query state, so it can be shared across a module and composed inside a
`sql.begin()` transaction.

A module that touches one table usually wants the whole artifact turned into helpers at once
rather than a call per site — derive them from the artifact so the module names the ENTITY and
never restates its own field list:

```ts
const P = {
  table: ident(ProgramNames.sources.primary.table),
  col: Object.fromEntries(
    Object.entries(ProgramNames.fields).map(([f, d]) => [f, ident(d.column)]),
  ),
};
```

## Enum members and guarded status writes

`entityFile()` exports each enum as `<Entity><Field>Enum`. Use its members, never the string. A
declared transition goes through the generated service; where there is none, the write names the
state it moves from:

```ts
import { and, eq } from "drizzle-orm";
import { orders, OrderStatusEnum } from "./generated/Order";

const moved = await db.update(orders)
  .set({ status: OrderStatusEnum.enum.PAID })
  .where(and(eq(orders.id, id), eq(orders.status, OrderStatusEnum.enum.PENDING)))
  .returning();
if (moved.length === 0) { /* it was not PENDING: refuse or skip, never ignore */ }
```

On the `ObjectManager`, `guardedUpdate` is the same write. It returns the row, or `null` when the
row was not in a `from` state, and throws for a state the enum does not declare:

```ts
const row = await om.guardedUpdate("Order", id, {
  field: "status", from: [OrderStatusEnum.enum.PENDING], to: OrderStatusEnum.enum.PAID,
});
```

The generated `update<Entity>(db, id, patch)` and `om.update` are by primary key, so they are not
guards. An enum marked `@provided` exports its type only; take the members from the module that
provides it.

## Return-type contract

The runtime returns **native in-process types**, never wire strings — temporal
fields as native dates, jsonb as native objects. The one documented TS outlier:
`field.decimal` comes back as a **`string`** (JS has no native exact decimal),
preserving precision. Wire canonicalization (currency → integer minor units,
temporals → ISO-8601, UUID → canonical hex) is applied only at the HTTP
serialization boundary, never inside the query path.

## Serving the REST contract

`routesFile()` (Fastify) or `routesFileHono()` (Hono/Workers/edge) emits CRUD
routes on the cross-port contract. Mount them with the `db` injected:

```ts
import { registerAuthorRoutes } from "./generated/Author.routes";
registerAuthorRoutes(app, { db });   // GET/POST/PATCH/PUT/DELETE under apiPrefix
```

To register every entity at once, pass `registerAll: true` to the generator
(`routesFile({ registerAll: true })` / `routesFileHono({ registerAll: true })`). It also
emits `routes.index.ts` (`routes.index.hono.ts` for Hono) at the target root with one
`registerAllRoutes(...)`, so a new entity needs no edit to the host file. It is off by
default.

The routes call `parseFilterParams` (from `@metaobjectsdev/runtime-ts/drizzle-fastify`)
to validate `?filter[..][..]=..&sort=..&limit=&offset=` against the generated
`<Entity>FilterAllowlist` / `<Entity>SortAllowlist`, returning HTTP 400 on an
unknown field or disallowed operator.

### Granular routes — narrow stock CRUD with `expose` (don't read `node_modules`)

When the API does not need every stock CRUD verb, you never need to reverse-engineer the
runtime package. `@metaobjectsdev/runtime-ts/drizzle-fastify` exports the mount helpers the
generated routes are built from — call them directly when composing mounts:

```ts
import {
  mountCrudRoutes, mountGetRoute, mountListRoute, mountReadOnlyCrudRoutes,
} from "@metaobjectsdev/runtime-ts/drizzle-fastify";
import { RecipeInsertSchema, RecipeUpdateSchema } from "./generated/Recipe.js";

// all five verbs:
mountCrudRoutes({ fastify: app, path: "/recipes", db, table: recipes,
  insertSchema: RecipeInsertSchema, updateSchema: RecipeUpdateSchema });

mountCrudRoutes({ ...opts, expose: ["list", "get"] }); // only some verbs
mountReadOnlyCrudRoutes({ ...opts });                  // list + get only
mountGetRoute({ ...opts });                            // a single verb
```

`CrudRoutesOptions` = `{ fastify, path, db, table, insertSchema, updateSchema }`
plus `expose?` (limit verbs), `routeOptions?` (Fastify hooks — e.g.
`{ preHandler: requireAuthHook }` for auth), and `updateMethod?` (`"patch"` or
`"put"` restricts update to that one verb; absent mounts both, as the cross-port
contract requires). For custom API actions, reads or computed views, declare an
`operation.command` or `operation.query` (served by `service` + `service-routes` /
`service-routes-hono`) or an `object.projection` — calling the generated query helpers
inside the operation body. A handler that is not an API (an HTML page, SSE) may be
hand-written, and asks the same policy.

Narrowing at the GENERATOR is the same axis without manual mounts:
`routesFile({ expose: ["list", "get"] })` (`routesFileHono` likewise) — per-entity via
a function, `undefined` meaning all five. A `filter` cannot express it: filter decides
whether the file emits at all.

### Guarding generated routes and declaring access rules

New projects start with `"api": { "guard": "required" }` in `.metaobjects/config.json`
(`meta init` writes it; `meta verify` emits `WARN_ROUTES_UNGUARDED` when a routes or
service-routes generator is wired without it). Under `api.guard: required`:

- **Every generated CRUD verb asks your policy** for `<package>.<Entity>.<verb>` (`list`,
  `get`, `create`, `update` for both `PATCH` and `PUT`, `delete`), passing only the
  permission name and the actor (never a row). M:N traversals ask the target entity's
  `list`; projections and reports ask their own `list`/`get` while write verbs stay `405`
  before any permission check; TPH subtypes ask under their concrete entity name.
- **No actor answers `401 {"error": "unauthenticated"}`**, and a refused actor answers
  `403 {"error": "forbidden"}`, across derived CRUD, transition commands and declared
  operations (`@public` operations skip the policy).
- **The mount requires `policy` and `getActor` at compile time.** Leaving either out fails
  to type-check:

```ts
// Flat Fastify routes (`routesFile`)
await app.register(recipeRoutes, { policy, getActor });

// Flat Hono routes (`routesFileHono`)
registerRecipeRoutes(app, { db, policy, getActor });

// Service layer (`serviceFile` + `serviceRoutesFile` / `serviceRoutesHonoFile`)
const service = createRecipesService({ db, policy });
await app.register(recipesServiceRoutes, { service, getActor });
```

Each generated route file exports `<Entity>Permission` (and each service index exports
`<Pkg>Permission`) listing every permission string its routes ask about.

When `api.guard` is `"open"` or absent, stock CRUD mounts five open endpoints. Guard the
mount with the framework's own hook — no edit to the generated file is needed:

```ts
// Fastify — hooks are encapsulated per plugin scope and inherited by child scopes, so
// this reaches through the generated handler's own register(..., { prefix }). Routes
// registered outside the scope stay open.
app.register(async (s) => {
  s.addHook("preHandler", requireAuth);
  await recipeRoutes(s);   // Fastify spells it `recipeRoutes`; Hono, `registerRecipeRoutes`
});

// Hono — the trailing wildcard matches the collection path itself, so one middleware
// covers list, get and every write.
app.use(`${Recipe.$path}/*`, requireAuth);
registerRecipeRoutes(app, { db });
```

**For any rule beyond "is the caller signed in", declare it.** A named action or read is
an `operation.command` or `operation.query` under an `api.operational` with `@permission`,
served by `service` and `service-routes` (or `service-routes-hono`). The generated shell
validates the input, calls your `Policy.allows` for `@permission` (answering 403 on
refusal), and then runs your body. Never type a permission check into a handler.

**For owner-scoped rows**, mount no derived CRUD for the entity. `expose` does not help:
`list` and `get` are the verbs that return other users' rows. The shape that works today:

- Declare an `operation.query` or `operation.command` with `@permission`, and give its
  `@outputRef` an `object.value` (`NoteItem`), not the entity.
- Filter the entity out of BOTH service generators: `serviceFile({ filter: (o) => o.name !== "Note" })`
  and `serviceRoutesFile` (or `serviceRoutesFileHono`) with the same `filter`. Give `routesFile` /
  `routesFileHono` that `filter` too if listed. Mounting both route sets for one entity fails
  with `FST_ERR_DUPLICATED_ROUTE`.
- Leave `@objectRef` unset, and do not let an input field `extends` `Note.id`. Either one, like
  an entity `@outputRef`, ties the operation to `Note`, and the filter then drops it.
- The body reads `ctx.actor` to filter or enforce ownership, and selects only the value
  object's fields, because the transport sends what the body returns.

Derived CRUD checks the coarse `<package>.<Entity>.<verb>` permission under
`api.guard: required` (not row ownership), so the filter is what keeps the owned rows
unreachable. Credential fields marked `view.password` are already excluded
from generated reads and writes. A non-API response (an HTML page, SSE) may be hand-written,
and asks the same policy.
