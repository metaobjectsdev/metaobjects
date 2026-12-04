- **TypeScript client tier: UI catalog v0, component maps and a record-admin screen.** The
  catalog types (`UI_CATALOG_COMPONENTS`, `UiCatalogProps` and one `Ui<Name>Props` per name in
  `@metaobjectsdev/runtime-web`) describe what the form and grid generators already emit: form,
  field shell, five controls, nested and repeatable groups, button and data grid, plus `Page`
  and `Panel` for a screen. `formFile()` and `tanstackGrid()` take a `componentMap` option. When
  it is set, the form renders through the app's map, and the columns module exports an
  `<Entity><Grid>DataGrid` component. Without it, their output is byte-identical to before.
  `@metaobjectsdev/react` ships `defaultComponents` and `UiComponentMap`, and
  `@metaobjectsdev/tanstack` ships `defaultDataGrid`. The new ejectable `recordAdmin()` generator
  (`meta eject record-admin`) writes `<Entity>.admin.tsx`, a list, create and edit screen
  derived from the generated form, grid and hooks. With no map configured, it renders through
  the default components. TypeScript only, and no metamodel vocabulary. See
  `docs/features/ui-catalog.md`.
