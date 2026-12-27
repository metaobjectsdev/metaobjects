- **cross-port metadata, fix: array fields extending a filterable or sortable field no longer
  inherit `@filterable` or `@sortable`.** A list field (`isArray: true`) that extends a scalar key
  carrying `@filterable` or `@sortable` previously inherited those flags and was refused at load
  with `ERR_FILTERABLE_UNSUPPORTED_SUBTYPE` / `ERR_SORTABLE_UNSUPPORTED_SUBTYPE` unless the author
  wrote both as `false` by hand. Effective attribute resolution in TypeScript, Python, Java/Kotlin,
  C# and Rust now excludes inherited `@filterable` and `@sortable` on array fields so validation,
  filter/sort allowlists, docs views and effective serialization all agree. Flags written directly
  on the list itself still take effect (`@filterable: true` / `@sortable: true` remain refused, and
  existing explicit `false` lines stay legal). Pinned across all five loaders by
  `fixtures/conformance/extends-array-field-drops-filter-sort/` and
  `fixtures/conformance/error-extends-array-field-own-filterable/`.
