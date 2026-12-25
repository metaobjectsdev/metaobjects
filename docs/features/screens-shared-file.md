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
| `UiCatalogProps` (catalog v1), `defaultComponents` | `runtime-web`, `react` | Extends catalog v0 with `Frame` (receiving typed `menu` data), `Record`, `RelatedList`, `Action`, `ChoicePicker`, and `Notice`, and fixes `UiDataGridProps` to include `actions` and `emptyState`. Existing v0 component maps compile and draw unchanged. |
| `ScreensProvider`, `useScreens`, `createUseOpen` | `react` | Wires the shared file into a React tree and exposes a model-typed `useOpen('<place>')` hook that only accepts places that page is declared to open. |

## See also

- [`docs/features/ui-catalog.md`](ui-catalog.md) — UI component catalog and component maps
- [`docs/features/api-contract.md`](api-contract.md) — cross-port REST list filter, sort, pagination and error contract
