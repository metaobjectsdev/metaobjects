// `meta verify` — the model-rules gate (round 2 call 16(a)).
//
// A provider registers whole-model rules with `TypeRegistry.registerModelRule`; the loader
// copies them onto the root. This gate runs each rule once over the loaded model and reports
// its findings at the two severities every other gate uses: `error` fails the run, `warn` is
// advice. The rules themselves live with the providers that register them; this file holds
// only the hook's own contract, which `fixtures/model-rules-conformance/` pins for every port:
//
//   ERR_MODEL_RULE_FAILED        a rule threw, or returned a finding whose severity is not
//                                `error` or `warn`. Reported once per rule, at `error`, naming
//                                the rule and its provider; that rule's other findings are
//                                dropped. The other rules still run.
//
// A node on a finding is reported at its package-qualified address; a finding may instead
// give a `path` for something that is not a node.
//
// A model that registers no rule gets no diagnostics, no summary line and no gate row, so a
// project with no rule-registering provider sees nothing change.

import {
  MODEL_RULE_SEVERITIES,
  type MetaRoot,
  type ModelRuleContext,
  type ModelRuleFinding,
  type RegisteredModelRule,
} from "@metaobjectsdev/metadata";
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

/** How a registered rule is named in a diagnostic about the rule itself. */
function ruleName(r: RegisteredModelRule): string {
  return r.providerId === undefined ? `"${r.rule.id}"` : `"${r.rule.id}" of provider "${r.providerId}"`;
}

/** Why a finding's severity is unusable, or undefined when it is `error` or `warn`. */
function severityBreach(f: unknown): string | undefined {
  const severity = typeof f === "object" && f !== null ? (f as { severity?: unknown }).severity : undefined;
  if (typeof severity === "string" && (MODEL_RULE_SEVERITIES as readonly string[]).includes(severity)) return undefined;
  return `a finding with severity ${JSON.stringify(severity)}; a finding's severity is "error" or "warn"`;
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

/**
 * Run every registered model rule once over `root`, in registration order. `context` is what a
 * rule may read beside the model: the project's settings, when it has a settings file.
 */
export function checkModelRules(root: MetaRoot, context: ModelRuleContext = {}): ModelRulesCheckResult {
  const registered = root.modelRules;
  if (registered.length === 0) return { diagnostics: [], summary: undefined };
  const diagnostics: Diagnostic[] = [];
  for (const r of registered) {
    let findings: Diagnostic[];
    try {
      findings = [];
      for (const f of r.rule.check(root, context)) {
        const breach = severityBreach(f);
        if (breach !== undefined) throw new SeverityBreach(breach);
        findings.push(toDiagnostic(f));
      }
    } catch (err) {
      const why =
        err instanceof SeverityBreach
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

class SeverityBreach extends Error {}
