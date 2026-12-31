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
import { defaultComponents, type UiComponentMap } from "@metaobjectsdev/react";
import { defaultDataGrid } from "@metaobjectsdev/tanstack";
import type {
  RoutePlace,
  ScreenWordKey,
  ScreenWordRecords,
  ScreensModel,
} from "./generated/screens.places";
import { TodayPage } from "./pages/TodayPage";
import { WorkOrdersPage } from "./pages/WorkOrdersPage";

const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(path, init);
  if (!res.ok) throw Object.assign(new Error(res.statusText), { status: res.status, body: await res.json().catch(() => undefined) });
  // A delete answers 204 with no body, and a CSV download answers text.
  const isJson = res.headers.get("content-type")?.includes("json") === true;
  return (res.status === 204 ? undefined : isJson ? await res.json() : await res.text()) as T;
};

const appParts: UiComponentMap = { ...defaultComponents, DataGrid: defaultDataGrid };

export const screens = defineScreens<ScreensModel>({
  fetcher,
  baseUrl: "/api",
  can: (permission) => session.has(permission),
  open: webOpen<RoutePlace>({ record: "page", create: "panel" }),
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
    state: addressState(),
    rowActions: "all",
  },
  form: { draft: sessionDraft(), warnUnsaved: true },
  words: {
    "WorkOrder.delete.confirm": (w) => `Delete "${w.title}"?`,
    "WorkOrder.status.in_progress": "In progress",
  },
});

export const t = createWords<ScreenWordKey, ScreenWordRecords>({ words: screens.words });
```

Import `ScreensModel`, `RoutePlace`, `ScreenWordKey`, and `ScreenWordRecords` from
`./generated/screens.places` when using `screensRoutes()` (which also exports the model-typed
`useOpen` hook and `<ScreensApp>` from `./generated/screens.routes`). If you use app-owned
`view.<name>` subtypes without `screensRoutes()`, import `ScreensModel` from
`./generated/screens-model` (emitted by `screensModelFile()`).

## What each piece does

| Export | Package | Purpose |
|---|---|---|
| `defineScreens<M>(config)` | `runtime-web` | Identity helper that type-checks the ten fields (`fetcher`, `baseUrl`, `can`, `open`, `pages`, `parts`, `draw`, `grid`, `form`, `words`). Only `fetcher` is required. There is no `menu` key (the menu is the frame's `opens` in the model) and no `places` key (`pages` binds a place to its component and optional address). |
| `resolveDraw(draw, key, surface)` | `runtime-web` | Looks up a value drawing in `draw` by view type and surface (`grid`, `cell`, `form`, `record`). A single function applies to all surfaces; `{ cell }` also applies to `grid`. |
| `Place<P>`, `RecordKey`, `webOpen`, `scopeOpen` | `runtime-web` | Typed place names (`today`, `WorkOrder.list`, `WorkOrder.create`), single or multi-field composite keys, and router-free navigation (`open(place, key?, values?)`, `open.href`, `open.parse`) over an `AddressAdapter` (`browserAddress` / `memoryAddress`). List filters travel in the address in the list API's bracketed `qs` form (`filter[...]=...`). |
| `GridState`, `addressState`, `localStorageState` | `runtime-web` | One typed grid state (sort keys, filters, search, page or cursor marker, page size, hidden columns, column order, selection) and two persistence adapters. Older stored states always read with defaults, and future optional fields (saved views, pinned/resized columns) extend the shape without breaking stored snapshots. |
| `PartState<T>`, `partStateFromResult`, `partStateFromError`, `toPartState` | `runtime-web` | The five states every part reports (`reading`, `ready`, `gone`, `refused`, `failed`), derived from a fetcher answer or query result. |
| `createWords`, `WordsTable` | `runtime-web` | Typed lookup for `<Object>.<group>.title\|description\|empty`, `<Object>.<field>.label\|hint\|placeholder`, `<Object>.<field>.<enum>`, and `<Object>.<action>.label\|confirm\|done\|pending\|<error>` with text or model-typed record-function values (recordless keys such as empty states and column headings stay plain `string`), `@title`/`@description` model defaults, humanized fallbacks, and second-language tables (`locales` / `forLocale` / `withTable`). |
| `UiCatalogProps`, `defaultComponents` | `runtime-web`, `react` | The catalog's v1 parts (`Frame`, `Record`, `RelatedList`, `Action`, `ChoicePicker`, `Notice`) are listed in [`ui-catalog.md`](ui-catalog.md#catalog-v1). `defaultComponents` draws them by default. |
| `ScreensProvider`, `useScreens`, `useOptionalScreens`, `createUseOpen`, `renderRecordFieldValue` | `react` | Wires the shared file into a React tree, exposes a model-typed `useOpen('<place>')` hook, and lets generated grids (`EntityGrid`), forms (`<Entity>Form`) and records (`<Entity>Record`) read `screens.draw` (falling back to today's drawing when no shared file is mounted). |
| `screensRoutes()` (`screens-routes`) | `codegen-ts-tanstack` | Generates `screens.places.ts` and `screens.routes.tsx`: typed places (`Place`, `RoutePlace`, `StepPlace`), `PlaceOpens`, `AppPermission`, `ScreenWordKey`, `ScreenWordRecords`, `ScreensModel`, `PLACE_PATHS`, `PLACE_WORDS`, `MENUS` per `app.client @shell`, `canOpen(place, can)`, `buildMenu()`, `landingPlace()`, typed `useOpen`, and `<ScreensApp>` routes. |

## Texts with values from the record and a second language (`words`)

A sentence that quotes values from the record is one line in `words`, taking the typed record from the model (no new model word, component, or hook). Keys drawn where there is no record — an empty list (`Order.list.empty`), a column heading (`Order.amountCents.label`), a list title, or a written place title — accept plain `string` only, enforced by `WordsTable` and the generated `ScreenWordRecords`. A second language is a second `WordsTable` passed through `<ScreensProvider>`:

```tsx
import { defineScreens, type ScreensConfig, type WordsTable } from "@metaobjectsdev/runtime-web";
import type { ScreenWordKey, ScreenWordRecords, ScreensModel } from "./generated/screens-model";

export const enWords: WordsTable<ScreenWordKey, ScreenWordRecords> = {
  "Order.ship.done": (o) => `Order ${o.id} was sent on ${o.shippedOn}.`,
  "Order.notes.hint": (o) => `Notes for order ${o.id} (${o.status}).`,
  "Order.update.done": (o) => `Saved order ${o.id}.`,
  "Order.list.empty": "No orders yet.",
  "Order.status.label": "Status",
};

export const frWords: WordsTable<ScreenWordKey, ScreenWordRecords> = {
  "Order.ship.done": (o) => `La commande ${o.id} a été envoyée le ${o.shippedOn}.`,
  "Order.notes.hint": (o) => `Notes pour la commande ${o.id} (${o.status}).`,
  "Order.update.done": (o) => `Commande ${o.id} enregistrée.`,
  "Order.list.empty": "Aucune commande pour le moment.",
  "Order.status.label": "Statut",
};

export const screens = defineScreens<ScreensModel>({ fetcher, words: enWords });
export const frScreens: ScreensConfig<ScreensModel> = { ...screens, words: frWords };
```

Generated lists (`<Entity>List`) call row-action words (`label`, `confirm`, `pending`, `done`, refusals) with the row and read column headings from `words`; generated forms (`<Entity>Form`) call field hints, placeholders, section titles, refusals, and saved notices (`<Entity>.create.done` / `<Entity>.update.done`) with the live/saved record. Mounting `<ScreensProvider screens={frScreens}>` switches every generated list, form, and record to the second table. See [`examples/advanced-modeling/src/screens.tsx`](../../examples/advanced-modeling/src/screens.tsx).

## Application-owned view types (`view.<name>`) and `draw`

An application can register its own view subtypes (`view.badge`, `view.mapPin`, …) in a `MetaDataTypeProvider` wired through `providers` in `metaobjects.config.ts`:

- `screensModelFile()` (in `@metaobjectsdev/codegen-ts-react`) emits `screens-model.ts` with `AppViewKey` (the union of app-owned `view.<name>` subtypes declared by fields in the model), `ScreensDrawKey = BuiltinDrawKey | AppViewKey`, and `ScreensModel` for `defineScreens<ScreensModel>({ draw })`. A `draw` key for a view the model does not declare fails to compile.
- Pass `screens: "../screens"` to `formFile()`, `recordFile()`, and `tanstackGrid()` (or `screens: true` on `formFile()` to read `draw` from `<ScreensProvider>` / the `draw` prop without importing a module). Models that declare an app-owned view wire `draw` automatically on their generated forms, grids, and records (including `field.object` value objects and their nested/repeated members); models with no app-owned view and no `screens` option keep byte-identical output.
- On any surface (`grid`, `form`, `record`) with no drawing for an app-owned view, scalar fields fall back to the value as text, while `field.object` value objects keep their nested sub-form on forms and render their nested fields on records; the generator warns once by view name saying what the surface does.
- For fields with no explicit `view.*` child, `tanstackGrid()` emits `meta.view: "text"`, whereas forms and records infer `date`, `checkbox`, `number`, or `dropdown` from the field subtype. Built-in `draw` overrides for those inferred views apply to forms and records, and apply to grids when the field declares that view explicitly; app-owned `view.<name>` views are always explicit and match on all three surfaces.

See [`examples/advanced-modeling/`](../../examples/advanced-modeling/) for a worked example (`Tracked` abstract base with `id` views `plain` and `link` and timestamps, extended by `Purchase` with app-owned `view.badge` drawn by one `StatusBadge` in `src/screens.tsx`).

## View groups (`group.views`) on generated screens

When an object declares or inherits one or more `group.views` nodes (ADR-0075), the TypeScript generators follow them; models without groups (and without validators under views) get no group-driven output; they gain only the address filter and start-value options listed under Forms and Lists:

- **Constants.** `<Entity>` (in `<Entity>.ts` and `<Entity>.meta.ts`, and `<Projection>` in `<Projection>.ts`) exposes `$groups` with each group's ordered `order` list and entry map `entries` keyed by entry text (`"id"`, `"id.link"`), plus the typed aliases `<Entity>GroupName` and `<Entity>GroupEntryKey<G>`.
- **Forms (`formFile`).** `create` and `update` draw their group's entries in order, rendering nested `group` entries as titled sections and to-one `relationship.group` entries in `update` as the joined record's own section headed by its `choice` (one `PATCH` per changed record with its own `If-Match` lock value; unchanged records send nothing; read-only when `can()` denies update; `"none"` when missing; partial-save reporting when a second write is refused; `relationship.group` in `create` and to-many entries in `create`/`update` are refused by name). A joined section follows the main form's `validator.presentIff` and `validator.requiredWhen` rules; its value-object, array and image fields are read-only, drawn as the record page draws them, and never sent. The first entry of a field takes input and later repeats render read-only; fields that take no input (`takesInput`) render read-only in `update` and are omitted from `create`. Dependent fields (`validator.presentIff`, `validator.requiredWhen`) hide or require dynamically and never send a hidden field's old value. Single-field references take a keyboard- and mobile-friendly `ChoicePicker` over the target's list route (`search=<typed>&limit=20`, rows drawn with `choice`, reporting an error when the selected record's label cannot be read). `defaultValues` and `joinedValues` act as opening seeds per form identity (`entity + mode + id`); `mode="update"` with `id` alone reads the record and draws loading/failed states; `initialValues` layer over `@default` and `parent` on create (re-opening with defaults after a successful create) and act as starting edits on update. `form.draft` stores edits only (never whole records or locks, carrying pending joined edits until slow reads settle) with `data-notice="draft"` (and Discard) and `form.warnUnsaved` guarding unsaved edits. Operation `@inputRef` value objects emit input forms with views and validators from extended fields; such a form is create-only unless it gets `defaultValues`, `mode="update"` or `initialValues` on a `PATCH`/`PUT` operation, and then it edits: an emptied optional field is sent as `null`, one that started empty and still is stays out of the request, and filled fields are sent with their values, changed or not. Each form exports typed `fields` and `sections` hooks keyed by entry text, `onDone`, and a headless `use<Entity>Form()` data hook that draws nothing. Updates derive `If-Match` from the loaded record's `@autoSet: onUpdate` field (no `lockValue` prop), keep typed edits on `409 stale_write`, rebase edits onto the newer copy on reload while naming both-changed fields in `data-notice="overwrites"` (with Discard), map API `issues` onto fields, and resolve refusal sentences from `words`.
- **Records (`recordFile`).** `<Entity>Record` draws the `view` group in order: nested group entries render as titled sections, to-many `relationship` and `relationship.group` entries render as related lists (target's `list` or named group without the back-reference field, up to 20 rows, a "See all" link filtered by this record for one-to-many — omitted on many-to-many, which displays `20 of N` beside the title when more than 20 rows belong to this record — and a "New" button setting the parent), to-one `relationship.group` entries render related sections, and reference fields display the target's `choice` group read in batches via `filter[<pk>][in]` (up to 100 per request, falling back to the raw id whenever that read is refused or fails; a failed id is asked again the next time it is needed). The generated TypeScript filter allowlist, OpenAPI document, and `<Entity>Filter` type all come from one description that accepts `eq`/`in` on a primary key and on a relationship's back-reference field without `@filterable` (search and sort still require `@filterable`/`@sortable`); [another server](api-contract.md#filters-the-generated-screens-send) needs the mark. When the server refuses to return a whole many-to-many set and reports no total, the related list shows no count. A refused related list (401/403) renders a refusal notice inside its own section while the rest of the record stays intact. `<Entity>Record` accepts `id` or `record`, typed `fields` and `sections` hooks keyed by entry text, and emits pure data hooks (`use<Entity>Record`, `use<Entity><Relation>RelatedList`) that draw nothing. Shared `parts`, `words`, `draw`, `open`, and `can` apply across the record and its related lists.
- **Lists (`tanstackGrid`, `tanstackGridHook`, `<EntityGrid>`).** One column per entry of `list`, keyed by entry text (`id: "id.link"`, `accessorKey: "id"`). A written `list` group wins over `layout.dataGrid @columns` (and emits a `list` grid even without a `layout.dataGrid`). Headers, sorting (mapped back to the underlying field on the wire), batched reference-by-choice cells (`filter[<pk>][in]`, up to 100 per batch, raw id fallback on 401/403), and the `cells` hook (keyed by entry text) work for every column, including two columns of one field. `use<Entity><Grid>Grid` accepts optional `filter`, `pageSize`, and `enabled` options for every model (with or without groups), combining `filter` with any grid `@filter` preset and column filters instead of replacing them. Grouped models also emit `<Entity>List` and `use<Entity>List` (see [Lists](#lists)) and server-paged `use<Source><Relation>List` (`limit`/`offset` with `hasMore`) for many-to-many relationships.
- **Projections.** A projection may declare `list` and `view` groups; the screens generators refuse a `create` or `update` group on a projection by name with a `CodegenError` explaining how to fix it.

**In-flight save limits.** A save plans its requests when Save is pressed and only updates the screen or calls `onDone` while the same form instance still runs that save (answers that arrive after leaving remove only what they saved from the stored draft). Edits typed while a save is in flight are kept, including a field typed back to its old value. A full-record answer from the built-in fetcher becomes the new baseline, and a throwing `validator` or `words` callback releases the save lock. Three limits follow and are accepted: the app is not told (`onDone` is not called) about a save that finishes after its form left; a linked-record request that fails after the form left shows nowhere until that record is re-opened, where its draft notice appears; and leaving a record and returning before its in-flight save settles restores the draft first, so pressing Save again resends the edit with the old lock (returning `409` on update, cleared by Reload, or posting a second record on create).

## Lists

`<Entity>List` draws a whole list from the model. `<PurchaseList />` needs no props.

| Part | Where it comes from |
|---|---|
| A filter per column | The field is `@filterable`. The operators are those of the field's type. **is any of** takes several values with a comma between them, or a semicolon for amounts and text. A date and time covers the whole minute you type. A value that cannot be read is reported beside it, and the filter in force stays. Filters go in the request, and a change returns to the first page |
| Search | The entity has a searchable field. The server is asked once, after a short pause in typing |
| Sorting | The field is `@sortable`, or `@filterable` without `@sortable: false`. Click a header, or press Enter on it. Hold Shift to add a second and a third column. [`@textSortCase`](api-contract.md) on the grid sets the letter case order of text columns |
| Paging | `grid.paging`: `"count"` (total, first, last, jump), `"more"` (previous and next, no counting) or `"cursor"` (previous and next, steady while rows are added). `grid.pageSizes` offers page sizes. No page is larger than [`api.pagination.maxLimit`](api-contract.md) when you set it |
| Row actions | Edit, each state change, each command on the entity, and Delete (see [Actions](#actions)). `grid.rowActions` is `"declared"` (the default: only what a `list` group names), `"all"` or `"none"` |
| Selection | Appears when a command takes the keys of several rows: one whose input has an array field that `extends` the entity's key, or an array field of the key's type named `ids` or `<entity>Ids` |
| CSV | `exports={["csv"]}` on the list draws **Download CSV**: every row that matches, in the current order. Your `fetcher` asks for the file, so its headers are sent, and it must return the text of an answer that is not JSON, as in the example above. The server needs [`reportExport()`](api-contract.md#entity-and-projection-list-export-formatcsv) for that entity |
| Hide and reorder columns | The Columns button |
| State | `grid.state`: `addressState()` or `localStorageState()`. Without one it stays in memory. Each list keeps its own under its key, `<Entity>.<group>`: `?Purchase.list.sort=status:asc`. Two lists of one entity and group on a page each need a `gridKey` |

The list says when it is reading, empty, refused or failed, and a failed list offers to try again. A row, a
link cell, **New** and an action that leads somewhere go through the shared file's `open`. `can` hides what the
person may not do. The words come from `words`. A command that asks for input opens its form in a dialog, when
`formFile()` writes to the same target as `tanstackGrid()`.

Each part has a hook, so you change one thing and keep the rest:

```tsx
<PurchaseList
  group="desk"
  paging="more"
  exports={["csv"]}
  filter={{ status: "completed" }}
  cells={{ "amountCents": (row) => <Money cents={row.amountCents} /> }}
  rowActions={(row, { defaults, refresh }) => <>{defaults}<Peek row={row} onClose={refresh} /></>}
  toolbar={({ defaults, selection }) => <>{defaults}<output>{selection.length} chosen</output></>}
  footer={({ refresh }) => <button onClick={refresh}>Refresh</button>}
/>
```

`usePurchaseList()` gives the same rows, filters, paging and selection and draws nothing, for cards or a
layout of your own.

Limits:

- A command whose input borrows one key (`extends` the target's key, not as a list) is served on one row, so it is not
  offered on a selection. Make the field a list to offer it as a bulk action.
- The CSV file is held in the browser's memory before it is saved.
- An entity without a `list` group keeps the plain grid of `layout.dataGrid`. Add a `list` group to get the
  list above.

## Actions

Generated screens offer a button for every action the model has: edit, delete, each state change
(`transition.action`) and each `operation.command`. Nothing is declared twice; the place of a button follows
from the shape of the command's input.

| The input | Where the button is |
|---|---|
| Has a field that `extends` the entity's key | On the record and on each row |
| Has a list of keys | On the rows chosen in the list |
| Has no key, or there is no input | On the list's toolbar |

```yaml
- field.enum:
    name: status
    values: [pending, completed, refunded]
    default: pending
    children:
      - transition.action: { name: complete, from: [pending], to: completed, title: Mark as completed }
      - transition.action: { name: refund, from: [completed], to: refunded }
# in an api.operational:
- operation.command:
    name: refundPurchase
    inputRef: RefundRequest        # purchaseId extends Purchase.id; reason
    outputRef: RefundReceipt
    transitions: [refund]
    errors: [refund_window_closed]
```

`<PurchaseRecord id={1} />` now shows **Edit**, **Mark as completed** while the purchase is pending,
**Refund Purchase** while it is completed, and **Delete**.

- **State.** Only the moves that the record's present state allows are offered. A transition that a command
  claims (`refund` above) is offered as that command. When the record moved in the meantime, the server's
  refusal is said, and the screen reads the record again; the refusal stays until it is dismissed or another action runs.
- **Forms.** Only an action moves the state, so a generated form shows it as text on edit and leaves it out on
  create, where the initial state applies (`rules.lifecycle.create: any` keeps it on create). Rules such as
  `validator.requiredWhen` on the state still follow the record.
- **Input.** A command that takes input opens its generated form. The key of the record, or of the chosen rows,
  is already known and is not asked for. This needs `formFile()` on the same target; without it `meta gen`
  leaves the action out and names it.
- **Asking first.** `@confirm: true` asks before it runs. Delete always asks.
- **The answer.** A declared `@outputRef` is shown field by field, with money written as on a record. A refusal shows the sentence in `words`
  under `<Object>.<action>.<error>`, then the server's own message. A form stays open and keeps what was typed.
- **Afterwards** the screen reads again and stays where it is, and a deleted record leads to its list.
  `@opens` on the command leads somewhere else.
- **Permissions.** An action a person may not do is not offered. It follows the same `can` as `canOpen`. The
  server stays the real guard.
- **Choosing.** A `view` or `list` group that names one or more actions offers exactly those. In code,
  `<PurchaseRecord actions={null} />` draws none, and `grid.rowActions` sets it for all lists.

**On a page of your own.** `tanstackQuery()` writes a typed function and a hook for each command and state change:

```tsx
const refund = useRefundPurchase();
refund.mutate({ id: purchase.id, input: { reason: "Damaged" } });
```

A success tells the generated lists and records on the page to read again, and TanStack Query to refresh its
queries. The generated create, update and delete hooks tell the lists and records too. A generated button tells generated parts only; a page that reads with TanStack Query listens with
`onRecordsChanged(() => queryClient.invalidateQueries())` from `@metaobjectsdev/runtime-web`.

The server must mount the routes: `serviceFile()` with `serviceRoutesFile()` serves state changes and commands.
`routesFile()` serves create, read, update and delete only.

See [`examples/advanced-modeling/src/app.tsx`](../../examples/advanced-modeling/src/app.tsx) for a page with each kind.

## Whole pages without a frame (`screens-pages`)

`webScreens({ views: [...] })` from `@metaobjectsdev/codegen-ts-tanstack` also writes a list page, a
record page and the add and edit pages around the generated parts, with a side drawer, related lists
as tabs and an address for each. It needs no `place.page` in the model. How a cursor list shows its
total, how lists get your class names, and how `routeFetcher()` calls an API with its own routes are
in the same guide: [`screens-pages.md`](screens-pages.md).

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
- **What the generated screens show.** In a model with `group.views` the list screen shows the
  generated `<Entity>List` (its toolbar offers New) and, with `recordFile()` wired to the same
  target, the record screen shows `<Entity>Record` with its sections and related lists. Where the
  forms are whole (`formFile` above), they load and save by themselves, so a refused save stays on
  the form with the reason beside it. Because those parts call `screens.fetcher` directly, a
  grouped model with `recordFile()` compiles against `entityFile()`, `formFile()`,
  `recordFile()`, `tanstackGrid()`, and `screensRoutes()` alone — `meta gen` advises
  `grid-hook` or `hooks` only when the generated `screens.routes.tsx` actually imports from
  them (add `tanstackQuery()` and `tanstackGridHook()` whenever you have ungrouped entities,
  omit `recordFile()`, or have hand pages that call generated query hooks). Other models get
  the generated `layout.dataGrid` (or a plain table) and plain form and field list. Both kinds
  pass a filter from the address to the list (combined with any filter the grid already has,
  rather than replacing it) and pass start values from the address to the create form via
  `initialValues` (layered above `@default`, staying in create mode).

### Minimal working flow (model, config, hand page, app root)

1. **Declare the frame, a hand page, and entities** (`metaobjects/meta.app.yaml`):

```yaml
metadata:
  package: acme::greenhouse
  children:
    - system.software:
        name: Greenhouse
        children:
          - app.client: { name: web, shell: greenhouse }
    - place: { name: greenhouse, title: Greenhouse, opens: [overview, Planting.list] }
    - place: { name: overview, title: Overview, opens: [Planting.list, Planting.create] }
    - object.entity:
        name: Planting
        children:
          - source.rdb: { table: plantings }
          - field.long: { name: id }
          - field.string: { name: species, required: true, filterable: true }
          - field.enum: { name: status, values: [seeded, growing, harvested], required: true, default: seeded, filterable: true }
          - field.boolean: { name: needsHeat, required: true, default: false }
          - identity.primary: { name: pk, fields: id, generation: increment }
          - group: { name: list, views: [species, status, needsHeat] }
          - group: { name: view, views: [species, status, needsHeat] }
          - group: { name: create, views: [species, status, needsHeat] }
          - group: { name: update, views: [species, status, needsHeat] }
```

2. **Wire the generators** (`metaobjects.config.ts`):

```ts
import { defineConfig } from "@metaobjectsdev/cli";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { formFile, recordFile } from "@metaobjectsdev/codegen-ts-react";
import { screensRoutes, tanstackGrid } from "@metaobjectsdev/codegen-ts-tanstack";

export default defineConfig({
  outDir: "src/generated",
  outputLayout: "flat",
  extStyle: "none",
  dialect: "sqlite",
  dbImport: "../db",
  apiPrefix: "/api",
  generators: [entityFile(), formFile(), recordFile(), tanstackGrid(), screensRoutes()],
});
```

3. **Link from a hand page with a filter or create start values** (`src/pages/OverviewPage.tsx`):

```tsx
import type { ReactElement } from "react";
import { PlantingStatusEnum } from "../generated/Planting";
import { useOpen, type ScreenRouteProps } from "../generated/screens.routes";

export function OverviewPage(_props: ScreenRouteProps): ReactElement {
  const open = useOpen("overview");
  return (
    <section>
      <a
        href={open.href("Planting.list", undefined, { filter: { status: PlantingStatusEnum.enum.seeded } })}
        onClick={(e) => {
          e.preventDefault();
          open("Planting.list", undefined, { filter: { status: PlantingStatusEnum.enum.seeded } });
        }}
      >
        Seeded plantings
      </a>
      <a
        href={open.href("Planting.create", undefined, { species: "Basil", needsHeat: true })}
        onClick={(e) => {
          e.preventDefault();
          open("Planting.create", undefined, { species: "Basil", needsHeat: true });
        }}
      >
        New Basil planting
      </a>
    </section>
  );
}
```

4. **Mount `<ScreensApp>` inside `<QueryClientProvider>` and `<EntityFetcherProvider>`** (`src/app.tsx`):

```tsx
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EntityFetcherProvider } from "@metaobjectsdev/tanstack";
import { ScreensApp } from "./generated/screens.routes";
import { screens } from "./screens";

const queryClient = new QueryClient();

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <EntityFetcherProvider fetcher={screens.fetcher} baseUrl={screens.baseUrl}>
        <ScreensApp screens={screens} title="Greenhouse" />
      </EntityFetcherProvider>
    </QueryClientProvider>
  );
}
```

## Screen map, docs-site Screens page, and `meta verify` advisories

All places and moves come once from `screenMap(root)` (`@metaobjectsdev/metadata`) and
`screensPlacesModelOf(root)` (`@metaobjectsdev/codegen-ts/engine`):

- **Free arrows (grey):** list row → record (`list → view`), list → create form, record → edit
  form, saved form → record (`create`/`update → view`), delete → list, derived key / reference
  / passthrough link views (`view.hotlink` without `@opens`), related rows and "See all"
  (relationship entries in groups), and a page → its first nested step.
- **Written arrows (colored, `@opens`):** frame menu entries, `place.page @opens`, step → step
  `@opens`, explicit `view.hotlink @opens`, post-action `operation.command` /
  `transition.action @opens`, and place button entries in a `group.views @views` list.
- **`screenMapFile()` (`screen-map`).** A docs generator in `@metaobjectsdev/codegen-ts/generators`
  (ejectable via `meta eject screen-map`) that writes a standalone, byte-stable SVG
  (`screen-map.svg`) into the `docs` target with no external binary (no Graphviz). One box per
  place, hand pages and frames marked, nested steps laid out inside their parent page, free
  arrows grey, and written arrows colored. Held by `meta verify --codegen` and skipped when
  unchanged.
- **Screens page in `docsSiteFile()` and `agent/screens.md` in `agentDocsFile()`.** The
  generated documents site includes a **Screens** page (`screens.html`) showing the SVG screen
  map followed by one row per place: label, kind, address, who may open it, the component bound
  in `defineScreens({ pages })`, and incoming/outgoing arrows. When an app has more than 60
  places, the page opens scoped to one frame or one object at a time so the picture stays
  readable, with a dropdown to switch scopes or view all screens. `agentDocsFile()` writes the
  same data as text in `agent/screens.md` whenever the model declares places or frames.
- **Build failures and advisories (`meta verify`).**
  - **`ERR_PLACE_UNRESOLVED` (error — fails the build):** an `@opens` target names no place, or
    names a place on an abstract or sourceless object.
  - **`WARN_PLACE_UNREACHABLE` (advisory — exit 0):** a place on the screen map that no arrow
    leads to from any `app.client @shell` frame. Advisory because a page may intentionally be
    opened only from an outside link (such as an email).
  - **`WARN_PLACE_NO_COMPONENT` (advisory — exit 0):** a written `place.page` (not a frame,
    nested step, or pure menu section) with no component bound in `defineScreens({ pages })`.

## Order of events and browser test checklist

When hand-written pages, multi-step flows, or live screens sit beside the generated routes and
parts, follow one deterministic order of events (nothing on a timer) and verify the browser
checklist below. For the full worked code example (React Router, TanStack Query, Playwright, and
notes for Angular, Blazor, and server-rendered apps), see
[`docs/recipes/screen-events.md`](../recipes/screen-events.md).

### Order of events (seven steps)

1. **Something happens:** a click or submit, a URL change, a live message or reconnect, or a
   child asking its parent to read again.
2. **An action runs once:** check permission, read inputs, send the request; repeated clicks
   while in flight do nothing.
3. **Old answers are dropped:** apply an action answer only if the screen is still open with
   the same URL parameters (otherwise skip the move and show a notice); for reads, keep only
   the newest response.
4. **A matching result updates state and moves:** run the move (it may lead the server record
   as long as the destination is allowed to open).
5. **Queries read again only when needed:** after a write, on a live message, on live
   connection open and reconnect, or when a child asks to refresh. Open live connections on the
   innermost screen that needs them.
6. **Rules pick the open screen, outermost first:** a rule states only what forbids a screen;
   keep the URL child if allowed, else open the first allowed child; show loading while pending
   and gone (`404`) / refused (`403`) in place; never close a screen while its own action is in
   flight.
7. **The URL updates:** user-initiated moves push history unless marked replacing (e.g. Start or
   sign-in); rule-driven redirects always replace history; closing a dialog goes back.

### Browser test checklist

1. **Others follow a change untouched:** two tabs open on a waiting screen; Tab A triggers the
   change and Tab B moves and updates its URL without interaction.
2. **Pages replace each other:** moving between sibling steps (by click or remote change)
   unmounts the old step and closes its live connection instead of hiding it with CSS.
3. **A missed message still lands right:** take Tab B offline while Tab A advances the record,
   then reconnect Tab B; reconnect re-fetches and lands on the current screen without reload.
4. **Back and reload work before and after a move:** reload before and after a replacing move
   keeps the right screen open, and Browser Back returns to the list instead of the replaced
   step.
5. **Deep links and permissions:** opening a record URL directly (`/work_orders/1`) loads that
   record, and opening a disallowed place shows the `"Not allowed"` notice while hiding
   disallowed items (and empty sections) from the menu.

## See also

- [`docs/features/screens-pages.md`](screens-pages.md) — list page, record page, drawer and tabs
- [`docs/features/screens-target-guide.md`](screens-target-guide.md) — how to implement the
  five target points in another UI framework and run `@metaobjectsdev/runtime-web/target-test-kit`
- [`docs/recipes/screen-events.md`](../recipes/screen-events.md) — full order-of-events guide,
  four browser tests, and worked Playwright example
- [`docs/features/ui-catalog.md`](ui-catalog.md) — UI component catalog and component maps
- [`docs/features/api-contract.md`](api-contract.md) — cross-port REST list filter, sort, pagination and error contract
