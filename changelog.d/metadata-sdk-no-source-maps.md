- **`@metaobjectsdev/metadata` and `@metaobjectsdev/sdk` no longer ship their JavaScript source maps**,
  as `codegen-ts`, `cli`, `docs-site` and `render` already do not. The CLI install is 1.2 MB smaller;
  the type declarations, their maps and the TypeScript source still ship, so go-to-definition works as
  before.
