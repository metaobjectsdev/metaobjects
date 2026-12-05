- **TypeScript client tier: UI catalog v0, component maps and a record-admin screen.** The
  catalog types (`UI_CATALOG_COMPONENTS`, `UiCatalogProps` and one `Ui<Name>Props` per name in
  `@metaobjectsdev/runtime-web`) describe what the form and grid generators already emit: form,
  field shell, five controls, nested and repeatable groups, button and data grid, plus `Page`
  and `Panel` for a screen. `formFile()` and `tanstackGrid()` take a `componentMap` option. When
  it is set, the form renders through the app's map, and the columns module exports an
  `<Entity><Grid>DataGrid` component. Without it, their output is unchanged, with two
  exceptions below: assigned primary keys, and numeric members of a nested value object.
  `@metaobjectsdev/react` ships `defaultComponents` and `UiComponentMap`, and
  `@metaobjectsdev/tanstack` ships `defaultDataGrid`. The new ejectable `recordAdmin()` generator
  (`meta eject record-admin`) writes `<Entity>.admin.tsx`, a list, create and edit screen
  derived from the generated form, grid and hooks. With no map configured, it renders through
  the default components. TypeScript only, and no metamodel vocabulary. See
  `docs/features/ui-catalog.md`.
- **Generated forms render an assigned primary key.** A key the caller assigns (an
  `identity.primary` with no `@generation`, on a field with no `@default`) is required by the
  InsertSchema, but the form hid it, so a create form for such an entity could never pass
  validation. `formFile()` now renders that key as an editable field on create and disables it
  on edit (when `defaultValues` is set). Generated and defaulted keys stay hidden. This
  changes the form output for those entities with or without a `componentMap`.
- **`BoundInputProps` is a typed shape.** `form.input.<field>` in `@metaobjectsdev/react` was
  `Record<string, any>`. It now declares `name`, `onChange`, `onBlur`, `ref` and `aria-label`,
  plus optional `type`, `step`, `inputMode` and `placeholder`, so a catalog `TextInput` accepts
  the spread. Spreading `form.input.<field>` is unaffected. Code that builds a
  `BoundInputProps` value by hand, such as a test stub, must now supply the required members.
- **`useEntityForm` submits number inputs as numbers.** A field whose constant has
  `htmlType: "number"` (`field.int`, `field.long`, `field.double`, `field.float`,
  including an assigned key) used to submit the input's string, which the
  generated `z.number()` schema refused. It now registers with `setValueAs`: a typed value
  becomes a number, and a blank one becomes `undefined` on create and `null` on edit. A
  `field.decimal` is a text input and keeps its string. The new `numberValueAs` export does
  the same for a nested value-object member, which the generated form registers directly.
