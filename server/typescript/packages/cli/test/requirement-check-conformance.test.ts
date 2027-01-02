// Cross-port requirement-check conformance corpus — fixtures/requirement-check-conformance/.
//
// The requirement gate is core (`meta verify` is a drift gate), and ADR-0057 puts it in
// every port. This corpus is what holds the other four to this one: the same inputs, the
// same diagnostics down to the message text, the same summary counts.
//
// Every case is LOADED strict first, so "this model loads today" is proven by the fixture
// rather than asserted in prose, and only then checked. `expected.json` is written from
// this implementation by `scripts/write-requirement-corpus-expected.ts` and reviewed by
// hand; this runner is what stops it drifting afterwards.
import { describe, test, expect } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  ATTR_SUBTYPE_INT,
  ATTR_SUBTYPE_STRING,
  MetaData,
  MetaDataLoader,
  REQUIREMENT_SUBTYPE_ARCHITECTURAL,
  REQUIREMENT_SUBTYPE_FUNCTIONAL,
  TYPE_METADATA,
  TYPE_REQUIREMENT,
  TypeId,
  composeRegistry,
  packageOfResolutionKey,
  coreProviders,
  rulesSettingsOf,
  type MetaDataTypeProvider,
  type TypeRegistry,
  type RulesSettings,
} from "@metaobjectsdev/metadata";
import { ConfigSchema } from "@metaobjectsdev/sdk";
import {
  checkRequirements,
  scanOptionsOf,
  scanRequirements,
  summariseRequirements,
  type RequirementSummary,
} from "../src/lib/requirement-check.js";
import { readJUnitResults } from "../src/lib/requirement-results.js";

const CORPUS_DIR = join(import.meta.dir, "../../../../../fixtures/requirement-check-conformance");

class TestEstateNode extends MetaData {}

const ESTATE_LINKS_PROVIDER: MetaDataTypeProvider = {
  id: "estate-links",
  registerTypes(registry: TypeRegistry) {
    registry.register({
      typeId: new TypeId("constant", "int"),
      description: "Test-only integer constant node.",
      factory: (typeId, name) => new TestEstateNode(typeId, name),
      childRules: [],
      attributes: [
        { name: "literal", valueType: ATTR_SUBTYPE_INT, required: true, description: "Integer value." },
      ],
    });
    registry.register({
      typeId: new TypeId("tool", "command"),
      description: "Test-only tool node that links onto requirements.",
      factory: (typeId, name) => new TestEstateNode(typeId, name),
      childRules: [],
      attributes: [
        {
          name: "claims",
          valueType: ATTR_SUBTYPE_STRING,
          isArray: true,
          required: false,
          ref: { targetType: TYPE_REQUIREMENT },
          description: "Requirements this tool links to.",
        },
      ],
    });
    registry.extend(TYPE_METADATA, "root", {
      childRules: [
        { childType: "constant", childSubType: "*", childName: "*" },
        { childType: "tool", childSubType: "*", childName: "*" },
      ],
    });
    registry.extend(TYPE_REQUIREMENT, REQUIREMENT_SUBTYPE_FUNCTIONAL, {
      attributes: [
        {
          name: "dependsOnValue",
          valueType: ATTR_SUBTYPE_STRING,
          isArray: true,
          required: false,
          ref: { targetType: "constant" },
          description: "Constants this requirement depends on.",
        },
        {
          name: "relatesTo",
          valueType: ATTR_SUBTYPE_STRING,
          required: false,
          ref: { targetType: TYPE_REQUIREMENT },
          description: "Requirement-to-requirement link (must not count as an estate link).",
        },
      ],
    });
    registry.extend(TYPE_REQUIREMENT, REQUIREMENT_SUBTYPE_ARCHITECTURAL, {
      attributes: [
        {
          name: "dependsOnValue",
          valueType: ATTR_SUBTYPE_STRING,
          isArray: true,
          required: false,
          ref: { targetType: "constant" },
          description: "Constants this architectural requirement depends on.",
        },
      ],
    });
  },
};

const NAMED_PROVIDERS: ReadonlyMap<string, MetaDataTypeProvider> = new Map([
  ["estate-links", ESTATE_LINKS_PROVIDER],
]);

/** `path` is absent on a diagnostic whose subject is not a requirement (object coverage). */
interface Finding { severity: string; code: string; path?: string; message: string }
interface Expected { diagnostics: Finding[]; summary: RequirementSummary | null }

/** The whole of `options.json`. A key outside this list, or a value of the wrong type, is
 *  refused rather than ignored: a misspelt `requireImplementers`, or one written as the
 *  string "true", would otherwise run the case without the strict switch and pin the
 *  wrong severity in every port. */
const OPTION_KEYS = ["imported", "libraries", "providers", "results", "requireImplementers", "requireVerified", "verify"] as const;
interface Options {
  imported?: string[];
  libraries?: string[];
  providers?: MetaDataTypeProvider[];
  results?: string[];
  requireImplementers?: boolean;
  requireVerified?: boolean;
  settings?: RulesSettings;
}

/** A case whose `input/` must be, file for file and byte for byte, another case's. The
 *  pair differs in `options.json` only, so the two expectations isolate what the option
 *  does; an input edited on one side would quietly end that. */
const SAME_INPUT_AS: Readonly<Record<string, string>> = {
  "require-implementers": "nothing-implements-subtree",
  "ledger-empty-off": "ledger-empty-writable-entities",
  "level-one-exact": "level-one-too-many",
  "results-require-verified": "results-failed-skipped-missing",
  "results-verified-config-required": "results-failed-skipped-missing",
};

type Row = readonly [severity: string, code: string, path: string, message: string];

const row = (d: Finding): Row => [d.severity, d.code, d.path ?? "", d.message];
const order = (a: Row, b: Row): number => {
  for (let i = 0; i < a.length; i++) {
    if (a[i]! < b[i]!) return -1;
    if (a[i]! > b[i]!) return 1;
  }
  return 0;
};
/** The comparison the corpus README names: a sorted multiset of (severity, code, path, message). */
const multiset = (ds: readonly Finding[]): Row[] => ds.map(row).sort(order);

function readOptions(caseDir: string): Options {
  const file = join(caseDir, "options.json");
  if (!existsSync(file)) return {};
  const options = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const unknown = Object.keys(options).filter((k) => !(OPTION_KEYS as readonly string[]).includes(k));
  if (unknown.length > 0) throw new Error(`${file}: unknown option(s) ${unknown.join(", ")}`);

  const { imported, libraries, providers, results, requireImplementers, requireVerified, verify } = options;
  if (imported !== undefined
      && !(Array.isArray(imported) && imported.every((p): p is string => typeof p === "string"))) {
    throw new Error(`${file}: 'imported' must be an array of strings`);
  }
  if (libraries !== undefined
      && !(Array.isArray(libraries) && libraries.every((l): l is string => typeof l === "string"))) {
    throw new Error(`${file}: 'libraries' must be an array of strings`);
  }
  if (providers !== undefined
      && !(Array.isArray(providers) && providers.every((p): p is string => typeof p === "string"))) {
    throw new Error(`${file}: 'providers' must be an array of strings`);
  }
  if (results !== undefined
      && !(Array.isArray(results) && results.every((r): r is string => typeof r === "string"))) {
    throw new Error(`${file}: 'results' must be an array of strings`);
  }
  if (requireImplementers !== undefined && typeof requireImplementers !== "boolean") {
    throw new Error(`${file}: 'requireImplementers' must be a boolean`);
  }
  if (requireVerified !== undefined && typeof requireVerified !== "boolean") {
    throw new Error(`${file}: 'requireVerified' must be a boolean`);
  }
  const resolvedProviders = providers?.map((n) => {
    const p = NAMED_PROVIDERS.get(n);
    if (p === undefined) throw new Error(`${file}: unknown provider '${n}'`);
    return p;
  });
  const parsedSettings = verify === undefined
    ? undefined
    : rulesSettingsOf(ConfigSchema.pick({ verify: true }).parse({ verify }));
  return {
    ...(imported === undefined ? {} : { imported }),
    ...(libraries === undefined ? {} : { libraries }),
    ...(resolvedProviders === undefined ? {} : { providers: resolvedProviders }),
    ...(results === undefined ? {} : { results }),
    ...(requireImplementers === undefined ? {} : { requireImplementers }),
    ...(requireVerified === undefined ? {} : { requireVerified }),
    ...(parsedSettings === undefined ? {} : { settings: parsedSettings }),
  };
}

/** Every file under a case's `input/`, by name, with its content. */
function inputFiles(name: string): Record<string, string> {
  const dir = join(CORPUS_DIR, name, "input");
  return Object.fromEntries(readdirSync(dir).sort().map((f) => [f, readFileSync(join(dir, f), "utf8")]));
}

/** The case names the README's "Cases" table documents, in table order. */
function documentedCases(): string[] {
  const readme = readFileSync(join(CORPUS_DIR, "README.md"), "utf8");
  const section = readme.split(/^## /m).find((s) => s.startsWith("Cases\n"));
  if (section === undefined) throw new Error("README.md has no '## Cases' section");
  return [...section.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]!);
}

const cases = readdirSync(CORPUS_DIR).filter((n) => statSync(join(CORPUS_DIR, n)).isDirectory()).sort();

describe("requirement-check conformance corpus", () => {
  test("every case on disk is documented in the README, and nothing else is", () => {
    expect(cases.length).toBeGreaterThan(0);
    expect(documentedCases().sort()).toEqual(cases);
  });

  for (const name of cases) {
    test(name, async () => {
      const caseDir = join(CORPUS_DIR, name);
      const expectedFile = join(caseDir, "expected.json");
      if (!existsSync(expectedFile)) {
        throw new Error(
          `${name}: no expected.json. Write it with ` +
            `'bun scripts/write-requirement-corpus-expected.ts check', then review it by hand.`,
        );
      }
      const expected = JSON.parse(readFileSync(expectedFile, "utf8")) as Expected;
      const options = readOptions(caseDir);

      const twin = SAME_INPUT_AS[name];
      if (twin !== undefined) expect(inputFiles(name)).toEqual(inputFiles(twin));

      const result = await MetaDataLoader.fromDirectory(join(caseDir, "input"), {
        strict: true,
        ...(options.libraries === undefined ? {} : { libraries: options.libraries }),
        ...(options.providers === undefined ? {} : { registry: composeRegistry([...coreProviders, ...options.providers]) }),
      });
      expect(result.errors.map(String)).toEqual([]);

      const testResults = options.results === undefined ? undefined : readJUnitResults(options.results, caseDir);
      const scan = scanRequirements(result.root, {
        requireImplementers: options.requireImplementers ?? false,
        ...(options.settings === undefined ? {} : scanOptionsOf(options.settings)),
        // As `meta verify` derives it from the lock: a name in a dependency's package is imported.
        imported: (fqn) => (options.imported ?? []).includes(packageOfResolutionKey(fqn)),
        requireVerified: (options.requireVerified ?? false) || options.settings?.requirementsVerified === "required",
        ...(testResults === undefined ? {} : { testResults }),
      });
      expect(multiset(checkRequirements(result.root, scan))).toEqual(multiset(expected.diagnostics));
      expect(summariseRequirements(result.root, scan) ?? null).toStrictEqual(expected.summary);
      proveCase(`requirement-check-conformance/${name}`);
    });
  }
});
