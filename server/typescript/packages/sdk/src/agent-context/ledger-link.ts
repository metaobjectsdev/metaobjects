// The link between the skills' capability list (`agent-context/shared/capabilities.yaml`) and
// MetaObjects' own requirements ledger (`metaobjects/meta.requirements.yaml`).
//
// The ledger owns WHAT is promised and the status of each promise; the generator and type
// registries own WHICH ports build it. A capability row only names the ledger nodes it covers
// (`requirements:`), and the checks here keep the two lists honest with each other:
//   - every row names at least one node, and every name resolves to exactly one node;
//   - a row that reaches a port never links a retired promise;
//   - every live L3 and L4 promise is covered by some row (an L4 by a row naming it, an L3 by a
//     row naming it or one of its descendants), unless `uncoveredRequirements` lists it with a
//     reason.
// A row linking a planned or partial promise is not refused: the build writes the ledger's
// status into that row's installed text (`ledgerNote`), so no skill can present it as shipped.
//
// Repo-only: the ledger is read from this repository, through the real loader, at build time.
import {
  MetaDataLoader,
  REQUIREMENT,
  REQUIREMENT_STATUS_LIVE,
  REQUIREMENT_STATUS_RETIRED,
  REQUIREMENT_SUBTYPE_ARCHITECTURAL,
  type MetaData,
} from "@metaobjectsdev/metadata";
import type { CapabilityList, CapabilityRow } from "./capabilities.js";

/** The levels whose live promises a capability row must cover. */
const COVERED_LEVELS = new Set([3, 4]);

export interface LedgerNode {
  name: string;
  /** The dotted address from the ledger root (`metaobjects.declare.typedFieldVocabulary`). */
  path: string;
  title: string;
  level: number;
  status: string;
  architectural: boolean;
  /** The address of the nearest requirement above it, when there is one. */
  parent?: string;
}

export interface Ledger {
  nodes: LedgerNode[];
}

/** One linked node whose status is not `live`, as the build writes it into a row's text. */
export interface LedgerNote {
  status: string;
  nodes: Array<{ ref: string; title: string; status: string }>;
}

interface RequirementLike extends MetaData {
  level(): number | undefined;
  status(): string | undefined;
}

/**
 * Load the ledger in `ledgerDir` through the strict loader every `meta verify` uses. Throws when it
 * does not load: a ledger the build cannot read must stop the build, not drop every link. The caller
 * names the directory (this repository's own ledger), so nothing here assumes a metadata layout.
 */
export async function loadLedger(ledgerDir: string): Promise<Ledger> {
  const { root, errors } = await MetaDataLoader.fromDirectory(ledgerDir, { strict: true });
  if (errors.length > 0 || root === undefined) {
    throw new Error(`the requirements ledger (${ledgerDir}) does not load:\n  ${errors.map((e) => e.message).join("\n  ")}`);
  }
  const nodes: LedgerNode[] = [];
  const walk = (n: MetaData, prefix: string, parent: string | undefined): void => {
    for (const c of n.children()) {
      // Only a requirement contributes a segment; anything between is walked through, as
      // `meta verify` addresses requirements.
      if (c.type !== REQUIREMENT) {
        walk(c, prefix, parent);
        continue;
      }
      const r = c as RequirementLike;
      const path = prefix === "" ? c.name : `${prefix}.${c.name}`;
      const title = c.attr("title");
      nodes.push({
        name: c.name,
        path,
        title: typeof title === "string" ? title : c.name,
        level: r.level() ?? 0,
        status: r.status() ?? REQUIREMENT_STATUS_LIVE,
        architectural: c.subType === REQUIREMENT_SUBTYPE_ARCHITECTURAL,
        ...(parent !== undefined ? { parent } : {}),
      });
      walk(c, path, path);
    }
  };
  walk(root, "", undefined);
  return { nodes };
}

/**
 * The node a ref names: a node's `name`, or a dotted suffix of its address when the bare name is
 * not unique (`fieldUri.lenient`). Returns the matches, so a caller can tell none from several.
 */
export function resolveRef(ledger: Ledger, ref: string): LedgerNode[] {
  return ledger.nodes.filter((n) => n.path === ref || n.path.endsWith(`.${ref}`));
}

function resolveOne(ledger: Ledger, ref: string): LedgerNode | undefined {
  const m = resolveRef(ledger, ref);
  return m.length === 1 ? m[0] : undefined;
}

/** The order statuses are reported in when a row links more than one that is not live. */
const STATUS_ORDER = ["retired", "planned", "partial"];

/** What a row's installed text must say about the ledger, or undefined when everything it links is live. */
export function ledgerNote(row: CapabilityRow, ledger: Ledger): LedgerNote | undefined {
  const nodes = (row.requirements ?? [])
    .map((ref) => [ref, resolveOne(ledger, ref)] as const)
    .filter((x): x is readonly [string, LedgerNode] => x[1] !== undefined && x[1].status !== REQUIREMENT_STATUS_LIVE)
    .map(([ref, n]) => ({ ref, title: n.title, status: n.status }));
  if (nodes.length === 0) return undefined;
  const status = STATUS_ORDER.find((s) => nodes.some((n) => n.status === s)) ?? nodes[0]!.status;
  return { status, nodes };
}

/** The live L3/L4 promises, each with the rows that cover it (empty when none does). */
export function ledgerCoverage(list: CapabilityList, ledger: Ledger): Map<LedgerNode, string[]> {
  const named = new Map<string, string[]>();
  for (const row of list.rows) {
    for (const ref of row.requirements ?? []) {
      const n = resolveOne(ledger, ref);
      if (n !== undefined) named.set(n.path, [...(named.get(n.path) ?? []), row.id]);
    }
  }
  const out = new Map<LedgerNode, string[]>();
  for (const n of ledger.nodes) {
    if (n.status !== REQUIREMENT_STATUS_LIVE || !COVERED_LEVELS.has(n.level)) continue;
    // An L4 is covered only by a row naming it. An L3 is a group: a row naming it or anything
    // under it covers it, and its live L4s are each held to their own row by the rule above.
    const rows =
      n.level === 4
        ? named.get(n.path) ?? []
        : [...new Set([...named].filter(([p]) => p === n.path || p.startsWith(`${n.path}.`)).flatMap(([, ids]) => ids))];
    out.set(n, rows);
  }
  return out;
}

/** The ledger half of the capability list's check. Returns one line per problem; empty means it holds. */
export function checkLedgerLinks(list: CapabilityList, ledger: Ledger, rowPorts: Map<string, string[]>): string[] {
  const problems: string[] = [];
  for (const row of list.rows) {
    const at = `row ${row.id}`;
    const refs = row.requirements ?? [];
    if (refs.length === 0) problems.push(`${at}: names no requirement (link the ledger node(s) it covers under requirements:)`);
    for (const ref of refs) {
      const m = resolveRef(ledger, ref);
      if (m.length === 0) problems.push(`${at}: requirement ${ref} is not a node of the ledger`);
      else if (m.length > 1) problems.push(`${at}: requirement ${ref} names ${m.length} nodes (${m.map((n) => n.path).join(", ")}); qualify it`);
      else if (m[0]!.status === REQUIREMENT_STATUS_RETIRED && (rowPorts.get(row.id) ?? []).length > 0) {
        problems.push(`${at}: links retired ${ref} but reaches ${rowPorts.get(row.id)!.join(", ")}; a retired promise is shipped nowhere`);
      }
    }
  }

  const coverage = ledgerCoverage(list, ledger);
  const allowed = list.uncoveredRequirements;
  for (const [n, rows] of coverage) {
    if (rows.length === 0 && !Object.keys(allowed).some((ref) => resolveOne(ledger, ref) === n)) {
      problems.push(`live L${n.level} requirement ${n.path} is covered by no capability row (link it from one, or list it under uncoveredRequirements with a reason)`);
    }
  }
  for (const [ref, why] of Object.entries(allowed)) {
    const at = `uncoveredRequirements ${ref}`;
    const m = resolveRef(ledger, ref);
    if (m.length !== 1) {
      problems.push(`${at}: ${m.length === 0 ? "is not a node of the ledger" : "names more than one node; qualify it"}`);
      continue;
    }
    const n = m[0]!;
    if (!why?.trim()) problems.push(`${at}: has no reason`);
    if (!coverage.has(n)) problems.push(`${at}: is not a live L3 or L4 promise, so it needs no entry`);
    else if (coverage.get(n)!.length > 0) problems.push(`${at}: is covered by ${coverage.get(n)!.join(", ")}; remove the entry`);
  }
  return problems;
}

/** The note's sentence, as every generated block writes it. */
export function ledgerSentence(note: LedgerNote): string {
  const each = note.nodes.map((n) => `${n.title} (\`${n.ref}\`) is ${n.status}`);
  const tail = note.status === REQUIREMENT_STATUS_RETIRED ? "it is shipped nowhere" : "do not present it as shipped";
  return `MetaObjects' requirements ledger says ${each.join("; ")}: ${tail}.`;
}
