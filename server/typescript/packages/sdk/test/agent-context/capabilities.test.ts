// The shared capability list holds (Part 1), the blocks it writes are current (Part 2), and the
// requirement codes the shared rules name are exactly the ones the code raises.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ERROR_CODES } from "@metaobjectsdev/metadata";
import {
  buildAgentContextShared,
  checkCapabilityList,
  expandPortTokens,
  fillBlocks,
  joinCapabilities,
  joinNames,
  loadCapabilityList,
  loadGeneratorManifest,
  loadTypeRegistry,
  releaseLine,
  REQUIREMENT_RULES_FILE,
  type CapabilityList,
  type GeneratorManifest,
  type TypeRegistryEntry,
} from "../../src/agent-context/capabilities.js";
import { lintClaims, markdownBlocks } from "../../src/agent-context/claim-lint.js";

const REPO_ROOT = join(import.meta.dir, "../../../../../..");
const CONTENT_ROOT = join(REPO_ROOT, "agent-context");

describe("the shared capability list holds", () => {
  const list = loadCapabilityList(CONTENT_ROOT);
  const manifest = loadGeneratorManifest(REPO_ROOT);
  const registry = loadTypeRegistry(REPO_ROOT);

  test("every registered subtype and generator is in a row, and every name in it is real", () => {
    expect(checkCapabilityList(list, manifest, registry, REPO_ROOT)).toEqual([]);
  });

  test("the committed blocks are what the build writes", () => {
    const stale = [...buildAgentContextShared(REPO_ROOT)]
      .filter(([p, c]) => readFileSync(join(CONTENT_ROOT, p), "utf8") !== c)
      .map(([p]) => p);
    expect(stale, "Run: bun server/typescript/packages/sdk/scripts/build-agent-context-shared.ts").toEqual([]);
  });
});

describe("the join", () => {
  const manifest: GeneratorManifest = {
    ports: ["typescript", "csharp", "rust"],
    generators: {
      a: { ports: ["typescript"], layer: "x", tier: "y" },
      b: { ports: ["typescript", "rust"], layer: "x", tier: "y" },
    },
  };
  const registry: TypeRegistryEntry[] = [
    { type: "field", subType: "string" },
    { type: "origin", subType: "function", implementedIn: ["csharp"] },
  ];
  const list = (rows: CapabilityList["rows"]): CapabilityList => ({
    sections: [], rows, unlisted: {}, noCapability: {},
  });

  test("a generator row reaches the ports that ship one of its generators", () => {
    const j = joinCapabilities(list([{ id: "r", capability: "R", generators: ["a", "b"] }]), manifest, registry);
    expect(j.rows[0]!.ports).toEqual(["typescript", "rust"]);
  });

  test("a vocabulary row reaches the ports the registry says consume it", () => {
    const j = joinCapabilities(list([{ id: "r", capability: "R", types: ["origin.function"] }]), manifest, registry);
    expect(j.rows[0]!.ports).toEqual(["csharp"]);
  });

  test("a typed ports list wins and keeps manifest order", () => {
    const j = joinCapabilities(list([{ id: "r", capability: "R", ports: ["rust", "typescript"], evidence: ["x"] }]), manifest, registry);
    expect(j.rows[0]!.kind).toBe("behaviour");
    expect(j.rows[0]!.ports).toEqual(["typescript", "rust"]);
  });

  test("an unlisted generator, an unknown type and a port claim past the generators are refused", () => {
    const problems = checkCapabilityList(
      list([{ id: "r", capability: "R", generators: ["a"], types: ["field.nope"], ports: ["rust"], evidence: ["package.json"] }]),
      manifest, registry, REPO_ROOT,
    );
    expect(problems).toContain("generator b is in no capability row (add one, or list it under unlisted with a reason)");
    expect(problems).toContain("row r: type field.nope is not in fixtures/registry-conformance/expected-registry.json");
    expect(problems).toContain("row r: claims rust, which ships none of its generators");
    expect(problems.some((p) => p.startsWith("subtype field.string"))).toBe(true);
  });
});

describe("blocks and tokens", () => {
  test("fillBlocks rewrites only the body and refuses a block the file lacks", () => {
    const text = "a\n<!-- shared:start x -->\nold\n<!-- shared:end x -->\nb\n";
    expect(fillBlocks(text, { x: { source: "s", body: "new" } })).toBe(
      "a\n<!-- shared:start x — generated from agent-context/s; edit that, not this block -->\nnew\n<!-- shared:end x -->\nb\n",
    );
    expect(() => fillBlocks(text, { y: { source: "s", body: "" } })).toThrow("not in the file");
    expect(() => fillBlocks("<!-- shared:start z -->\n", {})).toThrow("no matching end");
  });

  test("a {{ports:id}} token names a row that exists", () => {
    const joined = { $comment: "", ports: ["typescript", "csharp"], rows: [] };
    expect(() => expandPortTokens("{{ports:nope}}", joined, {})).toThrow("no capability row nope");
  });

  test("names and release line", () => {
    expect(joinNames(["A", "B", "C"])).toBe("A, B and C");
    expect(releaseLine("1.3.1")).toBe("1.3.1 / Maven 8.3.1");
  });
});

// Every ERR_/WARN_ requirement code the TypeScript loader and verify export: the loader's error
// codes, and the code constants of the requirement gate and the requirement authoring lint.
const REQUIREMENT_CODE = /^(?:ERR|WARN)_REQUIREMENT_[A-Z0-9_]+$/;
const cliLib = (file: string): Promise<Record<string, unknown>> =>
  import(join(REPO_ROOT, "server/typescript/packages/cli/src/lib", file));
const raised = new Set<string>([
  ...ERROR_CODES.filter((c) => REQUIREMENT_CODE.test(c)),
  ...[await cliLib("requirement-check.ts"), await cliLib("requirement-lint.ts")].flatMap((mod) =>
    Object.values(mod).filter((v): v is string => typeof v === "string" && REQUIREMENT_CODE.test(v)),
  ),
]);

describe("the shared requirement rules name exactly the codes the code raises", () => {
  const named = (text: string): Set<string> =>
    new Set([...text.matchAll(/\b((?:ERR|WARN)_REQUIREMENT_[A-Z0-9_]+)\b/g)].map((m) => m[1]!));

  test("the shared rules file", () => {
    const shared = named(readFileSync(join(CONTENT_ROOT, REQUIREMENT_RULES_FILE), "utf8"));
    expect([...shared].sort()).toEqual([...raised].sort());
  });

  test("docs/features/requirements.md names every one of them", () => {
    // The page may name more: the requirement-tests generators of the other ports raise their own.
    const doc = named(readFileSync(join(REPO_ROOT, "docs/features/requirements.md"), "utf8"));
    expect([...raised].filter((c) => !doc.has(c))).toEqual([]);
  });
});

describe("the claim lint", () => {
  const version = (JSON.parse(readFileSync(join(REPO_ROOT, "server/typescript/packages/cli/package.json"), "utf8")) as { version: string }).version;

  test("no hand-written text states a port status the shared list does not confirm", () => {
    const { findings, unusedAllowed } = lintClaims(REPO_ROOT, version);
    expect(findings.map((f) => `${f.kind}: ${f.file}: ${f.text.slice(0, 160)}`)).toEqual([]);
    expect(unusedAllowed.map((a) => `${a.file}: ${a.text.slice(0, 160)}`)).toEqual([]);
  });

  test("blocks are paragraphs, bullets and table rows, and fenced code is skipped", () => {
    expect(markdownBlocks("a\nb\n\n- c\n  d\n- e\n| x | y |\n```\nskip\n```\nf\n")).toEqual([
      "a b", "- c d", "- e", "| x | y |", "f",
    ]);
  });
});
