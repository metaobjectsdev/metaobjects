- **The published `@metaobjectsdev/metadata` and `@metaobjectsdev/sdk` packages leave out their
  JavaScript source maps**, as `@metaobjectsdev/codegen-ts` and `@metaobjectsdev/cli` already do.
  The TypeScript source and declaration maps still ship, so go-to-definition works as before.
