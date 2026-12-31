- **Forms made from operation input objects support edit mode and clear emptied optional fields, plus three web screen overrides.**
  Generated React forms (`<Input>.form.tsx`) and runtime `<MetaForm>` built from an operation
  input value object (`operation.command @inputRef` or `formFile({ inputs })`) previously ran in
  create mode only, dropping emptied optional fields instead of sending `null`. They now enter edit
  mode when given `defaultValues`, `mode="update"`, or `initialValues` on a `PATCH`/`PUT`
  operation, send `null` for emptied optional fields while keeping untouched fields as before, and
  keep create mode unchanged. Command input value modules (`<Input>.ts`) with optional fields now
  also export `<Input>InsertWithNullsSchema`, which `operations.contract.ts` uses for
  `operation.command` inputs so generated services accept and preserve `null`. Generated-output
  change — regenerate to pick it up; three-way merge preserves hand edits. Files that change on
  regeneration: `<Input>.form.tsx` for operation input objects, `<Input>.ts` for command input
  objects with optional fields, `operations.contract.ts` for commands taking them, and the
  `openapi` document and `contract-schema` `<Input>.create.schema.json`, where optional command
  input fields become `["<type>", "null"]`.
  - `@metaobjectsdev/tanstack`: `EntityListView`'s failed-state retry button now reads
    `table.labels.tryAgain` or `screens.page.labels.tryAgain` (default `"Try again"`), and
    `SimplePager` / `GridPager` Previous and Next buttons accept `attrs.pagerPrevious` and
    `attrs.pagerNext`.
  - `@metaobjectsdev/runtime-web`: `extractServerFormError` now checks
    `<Entity>.<action>.validation` and `form.validation` in `words` before falling back to
    `"Please fix the highlighted fields."`.
