# UI catalog and component maps (TypeScript)

The generated client tier is the React generators (`formFile()`, `recordFile()`, `screensModelFile()`), the grid generators
(`tanstackGrid()`, `tanstackGridHook()`), the record-admin screen (`recordAdmin()`) and the hooks generator (`tanstackQuery()`). It writes
its markup through a **component map**: one module in your app that names the component to use
for each piece of the screen. Change the look by changing that module. You never edit a
generator to restyle.

The **UI catalog** lists the pieces and the props each one receives. It is a contract, not a
look: it ships no styling.

## Catalog v0

v0 is what the TypeScript form and grid generators already emitted, written down as a contract,
plus the two pieces that compose them into a screen. It adds no metadata vocabulary.

| Name | What it is | Used by |
|---|---|---|
| `Form` | the form element | form |
| `FormActions` | the row of buttons at the foot of a form | form |
| `Field` | one field's label, control and validation message | form |
| `FormSection` | a nested value object, or one item of a repeatable group | form |
| `FieldArray` | a repeatable group (an array of value objects) | form |
| `TextInput` | a single-line input (text, number, date, time, ...) | form |
| `TextArea` | a multi-line input (`view.textarea`) | form |
| `Select` | a dropdown (an enum, `view.dropdown`) | form |
| `Checkbox` | a boolean (`view.checkbox`, or no view) | form |
| `RadioGroup` | radio buttons over an enum (`view.radio`) | form |
| `Button` | a button; the form's submit is `type: "submit"`, `variant: "primary"` | form, screen |
| `DataGrid` | the server-driven grid: the grid hook's result plus columns and grid config | grid, screen |
| `Page` | a titled screen with an optional row of actions | screen |
| `Panel` | a titled panel for the create and edit forms | screen |

The types live in `@metaobjectsdev/runtime-web` (`UI_CATALOG_COMPONENTS`, `UiCatalogProps`, and
one `Ui<Name>Props` per name). They are framework-neutral: they are generic in what a child, an
event, a ref and a column definition are. `@metaobjectsdev/react` instantiates them for React as
`UiComponentMap`.

A bound control (`TextInput`, `TextArea`, `Select`, `Checkbox`, `RadioGroup`) receives the form
library's `name`, `onChange`, `onBlur` and `ref`, and must pass all of them to its native
element. A control that drops the `ref` does not show the initial value when the form edits an
existing row.

Pieces that need more than v0 carries are not in v0: a reference picker, a detail list and a
confirm dialog. A delete action needs the confirm dialog, so v0 has no delete. Catalog v1 adds
some of them (below). Adding a name is a new catalog version (`UI_CATALOG_VERSION`).

## Catalog v1

v1 extends v0 without changing it. `UI_CATALOG_VERSION` is `"1"`. The v1 names are
`UI_CATALOG_V1_COMPONENTS`; `UI_CATALOG_COMPONENTS` is v0 plus v1. A v0 component map still
compiles and draws unchanged.

| Name | What it is |
|---|---|
| `Frame` | the app shell; receives the typed menu data (`UiMenuItem`, `UiBreadcrumbItem`) |
| `Record` | a read-only record view: sections of labelled fields (`UiRecordSection`, `UiRecordField`) |
| `RelatedList` | a list of rows that belong to another record |
| `Action` | a named action on a page or row |
| `ChoicePicker` | a choice among options (`UiChoiceOption`) |
| `Notice` | a message with a tone (`UiNoticeTone`) |

v1 also fixes `UiDataGridProps` to include `actions` and `emptyState`, and one optional `controls`
that carries what a whole [list](screens-shared-file.md#lists) adds: column filters, paging, selection
and column choice. A `DataGrid` of your own that ignores `controls` draws the plain grid.
`defaultDataGrid` in `@metaobjectsdev/tanstack` forwards all three. The types live in `@metaobjectsdev/runtime-web`, and
`@metaobjectsdev/react` draws the six parts by default in `defaultComponents`. How an app
supplies them through its shared screen file is in
[`screens-shared-file.md`](screens-shared-file.md).

## The component map module

The map module exports `components`:

```tsx
// src/ui/component-map.tsx
import { defaultComponents, type UiComponentMap } from "@metaobjectsdev/react";
import { defaultDataGrid } from "@metaobjectsdev/tanstack";
import { MyTextInput, MyButton } from "./my-design-system";

export const components: UiComponentMap = {
  ...defaultComponents,
  DataGrid: defaultDataGrid,
  TextInput: MyTextInput,
  Button: MyButton,
};
```

`defaultComponents` renders the plain markup the form generator writes without a map, with the
same `metaobjects-*` classes, so `@metaobjectsdev/react/form.css` styles both. `defaultDataGrid`
is `<EntityGrid>`. Keep the defaults you like and replace the rest. A component kit can ship a
whole map.

Point the generators at it. A relative specifier is resolved from the output root, as `dbImport`
is. A package name is used as written.

```ts
formFile({ componentMap: "./ui/component-map" }),
tanstackGrid({ componentMap: "./ui/component-map" }),
tanstackGridHook(),
tanstackQuery(),
recordAdmin({ componentMap: "./ui/component-map" }),
```

With **no** `componentMap`, `formFile()` and `tanstackGrid()` emit what they emitted before
the catalog existed, with four exceptions. Field editability follows `takesInput(field, mode)`:
fields that take no input (joined `origin.*` fields, `@autoSet` timestamps, and
`@mutability: "readOnly"` fields) are not drawn on create and render as read-only values
(`.metaobjects-field-value`, without an input control) on edit; a `@mutability: "writeOnce"`
field or an assigned primary key (no `@generation` or `@generation: "assigned"`) renders as an
input on create and as a read-only value on edit. An int, long, double, float or currency member of a nested value object
now registers with `numberValueAs`, so it submits a number; a decimal member keeps its string.
A top-level currency field that is not an array now renders `<CurrencyInput>` through react-hook-form's
`<Controller>`, so it submits integer minor units, and a blank amount is omitted on create and
sent as `null` on edit. A `@required` one is natively `required`; with a `@default` it is
required only on edit, so the default can fill a blank on create. With a map:

- the form renders every piece of its markup through the map, except an image field, which
  keeps `<ImageUpload>`, and a currency field, which keeps `<CurrencyInput>`, each inside the
  map's `Field`. A boolean is a `Checkbox` whether or not it declares `view.checkbox`;
- the columns module also exports one `<Entity><Grid>DataGrid` component per grid. That
  component renders the map's `DataGrid` with the grid's columns and config, so you spread the
  grid hook's result into it. Pass `columns` to draw columns of your own instead.

## The record-admin screen

`recordAdmin()` (in `@metaobjectsdev/codegen-ts-tanstack`) writes `<Entity>.admin.tsx`: a
list, create and edit screen, derived entirely from metadata the other generators already read.

- It lists through the entity's default `layout.dataGrid` (the one named `default`, else the
  first).
- **New** opens the generated form in a `Panel` and saves with `useCreate<Entity>()`.
- Clicking a row opens the same form, filled with that row, and saves with
  `useUpdate<Entity>()`. A key the caller assigns, a `@mutability: "writeOnce"` field, and any
  joined, `@autoSet`, or `@mutability: "readOnly"` field render as read-only values on edit.
- The form's submit button stays disabled while a save is in flight. Every **New** or row
  click opens a fresh form, and a save that finishes after you closed its panel or opened
  another one leaves the open panel alone.
- The mutation hooks invalidate the entity's queries, so the grid refreshes after a save. A
  failed save shows the server's message in the panel.

It emits for an entity that gets a generated form, declares a `layout.dataGrid`, and has a
declared single-field primary key. An entity that declares no key gets no screen. It skips TPH subtypes: their rows live in the base's polymorphic grid. It
imports the files of `formFile()`, `tanstackGrid()`, `tanstackGridHook()` and `tanstackQuery()`
from the same target, so wire those beside it.

Without a `componentMap`, the screen assembles the default map itself from
`@metaobjectsdev/react` and `@metaobjectsdev/tanstack`, so it works with no map configured. It
mounts like any component, inside `<EntityFetcherProvider>` and a React Query client:

```tsx
import { SubscriberAdmin } from "./generated/Subscriber.admin";

<SubscriberAdmin title="Subscribers" />
```

`meta eject record-admin` copies the generator and its renderer into your repo to own, like
every other reference generator.

## Scope

TypeScript only. The catalog adds no metamodel vocabulary, and no other port reads it. The
other ports' client tiers are unchanged.

## See also

- [`docs/features/screens-shared-file.md`](screens-shared-file.md) — shared screen file
  (`defineScreens`, `Place`, `webOpen`, `GridState`, `PartState`, `words`) and the catalog v1
  screen parts (`Frame`, `Record`, `RelatedList`, `Action`, `ChoicePicker`, `Notice`)
- [`docs/recipes/screen-events.md`](../recipes/screen-events.md) — order of events and
  browser tests for hand-written screens around generated lists, forms, and record-admin
  screens
