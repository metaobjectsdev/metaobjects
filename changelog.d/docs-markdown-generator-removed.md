- **Breaking — the docs Markdown generator is removed (TypeScript).** `docsFile()` and the
  stable name `"docs"` (a Markdown page per object, the `README.md` overview with the ER diagram,
  and the `apiSurfaces` option) are gone. The model explorer (`docsSiteFile()`, `"docs-site"`) is
  the model's documentation for people, and `agentDocsFile()` (`"agent-docs"`) for a coding agent.
  A config that still lists `"docs"` or imports `docsFile` makes `meta gen` fail with a message
  that names the removal and the replacement; delete the pages it wrote (`README.md` and one
  `<Object>.md` per object under the docs target). `meta init --with-docs` now wires
  `docsSiteFile()` and `apiDocsFile()`. `apiDocsFile({ modelSurface })` now defaults to `false`
  (it used to follow whether `docsFile()` ran); `modelBaseUrl` is unchanged. The engine exports
  `buildEntityDocData`, `buildTemplateDocData`, `renderMermaidErBlock`, the `EntityDocData` /
  `TemplateDocData` types and `DocsApiSurface` / `ApiSurface` are removed with it. The metamodel
  index page (every port) now says your entities are documented by the model explorer: a
  one-sentence documentation change in `meta gen` output for projects that list `metamodel-docs`.
