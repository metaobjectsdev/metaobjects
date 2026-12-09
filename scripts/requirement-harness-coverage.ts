#!/usr/bin/env bun
/**
 * Requirement-harness coverage: a REPORT, not a gate.
 *
 * For every live promise in MetaObjects' own requirements ledger that has a harness slot (the L4
 * and L5 nodes `scripts/generate-requirement-harness.ts` scaffolds), this prints which capability
 * rows of the skills' shared list cover it (`agent-context/shared/capabilities.yaml`,
 * `requirements:`) and, per harness port, whether its slot is FILLED or still SKIPPED.
 *
 *   bun scripts/requirement-harness-coverage.ts           markdown: per-port summary, then one row per promise
 *   bun scripts/requirement-harness-coverage.ts --json    the same data as JSON
 *
 * HEURISTIC, and labelled so. The harness README says a filled slot moves into the port's own
 * suite; this counts a slot filled in a port when a test file of that port, outside
 * `fixtures/requirement-harness/`, carries the slot's dotted address as an exact quoted string
 * (`"metaobjects.declare.typedFieldVocabulary.fieldString"`). Naming the test (or its display name)
 * by that address is the convention that makes a filled slot findable. Nothing here runs a test.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { loadCapabilityList } from "../server/typescript/packages/sdk/src/agent-context/capabilities.js";
import { loadLedger, resolveRef } from "../server/typescript/packages/sdk/src/agent-context/ledger-link.js";
import { DEFAULT_LEDGER_DIR, REPO_ROOT } from "./lib/requirement-vocabulary.js";

const HARNESS_DIR = "fixtures/requirement-harness";
/** The slot list, read from the generated TypeScript harness: one `test.skip("<address>"` per slot. */
const HARNESS_SLOTS_FILE = `${HARNESS_DIR}/typescript/requirement-harness.test.ts`;

interface PortTree {
  port: string;
  roots: string[];
  /** Is this file a test file of the port? */
  isTest: (rel: string) => boolean;
}

const PORTS: PortTree[] = [
  {
    port: "typescript",
    roots: ["server/typescript/packages", "client/web/packages"],
    isTest: (p) => /\.(?:test|spec)\.tsx?$/.test(p) || (/\/test\//.test(p) && /\.tsx?$/.test(p)),
  },
  { port: "python", roots: ["server/python"], isTest: (p) => /(?:^|\/)test_[^/]*\.py$|_test\.py$/.test(p) },
  { port: "java", roots: ["server/java"], isTest: (p) => /\/src\/test\/.*\.java$/.test(p) },
  { port: "kotlin", roots: ["server/java"], isTest: (p) => /\/src\/test\/.*\.kt$/.test(p) },
  { port: "csharp", roots: ["server/csharp"], isTest: (p) => /Tests?\/.*\.cs$|Tests?\.cs$/.test(p) },
];

const SKIP_DIRS = new Set(["node_modules", "dist", "target", "bin", "obj", ".venv", "venv", "build", ".gradle", "__pycache__"]);

function walk(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || name.startsWith(".")) continue;
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else out.push(abs);
  }
}

/** Every quoted dotted address that appears in a port's own test files. */
function addressesInTests(tree: PortTree): Set<string> {
  const found = new Set<string>();
  for (const root of tree.roots) {
    const files: string[] = [];
    walk(join(REPO_ROOT, root), files);
    for (const abs of files) {
      const rel = relative(REPO_ROOT, abs).split(sep).join("/");
      if (rel.startsWith(HARNESS_DIR) || !tree.isTest(rel)) continue;
      for (const m of readFileSync(abs, "utf8").matchAll(/["'`]((?:metaobjects|quality)(?:\.[A-Za-z0-9_]+)+)["'`]/g)) found.add(m[1]!);
    }
  }
  return found;
}

const json = process.argv.includes("--json");
const ledger = await loadLedger(DEFAULT_LEDGER_DIR);
const slots = [...readFileSync(join(REPO_ROOT, HARNESS_SLOTS_FILE), "utf8").matchAll(/test\.skip\("([^"]+)"/g)].map((m) => m[1]!);
const byPath = new Map(ledger.nodes.map((n) => [n.path, n]));

const rowsByPath = new Map<string, string[]>();
for (const row of loadCapabilityList(join(REPO_ROOT, "agent-context")).rows) {
  for (const ref of row.requirements ?? []) {
    const m = resolveRef(ledger, ref);
    if (m.length === 1) rowsByPath.set(m[0]!.path, [...(rowsByPath.get(m[0]!.path) ?? []), row.id]);
  }
}

const filledIn = new Map(PORTS.map((t) => [t.port, addressesInTests(t)]));
const promises = slots
  .map((path) => byPath.get(path))
  .filter((n) => n !== undefined && n.status === "live")
  .map((n) => ({
    path: n!.path,
    level: n!.level,
    rows: rowsByPath.get(n!.path) ?? [],
    slots: Object.fromEntries(PORTS.map((t) => [t.port, filledIn.get(t.port)!.has(n!.path) ? "filled" : "skipped"])) as Record<string, string>,
  }));

const summary = PORTS.map((t) => {
  const filled = promises.filter((p) => p.slots[t.port] === "filled").length;
  return { port: t.port, slots: promises.length, filled, skipped: promises.length - filled };
});
const inSkills = promises.filter((p) => p.rows.length > 0).length;

if (json) {
  console.log(JSON.stringify({ heuristic: true, livePromisesWithSlots: promises.length, inSkills, summary, promises }, null, 2));
} else {
  console.log(`# Requirement-harness coverage (heuristic; not a gate)\n`);
  console.log(`${promises.length} live ledger promises have a harness slot; ${inSkills} of them are named by a capability row the skills render.\n`);
  console.log(`| Port | Slots | Filled | Skipped |\n|---|---|---|---|`);
  for (const s of summary) console.log(`| ${s.port} | ${s.slots} | ${s.filled} | ${s.skipped} |`);
  console.log(`\n| Promise | Level | Capability rows | ${PORTS.map((t) => t.port).join(" | ")} |`);
  console.log(`|---|---|---|${PORTS.map(() => "---").join("|")}|`);
  for (const p of promises) {
    console.log(`| \`${p.path.split(".").slice(1).join(".")}\` | L${p.level} | ${p.rows.join(", ") || "—"} | ${PORTS.map((t) => p.slots[t.port]).join(" | ")} |`);
  }
}
