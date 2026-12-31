# TanStack web client

`@metaobjectsdev/tanstack` is the browser-side TanStack runtime — TanStack Query
hooks + a TanStack Table grid component. Like the React client it is **universal**:
it consumes any backend (TS / Java / Kotlin / C# / Python) that speaks the
cross-port REST contract. It pairs with `codegen-ts-tanstack`, which emits
`<Entity>.hooks.ts`, `<Entity>.columns.tsx` and `<Entity>.grid.ts` that import from
this package.

## Contents
- Install
- Key exports
- The `EntityFetcher` contract
- Generated hooks (`tanstackQuery()`) — every entity
- Generated grid (`tanstackGrid()` + `tanstackGridHook()`) — **opt-in per entity**
- Cell renderer overrides

## Install

```bash
npm install @metaobjectsdev/tanstack @metaobjectsdev/runtime-web
npm install --save-dev @metaobjectsdev/codegen-ts-tanstack
npm i @tanstack/react-table@^8.21.3
```

Peer-deps: `@tanstack/react-query`, `@tanstack/react-table`. **Pin the react-table
major explicitly** — the registry's `latest` is v9, which removed `useReactTable`
and `getCoreRowModel` (both used by `<EntityGrid>`), so a bare
`npm i @tanstack/react-table` installs a version this package's `^8.20.0` peer range
rejects and poisons every later install in the project with `ERESOLVE`.

## Key exports

| Export | Purpose |
|---|---|
| `<EntityFetcherProvider fetcher={fetcher} baseUrl="/api">` | supplies the single `EntityFetcher` every generated hook reads, plus the base URL it prepends. `baseUrl` is optional (default `""` = same origin at the root); generated hooks emit entity-relative paths. |
| `useEntityPathFetcher()` | reads the fetcher from context and returns one that PREPENDS the provider's `baseUrl` — generated hooks call this, and the path they pass is entity-relative. |
| `useEntityFetcher()` | deprecated alias of the above. The name said "read the fetcher"; it also rewrites every path, so passing an application-absolute path yields `<baseUrl>` + that path and a silent 404. |
| `<EntityGrid>` | opinionated TanStack Table component |
| `<MetaModelProvider>` + `<MetaList>` | runtime list built from the server's `/_meta` model (no generated code); renders on the shared `EntityListView` |
| `<CellRendererProvider>` + `defaultCellRenderers` | renderer overrides keyed by the column's `meta.view` |

## The `EntityFetcher` contract

The client never calls `fetch` directly. Every generated hook delegates to one
fetcher you supply once at the app root:

```ts
// from @metaobjectsdev/runtime-web
export type EntityFetcher = <T>(path: string, init?: RequestInit) => Promise<T>;
```

```tsx
import { EntityFetcherProvider } from "@metaobjectsdev/tanstack";

const fetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(path, {
    ...init,
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} on ${path}`);   // hooks rely on the throw
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
};

export function App() {
  return (
    <EntityFetcherProvider fetcher={fetcher} baseUrl="/api">
      <AuthorList />
    </EntityFetcherProvider>
  );
}
```

The fetcher receives `path` with the provider's `baseUrl` already prepended, attaches
auth per your policy, parses JSON, and **throws on non-2xx** — the hooks depend on
the throw for error state.

The base URL is a deployment fact (a separate API host, a dev proxy, a preview
environment), so it is supplied at runtime and not generated from the server's
`apiPrefix`. The default `""` is right only when the server mounts at the root.

## Generated hooks (`tanstackQuery()`)

Emits `<Entity>.hooks.ts` — 5 hooks for a writable entity (2 for read-only
projections):

| Hook | Verb / Path |
|---|---|
| `useAuthor(id)` | `GET /api/authors/:id` |
| `useAuthors(filter?)` | `GET /api/authors?filter[..]=..&sort=..&limit=N&offset=N` |
| `useCreateAuthor()` | `POST /api/authors` |
| `useUpdateAuthor()` | `PATCH /api/authors/:id` |
| `useDeleteAuthor()` | `DELETE /api/authors/:id` |

Query hooks return `UseQueryResult`; mutation hooks return `UseMutationResult` and
invalidate the entity's query keys so lists re-fetch after writes.

For drop-downs, totals, refresh intervals, list limits, and proxy compression, see <https://github.com/metaobjectsdev/metaobjects/blob/main/docs/features/keeping-lists-small.md>.

`routesFile({ expose })` does not change the hooks. A verb left out of `expose` has no
generated route, so its hook works only if the application serves that path itself.

## Generated grid (`tanstackGrid()`) — **opt-in per entity**

Grid artifacts are the one generator pair that is **not** emitted for every entity.
`tanstackGrid()` emits `<Entity>.columns.tsx` **only for an entity that declares a
`layout.dataGrid` child**; an entity without one gets its `.hooks.ts` and no
columns file at all. That is intended — a grid is a presentation decision about a
particular entity, so declaring one is how you say "this entity is displayed in a
grid"; emitting columns for every entity in the model would be noise. A run that
skips grids for this reason says so in its `meta gen` warnings.

So the minimum to get a grid is a `layout.dataGrid` on the entity:

```jsonc
{ "object.entity": { "name": "Author", "children": [
  // ...fields...
  { "layout.dataGrid": {
      "name": "default",
      "@columns": ["name", "email", "createdAt"],   // ordered; omit for every field but a credential
      "@pageSize": 25,
      "@defaultSortField": "createdAt",
      "@defaultSortOrder": "desc"
  }}
]}}
```

One `layout.dataGrid` → one pair of generated consts, named
`<entity><Grid>Columns` (the `ColumnDef<T>[]`, each carrying `meta.view` for the
renderer registry) and `<entity><Grid>Grid` (the `GridConfig`). The grid's `name`
is capitalized into both, so `"name": "default"` on `Author` yields
`authorDefaultColumns` + `authorDefaultGrid`. Declare several named grids on one
entity and you get several pairs.

### Rendering: pair it with `tanstackGridHook()`

`<EntityGrid>` is **fully controlled** — beyond `columns`/`grid`/`data` it also
requires `rowCount` (`undefined`, or `0` while `isLoading` is true, means the total is
not known yet), a `state` object, and three `onChange` callbacks. Wiring that
by hand (sorting + pagination + column filters + the `withCount=1` query and its
`buildFilterQs` serialization) is a page of boilerplate that the metadata already
describes, so **`tanstackGridHook()` generates it**: add it to the config and each
grid gets a `use<Entity><Grid>Grid()` returning exactly the prop shape
`<EntityGrid>` wants.

```ts
// metaobjects.config.ts
generators: [entityFile(), tanstackQuery(), tanstackGrid(), tanstackGridHook()],
```

```tsx
import { EntityGrid } from "@metaobjectsdev/tanstack";
import { authorDefaultColumns, authorDefaultGrid } from "./generated/Author.columns";
import { useAuthorDefaultGrid } from "./generated/Author.grid";

export function AuthorList() {
  const grid = useAuthorDefaultGrid();   // owns sorting/pagination/filters + the query
  return <EntityGrid {...grid} columns={authorDefaultColumns} grid={authorDefaultGrid} />;
}
```

`tanstackGridHook()` is optional only in the sense that you may own that state
yourself; if you do, supply `data`, `rowCount`, `state`, `onSortingChange`,
`onPaginationChange` and `onColumnFiltersChange` by hand — the hook exists so you
don't have to.

## The whole list: `<Entity>List`

An entity with a `list` view group (`group.views` named `list`) also gets `<Entity>List`: the grid with column
filters, search, sorting by up to three columns, paging, row and bulk actions, CSV and column choice. **Use it
before you write a list page by hand**, and change one part through its hook:

```tsx
import { AuthorList } from "./generated/Author.columns";

<AuthorList paging="more" filter={{ active: true }} rowActions={(row, { defaults }) => defaults} />
```

The hooks are `filter`, `columns`, `cells`, `paging`, `pageSize`, `rowActions`, `toolbar`, `footer`, `onDone`,
`onRowClick`, `emptyState` and `exports`. `exports={["csv"]}` offers a download on that list; it needs `reportExport()`
on the server and a fetcher that returns text for an answer that is not JSON. `useAuthorList()` returns the rows and
state and draws nothing. Settings for every list (`paging`, `pageSizes`, `rowActions`, `state`) go under `grid` in the shared screens file. Row
actions show only when a `list` group names them, unless `grid.rowActions` is `"all"`.

## Model-driven places, menus and routes (`screensRoutes()`)

Wire `screensRoutes()` (from `@metaobjectsdev/codegen-ts-tanstack`) beside `entityFile()`, `formFile()`, `recordFile()`, and `tanstackGrid()` on grouped models (add `tanstackQuery()` and `tanstackGridHook()` when the model has ungrouped entities or hand pages calling generated query hooks) to emit `screens.places.ts` and `screens.routes.tsx` whenever the model declares a `place.page` or an `app.client @shell` frame. Mount `<ScreensApp screens={screens} />` inside `<QueryClientProvider>` and `<EntityFetcherProvider fetcher={screens.fetcher} baseUrl={screens.baseUrl}>`, with `screens = defineScreens<ScreensModel>({ fetcher, baseUrl: "/api", open: webOpen({ create: "panel" }), pages: { ... } })` importing `ScreensModel` from `./generated/screens.places` and `useOpen` / `ScreenRouteProps` / `ScreensApp` from `./generated/screens.routes`. Inside a bound hand page, `const open = useOpen("<place>")` accepts only places that page's `@opens` declares; pass `{ filter }` to open a filtered list or `{ field: value }` to open `<Entity>.create` with start values (which layer over `@default` without leaving create mode). See `docs/features/screens-shared-file.md` and `docs/features/screens-target-guide.md`.

## Whole pages (`webScreens()`)

**Use it before you write a list page, record page, side drawer, tabs or a route table by hand.** One setting turns the
grid, hooks, record, form and page generators on for a set of views:

```ts
import { webScreens } from "@metaobjectsdev/codegen-ts-tanstack";
generators: [entityFile(), ...webScreens({ views: ["Course", "Lesson"], screens: "../screens" })],
```

It writes `<Entity>.pages.tsx`, `screens.table.ts` (`openScreens()`, `ScreenPlace`) and `screens.pages.tsx`
(`<AppPages>`). The application supplies its look, its route names and its fetch call:

```tsx
export const screens = defineScreens<{ places: ScreenPlace }>({
  fetcher: routeFetcher({ routes: { "/courses": { list: (request) => search(request), record: (key) => read(key) } } }),
  open: openScreens({ record: "panel" }),           // a row opens in a drawer, at ?open=<key>
  grid: { paging: "cursor", total: true, table: { chips: true, cards: true } },
  page: { attrs: { title: { className: "title" } } },
});
// <ScreensProvider screens={screens}><AppPages pages={{ "Course.view": MyCoursePage }} /></ScreensProvider>
```

- `routeFetcher()` is for an API that is not the generated REST routes: it gives `list` the filters, search, sort, limit
  and cursor in parts. For the generated routes pass a plain fetcher.
- `grid.total` asks a cursor list's total in the same request, for "1–50 of 65".
- Change one page through its slots (`facts`, `leadActions`, `tabs`, `lists`, `extras`, `omit`, `look`), not by copying it.
- A page part with a `className` or `style` of its own loses the built-in style of that part.
- No page is written for a part the run does not write: `forms: false` means no New and no Edit.

Guide: `docs/features/screens-pages.md`. React only.

## Cell renderer overrides

`<EntityGrid>` routes rendering through `CellRendererProvider`, keyed by `meta.view` —
which is the field's **registered `view.*` subtype** (`text` / `textarea` / `number` /
`date` / `month` / `checkbox` / `hotlink` / `currency` / `dropdown` / `radio` /
`password`), so a key that is not a registered subtype can never be selected. Override a
key without touching generated code; per-column `cell` always wins, the provider fills in
otherwise.

A `field.timestamp` declares `view.date` and renders date-only by default. To show the
time as well, override the `date` key — there is no `view.datetime` subtype.

```tsx
import { CellRendererProvider } from "@metaobjectsdev/tanstack";
import { formatCurrency } from "@metaobjectsdev/runtime-web";

<CellRendererProvider value={{ currency: (ctx) => formatCurrency(ctx.getValue() as number, "EUR", "fr-FR") }}>
  <EntityGrid {...gridProps} />
</CellRendererProvider>
```

`view.image` has no default renderer and needs one wired: the field stores an opaque
storage key, so the cell needs the app's `ImageUploadAdapter` to resolve a `src`. Close
`imageCell` over your adapter — it is exported from this same package, so this costs no
extra dependency.

```tsx
import { CellRendererProvider, imageCell } from "@metaobjectsdev/tanstack";

<CellRendererProvider value={{ image: imageCell(adapter, { size: 48 }) }}>
  <EntityGrid {...gridProps} />
</CellRendererProvider>
```

`view.base`, `view.web` and `view.hidden` have no renderer either, and want none —
the first two are abstract roots nothing emits, and a `view.hidden` field is dropped
from the column set entirely (a blank cell would still carry a header and a sort target).
