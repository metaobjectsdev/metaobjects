- **codegen-ts: a contract-only target writes the client `<Entity>Filter`.** An entity with a
  table rendered to a `runtime: false` target (a web or contract-only package) exported its plain
  shape without `<Entity>Filter`, while `tanstackGridHook()` imports that name unconditionally —
  the generated grid hook did not compile (TS2305). The entity file now writes the filter there
  too, byte-identical to the one the runtime target writes, as its own documentation always
  promised: abstract objects, plain value objects and TPH subtypes are unchanged, the filter is
  never written twice, and no `drizzle-orm` or `runtime-ts` import enters a contract-only file.
  Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.
