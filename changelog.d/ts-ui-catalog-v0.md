- **TypeScript client tier: UI catalog v0, component maps and a record-admin screen.** The
  catalog types (`UI_CATALOG_COMPONENTS`, `UiCatalogProps` and one `Ui<Name>Props` per name in
  `@metaobjectsdev/runtime-web`) describe what the form and grid generators already emit: form,
  field shell, five controls, nested and repeatable groups, button and data grid, plus `Page`
  and `Panel` for a screen. `formFile()` and `tanstackGrid()` take a `componentMap` option. When
  it is set, the form renders through the app's map, and the columns module exports an
  `<Entity><Grid>DataGrid` component. Without it, their output is unchanged, with three
  exceptions below: assigned primary keys, int, long, double, float and currency members of a
  nested value object, and top-level currency fields.
  `@metaobjectsdev/react` ships `defaultComponents` and `UiComponentMap`, and
  `@metaobjectsdev/tanstack` ships `defaultDataGrid`. The new ejectable `recordAdmin()` generator
  (`meta eject record-admin`) writes `<Entity>.admin.tsx`, a list, create and edit screen
  derived from the generated form, grid and hooks. With no map configured, it renders through
  the default components. TypeScript only, and no metamodel vocabulary. See
  `docs/features/ui-catalog.md`. Generated-output change — regenerate to pick it up; three-way
  merge preserves hand edits. The changes that ride along:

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
    the same for an int, long, double, float or currency member of a nested value object, which
    the generated form registers directly. There a blank member is `undefined` on edit too,
    because the value object is written whole and its schema takes no null member.
  - **Generated forms render a currency field as `<CurrencyInput>`.** A top-level
    `field.currency` was a plain input that submitted a string, which the `z.number().int()`
    schema refused. `formFile()` now binds `@metaobjectsdev/react`'s `<CurrencyInput>` (integer
    minor units, with the field's `@currency` and its `view.currency` `@locale`) through
    react-hook-form's `<Controller>`, with or without a `componentMap`. With a map it sits inside
    the map's `Field`, as `<ImageUpload>` does, because catalog v0 has no currency control. A
    blank amount stays blank: it is omitted on create and sent as `null` on edit. A required
    amount is natively `required`; with a `@default` it is required only on edit, so the
    default can fill a blank on create. An array of amounts keeps the plain control other array fields get.
  - **`<CurrencyInput>` accepts no amount, commits on Enter and edits in the locale's notation.**
    `value` is now `number | null | undefined`, and `null` or `undefined` renders an empty box.
    The new optional `onClear` is called when the user empties a box that held an amount;
    without it the old behavior (`onChange(0)`) stays. Focusing and leaving the box without
    editing it emits nothing. Enter commits the typed amount, so a form submitted with Enter
    saves what is on screen. Focus writes the amount with the decimal separator the locale uses
    for money, which `parseCurrency` reads, so a `de-DE` amount edits as `12,50` and a `fr-CH`
    one as `12.50` (its plain numbers use a comma), and neither is misread on blur. The new
    `currencyDecimalSeparator(currency, locale)` in `@metaobjectsdev/runtime-web` returns it.
    Existing callers that pass a number compile unchanged.
  - **A boolean with no view renders through the map's `Checkbox`.** With a `componentMap`, a
    `field.boolean` that declares no `view.checkbox`, top-level or in a nested value object, is
    asked of `Checkbox`, not `TextInput`.
