# TypeScript client (web)

The browser-side reference implementation: three runtime packages under
`client/web/packages/` consumed in the browser, plus two server-side codegen
packages under `server/typescript/packages/` that emit code targeting those
runtimes. Together they wire React + TanStack Query + TanStack Table to any
backend that speaks the MetaObjects REST contract.

Throughout this doc the worked example is an `Author` entity in the
`acme::blog` package (the same `Author` shape used across `docs/features/`).

## What this covers

This document covers the **TypeScript client tier**: the three browser
packages (`@metaobjectsdev/runtime-web`, `@metaobjectsdev/react`,
`@metaobjectsdev/tanstack`) plus the two server-side codegen packages that
target them (`@metaobjectsdev/codegen-ts-react`,
`@metaobjectsdev/codegen-ts-tanstack`). The client is **universal**: it can
consume any backend (TypeScript / Java / Kotlin / C# / Python) that
implements the REST URL grammar and JSON wire format defined in
[`features/api-contract.md`](../features/api-contract.md).

## Architecture: two-package pattern

Each browser-facing framework integration ships as a **pair** of packages —
one server-side (codegen, runs at `meta gen` time) and one browser-side
(runtime, runs in the user's app). This mirrors Prisma
(`prisma` + `@prisma/client`), Apollo (`@apollo/codegen-cli` + `@apollo/client`),
and Drizzle (`drizzle-kit` + `drizzle-orm`).

```
Runtime side (browser):                Codegen side (server):

  @metaobjectsdev/runtime-web  ←──┐      @metaobjectsdev/codegen-ts   ←──┐
        ↑                          \            ↑                         \
        ├── @metaobjectsdev/react   │           ├── @metaobjectsdev/codegen-ts-react
        │       ↑                   │           │
        └── @metaobjectsdev/tanstack┘           └── @metaobjectsdev/codegen-ts-tanstack
                                                       (depends on codegen-ts-react)
```

Two disjoint dependency trees. The codegen packages live under
`server/typescript/packages/` because they execute server-side (Node, during
`meta gen`), even though their **output** targets the browser. The runtime
packages live under `client/web/packages/` and have zero Node-only deps.

Angular follows the same two-package pattern and exists in-repo, source-only
by decision — see ["Angular 18"](#angular-18) below. The two-package split is
the shape a first-party integration takes when there is one — it is not a
commitment to add more. Reaching another framework is an ownership move, not
a roadmap item: eject the generator and retarget its emit (FR-040).

## Browser runtime packages

| Package | Purpose | Key exports |
|---|---|---|
| `@metaobjectsdev/runtime-web` | Pure framework-agnostic browser core. Zero React, zero TanStack, zero Node-only deps. | `formatCurrency`, `parseCurrency`, `minorUnitsFor`, `buildFilterQs`, `buildListDescriptor`, `buildActionsDescriptor`, `buildFormDescriptor`, `buildFormSchema`, `buildRecordDescriptor`, `buildPlacesDescriptor`, type `EntityFetcher`, type `GridConfig`, the UI catalog types (`UI_CATALOG_COMPONENTS`, `UiCatalogProps`) |
| `@metaobjectsdev/react` | React-specific runtime (peer-deps on `react`, `react-hook-form`, `@hookform/resolvers`, `zod`). | `useEntityForm`, `numberValueAs`, `<CurrencyInput>`, `defaultComponents`, types `EntityMeta`, `EntityFieldMeta`, `BoundInputProps`, `UiComponentMap` |
| `@metaobjectsdev/tanstack` | TanStack runtime (peer-deps on `@tanstack/react-query`, `@tanstack/react-table`). | `<EntityFetcherProvider>`, `useEntityPathFetcher`, `<EntityGrid>`, `<CellRendererProvider>`, `defaultCellRenderers`, `defaultDataGrid`, `<MetaModelProvider>`, `<MetaList>` |

## Codegen packages

| Package | Generators | What it emits |
|---|---|---|
| `@metaobjectsdev/codegen-ts-react` | `formFile()`, `recordFile()`, `screensModelFile()` | `<Entity>.form.tsx` (React form + headless `use<Entity>Form()` hook driven by `create`/`update` view groups, sections, joined to-one sections, dependent fields, reference pickers, defaults/drafts/warnUnsaved, `If-Match`, operation `@inputRef` input forms, and view validators); `<Entity>.record.tsx` (record screen driven by the `view` group with sections, 1:N and M:N related lists, batched references by `choice`, `fields`/`sections` hooks, and pure data hooks); `screens-model.ts` (typed `draw` keys) |
| `@metaobjectsdev/codegen-ts-tanstack` | `tanstackQuery()`, `tanstackGrid()`, `tanstackGridHook()`, `screensRoutes()`, `screensPages()`, and `webScreens()`, which is all of these for a set of views | `<Entity>.hooks.ts` (React Query CRUD + M:N hooks) for every entity; `<Entity>.columns.tsx` (TanStack Table column defs, batched reference columns, plus `<Entity>List` with typed `filter`/`group`/`cells` hooks and `use<Entity>List` on grouped models) and `<Entity>.grid.ts` (the controlled grid state hook + M:N list hook `use<Source><Relation>List`) for entities declaring a `layout.dataGrid` or a `list` view group; `screens.places.ts` and `screens.routes.tsx` (typed places, menus from `app.client @shell`, `canOpen`, model-typed `useOpen`, and `<ScreensApp>` routes) when the model declares `place.page` or a frame |

The form, the grid and the screen render through the app's **component map** when you give
them one (`componentMap`). See [UI catalog and component maps](../features/ui-catalog.md).

Both codegen packages emit imports that target their matching runtime
package. The framework-neutral `@metaobjectsdev/codegen-ts` engine remains the
substrate (entity files, query helpers, server routes, barrel).

## `metaobjects.config.ts` wiring

The minimal client-aware config registers entity + queries + routes +
forms + tanstack hooks + grids + barrel. The `apiPrefix` value sets where
generated server routes mount; it does **not** flow into generated hooks,
which emit entity-relative paths and read the API base URL at runtime from
`<EntityFetcherProvider baseUrl="/api">`:

```ts
// metaobjects.config.ts
import { defineConfig } from "@metaobjectsdev/cli";
// Run as shipped, imported from the package (`meta init` wires none). `meta eject <name>`
// copies one into ./codegen/generators/ only when you need to change what it emits.
import { entityFile, queriesFile, routesFile, barrel } from "@metaobjectsdev/codegen-ts/generators";
import { formFile } from "@metaobjectsdev/codegen-ts-react";
import { tanstackQuery, tanstackGrid, tanstackGridHook } from "@metaobjectsdev/codegen-ts-tanstack";

export default defineConfig({
  outDir: "packages/database/src/generated",
  dialect: "postgres",
  apiPrefix: "/api",
  generators: [
    entityFile(),
    queriesFile(),
    routesFile(),
    formFile(),
    tanstackQuery(),
    tanstackGrid(),
    tanstackGridHook(),   // pairs with tanstackGrid — generates the controlled grid state
    barrel(),
  ],
});
```

For projects that want entities/routes/hooks emitted into **different
packages**, use the `targets` registry (see "Per-target output directories"
below).

## The `<EntityFetcherProvider>` contract

Every generated hook (React Query) calls `useEntityPathFetcher()`, which reads
a single `EntityFetcher` function from React context AND returns one that prepends
the provider's `baseUrl`. The path a generated hook passes it is therefore
ENTITY-relative, never application-absolute — `useEntityFetcher()` is a deprecated
alias whose name suggested only the read half. The consumer's app
supplies the concrete implementation — auth headers, base URL, error
handling — and the same fetcher serves every entity.

```ts
// from @metaobjectsdev/runtime-web
export type EntityFetcher = <T>(path: string, init?: RequestInit) => Promise<T>;
```

```tsx
// In the consumer's app root:
import { EntityFetcherProvider } from "@metaobjectsdev/tanstack";

const fetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(path, {
    ...init,
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} on ${path}`);
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
};

export function App() {
  return (
    <EntityFetcherProvider fetcher={fetcher} baseUrl="/api">
      {/* generated hooks now have a fetcher */}
      <AuthorList />
    </EntityFetcherProvider>
  );
}
```

The URL grammar this fetcher must speak is defined in
[`features/api-contract.md`](../features/api-contract.md) — `GET /api/author?...`,
`POST /api/author`, etc.

> **These generators are yours.** `formFile()`, `tanstackQuery()`, `tanstackGrid()`,
> `tanstackGridHook()`, `screensRoutes()` and `screensPages()` are ordinary generators with reference templates you can
> take ownership of: `meta eject form` (or `hooks` / `grid` / `grid-hook` / `screens-routes` / `screens-pages`) copies
> one into `codegen/generators/`.
>
> If your framework compiles server and client from one tree and resolves each half under different
> export conditions — React Server Components, Angular universal, Qwik — an emitted client artifact
> may need a marker directive. That is a one-line change in the generator you own: inside its
> existing `if (!ctx.renderContext) throw …` guard (every reference template has one — `ctx.renderContext`
> is optional on the raw context), change only the `content:` line to
> `content: '"use client";\n' + renderFormFile(entity, ctx.renderContext)`. A resolution error in
> that situation often names a package that IS installed; read it as a boundary problem, not a
> missing dependency. Full procedure: the `metaobjects-codegen` skill, "Your framework isn't the
> default".

## Generated React forms

`formFile()` emits a `<Entity>.form.tsx` per entity. The form imports
`useEntityForm` (React Hook Form bound to a generated Zod insert schema)
and exposes a `.input.<field>` accessor for each field. Spread it onto an
`<input>` element — every metadata-derived attribute (placeholder, type,
aria-label, RHF rules) rides along automatically.

Metadata:

```jsonc
// metaobjects/meta.blog.json
{ "metadata.root": {
    "package": "acme::blog",
    "children": [
      { "object.entity": {
        "name": "Author",
        "children": [
          { "source.rdb":   { "@table": "authors" } },
          { "field.long":   { "name": "id" } },
          { "field.string": { "name": "name", "@required": true, "@maxLength": 200,
                              "children": [ { "view.text": {} } ] } },
          { "field.string": { "name": "bio",  "@maxLength": 2000,
                              "children": [ { "view.textarea": {} } ] } },
          { "identity.primary": { "@fields": "id", "@generation": "increment" } }
        ]
      }}
    ]
}}
```

Generated `Author.form.tsx` (consumer's view):

```tsx
// generated/acme/blog/Author.form.tsx (excerpt)
import { useEntityForm } from "@metaobjectsdev/react";
import { Author, AuthorInsertSchema } from "./Author";

export function AuthorForm({ onSubmit }: { onSubmit: (v: AuthorInsert) => void }) {
  const form = useEntityForm(Author, AuthorInsertSchema);
  return (
    <form onSubmit={form.handleSubmit(onSubmit)}>
      <input {...form.input.name} />
      <textarea {...form.input.bio} />
      <button type="submit">Save</button>
    </form>
  );
}
```

`useEntityForm` returns the full React Hook Form `UseFormReturn<T>` surface
plus `.input` — so `handleSubmit`, `formState`, `setValue`, etc. are all
available. Validation runs through `zodResolver` against the generated
`AuthorInsertSchema`. On edit the form switches to `AuthorUpdateSchema`.

Messages, a problem list, Cancel, test ids and forms for an operation's input are described in
[`docs/features/ui-catalog.md`](../features/ui-catalog.md#forms-with-every-part), and keeping the form library
off a page that has no form [below it](../features/ui-catalog.md#pages-with-no-form).

Forms with sections, joined records, pickers and drafts are described in
[`docs/features/screens-shared-file.md`](../features/screens-shared-file.md#view-groups-groupviews-on-generated-screens).

## Generated TanStack hooks + grids

`tanstackQuery()` emits `<Entity>.hooks.ts` per entity — 2 query hooks for
projections (view-backed, read-only) and **5 hooks** for full writable
entities:

| Hook | Verb / Path |
|---|---|
| `useAuthor(id)` | `GET /api/author/:id` |
| `useAuthors(filter?)` | `GET /api/author?filter[...]=...&sort=...&limit=N&offset=N` |
| `useCreateAuthor()` | `POST /api/author` |
| `useUpdateAuthor()` | `PATCH /api/author/:id` |
| `useDeleteAuthor()` | `DELETE /api/author/:id` |

Each hook is React Query–native: query hooks return `UseQueryResult`,
mutation hooks return `UseMutationResult`. Mutations aggressively
invalidate `authorKeys.all()` so lists re-fetch after writes.

The routes generator's `expose` does not change the hooks: a verb you leave out may be served
by a route of your own at the same path, and its hook calls that route.

### Grids are opt-in per entity

Hooks are emitted for every entity; grid artifacts are **not**. `tanstackGrid()`
emits `<Entity>.columns.tsx` **only for an entity that declares (or inherits) a
`layout.dataGrid` child or a `list` view group (`group.views`)** — declaring one
is how you say "this entity is displayed in a grid". A written `list` group wins
over `layout.dataGrid @columns` and emits one column per entry keyed by the entry's
text (`id` and `id.link` produce two columns backed by `accessorKey: "id"`, with
headers and sorting working on both). Wiring the grid generators and getting no
grid files means no entity declared either, and `meta gen` reports it in its warnings.

Each `layout.dataGrid` yields a `<entity><Grid>Columns` (TanStack Table column
defs, each carrying `meta.view` so the renderer registry can look up its formatter)
plus a `<entity><Grid>Grid` (the `GridConfig`). The grid's `name` capitalizes into
both, so `"name": "default"` on `Author` gives `authorDefaultColumns` +
`authorDefaultGrid`.

### Consumer wiring — pair `tanstackGrid()` with `tanstackGridHook()`

`<EntityGrid>` is fully controlled: beyond `columns`/`grid`/`data` it needs
`rowCount`, a `state` object and three `onChange` callbacks. `tanstackGridHook()`
generates that plumbing (state + the `withCount=1` query) as
`use<Entity><Grid>Grid()`, returning exactly the prop shape `<EntityGrid>` wants —
so wire all three generators and the page is three lines:

```tsx
import { EntityGrid } from "@metaobjectsdev/tanstack";
import { authorDefaultColumns, authorDefaultGrid } from "./generated/acme/blog/Author.columns";
import { useAuthorDefaultGrid } from "./generated/acme/blog/Author.grid";

export function AuthorList() {
  const grid = useAuthorDefaultGrid();   // owns sorting/pagination/filters + the query
  return <EntityGrid {...grid} columns={authorDefaultColumns} grid={authorDefaultGrid} />;
}
```

Owning that state yourself is supported — drive `useAuthors({ sort, limit, offset,
withCount: 1 })` from your own `useState` and pass `data`, `rowCount`, `state` and
the three `onChange` callbacks by hand — but the hook exists so you don't have to.
While the total is not known yet, pass `isLoading` with a `rowCount` of `0` (what the hook
returns) or `rowCount: undefined`: the grid shows no total of 0 until loading has finished.

## `layout.dataGrid` metadata

A `layout.dataGrid` child on an entity declares the column order, default
sort, and page size for the generated TanStack Table column file. Column
keys must reference fields defined on the entity.

YAML (sigil-free):

```yaml
# metaobjects/meta.blog.yaml
metadata.root:
  package: acme::blog
  children:
    - object.entity:
        name: Author
        children:
          - source.rdb: { table: authors }
          - field.long:   { name: id, filterable: true }
          - field.string: { name: name, required: true, maxLength: 200, filterable: true, sortable: true }
          - field.string: { name: bio,  maxLength: 2000 }
          - identity.primary: { fields: id, generation: increment }
          - layout.dataGrid:
              name: default
              columns: [id, name, bio]
              defaultSortField: name
              defaultSortOrder: asc
              pageSize: 25
```

Canonical JSON (on-disk):

```json
{ "layout.dataGrid": {
    "name": "default",
    "@columns": ["id", "name", "bio"],
    "@defaultSortField": "name",
    "@defaultSortOrder": "asc",
    "@pageSize": 25
}}
```

What `tanstackGrid()` emits per `layout.dataGrid` (both in
`<Entity>.columns.tsx`, both named from the entity + the grid's capitalized
`name` — `authorDefaultColumns` / `authorDefaultGrid` for `"name": "default"`
on `Author`):

- `<entity><Grid>Columns` — array of TanStack `ColumnDef<T>`, one per
  column key, each carrying `meta.view` (resolved from the field's
  `view.*` child) for the renderer registry. Omit `@columns` and every
  field on the entity becomes a column, except a credential (`@secret: true` or deprecated `view.password`), which is never a column
  ([api-contract.md](../features/api-contract.md#credentials-and-excluded-fields)).
- `<entity><Grid>Grid` — the config const carrying
  `{ name, pageSize, defaultSort?, filterable, textSortCase? }` — shape declared as
  `GridConfig` in `@metaobjectsdev/runtime-web`.

`tanstackGridHook()` adds `<Entity>.grid.ts` with one
`use<Entity><Grid>Grid()` per declared grid.

### Text sort case (`@textSortCase`)

By default a grid lets the database sort text columns with its own collation.
To pin letter-case ordering independently of the database's collation, set
`textSortCase` on `layout.dataGrid` to `"insensitive"` or `"sensitive"`:

```yaml
- layout.dataGrid:
    name: default
    columns: [name, category, stock]
    defaultSortField: name
    defaultSortOrder: asc
    textSortCase: insensitive   # apple, Apricot, banana, Banana
    # textSortCase: sensitive   # Apricot, Banana, apple, banana
```

- **Generated grid hooks** append `:insensitive` or `:sensitive` to `?sort=`
  only when sorting a text column (`field.string`, `field.uri`, or a
  string-backed `field.enum`); numeric, date, uuid, and int-backed enum columns
  omit it.
- **Server routes** in every language accept only a mode that a
  `layout.dataGrid` on that entity declares (anything else answers
  `400 invalid_sort`), apply it identically on PostgreSQL, SQLite, and MySQL,
  and use the same expression for keyset cursor paging.
- **Indexes.** `meta verify` checks that sortable text columns under
  `@textSortCase` have a matching index — an expression index on
  `lower(<col> COLLATE "C")` (PostgreSQL) / `lower(<col>)` (SQLite) for
  `insensitive`, and `<col> COLLATE "C"` (PostgreSQL) for `sensitive` — and
  names the exact `index.lookup` to declare when one is missing.

## Currency

`field.currency` is end-to-end:

1. **Storage**: integer minor units (cents for USD, yen for JPY). DB column
   is `bigint`. Float arithmetic is forbidden.
2. **Wire format**: integer minor units on both request and response JSON.
3. **Browser formatting**: `formatCurrency(cents, currency, locale)` from
   `@metaobjectsdev/runtime-web` resolves the minor-unit factor via
   `Intl.NumberFormat.resolvedOptions().minimumFractionDigits` and emits
   the locale-formatted string. Server never formats.
4. **Form input**: `<CurrencyInput>` from `@metaobjectsdev/react` is a
   controlled bidirectional input — focus strips symbol + grouping for
   editing, blur re-formats and emits cents to `onChange`. `parseCurrency`
   does exact decimal-string arithmetic (no float multiply) and rounds the
   first dropped digit half away from zero.

Metadata:

```json
{ "field.currency": {
    "name": "priceCents",
    "@currency": "USD",
    "@required": true,
    "children": [ { "view.currency": { "@locale": "en-US" } } ]
}}
```

Consumer:

```tsx
import { formatCurrency } from "@metaobjectsdev/runtime-web";
import { CurrencyInput } from "@metaobjectsdev/react";

formatCurrency(1599, "USD", "en-US");           // "$15.99"
formatCurrency(1599, "JPY", "ja-JP");           // "¥1,599"

<CurrencyInput value={1599} onChange={(c) => setCents(c)} currency="USD" locale="en-US" />
```

See [`features/field-types.md`](../features/field-types.md) for the
metadata-side reference (subtype, attrs, per-port mapping).

## Filter + sort URL grammar

Generated `useEntities` hooks serialize a typed filter object to a
bracketed qs URL via `buildFilterQs`. Server-side route handlers
(TS: `parseFilterParams` in `@metaobjectsdev/runtime-ts/drizzle-fastify`)
parse the qs against a generated `<Entity>FilterAllowlist`.

URL grammar:

```
?filter[<field>][<op>]=<value>&sort=<field>:asc|desc[:insensitive|sensitive]&limit=<N>&offset=<N>
```

Nine operators, gated by field subtype:

| Operator | Strings | Numbers / Dates | Booleans |
|---|---|---|---|
| `eq`, `ne`, `isNull` | yes | yes | yes (eq + isNull) |
| `in`, `like` | yes | `in` only | – |
| `gt`, `gte`, `lt`, `lte` | – | yes | – |

A bare value is sugar for `eq`. `withCount=1` opts into the
`{ rows, total }` list-response envelope.

Client builder:

```tsx
import { buildFilterQs } from "@metaobjectsdev/runtime-web";

buildFilterQs({
  name:      { like: "Asimov%" },
  sort:      "name:asc",
  limit:     25,
  offset:    0,
  withCount: 1,
});
// "filter[name][like]=Asimov%25&sort=name:asc&limit=25&offset=0&withCount=1"
```

**Server-side enforcement.** Every request is validated against the
generated `<Entity>FilterAllowlist` + `<Entity>SortAllowlist`. Unknown
field, disallowed operator, or invalid value → HTTP 400 with a structured
error code. Mark fields `@filterable: true` (and optionally
`@sortable: true`) to opt them in. See
[`features/api-contract.md`](../features/api-contract.md) for the
cross-port grammar definition.

## Per-target output directories

When entities, routes, hooks, and forms need to land in different
packages (model → database package, routes → API app, hooks/forms/grids →
web app), use the `targets` registry. Each target is `{ outDir,
importBase?, outputLayout?, dbImport? }`.

```ts
// metaobjects.config.ts (multi-target)
import { defineConfig } from "@metaobjectsdev/cli";
// Run as shipped, imported from the package (`meta init` wires none). `meta eject <name>`
// copies one into ./codegen/generators/ only when you need to change what it emits.
import { entityFile, queriesFile, routesFile, barrel } from "@metaobjectsdev/codegen-ts/generators";
import { formFile } from "@metaobjectsdev/codegen-ts-react";
import { tanstackQuery, tanstackGrid, tanstackGridHook } from "@metaobjectsdev/codegen-ts-tanstack";

export default defineConfig({
  outDir: "packages/database/src/generated",            // implicit "default" (entity module)
  apiPrefix: "/api",
  targets: {
    web: { outDir: "apps/web/src/generated" },
    api: { outDir: "apps/api/src/generated" },
  },
  // default target needs importBase so cross-target imports resolve:
  entityModuleImportBase: "@acme/database/generated",
  generators: [
    entityFile(),                                       // default target (database package)
    queriesFile(),                                      // default target
    routesFile({       target: "api" }),                // API app
    formFile({         target: "web" }),                // web app
    tanstackQuery({    target: "web" }),                // web app
    tanstackGrid({     target: "web" }),                // web app
    tanstackGridHook({ target: "web" }),                // web app (sibling of .columns)
    barrel(),
  ],
});
```

Cross-target references to the entity module are emitted as extension-less
`importBase` package paths
(`@acme/database/generated/acme/blog/Author`); same-target references stay
relative. With no `targets`, output is byte-identical to a
single-`outDir` project.

Full config reference: `@metaobjectsdev/cli` README, "Multiple output
targets".

## One field, several surfaces — naming a view

A field may declare more than one `view.*` child, and each generated surface reads
the one **named for it**:

| `name` on the view | who reads it |
|---|---|
| `form` | `<Entity>.form.tsx`, and the `<Entity>` descriptor (`label` / `view` / `htmlType` / `step` / `inputMode` / `placeholder` / `rules`) |
| `grid` | `<Entity>.columns.tsx` and the Angular grid — the column's `header` and `meta.view` |

```jsonc
{ "field.enum": { "name": "outcome", "@values": ["PASS", "FAIL"],
    "children": [
      { "view.dropdown": { "name": "form", "@title": "Outcome" } },
      { "view.text":     { "name": "grid", "@title": "Result" } }
    ]
}}
```

The form renders a `<select>`; the grid column renders text and is headed
"Result". Nothing new is registered for this — `name` is a reserved structural
key already legal on every node.

**A field declaring ONE view is unchanged**: that view applies to every surface,
whatever it is named (or unnamed), so existing models need no edit. A `name` is
also how a view is ADDRESSED by `extends` (`Customer.priceCents.display`), and a
lone view keeps working as both.

**Declaring several views and naming none for a surface fails `meta gen`** on any
object without view groups, naming the field, the views it found and the surface it
wanted — so a misspelled surface name (for example `forms` beside `grid`) still fails
rather than falling back silently. On an object that declares `group.views` (such as an
abstract base whose `id` declares role-named views `plain` and `link`), groups select
views by entry (`id` or `id.link`), and when every view is named the first declared view
serves as the field's default. Surface names are `form`, `grid` and `record`.

An owned generator (`meta eject`, see
[own-your-codegen.md](../features/own-your-codegen.md)) that renders a surface of its
own calls `viewForContext(field, "<its surface>")` from `@metaobjectsdev/codegen-ts`
with that name, rather than reading `field.views()[0]`. (Note that `viewForContext` is
codegen-side only: the runtime browser helper `buildGrid()` in `@metaobjectsdev/runtime-web`
still reads `field.views()[0]`.)

## Cell renderer overrides

`<EntityGrid>` routes cell rendering through `CellRendererProvider`, keyed
by the column's `meta.view` — the field's **registered `view.*` subtype**, set by
codegen, so a key that is not a registered subtype can never be selected. Defaults
are `text` / `textarea` / `number` / `date` / `month` / `checkbox` / `hotlink` /
`currency` / `dropdown` / `radio` / `password`. Override per-key without touching
generated code:

```tsx
import { CellRendererProvider, EntityGrid } from "@metaobjectsdev/tanstack";

<CellRendererProvider value={{
  // app-specific link style for emails
  text: (ctx) => <a href={`mailto:${ctx.getValue()}`}>{String(ctx.getValue() ?? "")}</a>,
  // tenant-specific currency locale
  currency: (ctx) => formatCurrency(ctx.getValue() as number, "EUR", "fr-FR"),
}}>
  <EntityGrid {...gridProps} />
</CellRendererProvider>
```

Per-column `cell` always wins; the provider only fills in when a column
has no `cell` set.

Three registered subtypes have no default renderer, on purpose. `view.base` and
`view.web` are abstract roots nothing emits, and `view.hidden` is dropped from the
column set by codegen — "not rendered" means no column, since a blank cell would still
carry a header and a sort target.

`view.image` is the fourth, and it has a helper rather than a default: the field stores
an opaque storage key, so the cell needs the app's `ImageUploadAdapter` to turn it into a
`src`. Close the factory over your adapter and wire it under the `image` key:

```tsx
import { CellRendererProvider, imageCell } from "@metaobjectsdev/tanstack";

<CellRendererProvider value={{ image: imageCell(adapter, { size: 48 }) }}>
  <EntityGrid {...gridProps} />
</CellRendererProvider>
```

`imageCell` renders a square, lazily-loaded thumbnail (`size` px, default 32; `alt`
defaults to `""` — the row carries the meaning, and announcing a storage key would be
worse than announcing nothing). An absent value renders nothing rather than an empty
`<img>`, and a key the adapter cannot resolve renders as the text it is.

## Narrowing what a generator emits

Decide **per generator** what you consume: wire only the generators whose output
you actually import, and narrow one that emits too broadly with its `filter`
option. There is no `@emit*` metadata attribute for this — `@emitTanstack`,
`@emitRoutes`, `@emitForm`, `@emitGrid` and `@emitAngular` were never registered
vocabulary, so `meta verify`, which loads strict, refuses metadata carrying one.
If you have them, `meta upgrade --apply` removes them; see
[`features/migrations/emit-attrs-to-generator-config.md`](../features/migrations/emit-attrs-to-generator-config.md).

```ts
// metaobjects.config.ts — narrow at the generator, not in the metadata
const inAdminApp = (e: MetaObject) => e.name === "Author" || e.name === "Post";

export default defineConfig({
  generators: [
    entityFile(),
    queriesFile(),
    // InternalAudit is written through an audited service, not stock CRUD routes.
    routesFile({ filter: (e) => e.name !== "InternalAudit" }),
    // Only the entities the admin app actually renders get client artifacts.
    tanstackQuery({ filter: inAdminApp }),
    tanstackGrid({ filter: inAdminApp }),
    tanstackGridHook({ filter: inAdminApp }),
    barrel(),
  ],
});
```

A `filter` is ANDed with the generator's built-in gates, so it can only NARROW
what would otherwise emit — never widen it. Narrowing is worth doing: generated
code nothing imports is indistinguishable from generated code that does not
compile, and an unmounted routes file still reads as an invitation to mount the
CRUD surface you decided against.

### Per-subtype grids under TPH

A TPH subtype inherits its base's `layout.dataGrid` via `extends`, but the base's
single polymorphic grid is the default source of truth, so per-subtype grid files
are opt-**IN**. Opting in WIDENS, which a `filter` cannot express — it is a
generator option instead, defaulting to `() => false`:

```ts
const perSubtypeGrid = (e: MetaObject) => e.name === "CouponAuth";

tanstackGrid({ tphSubtypeGrids: perSubtypeGrid }),
tanstackGridHook({ tphSubtypeGrids: perSubtypeGrid }),
```

Pass the **same predicate to both**. `tanstackGridHook()` alone emits a
`<Sub>.grid.ts` whose `<Sub>.columns.tsx` never exists — a dangling
`use<Sub>DefaultGrid()`, and an outright `TS2307` when the inherited layout
carries an `@filter` preset.

## Status across backends

The TS client is **universal**: it consumes any backend that implements
the URL grammar + wire format in
[`features/api-contract.md`](../features/api-contract.md). All five ports
(TS, Java, Kotlin, C#, Python) ship route codegen today, including the
filter/sort querystring — the consumer does not need to hand-write a
controller on any port. See
[`features/api-contract.md`](../features/api-contract.md) for the
per-port route-codegen status table (hand-written examples are also there,
for the rare case where you need a shape the generator doesn't cover).

## Angular 18

> **NOT PUBLISHED — source-only by decision**
> ([ADR-0048](../../spec/decisions/ADR-0048-angular-tier-source-only.md)). The two
> `@metaobjectsdev/angular*` packages build in-repo on their own `0.6.x` line, and
> **neither has ever been released to npm** — `npm i @metaobjectsdev/angular`
> returns a 404. This is a deliberate position, not a pending release: the tier is
> below the published tier's bar — the screens contract (list, form, record, actions)
> is implemented but not yet at parity-proven promotion level, and form codegen predates the
> view-kind dispatch (0.18.0) and image (0.19.0) feature lines (the runtime
> behavioral suite runs under the repo's Bun toolchain via `@angular/compiler` JIT
> and `experimentalDecorators: true`). The ADR carries the full promotion
> checklist; until it is met, everything documented below is accurate about the
> code and reachable by building from `client/web/packages/angular/` +
> `server/typescript/packages/codegen-ts-angular/` and consuming them as local
> workspace packages, not by installing from the registry. The React + TanStack
> tier is the published browser client.

Angular 18 ships as a **second universal browser-side client tier** alongside
the React + TanStack pair. Same architecture — one runtime package
(`@metaobjectsdev/angular`) plus one codegen package
(`@metaobjectsdev/codegen-ts-angular`). Same universality: any backend
implementing the REST contract serves it.

### Two new packages

| Package | Purpose | Key exports |
|---|---|---|
| `@metaobjectsdev/angular` | Angular 18 runtime — standalone components, signals, peer-deps on `@angular/core`, `@angular/common`, `@angular/forms`, `@tanstack/angular-table` | `EntityFetcherToken`, `provideEntityFetcher`, `<mo-currency-input>` (`CurrencyInputComponent`), `<mo-entity-grid>` (`EntityGridComponent`), `CellRendererRegistry`, type `EntityGridColumn`; the screens layer: `defineScreens`, the list, form, record and record-actions controllers, and the list/record view components; re-exports `EntityFetcher`, `GridConfig`, `formatCurrency`, `parseCurrency`, `buildFilterQs` from `runtime-web` |
| `@metaobjectsdev/codegen-ts-angular` | Angular codegen — emits standalone components + signal-based services | `angularServiceFile()`, `angularFormFile()`, `angularRecordFile()`, `angularGridFile()`, `barrel()` |

Narrowing: pass a `filter` to `angularServiceFile()` / `angularFormFile()` /
`angularRecordFile()` / `angularGridFile()` for the entities each should emit. There is no `@emitAngular`
metadata attribute — it was never registered vocabulary, so `meta verify` refuses
metadata carrying it
([migration](../features/migrations/emit-attrs-to-generator-config.md)).

### Wiring `provideEntityFetcher` in `app.config.ts`

Angular DI replaces React context as the fetcher transport. The same
`EntityFetcher` shape (`<T>(path, init?) => Promise<T>`) flows through the
`EntityFetcherToken` injection token.

```ts
// app.config.ts
import { ApplicationConfig } from "@angular/core";
import { provideZoneChangeDetection } from "@angular/core";
import { provideRouter } from "@angular/router";
import { provideEntityFetcher } from "@metaobjectsdev/angular";
import { routes } from "./app.routes";

const fetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(path, {
    ...init,
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} on ${path}`);
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
};

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(routes),
    provideEntityFetcher({ fetcher, baseUrl: "/api" }),
  ],
};
```

### End-to-end: Author entity → service + form + record + grid

Metadata (same `Author` entity as the React examples above):

```jsonc
// metaobjects/meta.blog.json
{ "metadata.root": {
    "package": "acme::blog",
    "children": [
      { "object.entity": {
        "name": "Author",
        "children": [
          { "source.rdb":   { "@table": "authors" } },
          { "field.long":   { "name": "id" } },
          { "field.string": { "name": "name", "@required": true, "@maxLength": 200 } },
          { "field.string": { "name": "bio",  "@maxLength": 2000 } },
          { "field.boolean":{ "name": "active" } },
          { "identity.primary": { "@fields": "id", "@generation": "increment" } },
          { "layout.dataGrid": {
              "name": "default",
              "@columns": ["name", "bio", "active"],
              "@defaultSortField": "name",
              "@defaultSortOrder": "asc",
              "@pageSize": 25
          }}
        ]
      }}
    ]
}}
```

`metaobjects.config.ts` adding the Angular generators:

```ts
import { defineConfig } from "@metaobjectsdev/cli";
// Run as shipped, imported from the package (`meta init` wires none). `meta eject <name>`
// copies one into ./codegen/generators/ only when you need to change what it emits.
import { entityFile, queriesFile, routesFile, barrel } from "@metaobjectsdev/codegen-ts/generators";
import {
  angularServiceFile,
  angularFormFile,
  angularRecordFile,
  angularGridFile,
  barrel as angularBarrel,
} from "@metaobjectsdev/codegen-ts-angular";

export default defineConfig({
  outDir: "packages/database/src/generated",
  apiPrefix: "/api",
  targets: {
    angular: { outDir: "apps/angular-web/src/app/generated" },
  },
  entityModuleImportBase: "@acme/database/generated",
  generators: [
    entityFile(),
    queriesFile(),
    routesFile(),
    angularServiceFile({ target: "angular" }),
    angularFormFile({    target: "angular" }),
    angularRecordFile({  target: "angular" }),
    angularGridFile({    target: "angular" }),
    angularBarrel({      target: "angular" }),
    barrel(),
  ],
});
```

Consumer's Angular component composing the generated service + grid:

```ts
// app.component.ts
import { Component, inject, OnInit } from "@angular/core";
import { CommonModule } from "@angular/common";
import { AuthorGridComponent, AuthorService } from "./generated/acme/blog";

@Component({
  selector: "app-root",
  standalone: true,
  imports: [CommonModule, AuthorGridComponent],
  template: `<author-grid #grid />`,
})
export class AppComponent implements OnInit {
  private readonly authors = inject(AuthorService);

  async ngOnInit() {
    const rows = await this.authors.list({ limit: 25, sort: "name:asc" });
    // hand the rows to the grid component (in real code, signal binding or store)
  }
}
```

### See also

- [`docs/recipes/csharp-angular18.md`](../recipes/csharp-angular18.md) —
  end-to-end recipe for wiring an ASP.NET Minimal API backend (C# 12 / .NET 8)
  to an Angular 18 client built with these packages; covers CORS, dev-server
  ports, and base-URL configuration.

## See also

- [`docs/features/ui-catalog.md`](../features/ui-catalog.md) — the UI
  catalog and component maps
- [`docs/features/screens-shared-file.md`](../features/screens-shared-file.md) —
  shared screen file (`defineScreens`), view groups, lists, actions, and
  `screensRoutes()`
- [`docs/features/screens-pages.md`](../features/screens-pages.md) —
  whole pages: list page, record page, side drawer, related-list tabs, and an
  API with its own routes
- [`docs/features/screens-target-guide.md`](../features/screens-target-guide.md) —
  how to implement the five screen target points in another framework and run
  the target test kit
- [`docs/recipes/screen-events.md`](../recipes/screen-events.md) — order of
  events and browser tests for hand-written screens around generated lists
  and forms
- [`docs/features/api-contract.md`](../features/api-contract.md) — the
  cross-port REST contract this client speaks
- [`docs/features/field-types.md`](../features/field-types.md) — field
  subtype reference (currency, enum, etc.) shared across ports
- [`docs/ports/typescript.md`](typescript.md) — server-side TypeScript
  port (entities, queries, routes, OMDB-style runtime)
- [`CLAUDE.md`](../../CLAUDE.md) — sections "TS package layout", "Codegen
  architecture", "Filter syntax + sort (Project D)", "Source-aware
  entities + projections (Project E)", "Currency (Project F)", and
  "TanStack codegen + metadata-driven grids (Project B)" for the
  authoritative design notes
