# Migration: owned 1.2 generator copies and the removed codegen-ts exports

**Removed in:** 1.3.0 · **Ports affected:** TypeScript
**Automatic fix:** none for the generator copies; `meta eject <name> --force` writes a fresh copy.

## Owned 1.2 generator copies no longer load

This applies to copies made by any earlier version, 1.0 and 1.1 included.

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

### When your tsconfig sets `rootDir: "src"`

Re-ejecting `entity` or `routes` (or `routes-hono`, or a service generator) also writes
`codegen/runtime/`, the HTTP adapter the generated code then imports
([what `meta eject` hands over](../own-your-codegen.md#what-meta-eject-hands-over-and-what-stays-core-typescript)).
If the tsconfig that compiles your generated code sets a `rootDir` that leaves that directory out,
`meta gen` and `meta verify --codegen` pass and your own `tsc` fails with
`TS6059: File '…/codegen/runtime/…' is not under 'rootDir'`. From 1.3.6, `meta eject` and
`meta gen` warn about it, when the project has `typescript` installed for them to read the
tsconfig with.

**What to do.** Keep importing the published adapter. Pass `runtimeImport` to each ejected generator
that takes it:

```ts
generators: [
  entityFile({ runtimeImport: "@metaobjectsdev/runtime-ts" }),
  queriesFile(),
  routesFile({ runtimeImport: "@metaobjectsdev/runtime-ts" }),
],
```

Keep `@metaobjectsdev/runtime-ts` installed, run `npm i -D @types/qs` (the adapter's types use it),
and run `meta gen` again. Nothing then imports `codegen/runtime/`, so you can delete it. To own the
adapter instead, give the tsconfig a `rootDir` that covers `codegen/runtime/`; that changes where
`tsc` writes its output under `outDir`.

## Removed exports

- `formatTs` is no longer exported from `@metaobjectsdev/codegen-ts` or `/engine`: generation runs
  no formatter (the writer lays out the text, ADR-0063). Replace `await formatTs(text)` with
  `text`, or call a formatter of your own. A generator you wrote yourself, not only an ejected
  copy, fails with `formatTs is not a function` until you do.
- The vendored ts-poet printer (`poet.ts`) and its exports (`code`, `imp`, `joinCode`, `Code` and
  the rest) are removed, and so is the CLI's rewrite of ts-poet imports in ejected copies. Lay out
  output with the code writer (`CodeWriter`, `TsWriter`, ADR-0063), exported from
  `@metaobjectsdev/codegen-ts/engine`. Where a copy built a fragment to splice into another, the
  writer's fragments replace the poet nodes: `frag` and `joinFrags` for `code` and `joinCode`,
  `importName` and `importType` for `imp`, and the `Frag` and `TsImport` types for `Code` and
  `Import`. A copy that imports `ts-poet` or those names does not compile; re-eject it.
- The entity sub-renderers (`renderZodValidators`, `renderEnumTypeAliases`,
  `renderValueObjectInterface`, `renderDrizzleSchema` and the rest) return a `Frag`, not a ts-poet
  `Code`. A `Frag` carries its imports beside its text; `joinFrags` and the writer merge them. A
  1.2 entity composer that joins the sections with `joinCode(sections).toString()` runs, but each
  section prints its own imports, so the file declares `import { z } from "zod"` once per section
  and does not compile (`Identifier 'z' has already been declared`, TS2300). `meta gen` and
  `meta verify --codegen` parse emitted TypeScript and refuse such a file by name, writing
  nothing. Compose with `joinFrags(sections, "\n")` and write it with `TsWriter.fragment(...)`, or
  re-eject `entity`.
- The queries template's seven primitives and `schemaInputType` are removed; the template writes
  each function through the writer. Each `render<Verb>Fn` returned a ts-poet `Code`; its
  replacement writes into the `TsWriter` you pass and returns nothing:

  | 1.2 | 1.3 |
  |---|---|
  | `renderFindByIdFn(entity, ctx)` | `writeFindByIdFn(w, entity, ctx, readVar?)` |
  | `renderListFn` | `writeListFn(w, entity, ctx, readVar?)` |
  | `renderCreateFn` | `writeCreateFn(w, entity, ctx)` |
  | `renderInsertPreservingFn` | `writeInsertPreservingFn(w, entity, ctx)` |
  | `renderUpdateFn` | `writeUpdateFn(w, entity, ctx)` |
  | `renderDeleteByIdFn` | `writeDeleteByIdFn(w, entity, ctx)` |
  | `renderReverseFinderFns` | `writeReverseFinderFns(w, entity, fk, ctx, readVar?)` |

  A copy of the `queries` generator that called them fails `meta gen` with `renderFindByIdFn is
  not a function`. Re-eject it (`meta eject queries --force`) and re-apply your changes; to change
  one verb's body, write your own function in its place.

## `meta eject` compares trimmed lines

`meta eject --list` no longer runs Biome over a copy before comparing it with the packaged
generator. It compares trimmed lines: indentation, trailing commas, blank lines and import order
are layout and do not count. A statement you re-wrapped across lines now reads `DIFFERS`, where
the formatter used to hide it.
