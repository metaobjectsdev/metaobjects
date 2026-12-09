// The claim lint: hand-written skill text that names a capability AND states which ports have it
// is the copy that drifts, so it fails unless it is on a short allowlist with a written reason.
// The generated blocks (`<!-- shared:start -->`) are exempt: they are derived from the registries.
//
// It also reads MetaObjects' requirements ledger: a block that names a capability and says which
// ports have it, where a ledger promise that capability covers is planned, partial or retired,
// must say that status (finding kind `ledger-status`). The allowlist does not exempt a block from it.
//
// Two smaller checks ride with it: "unreleased" / "targeting X.Y.Z" beside a version the packages
// have already passed, and a backticked version line (`0.x`, `7.x`) that is not the current one.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import {
  SHARED_DIR,
  joinCapabilities,
  type JoinedRow,
  loadCapabilityList,
  loadGeneratorManifest,
  loadTypeRegistry,
  stripBlocks,
} from "./capabilities.js";
import type { Ledger } from "./ledger-link.js";

export const CLAIM_ALLOWLIST_FILE = `${SHARED_DIR}/claim-allowlist.yaml`;

export interface AllowedClaim {
  file: string;
  /** The block's text with whitespace collapsed; it must match exactly. */
  text: string;
  reason: string;
}

export interface ClaimFinding {
  file: string;
  kind: "port-status" | "ledger-status" | "released-as-unreleased" | "old-version-line";
  text: string;
}

const PORT_NAMES = ["TypeScript", "TS", "C#", "Java", "Kotlin", "Python", "Rust", "JVM", "Node"];
const PORT_ALT = PORT_NAMES.map((n) => n.replace("#", "\\#")).join("|");
const PORT_BY_FILE: Record<string, string[]> = {
  typescript: ["TypeScript", "TS", "Node"],
  csharp: ["C#"],
  java: ["Java", "JVM"],
  kotlin: ["Kotlin", "JVM"],
  python: ["Python"],
  rust: ["Rust"],
};

/** Wording that says which ports have something. */
const EVERY = /\bevery port\b|\ball (?:six|6) ports\b|\ball (?:the )?ports\b|\bin each port\b/i;
const FIVE = /\b(?:all|every) (?:five|5) (?:published )?ports\b|\b(?:all|every) (?:five|5) ports\b/i;
const OTHERS = /\b(?:the )?other ports\b/i;
const PORT_KEYS: Record<string, string[]> = {
  TypeScript: ["typescript"], TS: ["typescript"], Node: ["typescript"], "C#": ["csharp"], Java: ["java"],
  Kotlin: ["kotlin"], Python: ["python"], Rust: ["rust"], JVM: ["java", "kotlin"],
};
const EXCLUSIVE = new RegExp(`(?:\\b(${PORT_ALT})[- ]only\\b|\\bonly (?:in|on|for) (${PORT_ALT})(?![\\w#]))`);
const NEGATIVE = /\bgenerates? nothing\b|\bnot shipped\b|\bnot generated\b|\b(?:do|does) not yet\b|\bnot yet (?:generated|shipped)\b|\bplanned\b/i;

/** Split markdown into blocks: paragraphs, top-level bullets (with their continuation lines) and table rows. */
export function markdownBlocks(text: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let fenced = false;
  const flush = (): void => {
    if (cur.length > 0) out.push(cur.join(" ").replace(/\s+/g, " ").trim());
    cur = [];
  };
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) {
      flush();
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    if (line.trim() === "") flush();
    else if (/^\|/.test(line)) {
      flush();
      out.push(line.replace(/\s+/g, " ").trim());
    } else if (/^(?:[-*]|\d+\.) /.test(line) || /^#/.test(line)) {
      flush();
      cur.push(line);
    } else cur.push(line);
  }
  flush();
  return out.filter((b) => b.length > 0);
}

function walk(dir: string, keep: (p: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) out.push(...walk(abs, keep));
    else if (keep(abs)) out.push(abs);
  }
  return out;
}

/** The texts the lint reads, keyed by a repo-relative name. */
function lintedTexts(repoRoot: string): Array<[string, string[]]> {
  const ac = join(repoRoot, "agent-context");
  const rel = (p: string): string => relative(repoRoot, p).split(sep).join("/");
  const out: Array<[string, string[]]> = [];
  for (const f of walk(join(ac, "skills"), (p) => p.endsWith(".md"))) {
    out.push([rel(f), markdownBlocks(stripBlocks(readFileSync(f, "utf8")))]);
  }
  for (const f of walk(join(ac, "templates"), (p) => /\.(md|mustache)$/.test(p))) {
    out.push([rel(f), markdownBlocks(stripBlocks(readFileSync(f, "utf8")))]);
  }
  for (const f of walk(join(ac, "servers"), (p) => p.endsWith(".json"))) {
    const strings = Object.values(JSON.parse(readFileSync(f, "utf8")) as Record<string, unknown>).filter(
      (v): v is string => typeof v === "string",
    );
    out.push([rel(f), strings]);
  }
  for (const f of walk(join(repoRoot, "spec", "metamodel"), (p) => p.endsWith(".json"))) {
    const found: string[] = [];
    const visit = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(visit);
      else if (v !== null && typeof v === "object") {
        for (const [k, x] of Object.entries(v)) {
          if (k === "description" && typeof x === "string") found.push(x.replace(/\s+/g, " ").trim());
          else visit(x);
        }
      }
    };
    visit(JSON.parse(readFileSync(f, "utf8")));
    out.push([rel(f), found]);
  }
  return out;
}

export function loadClaimAllowlist(contentRoot: string): AllowedClaim[] {
  const p = join(contentRoot, CLAIM_ALLOWLIST_FILE);
  if (!existsSync(p)) return [];
  return ((parseYaml(readFileSync(p, "utf8")) as { allowed?: AllowedClaim[] }).allowed ?? []).map((a) => ({
    ...a,
    text: a.text.replace(/\s+/g, " ").trim(),
  }));
}

/** The port a page belongs to, when it is one port's page (`references/java.md`, `loops/rust.md`). */
function pagePort(file: string): string | undefined {
  const m = /\/(typescript|csharp|java|kotlin|python|rust)(?:\.meta\.json|\.md)$/.exec(file);
  return m?.[1];
}

/**
 * Run the lint. Returns the findings, plus the allowlist entries that no longer match any block
 * (an entry outliving its text would let the next copy through unread).
 */
export function lintClaims(
  repoRoot: string,
  npmVersion: string,
  ledger: Ledger,
): { findings: ClaimFinding[]; unusedAllowed: AllowedClaim[] } {
  const contentRoot = join(repoRoot, "agent-context");
  const list = loadCapabilityList(contentRoot);
  const manifest = loadGeneratorManifest(repoRoot);
  const registry = loadTypeRegistry(repoRoot);
  const joined = joinCapabilities(list, manifest, registry, ledger);
  const allPorts = joined.ports;
  const five = allPorts.filter((p) => p !== "rust");
  const rowsByType = new Map<string, JoinedRow[]>();
  const rowsByGenerator = new Map<string, JoinedRow[]>();
  const push = (m: Map<string, JoinedRow[]>, k: string, r: JoinedRow): void => void m.set(k, [...(m.get(k) ?? []), r]);
  for (const r of joined.rows) {
    for (const t of r.types) push(rowsByType, t, r);
    for (const g of r.generators) push(rowsByGenerator, g, r);
  }
  const aliasRows = list.rows.flatMap((r) => (r.aliases ?? []).map((a) => [a.toLowerCase(), joined.rows.find((j) => j.id === r.id)!] as const));
  const allowed = loadClaimAllowlist(contentRoot);
  const used = new Set<AllowedClaim>();
  const [major, minor, patch] = npmVersion.split(".").map(Number) as [number, number, number];
  const currentLines = new Set([major, major + 7]);
  const atOrBelow = (v: string): boolean => {
    const [a, b, c] = v.split(".").map(Number) as [number, number, number];
    const m = a === major + 7 ? major : a;
    return m < major || (m === major && (b < minor || (b === minor && c <= patch)));
  };
  const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

  const findings: ClaimFinding[] = [];
  const flag = (allow: AllowedClaim | undefined, f: ClaimFinding): void => {
    if (allow) used.add(allow);
    else if (!findings.some((x) => x.file === f.file && x.text === f.text && x.kind === f.kind)) findings.push(f);
  };
  for (const [file, blocks] of lintedTexts(repoRoot)) {
    const own = pagePort(file);
    for (const text of blocks) {
      const allow = allowed.find((a) => a.file === file && a.text === text);
      // Version checks.
      for (const m of text.matchAll(/\b(?:unreleased|targeting)\b[^.]*?\b(\d+\.\d+\.\d+)\b/gi)) {
        if (atOrBelow(m[1]!)) flag(allow, { file, kind: "released-as-unreleased", text });
      }
      for (const m of text.matchAll(/`(\d+)\.x`/g)) {
        if (!currentLines.has(Number(m[1]))) flag(allow, { file, kind: "old-version-line", text });
      }
      // Port-status claims: which capabilities the block names, and what it says about their ports.
      const every = EVERY.test(text);
      const fiveClaim = FIVE.test(text);
      const others = OTHERS.test(text);
      const exclusive = [...text.matchAll(new RegExp(EXCLUSIVE.source, "g"))].map((m) => PORT_KEYS[(m[1] ?? m[2])!]!);
      const negative = NEGATIVE.test(text);
      if (!every && !fiveClaim && !others && exclusive.length === 0 && !negative) continue;
      const lower = text.toLowerCase();
      const named = new Set<JoinedRow>([
        ...[...text.matchAll(/`([a-z]+\.[a-zA-Z]+)`/g)].flatMap((m) => rowsByType.get(m[1]!) ?? []),
        ...[...text.matchAll(/`([a-z][a-z-]*)(?:\(\))?`/g)].flatMap((m) => rowsByGenerator.get(m[1]!) ?? []),
        ...aliasRows.filter(([a]) => lower.includes(a)).map(([, r]) => r),
      ]);
      if (named.size === 0) continue;
      if (own !== undefined && !every && !fiveClaim && !others && exclusive.length === 0) {
        // A port's own page saying what its own port does is not a status claim. "Only in X"
        // is: it says the other ports lack it.
        const mentioned = PORT_NAMES.filter((n) => new RegExp(`(?:^|[^\\w#])${n.replace("#", "\\#")}(?![\\w#])`).test(text));
        if (mentioned.every((n) => PORT_BY_FILE[own]!.includes(n))) continue;
      }
      // A block passes only when the joined list confirms its claim for EVERY capability it
      // names: a block naming two capabilities is a claim about both, so one that matches cannot
      // carry one that does not. "The other ports" cannot be checked and needs the allowlist.
      const rows = [...named];
      const confirmed =
        !others &&
        (!every || rows.every((r) => same(r.ports, allPorts))) &&
        (!fiveClaim || rows.every((r) => five.every((p) => r.ports.includes(p)))) &&
        exclusive.every((ps) => rows.some((r) => same(r.ports, ps))) &&
        (exclusive.length === 0 || rows.every((r) => exclusive.some((ps) => same(r.ports, ps)))) &&
        (!negative || every || fiveClaim || exclusive.length > 0 || rows.every((r) => r.ports.length < allPorts.length));
      if (!confirmed) flag(allow, { file, kind: "port-status", text });
      // A positive port claim about a capability whose ledger promise is not live must say so.
      if (every || fiveClaim || others || exclusive.length > 0) {
        const unstated = rows.some((r) => r.ledger !== undefined && !new RegExp(`\\b${r.ledger.status}\\b`, "i").test(text));
        if (unstated) flag(undefined, { file, kind: "ledger-status", text });
      }
    }
  }
  return { findings, unusedAllowed: allowed.filter((a) => !used.has(a)) };
}
