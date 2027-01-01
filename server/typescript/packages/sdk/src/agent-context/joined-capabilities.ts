// Runtime view of the joined capability list (`agent-context/shared/generated/capabilities.json`)
// and shared skill helpers read by an installed project (`assemble.ts`, `conformance.ts`).
//
// Repo-only build/lint code (`capabilities.ts`, `ledger-link.ts`, `claim-lint.ts`) is excluded
// from the published `@metaobjectsdev/sdk` package; keeping these small runtime helpers here
// avoids pulling the monorepo build pipeline and its strict-loader ledger check into installs.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Where the shared sources live, relative to the `agent-context/` content root. */
export const SHARED_DIR = "shared";
export const REQUIREMENT_RULES_FILE = `${SHARED_DIR}/requirements-rules.md`;
/** The joined list the assembler reads; committed, and held current by the build's `--check`. */
export const JOINED_CAPABILITIES_FILE = `${SHARED_DIR}/generated/capabilities.json`;

/** One linked node whose status is not `live`, as the build writes it into a row's text. */
export interface LedgerNote {
  status: string;
  nodes: Array<{ ref: string; title: string; status: string }>;
}

export type RowKind = "generator" | "vocabulary" | "behaviour";

export interface JoinedRow {
  id: string;
  capability: string;
  kind: RowKind;
  /** The ports that have it, in manifest port order. */
  ports: string[];
  types: string[];
  generators: string[];
  whenMissing?: string;
  notAGap: boolean;
  /** The checklist bullet: the hand-written shape the metadata describes. */
  hunt?: string;
  /** The code layers a hand-written copy lives in, in registry order; empty means every layer. */
  layers: string[];
  /** Present when a ledger node the row covers is not live: the status the installed text carries. */
  ledger?: LedgerNote;
}

export interface JoinedCapabilities {
  $comment: string;
  ports: string[];
  rows: JoinedRow[];
}

/** Read the committed joined list (the assembler's only view of the capability list). */
export function readJoinedCapabilities(contentRoot: string): JoinedCapabilities | undefined {
  const p = join(contentRoot, JOINED_CAPABILITIES_FILE);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as JoinedCapabilities) : undefined;
}

/** The display name of each port, from `servers/<port>.meta.json`. */
export function portDisplayNames(contentRoot: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of readdirSync(join(contentRoot, "servers"))) {
    const m = /^(\w+)\.meta\.json$/.exec(f);
    if (m === null) continue;
    out[m[1]!] = (JSON.parse(readFileSync(join(contentRoot, "servers", f), "utf8")) as { displayName: string }).displayName;
  }
  return out;
}

/** "TypeScript", "TypeScript and C#", "TypeScript, C# and Rust". */
export function joinNames(names: string[], word: "and" | "or" = "and"): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} ${word} ${names[names.length - 1]}`;
}

/** A row's ports in prose: "every port", "no port", or the names. */
export function portsPhrase(row: JoinedRow, allPorts: string[], names: Record<string, string>): string {
  if (row.ports.length === allPorts.length) return "every port";
  if (row.ports.length === 0) return "no port";
  return joinNames(row.ports.map((p) => names[p] ?? p));
}

/** Text with the block marker lines removed and each block's body kept (what an adopter installs). */
export function withoutBlockMarkers(text: string): string {
  return text.split("\n").filter((l) => !/^<!-- shared:(?:start|end) [^\n]*-->$/.test(l.trim())).join("\n");
}

/** Replace each `{{ports:<row-id>}}` in a shared text with that row's ports in prose. */
export function expandPortTokens(text: string, joined: JoinedCapabilities, names: Record<string, string>): string {
  const byId = new Map(joined.rows.map((r) => [r.id, r]));
  return text.replace(/\{\{ports:([\w-]+)\}\}/g, (_m, id: string) => {
    const row = byId.get(id);
    if (row === undefined) throw new Error(`{{ports:${id}}}: no capability row ${id}`);
    return portsPhrase(row, joined.ports, names);
  });
}
