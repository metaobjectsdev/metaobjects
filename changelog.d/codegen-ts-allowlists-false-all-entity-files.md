- **codegen-ts: `entityFile({ allowlists: false })` now skips filter and sort allowlists on
  one-table hierarchy subtypes and sourceless entities too.** Previously, those files routed
  through the value-object template without forwarding `allowlists`, so on a runtime target they
  still emitted `<Name>FilterAllowlist`, `<Name>SortAllowlist`, and the `@metaobjectsdev/runtime-ts`
  import. The client `<Name>Filter` type still emits, and output without `allowlists: false` is
  unchanged. Generated-output change — regenerate to pick it up; three-way merge preserves hand
  edits.
