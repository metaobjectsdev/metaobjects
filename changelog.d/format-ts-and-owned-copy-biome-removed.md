- **Breaking — `formatTs` and the Biome owned-copy comparison are removed (TypeScript).** The
  no-op `formatTs` export, kept so an owned 1.2 generator copy still loaded, is gone: generation
  runs no formatter, and a copy that wants one calls its own. `meta eject`'s owned-copy report no
  longer loads Biome's WebAssembly build: it compares the copy and the reference line by line,
  trimmed, ignoring trailing commas, blank lines and import order. A copy re-wrapped by your own
  formatter (lines joined or split) now reads `differs` where it read `reformatted`.
  `@metaobjectsdev/cli` drops its `@biomejs/js-api` and `@biomejs/wasm-nodejs` dependencies.
- **The `meta` CLI installs 12 MB smaller** (34.6 MB, from 46.6 MB): it no longer depends on
  `@biomejs/js-api` and `@biomejs/wasm-nodejs`, and `docs-site` no longer depends on `yaml`.
