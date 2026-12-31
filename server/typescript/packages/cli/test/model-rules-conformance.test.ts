// Model-rules conformance corpus — fixtures/model-rules-conformance/ (round 2 call 16(a)).
//
// The corpus pins the hook, not any rule: each case names probe rules from the README's
// catalogue, which this runner implements, registers them under the providers the case names,
// loads the input strict and compares what the hook reports. `expected.json` is hand-written.
import { describe, test, expect } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  MetaDataLoader,
  composeRegistry,
  coreProviders,
  type MetaDataTypeProvider,
  type MetaRoot,
  type ModelRule,
  type ModelRuleFinding,
} from "@metaobjectsdev/metadata";
import { checkModelRules, type ModelRulesSummary } from "../src/lib/model-rules-check.js";

const CORPUS_DIR = join(import.meta.dir, "../../../../../fixtures/model-rules-conformance");

interface Finding { severity: string; code: string; path?: string; message: string }
interface Expected { diagnostics: Finding[]; summary: ModelRulesSummary | null }
interface Options { rules: { provider: string; rule: string }[] }

type Row = readonly [severity: string, code: string, path: string, message: string];
const row = (d: Finding): Row => [d.severity, d.code, d.path ?? "", d.message];
const rows = (ds: readonly Finding[]): string[] => ds.map((d) => JSON.stringify(row(d)));

// The README's probe catalogue.
function lowerCase(root: MetaRoot, severity: ModelRuleFinding["severity"]): ModelRuleFinding[] {
  return root
    .objects()
    .filter((o) => /^[a-z]/.test(o.name))
    .map((o) => ({
      severity,
      code: "WARN_PROBE_OBJECT_NAME_CASE",
      node: o,
      message: `object "${o.name}" starts with a lower-case letter`,
    }));
}
const SETTING: ModelRuleFinding = { severity: "warn", code: "WARN_PROBE_SETTING", path: "settings.probe", message: "the probe setting is read" };
const PROBES: Record<string, ModelRule["check"]> = {
  none: () => [],
  "objects-without-fields": (root) =>
    root
      .objects()
      .filter((o) => o.fields().length === 0)
      .map((o) => ({ severity: "error", code: "ERR_PROBE_OBJECT_NO_FIELDS", node: o, message: `object "${o.name}" declares no field` })),
  "lower-case-objects": (root) => lowerCase(root, "warn"),
  "lower-case-objects-promoted": (root) => lowerCase(root, "error"),
  "settings-path": () => [SETTING],
  throws: () => {
    throw new Error("probe failure");
  },
};

function providersFor(options: Options): MetaDataTypeProvider[] {
  const byProvider = new Map<string, ModelRule[]>();
  for (const { provider, rule } of options.rules) {
    const check = PROBES[rule];
    if (check === undefined) throw new Error(`options.json names an unknown probe rule "${rule}"`);
    const list = byProvider.get(provider) ?? [];
    list.push({ id: rule, check });
    byProvider.set(provider, list);
  }
  return [...byProvider].map(([id, rules]) => ({
    id,
    dependencies: ["metaobjects-core-types"],
    registerTypes(registry) {
      for (const r of rules) registry.registerModelRule(r);
    },
  }));
}

function documentedCases(): string[] {
  const readme = readFileSync(join(CORPUS_DIR, "README.md"), "utf8");
  const section = readme.split(/^## /m).find((s) => s.startsWith("Cases\n"));
  if (section === undefined) throw new Error("README.md has no '## Cases' section");
  return [...section.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]!);
}

const cases = readdirSync(CORPUS_DIR).filter((n) => statSync(join(CORPUS_DIR, n)).isDirectory()).sort();

describe("model-rules conformance corpus", () => {
  test("every case on disk is documented in the README, and nothing else is", () => {
    expect(cases.length).toBeGreaterThan(0);
    expect(documentedCases().sort()).toEqual(cases);
  });

  for (const name of cases) {
    test(name, async () => {
      const caseDir = join(CORPUS_DIR, name);
      const expected = JSON.parse(readFileSync(join(caseDir, "expected.json"), "utf8")) as Expected;
      const options = JSON.parse(readFileSync(join(caseDir, "options.json"), "utf8")) as Options;
      const registry = composeRegistry([...coreProviders, ...providersFor(options)]);
      const result = await MetaDataLoader.fromDirectory(join(caseDir, "input"), { strict: true, registry });
      expect(result.errors.map(String)).toEqual([]);
      // The corpus pins the hook over the rules a case names. The rules TypeScript's own core
      // registers (the systems provider's, held by fixtures/systems-conformance/) are set aside,
      // so a port with no core rules runs the same cases (the README, "The bundled providers").
      const probeProviders = new Set(options.rules.map((r) => r.provider));
      result.root.modelRules = result.root.modelRules.filter((r) => r.providerId !== undefined && probeProviders.has(r.providerId));
      const { diagnostics, summary } = checkModelRules(result.root);
      expect(rows(diagnostics)).toEqual(rows(expected.diagnostics));
      expect(summary ?? null).toStrictEqual(expected.summary);
      proveCase(`model-rules-conformance/${name}`);
    });
  }
});
