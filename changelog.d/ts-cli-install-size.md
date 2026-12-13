- **TypeScript: the published packages are smaller.** `@metaobjectsdev/codegen-ts` no longer ships its
  JavaScript source maps, and `@metaobjectsdev/docs-site` no longer ships a second copy of the model
  explorer's theme files. The type declarations, their maps and the TypeScript source are still in the
  packages, so go-to-definition works as before. Commands and generated output are unchanged.
