- **`metaobjects verify` runs model rules, and checks the systems model (plan row H-py, ADR-0070
  Amendment 5, Python).** Python now has the model-rule hook: a provider registers whole-model
  rules with `TypeRegistry.register_model_rule(rule)`, the loader carries them on
  `MetaRoot.model_rules` without running them, and `metaobjects verify` runs each one
  (`metaobjects.model_rules.check_model_rules`), prints
  `metaobjects verify — model rules: N rule(s) from M provider(s).` and its findings on stderr,
  and exits 1 on an `error` finding (a `warn` never does). A rule that throws, or returns a finding
  whose severity is not `error` or `warn`, is reported as `ERR_MODEL_RULE_FAILED`. The Python
  systems provider registers the same four rule groups as TypeScript, C# and Java, with the same codes,
  messages and scoping: `ERR_API_NO_PROVIDER`, `ERR_API_TWO_PROVIDERS`, `ERR_API_NOT_CARRIED`,
  `ERR_EXTRACT_NOT_GRANTED`, `WARN_MATVIEW_NEVER_REFRESHED`, `ERR_EXTRACT_SHAPE_MISMATCH`,
  `ERR_SCHEDULE_BREAKS_PROMISE`, and the `security` rules (`ERR_CLIENT_STORE_GRANT`,
  `WARN_SERVICE_RUNS_AS_OWNER`, `WARN_CREDENTIAL_SHARED`, `WARN_GRANT_ALL_OPERATIONS`). The cron reader reads numbers as JavaScript does, so an
  over-long field is a reason the schedule is not judged, never an exception. Python runs
  `fixtures/model-rules-conformance/` and the rules arm and `"verify"` cases of
  `fixtures/systems-conformance/`. A project-aware load now records its dependencies' packages on
  `MetaRoot.imported_packages`.
  - **What you will see.** Every `metaobjects verify` now prints the model-rules summary line
    (`4 rule(s) from 1 provider(s)`); a model with no system finds nothing and passes as before.
    `WARN_ADOPTED_KEY_UNNAMED` stays in the TypeScript delivery pack. No vocabulary changes;
    `metamodelVersion` is unchanged.
