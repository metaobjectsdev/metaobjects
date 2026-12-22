- **The published `@metaobjectsdev/cli` package leaves out its JavaScript source maps**, as
  `@metaobjectsdev/codegen-ts` already does. The install is 0.7 MB smaller. The TypeScript source and
  the declaration maps still ship, so go-to-definition works as before.
