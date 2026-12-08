// `meta verify` — the model-rules gate (round 2 call 16(a)).
//
// A provider registers whole-model rules with `TypeRegistry.registerModelRule`; the loader
// copies them onto the root. This gate runs each rule once over the loaded model and reports
// its findings at the two severities every other gate uses: `error` fails the run, `warn` is
// advice. The rules themselves live with the providers that register them; this file holds
// only the hook's own contract, which `fixtures/model-rules-conformance/` pins for every port:
//
//   ERR_MODEL_RULE_FAILED        a rule threw, or returned a finding that breaks the contract
//                                below. Reported once per rule, at `error`, naming the rule
//                                and its provider; that rule's other findings are dropped,
//                                because a rule that broke its contract once is not trusted
//                                for the rest. The other rules still run.
//
// A finding's contract (`ModelRuleFinding`):
//   - `severity` is `error` or `warn`;
//   - `code` is `ERR_<NAME>` or `WARN_<NAME>` in upper case. An advisory is `WARN_`, never
//     `ADV_`. A `WARN_` code may be reported at `error` (a setting promoted it); an `ERR_`
//     code is never reported at `warn`;
//   - `message` is a non-empty string;
//   - at most one of `node` and `path`. A node is reported at its package-qualified address.
//
// A model that registers no rule gets no diagnostics, no summary line and no gate row, so a
// project with no rule-registering provider sees nothing change.

import { MODEL_RULE_SEVERITIES, type MetaRoot, type ModelRuleFinding, type RegisteredModelRule } from "@metaobjectsdev/metadata";
import type { Diagnostic } from "./requirement-check.js";
import { rulesAddress } from "./rules-check.js";

export const ERR_MODEL_RULE_FAILED = "ERR_MODEL_RULE_FAILED";

/** What `meta verify` prints on every run that has a rule to run. */
export interface ModelRulesSummary {
  /** Rules run. */
  readonly rules: number;
  /** Providers that registered them; a rule registered outside a provider counts as none. */
  readonly providers: number;
}

export interface ModelRulesCheckResult {
  readonly diagnostics: Diagnostic[];
  /** Undefined when no rule is registered. */
  readonly summary: ModelRulesSummary | undefined;
}

const CODE_SHAPE = /^(ERR|WARN)_[A-Z0-9]+(_[A-Z0-9]+)*$/;

/** How a registered rule is named in a diagnostic about the rule itself. */
function ruleName(r: RegisteredModelRule): string {
  return r.providerId === undefined ? `"${r.rule.id}"` : `"${r.rule.id}" of provider "${r.providerId}"`;
}

/** Why a finding breaks the contract, or undefined when it keeps it. */
function contractBreach(f: unknown): string | undefined {
  if (typeof f !== "object" || f === null) return "a finding that is not an object";
  const { severity, code, message, node, path } = f as Partial<Record<keyof ModelRuleFinding, unknown>>;
  if (typeof severity !== "string" || !(MODEL_RULE_SEVERITIES as readonly string[]).includes(severity)) {
    return `a finding with severity ${JSON.stringify(severity)}; a finding's severity is "error" or "warn"`;
  }
  if (typeof code !== "string" || !CODE_SHAPE.test(code)) {
    return `a finding with code ${JSON.stringify(code)}; a code is ERR_<NAME> or WARN_<NAME> in upper case, and an advisory is WARN_, never ADV_`;
  }
  if (code.startsWith("ERR_") && severity === "warn") {
    return `the error code ${code} at severity "warn"; an advisory is written WARN_`;
  }
  if (typeof message !== "string" || message === "") return `a finding (${code}) with no message`;
  if (node !== undefined && path !== undefined) return `a finding (${code}) that gives both a node and a path`;
  if (path !== undefined && typeof path !== "string") return `a finding (${code}) whose path is not a string`;
  return undefined;
}

function toDiagnostic(f: ModelRuleFinding): Diagnostic {
  const path = f.node !== undefined ? rulesAddress(f.node) : f.path;
  return {
    severity: f.severity,
    code: f.code,
    ...(path !== undefined && path !== "" ? { path } : {}),
    message: f.message,
  };
}

/** Run every registered model rule once over `root`, in registration order. */
export function checkModelRules(root: MetaRoot): ModelRulesCheckResult {
  const registered = root.modelRules;
  if (registered.length === 0) return { diagnostics: [], summary: undefined };
  const diagnostics: Diagnostic[] = [];
  for (const r of registered) {
    let findings: Diagnostic[];
    try {
      findings = [];
      for (const f of r.rule.check(root)) {
        const breach = contractBreach(f);
        if (breach !== undefined) throw new ContractBreach(breach);
        findings.push(toDiagnostic(f));
      }
    } catch (err) {
      const why =
        err instanceof ContractBreach
          ? `returned ${err.message}`
          : `threw: ${err instanceof Error ? err.message : String(err)}`;
      diagnostics.push({
        severity: "error",
        code: ERR_MODEL_RULE_FAILED,
        message: `model rule ${ruleName(r)} ${why}. Its findings are not reported; fix the rule or leave its provider out.`,
      });
      continue;
    }
    diagnostics.push(...findings);
  }
  const providers = new Set(registered.flatMap((r) => (r.providerId === undefined ? [] : [r.providerId])));
  return { diagnostics, summary: { rules: registered.length, providers: providers.size } };
}

class ContractBreach extends Error {}
