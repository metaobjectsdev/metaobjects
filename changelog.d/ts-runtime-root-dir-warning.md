- **cli: `meta eject` and `meta gen` warn when a tsconfig's `rootDir` leaves out `codegen/runtime/`.**
  An ejected `entity` or `routes` generator imports the owned HTTP adapter from there, so a project
  that compiles with `rootDir: "src"` generated and verified green while its own `tsc` failed with
  `TS6059`. The warning names the tsconfig and the way out: `runtimeImport:
  "@metaobjectsdev/runtime-ts"` on those generators, plus `npm i -D @types/qs`. It never changes an
  exit code. The settings are read with the project's own `typescript`, so comments and `extends`
  count, and nothing is said when they cannot be read. `meta eject --format json` and `toon` carry it
  in a new `warnings` list. The
  [1.2 to 1.3 guide](docs/features/migrations/owned-generators-1.2-to-1.3.md) covers the case.
