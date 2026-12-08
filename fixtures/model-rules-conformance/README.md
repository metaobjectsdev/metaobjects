# `verify` model-rules conformance corpus

A provider can register **model rules**: checks that read the whole loaded model at once, which a
per-node validator cannot do, and that may report advice as well as errors. `meta verify` runs
each registered rule once over the loaded model and reports its findings. The loader never runs a
rule, so a rule can never stop a model from loading. Round 2 of the systems design chose this hook
(call 16(a)); the rules for APIs and extracts are the first that will run on it.

This corpus pins the **hook**: how a port runs registered rules and reports what they return. It
is not about any particular rule. Each later rule set adds its own cases, naming its own provider,
in the same format.

TypeScript is the reference: `TypeRegistry.registerModelRule` and `ModelRule` in
`server/typescript/packages/metadata/src/model-rules.ts`, and the runner in
`server/typescript/packages/cli/src/lib/model-rules-check.ts`. Its runner for this corpus is
`server/typescript/packages/cli/test/model-rules-conformance.test.ts`. Only TypeScript has the
hook today; the format names nothing TypeScript-specific, so another port can adopt it as is.

## The contract

A rule belongs to the provider whose registration turn registered it. Rules run in registration
order. Each finding has:

- `severity`: `error` (fails `verify`) or `warn` (advice; never fails it);
- `code`: `ERR_<NAME>` or `WARN_<NAME>`, upper case. An advisory is `WARN_`; there is no `ADV_`
  prefix. A `WARN_` code may be reported at `error`, because a project setting may promote it. An
  `ERR_` code is never reported at `warn`;
- `message`: a non-empty string;
- at most one of a node and a path. A finding about a node is reported at the node's
  package-qualified dotted address (`acme::shop::Order.status`, the address
  `fixtures/rules-check-conformance/` uses). A finding about something that is not a node (a
  settings key) gives that path as a string. A finding with neither has no `path`.

The hook's own diagnostic:

| Code | Severity | When |
|---|---|---|
| `ERR_MODEL_RULE_FAILED` | `error` | A rule threw, or returned a finding that breaks the contract above. One diagnostic per rule, with no `path`. The rule's other findings, including those it returned before the bad one, are not reported. The remaining rules still run. |

Its message is, exactly:

```
model rule "<rule id>" of provider "<provider id>" <why>. Its findings are not reported; fix the rule or leave its provider out.
```

where `<why>` is one of:

| Cause | `<why>` |
|---|---|
| The rule threw | `threw: <the error's message>` |
| `severity` is not `error` or `warn` | `returned a finding with severity <severity as JSON>; a finding's severity is "error" or "warn"` |
| `code` has the wrong shape | `returned a finding with code <code as JSON>; a code is ERR_<NAME> or WARN_<NAME> in upper case, and an advisory is WARN_, never ADV_` |
| An `ERR_` code at `warn` | `returned the error code <code> at severity "warn"; an advisory is written WARN_` |
| No message | `returned a finding (<code>) with no message` |
| Both a node and a path | `returned a finding (<code>) that gives both a node and a path` |
| A path that is not a string | `returned a finding (<code>) whose path is not a string` |

The checks run in the order of that table, from severity down. A rule registered outside any
provider (a hand-built registry) is named `model rule "<rule id>"` with no provider clause; a
case cannot express that, so no case here covers it.

When no rule is registered, `verify` reports nothing for the hook: no diagnostics, no summary and
no gate row. Otherwise the summary counts the rules run and the distinct providers that
registered them.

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
| `advisory-prefix` | One finding: `warn`, `ADV_PROBE_ADVICE`, message `advice`. |
| `setting-then-advisory-prefix` | The `settings-path` finding, then the `advisory-prefix` finding. |
| `error-code-at-warn` | One finding: `warn`, `ERR_PROBE_DEMOTED`, message `demoted`. |

## Cases

| Case | What it pins |
|---|---|
| `no-rules` | No rule registered: no diagnostics and no summary. |
| `clean-rules` | Two rules from two providers that find nothing: a summary, no diagnostics. |
| `error-and-advisory` | One rule reports an error and another an advisory, each at its node's address. |
| `promoted-advisory` | A `WARN_` code reported at `error` is kept as it is. |
| `path-finding` | A finding about a path rather than a node. |
| `rule-throws` | A rule that throws becomes `ERR_MODEL_RULE_FAILED`, and the next rule still runs. |
| `advisory-prefix-refused` | An `ADV_` code is refused. |
| `error-code-at-warn-refused` | An `ERR_` code at `warn` is refused. |
| `partial-findings-dropped` | A rule's good findings before a bad one are not reported. |

## Fixture format

Each case is a directory:

- `input/` holds one or more metadata documents (`.yaml` or `.json`).
- `options.json` holds `{ "rules": [{ "provider": "<id>", "rule": "<probe rule>" }, ...] }`: the
  rules to register, in registration order, each under the provider id given. The runner
  composes one provider per distinct id, in order of first appearance, after the bundled
  providers, and each registers its rules during its own turn.
- `expected.json` holds `{ "diagnostics": [...], "summary": { "rules": n, "providers": n } | null }`.

A runner loads `input/` strict, in ascending file-name order, with those providers, asserts no
load errors, runs the hook and compares. `diagnostics` is an unordered multiset of
`(severity, code, path, message)`, where an absent `path` is its own value; `message` is
compared exactly. `summary` is `null` when no rule is registered.

`expected.json` is written by hand from the reference. A committed `expected.json` is never
edited to make a port pass.
