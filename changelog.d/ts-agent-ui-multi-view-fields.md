- **codegen-ts: `agentDocsFile()` now documents entities that inherit a field with multiple
  named views and declare no `group.views`.** `renderAgentUiPage()` lists every declared named
  view in the field's `Control` cell instead of stopping with `CodegenError`, while
  `viewForContext()` and `buildEntityUiDescriptor()` keep throwing `CodegenError` where a screen
  must choose one view. Projects without such fields are unchanged. Generated-output change —
  regenerate to pick it up.
