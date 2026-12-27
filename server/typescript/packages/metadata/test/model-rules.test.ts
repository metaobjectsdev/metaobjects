// Model rules (round 2 call 16(a)): a provider registers whole-model rules, the registry keeps
// each with the provider whose turn registered it, and the loader copies them onto the root.
// Running them is `meta verify`'s job (`cli/src/lib/model-rules-check.ts`); the loader never does.

import { describe, expect, test } from "bun:test";
import { composeRegistry, type MetaDataTypeProvider } from "../src/provider.js";
import { TypeRegistry } from "../src/registry.js";
import { coreProviders } from "../src/core-types.js";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import { modelRulesOf, type ModelRule, type RegisteredModelRule } from "../src/model-rules.js";
import { DEFAULT_IS_EXPRESSION_RULE_ID } from "../src/persistence/db/default-expression.js";
import { SYSTEMS_CORE_PROVIDER_ID } from "../src/core/systems/systems-provider.js";
import { SCREENS_PROVIDER_ID } from "../src/presentation/screens/screens-provider.js";

/** The bundled providers' own rules: core's `credential-by-view`, the db provider's (default-expression.ts),
 *  the systems provider's (systems-rules.ts), and the screens provider's `groups` rule. */
const CORE_RULES = [
  ["credential-by-view", "metaobjects-core-types"],
  ["append-only-cascade-delete", "metaobjects-core-types"],
  [DEFAULT_IS_EXPRESSION_RULE_ID, "metaobjects-db"],
  ["apis", SYSTEMS_CORE_PROVIDER_ID],
  ["extracts", SYSTEMS_CORE_PROVIDER_ID],
  ["schedules", SYSTEMS_CORE_PROVIDER_ID],
  ["security", SYSTEMS_CORE_PROVIDER_ID],
  ["triggers", SYSTEMS_CORE_PROVIDER_ID],
  ["groups", SCREENS_PROVIDER_ID],
];

const ids = (rules: readonly RegisteredModelRule[]) => rules.map((r) => [r.rule.id, r.providerId]);

const MODEL = JSON.stringify({
  "metadata.root": {
    package: "acme",
    children: [{ "object.value": { name: "Note", children: [{ "field.string": { name: "text" } }] } }],
  },
});

function rule(id: string, check: ModelRule["check"] = () => []): ModelRule {
  return { id, check };
}

function ruleProvider(id: string, ...rules: ModelRule[]): MetaDataTypeProvider {
  return {
    id,
    dependencies: ["metaobjects-core-types"],
    registerTypes(registry) {
      for (const r of rules) registry.registerModelRule(r);
    },
  };
}

describe("TypeRegistry.registerModelRule", () => {
  test("keeps each rule with the provider whose turn registered it, in order", () => {
    const a = rule("a");
    const b = rule("b");
    const c = rule("c");
    const registry = composeRegistry([...coreProviders, ruleProvider("pack-one", a, b), ruleProvider("pack-two", c)]);
    expect(ids(registry.modelRules())).toEqual([
      ...CORE_RULES,
      ["a", "pack-one"],
      ["b", "pack-one"],
      ["c", "pack-two"],
    ]);
  });

  test("a rule registered outside a provider's turn has no provider", () => {
    const registry = new TypeRegistry();
    registry.registerModelRule(rule("loose"));
    expect(registry.modelRules()).toEqual([{ rule: expect.objectContaining({ id: "loose" }), providerId: undefined }]);
  });

  test("the bundled providers register credential-by-view (core), default-is-expression (db), apis/extracts/schedules/security (systems) and groups (screens)", () => {
    expect(ids(composeRegistry(coreProviders).modelRules())).toEqual(CORE_RULES);
  });

  test("a sealed registry refuses a rule", () => {
    const registry = new TypeRegistry();
    registry.seal();
    let code: unknown;
    try {
      registry.registerModelRule(rule("late"));
    } catch (e) {
      code = (e as { code?: unknown }).code;
    }
    expect(code).toBe("ERR_REGISTRY_SEALED");
  });

  test("modelRules() is a copy, so a caller cannot add a rule through it", () => {
    const registry = new TypeRegistry();
    registry.registerModelRule(rule("one"));
    (registry.modelRules() as unknown[]).push({ rule: rule("smuggled"), providerId: undefined });
    expect(registry.modelRules()).toHaveLength(1);
  });
});

describe("the loader carries the rules onto the root", () => {
  test("the root holds the rules of the registry it was loaded with", async () => {
    const registry = composeRegistry([...coreProviders, ruleProvider("pack-one", rule("a"))]);
    const result = await new MetaDataLoader({ registry }).load([new InMemoryStringSource(MODEL)]);
    expect(result.errors).toEqual([]);
    expect(ids(modelRulesOf(result.root))).toEqual([...CORE_RULES, ["a", "pack-one"]]);
  });

  test("the loader never runs a rule", async () => {
    let ran = false;
    const registry = composeRegistry([
      ...coreProviders,
      ruleProvider("pack-one", rule("throws", () => {
        ran = true;
        throw new Error("must not run at load");
      })),
    ]);
    const result = await new MetaDataLoader({ registry }).load([new InMemoryStringSource(MODEL)]);
    expect(result.errors).toEqual([]);
    expect(ran).toBe(false);
  });

  test("a default load carries the core rules", async () => {
    const result = await new MetaDataLoader().load([new InMemoryStringSource(MODEL)]);
    expect(ids(modelRulesOf(result.root))).toEqual(CORE_RULES);
  });
});
