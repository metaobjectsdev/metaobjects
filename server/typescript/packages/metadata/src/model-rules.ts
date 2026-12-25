// Model rules — whole-model checks a provider registers (round 2 call 16(a)).
//
// A per-node validator (`TypeDefinition.validate`) sees one node and can only fail the
// load. Some checks need the whole model at once (an API nothing carries, an extract chain
// whose shapes disagree) and some findings are advice, not errors. A model rule is that
// check: a provider registers it beside its vocabulary, `meta verify` runs it once over the
// loaded model and reports each finding at its severity. The loader never runs it, so a
// rule can never make a model fail to load.
//
// The registry keeps each rule with the provider whose turn registered it, the loader
// copies the list onto the root, and the runner (`cli/src/lib/model-rules-check.ts`) reads
// it from there. The shared case format is `fixtures/model-rules-conformance/`.

import type { MetaData } from "./shared/meta-data.js";
import type { MetaRoot } from "./shared/meta-root.js";

/** What a finding can fail. `error` fails `meta verify`; `warn` is advice and never does. */
export type ModelRuleSeverity = "error" | "warn";

/** The two severities, for a runner that checks a finding's severity. */
export const MODEL_RULE_SEVERITIES: readonly ModelRuleSeverity[] = ["error", "warn"];

/**
 * One finding of a model rule.
 *
 * `code` is `ERR_<NAME>` or `WARN_<NAME>`, upper case, as every other `meta verify` code is. A
 * `WARN_` code may be reported at `error` (a project setting can promote it, as
 * `rules.permissions.names` does).
 */
export interface ModelRuleFinding {
  readonly severity: ModelRuleSeverity;
  readonly code: string;
  readonly message: string;
  /** The node the finding is about. The runner prints its package-qualified address. */
  readonly node?: MetaData;
  /** The address, when the finding is about something that is not a node (a settings key). */
  readonly path?: string;
}

/**
 * What a rule may read beside the model. Each member is optional: a runner passes what the
 * project has, and a rule that needs something absent reports nothing about it.
 */
export interface ModelRuleContext {
  /**
   * The project's settings (`.metaobjects/settings.json` and every file it extends), as
   * `@metaobjectsdev/sdk`'s `loadSettings` returns them: the `Settings` value. Typed `unknown`
   * here because the settings reader lives in the sdk, which this package does not depend on;
   * a rule narrows it. Undefined when the project has no settings file. TypeScript reads
   * settings, so only TypeScript's runner ever passes it (ADR-0070).
   */
  readonly settings?: unknown;
  /**
   * The settings keys declared by the project's installed generators (`Generator.settingsKeys`),
   * collected by `meta verify` from `metaobjects.config.ts`. Typed `unknown` for the same reason
   * as `settings`. Undefined when no generator list is available.
   */
  readonly settingsKeys?: unknown;
}

/** A whole-model check. `check` runs once per `meta verify`, over the loaded model. */
export interface ModelRule {
  /** Names the rule in the runner's own diagnostics (a rule that throws). Unique within its provider. */
  readonly id: string;
  readonly description?: string;
  check(root: MetaRoot, context?: ModelRuleContext): Iterable<ModelRuleFinding>;
}

/** A rule as the registry keeps it: with the provider whose turn registered it. */
export interface RegisteredModelRule {
  readonly rule: ModelRule;
  /** `undefined` when registered outside any provider's turn (a hand-built registry). */
  readonly providerId: string | undefined;
}

/** The rules the load that built this tree registered, in registration order. */
export function modelRulesOf(root: MetaRoot): readonly RegisteredModelRule[] {
  return root.modelRules;
}
