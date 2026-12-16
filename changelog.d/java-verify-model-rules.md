- **`mvn metaobjects:verify` runs model rules, and checks the systems model (plan row H-java,
  ADR-0070 Amendment 5, Java and Kotlin).** Java now has the model-rule hook: a provider registers
  whole-model rules with `MetaDataRegistry.registerModelRule(ModelRule)`, the loader carries them on
  `MetaRoot.getModelRules()` without running them, and `metaobjects:verify` runs each one, logs
  `metaobjects:verify — model rules: N rule(s) from M provider(s).` and its findings, and fails the
  build on an `error` finding (a `warn` never fails it). A rule that throws, or returns a finding
  whose severity is not `error` or `warn`, is reported as `ERR_MODEL_RULE_FAILED`. The Java systems
  provider registers the same three rules as TypeScript and C#, with the same codes, messages and
  scoping: `ERR_API_NO_PROVIDER`, `ERR_API_TWO_PROVIDERS`, `ERR_API_NOT_CARRIED`,
  `ERR_EXTRACT_NOT_GRANTED`, `WARN_MATVIEW_NEVER_REFRESHED`, `ERR_EXTRACT_SHAPE_MISMATCH` and
  `ERR_SCHEDULE_BREAKS_PROMISE`. Kotlin runs the same Maven goal, so it gets them too. Java runs
  `fixtures/model-rules-conformance/` and the rules arm and `"verify"` cases of
  `fixtures/systems-conformance/`.
  - **What you will see.** Every `mvn metaobjects:verify` now logs the model-rules summary line
    (`3 rule(s) from 1 provider(s)`); a model with no system finds nothing and passes as before.
    `WARN_ADOPTED_KEY_UNNAMED` stays in the TypeScript delivery pack. No vocabulary changes;
    `metamodelVersion` is unchanged.
