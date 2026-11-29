# Migration: owned 1.2 generator copies and the removed codegen-ts exports

**Removed in:** 1.3.0 · **Ports affected:** TypeScript
**Automatic fix:** none for the generator copies; `meta eject <name> --force` writes a fresh copy.

## Owned 1.2 generator copies no longer load

Through 1.2 a generator could say what it provided with single-purpose markers, and the runner
also guessed from a generator's name. Both are gone.

**What breaks.** `meta gen` refuses a generator that carries any of `emitsEntityModule`,
`emitsQueries`, `emitsNames`, `emitsReportExport`, `emitsUiTier`, `emitsHonoRoutes`,
`mountsRoutes`, `emitsApiDocs`, `emitsModelDocs` or `provides.modelDocs`, and the message names
the `provides` key that replaces it. A copy whose name is `queries-file`, `entity-file`,
`routes-file` or a UI generator's name is no longer treated as providing that tier because of its name.
A copy that keeps a shipped generator's name and declares no `provides` at all still runs, and
`meta gen` warns, naming the declaration the shipped generator makes.

**What to do.** Re-eject each owned copy (`meta eject <name> --force`; `meta eject --list` shows which
copies you own) and make your edits again in the new file, or edit the copy to declare
`provides` (`entityModule`, `queries`, `names`, `reportExport`, `uiTier`, `routes`, `apiDocs`; see
[write your own generator](../../recipes/write-your-own-generator.md)).

## Removed exports

- `formatTs` (a no-op) is no longer exported from `@metaobjectsdev/codegen-ts`. Delete the import
  from an owned copy; the call did nothing.
- The vendored ts-poet printer (`poet.ts`) and its exports (`code`, `imp`, `joinCode`, `Code` and
  the rest) are removed, and so is the CLI's rewrite of ts-poet imports in ejected copies. Lay out
  output with the code writer (`CodeWriter`, `TsWriter`, ADR-0063), exported from
  `@metaobjectsdev/codegen-ts/engine`. Where a copy built a fragment to splice into another, the
  writer's fragments replace the poet nodes: `frag` and `joinFrags` for `code` and `joinCode`,
  `importName` and `importType` for `imp`, and the `Frag` and `TsImport` types for `Code` and
  `Import`. A copy that imports `ts-poet` or those names does not compile; re-eject it.
- The queries template's `render*Fn` functions and `schemaInputType` are removed; the template
  writes each function through the writer. A copy of the `queries` generator that called them
  does not compile; re-eject it.

## `meta eject` compares trimmed lines

`meta eject --list` no longer runs Biome over a copy before comparing it with the packaged
generator. It compares trimmed lines: indentation, trailing commas, blank lines and import order
are layout and do not count. A statement you re-wrapped across lines now reads `DIFFERS`, where
the formatter used to hide it.
