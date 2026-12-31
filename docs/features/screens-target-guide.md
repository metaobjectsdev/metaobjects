# Screens target guide

How to implement MetaObjects screens in another UI framework (Vue, Svelte, Solid, native
mobile, desktop, voice, or an in-house shell). Every screen rule that does not depend on a
framework lives once in `@metaobjectsdev/runtime-web` (zero React, zero Angular, zero Node
imports, browser-bundleable). A target implements **five points** on top of it, and nothing
else.

React with TanStack (`@metaobjectsdev/react` + `@metaobjectsdev/tanstack`, wired by
`codegen-ts-react` + `codegen-ts-tanstack`) is the reference implementation. Angular 18
(`@metaobjectsdev/angular` + `codegen-ts-angular`, source-only per ADR-0048) is the second
implementation. For the shared screen file (`defineScreens`), component catalog, and event
ordering, see [`screens-shared-file.md`](screens-shared-file.md),
[`ui-catalog.md`](ui-catalog.md), and [`screen-events.md`](../recipes/screen-events.md).

## What is TypeScript-only today

| Layer | Ports | Notes |
|---|---|---|
| Metamodel vocabulary (`group.views`, `place.page`, `@opens`, `@confirm`, validators under `view.*`), `groupViews`, `takesInput`, `screenMap`, `ERR_GROUP_VIEW_*`, `ERR_PLACE_UNRESOLVED`, `/_meta`, and the REST API contract | All six (TypeScript, C#, Java, Kotlin, Python, Rust) | Every backend language serves the exact same HTTP contract and model helpers. |
| `@metaobjectsdev/runtime-web` (shared target contract + target test kit) | TypeScript / JavaScript | Browser-bundleable, framework-free. |
| Reference client tier (`@metaobjectsdev/react`, `@metaobjectsdev/tanstack`, `formFile`, `recordFile`, `screensModelFile`, `tanstackQuery`, `tanstackGrid`, `tanstackGridHook`, `screensRoutes`, `screensPages`) | TypeScript only | Universal browser client: talks to any of the six backends. |
| Second client tier (`@metaobjectsdev/angular`, `angularFormFile`, `angularRecordFile`, `angularGridFile`, `angularServiceFile`) | TypeScript only (source-only, ADR-0048) | Implements all five points at runtime; does not yet ship an Angular equivalent of `screensRoutes()` or of the [whole pages](screens-pages.md). |
| `meta verify` screen advisories (`WARN_PLACE_UNREACHABLE`, `WARN_PLACE_NO_COMPONENT`) and `screenMapFile()` | TypeScript CLI (`meta`) | `ERR_PLACE_UNRESOLVED` runs at load in all six ports. |

A target outside JavaScript (native mobile, desktop, voice) reads `group.views` and
`place.page` through its own language's loader and `groupViews`, and speaks the same REST
contract ([`api-contract.md`](api-contract.md)). Voice and 3D targets need points 1, 2, and
5 only.

---

## The five points a target implements

### 1. `open(place)` for the five kinds of place

A place is a generated name (`Order.list`, `Order.view`, `Order.create`, `Order.update`,
`today`), never a hard-coded URL. A target implements navigation for the **five place kinds**
(`PlaceKind = "list" | "record" | "create" | "update" | "page"`). A nested step (`place`
inside a `place`) is drawn by its parent page and has no address of its own.

**Filters and create start values travel in the address.** A link to a list carries its
filter in the query string (`filter[field][op]=value`), decoded into `ResolvedPlace.filter`
and combined with any grid `@filter` preset via `combineFilters` (never replacing the preset).
A link to a create form (such as **New** on a related list) carries start values in the query
string, decoded into `ResolvedPlace.values` and layered above model `@default` values via
`mergeFormDefaults` while staying in `"create"` mode.

- **`@metaobjectsdev/runtime-web` types and functions:**
  `Place`, `PlaceKind`, `RecordKey`, `OpenPresentation`, `OpenOptions`, `PlaceValues`,
  `OpenFn`, `OpensMap`, `ScopedOpen`, `UseOpenHook`, `ResolvedPlace`, `AddressAdapter`,
  `MemoryAddressAdapter`, `WebOpenOptions`, `WebOpen`, `webOpen`, `scopeOpen`,
  `memoryAddress`, `browserAddress`, `parsePlaceName`, `encodeRecordKey`, `decodeRecordKey`,
  `collectionSegmentFor`, `buildFilterQs`, `combineFilters`, `mergeFormDefaults`.

**Reference (React + TanStack):** `screensRoutes()` wires `webOpen` over `browserAddress()`
(or `memoryAddress()` in tests), exposes a model-typed `useOpen(from)` via `createUseOpen`,
passes `resolved.filter` to lists (combined via `combineFilters`), and passes
`resolved.values` as `initialValues` to create forms:

```tsx
import {
  combineFilters,
  defineScreens,
  memoryAddress,
  mergeFormDefaults,
  webOpen,
} from "@metaobjectsdev/runtime-web";
import { ScreensProvider, createUseOpen } from "@metaobjectsdev/react";

type AppPlace = "today" | "Order.list" | "Order.view" | "Order.create" | "Order.update";
type AppOpens = { today: "Order.list" | "Order.create" };

export const useOpen = createUseOpen<AppPlace, AppOpens>();

const address = memoryAddress("/");
export const open = webOpen<AppPlace>({
  address,
  record: "page",
  create: "panel",
  paths: { today: "/" },
});

// List filter and create start values round-trip through the address:
open("Order.list", undefined, { filter: { status: "open" } });
const listFilter = combineFilters({ status: "pending" }, open.parse(address.current())?.filter);

open("Order.create", undefined, { customerId: 7, rush: true });
const rawStart = open.parse(address.current())?.values ?? {};
const createStart = mergeFormDefaults(
  { status: "draft", rush: false },
  undefined,
  {
    ...rawStart,
    ...(typeof rawStart.customerId === "string" ? { customerId: Number(rawStart.customerId) } : {}),
    ...(typeof rawStart.rush === "string" ? { rush: rawStart.rush === "true" } : {}),
  },
);
```

**Second target (Angular):** `provideScreens` supplies `ScreensToken`, `scopeAngularOpen`
narrows `screens.open` to a place's declared `@opens`, `EntityListController` composes
`filter` with `combineFilters`, and `WholeFormController` applies `initialValues` with
`mergeFormDefaults`:

```ts
import { defineScreens, memoryAddress, webOpen } from "@metaobjectsdev/runtime-web";
import { provideScreens, scopeAngularOpen } from "@metaobjectsdev/angular";

const screens = defineScreens({
  fetcher: async <T,>() => ({} as T),
  baseUrl: "/api",
  open: webOpen<"today" | "Order.list">({ address: memoryAddress("/"), paths: { today: "/" } }),
});

export const appProviders = [...provideScreens(screens)];
const openFromToday = scopeAngularOpen<"today" | "Order.list", { today: "Order.list" }, "today">(
  screens,
  "today",
);
openFromToday("Order.list", undefined, { filter: { status: "open" } });
```

---

### 2. The parts

A target provides eight screen parts: **form**, **record**, **list**, **related list**,
**action** (confirm, input form, result display, refusal), **choice picker**, **menu**, and
**frame**. All state machines, request formatting, validation diffing, and draft storage live
in `@metaobjectsdev/runtime-web` so a new target only draws UI and binds events.

- **`@metaobjectsdev/runtime-web` types and functions:**
  - **Catalog contracts:** `UI_CATALOG_VERSION`, `UI_CATALOG_COMPONENTS`, `UiCatalogProps`,
    `UiFormProps`, `UiRecordProps`, `UiDataGridProps`, `UiRelatedListProps`, `UiActionProps`,
    `UiChoicePickerProps`, `UiFrameProps`, `UiMenuItem`, `UiBreadcrumbItem`, `UiNoticeProps`,
    `UiPageProps`, `UiPanelProps`.
  - **Form state & saves:** `openSlot`, `edit`, `rebase`, `applyDraft`, `saved`, `patchOf`,
    `toStoredDraft`, `parseStoredDraft`, `normalizeFormBlanks`, `runSave`, `pruneSavedDraft`,
    `forgetSaved`, `buildIfMatchHeaders`, `evaluateDependentFields`,
    `stripHiddenDependentValues`, `extractServerFormError`, `sessionDraft`.
  - **List state, filters & export:** `GridState`, `GridStateAdapter`, `createGridState`,
    `normalizeGridState`, `gridStateToListQuery`, `addressState`, `localStorageState`,
    `orderGridColumns`, `draftToFilter`, `readDraft`, `escapeLikeLiteral`, `rulesFor`,
    `saveExport`.
  - **Actions & cross-part refresh:** `ScreenActionSpec`, `ActionInput`, `ActionOpensSpec`,
    `isActionOffered`, `sendAction`, `actionLabel`, `actionDone`, `actionRefusal`,
    `actionFormError`, `actionResultLines`, `openAfterAction`, `readAgainOnConflict`,
    `recordsChanged`, `onRecordsChanged`, `recordKeyOf`.
  - **References & choice picker:** `MAX_REFERENCE_BATCH_SIZE`, `chunkReferenceIds`,
    `buildReferenceBatchUrl`, `fetchReferenceRows`, `formatChoiceOption`, `formatChoiceLabel`,
    `formatChoiceValue`.

**Reference (React + TanStack):** `defaultComponents` (`@metaobjectsdev/react`) draws `Form`,
`Record`, `RelatedList`, `Action`, `ChoicePicker`, `Notice`, `Page`, `Panel`, and `Frame`;
`defaultDataGrid` and `<EntityListView>` (`@metaobjectsdev/tanstack`) draw lists. Headless
hooks (`useWholeEntityForm`, `useRecordData`, `useRelatedListData`, `useRecordActions`,
`useEntityListData`) bind the `runtime-web` helpers into React state:

```tsx
import { defaultComponents, RecordRelatedListSection, useRecordActions } from "@metaobjectsdev/react";
import { EntityListView, defaultDataGrid } from "@metaobjectsdev/tanstack";

// The app component map plugs into `defineScreens({ parts })` and `<ScreensApp>`:
export const parts = { ...defaultComponents, DataGrid: defaultDataGrid };
```

**Second target (Angular):** `@metaobjectsdev/angular` wraps the same `runtime-web` helpers in
signal-based controllers paired with standalone view components:

- Form: `WholeFormController` + `<mo-whole-form>` (`WholeFormViewComponent`)
- Record & related list: `RecordController`, `RelatedListController`,
  `ReferenceBatchController` + `<mo-entity-record>` (`EntityRecordViewComponent`)
- List: `EntityListController` + `<mo-entity-list>` (`EntityListViewComponent`) and
  `<mo-entity-grid>` (`EntityGridComponent`)
- Action: `RecordActionsController`
- Choice picker: `ReferencePickerController`
- Menu and frame: `<mo-frame>` (`FrameComponent`) + `filterMenuItems`

```ts
import {
  EntityListController,
  FrameComponent,
  RecordActionsController,
  RecordController,
  ReferencePickerController,
  WholeFormController,
} from "@metaobjectsdev/angular";
```

---

### 3. A drawing for each `view.*` type on `form`, `grid`, and `record`

Every field's view is resolved once for the surface drawing it: `form`, `grid`, or `record`.
Custom app-wide drawings in `defineScreens({ draw })` run first (`{ cell }` also covers
`grid`). Without an override, built-in views fall back to `formatFieldValue` (arrays never hit
scalar formatters; date-only `YYYY-MM-DD` stays on its calendar day across time zones;
non-finite currency formats as `""`; `null` checkbox formats as `"No"`), and unknown app-owned
views (`view.<name>`) fall back to plain text.

- **`@metaobjectsdev/runtime-web` types and functions:**
  `DrawSurface`, `BuiltinDrawKey`, `DrawContext`, `DrawRenderer`, `DrawSurfaces`,
  `DrawBinding`, `ScreenDraw`, `resolveDraw`, `formatFieldValue`, `formatCurrency`,
  `parseCurrency`, `minorUnitsFor`, `currencyDecimalSeparator`, `timestampInputValue`,
  `timestampWireValue`.
- **Codegen surface selector (`@metaobjectsdev/codegen-ts/engine`):**
  `viewForContext(field, surface, owner)` with `VIEW_CONTEXT_FORM`, `VIEW_CONTEXT_GRID`, and
  `VIEW_CONTEXT_RECORD`.

**Reference (React + TanStack):**

```tsx
import type { ReactNode } from "react";
import type { DrawRenderer, ScreenDraw } from "@metaobjectsdev/runtime-web";
import { renderRecordFieldValue } from "@metaobjectsdev/react";
import { EntityGrid } from "@metaobjectsdev/tanstack";

const draw: ScreenDraw<string, DrawRenderer<any, ReactNode>> = {
  badge: {
    cell: (v) => <span className="badge">{String(v)}</span>,
    record: (v) => <strong className="badge">{String(v)}</strong>,
    form: (v) => <output>{String(v)}</output>,
  },
};

// Record surface: consults `draw` on "record", else `formatFieldValue`.
const rendered = renderRecordFieldValue(draw, "badge", "paid", { field: "status" });
// Grid surface: `<EntityGrid draw={draw} ... />` consults `draw` on "grid" (falling back to "cell").
```

**Second target (Angular):**

```ts
import type { DrawRenderer, ScreenDraw } from "@metaobjectsdev/runtime-web";
import { resolveGridCellValue, resolveRecordFieldValue } from "@metaobjectsdev/angular";

const draw: ScreenDraw<string, DrawRenderer<any, unknown>> = {
  badge: { cell: (v) => `CELL:${String(v)}`, record: (v) => `REC:${String(v)}` },
};

const recordVal = resolveRecordFieldValue(draw, "badge", "paid", { field: "status" });
const gridCell = resolveGridCellValue(draw, "status", { view: "badge" }, "paid", {});
```

---

### 4. The five states

Every part that reads data reports one of the five closed states in `PART_STATES`:

| State | Meaning | Typical HTTP trigger |
|---|---|---|
| `reading` | Request in flight (optionally keeping previous `data`) | Pending promise |
| `ready` | Data arrived (`data: T`) | `200` |
| `gone` | Record does not exist | `404` / `not_found` |
| `refused` | Policy, auth, conflict, or validation refused the request (`reason`) | `401`, `403`, `405`, `409`, `400`, `422` |
| `failed` | Unexpected network or server failure (offer Retry) | `5xx` or thrown `Error` |

- **`@metaobjectsdev/runtime-web` types and functions:**
  `PART_STATES`, `PartStatus`, `PartState`, `PartErrorState`, `PartRefusalReason`,
  `PartValidationIssue`, `FetchResultLike`, `NO_FETCHER_MESSAGE`, `partStateFromError`,
  `partStateFromResult`, `toPartState`.

**Reference (React + TanStack):** `useRecordData` and `<RecordStateNotice>` in
`@metaobjectsdev/react` (and `<EntityListView>` in `@metaobjectsdev/tanstack`):

```tsx
import { RecordStateNotice, useRecordData } from "@metaobjectsdev/react";

function OrderHeader({ id }: { id: number }) {
  const { state, record } = useRecordData<{ id: number; orderNumber: string }>("/orders", id);
  if (state.status !== "ready") return <RecordStateNotice state={state} entity="Order" />;
  return <h1>{record?.orderNumber}</h1>;
}
```

**Second target (Angular):** `RecordController` (and `RelatedListController`,
`EntityListController`) paired with `resolvePartNotice`:

```ts
import { RecordController, resolvePartNotice } from "@metaobjectsdev/angular";
import type { EntityFetcher } from "@metaobjectsdev/runtime-web";

async function loadNotice(fetcher: EntityFetcher, id: number): Promise<string> {
  const ctrl = new RecordController<{ id: number; orderNumber: string }>("/orders", { fetcher });
  await ctrl.load(id);
  const state = ctrl.state();
  ctrl.destroy();
  return state.status === "ready" ? state.data.orderNumber : resolvePartNotice(state, "Order", "view").message;
}
```

---

### 5. `words`

All visible wording — page titles, descriptions, empty messages, field labels, hints,
placeholders, enum labels, action labels, confirm sentences, done/pending notices, and
declared error refusals — resolves through `words`. Entries that run with a record accept a
function of that typed record; recordless entries accept plain text only. Switching languages
means supplying a second `WordsTable`.

- **`@metaobjectsdev/runtime-web` types and functions:**
  `WordsTable`, `WordValue`, `WordsLookup`, `CreateWordsOptions`, `createWords`,
  `humanizeWord`, `lookupWordOverride`, `GroupWordKey`, `FieldWordKey`, `EnumWordKey`,
  `ActionWordKey`, `RecordlessWordKey`.

**Reference (React + TanStack):** `<ScreensProvider screens={frScreens}>` switches every
generated list, form, and record at once; custom parts look up overrides with
`resolveScreenWord` (`@metaobjectsdev/react`) or `createWords` (`@metaobjectsdev/runtime-web`):

```ts
import { createWords, type WordsTable } from "@metaobjectsdev/runtime-web";

const en: WordsTable = {
  "Order.list.empty": "No orders yet.",
  "Order.delete.confirm": (o) => `Delete order ${(o as { id: number }).id}?`,
};
const fr: WordsTable = {
  "Order.list.empty": "Aucune commande pour le moment.",
  "Order.delete.confirm": (o) => `Supprimer la commande ${(o as { id: number }).id} ?`,
};

const t = createWords({ words: en, locales: { fr } });
t("Order.delete.confirm", { id: 7 });                // "Delete order 7?"
t.forLocale("fr")("Order.delete.confirm", { id: 7 }); // "Supprimer la commande 7 ?"
```

**Second target (Angular):** `provideScreens` supplies `screens.words` through `ScreensToken`,
and controllers expose `setWords(nextWords)` to switch languages reactively without remounting.

---

## Running the target test kit

`@metaobjectsdev/runtime-web/target-test-kit` exports a framework-free test kit that checks
all five points against your target's adapter. It has no framework or test-runner dependencies
and works inside `bun:test`, Vitest, Jest, or `node:test`.

- **Exports:** `TARGET_KIT_POINTS`, `runScreensTargetKit`, `assertScreensTargetKit`,
  `ScreensTargetAdapter`, `ScreensTargetOpenAdapter`, `ScreensTargetPartsAdapter`,
  `ScreensTargetDrawAdapter`, `ScreensTargetStatesAdapter`, `ScreensTargetWordsAdapter`,
  `TargetKitPoint`, `TargetKitCheckResult`, `TargetKitReport`.

```ts
import { assertScreensTargetKit, type ScreensTargetAdapter } from "@metaobjectsdev/runtime-web/target-test-kit";

// Wire your target's implementation of each of the five points:
const adapter: ScreensTargetAdapter = {
  open: { /* createOpen, scopeOpen?, combineListFilter, applyCreateStartValues */ },
  parts: { /* form, record, list, relatedList, action, choicePicker, frame */ },
  draw: { /* drawValue on "form" | "grid" | "record" */ },
  states: { /* probeState for reading, ready, gone, refused, failed */ },
  words: { /* resolveWord for static overrides, record functions, defaults, second language */ },
};

const report = await assertScreensTargetKit(adapter);
```

See the working adapters in this repository:
- React: `client/web/packages/react/test/screens-target-kit.test.tsx`
- TanStack: `client/web/packages/tanstack/test/screens-target-kit.test.tsx`
- Angular: `client/web/packages/angular/test/screens-target-kit.test.ts`

Omitting any point (or breaking any check inside a point) causes `assertScreensTargetKit` to
throw with the exact failing point and check id.

## `meta verify` checks and advisories

When a model declares places and frames, `meta verify` checks the screen map alongside your
other drift gates (full details in
[`screens-shared-file.md#screen-map-docs-site-screens-page-and-meta-verify-advisories`](screens-shared-file.md#screen-map-docs-site-screens-page-and-meta-verify-advisories)):

| Code | Severity | Meaning |
|---|---|---|
| `ERR_PLACE_UNRESOLVED` | Error (fails load and build, all six ports) | An `@opens` names a place that does not exist, or an abstract / sourceless object. |
| `WARN_PLACE_UNREACHABLE` | Advisory (exit 0, `meta verify`) | A place on the screen map that no arrow reaches from any `app.client @shell` frame (advisory because a page may be opened only from an outside link such as an email). |
| `WARN_PLACE_NO_COMPONENT` | Advisory (exit 0, `meta verify`) | A written `place.page` (not a frame, nested step, or pure menu section) with no component bound in `defineScreens({ pages })`. |

Both advisories appear in `meta verify` human output and in `meta verify --format json` under
`antiPatterns.rows`, and can be baselined or declined with `verify.antiPatternIgnore` like any
other advisory.

## See also

- [`screens-shared-file.md`](screens-shared-file.md) — shared screen file (`defineScreens`),
  view groups, lists, actions, `screensRoutes()`, and `screenMapFile()`
- [`ui-catalog.md`](ui-catalog.md) — UI catalog v0 and v1 component contracts
- [`../recipes/screen-events.md`](../recipes/screen-events.md) — seven-step order of events
  and four-point browser test checklist
- [`../ports/typescript-client.md`](../ports/typescript-client.md) — React + TanStack and
  Angular 18 setup
