# TypeScript port

The reference implementation. Published to npm at `1.4.1` as 13
`@metaobjectsdev/*` packages on the `latest` tag. Targets Node-compatible
runtimes: the generated code and the CLI run on stock Node (via `tsx` or after a `tsc`
build), and Bun is simply the fastest dev workflow in this repo.

> The Node `meta` CLI also carries the reference migration helper and the live-database check for the other ports, so a Java, Kotlin, C#, Python or Rust team that takes them runs `npx meta migrate` and `npx meta verify --db` too; a native migration tool is equally good. Where the TypeScript output behaves differently from theirs (list defaults, error bodies, filter extensions) is listed in [What differs by language](../features/language-differences.md).

## Quick start

Go from an empty folder to a running, guarded Fastify app backed by Drizzle and SQLite, then watch `meta verify` catch a stale generated file. Requires Node 20+.

### 1. Create a folder, install, and initialize

```bash
mkdir my-blog && cd my-blog
npm init -y
npm install --save-dev @metaobjectsdev/cli @metaobjectsdev/codegen-ts typescript tsx
npm install @metaobjectsdev/metadata @metaobjectsdev/runtime-ts drizzle-orm zod fastify @libsql/client
npx meta init
```

`npx meta init` sets `"type": "module"` in `package.json` and writes `metaobjects.config.ts`, `metaobjects/`, and `.metaobjects/config.json` with `api.guard: "required"` so generated routes stay protected by default.

### 2. Declare the model

Create `metaobjects/meta.blog.yaml`:

```yaml
# metaobjects/meta.blog.yaml
metadata:
  package: acme::blog
  children:
    - object.entity:
        name: Author
        children:
          - source.rdb:
              table: authors
          - field.long:
              name: id
          - field.string:
              name: name
              required: true
              maxLength: 200
              filterable: true
          - field.string:
              name: bio
              maxLength: 2000
          - identity.primary:
              fields: id
              generation: increment
```

### 3. Configure the generators and generate

Replace `metaobjects.config.ts`:

```ts
// metaobjects.config.ts
import { defineConfig } from "@metaobjectsdev/cli";
import { entityFile, routesFile } from "@metaobjectsdev/codegen-ts/generators";

export default defineConfig({
  outDir: "src/generated",
  dialect: "sqlite",
  outputLayout: "package",
  extStyle: "js",
  apiPrefix: "/api",
  dbImport: "../db",
  generators: [entityFile(), routesFile()],
});
```

Run codegen:

```bash
npx meta gen
```

### 4. Wire the database, create the table, and start the server

Create `src/db.ts`:

```ts
// src/db.ts
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";

export const db = drizzle(createClient({ url: "file:dev.sqlite" }));
```

Create the SQLite table and TypeScript config:

```bash
npx meta migrate --from-db --db file:dev.sqlite --dialect sqlite --slug init --apply
npx tsc --init
```

Create `src/server.ts`. It mounts the generated guarded `authorRoutes` with a small test sign-in reading an `x-user` header: `admin` can read and write, `reader` can list authors only, and requests without `x-user` get `401`.

```ts
// src/server.ts
import Fastify, { type FastifyRequest } from "fastify";
import { authorRoutes, type AuthorPermission } from "./generated/acme/blog/Author.routes.js";

type Actor = { id: string };
const app = Fastify();
await app.register(authorRoutes, {
  getActor: (req: FastifyRequest): Actor | undefined => {
    const user = req.headers["x-user"];
    return typeof user === "string" ? { id: user } : undefined;
  },
  policy: {
    allows: (perm: AuthorPermission, actor: Actor | undefined) =>
      actor?.id === "admin" || (actor?.id === "reader" && perm === "acme::blog.Author.list"),
  },
});

await app.listen({ host: "127.0.0.1", port: 3000 });
```

Typecheck and start the server:

```bash
npx tsc --noEmit
npx tsx src/server.ts
```

### 5. Save a record and read it back over HTTP

In another terminal, call the API without a sign-in header (expect `401`):

```bash
curl -i -X POST -H 'content-type: application/json' \
  -d '{"name":"Ada Lovelace","bio":"First programmer"}' \
  http://127.0.0.1:3000/api/authors
```

Save as `admin` (expect `201`):

```bash
curl -i -X POST -H 'x-user: admin' -H 'content-type: application/json' \
  -d '{"name":"Ada Lovelace","bio":"First programmer"}' \
  http://127.0.0.1:3000/api/authors
```

Read the list as `reader` with a filter (expect `200`):

```bash
curl -g -H 'x-user: reader' \
  'http://127.0.0.1:3000/api/authors?filter[name][eq]=Ada%20Lovelace'
```

Read one record as `reader` (expect `403`), then as `admin` (expect `200`):

```bash
curl -i -H 'x-user: reader' http://127.0.0.1:3000/api/authors/1
curl -H 'x-user: admin' http://127.0.0.1:3000/api/authors/1
```

### 6. Change a field and catch the stale code

Add a `website` field to `metaobjects/meta.blog.yaml`:

```yaml
# metaobjects/meta.blog.yaml
metadata:
  package: acme::blog
  children:
    - object.entity:
        name: Author
        children:
          - source.rdb:
              table: authors
          - field.long:
              name: id
          - field.string:
              name: name
              required: true
              maxLength: 200
              filterable: true
          - field.string:
              name: bio
              maxLength: 2000
          - field.string:
              name: website
              maxLength: 500
          - identity.primary:
              fields: id
              generation: increment
```

Run `npx meta verify --codegen` to see the drift check fail on the stale generated files (exits `1`):

```bash
npx meta verify --codegen
```

Regenerate the stale files, apply the migration, and verify both code and database (exits `0`, back in sync):

```bash
npx meta gen
npx meta migrate --from-db --db file:dev.sqlite --dialect sqlite --slug add-website --apply
npx meta verify --codegen && npx meta verify --db file:dev.sqlite
```

## Regeneration and hand edits

Change the model and run `meta gen`; do not edit a generated file. `meta verify --codegen` fails
on a hand edit when `verify.handEdits` is `"fail"`, which `meta init` writes, and always in a
`*.names.ts` file. `npx meta agent-docs --end-of-turn-check on` has Claude Code run that check
each time it finishes ([End-of-turn check](../features/end-of-turn-check.md)).

`meta gen` does not destroy an edit it finds. Three-way merge is a TypeScript feature: on the machine that generated a file, `meta gen`
merges your edits into regenerated output. On a fresh clone or in CI the snapshot bodies are
not present, so it rebuilds the last output from the metadata at HEAD and merges against that.
An edited file is refused by name when the generators or config changed since HEAD, or when the
rebuilt output does not match the committed hash (commit `.metaobjects/.gen-state/.hashes/`). The other ports do not merge at all.

## Keep your ORM (Prisma, TypeORM, Drizzle you already have)

Adopting the TypeScript port does not mean replacing your data layer. The `entity`
generator (`entityFile()`) writes a Drizzle table binding only for a target that has server
runtime bindings, which is the default. Point it at a **contract-only target**
(`runtime: false`) and it writes Zod schemas and inferred TypeScript types, with no
`drizzle-orm` and no `@metaobjectsdev/runtime-ts` import, for entities, value objects and
projections alike. Your ORM's models stay hand-written beside them, except Prisma's (below).

```ts
export default defineConfig({
  outDir: "src/generated",
  dialect: "postgres",
  targets: { contract: { outDir: "src/contract", runtime: false } },
  generators: [entityFile({ target: "contract" })],   // Zod + types only
});
```

**Prisma.** Set `orm: "prisma"`, and the model also writes your `schema.prisma`, so each field
is declared once. Every target defaults to `runtime: false`, the generators that write Drizzle
code (`queries`, `routes`, `routes-hono`, `callable`) are refused, and `prismaSchemaFile()`
writes the schema for Postgres, MySQL or SQLite, plus a `schema.checks.sql` holding the CHECK
constraints a Prisma schema cannot declare. Prisma creates the tables. `meta verify --codegen`
fails on a hand-edited or stale schema, and `meta verify --db` fails when the database Prisma
pushed differs from the model. What a Prisma schema cannot express (a view, an expression or
partial index, a CHECK on SQLite) is refused with an `ERR_PRISMA_*` code, not dropped. See
[the Prisma recipe](../recipes/prisma.md).

```ts
export default defineConfig({
  orm: "prisma",
  dialect: "postgres",
  outDir: "src/generated",
  targets: { prisma: { outDir: "prisma" } },
  generators: ["entity", prismaSchemaFile({ target: "prisma" })],
});
```

**Ship a package with no added dependency (preview).** `nodeSqliteQueriesFile()` (SQLite only)
writes query functions as plain SQL over Node's built-in `node:sqlite`. They have the names
`queriesFile()` gives them, and the lists do more: they also filter, sort and cap the page, where
`queriesFile()`'s take only `limit` and `offset`. Each
`<Entity>.sqlite.ts` declares its own types and imports only `node:sqlite`'s `DatabaseSync` type
and the generated `node-sqlite-support.ts` beside it, so MetaObjects stays a development
dependency. `schemaModuleFile()` (SQLite only) writes `schema-module.ts`, the DDL `meta schema --dialect sqlite`
prints, so the package can create its own tables. Both need Node 22.13 or later when they run.

```ts
export default defineConfig({
  outDir: "src/generated",
  dialect: "sqlite",
  generators: [nodeSqliteQueriesFile(), schemaModuleFile()],
});
```

```ts
import { DatabaseSync } from "node:sqlite";
import { listPosts } from "./generated/Post.sqlite.js";
import { SCHEMA_SQL } from "./generated/schema-module.js";

const db = new DatabaseSync(":memory:");
db.exec(SCHEMA_SQL);
const posts = listPosts(db, { title: { like: "sqlite%" }, sort: "createdAt:desc", limit: 20 });
```

`SCHEMA_SQL` only creates, so run it once, on an empty database; `meta migrate` changes one that
exists. Its options are `package`, `file` and `prefix`. SQLite is the only dialect it supports so far.

Each `identity.secondary` without a `@where` or an `@expr`, and each non-derived field marked
`@unique: true`, also gives a `find<Entity>By<Key>` that returns the one row or null:
`findUserByEmail(db, "a@example.com")`, or `findSeatByRowAndNumber(db, 4, 12)` for a key of two fields.
On writable non-append-only entities, each such key also gives an `upsert<Entity>By<Key>(db, data)`
built on SQLite `ON CONFLICT` over those exact fields; `@autoSet: onCreate` timestamps are stamped
only on insert and `@autoSet: onUpdate` timestamps only on update (unless the column is `NOT NULL`).
A key with a `@where` or an `@expr` gets neither a finder nor an upsert, because its fields alone do
not name one row. Two declarations naming the same column emit one pair, and if a generated name
would clash with an existing function in the module, the new function is left out.

Every list also has a companion `count<Plural>(db, opts?)` that takes the same filter (ignoring
`limit`, `offset` and `sort`) and returns the matching row count as a number, under the same subtype
scope as its list. On an entity with a generated primary key (`increment` or `uuid`), normal
`create<Entity>` keeps refusing a caller-supplied id; a separate `import<Entity>(db, data)` accepts
an optional id (and any `@autoSet` timestamps) to keep on insert while optional fields still accept
`null`. Passing `onBadRow: (key, error) => ...` on a list or reverse foreign-key finder call skips
rows that fail to decode and reports each row's primary key and error to the callback; throwing stays
the default.

**Mark the fields a list may filter and sort by.** `@filterable: true` on a field opens it to filters,
and to sorting unless it says `@sortable: false`; `@sortable: true` opens sorting alone. A field with
neither is refused, in the list functions as in the routes. A mark opens the field on the web API only
if the project also generates routes for that entity. Index the fields you mark (`index.lookup`), or
the query reads the whole table. Every list of rows that have a primary key, reverse foreign-key
finders included, ends its `ORDER BY` with that key, even when no sort is given, so row order is
repeatable and paging neither repeats nor skips a row. A report, keyless projection or keyless entity
has no such key, so pass a sort that names every row before you page through it.

Pass `nodeSqliteQueriesFile({ allFields: true })` (off by default) to let server-side lists and counts
filter and sort on every stored non-secret field without opening them on the web API, and to lift the
upper `limit` ceiling. Secret fields (`@secret: true` or `view.password`) stay refused, JSON/array
columns take `isNull` only, and generated HTTP routes keep their own allowlists unchanged.

The list functions apply the generated routes' rules (unless `allFields: true` lifts the field and
limit caps): an unknown filter field or operator, an unsortable field, or a `limit` above the page
ceiling throws before any SQL runs. A `field.decimal` is a string and a `field.long` outside
JavaScript's safe integers throws. The functions check column types and required values; they do not
run the Zod schemas' format and length checks. A field named `limit`, `offset`, `sort` or `onBadRow`
is filtered inside `and` or `or`, since beside them the name is the list option:
`{ and: [{ sort: 3 }], sort: "sort:desc" }`.

Both generators are **preview**: their names, options and output may change in a minor release.

Already on drizzle-kit and want to keep its migrations? Re-export the generated tables from your own
schema file: [drizzle-kit migrations](../recipes/drizzle-kit-migrations.md).

Moving existing Drizzle tables or Zod schemas into the model? [Adopting existing
models](../features/adopting-existing-models.md) generates beside them and proves the types match
before you switch a call site.

A model of only value objects and sourceless projections needs no `dialect`. A sourceless
object generates its type and nothing else: no table, no migration, no routes. A sourceless entity
with a primary identity also gets its contract module, and the API client calls it when an operation
targets it. See
[Own your codegen](../features/own-your-codegen.md) for ejecting a generator, and the
[fit assessment](https://metaobjects.dev/assess.md) for deciding which pieces to adopt.
[A small app with no database](../recipes/small-app-file-store.md) shows the whole of it
working: a file a shell script writes, a server, a browser page and a command, all on one
declared model.

## Install

The README's quick-start — `npm i @metaobjectsdev/cli` — installs just the CLI,
which is enough to run `meta init` and `meta gen`. For a **runnable app**, install
the runtime packages too (the generated code imports `@metaobjectsdev/metadata`
and `@metaobjectsdev/runtime-ts` directly, so declare them — don't rely on them
being hoisted transitively, which breaks under pnpm's strict `node_modules`):

```bash
npm install --save-dev @metaobjectsdev/cli @metaobjectsdev/codegen-ts
npm install            @metaobjectsdev/metadata @metaobjectsdev/runtime-ts
```

For React + TanStack codegen / runtime, add:

```bash
npm install --save-dev @metaobjectsdev/codegen-ts-react @metaobjectsdev/codegen-ts-tanstack
npm install            @metaobjectsdev/react @metaobjectsdev/tanstack @metaobjectsdev/runtime-web
```

`@metaobjectsdev/codegen-ts` declares `drizzle-orm` and `zod` as **optional** peer
dependencies, so npm installs neither with it. Install them when the generators you
take write code that imports them; `meta gen --list --format json` gives each
generator's install set. The stock `entity`, `queries` and `routes` pair needs both:

```bash
npm install drizzle-orm zod
```

The default Fastify routes generator (`routesFile()`) additionally needs `fastify`
at runtime — it is an **optional** peer of `@metaobjectsdev/runtime-ts` (so it is
*not* auto-installed); add it explicitly, along with a database driver (`@libsql/client`
for SQLite, or `pg` for Postgres):

```bash
npm install fastify @libsql/client
```

Nothing above installs a TypeScript compiler or runner. If you intend to run `npx tsc`
or `npx tsx`, add them as dev dependencies:

```bash
npm install --save-dev typescript tsx
```

## Configure

Two config files, by design:

- **`metaobjects.config.ts`** — TypeScript, type-checked, generator wiring.
- **`.metaobjects/config.json`** — JSON, static project state, parseable by
  non-TS tooling.

`meta init` scaffolds both, the `metaobjects/` source directory, an EMPTY
`codegen/generators/` with `generators: []` (nothing is generated until you choose —
ADR-0034 Amendment 2), and the `.gitignore` entries for `.metaobjects/.gen-state/`.
Choose from the catalog with `meta gen --list --probe`, which reports how many files
each generator would emit for your model and prints the import line that runs it as
shipped. What to install and the config keys a generator reads are in the structured
catalog only: `meta gen --list --format json` carries `install.dev`, `install.runtime`
and `configKeys` on each row, and the text listing prints neither. Import the ones you
want from their package: nothing is copied, and an upgrade is how their fixes arrive. To change
what one emits, `meta eject <name>` copies its reference template into
`codegen/generators/` (ADR-0034 scaffold-and-own — yours to edit) and prints the local
import to swap in; `meta gen` then runs that copy, not the package's. The copy comes with
the code that writes the output: the template modules the generator calls land in
`codegen/templates/`, and what stays in the package is the engine (the generator base, the
model walks, the naming and type-mapping tables), which the copies import from
`@metaobjectsdev/codegen-ts/engine`. Every stock generator ejects this way except the
`template` primitive, which has no emit logic of its own, and `docs-site`, whose theme
`meta eject docs-site` copies instead
([what the copy holds](../features/own-your-codegen.md#what-the-copy-holds)).

A copy that never changed is a cost: it stays at the release it was copied from and misses
every later fix. `meta gen` prints one line naming the owned copies that are still
the shipped reference, unchanged, and `meta eject --undo` takes them back: with no names it
removes every such copy (and the template modules only it used), and with names it removes
those, refusing the whole call, and removing nothing, if a named copy differs (`--force`
removes it anyway). It never edits `metaobjects.config.ts`; it prints the import to swap
back to the package's. There is no `meta doctor`: `meta eject --list` is the report.
A copy you changed stays yours.

`meta gen` loads leniently, so an attribute the registry does not know (a typo such as
`@sensitve`) is a warning and the run goes on. The unquoted comma is the same gap from
the value side: `description: hello, world` in a one-line YAML record splits the value,
the trailing `world` becomes an attribute that cannot convert — `meta gen` names it
(`ERR_BAD_ATTR_VALUE`, with the file) and goes on, `meta verify` refuses the same file.
`meta gen --strict` makes either an error, as `meta verify` does: it exits 1 and writes
nothing.

Documentation is generated the same way, from the same list: there is no docs command
(ADR-0034 Amendment 9). `apiDocsFile()`, `requirementsFile()`,
`agentDocsFile()`, `metamodelDocsFile()` and `docsSiteFile()` write to the target named
`docs`, which the config must declare
([the documentation generators](../features/cli.md#the-documentation-generators--and-the-agent-pages)).
A 1.0 project that ran `meta docs` follows
[docs-are-generators.md, "TypeScript"](../features/migrations/docs-are-generators.md#typescript).

Drop metadata under `metaobjects/`, for example `metaobjects/meta.blog.yaml`:

```yaml
# metaobjects/meta.blog.yaml
metadata:
  package: acme::blog
  children:
    - object.entity:
        name: Author
        children:
          - source.rdb:
              table: authors
          - field.long:
              name: id
          - field.string:
              name: name
              required: true
              maxLength: 200
              filterable: true
          - field.string:
              name: bio
              maxLength: 2000
          - identity.primary:
              fields: id
              generation: increment
```

```ts
// metaobjects.config.ts
import { defineConfig } from "@metaobjectsdev/cli";
// Run as shipped. Eject one (`meta eject routes`) only to change what it emits.
import { entityFile, queriesFile, routesFile, barrel, docsSiteFile, apiDocsFile } from "@metaobjectsdev/codegen-ts/generators";

export default defineConfig({
  outDir: "src/generated",
  dialect: "sqlite",                   // "sqlite" | "postgres" | "mysql"  (Cloudflare D1: "sqlite")
  outputLayout: "package",             // "package" (meta init default) | "flat"
  extStyle: "js",                      // ".js"-extensioned imports — nodenext- AND bundler-safe ("none" to opt out)
  apiPrefix: "/api",
  dbImport: "../db",                   // the module routesFile() imports `db` from — yours to write
  targets: { docs: { outDir: "./docs/generated" } },  // where the docs generators write
  generators: [entityFile(), queriesFile(), routesFile(), barrel(), docsSiteFile(), apiDocsFile()],
  // providers: [yourProvider],        // optional — add custom metamodel subtypes/attrs
});
```

### Declarative template-codegen (Mustache)

Owning a generator is one of **two** authoring paths, and TypeScript has both. A
generator can be **programmatic** — a `codegen/generators/*.ts` file you ejected or wrote,
composing this package's `render*` functions — or **declarative**: a Mustache template
plus a scope, with no generator code at all.

Reach for a template when the output *shape* is what you are iterating on, or when you
want the same output across languages; reach for a programmatic generator when the logic
is gnarly or the run is hot. Tradeoff table:
[`codegen-concepts.md` §3](../features/codegen-concepts.md).

There is **no `--template-spec` flag on `meta gen`** — deliberately.
`metaobjects.config.ts` already takes generator *values*, so a template generator is
declared there like any other, which is also what keeps it visible to
`meta verify --codegen` (that gate re-runs the config's generator list, so a generator
declared anywhere else would have its output reported as drift):

```ts
// metaobjects.config.ts
import { defineConfig } from "@metaobjectsdev/cli";
import { templateGenerator } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";

export default defineConfig({
  outDir: "src/generated",
  generators: [
    entityFile(),
    templateGenerator({
      name: "entity-service",              // kebab-case; surfaces in diagnostics
      template: "service/entity-service",  // → templates/service/entity-service.mustache
      scope: "perEntity",                  // "perEntity" | "perPackage" | "perModel" | "perNode" | "perRequirement"
      outputPattern: "{package}/{Name}Service.ts",
      // format: "text",                   // optional escaper; defaults to "text"
      // target: "api",                    // optional named output target
    }),
  ],
});
```

Templates resolve through the project's `templates/` directory first, then the framework
defaults — so `template: "service/entity-service"` reads
`<projectRoot>/templates/service/entity-service.mustache`. The `outputPattern`
placeholders are `{name}`, `{Name}` and `{package}` (whose `::` segments become nested
directories), and `{path}` for the docs-view scopes `perNode` and `perRequirement`
([templates over the docs view](../features/codegen-concepts.md#templates-over-the-docs-view-typescript));
an unknown placeholder throws. Abstract objects are excluded from every
scope that reads the per-entity dictionary; the docs-view scopes include them.

`scope` and `walk` are mutually exclusive — supply exactly one. Take a `scope` when one
of the three walks fits; supply your own `walk` when it does not.

**Reusing a spec authored for another port.** C# and Python declare the same generators
as a JSON **template-spec** file, because their generator registries are closed and a
flag is the only seam they have. That spec is portable — parse it and spread the result
into `generators`:

```ts
import { readFileSync } from "node:fs";
import { parseTemplateSpec, templateSpecToGenerators } from "@metaobjectsdev/codegen-ts";

const spec = parseTemplateSpec(JSON.parse(readFileSync("./template-spec.json", "utf8")));

export default defineConfig({
  generators: [entityFile(), ...templateSpecToGenerators(spec)],
});
```

`parseTemplateSpec` validates the shape and throws on a bad `scope`, a missing required
string, or an unregistered `format`. Portability runs **one way**: TypeScript additionally
accepts a `target` field (named output targets), which the two CLI ports reject — so a
spec written here may not run there, while a spec written there always runs here. Keep
`target` out of any spec you intend to share.

The walks, the data dict and the pattern grammar are gated byte-identical across all five
ports by the shared `fixtures/template-codegen-conformance/` corpus — whose own TS runner
drives exactly the `parseTemplateSpec` → `templateSpecToGenerators` → `generators` path
shown above. The data dict your template receives is documented in
[`codegen-data-shapes.md`](../features/codegen-data-shapes.md).

### Custom providers (optional)

If your app needs a metamodel subtype the core doesn't ship (e.g.
`template.toolcall` for LLM tool-use envelopes), declare a
`MetaDataTypeProvider` and pass it through `defineConfig({ providers })`:

```ts
import type { MetaDataTypeProvider } from "@metaobjectsdev/metadata";
import { yourProvider } from "./codegen/your-provider";

export default defineConfig({
  // … other fields
  providers: [yourProvider],
});
```

Every `meta` command that loads metadata reads the list: `gen` (with the docs
generators and the docs site), `verify`, `migrate`, `fmt`, `types`, `export`,
`metadata-snapshot`, `deps`, `upgrade` and `prompt-snapshot`. A config that fails to load is reported
as its own error, never as an unknown subtype. If another port's tools load the
same metadata, that port needs its own copy of the provider. At the SDK level
the same list is accepted directly:

```ts
import { loadMemory } from "@metaobjectsdev/sdk";

const root = await loadMemory("./", { providers: [yourProvider] });
```

Default composition is `[...coreProviders, ...callerProviders]`. Pass
`{ replaceDefaults: true }` to skip the core bundle entirely (rare — usually
only useful in tests). `forgeTypesProvider` left the default set at the 1.0
cut: it is TypeScript-only vocabulary no other port registers, so pass it
explicitly if you want it. See
[`../features/extending-with-providers.md`](../features/extending-with-providers.md)
for the full contract and
[`../recipes/extending-metaobjects-with-providers.md`](../recipes/extending-metaobjects-with-providers.md)
for an end-to-end walkthrough.

Drop your metadata under `metaobjects/`:

```jsonc
// metaobjects/meta.blog.json
{ "metadata.root": {
    "package": "acme::blog",
    "children": [
      { "object.entity": {
        "name": "Author",
        "children": [
          { "source.rdb": { "@table": "authors" } },
          { "field.long":   { "name": "id" } },
          { "field.string": { "name": "name", "@required": true, "@maxLength": 200 } },
          { "field.string": { "name": "bio", "@maxLength": 2000 } },
          { "identity.primary": { "@fields": "id", "@generation": "increment" } }
        ]
      }}
    ]
}}
```

## Generate

Run codegen (generate, lay out, three-way merge, and write):

```bash
meta gen
```

Preview without writing, scope to named entities, or run only selected declared generators (such as docs):

```bash
meta gen --dry-run
meta gen Author Post
meta gen --generators docs,api-docs
```

Verify committed output (docs included) against a fresh regen, or verify a live database schema against metadata:

```bash
meta verify --codegen
meta verify --db <url>
```

`meta gen Author Post` names objects by their short name (without the package). Each
generator's `filter` option applies on top. A name that matches no object is refused with
exit 2 before anything is written, even beside names that match (`meta gen: names 'Ordr',
which matches no object in the metadata.`). Every port has the same selection: `--entities` in Python and C#,
`-Dmeta.entities` on the Maven plugin for Java and Kotlin.

### Schema — first migration on a brand-new database

`meta migrate` diffs your metadata against a **committed schema snapshot**,
not against the live database, so `--dialect` is always required (it is not
auto-detected for the offline diff path even when `--db` is present). On a
brand-new project there's no snapshot yet:

```bash
meta migrate --dialect sqlite --slug init
```

```text
meta: migrate: no schema snapshot at .../.schema.sqlite.json. For a new project
  run `meta migrate --from-db --db <url> --dialect sqlite --slug init --apply`
  to create your tables, or `meta migrate baseline --from-db --db <url>` to
  adopt an existing database.
```

The CLI points you at the right command (above). Avoid the `meta migrate
baseline` subcommand **without** `--from-db` on a database that doesn't exist
yet: an offline baseline derives the "existing" snapshot **from your metadata**,
recording your entities' target shape as already applied. No table is ever
created, and every subsequent `meta migrate` reports `no changes` (exit 0) — a
silent failure that only surfaces later, at the API layer, as `SQLITE_ERROR: no
such table`. (`meta migrate baseline` now refuses when it can see the target
`--db` is empty, but the safe path for a new project is simply:)

```bash
npx meta migrate --from-db --db file:dev.sqlite --dialect sqlite --slug init --apply
```

This diffs metadata against what's *actually* in `dev.sqlite` (nothing), emits
`CREATE TABLE "authors" (...)`, and applies it. Reserve `meta migrate baseline
--from-db --db <url>` for the other case — adopting metadata onto a database
that **already** has the schema (e.g. a pre-existing non-MetaObjects setup) —
where you want to record current state without emitting any DDL.

Once a real schema exists, everyday changes go through the incremental flow — diff against the committed snapshot to write `up.sql`/`down.sql`, add `--apply` to run it immediately, or pass `--dialect d1` for Cloudflare D1:

```bash
meta migrate --dialect sqlite --slug add-user-shipping
meta migrate --dialect sqlite --slug add-user-shipping --apply
meta migrate --dialect d1
```

### Typecheck the generated code

One prerequisite first, because the printed hint doesn't name it and a cold run
hits it (`npx tsc` without `typescript` installed hits npm's guard package `"This is not the tsc command you are looking for"` — nothing MetaObjects installs brings a compiler):

```bash
npm install --save-dev typescript
```

The `routesFile()` generator emits `import { db } from "../db.js"` — the module
named by `dbImport` in `metaobjects.config.ts`. MetaObjects does not scaffold that
module, because writing it means picking a driver: write `src/db.ts` first (the
"Use" section below shows a libsql one), or `npx tsc` reports `TS2307` on the
generated routes. The generated queries take `db` as a parameter and need nothing.

With that, `npx tsc` (the hint every `meta gen`/`meta migrate` prints)
works out of the box with a stock `tsc --init` tsconfig: the generated code emits
`.js`-extensioned relative imports (`import { Author } from "./Author.js"`),
which resolve correctly under **both** Node's native ESM resolution
(`"module": "nodenext"`, the `tsc --init` default) **and** bundler-style
resolution (`"moduleResolution": "bundler"`, Vite/esbuild/tsx). The one project
setting to check: `package.json` must have `"type": "module"` — MetaObjects
generates ESM only, no CommonJS. (The `.js` extension names the compiled output;
`tsc`/your bundler resolves it back to the `.ts` source — this is the standard
Node-ESM TypeScript convention.)

If you prefer un-extensioned imports (some legacy bundler setups), set
`extStyle: "none"` in `metaobjects.config.ts` and use `"moduleResolution":
"bundler"`.

### Reports

A concrete `object.report` whose read source is a `source.rdb` of `@kind: view` is served
like a keyless read-only projection. For a report `<R>` the generators you have wired write:

| Generator | File | Holds |
|---|---|---|
| `entityFile()` | `<R>.ts` | Drizzle view binding, Zod read schema, row type, descriptor, filter and sort allowlists |
| `queriesFile()` | `<R>.queries.ts` | `list<Plural>` only. No by-id query |
| `routesFile()` / `routesFileHono()` | `<R>.routes.ts` / `<R>.routes.hono.ts` | GET list; `POST` answers 405; no `/:id` route |
| `namesFile()` | `<R>.names.ts` | the short and full name, and the view and column names |
| `tanstackQuery()` | `<R>.hooks.ts`, `<R>.meta.ts` | the list hook (`use<plural of R>`, or `use<R>List` when the plural is the name; with the report's filter type) and its descriptor. No detail hook, no mutation |
| `barrel()` | `index.ts` | one export |

Every derived field with filter operators is filterable and sortable. A derived field that can
be null is `.nullable()` in the Zod read schema and `T | null` in the row type. A measure with
`@default`, and in a `@spine` report a key or `@required` column of the spine entity, can never
be null: no `.nullable()`, and the row type is `T`. A decimal column (an
`avg`, a ratio) is a `string` in the read schema and on the wire, on SQLite too: SQLite
computes it as a REAL, so on that dialect the generated route passes the decimal field names to
the mount as `decimalColumns` and the mount sends each as its string. The UI tier writes the
list hook and nothing else for a report (no grid, grid hook or form), and `agent/ui.md` lists
it: the hook generator gates on `servesClientHooks`, which is true for a served report, and
the grid generators on `servesClientTier`, which is false. An ejected hook generator keeps
the gate it was copied with and writes no report hook until you resync it with `meta eject`.
A report with no view
source generates only `<R>.names.ts`, with no view or column; an abstract one generates nothing. The contract is in
[reporting](../features/reporting.md#how-a-report-is-served).

### Report export

Wire `reportExport()` and a served report's list route also answers `?format=csv|json|xml`
(the contract is "Report export" in [api-contract](../features/api-contract.md)). The
wiring is the generator's presence: it declares `provides: { reportExport: true }`, the runner turns
that into `includeReportExport` for the routes generators, and only then does a report's routes
file import `<R>.export` and pass `export: <R>Export` to the mount. Without `reportExport()` the
routes are byte-identical to before and `?format=` is ignored like any unknown parameter.

| Generator | File | Holds |
|---|---|---|
| `reportExport()` | `<R>.export.ts` | the report's columns in derived-field order and the `<R>Export` spec: `maxRows`, CSV and XML writers |
| `reportExport()` | `report-export-writers.ts` | one per project: CSV quoting, CRLF, the formula-injection guard, XML escaping and the root/row writer |

Options: `maxRows` (default 100000; with `?format` set it replaces the route's `reportMaxRows`,
so `report_too_large` never answers an export), `xmlNulls` (`"empty"`, the default, or
`"nil"` for `xsi:nil="true"`) and `csvBom` (default `false`; the generated constant
`EXPORT_CSV_BOM`). TypeScript has no XML convention of its own, so the default is the empty
element, which is also what a CSV null cell is. The writers import nothing, and
`meta eject report-export` copies them to own. The mounts take the spec through the
`export` option of `mountReadOnlyCrudRoutes` (Fastify and Hono).

### Cube export

`cubeModel()` writes the reporting vocabulary as Cube data-model files, one
`model/cubes/<Cube>.yml` for each concrete, table-backed entity that declares dimensions,
measures or segments (plus the join-target and alias cubes its `@via` dimensions need), with a
rollup for each served report. It is a reference helper and opt-in: `meta eject cube-model`
copies it into `codegen/generators/cube-model.ts`, with the mapping (`buildCubeModel`) and the
YAML writer (`renderCubeYaml`) beside it in `codegen/templates/cube/`, and `meta verify --codegen`
drift-checks the files. Only TypeScript has an exporter; the files are language-neutral YAML. Point the
generator at the Cube project with a target, and pass `dialect` when the config's is not
`postgres` or `mysql`:

```ts
// metaobjects.config.ts
import { defineConfig } from "@metaobjectsdev/cli";
import { cubeModel } from "./codegen/generators/cube-model.js";

export default defineConfig({
  outDir: "src/generated",
  targets: { cube: { outDir: "cube" } },          // files land in cube/model/cubes/
  generators: [/* ... */ cubeModel({ target: "cube", dialect: "postgres" })],
});
```

The mapping, the refusals, the Cube query that reproduces a report and the `cube` lane that
checks the output against a real Cube are in [cube-export](../features/cube-export.md).

### Page size and undeclared body keys: the `api` block

`routesFile()` reads the `api` block of `.metaobjects/config.json` and hands it to the runtime
mounts (`mountCrudRoutes` in `@metaobjectsdev/runtime-ts/drizzle-fastify` and `/hono`):

```json
{ "api": { "pagination": { "defaultLimit": 50, "maxLimit": 1000 }, "unknownFields": "reject" } }
```

Under `api.guard: "required"` the same block also makes each generated route ask the project's policy
per verb: `routesFile()`, `routesFileHono()` and the service routes then require a `policy` and a
`getActor` option at compile time ([api-contract](../features/api-contract.md#guarded-crud-routes-apiguard-adr-0066-amendment-1)).

`api.pagination` becomes the mount's `pagination` option, and under `api.unknownFields: reject` the
generated mount passes the entity's declared field names as `knownFields`, checked before Zod runs; a
hand-written mount given no `knownFields` ignores an undeclared key. What each setting answers, and
the default with no block, are in [api-contract](../features/api-contract.md) ([page size](../features/api-contract.md#sort--pagination),
[unknown fields](../features/api-contract.md#unknown-request-fields-apiunknownfields)); the per-port defaults are in
[What differs by language](../features/language-differences.md).

`api.rowCheck: "on"` makes the generated service ask that policy again with the loaded row, so it can
allow one record and refuse another; `routesFile()` and `routesFileHono()` then refuse an object with
a route for one record ([row check](../features/api-contract.md#one-record-at-a-time-apirowcheck-adr-0073)).

### Keeping each tenant's rows apart

`tenancy` in the same file makes `serviceFile()` and `queriesFile()` carry the signed-in actor's
tenant in every read and write, and makes `routesFile()` and `routesFileHono()` refuse a tenant's
objects, because they issue queries of their own. See [tenant scoping](../features/tenancy.md).

### Rows that are only ever added

`@appendOnly: true` on an `object.entity` (inherited via `extends`, ADR-0074) marks objects whose
rows are never changed: every generator that writes data access leaves out their update, delete and
transitions, `routesFile()` and `routesFileHono()` refuse them by name unless the generator's `expose`
leaves out `update` and `delete`, the runtime `ObjectManager`
refuses update and delete, the database rights the Node tool writes omit `UPDATE`, `DELETE` and `TRUNCATE`, and
`meta verify --db` checks them. See [append-only objects](../features/audit.md#append-only-objects).

### Who changed what

`auditEvents()` (stable name `audit-events`, preview) writes the service's write hook that records
each change in the `audit` library's table, in the transaction of the change. It needs `entity` and
`service`. `AuditEntry` already carries `appendOnly: true` in the `audit` library. See
[audit history](../features/audit.md).

### Call timers: the `timers` block

Off by default. Adding `"timers": { "generate": true }` to `.metaobjects/config.json` emits call
timers into generated TypeScript routes (`routesFile()`, `routesFileHono()`), services
(`serviceFile()`), queries (`queriesFile()`) and the generated permission policy (`iamPolicyFile()`
`allows(...)`), at the shared mount, scope and query helpers they already call. Absent or `false` leaves generated code byte-identical. Nothing about timers is
metadata.

```json
{
  "timers": { "generate": true }
}
```

Timers live in `@metaobjectsdev/runtime-ts` (and the zero-dependency subpath
`@metaobjectsdev/runtime-ts/timers`). Each `(name, kind)` pair keeps one fixed-size record — calls,
failures, total, fastest, slowest and 100 logarithmic buckets for `p50Ms`, `p95Ms` and `p99Ms` —
capped at 10,000 distinct names per process with a single overflow row for any beyond the cap.
A failing or throwing call is counted and its error passes through unchanged. An error whose HTTP
status (`statusCode` or `status`) is under 500 is counted as a call, not a failure; a 5xx or
status-less error is a failure. Timer internals never cause a call to fail. Reading via
`getTimerSnapshot()` never resets counters.

`timed()` adds about 0.16 microseconds (158 ns) to a synchronous call and 0.21 microseconds
(213 ns) to an asynchronous one: the 5-round median overhead over an untimed baseline across
1,000,000 sync and 200,000 async JIT-warmed calls on Bun 1.4.5, Linux x64, AMD Ryzen 9 9950X.

Hand-written code can time any sync or async step in one line, whether `timers.generate` is on or
off:

```ts
import { timed } from "@metaobjectsdev/runtime-ts";

const quote = await timed("acme::shipping::Shipment", "priceCheck", () => priceOrder(order));
```

Pass the full name as a string so the row matches the generated rows, which use the
fully qualified entity name. Passing the entity constant records under its short name, so two
entities with the same short name share one row.

### Reading timings: the `timers` library

Opt into `"libraries": ["timers"]` in `.metaobjects/config.json` to add the `metaobjects::timers`
read surface (`TimerQuestion`, `TimerRow`, and `GET /timers` on `api.operational` `Timers` with
permission `timers.read`). It declares no tables and no new metadata words, loads in all six
ports, and is independent of `"timers": { "generate": true }` — it works with hand-written
`timed()` calls alone.

The runtime package answers this address, so `service`, `service-routes` and
`service-routes-hono` write no service or transport files for the library's operations.

Mount the TypeScript answering route with `mountTimersRoute` (`@metaobjectsdev/runtime-ts/fastify`)
or `mountTimersRouteHono` (`@metaobjectsdev/runtime-ts/hono`), passing the **name** of the
environment variable that holds a declared secret of the project (`credential.secret` or a
`@secret: true` field on `object.settings`):

```ts
import { mountTimersRoute } from "@metaobjectsdev/runtime-ts/fastify";

mountTimersRoute({ fastify: app, keyEnv: "TIMERS_KEY", prefix: "/api" });
```

When the variable named by `keyEnv` is unset or empty, the route is not registered at all, so the
address does not exist. When it is set, callers send `Authorization: Bearer <key>`; a missing or
wrong key is compared in constant time and answered through the framework's own 404 handler
(byte-for-byte identical to any unknown address), and no key is ever logged. `createTimersGuard`
exposes the same constant-time `timers.read` check for generated services or custom transports.
When keys are not in `process.env` (for example Cloudflare Workers), pass the bindings object as
`env` to `mountTimersRoute` / `mountTimersRouteHono` and `mountTimersPageRoute` /
`mountTimersPageRouteHono`; see the [call timers guide](../../agent-context/skills/metaobjects-codegen/references/call-timers.md) for what Cloudflare changes.

Five optional query filters narrow the answer — `includeZero` (default `false`), `slowerThanMs`
(95th percentile strictly above the threshold), `minCalls`, `changedSince` (ISO-8601 timestamp or
UTC `HH:MM`), and `top` (default `50`, ordered by share of total time descending). An unknown
filter or invalid value answers `400` (`invalid_filter_field` / `invalid_filter_value`). Reading
never resets counters. Compact text (`text/plain; charset=utf-8`) is the default; send
`Accept: application/json` for a `TimerRow[]` JSON array, or
`Accept: application/vnd.metaobjects.timers+json` for `{ "startedAt", "copyId", "rows": [...] }`
(UTC process start to the second, process copy id, and the same rows):

```
timers[20 of 1,230 with calls]{name,kind,calls,failed,p50ms,p95ms,share}:
  quillhaven::parcels::ShipmentView,list,11520,23,210,1900,41%
  quillhaven::parcels::Shipment,create,4310,4,88,240,18%
  quillhaven::rates::Rates,rateLookup,3720,260,410,1200,15%
since: 2026-12-27 12:04 (process start)   copy: 7c1e
more: top=50 · slowerThanMs=500 · changedSince=13:55
```

### Timings page

Mount a self-contained browser page beside the endpoint with `mountTimersPageRoute`
(`@metaobjectsdev/runtime-ts/fastify`) or `mountTimersPageRouteHono`
(`@metaobjectsdev/runtime-ts/hono`):

```ts
import { mountTimersRoute, mountTimersPageRoute } from "@metaobjectsdev/runtime-ts/fastify";

mountTimersRoute({ fastify: app, keyEnv: "TIMERS_KEY", prefix: "/api" });
mountTimersPageRoute({ fastify: app, keyEnv: "TIMERS_KEY", prefix: "/api" });
```

The page sits at `{prefix}/timers/page` and stays off unless you call its mount. When the
variable named by `keyEnv` is unset or empty, neither `/timers` nor `/timers/page` is registered.
Because a browser cannot send an `Authorization: Bearer` header on initial navigation, **the empty
page itself shows that the route exists**, while **the numbers need the key**: the HTML carries no
entity names, no numbers and no application title, only a key field. Once submitted, the key stays
in page memory only (never in the URL, cookies, browser storage or logs; query parameters are
ignored) and the page reads `GET {prefix}/timers` with the Bearer header, answering a wrong key
with "Not found" and nothing more.

Rows open sorted by share of time (computed from `totalMs` across all rows), can be sorted by any
column, filtered by name or kind, expanded to include zero-call rows, capped by row count and
re-read with Refresh without resetting any counter. Status colors follow fixed rules with a sign
and word beside each mark: red (`! Failing`) when more than 5% of calls fail, yellow (`▲ Slow` /
`▲ Failing` / `▲ Slow, failing`) when p95 exceeds 1 s or 1–5% fail, and grey (`○ No calls`) for
uncalled rows; everything else carries no color.

### Decimals and null members on the wire

What the generated routes write is the project setting `wire` in `.metaobjects/config.json`
([api-contract.md, "The wire setting"](../features/api-contract.md#the-wire-setting)). With no
setting, a decimal is the string the database driver returns, which keeps its scale (`"12.50"`
on Postgres and MySQL). SQLite and D1 return a number, which is written at 15 significant digits
(`0.1 + 0.2` is `"0.3"`). A value object is written as stored: a member stored as `null` is
`null`, and a member the stored value lacks is absent. `"wire": { "decimals": "string" }` writes
the canonical string of ADR-0019 Amendment 1 (`"12.5"`, zero `"0"`). `"nullMembers": "emit"`
writes every declared member, `null` when unset, and `"omit"` leaves a null member out. Both
reach arrays and maps of value objects, and nested ones. A top-level null field is always `null`.

Input is the same in every mode. It may be a string or a number, is read exactly, and is
`400 validation` when it has more fraction digits than `@scale` or more integer digits than
`@precision - @scale` (no `@scale` beside `@precision` means 0). A filter operand compares
exactly; a bad one is `400 invalid_filter_value`. On SQLite a decimal is read at 15 significant
digits. Every port runs the shared vectors in `fixtures/decimal-wire/`.

A generated model module's write schema carries a local `decimalWrite` function, so generated
code imports nothing from MetaObjects. A generated route passes its mount `decimalColumns`, plus
`decimalWire: "string"` and `nullMembers` with the value-object shapes when the setting asks for
them; the route mounts in `@metaobjectsdev/runtime-ts` write the response and read filter
operands by those options. `meta migrate` warns for a decimal declared with `@precision` above 15
on SQLite or D1. `meta verify --codegen` names the `wire` block that reproduces committed output
generated under another setting.

### `@provided` enums and value objects (`providedEnumModule`)

A package-level abstract `field.enum` or concrete `object.value` marked `@provided: true` is your
own type: MetaObjects emits no file, class, or schema for it, and every generated reference
(entity fields, arrays, maps, nested value objects, projections, prompt payloads and responses,
plain contracts, and forms) imports the outside type under its declared short name. Configure
where it lives with `providedEnumModule` in `metaobjects.config.ts` — either one module specifier
for every `@provided` type or a map keyed by the declaring metadata package:

```ts
export default defineConfig({
  outDir: "src/generated",
  providedEnumModule: {
    "acme::common": "../domain/money",
    "acme::geo": "../domain/address",
  },
  // Or one module for all packages: providedEnumModule: "../domain/types",
  generators: [entityFile(), barrel()],
});
```

If a `@provided` enum or value object's declaring package is missing from `providedEnumModule`,
generation stops and names both the type and its package.

**Relative paths differ between the two.** For a `@provided` value object, write a relative
specifier as seen from the `outDir` root: the generator adjusts it to each importing file's depth
and import-extension style. For a `@provided` enum, the generator writes the configured string as
it is, so use a package name, a path alias, or a path that resolves from every importing file.
When a relative path cannot serve both, keep the two kinds in separate metadata packages and map
each one.

**What your TypeScript type must provide.** Export a plain `interface`, `type`, or data class
under the declared short name with public properties matching the model's field names and types
(no Zod schema, no MetaObjects imports, and no private-only fields). Model validation still runs:
generated Zod and plain-contract validators check every declared field constraint inline and
return your type. See [Field types — Externally provided value objects](../features/field-types.md#externally-provided-value-objects-provided)
for the cross-language guide.

### Types exported per entity

Code that talks to a generated entity imports these names, so they are a contract. Each
entity module (`<Entity>.ts`) exports six types. `entityTypeNames(obj)`, exported from
`@metaobjectsdev/codegen-ts`, returns the same six spellings for an owned generator, so it
need not rebuild them from the entity name.

| Type | Derived from | Use it for |
| --- | --- | --- |
| `<Entity>` | the Drizzle table, `InferSelectModel` | a row read back from the database: what `find<Entity>ById` and `create<Entity>` return |
| `<Entity>Insert` | the Drizzle table, `InferInsertModel` | a row as the database accepts it, before validation |
| `<Entity>Update` | `Partial<<Entity>Insert>` | the same, every column optional |
| `<Entity>Create` | `z.input` of `<Entity>InsertSchema` | a create's input with no null. **The argument of `create<Entity>`** is `z.input` of `<Entity>InsertWithNullsSchema`, which also takes an explicit null for a field that is not required, and so does what a client posts |
| `<Entity>Patch` | `z.input` of `<Entity>UpdateSchema` | **the argument of `update<Entity>`**, and what a client patches |
| `<Entity>Filter` | the `@filterable` and `@sortable` fields | the `filter`, `sort`, `limit` and `offset` options of `list<Entity>` and the generated hooks |

`Create` and `Patch` are the pair to use at a call site. They come from the Zod schemas the
functions validate with, so a renamed or dropped field is a compile error at every call.
`Insert` and `Update` come from the table and describe what the database takes. They are
looser than the validators, so prefer `Create` and `Patch` at the API boundary.

When the entity is a TPH discriminator base, the row type is `<Entity>Row`, because
`<Entity>` is the discriminated union over its subtypes. A read-only projection has no
table to insert into, so do not expect `Create` or `Patch` there; read its generated module
for what it exports. `test/entity-type-names.test.ts` in `codegen-ts` checks the table
against the golden `Subscriber` module.

### `<Entity>Names` — the names, as constants

`meta init` scaffolds a `names` generator, so a new project gets `<Entity>.names.ts`
without configuring anything. The artifact mirrors the metadata that declared it: every
node carries its own `type`, `subType` and `name`, and a physical name sits under the key
that says **what kind of database object it is**.

```ts
export const ProgramNames = {
  type: "object",
  subType: "entity",
  /** Short name: unique inside its package; what the object manager takes. */
  name: "Program",                      // the OBJECT's name, not the table's
  /** Full name: package and name, unique in the whole model; what timers, logs and loader lookups take. */
  fullName: "acme::Program",
  sources: {
    primary: { type: "source", subType: "rdb", kind: "table", table: "programs" },
  },
  fields: {
    createdAt: { name: "createdAt", column: "created_at" },
    id:        { name: "id",        column: "id" },
  },
  identities: {
    pk:            { type: "identity", subType: "primary",   name: "pk" },
    uq_prog_slug:  { type: "identity", subType: "secondary", name: "uq_prog_slug",
                     index: "uq_prog_slug" },
  },
  indexes: {
    ix_prog_owner: { type: "index", subType: "lookup", name: "ix_prog_owner",
                     index: "ix_prog_owner" },
  },
} as const;
```

| key | means |
|---|---|
| `type` / `subType` | the metamodel type of this node — `object.entity`, `object.projection`, … |
| `name` | the **object's** metamodel name, unique inside its package |
| `fullName` | the object's package and name, unique in the whole model: what timers, logs and loader lookups take. The generated entity module carries the same value as `$fullName` |
| `sources.<role>` | one `source.rdb` child, keyed by its `@role` (`primary` \| `replica`) |
| `sources.<role>.kind` | the source's `@kind` — `table`, `view`, `materializedView`, `storedProc`, `tableFunction` |
| `sources.<role>.table` / `.view` / `.proc` / … | the physical name, under the alias for that `kind` |
| `sources.<role>.schema` | the DB schema, emitted only when one is declared |
| `fields.<field>.name` | the **logical** name — the field as your code and the wire call it |
| `fields.<field>.column` | the **physical** column — `@column` if declared, else `name` through the project's `naming.columns` rule (`.metaobjects/config.json`) |
| `identities.<name>` / `indexes.<name>` | one `identity.*` / `index.*` child, keyed by its metamodel name |
| `…​.index` | the index name — on `identity.secondary` and `index.lookup` only. It holds the declared name; on Postgres `meta migrate` creates a name over 63 bytes as its first 63 bytes, so the Drizzle table spells the cut form while this member keeps the declared name ([stored names](../features/migrations-and-drift.md#schema-conventions-names-for-objects-no-code-addresses)) |

**An object with no table has names too.** A value object, and a projection or report with no
source, gets `type`, `subType`, `name`, `fullName` and `fields.<field>.name`, and nothing about a
table or a column. An abstract object gets a file only when it has its own table or a stored object extends it. A new file never takes a name another object's file already has: that object is skipped with
a warning naming it.
Upgrading to 1.4.1 adds files: a project that already lists the generator gets one for each
value object, and for each projection and report with no source, on its next `gen`. An ejected copy from before 1.4.1
writes none until you eject it again.

**Why the physical name is not just `name`.** One key cannot hold a table, a view and a
stored procedure and still mean something. In a single run it used to:

```
LedgerNames.name          = "TBL_LDG_ENTRY"    kind: "table"
CustomerSummaryNames.name = "V_CUST_ROLLUP"    kind: "view"
RollupOutNames.name       = "SP_CUST_ROLLUP"   kind: "storedProc"
```

A consumer reading `.name` could not know what it had without reading a second key, and in
none of the three did `name` hold the object's own name. Now the key says what the thing is,
and `as const` enforces it: `LedgerNames.sources.replica.table` is a **compile error**,
because that source is a view.

**A write-through entity has two physical names, and both have a home.** It writes to a
table and reads through a replica view; keying sources by role is what gives the view a slot:

```ts
sources: {
  primary: { type: "source", subType: "rdb", kind: "table", table: "TBL_LDG_ENTRY" },
  replica: { type: "source", subType: "rdb", kind: "view",  view:  "V_LDG_ENTRY_RO" },
},
```

**Both `name` and `column` are always present on a field, and `createdAt` / `created_at` is
why.** They are two different names for one field, they differ the moment a case boundary or
a `@column` appears, and a consumer that has only one of them cannot recover the other:
`@column` is free-form, so `callPurpose` may map to `purpose_code`, which is neither the
logical name nor any transformation of it.

**`readOnly` is not carried.** It was a derivation over `@kind`, not something anyone
declared, and nothing in any port read it. Ask `sources.primary.kind` — that is what the
author actually wrote.

Existing projects (scaffolded before this generator existed) add one line:

```ts
import { namesFile } from "./codegen/generators/names";
export default defineConfig({ generators: [/* … */, namesFile()] });
```

The generated entity module reads these constants rather than embedding the same physical
names a second time, so the constant and the table binding cannot drift apart. With the
generator in the run, **no generated TypeScript spells a physical name at all** — table,
view, procedure, column, schema and index name all travel as references.

**Prefer a typed handle where one exists.** If you are writing a Drizzle query, use the
column object (`programs.createdAt`) — it is type-checked against the schema, and swapping
it for `ProgramNames.fields.createdAt.column` trades a compile error for a runtime one.
These constants are for the places that have no typed handle: raw SQL, a migration script,
a log line, an external system's column mapping.

**It follows `extends`, so a name you do not find here is on the parent.** An artifact whose
object extends another spreads the parent's collections rather than restating them:

```ts
export const CouponAuthNames = {
  type: "object",
  subType: "entity",
  name: "CouponAuth",
  sources: { ...AuthNames.sources },     // the SHARED table, named once on the base
  fields: {
    ...AuthNames.fields,
    couponAmount: { name: "couponAmount", column: "coupon_cents" },
  },
  identities: { ...AuthNames.identities },
  indexes:    { ...AuthNames.indexes },
} as const;
```

Two forms, and which one you get is structural. An object with its OWN source declares that
source and spreads only the inherited collections. One that INHERITS its source — a TPH
subtype, which shares its base's single table — spreads `sources` too, so the table name is
stated once, on the base. Either way each object keeps its own `name`/`type`/`subType`,
which is what a single-table hierarchy legitimately has two of.

An abstract base a persisted entity extends gets an artifact of its own, carrying the
columns it declares and an **empty `sources`** — it has no table, and must never acquire
one. Reading `CouponAuthNames.sources.primary.table` still works: the spread resolves it,
with the literal types intact.

## Use

The entity module imports only Drizzle and Zod; the generated routes mount through
`@metaobjectsdev/runtime-ts`, an ordinary Apache-2.0 package, and Drizzle, Zod and
Fastify are direct user-app deps. `meta init` writes `outputLayout: "package"`, so entity
output lands under one directory per metadata package — `acme::blog` gives
`src/generated/acme/blog/Author.ts`, `Author.queries.ts`, `Author.routes.ts` — and two
objects with one name in two packages are two files (a `barrel()`, which exports every
name from one module, still refuses that pair as `ERR_NAME_COLLISION`). A config without the key gets the
engine default, `flat`: everything directly under `outDir`, with no per-package
subdirectory.

The generated `Author.routes.ts` imports a module-level `db` singleton from the
path configured by `dbImport` in `metaobjects.config.ts` (the generated queries take
`db` as a parameter instead). Write that module with a real connection — see
[`docs/recipes/wiring-generated-queries.md`](../recipes/wiring-generated-queries.md)
for the per-dialect setup (SQLite/libsql, Cloudflare D1, Postgres, multi-tenant):

```ts
// src/db.ts
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";

export const db = drizzle(createClient({ url: "file:dev.sqlite" }));
```

```ts
// src/server.ts
import Fastify, { type FastifyRequest } from "fastify";
import { authorRoutes, type AuthorPermission } from "./generated/acme/blog/Author.routes.js";

type Actor = { id: string };
const app = Fastify();
await app.register(authorRoutes, {   // mounts guarded GET/POST/PATCH/PUT/DELETE under apiPrefix
  getActor: (req: FastifyRequest): Actor | undefined => {
    const user = req.headers["x-user"];
    return typeof user === "string" ? { id: user } : undefined;
  },
  policy: {
    allows: (perm: AuthorPermission, actor: Actor | undefined) =>
      actor?.id === "admin" || (actor?.id === "reader" && perm === "acme::blog.Author.list"),
  },
});

await app.listen({ host: "127.0.0.1", port: 3000 });
```

`authorRoutes` is a Fastify plugin — `async function authorRoutes(fastify:
FastifyInstance)` — registered with `fastify.register(...)`; `db` is the
module-level singleton wired above, so `server.ts` never passes it explicitly.
(`apiPrefix` in `metaobjects.config.ts` wraps the registration in a
`fastify.register(..., { prefix })` block when set — see
[`features/api-contract.md`](../features/api-contract.md).) The per-verb query
helpers (`findAuthorById`, ...) live in the sibling `./generated/acme/blog/Author.queries`
file and take `db` as an explicit first argument — useful directly in request
handlers, tests, or any runtime where a module singleton doesn't fit (see the
recipe above).

### `rules.names.ts` — the business-rules names, as constants

`rulesNamesFile()` (stable name `rules-names`) is the first rules layer of ADR-0067. It writes one
`rules.names.ts` per metadata package that declares a lifecycle or an operation, under the
package's directory in either layout: each lifecycle's states, initial and terminal states and
transitions (`<Entity><Field>Lifecycle`, with `<Entity><Field>State` and `…Transition` unions), the
commands derived from unclaimed transitions (`<Entity>Commands`), the declared `Operations`, every
`Permission` the package asks about and its `BusinessError` codes. Each operation carries its `name`
and `api`, the full name of the API that declares it. Beside that file it writes, per
`system.software`, `<System>Jobs.names.ts` (each job with a `@schedule`: `name`, `schedule`,
`timeZone`, `fullName`) and `<System>Resources.names.ts` (each resource: `name`, `kind`, `fullName`);
a job's or resource's full name is its address in the model,
`acme::shipping::Warehouse.nightlyExport`. It is not scaffolded; add it to
`generators` or `meta eject rules-names`. The derivations are the ones `meta verify`'s rules gate
checks. See [Business rules](../features/business-rules.md#the-names-layer-typescript).

### `*.contract.ts` — the contract types, with no persistence mapping

`contractTypes()` (stable name `contract-types`) is the second rules layer of ADR-0067. It writes
`<Entity>.contract.ts` (read, create and update shapes, as Zod schemas and their types; a keyed
sourceless entity's read shape is an interface with its primary key fields required and no schema),
`<Projection>.contract.ts` (the read shape), the value modules they reach (the entity generator's,
byte for byte), `<pkg path>/operations.contract.ts` per package that declares operations (each
operation's input, output and errors) and `errors.contract.ts` (the wire error bodies). Every module
imports `zod` only. It is not scaffolded; add it to `generators` or `meta eject contract-types`,
and give it its own `target` to put the layer in a package the transport and clients share. See
[Business rules](../features/business-rules.md#the-contract-types-layer-typescript).

### `*.plain.ts` — contracts that need no package at run time (preview)

`plainContracts()` (stable name `plain-contracts`) writes interfaces and `parse<Name>()` validators for
the same objects, plus sourceless entities and discriminator bases, for a package that may not ship
`zod` or any other added dependency. The rules are the Zod contracts' rules. It is not scaffolded; add
it to `generators` or `meta eject plain-contracts`. See
[Business rules](../features/business-rules.md#contracts-with-no-run-time-dependency-typescript).

### `service/` and `transport/` — the service layer and its Fastify or Hono transport

`serviceFile()` (stable name `service`, layer `service`) is layer 4 of ADR-0067. It writes one
module per metadata package, under the package's directory in either layout: a file per operation
in `<pkg path>/service/` (each entity's derived list, get, create, update and delete, every write in
one transaction by default, with the declared write rules; the reads of a projection or a served
report; a single-table subtype's operations, scoped to its discriminator; a query per many-to-many
relationship) and `service/index.ts` with the `<Pkg>Service`
interface and `create<Pkg>Service(deps)`. A model with ADR-0066 rules also gets a file per
derived transition command and per declared command and query, each running the rules' checks
around a hand-written body; the policy, bodies, hooks and event hook are passed in `deps`.
`serviceRoutesFile()` (stable name `service-routes`) writes `<pkg path>/transport/fastify.ts`, the
routes that call it, with a `getActor(request)` option for the app's actor.
`serviceRoutesHonoFile()` (stable name `service-routes-hono`) writes the same routes for Hono,
`<pkg path>/transport/hono.ts`, with `getActor(c)`. Each needs `entity` and `contract-types` in the
same target. None is scaffolded; add them to `generators` or `meta eject` them. On SQLite the
service takes a sync or an async Drizzle driver. A store that holds no transaction across
application code (Cloudflare D1) takes `serviceFile({ interactiveTransactions: false })`, and a
report's row cap is `serviceFile({ reportMaxRows })`, as `routesFile` takes it.
`apiClientFile()` (stable name `api-client`) writes a typed `fetch` client per `api.operational`,
`<pkg path>/client/<Api>Client.ts`, that calls each declared operation at the route the service
serves and answers its output or its typed error; it needs `contract-types` in the same target.
See [Business rules](../features/business-rules.md#the-service-layer-typescript).

### Prove it works

Boot the server with Bun:

```bash
bun src/server.ts
```

Or with stock Node:

```bash
npx tsx src/server.ts
```

Node's built-in TypeScript support is **not** enough here — `node src/server.ts`
(type stripping, on by default in Node 24; `--experimental-strip-types` before
that) strips the types but deliberately does not rewrite module specifiers, so
the generated `import … from "./generated/acme/blog/Author.routes.js"` fails with
`ERR_MODULE_NOT_FOUND`. Run it through `tsx` as above, or compile with `npx tsc`
first and run the emitted JavaScript.

Now exercise the generated routes. Four calls are enough to show guards, codegen,
persistence and validation are all live.

0. Unauthenticated (`api.guard: "required"`) — expect `HTTP/1.1 401 Unauthorized`:

```bash
curl -isS -X POST http://127.0.0.1:3000/api/authors \
  -H 'content-type: application/json' \
  -d '{"name":"Ada Lovelace"}' | head -1
```

1. Create as `admin` — expect `HTTP/1.1 201 Created` with the persisted row (`id` assigned by the DB):

```bash
curl -isS -X POST http://127.0.0.1:3000/api/authors \
  -H 'x-user: admin' \
  -H 'content-type: application/json' \
  -d '{"name":"Ada Lovelace"}' | head -1
```

2. Read it back — expect `200` and a JSON array containing the row:

```bash
curl -sS -H 'x-user: reader' http://127.0.0.1:3000/api/authors
```

3. Violate a declared constraint — expect `HTTP/1.1 400 Bad Request`, not a `500`:

```bash
curl -isS -X POST http://127.0.0.1:3000/api/authors \
  -H 'x-user: admin' \
  -H 'content-type: application/json' \
  -d '{"name":""}' | head -1
```

A 400 on step 3 is the point: `@required` in the metadata became a real wire-tier
rejection, with no hand-written validation. If you change `apiPrefix` in
`metaobjects.config.ts`, update the `/api/authors` path accordingly.

The `runtime-ts` package supplies the helpers the generated routes lean on
(`mountCrudRoutes`, `parseFilterParams`, the `ObjectManager` for full-runtime CRUD).

The list handling is done in two stages. `parseListQuery` (exported from
`@metaobjectsdev/runtime-ts`) reads the query string into a filter tree, a search, a sort and a
page, and raises every refusal the REST standard names. It does not depend on Drizzle. Each mount
then turns that tree into a query for its own library. The Drizzle and Hono mounts and the
`ObjectManager` Fastify mount (`@metaobjectsdev/runtime-ts/fastify`) all parse this way, so they
give the same answers to the same request. Give the `ObjectManager` mount
`filterAllowlist: <Entity>FilterAllowlist` to serve `filter[...]`, `filter[or]` / `filter[and]`
and `?search`, and `pagination` for `api.pagination`'s page size. Without a filter allowlist it
reads only the page and the sort, as before. A list with no sort is ordered by the primary key.
Hand-written transports should parse with `parseListQueryString` too: `qs`'s default depth
cannot reach the five-level nesting cap.

### Hono variant (Workers / Bun / edge)

For Cloudflare Workers, Bun servers, and any other Hono-flavored runtime, swap
`routesFile()` for `routesFileHono()`. Same five CRUD verbs, same cross-port
wire contract (envelopes, status codes, filter / sort / `withCount` semantics
— see [`features/api-contract.md`](../features/api-contract.md)); the only
difference is the framework adapter the emitted code talks to.

Pin Hono 4 when installing (without the number, `npm` can pick Hono 5 against
`@metaobjectsdev/runtime-ts@1.4.1` and hang during resolution):

```bash
npm i hono@4 @hono/node-server
```

```ts
// metaobjects.config.ts
import { defineConfig } from "@metaobjectsdev/cli";
// Run as shipped, imported from the package. `routesFileHono` has the same reference
// template and ownership route as the others: `meta eject routes-hono` copies it to
// codegen/generators/routes-hono.ts when you need to change what it emits.
import { entityFile, queriesFile, routesFileHono, barrel } from "@metaobjectsdev/codegen-ts/generators";

export default defineConfig({
  outDir: "src/generated",
  dialect: "sqlite",                    // or "postgres" / "mysql". Cloudflare D1 is "sqlite"; "d1" is refused
  extStyle: "js",
  apiPrefix: "/api",
  generators: [entityFile(), queriesFile(), routesFileHono(), barrel()],
});
```

Generated `Author.routes.hono.ts`:

```ts
// @generated by @metaobjectsdev/codegen-ts — Change the model and run meta gen. A hand edit is merged, but meta verify --codegen reports it, and fails on it if verify.handEdits is fail.
import {
  Author,
  authors,
  AuthorInsertWithNullsSchema,
  AuthorUpdateSchema,
  AuthorFilterAllowlist,
  AuthorSortAllowlist,
} from "./Author.js";
import { mountCrudRoutes } from "@metaobjectsdev/runtime-ts/hono";
import type { Hono } from "hono";

export function registerAuthorRoutes(
  app: Hono<any, any, any>,
  deps: { db: unknown },
): void {
  mountCrudRoutes({
    app,
    path: `/api${Author.$path}`,
    db: deps.db,
    table: authors,
    insertSchema: AuthorInsertWithNullsSchema,
    updateSchema: AuthorUpdateSchema,
    filterAllowlist: AuthorFilterAllowlist,
    sortAllowlist: AuthorSortAllowlist,
    dialect: "sqlite",
  });
}
```

Consumer wiring (Workers example). The routes take `db` when they are mounted, and a D1
binding exists only on `env`, so build the client and mount inside `fetch`:

```ts
import { Hono } from "hono";
import { drizzle } from "drizzle-orm/d1";
import { registerAuthorRoutes } from "./generated/acme/blog/Author.routes.hono.js";

interface Env { DB: D1Database }

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const app = new Hono<{ Bindings: Env }>();
    registerAuthorRoutes(app, { db: drizzle(env.DB) });   // this request's binding
    return app.fetch(request, env, ctx);
  },
};
```

The full Workers recipe (wrangler binding, queries, why `dialect` is `"sqlite"` for D1) is in
[Cloudflare Workers](../recipes/cloudflare-workers.md#generated-routes-and-queries-on-a-worker-per-request).
To put these routes behind your own authentication, see
[Guarding generated routes](../recipes/guarding-generated-routes.md).

The Hono flavor differs from Fastify in two intentional ways, both reflecting
Hono idioms rather than contract drift:

1. The exported function is `register<Entity>Routes(app, deps)` (deps-injected)
   rather than `<entity>Routes(fastify)` (module-singleton `db` import). Hono
   apps typically pull their persistence client off a per-request `c.env.DB`,
   not a module-level singleton — passing `deps.db` keeps that pattern intact.

2. `apiPrefix` composes into the resource path (`` `${apiPrefix}${$path}` ``)
   rather than wrapping the registration (`fastify.register(..., { prefix })`).
   Hono has no prefix-wrapping primitive at the verb level, and string
   concatenation produces the same URL grammar.

For entities that share one table (`@discriminator`), `routesFileHono()` mounts CRUD on the
base entity as a single resource (carrying the hierarchy's hidden, decimal and write-denied
column options, and refusing subtype-only body keys with `400 unknown_fields`) and skips
per-subtype routes with a warning at `meta gen` time. To serve the read-only base and
discriminator-scoped per-subtype routes on Hono, use `serviceFile()` with
`serviceRoutesHonoFile()`, which matches `routesFile()` and `serviceRoutesFile()` on Fastify.

## Jinja templates

`@metaobjectsdev/render` renders Mustache by default and Jinja through nunjucks (ADR-0061),
which the package depends on. A body is Jinja when its file is `<group>/<source>.jinja` (or
`.j2`, `.jinja2`); `@textRef` does not change. `FilesystemProvider` reads `.mustache` first,
then the Jinja extensions, and `engineOf(ref)` reports the engine of the file it found. For
an `InMemoryProvider`, pass `{ engine: "jinja" }` to its constructor, or pass
`engine: "jinja"` to `render` and `verify`.

`meta verify --templates` and the `renderHelper()` generator check a Jinja
body against the payload as they check Mustache, walking the parsed template, and the drift
line names the `.jinja` file and line. `ERR_TEMPLATE_NOT_STATIC` marks a reference they
cannot settle without running the template; `ERR_TEMPLATE_SYNTAX` a body that does not parse,
or one that uses a filter or test the engine does not know.
A generated helper over a Jinja body passes `engine: "jinja"` to `render`, so it renders as
Jinja through any provider, and the runtime check runs on it. Output matches the Python port
(jinja2) on `fixtures/jinja-render-conformance/`; the engine differences outside it are in
`docs/features/templates-and-payloads.md`.

## FR-006 — response parsing

For every `template.prompt` declaring `@responseRef`, `outputParser()` (from
`@metaobjectsdev/codegen-ts/generators`) emits `<PromptName>.response.ts` with a
Zod-backed dual-API: `parseXxx(text)` throws on bad input; `safeParseXxx(text)`
returns a `{ success, data | error }` discriminated union — matches Zod's idiomatic
shape.

ADR-0052: the shape parsed INTO is `@responseRef`, never `@payloadRef` (which types the
request the prompt renders outbound), and `template.output` gets no parser at all. The
strict tier is JSON-only — an `@responseFormat: xml` reply gets the tolerant extract and
nothing strict.

```ts
// metaobjects.config.ts (additions)
import { promptRender, outputParser } from "@metaobjectsdev/codegen-ts/generators";

export default defineConfig({
  generators: [
    entityFile(), queriesFile(), routesFile(), barrel(),
    promptRender(),    // renderXxx() per template.prompt
    outputParser(),    // parseXxx() / safeParseXxx() per responding template.prompt
  ],
});
```

```ts
// generated/NpcResponse.response.ts
import { z } from "zod";

const NpcResponseSchema = z.object({
  name: z.string(),
  level: z.number().int(),
  role: z.enum(["merchant", "guard", "elder"]),
});

export type NpcResponseData = z.infer<typeof NpcResponseSchema>;
export type NpcResponseValidationError = z.ZodError;  // alias for consumer error-handlers

export function parseNpcResponse(text: string): NpcResponseData {
  return NpcResponseSchema.parse(JSON.parse(text));  // throws ZodError
}

export function safeParseNpcResponse(text: string):
  | { success: true; data: NpcResponseData }
  | { success: false; error: z.ZodError } { ... }
```

Consumer wiring:

```ts
import { parseNpcResponse, safeParseNpcResponse } from "./generated/NpcResponse.output.js";

const llmResponse = await myLlmProvider.call(promptText);

// Throwing path
const npc = parseNpcResponse(llmResponse);

// Result-style
const r = safeParseNpcResponse(llmResponse);
if (!r.success) log.warn("LLM returned malformed payload", r.error);
else handle(r.data);
```

`meta verify` walks both template subtypes, catching payload ↔ template drift at build
time. Cross-port design is at
[ADR-0010](../../spec/decisions/ADR-0010-template-output-parser-codegen.md);
the feature reference is at
[`features/templates-and-payloads.md`](../features/templates-and-payloads.md#response-parsing-fr-006).

**Consumer dependency.** The emitted parser imports `zod`. It's likely already in
your `dependencies` (Drizzle / `@metaobjectsdev/runtime-ts` both lean on it);
if not, `npm i zod`.

## Requirement tests

`requirementTests()` writes one test stub per requirement the model claims: a `live` or
`partial` requirement gets a stub that fails until you write its assertion, a `planned` or
`retired` one a skipped stub. It is a reference helper and a recommended approach, not a
contract. Run it from the package, or own it: `meta eject requirement-tests` copies the
generator and its default stub renderer into `codegen/generators/requirement-tests.ts`. The
requirement walk, each test's identity and the claim digest are engine, shared with the
requirement checks in `meta verify`, which are core and are not ejectable.

```ts
// metaobjects.config.ts
import { defineConfig } from "@metaobjectsdev/cli";
import { requirementTests } from "@metaobjectsdev/codegen-ts/generators";

export default defineConfig({
  outDir: "src/generated",
  generators: [
    requirementTests({
      grain: "member",                                                    // default: "concern"
      filter: (r) => r.subType === "functional" && r.status === "live",   // REPLACES the default
      warnUncovered: false,                                               // default: true
    }),
  ],
});
```

| Option | Meaning |
|---|---|
| `grain` | `"concern"` (default): one stub per distinct `<type>.<subType>` a requirement claims, at `requirements/<path>.<concern>.test.ts`. `"member"`: one per distinct `@implementedBy` reference that resolves. Anything else is refused when the generator is built. |
| `filter` | A predicate over the requirement view (`subType`, `level`, `status`, `path`, `package`, `implementedByTypes`) that replaces the default of functional requirements at L4 and L5. `level` is `undefined` on a requirement that declares none. |
| `warnUncovered` | One warning naming up to five requirements the filter left out. `false` silences it. |
| `renderers`, `resolveRenderer` | Replace the stub text per concern. A renderer receives the stub's identity too: `package`, `unit`, `id`, `witnessKey`, `skip` and `digest`, the same record every other port generates from. |
| `path`, `owns` | Where stubs land, and which paths the generator may clean up. |

The stub is yours to fill in, and the three-way merge keeps what you wrote. `meta verify --codegen`
counts a filled stub as a hand edit, so a project that uses this generator sets
`"verify": { "handEdits": "notice" }` in `.metaobjects/config.json`. A stub whose
requirement is gone is removed on the next run (refused by name when it carries a hand
edit). The other four ports do not merge: their generated tests call a *witness* you own.
See [Generated requirement tests and witnesses](../features/requirements.md#generated-requirement-tests-and-witnesses).

`meta verify --require-implementers` (or `META_REQUIRE_IMPLEMENTERS=1`) raises
`WARN_REQUIREMENT_NOTHING_IMPLEMENTS` to an error; once the ledger is clean, put it in the
project's verify script or pre-push hook. See
[Requiring implementers](../features/requirements.md#requiring-implementers).

## Security tests

`securityTests()` (stable name `security-tests`, ejectable via `meta eject security-tests`) emits
`security/security.test.ts` — a runnable HTTP test suite over your generated routes with zero
MetaObjects runtime imports (it imports only `bun:test`, `vitest`, or `@jest/globals` and your
adopter-owned `security.harness.ts`):

- every guarded route answers `401` with no actor (`harness.as(null)`);
- every guarded route answers `403` with an actor holding no permissions (`harness.as([])`);
- every guarded route answers anything other than `401` or `403` with its exact permission (`harness.as([permission])`);
- a declared operation owned by a library with a TypeScript `runtime` (such as `GET /timers` from `"libraries": ["timers"]`) gets no `401`/`403` cases; its route stays in the route inventory, and the generated file says why in a comment;
- every paginated list route refuses `limit = maxLimit + 1` with `400 { "error": "limit_too_large" }`;
- under `api.rowCheck: "on"`, every guarded route that acts on one record answers `403` for a row the policy refuses (`harness.rowCheck.refusedRowId`); the allowed-row half and the `test.skip` "not covered" cases are described in [api-contract](../features/api-contract.md#one-record-at-a-time-apirowcheck-adr-0073);
- a route-inventory check fails whenever the framework serves a route not declared in the model or listed in `harness.allow` (Fastify via an `onRoute` hook attached before registration; Hono via `app.routes`).

| Option | Purpose |
|---|---|
| `harnessImport` | Module specifier for the adopter-owned harness file (`createApp`, `as`, optional `allow` and `sampleId`; `otherTenant` under `tenancy`, `rowCheck` under `api.rowCheck`). Default `./security.harness.js` (or `./security.harness` under `extStyle: "none"`). |
| `framework` | `"bun"`, `"vitest"`, or `"jest"`. Absent, auto-detected from `package.json`. |
| `surface` | `"auto"` (default: matches sibling `routes`, `routes-hono`, or `service-routes` generators in the run, else `"all"`), `"all"`, `"routes"`, `"routes-hono"`, or `"service"`. |
| `expose`, `filter`, `path`, `target` | Narrow covered verbs or objects, or move the emitted test file. |

## Permission policy over `iam`

`iamPolicyFile()` (stable name `iam-policy`, ejectable via `meta eject iam-policy`) writes the
`policy` the generated service and guarded routes ask, answered from the
[`iam` library](../features/libraries.md#iam-the-generated-policy)'s roles, and the list of every
permission the model asks about. `policy.forRequest()` gives the form for one request, which reads a
person's permissions once however many questions it is asked. With it in the run, `securityTests()` also emits
`security/policy.test.ts`, which proves the policy on your test database. Its one option, `target`,
must name the target that holds the entity modules. TypeScript only.

## Known gaps

TypeScript is the reference port and has no separate gaps file; the capability snapshot below is
its list. The limits worth knowing before you commit: `meta migrate` and `meta verify --db`
cover Postgres, SQLite and D1 only (MySQL gets codegen and runtime, not migrations). Oracle and
SQL Server are not supported targets: `meta migrate` will not manage their schema, and the generated
Drizzle tier does not target them. The contract-only output of the other ports (Java records, sourceless
C# POCOs, Pydantic models) never touches the database, so a team on Oracle or SQL Server can
still use it, and manages its schema itself. On a fresh clone, a hand edit merges on
regeneration only when the last output can be rebuilt from HEAD; otherwise the file is refused. The other ports' gaps are listed on
their own pages: [C#](csharp.md), [Java](java.md#known-gaps),
[Kotlin](kotlin.md), [Python](python.md).

## Capability snapshot

| Feature | Status |
|---|---|
| Entities + fields | Yes |
| Relationships + FK | Yes |
| Source kinds (table / view / storedProc) | Yes |
| `field.currency` / `field.enum` / `field.object` + `@storage` | Yes |
| Templates + render (FR-004) | Yes (Mustache, and Jinja via nunjucks: a `.jinja` / `.j2` / `.jinja2` body, ADR-0061) |
| Output parser codegen (FR-006) | Yes (`outputParser()` — Zod dual API) |
| Requirement gate + requirement tests | Yes (`meta verify`; `requirementTests()`, ejectable) |
| Business-rules gate (ADR-0066, experimental) | Yes (`meta verify`; see [business rules](../features/business-rules.md)) |
| Permission policy over the `iam` library | Yes (`iamPolicyFile()`, ejectable; TypeScript only) |
| Cube export (FR-044) | Yes (`cubeModel()`, ejectable; TypeScript only) |
| Audit history | Yes (`auditEvents()`, ejectable; TypeScript only) |
| Payload-VO codegen | Yes (via projection codegen) |
| Migrations | `meta migrate` (Postgres / SQLite / D1) |
| Drift verify | `meta verify` (`--codegen` generated code and docs, `--db` schema, `--templates` prompts) |
| Documentation | Yes (`apiDocsFile()`, `requirementsFile()`, `agentDocsFile()`, `metamodelDocsFile()`, `docsSiteFile()`; generators like the rest) |
| Prompt-drift verify | Yes (`@metaobjectsdev/render`; Mustache and Jinja bodies) |
| Web client packages | Yes (`@metaobjectsdev/react`, `@metaobjectsdev/tanstack`) |

## Client-side

The browser-side TypeScript tier — React forms, TanStack hooks + grids,
the framework-agnostic browser core — is documented separately and is
**universal**: it consumes any backend (TS / Java / Kotlin / C# /
Python) that speaks the cross-port REST contract.

- [`typescript-client.md`](typescript-client.md) — the browser tier
  (`@metaobjectsdev/runtime-web`, `@metaobjectsdev/react`,
  `@metaobjectsdev/tanstack` + the matching codegen packages).
- [`../features/api-contract.md`](../features/api-contract.md) — the
  URL grammar + wire format the browser client speaks.

## Test counts

- Server suite: `cd server/typescript && bun test` (scope it per package — a
  whole-suite run is slow).
- Persistence-conformance (Docker-required): runnable via
  `scripts/integration-test.sh ts`.
- Which conformance corpus gates what: [`docs/CONFORMANCE.md`](../CONFORMANCE.md).

## See also

- [`docs/RELEASING.md`](../RELEASING.md) — npm publish procedure (RC → smoke-test → promote)
- [`docs/recipes/`](../recipes/) — deployment recipes (Cloudflare D1, more on the way)
- All [`docs/features/`](../features/) feature docs show the TS output inline
- [`examples/advanced-modeling/`](../../examples/advanced-modeling/) — a worked,
  runnable model past the CRUD quickstart (projections, value objects, TPH,
  prompt payloads on one spine)
- [`server/typescript/`](../../server/typescript/) source tree
