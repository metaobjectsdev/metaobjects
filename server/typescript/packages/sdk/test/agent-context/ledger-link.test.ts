// The link between the capability list and the requirements ledger: each check fires on the case
// it exists for, and the claim lint reads the ledger's status.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type CapabilityList, type CapabilityRow, joinCapabilities } from "../../src/agent-context/capabilities.js";
import {
  checkLedgerLinks,
  type Ledger,
  ledgerCoverage,
  ledgerNote,
  ledgerSentence,
  loadLedger,
  resolveRef,
} from "../../src/agent-context/ledger-link.js";

const REPO_ROOT = join(import.meta.dir, "../../../../../..");

const node = (path: string, level: number, status = "live", title = path) => ({
  name: path.split(".").pop()!,
  path,
  title,
  level,
  status,
  architectural: false,
  ...(path.includes(".") ? { parent: path.split(".").slice(0, -1).join(".") } : {}),
});

const LEDGER: Ledger = {
  nodes: [
    node("root", 1),
    node("root.group", 3),
    node("root.group.alpha", 4),
    node("root.group.beta", 4, "planned", "Beta"),
    node("root.group.alpha.lenient", 5),
    node("root.other", 3),
    node("root.other.gamma", 4),
    node("root.other.gamma.lenient", 5),
    node("root.gone", 3, "retired", "Gone"),
  ],
};

const list = (rows: CapabilityRow[], uncoveredRequirements: Record<string, string> = {}): CapabilityList => ({
  sections: [], rows, unlisted: {}, noCapability: {}, uncoveredRequirements,
});
const row = (id: string, requirements?: string[]): CapabilityRow => ({ id, capability: id, ...(requirements ? { requirements } : {}) });
const ports = (entries: Record<string, string[]>): Map<string, string[]> => new Map(Object.entries(entries));

describe("refs", () => {
  test("a name, or a dotted suffix when the name is shared", () => {
    expect(resolveRef(LEDGER, "alpha").map((n) => n.path)).toEqual(["root.group.alpha"]);
    expect(resolveRef(LEDGER, "lenient")).toHaveLength(2);
    expect(resolveRef(LEDGER, "gamma.lenient").map((n) => n.path)).toEqual(["root.other.gamma.lenient"]);
  });

  test("a row with no link, an unknown link or an ambiguous link fails", () => {
    const problems = checkLedgerLinks(
      list([row("none"), row("unknown", ["nope"]), row("ambiguous", ["lenient"]), row("ok", ["alpha", "gamma"])]),
      LEDGER,
      ports({}),
    );
    expect(problems.filter((p) => p.startsWith("row "))).toEqual([
      "row none: names no requirement (link the ledger node(s) it covers under requirements:)",
      "row unknown: requirement nope is not a node of the ledger",
      "row ambiguous: requirement lenient names 2 nodes (root.group.alpha.lenient, root.other.gamma.lenient); qualify it",
    ]);
  });
});

describe("status", () => {
  test("a retired promise on a row that reaches a port fails; on a row that reaches none it does not", () => {
    const l = list([row("a", ["alpha", "gamma", "gone"]), row("b", ["gone"])]);
    expect(checkLedgerLinks(l, LEDGER, ports({ a: ["typescript"], b: [] }))).toEqual([
      "row a: links retired gone but reaches typescript; a retired promise is shipped nowhere",
    ]);
  });

  test("a planned promise is written into the row's installed text, not refused", () => {
    const r = row("beta-row", ["alpha", "beta"]);
    expect(checkLedgerLinks(list([r, row("g", ["gamma"])]), LEDGER, ports({ "beta-row": ["typescript"] }))).toEqual([]);
    const note = ledgerNote(r, LEDGER)!;
    expect(note.status).toBe("planned");
    expect(ledgerSentence(note)).toBe("MetaObjects' requirements ledger says Beta (`beta`) is planned: do not present it as shipped.");
    const joined = joinCapabilities(list([r]), { ports: ["typescript"], generators: {} }, [], LEDGER);
    expect(joined.rows[0]!.ledger?.status).toBe("planned");
    expect(ledgerNote(row("live", ["alpha"]), LEDGER)).toBeUndefined();
  });
});

describe("coverage", () => {
  test("an L4 needs a row naming it; an L3 is covered through any node under it", () => {
    const cov = ledgerCoverage(list([row("a", ["alpha"])]), LEDGER);
    const by = new Map([...cov].map(([n, rows]) => [n.path, rows]));
    expect(by.get("root.group.alpha")).toEqual(["a"]);
    expect(by.get("root.group")).toEqual(["a"]);
    expect(by.get("root.other.gamma")).toEqual([]);
    expect(by.has("root.group.beta")).toBe(false); // planned: nothing to cover
    expect(by.has("root.group.alpha.lenient")).toBe(false); // L5: not held to a row
  });

  test("an uncovered live promise fails unless allowlisted, and a stale entry fails", () => {
    expect(checkLedgerLinks(list([row("a", ["alpha"])]), LEDGER, ports({}))).toEqual([
      "live L3 requirement root.other is covered by no capability row (link it from one, or list it under uncoveredRequirements with a reason)",
      "live L4 requirement root.other.gamma is covered by no capability row (link it from one, or list it under uncoveredRequirements with a reason)",
    ]);
    expect(
      checkLedgerLinks(list([row("a", ["alpha"])], { other: "why", gamma: "why", alpha: "why", beta: "why", nope: "why", "gamma.lenient": "" }), LEDGER, ports({})),
    ).toEqual([
      "uncoveredRequirements alpha: is covered by a; remove the entry",
      "uncoveredRequirements beta: is not a live L3 or L4 promise, so it needs no entry",
      "uncoveredRequirements nope: is not a node of the ledger",
      "uncoveredRequirements gamma.lenient: has no reason",
      "uncoveredRequirements gamma.lenient: is not a live L3 or L4 promise, so it needs no entry",
    ]);
  });
});

describe("the real ledger", () => {
  test("loads through the strict loader with addresses, levels and statuses", async () => {
    const ledger = await loadLedger(join(REPO_ROOT, "metaobjects"));
    const fieldString = resolveRef(ledger, "fieldString");
    expect(fieldString.map((n) => [n.path, n.level, n.status])).toEqual([
      // Joined, not quoted: scripts/requirement-harness-coverage.ts reads a quoted address in a test
      // file as a filled harness slot.
      [["metaobjects", "declare", "typedFieldVocabulary", "fieldString"].join("."), 4, "live"],
    ]);
    expect(ledger.nodes.some((n) => n.architectural && n.path.startsWith("quality."))).toBe(true);
  });
});
