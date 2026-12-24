- **`@metaobjectsdev/docs-site` and `@metaobjectsdev/render` no longer ship their JavaScript source maps**,
  as `codegen-ts` and `cli` already do not. The type declarations, their maps and the TypeScript source are
  still in both packages, so go-to-definition works as before.
