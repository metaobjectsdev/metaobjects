- **codegen-ts: `promptRender()` exports `<Name>Settings`.** The object holds the `model` and
  `maxTokens` a `template.prompt` declares, so a call site reads them instead of retyping them. A
  prompt that declares neither gets no export.
  Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.
