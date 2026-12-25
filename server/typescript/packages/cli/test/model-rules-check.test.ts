// The model-rules runner's contract checks the shared corpus cannot express (a rule registered
// outside any provider, a finding whose severity a typed rule could not return). The corpus,
// fixtures/model-rules-conformance/, covers the rest.
import { describe, expect, test } from "bun:test";
import {
  MetaDataLoader,
  InMemoryStringSource,
  SYSTEMS_CORE_PROVIDER_ID,
  SCREENS_PROVIDER_ID,
  composeRegistry,
  coreProviders,
  type ModelRule,
} from "@metaobjectsdev/metadata";
import { checkModelRules, ERR_MODEL_RULE_FAILED } from "../src/lib/model-rules-check.js";

const MODEL = JSON.stringify({
  "metadata.root": { package: "acme", children: [{ "object.value": { name: "Note", children: [{ "field.string": { name: "text" } }] } }] },
});

async function run(rules: ModelRule[], providerId?: string) {
  const registry = composeRegistry(coreProviders);
  const register = () => { for (const r of rules) registry.registerModelRule(r); };
  if (providerId === undefined) register();
  else registry.runAsProvider(providerId, register);
  const result = await new MetaDataLoader({ registry }).load([new InMemoryStringSource(MODEL)]);
  expect(result.errors).toEqual([]);
  // Core's own bundled rules (core-types + systems) are set aside, as the corpus does: these cases
  // are about the runner, over the rules each one registers.
  result.root.modelRules = result.root.modelRules.filter(
    (r) =>
      r.providerId !== "metaobjects-core-types" &&
      r.providerId !== SYSTEMS_CORE_PROVIDER_ID &&
      r.providerId !== SCREENS_PROVIDER_ID,
  );
  return checkModelRules(result.root);
}

const failing = (findings: unknown[]): ModelRule => ({ id: "bad", check: () => findings as never });

describe("checkModelRules", () => {
  test("a rule registered outside any provider is named without one", async () => {
    const { diagnostics, summary } = await run([{ id: "loose", check: () => { throw new Error("x"); } }]);
    expect(diagnostics[0]?.message).toStartWith(`model rule "loose" threw: x.`);
    expect(summary).toEqual({ rules: 1, providers: 0 });
  });

  test("a finding's node is reported at its package-qualified address", async () => {
    const { diagnostics } = await run(
      [{ id: "node", check: (root) => [{ severity: "warn", code: "WARN_X", node: root.objects()[0]!.fields()[0]!, message: "m" }] }],
      "p",
    );
    expect(diagnostics).toEqual([{ severity: "warn", code: "WARN_X", path: "acme::Note.text", message: "m" }]);
  });

  const breaches: [string, unknown, string][] = [
    ["not an object", "oops", `returned a finding with severity undefined; a finding's severity is "error" or "warn"`],
    ["an unknown severity", { severity: "info", code: "WARN_X", message: "m" }, `returned a finding with severity "info"; a finding's severity is "error" or "warn"`],
  ];
  for (const [what, finding, why] of breaches) {
    test(`a finding that is ${what} fails the rule`, async () => {
      const { diagnostics } = await run([failing([finding])], "p");
      expect(diagnostics).toHaveLength(1);
      expect(diagnostics[0]!.code).toBe(ERR_MODEL_RULE_FAILED);
      expect(diagnostics[0]!.severity).toBe("error");
      expect(diagnostics[0]!.message).toContain(`model rule "bad" of provider "p" ${why}`);
    });
  }

  test("no registered rule: no summary", async () => {
    expect(await run([])).toEqual({ diagnostics: [], summary: undefined });
  });

  test("the core providers' own rules run on every load: a clean model finds nothing", async () => {
    const result = await new MetaDataLoader({ registry: composeRegistry(coreProviders) }).load([new InMemoryStringSource(MODEL)]);
    expect(checkModelRules(result.root)).toEqual({ diagnostics: [], summary: { rules: 6, providers: 3 } });
  });
});
