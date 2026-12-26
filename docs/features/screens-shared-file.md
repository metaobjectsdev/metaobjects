# Shared screen file (`defineScreens`, TypeScript)

An application writes **one shared file** (`screens.ts`) that says how its screens behave on
the web target: transport, permissions, how places open, page overrides, UI parts, app-wide
value drawings, list and form defaults, and wording. The metadata stays semantic; everything
target-specific lives in this file.

The pure types and helpers live in `@metaobjectsdev/runtime-web` (zero React imports,
browser-bundleable). The React component map defaults and context hook (`defaultComponents`,
`ScreensProvider`, `createUseOpen`) live in `@metaobjectsdev/react`, and `defaultDataGrid`
lives in `@metaobjectsdev/tanstack`.

## Example

```tsx
import {
  addressState,
  createWords,
  defineScreens,
  sessionDraft,
  webOpen,
  type EntityFetcher,
} from "@metaobjectsdev/runtime-web";
import { createUseOpen, defaultComponents, type UiComponentMap } from "@metaobjectsdev/react";
import { defaultDataGrid } from "@metaobjectsdev/tanstack";
import type { WorkshopOpens, WorkshopPlace, WorkshopScreensModel, WorkshopWordKey, WorkOrder } from "./generated/screens-model";
import { TodayPage } from "./pages/TodayPage";
import { WorkOrdersPage } from "./pages/WorkOrdersPage";

const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(path, init);
  if (!res.ok) throw Object.assign(new Error(res.statusText), { status: res.status, body: await res.json().catch(() => undefined) });
  return res.json() as Promise<T>;
};

const appParts: UiComponentMap = { ...defaultComponents, DataGrid: defaultDataGrid };

export const screens = defineScreens<WorkshopScreensModel>({
  fetcher,
  baseUrl: "/api",
  can: (permission) => session.has(permission),
  open: webOpen<WorkshopPlace>({ record: "page", create: "panel" }),
  pages: {
    today: { path: "/", component: TodayPage },
    "WorkOrder.list": WorkOrdersPage,
    "Customer.list": { path: "/clients" },
  },
  parts: appParts,
  draw: {
    timestamp: (v: string) => new Date(v).toLocaleDateString(),
    badge: { cell: (v: string) => <span className="badge">{v}</span> },
  },
  grid: {
    paging: "more",
    pageSizes: [25, 50, 100],
    exports: ["csv"],
    state: addressState(),
    rowActions: "all",
  },
  form: { draft: sessionDraft(), warnUnsaved: true },
  words: {
    "WorkOrder.delete.confirm": (w) => `Delete "${w.title}"?`,
    "WorkOrder.status.in_progress": "In progress",
  },
});

export const useOpen = createUseOpen<WorkshopPlace, WorkshopOpens>();
export const t = createWords<WorkshopWordKey, { WorkOrder: WorkOrder }>({ words: screens.words });
```

## What each piece does

| Export | Package | Purpose |
|---|---|---|
| `defineScreens<M>(config)` | `runtime-web` | Identity helper that type-checks the ten fields (`fetcher`, `baseUrl`, `can`, `open`, `pages`, `parts`, `draw`, `grid`, `form`, `words`). Only `fetcher` is required. There is no `menu` key (the menu is the frame's `opens` in the model) and no `places` key (`pages` binds a place to its component and optional address). |
| `Place<P>`, `RecordKey`, `webOpen`, `scopeOpen` | `runtime-web` | Typed place names (`today`, `WorkOrder.list`, `WorkOrder.create`), single or multi-field composite keys, and router-free navigation (`open(place, key?, values?)`, `open.href`, `open.parse`) over an `AddressAdapter` (`browserAddress` / `memoryAddress`). List filters travel in the address in the list API's bracketed `qs` form (`filter[...]=...`). |
| `GridState`, `addressState`, `localStorageState` | `runtime-web` | One typed grid state (sort keys, filters, search, page or cursor marker, page size, hidden columns, column order, selection) and two persistence adapters. Older stored states always read with defaults, and future optional fields (saved views, pinned/resized columns) extend the shape without breaking stored snapshots. |
| `PartState<T>`, `partStateFromResult`, `partStateFromError`, `toPartState` | `runtime-web` | The five states every part reports (`reading`, `ready`, `gone`, `refused`, `failed`), derived from a fetcher answer or query result. |
| `createWords`, `WordsTable` | `runtime-web` | Typed lookup for `<Object>.<group>.title\|description\|empty`, `<Object>.<field>.label\|hint\|placeholder`, `<Object>.<field>.<enum>`, and `<Object>.<action>.label\|confirm\|done\|pending\|<error>` with text or record-function values, `@title`/`@description` model defaults, humanized fallbacks, and second-language tables (`locales` / `forLocale` / `withTable`). |
| `UiCatalogProps`, `defaultComponents` | `runtime-web`, `react` | The catalog's v1 parts (`Frame`, `Record`, `RelatedList`, `Action`, `ChoicePicker`, `Notice`) are listed in [`ui-catalog.md`](ui-catalog.md#catalog-v1). `defaultComponents` draws them by default. |
| `ScreensProvider`, `useScreens`, `createUseOpen` | `react` | Wires the shared file into a React tree and exposes a model-typed `useOpen('<place>')` hook that only accepts places that page is declared to open. |
| `screensRoutes()` (`screens-routes`) | `codegen-ts-tanstack` | Generates `screens.places.ts` and `screens.routes.tsx`: typed places (`Place`, `RoutePlace`, `StepPlace`), `PlaceOpens`, `AppPermission`, `ScreenWordKey`, `ScreensModel`, `PLACE_PATHS`, `PLACE_WORDS`, `MENUS` per `app.client @shell`, `canOpen(place, can)`, `buildMenu()`, `landingPlace()`, typed `useOpen`, and `<ScreensApp>` routes. |

## Generating places, menus, `canOpen`, and routes (`screens-routes`)

Wire `screensRoutes()` from `@metaobjectsdev/codegen-ts-tanstack` in `metaobjects.config.ts`
(or eject it with `meta eject screens-routes`).

- **Inert without places or frames.** When a model declares no written `place.page` and no
  `app.client @shell` frame, `screensRoutes()` emits no files, so existing models generate
  byte-for-byte what they did before.
- **Places and steps.** Every concrete drawn entity gets `.list`, `.view`, `.create`, and
  `.update` (plus any extra screen groups extending them); a projection gets `.list` and
  `.view` only. Top-level written `place.page` nodes are addressable `RoutePlace`s; nested
  step places (`kind: "step"`) stay on the map and in `PlaceOpens` for step transitions,
  with no URL address and no component binding in `screens.pages`.
- **Addresses.** Derived from the same REST collection path (`@collectionName` / `restPath`)
  the route generators use. Override any address in `screens.pages`
  (`"Customer.list": { path: "/clients" }`). `open.href` produces real `<a href>` links and
  outside deep links (e.g. `/work_orders/1`) resolve directly to the record. No extra router
  dependency is required: routing runs over `webOpen`'s `AddressAdapter`.
- **Menu and multiple fronts.** Each `app.client @shell` produces its own ordered menu under
  `MENUS[frame]` from the frame place's `@opens` list. An unbound written place that opens
  other places renders as a menu section; a written place bound to a component in `pages`
  renders as a link. Two `app.client` fronts produce two menus. `landingPlace()` selects the
  first menu entry the person may open.
- **Permissions (`canOpen`) — the server stays the real guard.** `canOpen(place, screens.can)`
  evaluates the model's derived CRUD permissions (`api.guard`, `crudPermission`, append-only
  rules) and the app's `can` predicate. Disallowed entries (and empty sections) are omitted
  from the menu, and visiting a disallowed address renders a `"Not allowed"` notice.
  **`canOpen` is a client-side UX guard only — the server remains the authoritative access
  control and must enforce every permission on its own routes.**
- **Typed `useOpen` and `pages`.** `useOpen("<place>")` accepts only the places that place is
  declared to open, and `defineScreens<ScreensModel>({ pages })` accepts only addressable
  `RoutePlace` names. Undeclared moves, missing place names, steps, and projection write
  places all fail to compile.
- **Words and routes.** `PLACE_WORDS` seeds `<place>.title` from `@title` (else humanized
  name) and `<Object>.<group>.title` from the object's name (plural for `list`), overridable
  through `screens.words`. `<ScreensApp>` renders bound components from `screens.pages` or
  the generated list, record, create, and update screens with all free arrows (row → record,
  list → create, record → edit, saved → record, deleted → list). Pass
  `screensRoutes({ derivedScreens: "custom" })` when an app draws derived screens through a
  runtime `renderDerived` callback instead of per-entity generated UI files (as
  `examples/dynamic-grid` does).

## See also

- [`docs/features/ui-catalog.md`](ui-catalog.md) — UI component catalog and component maps
- [`docs/features/api-contract.md`](api-contract.md) — cross-port REST list filter, sort, pagination and error contract
