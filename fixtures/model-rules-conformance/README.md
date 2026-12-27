# `verify` model-rules conformance corpus

A provider can register **model rules**: checks that read the whole loaded model at once, which a
per-node validator cannot do, and that may report advice as well as errors. `meta verify` runs
each registered rule once over the loaded model and reports its findings. The loader never runs a
rule, so a rule can never stop a model from loading. Round 2 of the systems design chose this hook
(call 16(a)); the rules for APIs, extracts and schedules (ADR-0070 Amendment 5) are the first
core rules that run on it.

This corpus pins the **hook**: how a port runs registered rules and reports what they return. It
is not about any particular rule. Each later rule set adds its own cases, naming its own provider,
in the same format.

TypeScript is the reference: `TypeRegistry.registerModelRule` and `ModelRule` in
`server/typescript/packages/metadata/src/model-rules.ts`, and the runner in
`server/typescript/packages/cli/src/lib/model-rules-check.ts`. Its runner for this corpus is
`server/typescript/packages/cli/test/model-rules-conformance.test.ts`. C# runs it too
(`IModelRule` and `TypeRegistry.RegisterModelRule` in `server/csharp/MetaObjects/ModelRules.cs`
and `Registry.cs`, the gate in `dotnet meta verify`, the runner
`server/csharp/MetaObjects.Conformance.Tests/ModelRulesConformanceTests.cs`), and so does Java
(`ModelRule` and `MetaDataRegistry.registerModelRule` in
`server/java/metadata/src/main/java/com/metaobjects/modelrules/` and `registry/MetaDataRegistry.java`,
the gate in `metaobjects:verify`, which Kotlin shares, the runner
`server/java/metadata/src/test/java/com/metaobjects/conformance/ModelRulesConformanceTest.java`),
and so does Python (`ModelRule` and `check_model_rules` in
`server/python/src/metaobjects/model_rules.py`, `TypeRegistry.register_model_rule` in
`registry.py`, the gate in `metaobjects verify`, the runner
`server/python/tests/conformance/test_model_rules_conformance.py`), and so does Rust (`ModelRule`
and `check_model_rules` in `server/rust/metaobjects/src/model_rules.rs`,
`TypeRegistry::register_model_rule` in `registry.rs`, the gate in a bare `cargo meta verify`, the
runner `server/rust/metaobjects/tests/model_rules_conformance.rs`). A Rust rule cannot return a bad
severity, since `Severity` has two variants; one that returns `Err` or panics is reported as
`ERR_MODEL_RULE_FAILED`.

## The contract

A rule belongs to the provider whose registration turn registered it. Rules run in registration
order. Each finding has:

- `severity`: `error` (fails `verify`) or `warn` (advice; never fails it);
- `code`: `ERR_<NAME>` or `WARN_<NAME>`, upper case. A `WARN_` code may be reported at `error`,
  because a project setting may promote it;
- `message`: a string;
- at most one of a node and a path. A finding about a node is reported at the node's
  package-qualified dotted address (`acme::shop::Order.status`, the address
  `fixtures/rules-check-conformance/` uses). A finding about something that is not a node (a
  settings key) gives that path as a string. A finding with neither has no `path`.

A rule is called with the loaded model and a context. The context's one member today is
`settings`: the project's deploy settings (`.metaobjects/settings.json`, ADR-0070), which only
TypeScript reads, so a rule in any other port sees none. `meta verify` loads them only when some
rule is registered; a settings file that does not load is reported as an `error` of this gate with
its `ERR_SETTINGS_*` code and no `path`, and the rules then run without settings. This corpus has
no settings file, so its cases are unchanged by it.

The hook's own diagnostic:

| Code | Severity | When |
|---|---|---|
| `ERR_MODEL_RULE_FAILED` | `error` | A rule threw, or returned a finding whose severity is not `error` or `warn`. One diagnostic per rule, with no `path`. The rule's other findings, including those it returned before the bad one, are not reported. The remaining rules still run. |

Its message is, exactly:

```
model rule "<rule id>" of provider "<provider id>" <why>. Its findings are not reported; fix the rule or leave its provider out.
```

where `<why>` is `threw: <the error's message>` when the rule threw, and otherwise
`returned a finding with severity <severity as JSON>; a finding's severity is "error" or "warn"`.
Nothing else about a finding is checked.

A rule registered outside any provider (a hand-built registry) is named `model rule "<rule id>"`
with no provider clause; a case cannot express that, so no case here covers it.

When no rule is registered, `verify` reports nothing for the hook: no diagnostics, no summary and
no gate row. Otherwise the summary counts the rules run and the distinct providers that
registered them.

## The bundled providers

A port's bundled providers may register model rules of their own. TypeScript's, C#'s, Java's, Python's and Rust's do: the
systems provider registers `apis`, `extracts` and `schedules` (ADR-0070 Amendment 5), held by
`fixtures/systems-conformance/`'s `"stage": "verify"` cases. This corpus is about the hook, not
those rules, so a runner judges only the rules a case's `options.json` names: it sets the bundled
providers' rules aside before running the hook, and the summary counts the case's rules alone. A
port whose core registers no rule runs the cases unchanged.

## The probe rules

The cases do not ship code. They name rules from this fixed catalogue, and a port's runner
implements each one in its test code and registers the ones a case names. Objects are the
model's top-level `object.*` nodes, in load order.

| Rule | Returns |
|---|---|
| `none` | Nothing. |
| `objects-without-fields` | For each object with no field (inherited fields count): `error`, `ERR_PROBE_OBJECT_NO_FIELDS`, the object as its node, message `object "<name>" declares no field`. |
| `lower-case-objects` | For each object whose name starts with a lower-case letter: `warn`, `WARN_PROBE_OBJECT_NAME_CASE`, the object as its node, message `object "<name>" starts with a lower-case letter`. |
| `lower-case-objects-promoted` | The same findings as `lower-case-objects`, at `error`. |
| `settings-path` | One finding: `warn`, `WARN_PROBE_SETTING`, path `settings.probe`, message `the probe setting is read`. |
| `throws` | Throws an error whose message is `probe failure`. |

## Cases

| Case | What it pins |
|---|---|
| `no-rules` | No rule registered: no diagnostics and no summary. |
| `clean-rules` | Two rules from two providers that find nothing: a summary, no diagnostics. |
| `error-and-advisory` | One rule reports an error and another an advisory, each at its node's address. |
| `promoted-advisory` | A `WARN_` code reported at `error` is kept as it is. |
| `path-finding` | A finding about a path rather than a node. |
| `rule-throws` | A rule that throws becomes `ERR_MODEL_RULE_FAILED`, and the next rule still runs. |

`append-only-cascade-delete.json` is not a hook case. It holds one model and the `<object>.<node>`
names that the core `append-only-cascade-delete` rule must flag, and every port's runner checks it.

## Fixture format

Each case is a directory:

- `input/` holds one or more metadata documents (`.yaml` or `.json`).
- `options.json` holds `{ "rules": [{ "provider": "<id>", "rule": "<probe rule>" }, ...] }`: the
  rules to register, in registration order, each under the provider id given. The runner
  composes one provider per distinct id, in order of first appearance, after the bundled
  providers, and each registers its rules during its own turn.
- `expected.json` holds `{ "diagnostics": [...], "summary": { "rules": n, "providers": n } | null }`.

A runner loads `input/` strict, in ascending file-name order, with those providers, asserts no
load errors, runs the hook and compares. `diagnostics` is compared in order, as a list of
`(severity, code, path, message)` where an absent `path` is its own value and `message` is
compared exactly. The order is part of the contract: rules run in registration order, and a
rule's findings keep the order it returned them. `summary` is `null` when no rule is registered.

`expected.json` is written by hand from the reference. A committed `expected.json` is never
edited to make a port pass.
