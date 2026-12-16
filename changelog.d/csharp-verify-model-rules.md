- **`dotnet meta verify` runs model rules, and checks the systems model (plan row H-cs, ADR-0070
  Amendment 5, C#).** C# now has the model-rule hook: a provider registers whole-model rules with
  `TypeRegistry.RegisterModelRule(IModelRule)`, the loader carries them on `MetaRoot.ModelRules`
  without running them, and `dotnet meta verify` runs each one, prints
  `dotnet meta verify — model rules: N rule(s) from M provider(s).` and its findings on stderr, and
  exits 1 on an `error` finding (a `warn` never fails it). A rule that throws, or returns a finding
  whose severity is not `error` or `warn`, is reported as `ERR_MODEL_RULE_FAILED`. The C# systems
  provider registers the same three rules as TypeScript, with the same codes, messages and scoping:
  `ERR_API_NO_PROVIDER`, `ERR_API_TWO_PROVIDERS`, `ERR_API_NOT_CARRIED`, `ERR_EXTRACT_NOT_GRANTED`,
  `WARN_MATVIEW_NEVER_REFRESHED`, `ERR_EXTRACT_SHAPE_MISMATCH` and `ERR_SCHEDULE_BREAKS_PROMISE`.
  C# runs `fixtures/model-rules-conformance/` and the rules arm and `"verify"` cases of
  `fixtures/systems-conformance/`.
  - **What you will see.** Every `dotnet meta verify` now prints the model-rules summary line
    (`3 rule(s) from 1 provider(s)`); a model with no system finds nothing and exits as before.
    `WARN_ADOPTED_KEY_UNNAMED` stays in the TypeScript delivery pack. No vocabulary changes;
    `metamodelVersion` is unchanged.
