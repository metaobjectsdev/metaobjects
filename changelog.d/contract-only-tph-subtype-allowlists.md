- **codegen-ts: a contract-only target skips server filter and sort allowlists on one-table
  hierarchy subtypes.** A subtype file generated for a `runtime: false` target still emitted
  `<Sub>FilterAllowlist` and `<Sub>SortAllowlist` importing `@metaobjectsdev/runtime-ts`, so the
  package failed to compile without that runtime library installed. Subtypes now share the same
  contract-only guard as sourceless entities and keep their pure client `<Sub>Filter` type; runtime
  targets are unchanged. Generated-output change — regenerate to pick it up; three-way merge
  preserves hand edits.
