// Cross-port renames conformance corpus — fixtures/renamed-from-check-conformance/ (ADR-0076).
//
// Every port's `verify` prints these advisories; this corpus holds the other ports to this one,
// down to the message text. `expected.json` is written from this implementation by
// `scripts/write-requirement-corpus-expected.ts renames` and reviewed by hand.
import { describe, test, expect } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  ATTR_SUBTYPE_STRING,
  MetaDataLoader,
  MetaSource,
  TYPE_SOURCE,
  TypeId,
  composeRegistry,
  coreProviders,
  rulesSettingsOf,
  type MetaDataTypeProvider,
} from "@metaobjectsdev/metadata";
import { ConfigSchema, apiGuardFromConfig } from "@metaobjectsdev/sdk";
import { checkRenames } from "../src/lib/renames-check.js";

const CORPUS_DIR = join(import.meta.dir, "../../../../../fixtures/renamed-from-check-conformance");

interface Finding { severity: string; code: string; path?: string; message: string }
interface Expected { diagnostics: Finding[] }

type Row = readonly [severity: string, code: string, path: string, message: string];
const row = (d: Finding): Row => [d.severity, d.code, d.path ?? "", d.message];
const order = (a: Row, b: Row): number => {
  for (let i = 0; i < a.length; i++) {
    if (a[i]! < b[i]!) return -1;
    if (a[i]! > b[i]!) return 1;
  }
  return 0;
};
const multiset = (ds: readonly Finding[]): Row[] => ds.map(row).sort(order);

/** A project's own provider, written with nothing but the public provider interface. */
const EXAMPLE_MARKED_NAME: MetaDataTypeProvider = {
  id: "example-marked-name",
  dependencies: ["metaobjects-core-types"],
  registerTypes(registry) {
    registry.register({
      typeId: new TypeId(TYPE_SOURCE, "topic"),
      description: "A message topic an object is read from (test-only).",
      factory: (typeId, name) => new MetaSource(typeId, name),
      childRules: [],
      attributes: [
        { name: "topic", valueType: ATTR_SUBTYPE_STRING, required: true, names: { form: "topic" }, description: "The topic's name." },
      ],
    });
  },
};
const PROVIDERS: ReadonlyMap<string, MetaDataTypeProvider> = new Map([["example-marked-name", EXAMPLE_MARKED_NAME]]);

/** The `rules` and `api` config blocks through the real config schema, and the named providers. */
function readOptions(caseDir: string) {
  const file = join(caseDir, "options.json");
  const { providers = [], ...blocks } = (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}) as
    { providers?: string[] };
  return {
    config: ConfigSchema.pick({ rules: true, api: true }).strict().parse(blocks),
    providers: providers.map((name) => {
      const provider = PROVIDERS.get(name);
      if (provider === undefined) throw new Error(`unknown provider '${name}'`);
      return provider;
    }),
  };
}

function documentedCases(): string[] {
  const readme = readFileSync(join(CORPUS_DIR, "README.md"), "utf8");
  const section = readme.split(/^## /m).find((s) => s.startsWith("Cases\n"));
  if (section === undefined) throw new Error("README.md has no '## Cases' section");
  return [...section.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]!);
}

const cases = readdirSync(CORPUS_DIR).filter((n) => statSync(join(CORPUS_DIR, n)).isDirectory()).sort();

describe("renamed-from-check conformance corpus", () => {
  test("every case on disk is documented in the README, and nothing else is", () => {
    expect(cases.length).toBeGreaterThan(0);
    expect(documentedCases().sort()).toEqual(cases);
  });

  for (const name of cases) {
    test(name, async () => {
      const caseDir = join(CORPUS_DIR, name);
      const expected = JSON.parse(readFileSync(join(caseDir, "expected.json"), "utf8")) as Expected;
      const { config, providers } = readOptions(caseDir);
      const { root, errors } = await MetaDataLoader.fromDirectory(join(caseDir, "input"), {
        strict: true,
        registry: composeRegistry([...coreProviders, ...providers]),
      });
      expect(errors.map(String)).toEqual([]);
      root.apiGuard = apiGuardFromConfig(config);
      expect(multiset(checkRenames(root, rulesSettingsOf(config)))).toEqual(multiset(expected.diagnostics));
      proveCase(`renamed-from-check-conformance/${name}`);
    });
  }
});
