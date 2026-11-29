- **Breaking — the vendored ts-poet printer is removed; TypeScript codegen is writer-only.**
  `@metaobjectsdev/codegen-ts` no longer exports `code`, `imp`, `joinCode`, `Code` or `Import`,
  and `TsWriter` no longer accepts a `Code`. Use the writer fragments: `frag`, `joinFrags`,
  `importName`, `importType`, `Frag` and `TsImport` (`writer/ts-fragment.ts`). The queries
  template's `render*Fn` and `schemaInputType` forms are removed, and the config loader no longer
  rewrites a `ts-poet` import. Generator copies ejected in 1.2 that use any of these no longer
  load: re-eject them (`meta eject <name> --force`). The `contract-types` output changes layout
  only (one statement per line, double-quoted imports in the writer's order); the requirement-test
  scaffolds and the client directive are now written through the writer, byte for byte as before.
  `api-doc-render.ts` moved onto the code writer with unchanged output.
