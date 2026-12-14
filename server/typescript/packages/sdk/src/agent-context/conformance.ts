// The per-change MetaObjects conformance check `meta init` writes into a project: a gate script
// (`.metaobjects/conformance-check.sh`: every declared port's `verify`, then "is the generated code
// current") and the section a reviewer of the change reads (`.metaobjects/conformance-review.md`).
//
// Both are rendered per stack from the shared sources the skills read, never from a second
// hand-typed copy: the commands from `servers/<port>.meta.json`, the hunts and the ports that
// generate each capability from `shared/generated/capabilities.json`, and the same-commit rule
// from `shared/requirements-rules.md`. The review scopes itself to the layers a change touches,
// keyed on the generator registry's `layer` (a capability row's layers are joined at build time).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  JOINED_CAPABILITIES_FILE, REQUIREMENT_RULES_FILE,
  expandPortTokens, joinNames, portDisplayNames, readJoinedCapabilities,
  type JoinedCapabilities, type JoinedRow,
} from "./joined-capabilities.js";
import type { Stack } from "./types.js";

/** Where the two files go, relative to the project root. */
export const CONFORMANCE_CHECK_PATH = ".metaobjects/conformance-check.sh";
export const CONFORMANCE_REVIEW_PATH = ".metaobjects/conformance-review.md";

/** Their templates, under the content tree's `templates/`. */
export const CONFORMANCE_CHECK_TEMPLATE = "conformance-check.sh.mustache";
export const CONFORMANCE_REVIEW_TEMPLATE = "conformance-review.md.mustache";

/**
 * Each generator-registry layer, what it covers, and the path patterns that put a changed file in
 * it. A pattern is a POSIX shell `case` pattern over the repository-relative path (`*` matches any
 * run of characters, `/` included), so the gate script and {@link layersOfPath} read the same
 * list. They are hints for code a project wrote by hand, not a classifier: a path may match
 * several layers, and one that matches none is read as `model`.
 *
 * Every layer of the registry must be here (the conformance test checks it), so a new layer
 * cannot be added without saying what files it covers.
 */
export const LAYER_HINTS: readonly { readonly layer: string; readonly covers: string; readonly patterns: readonly string[] }[] = [
  {
    layer: "model",
    covers: "entity and value types, data-transfer shapes, enums, the metadata itself",
    patterns: [
      "*/entities/*", "*/entity/*", "*/models/*", "*/model/*", "*/domain/*", "*/dto/*", "*/dtos/*",
      "*Dto.*", "*DTO.*", "*.entity.*", "*/types/*", "*/schemas/*", "*/enums/*", "*meta.*.json", "*meta.*.yaml",
    ],
  },
  {
    layer: "persistence",
    covers: "tables, queries, repositories, migrations and raw SQL",
    patterns: [
      "*/migrations/*", "*.sql", "*/repositories/*", "*/repository/*", "*Repository.*", "*repository.*",
      "*/db/*", "*/database/*", "*DbContext*", "*.prisma", "*/queries/*", "*queries.*", "*/tables/*", "*Table.kt",
    ],
  },
  {
    layer: "api",
    covers: "routes, controllers, request validation and API descriptions",
    patterns: [
      "*/routes/*", "*routes.*", "*/controllers/*", "*Controller.*", "*/handlers/*", "*/api/*", "*/endpoints/*",
      "*Endpoints.*", "*openapi*", "*/validators/*", "*Validator.*", "*validator.*",
    ],
  },
  {
    layer: "service",
    covers: "business rules: service layers, lifecycle checks, commands",
    patterns: ["*/services/*", "*/service/*", "*Service.*", "*service.*", "*/usecases/*"],
  },
  {
    layer: "client",
    covers: "forms, grids, data hooks and other browser code",
    patterns: [
      "*.tsx", "*.jsx", "*.vue", "*.svelte", "*.component.ts", "*.component.html", "*/components/*",
      "*/hooks/*", "*/forms/*", "*/grids/*",
    ],
  },
  {
    layer: "capability",
    covers: "LLM prompts and reply parsers, reports export, schemas for other tools",
    patterns: ["*prompt*", "*Prompt*", "*.mustache", "*/llm/*", "*/ai/*", "*parser*", "*Parser*", "*/cube/*", "*.schema.json"],
  },
  {
    layer: "docs",
    covers: "documentation",
    patterns: ["*.md", "*.mdx", "*/docs/*", "*.puml"],
  },
];

/** The layer a changed path is read as when no hint matches it. */
export const FALLBACK_LAYER = "model";

/** A shell `case` pattern as an anchored regular expression: `*` any run, `?` one character. */
function patternRegex(pattern: string): RegExp {
  const body = [...pattern]
    .map((c) => (c === "*" ? ".*" : c === "?" ? "." : c.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${body}$`, "s");
}

const LAYER_REGEXES = LAYER_HINTS.map((h) => ({ layer: h.layer, res: h.patterns.map(patternRegex) }));

/**
 * The layers a changed path is in, in {@link LAYER_HINTS} order; {@link FALLBACK_LAYER} when no
 * hint matches. The gate script's `mo_layers` function is rendered from the same patterns.
 */
export function layersOfPath(path: string): string[] {
  // Matched with a leading slash, so `migrations/0001.sql` at the root matches `*/migrations/*`
  // (the gate script matches `"/$1"` the same way).
  const p = `/${path.replace(/\\/g, "/").replace(/^\/+/, "")}`;
  const hit = LAYER_REGEXES.filter((l) => l.res.some((re) => re.test(p))).map((l) => l.layer);
  return hit.length > 0 ? hit : [FALLBACK_LAYER];
}

/** The layers a change touches: every layer of every changed path, in {@link LAYER_HINTS} order. */
export function layersOfChange(paths: readonly string[]): string[] {
  const touched = new Set(paths.flatMap(layersOfPath));
  return LAYER_HINTS.map((h) => h.layer).filter((l) => touched.has(l));
}

/** A row applies to a change when it names no layer (it applies to every change) or shares one. */
export function rowApplies(row: Pick<JoinedRow, "layers">, layers: readonly string[]): boolean {
  return row.layers.length === 0 || row.layers.some((l) => layers.includes(l));
}

/** The capability rows a reviewer checks for a change touching `paths`: the diff-scoped filter. */
export function rowsForChange<R extends Pick<JoinedRow, "layers">>(rows: readonly R[], paths: readonly string[]): R[] {
  const layers = layersOfChange(paths);
  return rows.filter((r) => rowApplies(r, layers));
}

// ── Rendering ───────────────────────────────────────────────────────────────

interface GateCommands {
  displayName: string;
  verifyCommand: string;
  codegenCommand: string;
  /** The verify command a pull-request gate runs instead, when the port has one: it lists only
   *  the advisory findings beyond the project's committed baseline. */
  reviewVerifyCommand?: string;
}

function readGateCommands(contentRoot: string, port: string): GateCommands {
  const c = JSON.parse(readFileSync(join(contentRoot, "servers", `${port}.meta.json`), "utf8")) as GateCommands;
  return {
    displayName: c.displayName,
    verifyCommand: c.reviewVerifyCommand ?? c.verifyCommand,
    codegenCommand: c.codegenCommand,
    ...(c.reviewVerifyCommand !== undefined && { reviewVerifyCommand: c.reviewVerifyCommand }),
  };
}

/** The web client is generated by the Node CLI; a stack with a client and no TypeScript server
 *  still gates it there. */
const NODE_CLIENT: GateCommands = {
  displayName: "web client",
  verifyCommand: "npx meta verify --codegen --new-only",
  codegenCommand: "npx meta gen",
  reviewVerifyCommand: "npx meta verify --codegen --new-only",
};

/** One entry per distinct command pair the stack runs (Java and Kotlin share a Maven plugin). */
export function gateCommands(contentRoot: string, stack: Stack): GateCommands[] {
  const out: GateCommands[] = [];
  const add = (c: GateCommands): void => {
    const same = out.find((o) => o.verifyCommand === c.verifyCommand && o.codegenCommand === c.codegenCommand);
    if (same === undefined) out.push({ ...c });
    else same.displayName = `${same.displayName} / ${c.displayName}`;
  };
  for (const s of stack.servers) add(readGateCommands(contentRoot, s));
  if (stack.clients.length > 0 && !stack.servers.includes("typescript")) add(NODE_CLIENT);
  return out;
}

/** The ports whose generators this project runs: its servers, or TypeScript for a client only. */
function stackPorts(stack: Stack, joined: JoinedCapabilities): string[] {
  if (stack.servers.length > 0) return [...stack.servers];
  if (stack.clients.length > 0) return ["typescript"];
  return [...joined.ports];
}

/**
 * The ports whose generators could write `row` in this project. A web client is generated by the
 * Node CLI whatever the backend, so a row that lives only in browser code is TypeScript's when the
 * project declares a client.
 */
function rowPorts(row: JoinedRow, stack: Stack, ports: string[]): string[] {
  const clientOnly = row.layers.length === 1 && row.layers[0] === "client";
  return clientOnly && stack.clients.length > 0 ? ["typescript"] : ports;
}

/** `"a b"` as a single-quoted shell word. */
function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The gate script's per-port steps. */
function checkSteps(cmds: GateCommands[]): string {
  if (cmds.length === 0) {
    return 'echo "No server language or client is declared for this project: nothing to check."\n';
  }
  return cmds.map((c) => `step ${shellQuote(c.displayName)} ${shellQuote(c.verifyCommand)} ${shellQuote(c.codegenCommand)}\n`).join("");
}

/** The body of the gate script's `mo_layers` function: one `case` per layer, from {@link LAYER_HINTS}. */
function layerCases(): string {
  return LAYER_HINTS.map((h) => `  case "/$1" in ${h.patterns.join("|")}) out="$out ${h.layer}" ;; esac\n`).join("");
}

/** The review's list of the gate's steps. */
function reviewGateSteps(cmds: GateCommands[]): string {
  if (cmds.length === 0) return "- Nothing: the project declares no server language or client.\n";
  return cmds
    .map((c) => `- ${c.displayName}: \`${c.verifyCommand}\`, then \`${c.codegenCommand}\` must leave the working tree as it found it.\n`)
    .join("");
}

/**
 * The review's advisory rule, for a stack whose gate runs the Node `meta verify`: its new
 * advisory findings are review findings, and declining one costs one line with a reason.
 */
function advisoryReview(cmds: GateCommands[]): string {
  if (!cmds.some((c) => c.reviewVerifyCommand !== undefined)) return "";
  return (
    "- **A new advisory finding.** `npx meta verify --new-only` (the gate above) lists only the advisory\n" +
    "  findings that are not in the committed `.metaobjects/advisory-baseline.json`. Each is a finding:\n" +
    "  fix it, or decline it with one entry and a reason in `verify.antiPatternIgnore` in\n" +
    "  `metaobjects.config.ts` (`{ rule, construct, reason }`). A count that grows with neither, a\n" +
    "  decline with no reason, and a baseline refreshed in the same change that adds findings are\n" +
    "  findings too.\n"
  );
}

/** The review's path-to-layer table. */
function layerHintsTable(): string {
  const rows = LAYER_HINTS.map((h) => `| \`${h.layer}\` | ${h.covers} | ${h.patterns.map((p) => `\`${p}\``).join(" ")} |`);
  return ["| Layer | What it covers | A changed path is in it when it matches |", "|---|---|---|", ...rows].join("\n") + "\n";
}

/** Indent every line after the first (a markdown list item's continuation). */
function hang(text: string, pad: string): string {
  return text.trim().split("\n").map((l, i) => (i === 0 || l === "" ? l : pad + l.trimStart())).join("\n");
}

function layersLabel(row: JoinedRow): string {
  return row.layers.length === 0 ? "every change" : row.layers.join(", ");
}

/** Rows this project's ports generate or read: a hand-written copy of one is a finding. */
function flagRows(joined: JoinedCapabilities, stack: Stack, ports: string[], names: Record<string, string>): string {
  const lines: string[] = [];
  for (const row of joined.rows.filter((r) => r.hunt !== undefined)) {
    const mine = rowPorts(row, stack, ports);
    const have = mine.filter((p) => row.ports.includes(p));
    if (have.length === 0) continue;
    const partial = have.length < mine.length
      ? ` Generated in ${joinNames(have.map((p) => names[p] ?? p))} only: a hand-written copy in the other ports' code is expected.`
      : "";
    lines.push(`- *Layers: ${layersLabel(row)}.*${partial} ${hang(row.hunt!, "  ")}`);
  }
  return lines.length > 0 ? lines.join("\n") + "\n" : "- None.\n";
}

/** Rows no port of this project has: never a finding, and what to do instead. */
function doNotFlagRows(joined: JoinedCapabilities, stack: Stack, ports: string[], names: Record<string, string>): string {
  const lines: string[] = [];
  for (const row of joined.rows.filter((r) => r.hunt !== undefined && !r.notAGap)) {
    if (rowPorts(row, stack, ports).some((p) => row.ports.includes(p))) continue;
    const where = row.ports.length === 0 ? "in no port" : `in ${joinNames(row.ports.map((p) => names[p] ?? p))} only`;
    const what = row.whenMissing ?? "Not an adopter defect: hand-written code doing it is expected here.";
    lines.push(`- **${row.capability}** (${where}). ${hang(what, "  ")}`);
  }
  return lines.length > 0 ? lines.join("\n") + "\n" : "- None: every capability with a hunt is generated in this project's ports.\n";
}

/** The shared rule a reviewer applies to requirements, from `shared/requirements-rules.md`. */
export const SAME_COMMIT_HEADING = "### The ledger moves with the code";

function sameCommitRule(contentRoot: string, joined: JoinedCapabilities, names: Record<string, string>): string {
  const rules = readFileSync(join(contentRoot, REQUIREMENT_RULES_FILE), "utf8");
  const at = rules.indexOf(`${SAME_COMMIT_HEADING}\n`);
  if (at < 0) throw new Error(`agent-context: ${REQUIREMENT_RULES_FILE} has no "${SAME_COMMIT_HEADING}" section`);
  const rest = rules.slice(at + SAME_COMMIT_HEADING.length + 1);
  const end = rest.search(/^#{1,3} /m);
  return `${expandPortTokens(end < 0 ? rest : rest.slice(0, end), joined, names).trim()}\n`;
}

function readJoined(contentRoot: string): JoinedCapabilities {
  const joined = readJoinedCapabilities(contentRoot);
  if (joined === undefined) throw new Error(`agent-context: no ${JOINED_CAPABILITIES_FILE}`);
  return joined;
}

/** The variables of the two conformance templates for one stack. */
export function conformanceVars(contentRoot: string, stack: Stack): Record<string, string> {
  const joined = readJoined(contentRoot);
  const names = portDisplayNames(contentRoot);
  const ports = stackPorts(stack, joined);
  const cmds = gateCommands(contentRoot, stack);
  return {
    portNames: joinNames(ports.map((p) => names[p] ?? p)),
    checkSteps: checkSteps(cmds),
    layerCases: layerCases(),
    reviewGateSteps: reviewGateSteps(cmds),
    advisoryReview: advisoryReview(cmds),
    layerHints: layerHintsTable(),
    fallbackLayer: FALLBACK_LAYER,
    sameCommitRule: sameCommitRule(contentRoot, joined, names),
    flagRows: flagRows(joined, stack, ports, names),
    doNotFlagRows: doNotFlagRows(joined, stack, ports, names),
  };
}
