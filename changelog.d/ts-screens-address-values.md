- **TypeScript client tier: generated screens obey address filters and start values without view groups.**
  `screensRoutes()`, `tanstackGridHook()`, `formFile()`, and `useEntityForm()` now carry address
  filters and create-form start values on models without `group.views`, matching grouped models:
  - `use<Entity><Grid>Grid` accepts optional `{ filter, pageSize, enabled }` on every model and
    combines the address filter with any grid `@filter` preset and column filters through the shared
    `combineFilters` helper in `@metaobjectsdev/runtime-web` (also reused by `useEntityListData` and
    Angular's `EntityListController` so overlapping keys compose with `and` rather than replacing an
    existing filter).
  - Plain generated `<Entity>Form` components accept optional `initialValues` (layered above
    `@default` via `mergeFormDefaults`, coercing URL string values for numeric and boolean fields)
    without switching to edit mode (`defaultValues` continues to select edit mode), so saving
    always submits a create rather than an update.
  - Projects that pass neither a filter nor start values keep the same runtime behavior.
