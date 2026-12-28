# Metadata-driven grids, forms and routes (TypeScript)

Most of MetaObjects turns metadata into code at build time. This page is about the other
way to use the same metadata: load it when the application starts and let one mechanism
serve and render every entity from it, with no code generated per entity.

[`examples/dynamic-grid/`](../../examples/dynamic-grid/) is a runnable proof of that:

- `<MetaList entity="WorkOrder" />` (from `@metaobjectsdev/tanstack`) lists any entity from
  the model's `/_meta` response. Columns, labels, page size, initial sort, view groups,
  filters, batched reference labels, and actions are derived at runtime on top of
  `EntityListView` — the same component generated lists render with.
- `<MetaForm entity="WorkOrder" />` (from `@metaobjectsdev/react`) creates a row of any
  entity, and with `mode="update"` and `id` edits one (including joined to-one sections,
  dependent-field rules, searchable reference pickers, `If-Match` conflict handling,
  command `@inputRef` forms, and browser-side validation via `buildFormSchema`).
- `<MetaRecord entity="WorkOrder" id={...} />` (from `@metaobjectsdev/react`) renders a
  single record with batched reference labels, nested sections, 1:N & M:N related lists,
  to-one group sections, and record actions.
- One Fastify mount in the example serves `GET`, `POST`, `PATCH`, `PUT` and `DELETE` for
  every entity through `ObjectManager`.

The browser runtime — `loadMetaModel`, the screen descriptor builders (`buildListDescriptor`,
`buildFormDescriptor`, `buildFormSchema`, `buildRecordDescriptor`, `buildPlacesDescriptor`),
`<MetaModelProvider>`, `<MetaList>`, `<MetaForm>`, and `<MetaRecord>` — ships in
`@metaobjectsdev/runtime-web`, `@metaobjectsdev/react`, and `@metaobjectsdev/tanstack` and
speaks `GET /_meta` and the shared REST contract. Every language port is tested to serve the
same effective `/_meta` model and follow that HTTP contract, and each port's live `Author`
server is driven through the runtime screens by the same browser proof
(`examples/dynamic-grid/scripts/prove-runtime-screen.tsx`). The dynamic server mount in
`examples/dynamic-grid` stays a TypeScript example. [What this path cannot do](#what-this-path-cannot-do) is as much the
point of the page as the numbers are.

## What is generated, and what is not

The example generates only what hand-written logic and navigation are typed against:
contract-only entity types, name constants, and the model-driven places/menu/routes shell
(`screensRoutes({ derivedScreens: "custom" })`).

```ts
export default defineConfig({
  targets: { default: { outDir: "src/generated", outputLayout: "flat", runtime: false } },
  generators: [entityFile(), namesFile(), screensRoutes({ derivedScreens: "custom" })],
});
```

`runtime: false` makes the output contract-only: TypeScript types and Zod schemas, with no
Drizzle table. `namesFile()` adds the name constants. A business rule is then written
against them, so renaming a field in the metadata and regenerating breaks the rule at
compile time, not in production:

```ts
export const doneNeedsTechnician: WriteRule = ({ entity, next }) => {
  if (entity !== WorkOrderNames.name) return [];
  const order = next as Partial<WorkOrder>;
  if (order.status !== DONE || (order.technicianId !== undefined && order.technicianId !== null)) return [];
  return [{ path: [WorkOrderNames.fields.technicianId.name], code: RULE_DONE_NEEDS_TECHNICIAN, message: "Assign a technician before marking the work order done." }];
};
```

No per-entity route, query helper, hook, grid or form is generated. Those are the layers that say the
same thing for every entity, and they are the ones read from the model at runtime.

## How it works

```
metaobjects/*.yaml ── loadMemory ──> MetaRoot ──┬── ObjectManager (Kysely, SQLite)
                                                ├── one route mount  /api/:collection[/:id]
                                                └── GET /api/_meta   (the effective model)
                                                          │
browser: loadMetaModel(/_meta) ── descriptors ── <MetaList> / <MetaRecord> / <MetaForm> ── /api/:collection
```

**The server** mounts five handlers once, with a `:collection` parameter. Each asks the
loaded model what that collection is: which entity, which fields a body may carry, which
fields a list may be filtered and sorted on, how large a page may be. The handlers read
the current model on every request, so replacing the model needs no route to be registered
again.

**The browser** fetches [`GET /_meta`](metadata-api.md), parses it with `loadMetaModel`
from `@metaobjectsdev/runtime-web`, and wraps the app in `<MetaModelProvider>`. From the
same loaded model, `buildListDescriptor`, `buildFormDescriptor`, `buildFormSchema`,
`buildRecordDescriptor`, and `buildPlacesDescriptor` build the exact same descriptor shapes
that codegen emits as constants. `<MetaList>`, `<MetaRecord>`, and `<MetaForm>` pass those
descriptors straight into the shared `EntityListView`, `useWholeEntityForm`,
`RecordRelatedListSection`, `RecordToOneGroupSection`, `useRecordActions`, and UI catalog
parts — the same parts generated screens use. No UI library was added.

What each component takes from the model:

| From the metadata | Grid | Form |
|---|---|---|
| `layout.dataGrid` `@columns`, `@pageSize`, `@defaultSortField`, `@defaultSortOrder`, `@textSortCase`, `@filterable` | columns, page size, first sort, text sort case, whether a filter bar shows | |
| Field subtype | how a cell is drawn (a decimal at its `@scale`, a boolean as Yes or No, an enum as a label) | which control: text, number, decimal text, date, checkbox, select |
| `@filterable` and the subtype's operator band (`opsForField`) | the fields and operators the filter bar offers | |
| `@sortable` | whether a header sorts | |
| `field.enum` `@values` | the filter's choices | the select's options |
| `identity.reference` | the cell shows the row it points at; the filter picks one | a select of the rows it may point at |
| `field.object` to an `object.value` | members joined in one cell | a group of the value object's own controls |
| `field.currency` `@currency`, `view.currency` `@locale` | formatted money | `CurrencyInput`, held in minor units |
| `view.textarea` `@rows` | | a textarea |
| `@required`, `@maxLength`, `validator.numeric` `@min`/`@max`, `@default` | | required marks, input limits, starting values |
| `relationship.*` with `@cardinality: many` | | the related rows listed beside the row being edited |
| `@secret: true` (or deprecated `view.password`) | no column, and no first sort; a TPH sibling's credential mark on a shared column is not seen here | no control: no request may set the field |
| `@formExclude` | | no control: no request may set the field |

## Run it

```bash
bun install                     # once, at the repository root
cd examples/dynamic-grid
bun run dev                     # http://127.0.0.1:4310
```

It needs no database server. The dev server creates a SQLite file in the scratch
directory, brings its schema up to the model, seeds a few rows and removes the file when it
stops.

Now change the model while the page is open. In `metaobjects/meta.workshop.yaml`, add a
field to `Part` and put it in the grid:

```yaml
          - field.int: { name: warrantyMonths, filterable: true }
          # ...
          - layout.dataGrid:
              columns: [sku, name, unitPriceCents, stockQty, discontinued, warrantyMonths]
```

Save. The server reloads the model, adds the column to the scratch database, and the open
page shows the new column, offers it in the filter bar and adds a number input to the
form. `meta gen` was not run and no file under `src/` changed. Restarting the server does
the same from an empty database.

## Safety

A route that serves whatever the model declares has to refuse everything the model does
not. The mount answers with the wire contract the generated routes use
([api-contract.md](api-contract.md)): the same paths, status codes and error bodies. Each
rule below has tests in `examples/dynamic-grid/test/`.

| Rule | Behaviour | Test file |
|---|---|---|
| Filter allowlist | Only a `@filterable` field filters, and only with the operators of its subtype. Anything else is `400 invalid_filter_field` or `invalid_filter_op`, with the allowed list. | `list-allowlist.test.ts` |
| Sort allowlist | Only a sortable field sorts. Anything else is `400 invalid_sort`. | `list-allowlist.test.ts` |
| Stable pages | Every list is ordered by the caller's sort and then the primary key, so rows that tie on the sort do not move between pages. | `pagination.test.ts` |
| Typed filter values | A value is read against the field's subtype (a number, a real date, an enum member) before it reaches a query. A bad one is `400 invalid_filter_value`. | `list-allowlist.test.ts` |
| No SQL from request text | Field and table names in SQL come from the model through `ObjectManager`; request values are bound parameters. The test logs every statement and checks hostile request text appears in none of them. | `no-sql-from-request.test.ts` |
| Unknown fields | A body key the entity does not declare is `400 unknown_fields`, before validation, unless the project sets `api.unknownFields: "drop"`. A generated primary key, a credential and a `@formExclude` field are not settable. | `write-contract.test.ts` |
| Credentials | A field carrying `@secret: true` (or deprecated `view.password`) is in no response, is set by no request, and cannot be filtered or sorted on even when the model marks it `@filterable`: a `like` filter on a hidden value would read it out a prefix at a time. | `write-contract.test.ts` |
| One address per row | A whole-number key is addressed by its plain decimal form only. `0x1`, `1e0`, `01` and ` 1` are `404`, not row 1. | `write-contract.test.ts` |
| Pagination | `api.pagination` `defaultLimit` and `maxLimit` are honoured: an oversized `limit` is `400 limit_too_large`, a bad bound `400 pagination.invalid_value`. | `pagination.test.ts` |
| Validation | The model's validators run on every write, then enum membership, real dates and value-object members, then the hand-written rules. All answer `400 validation` with one issue per field path. | `write-contract.test.ts` |
| Constraint errors | A unique or foreign-key failure is a `409` or `400` that names no table or column. | `write-contract.test.ts` |
| Model reload | Reloads run one at a time. A schema change is applied by the migration engine's transactional applier, so one that fails part-way changes nothing and the model that was being served stays in place. | `reload-safety.test.ts` |

Two defects outside the example turned up while building this:

- `DELETE` on a missing row through the `ObjectManager` route mount in
  `@metaobjectsdev/runtime-ts/fastify` answered `500`. Fixed in the package (it answers
  `404`), and the example's mount does the same.
- An `offset` with no `limit` was a SQL syntax error on SQLite and MySQL in both the Kysely
  and the Drizzle driver, so a list with no `api.pagination` answered `500` to `?offset=5`.
  Fixed in the drivers.

## Measurement

Run it yourself: `bun run measure` in the example. It runs the reference generators in
memory on the example's own metadata, counts both sides with one rule (a line is code when
it is not blank and not only a comment), and times the metadata lookups. The sizes are
exact; the timings are medians from one developer machine and move with the machine
(the server's per-row overhead measured 3.0 µs in one run and 5.2 to 7.7 µs across four runs on an earlier day).

### Size, for this model (5 entities and a value object)

| Metadata-driven path (hand-written once, names no entity) | Files | Lines of code |
|---|---:|---:|
| Server: one route mount, the list contract, write checks, the model and its schema | 6 | 808 |
| Client: `/_meta` transport (grid, form, record, and model reader come from `@metaobjectsdev/{runtime-web,react,tanstack}`) | 1 | 50 |
| **The mechanism: paid once, whatever the model** | 7 | 858 |
| **Generated and kept: types, name constants and the places/menu/routes shell (`src/generated/`), which grow with the model** | 13 | 877 |

| Generated path (the reference generators, same model) | Files | Lines of code |
|---|---:|---:|
| `entity`: types, Zod schemas and the Drizzle table | 6 | 678 |
| `names`: name constants | 5 | 104 |
| `queries`: typed query helpers | 5 | 240 |
| `routes`: Fastify CRUD routes | 5 | 125 |
| `hooks`: TanStack Query hooks | 10 | 702 |
| `grid`: TanStack Table columns | 5 | 83 |
| `grid-hook`: grid state hook | 5 | 275 |
| `form`: React form component | 5 | 501 |
| `barrel`: index.ts | 1 | 6 |
| **Total, all of which grows with the model** | 47 | 2714 |

| Not in either total | Files | Lines of code |
|---|---:|---:|
| Demo shell: the page, shared screens config, dev server, seed rows | 9 | 1109 |
| Hand-written business rules | 1 | 49 |

Per entity, the generated path adds about 543 lines in 9.4 files. The metadata-driven path
adds about 175 (its types, name constants, and routes shell) and no hand-written code. Because
the browser runtime now ships in `@metaobjectsdev/{runtime-web,react,tanstack}`, the example's
client mechanism is 50 lines (down from 1,121) and its total mechanism is 858 lines, so the
two paths are the same size at about 3 entities.

Read those numbers with three things in mind:

- **Nobody types the generated lines.** The comparison is about how much code exists to
  read in a diff, review, regenerate and keep in step with the model, not about typing.
- **The 808 server lines are hand-written in the example, because the dynamic route mount is
  not a shipped package.** The generated routes are small (125 lines) because they call helpers
  in `@metaobjectsdev/runtime-ts`; the example writes its dynamic list and write contract out in
  full.
- **The generated total is not a whole application either.** It leaves out the page that
  mounts each grid and form and the server file that registers each route, which an
  adopter writes per entity. The metadata-driven shell that does both for every entity is
  the demo shell in the "not in either total" table.

### Cost of reading metadata at runtime

| What | Cost | Paid |
|---|---|---|
| Server: read and check a list query against the model (two filters, a sort, paging) | 5.2 µs | per request |
| Server: `ObjectManager.findMany`, 1000 rows of 9 columns | 4.27 ms (4.3 µs a row) | per request |
| Server: the same `SELECT` through Kysely with no metadata | 3.23 ms (3.2 µs a row) | per request |
| Server: **metadata overhead per row** (the difference) | **1.0 µs** | per row |
| Browser: build the client model and list descriptor from `/_meta` (5.7 KB of JSON) | 0.30 ms | once per model load |
| Browser: format 1000 rows of 7 columns from field metadata | 1.06 ms (1.1 µs a row) | per page drawn |
| Browser: the same cells as plain `String(value)` | 0.07 ms (0.1 µs a row) | per page drawn |
| Browser: **metadata overhead per row** (the difference) | **1.0 µs** | per row |

So a page of 25 rows costs about 0.03 ms of metadata work on the server and 0.03 ms in the
browser. That is small beside a database round trip, and it is not nothing for an export of
a million rows. The "browser" rows were timed in Bun, not in a browser. The raw `SELECT`
returns database values as they are stored (snake-case columns, `0`/`1` booleans, JSON as
text), so part of the difference is work a hand-written query would also have to do before
a client could use the rows.

Reference lookups are batched via `filter[<pk>][in]` (up to 100 keys per request, shared with
generated grids and records) rather than one request per distinct row.

## What this path cannot do

- **No compile-time check on the UI or the route layer.** In the browser a row is
  `Record<string, unknown>`. A grid layout that names a field the entity does not have
  simply has no such column; a generated grid would fail to compile. The generated hooks
  give typed rows and typed query keys; this path gives neither.
- **The kept types go stale without `meta gen`.** The page follows a metadata edit at
  once, but `src/generated/` does not change until `meta gen` runs. A business rule can be
  compiled against a field the running model no longer has. `meta verify --codegen` catches
  it; the live reload does not.
- **No per-entity ejected customisation.** A generated form can be edited by hand (the
  three-way merge keeps the edit) or its generator ejected and changed. Here every entity
  goes through `<MetaList>`, `<MetaRecord>`, and `<MetaForm>`: per-entity customisation goes
  through `screens` (`parts`, `draw`, `words`, `cells`, `sections`) or by replacing that
  screen with a hand-written component.
- **React only.** `@metaobjectsdev/runtime-web`'s descriptors are framework-neutral, and
  `<MetaList>`, `<MetaRecord>`, and `<MetaForm>` ship for React (`@metaobjectsdev/react` and
  `@metaobjectsdev/tanstack`). Angular has no runtime-screen components.
- **Some controls and cross-field rules stay server-checked or custom.** `<MetaForm>` edits
  scalar fields, enums, dates/times/timestamps, currency (minor units), searchable foreign-key
  pickers (`ReferencePickerField`), nested `object.value` fields, and joined to-one sections,
  and validates field types, `@maxLength`, `@stringFormat`, `field.uri`/`inet`/`uuid`,
  `validator.length`/`numeric`/`regex`/`array`/`presentIff`/`requiredWhen`, and nested value
  objects in the browser via `buildFormSchema`. Array fields (`isArray`) remain read-only on
  `<MetaForm>` (shown in `<MetaList>` and `<MetaRecord>` and left untouched on save),
  `view.image` upload controls require a custom `draw` renderer, and cross-field `comparison`
  / `atLeastOne` / `exactlyOne` validators run on the server.
- **Example server mount is not the whole surface of the generated API.** The dynamic server
  mount in `examples/dynamic-grid` serves concrete entities with a writable source. It does
  not serve projections or reports, and single-table inheritance and many-to-many traversal
  routes, which the generated routes cover, were not built or tested on the example mount.
- **Example server mount is not gated by the cross-port corpus.** Generated routes are run
  against the shared api-contract conformance corpus in every port. The example mount is
  tested by the example's own suite against the same error codes.
- **The live schema change is a development convenience.** On reload the example applies
  additive schema changes to its own throwaway SQLite file, in one transaction, and
  refuses a change that would lose data. A real database is changed with `meta migrate`,
  reviewed and committed, and this page does not suggest otherwise.
- **No server-side authorization in the example.** The example's role switcher demonstrates
  client-side `can()` gating; everything the example server mounts is served to everyone.
  Server guards are the application's to add, as they are for generated routes
  ([guarding-generated-routes.md](../recipes/guarding-generated-routes.md)).

## Other ports

- **Shared `/_meta` and HTTP contract across all six backends.** Every backend port
  (TypeScript, C#, Java, Kotlin, Python, Rust) is tested to serve the same canonical effective
  model on [`GET /_meta`](metadata-api.md) (including `group.views`, their views, and
  `place.page` nodes, gated on `fixtures/screen-map-conformance/model.json`) and to follow the
  shared REST API contract ([api-contract.md](api-contract.md)). The React runtime screens
  (`<MetaList>`, `<MetaRecord>`, `<MetaForm>`) run end to end against each port's live
  generated `Author` server in CI (`examples/dynamic-grid/scripts/prove-runtime-screen.tsx`,
  invoked from each port's API-contract generated test). Each mutation is read back fresh
  from the server.
- **Server-side dynamic route mount is TypeScript-only.** The example's dynamic Fastify mount
  stands on `ObjectManager`. Python, Java and Kotlin have metadata-driven data access of their
  own, and nobody has built or tested a dynamic route mount on any of them. The `ObjectManager`
  in Java, TypeScript and Python stamps `@autoSet` `onCreate` and `onUpdate` times on writes;
  see [generated-mutations.md](generated-mutations.md#autoset-timestamp-stamping).
- **C# has no `ObjectManager`.** Its data access is generated EF Core code and runtime
  metadata access is on the roadmap, so there is nothing for a dynamic server mount to stand
  on — though C# servers serve `/_meta` and the REST contract for the browser runtime.

## When to use which

Generate the layer when the code is the product: it is typed end to end, an adopter can
read it, edit it or eject its generator, and it runs with no MetaObjects package installed
for the entity and model code.

Read the metadata at runtime when the layer is the same for every entity and nobody will
customise it per entity: an admin console, a back-office CRUD screen, a prototype whose
model changes daily. The cost is the list above.

The example does both at once, which is the arrangement it is meant to show: generated
types and name constants under the hand-written rules, and one metadata-driven mechanism
for everything that is the same for every entity.
