- **`meta verify` runs whole-model rules a provider registers (TypeScript).** A provider can now
  call `registry.registerModelRule({ id, check })` during its registration turn; the loader carries
  the rules on the root, and `meta verify` runs each once over the loaded model, reporting its
  findings at `error` (fails the run) or `warn` (advice), in text and under `modelRules` and
  `modelRulesCounts` in `--format json`, with a `model-rules` gate row. A rule's codes are `ERR_` or
  `WARN_`; a rule that throws or returns a malformed finding is reported as `ERR_MODEL_RULE_FAILED`
  and the other rules still run. The loader never runs a rule. A project whose providers register
  no rule sees no change. `fixtures/model-rules-conformance/` pins the hook in a port-neutral format
  for the other ports to adopt. No vocabulary changes; `metamodelVersion` is unchanged.
