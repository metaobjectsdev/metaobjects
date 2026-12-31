// The shared capability list holds (Part 1), the blocks it writes are current (Part 2), and the
// requirement codes the shared rules name are exactly the ones the code raises.
import { describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ERROR_CODES } from "@metaobjectsdev/metadata";
import {
  buildAgentContextShared,
  CAPABILITIES_FILE,
  checkCapabilityList,
  expandPortTokens,
  fillBlocks,
  GENERATOR_MANIFEST_PATH,
  JOINED_CAPABILITIES_FILE,
  joinCapabilities,
  joinNames,
  loadCapabilityList,
  loadGeneratorManifest,
  loadTypeRegistry,
  releaseLine,
  REQUIREMENT_RULES_FILE,
  TYPE_REGISTRY_PATH,
  type CapabilityList,
  type GeneratorManifest,
  type TypeRegistryEntry,
} from "../../src/agent-context/capabilities.js";
import { CLAIM_ALLOWLIST_FILE, lintClaims, markdownBlocks } from "../../src/agent-context/claim-lint.js";
import { checkLedgerLinks, loadLedger, resolveRef } from "../../src/agent-context/ledger-link.js";

const REPO_ROOT = join(import.meta.dir, "../../../../../..");
const CONTENT_ROOT = join(REPO_ROOT, "agent-context");
const LEDGER = await loadLedger(join(REPO_ROOT, "metaobjects"));

describe("the shared capability list holds", () => {
  const list = loadCapabilityList(CONTENT_ROOT);
  const manifest = loadGeneratorManifest(REPO_ROOT);
  const registry = loadTypeRegistry(REPO_ROOT);

  test("every registered subtype and generator is in a row, and every name in it is real", () => {
    expect(checkCapabilityList(list, manifest, registry, REPO_ROOT)).toEqual([]);
    const ports = new Map(joinCapabilities(list, manifest, LEDGER).rows.map((r) => [r.id, r.ports]));
    expect(checkLedgerLinks(list, LEDGER, ports)).toEqual([]);
  });

  test("the committed blocks are what the build writes", () => {
    const stale = [...buildAgentContextShared(REPO_ROOT, LEDGER)]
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
    sections: [], rows, unlisted: {}, noCapability: {}, uncoveredRequirements: {},
  });

  const ports = (row: Partial<CapabilityList["rows"][number]>): string[] =>
    joinCapabilities(list([{ id: "r", capability: "R", ...row }]), manifest).rows[0]!.ports;

  test("a row reaches every port its gaps do not rule out", () => {
    const why = "Not built.";
    expect(ports({ types: ["origin.function"] })).toEqual(["typescript", "csharp", "rust"]);
    expect(ports({ generators: ["a"], gaps: { csharp: { state: "missing", why }, rust: { state: "refused", why } } })).toEqual(["typescript"]);
    expect(ports({ generators: ["a"], gaps: { "csharp, rust": { state: "missing", why } } })).toEqual(["typescript"]);
    expect(ports({ evidence: ["x"], gaps: { csharp: { state: "partly", why, without: ["c"] }, rust: { state: "untested", why } } }))
      .toEqual(["typescript", "csharp", "rust"]);
    expect(ports({ generators: ["a"], gaps: { "[csharp, rust]": { state: "missing", why } } })).toEqual(["typescript"]);
    expect(ports({ generators: ["a"], gaps: { csharp: { state: "missing", why }, rust: { through: "csharp" } } })).toEqual(["typescript"]);
  });

  test("words no tool writes code from reach no port, and a pack is a TypeScript one", () => {
    expect(ports({ types: ["field.string"], loadsOnly: true })).toEqual([]);
    expect(ports({ evidence: ["x"], pack: "aws" })).toEqual(["typescript"]);
  });

  test("an unlisted generator, an unknown type and a typed ports list are refused", () => {
    const problems = checkCapabilityList(
      list([{ id: "r", capability: "R", generators: ["a"], types: ["field.nope"], ports: ["rust"] } as CapabilityList["rows"][number]]),
      manifest, registry, REPO_ROOT,
    );
    expect(problems).toContain("generator b is in no capability row (add one, or list it under unlisted with a reason)");
    expect(problems).toContain("row r: type field.nope is not in fixtures/registry-conformance/expected-registry.json");
    expect(problems).toContain("row r: unknown key ports");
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
    const { findings, unusedAllowed } = lintClaims(REPO_ROOT, version, LEDGER);
    expect(findings.map((f) => `${f.kind}: ${f.file}: ${f.text.slice(0, 160)}`)).toEqual([]);
    expect(unusedAllowed.map((a) => `${a.file}: ${a.text.slice(0, 160)}`)).toEqual([]);
  });

  // Oracle: the committed joined capability list (generated from the registries, held current
  // by "the committed blocks are what the build writes"), not the lint's own matching. A lint that
  // exempts a port's own page from "only in X", or never fires, fails here.
  test("a planted false port claim is flagged and a true one passes", () => {
    const joined = JSON.parse(readFileSync(join(CONTENT_ROOT, JOINED_CAPABILITIES_FILE), "utf8")) as {
      ports: string[];
      rows: Array<{ generators: string[]; ports: string[] }>;
    };
    const display: Record<string, string> = {
      typescript: "TypeScript", csharp: "C#", java: "Java", kotlin: "Kotlin", python: "Python", rust: "Rust",
    };
    // Every row naming the generator has exactly these ports, so a claim about it has one answer.
    const exact = (g: string): string[] | undefined => {
      const rows = joined.rows.filter((r) => r.generators.includes(g));
      return rows.every((r) => r.ports.join() === rows[0]!.ports.join()) ? rows[0]!.ports : undefined;
    };
    const generators = [...new Set(joined.rows.flatMap((r) => r.generators))].filter((g) => exact(g) !== undefined).sort();
    // A generator in C# and in some other port: "only in C#" is false.
    const notOnlyCsharp = generators.find((g) => exact(g)!.includes("csharp") && exact(g)!.length > 1)!;
    // A generator not in every port: "every port" is false.
    const notEvery = generators.find((g) => exact(g)!.length > 0 && exact(g)!.length < joined.ports.length)!;
    // A generator in exactly one port: "only in <that port>" is true.
    const onlyOne = generators.find((g) => exact(g)!.length === 1)!;
    // A generator in every port: "every port" is true of it alone.
    const inEvery = generators.find((g) => exact(g)!.length === joined.ports.length)!;
    expect([notOnlyCsharp, notEvery, onlyOne, inEvery].every((g) => g !== undefined)).toBe(true);

    const falseExclusive = `The \`${notOnlyCsharp}\` generator is only in C# today.`;
    const falseEvery = `The \`${notEvery}\` generator ships in every port.`;
    const trueExclusive = `The \`${onlyOne}\` generator is only in ${display[exact(onlyOne)![0]!]} today.`;
    const trueEvery = `The \`${inEvery}\` generator ships in every port.`;
    // Two capabilities named in one block: the true one cannot carry the false one.
    const mixedEvery = `The \`${inEvery}\` and \`${notEvery}\` generators ship in every port.`;
    const mixedExclusive = `The \`${onlyOne}\` and \`${inEvery}\` generators are only in ${display[exact(onlyOne)![0]!]} today.`;
    const scratch = process.env["DEV_SCRATCH"] ?? tmpdir();
    mkdirSync(scratch, { recursive: true });
    const root = mkdtempSync(join(scratch, "claim-lint-"));
    try {
      for (const rel of [GENERATOR_MANIFEST_PATH, TYPE_REGISTRY_PATH, `agent-context/${CAPABILITIES_FILE}`]) {
        mkdirSync(dirname(join(root, rel)), { recursive: true });
        cpSync(join(REPO_ROOT, rel), join(root, rel));
      }
      const page = "agent-context/skills/planted/references/csharp.md";
      mkdirSync(dirname(join(root, page)), { recursive: true });
      writeFileSync(join(root, page), `${falseExclusive}\n\n${falseEvery}\n\n${trueExclusive}\n\n${trueEvery}\n\n${mixedEvery}\n\n${mixedExclusive}\n`);
      const flagged = lintClaims(root, version, LEDGER).findings.filter((f) => f.kind === "port-status").map((f) => f.text);
      expect(flagged.sort()).toEqual([falseEvery, falseExclusive, mixedEvery, mixedExclusive].sort());
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // Oracle: a copy of the ledger with one promise set to partial by hand, so the expected status
  // comes from the test, not from whichever row the real ledger happens to have not live. The
  // allowlist exempts a block from the port-status check only: an allowlisted block that hides
  // the status is still flagged.
  test("a port claim about a capability whose ledger promise is not live must say its status", () => {
    const list = loadCapabilityList(CONTENT_ROOT);
    const live = joinCapabilities(list, loadGeneratorManifest(REPO_ROOT), LEDGER);
    const target = live.rows
      .filter((r) => r.ledger === undefined && r.types.length > 0 && r.ports.length === live.ports.length)
      .map((r) => ({ row: r, refs: list.rows.find((l) => l.id === r.id)!.requirements ?? [] }))
      .find(({ refs }) => refs.length > 0 && refs.every((ref) => resolveRef(LEDGER, ref).length === 1))!;
    expect(target).toBeDefined();
    const node = resolveRef(LEDGER, target.refs[0]!)[0]!;
    const ledger = { nodes: LEDGER.nodes.map((n) => (n === node ? { ...n, status: "partial" } : n)) };
    const type = target.row.types[0]!;
    const silent = `Use \`${type}\` in every port.`;
    const stated = `\`${type}\` is in every port, and its ledger promise is still partial.`;
    const allowlisted = `\`${type}\` works here as it does in the other ports.`;
    const scratch = process.env["DEV_SCRATCH"] ?? tmpdir();
    mkdirSync(scratch, { recursive: true });
    const root = mkdtempSync(join(scratch, "claim-lint-ledger-"));
    try {
      for (const rel of [GENERATOR_MANIFEST_PATH, TYPE_REGISTRY_PATH, `agent-context/${CAPABILITIES_FILE}`]) {
        mkdirSync(dirname(join(root, rel)), { recursive: true });
        cpSync(join(REPO_ROOT, rel), join(root, rel));
      }
      const page = "agent-context/skills/planted/SKILL.md";
      mkdirSync(dirname(join(root, page)), { recursive: true });
      writeFileSync(join(root, page), `${silent}\n\n${stated}\n\n${allowlisted}\n`);
      writeFileSync(
        join(root, "agent-context", CLAIM_ALLOWLIST_FILE),
        JSON.stringify({ allowed: [{ file: page, text: allowlisted, reason: "planted" }] }),
      );
      const { findings, unusedAllowed } = lintClaims(root, version, ledger);
      expect(findings.filter((f) => f.kind === "ledger-status").map((f) => f.text).sort()).toEqual([allowlisted, silent].sort());
      expect(findings.filter((f) => f.kind === "port-status")).toEqual([]);
      expect(unusedAllowed).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("blocks are paragraphs, bullets and table rows, and fenced code is skipped", () => {
    expect(markdownBlocks("a\nb\n\n- c\n  d\n- e\n| x | y |\n```\nskip\n```\nf\n")).toEqual([
      "a b", "- c d", "- e", "| x | y |", "f",
    ]);
  });
});
