- **agent context: the building skills teach what the audit scores.** The always-on file and the
  runtime, authoring, prompts, verify and codegen skills now say: use the generated names and enum
  constants, read and write through the generated layer before raw SQL, move a status through its
  declared transition or a guarded write, link a field another object owns, declare a public
  response's shape, and run `meta verify` on every path that ships. Each server reference has the
  guarded write for its language. Run `meta init --refresh-docs` to get them.
- **cli: three advisory findings.** `enum-literal` (a declared enum member typed as a string),
  `ship-without-verify` and `gen-before-verify` (`package.json` scripts that ship unverified, or
  regenerate before they verify). None fails a build, and each is declined with one
  `verify.antiPatternIgnore` line.
- **codegen-ts: `promptRender()` exports `<Name>Settings`.** The object holds the `model` and
  `maxTokens` a `template.prompt` declares, so a call site reads them instead of retyping them. A
  prompt that declares neither gets no export.
- **codegen-ts: the generated agent schema page names each enum's constant** in a new column
  (TypeScript only).
