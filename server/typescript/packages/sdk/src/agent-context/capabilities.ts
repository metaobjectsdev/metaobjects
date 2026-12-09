// The capability list the MetaObjects skills share (`agent-context/shared/capabilities.yaml`):
// loading it, checking it is whole against the two registries, joining each row's ports from
// them, and rendering the generated blocks the skill pages carry.
//
// Which ports reach a capability is derived wherever it can be: a row naming generators reaches
// the ports that ship one of them (fixtures/generator-registry-conformance/registry.json, which
// every port's conformance test holds to its real generator list), and a row naming only types
// reaches the ports the type registry says consume them. Only a behaviour row (a capability inside
// a shared generator, a runtime or a command) types its ports, once, beside the evidence for it.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { checkLedgerLinks, type Ledger, ledgerNote, type LedgerNote, ledgerSentence } from "./ledger-link.js";

/** Where the shared sources live, relative to the `agent-context/` content root. */
export const SHARED_DIR = "shared";
export const CAPABILITIES_FILE = `${SHARED_DIR}/capabilities.yaml`;
export const REQUIREMENT_RULES_FILE = `${SHARED_DIR}/requirements-rules.md`;
/** The joined list the assembler reads; committed, and held current by the build's `--check`. */
export const JOINED_CAPABILITIES_FILE = `${SHARED_DIR}/generated/capabilities.json`;

/** Repo-relative paths of the two registries the join reads. */
export const GENERATOR_MANIFEST_PATH = "fixtures/generator-registry-conformance/registry.json";
export const TYPE_REGISTRY_PATH = "fixtures/registry-conformance/expected-registry.json";

export interface CapabilitySection {
  id: string;
  title: string;
  intro?: string;
  outro?: string;
  /** The generator registry `layer`s a hand-written copy of this section's rows lives in. Absent:
   *  the rows apply to every change (the per-PR conformance review scopes itself by layer). */
  layers?: string[];
}

export interface CapabilityRow {
  id: string;
  capability: string;
  section?: string;
  types?: string[];
  generators?: string[];
  /** Typed only on a behaviour row; `[]` means no port. */
  ports?: string[];
  evidence?: string[];
  aliases?: string[];
  hunt?: string;
  whenMissing?: string;
  /** A port without it is not missing anything: the row names one port's own way of doing it. */
  notAGap?: boolean;
  /** The requirements-ledger nodes the row covers (a node name, or a dotted suffix of its address). */
  requirements?: string[];
}

export interface CapabilityList {
  sections: CapabilitySection[];
  rows: CapabilityRow[];
  unlisted: Record<string, string>;
  noCapability: Record<string, string>;
  /** Live L3/L4 ledger promises no row covers, each with the reason. */
  uncoveredRequirements: Record<string, string>;
}

export interface GeneratorManifest {
  ports: string[];
  generators: Record<string, { ports: string[]; layer: string; tier: string }>;
}

export interface TypeRegistryEntry {
  type: string;
  subType: string;
  ports?: string[];
  implementedIn?: string[];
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

const ROW_KEYS = new Set([
  "id", "capability", "section", "types", "generators", "ports", "evidence", "aliases", "hunt",
  "whenMissing", "notAGap", "requirements",
]);

export function loadCapabilityList(contentRoot: string): CapabilityList {
  const raw = parseYaml(readFileSync(join(contentRoot, CAPABILITIES_FILE), "utf8")) as Partial<CapabilityList>;
  return {
    sections: raw.sections ?? [],
    rows: raw.rows ?? [],
    unlisted: raw.unlisted ?? {},
    noCapability: raw.noCapability ?? {},
    uncoveredRequirements: raw.uncoveredRequirements ?? {},
  };
}

export function loadGeneratorManifest(repoRoot: string): GeneratorManifest {
  return JSON.parse(readFileSync(join(repoRoot, GENERATOR_MANIFEST_PATH), "utf8")) as GeneratorManifest;
}

export function loadTypeRegistry(repoRoot: string): TypeRegistryEntry[] {
  return (JSON.parse(readFileSync(join(repoRoot, TYPE_REGISTRY_PATH), "utf8")) as { types: TypeRegistryEntry[] }).types;
}

const typeKey = (t: TypeRegistryEntry): string => `${t.type}.${t.subType}`;

/**
 * Part 1 of the drift test: the list is whole and every name in it is real. Returns one line per
 * problem; empty means the list holds.
 */
export function checkCapabilityList(
  list: CapabilityList,
  manifest: GeneratorManifest,
  registry: TypeRegistryEntry[],
  repoRoot: string,
): string[] {
  const problems: string[] = [];
  const subtypes = new Set(registry.map(typeKey));
  const generators = new Set(Object.keys(manifest.generators));
  const ports = new Set(manifest.ports);
  const sections = new Set(list.sections.map((s) => s.id));
  const layers = new Set(Object.values(manifest.generators).map((g) => g.layer));
  for (const s of list.sections) {
    for (const l of s.layers ?? []) if (!layers.has(l)) problems.push(`section ${s.id}: layer ${l} is no generator's layer in ${GENERATOR_MANIFEST_PATH}`);
  }
  const ids = new Set<string>();
  const claimedGenerators = new Set<string>();
  const claimedTypes = new Set<string>();

  for (const row of list.rows) {
    const at = `row ${row.id ?? "(no id)"}`;
    for (const k of Object.keys(row)) if (!ROW_KEYS.has(k)) problems.push(`${at}: unknown key ${k}`);
    if (!row.id || !/^[a-z0-9-]+$/.test(row.id)) problems.push(`${at}: id must be lower-case words joined by -`);
    if (ids.has(row.id)) problems.push(`${at}: duplicate id`);
    ids.add(row.id);
    if (!row.capability) problems.push(`${at}: no capability`);
    if (row.section !== undefined && !sections.has(row.section)) problems.push(`${at}: unknown section ${row.section}`);
    if (row.section !== undefined && row.hunt === undefined) problems.push(`${at}: a checklist row needs a hunt`);
    for (const g of row.generators ?? []) {
      if (!generators.has(g)) problems.push(`${at}: generator ${g} is not in ${GENERATOR_MANIFEST_PATH}`);
      claimedGenerators.add(g);
    }
    for (const t of row.types ?? []) {
      if (!subtypes.has(t)) problems.push(`${at}: type ${t} is not in ${TYPE_REGISTRY_PATH}`);
      claimedTypes.add(t);
    }
    for (const e of row.evidence ?? []) {
      if (!existsSync(join(repoRoot, e))) problems.push(`${at}: evidence ${e} does not exist`);
    }
    if (row.ports !== undefined) {
      if ((row.evidence ?? []).length === 0) problems.push(`${at}: a typed ports list needs evidence`);
      for (const p of row.ports) if (!ports.has(p)) problems.push(`${at}: unknown port ${p}`);
      const gens = row.generators ?? [];
      if (gens.length > 0) {
        const reach = new Set(gens.flatMap((g) => manifest.generators[g]?.ports ?? []));
        for (const p of row.ports) {
          if (!reach.has(p)) problems.push(`${at}: claims ${p}, which ships none of its generators`);
        }
      }
    } else if ((row.generators ?? []).length === 0 && (row.types ?? []).length === 0) {
      problems.push(`${at}: names no generator, no type and no ports`);
    }
  }

  for (const g of generators) {
    if (!claimedGenerators.has(g) && !(g in list.unlisted)) {
      problems.push(`generator ${g} is in no capability row (add one, or list it under unlisted with a reason)`);
    }
  }
  for (const t of subtypes) {
    if (!claimedTypes.has(t) && !(t in list.noCapability)) {
      problems.push(`subtype ${t} is in no capability row (add one, or list it under noCapability with a reason)`);
    }
  }
  for (const [name, why] of Object.entries(list.unlisted)) {
    if (!generators.has(name)) problems.push(`unlisted ${name} is not a registered generator`);
    if (!why?.trim()) problems.push(`unlisted ${name} has no reason`);
  }
  for (const [name, why] of Object.entries(list.noCapability)) {
    if (!subtypes.has(name)) problems.push(`noCapability ${name} is not a registered subtype`);
    if (!why?.trim()) problems.push(`noCapability ${name} has no reason`);
  }
  return problems;
}

/** The generator registry's layers, in the order they first appear in it. */
export function manifestLayers(manifest: GeneratorManifest): string[] {
  return [...new Set(Object.values(manifest.generators).map((g) => g.layer))];
}

/**
 * A row's layers: its section's, plus the layers of the generators it names. A row whose section
 * names no layers (or that has no section) applies to every layer, and says so with `[]`.
 */
function rowLayers(
  row: CapabilityRow,
  sectionLayers: Map<string, string[] | undefined>,
  manifest: GeneratorManifest,
  order: string[],
): string[] {
  const own = row.section === undefined ? undefined : sectionLayers.get(row.section);
  if (own === undefined) return [];
  const all = new Set([...own, ...(row.generators ?? []).flatMap((g) => manifest.generators[g]?.layer ?? [])]);
  return order.filter((l) => all.has(l));
}

/** Join every row's ports from the registries, and (given the ledger) each row's non-live status. */
export function joinCapabilities(
  list: CapabilityList,
  manifest: GeneratorManifest,
  registry: TypeRegistryEntry[],
  ledger?: Ledger,
): JoinedCapabilities {
  const order = manifest.ports;
  const byKey = new Map(registry.map((t) => [typeKey(t), t]));
  const layerOrder = manifestLayers(manifest);
  const sectionLayers = new Map(list.sections.map((s) => [s.id, s.layers]));
  const rows = list.rows.map((row): JoinedRow => {
    const gens = row.generators ?? [];
    const types = row.types ?? [];
    let kind: RowKind;
    let ports: string[];
    if (row.ports !== undefined) {
      kind = "behaviour";
      ports = order.filter((p) => row.ports!.includes(p));
    } else if (gens.length > 0) {
      kind = "generator";
      ports = order.filter((p) => gens.some((g) => manifest.generators[g]?.ports.includes(p)));
    } else {
      kind = "vocabulary";
      ports = order.filter((p) =>
        types.every((t) => {
          const e = byKey.get(t);
          const limit = e?.ports ?? e?.implementedIn;
          return limit === undefined || limit.includes(p);
        }),
      );
    }
    const note = ledger === undefined ? undefined : ledgerNote(row, ledger);
    return {
      id: row.id,
      capability: row.capability,
      kind,
      ports,
      types,
      generators: gens,
      ...(row.whenMissing ? { whenMissing: row.whenMissing.trim() } : {}),
      notAGap: row.notAGap === true,
      ...(row.hunt ? { hunt: row.hunt.trim() } : {}),
      layers: rowLayers(row, sectionLayers, manifest, layerOrder),
      ...(note ? { ledger: note } : {}),
    };
  });
  return {
    $comment:
      "GENERATED from agent-context/shared/capabilities.yaml joined with " +
      `${GENERATOR_MANIFEST_PATH}, ${TYPE_REGISTRY_PATH} and the requirements ledger. Do not edit: run ` +
      "bun server/typescript/packages/sdk/scripts/build-agent-context-shared.ts",
    ports: order,
    rows,
  };
}

/** Read the committed joined list (the assembler's only view of the capability list). */
export function readJoinedCapabilities(contentRoot: string): JoinedCapabilities | undefined {
  const p = join(contentRoot, JOINED_CAPABILITIES_FILE);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as JoinedCapabilities) : undefined;
}

// ── Port names ──────────────────────────────────────────────────────────────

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
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** A row's ports in prose: "every port", "no port", or the names. */
export function portsPhrase(row: JoinedRow, allPorts: string[], names: Record<string, string>): string {
  if (row.ports.length === allPorts.length) return "every port";
  if (row.ports.length === 0) return "no port";
  return joinNames(row.ports.map((p) => names[p] ?? p));
}

/** A row's name as a table or list shows it: with the ledger status when a promise it covers is not live. */
function label(row: JoinedRow): string {
  return row.ledger ? `${row.capability} (${row.ledger.status} in the requirements ledger)` : row.capability;
}

/** The note the checklist writes under a row whose ledger promise is not live. */
function ledgerLine(row: JoinedRow): string | undefined {
  return row.ledger ? `**LEDGER — ${row.ledger.status}.** ${ledgerSentence(row.ledger)}` : undefined;
}

function missingPorts(row: JoinedRow, allPorts: string[]): string[] {
  return allPorts.filter((p) => !row.ports.includes(p));
}

function isGap(row: JoinedRow, allPorts: string[]): boolean {
  return !row.notAGap && row.ports.length < allPorts.length;
}

const VERB: Record<RowKind, string> = {
  generator: "Generated in",
  vocabulary: "Read in",
  behaviour: "Available in",
};

// ── Generated blocks ────────────────────────────────────────────────────────

export const BLOCK_START = (name: string, source: string): string =>
  `<!-- shared:start ${name} — generated from agent-context/${source}; edit that, not this block -->`;
export const BLOCK_END = (name: string): string => `<!-- shared:end ${name} -->`;
const BLOCK_RE = /<!-- shared:start ([\w-]+)[^\n]*-->\n([\s\S]*?)<!-- shared:end \1 -->/g;

/** The names of the generated blocks a file carries, in order. */
export function blockNames(text: string): string[] {
  return [...text.matchAll(BLOCK_RE)].map((m) => m[1]!);
}

/** Text with the block marker lines removed and each block's body kept (what an adopter installs). */
export function withoutBlockMarkers(text: string): string {
  return text.split("\n").filter((l) => !/^<!-- shared:(?:start|end) [^\n]*-->$/.test(l.trim())).join("\n");
}

/** Text with every generated block's body removed (what the claim lint reads). */
export function stripBlocks(text: string): string {
  return text.replace(BLOCK_RE, "");
}

/**
 * Replace the body of each named block. Throws on a named block the file does not carry and on a
 * start marker with no matching end, so a mistyped marker never silently stops being generated.
 */
export function fillBlocks(text: string, blocks: Record<string, { source: string; body: string }>): string {
  const starts = [...text.matchAll(/<!-- shared:start ([\w-]+)/g)].map((m) => m[1]!);
  const whole = blockNames(text);
  for (const s of starts) if (!whole.includes(s)) throw new Error(`shared block ${s}: start marker with no matching end`);
  for (const name of Object.keys(blocks)) if (!whole.includes(name)) throw new Error(`shared block ${name}: not in the file`);
  return text.replace(BLOCK_RE, (m, name: string) => {
    const b = blocks[name];
    if (b === undefined) return m;
    const body = b.body.endsWith("\n") ? b.body : `${b.body}\n`;
    return `${BLOCK_START(name, b.source)}\n${body}${BLOCK_END(name)}`;
  });
}

/** Indent every line after the first by `pad` (a markdown list item's continuation). */
function hang(text: string, pad: string): string {
  return text.trim().split("\n").map((l, i) => (i === 0 || l === "" ? l : pad + l.trimStart())).join("\n");
}

function calibrationLine(row: JoinedRow, allPorts: string[], names: Record<string, string>): string | undefined {
  if (!isGap(row, allPorts)) return undefined;
  const missing = joinNames(missingPorts(row, allPorts).map((p) => names[p] ?? p));
  const head =
    row.ports.length === 0
      ? "**CALIBRATION — no port generates it.**"
      : `**CALIBRATION — ${VERB[row.kind].toLowerCase()} ${portsPhrase(row, allPorts, names)}; not in ${missing}.**`;
  return row.whenMissing ? `${head} ${row.whenMissing}` : head;
}

/** The audit checklist body: every row with a section and a hunt, grouped by section. */
export function renderChecklist(list: CapabilityList, joined: JoinedCapabilities, names: Record<string, string>): string {
  const byId = new Map(joined.rows.map((r) => [r.id, r]));
  const out: string[] = ["## Contents"];
  for (const s of list.sections) out.push(`- ${s.title}`);
  for (const s of list.sections) {
    out.push("", `## ${s.title}`, "");
    if (s.intro) out.push(s.intro.trim(), "");
    for (const row of list.rows.filter((r) => r.section === s.id && r.hunt)) {
      out.push(`- ${hang(row.hunt!, "  ")}`);
      const cal = calibrationLine(byId.get(row.id)!, joined.ports, names);
      if (cal) out.push(`  - ${hang(cal, "    ")}`);
      const led = ledgerLine(byId.get(row.id)!);
      if (led) out.push(`  - ${led}`);
    }
    if (s.outro) out.push("", s.outro.trim());
  }
  return out.join("\n") + "\n";
}

/** The port-gaps table: every capability some port lacks, what each port has, what to do. */
export function renderPortGapsTable(joined: JoinedCapabilities, names: Record<string, string>): string {
  const out = ["| Capability | In | Not in | When it is missing |", "|---|---|---|---|"];
  for (const row of joined.rows.filter((r) => isGap(r, joined.ports))) {
    const has = row.ports.length === 0 ? "none" : row.ports.map((p) => names[p] ?? p).join(", ");
    const lacks = missingPorts(row, joined.ports).map((p) => names[p] ?? p).join(", ");
    out.push(`| ${label(row)} | ${has} | ${lacks} | ${(row.whenMissing ?? "").replace(/\n/g, " ")} |`);
  }
  return out.join("\n") + "\n";
}

/** One port's gaps, for that port's audit page. */
export function renderPortGaps(joined: JoinedCapabilities, port: string, names: Record<string, string>): string {
  const name = names[port] ?? port;
  const lines = [`What ${name} does not generate or run, derived from each port's real generator list. None`,
    `of it is an adopter defect: do NOT flag its absence.`, ""];
  for (const row of joined.rows.filter((r) => isGap(r, joined.ports) && !r.ports.includes(port))) {
    const where = row.ports.length === 0 ? "no port has it" : `${VERB[row.kind].toLowerCase()} ${portsPhrase(row, joined.ports, names)}`;
    lines.push(`- **${label(row)}** (${where}).${row.whenMissing ? ` ${row.whenMissing}` : ""}`);
  }
  return lines.join("\n") + "\n";
}

/** The fit-assessment sheet's per-port matrix of every capability a port may lack. */
export function renderPortMatrix(joined: JoinedCapabilities, names: Record<string, string>): string {
  const ps = joined.ports;
  const out = [
    `| Capability | ${ps.map((p) => names[p] ?? p).join(" | ")} |`,
    `|---|${ps.map(() => "---").join("|")}|`,
  ];
  for (const row of joined.rows.filter((r) => !r.notAGap && r.kind !== "vocabulary" && r.ports.length > 0)) {
    out.push(`| ${label(row)} | ${ps.map((p) => (row.ports.includes(p) ? "yes" : "—")).join(" | ")} |`);
  }
  return out.join("\n") + "\n";
}

/** The capabilities no port generates anything from: declared, loaded and checked only. */
export function renderNotGenerated(joined: JoinedCapabilities): string {
  const out: string[] = [];
  // A row with no registered type (the cut field stubs) is not declared vocabulary at all.
  for (const row of joined.rows.filter((r) => r.ports.length === 0 && r.types.length > 0)) {
    const shown = row.types.filter((t) => !t.endsWith(".base")).map((t) => `\`${t}\``);
    out.push(`- **${label(row)}** (${shown.join(", ")}).${row.whenMissing ? ` ${row.whenMissing}` : ""}`);
  }
  return out.join("\n") + "\n";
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

// ── Commands ────────────────────────────────────────────────────────────────

export interface PortCommands {
  displayName: string;
  codegenCommand: string;
  verifyCommand: string;
  verifyCodegenCommand: string;
  verifyTemplatesCommand: string;
  verifyDepsCommand: string;
  ejectCommand: string;
  listCommand: string;
  fmtCommand: string;
}

export function readPortCommands(contentRoot: string, ports: string[]): Array<[string, PortCommands]> {
  return ports.map((p) => [p, JSON.parse(readFileSync(join(contentRoot, "servers", `${p}.meta.json`), "utf8")) as PortCommands]);
}

const cmd = (c: string): string => (c === "" ? "—" : `\`${c}\``);

/** Rows that read the same for two ports (Java and Kotlin share a Maven plugin) say so once. */
function mergedRows(rows: Array<[string, PortCommands]>, cells: (c: PortCommands) => string[]): string[] {
  const out: Array<{ names: string[]; cells: string[] }> = [];
  for (const [, c] of rows) {
    const cs = cells(c);
    const same = out.find((o) => o.cells.join("\u0000") === cs.join("\u0000"));
    if (same) same.names.push(c.displayName);
    else out.push({ names: [c.displayName], cells: cs });
  }
  return out.map((o) => `| ${o.names.join(" / ")} | ${o.cells.join(" | ")} |`);
}

/** The drift-gate table of the verify skill. */
export function renderVerifyCommands(rows: Array<[string, PortCommands]>): string {
  return [
    "| Port | Every gate | Codegen drift | Template drift | Dependency drift | Schema drift |",
    "|---|---|---|---|---|---|",
    ...mergedRows(rows, (c) => [
      cmd(c.verifyCommand), cmd(c.verifyCodegenCommand), cmd(c.verifyTemplatesCommand), cmd(c.verifyDepsCommand),
      "`npx meta verify --db <url>` (Node)",
    ]),
  ].join("\n") + "\n";
}

/** The generate / eject / list / format table of the codegen skill. */
export function renderCodegenCommands(rows: Array<[string, PortCommands]>): string {
  return [
    "| Port | Generate | Own a generator | List generators and owned copies | Format metadata |",
    "|---|---|---|---|---|",
    ...mergedRows(rows, (c) => [cmd(c.codegenCommand), cmd(c.ejectCommand), cmd(c.listCommand), cmd(c.fmtCommand)]),
  ].join("\n") + "\n";
}

// ── Release line ────────────────────────────────────────────────────────────

/** "1.3.1 / Maven 8.3.1": the Maven major is always the npm major plus 7. */
export function releaseLine(npmVersion: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(npmVersion);
  if (m === null) throw new Error(`not a version: ${npmVersion}`);
  return `${m[1]}.${m[2]}.${m[3]} / Maven ${Number(m[1]) + 7}.${m[2]}.${m[3]}`;
}

// ── The build ───────────────────────────────────────────────────────────────

const AUDIT_REFS = "skills/metaobjects-audit/references";
const REQUIREMENT_PAGES = [
  `${AUDIT_REFS}/requirements.md`,
  "skills/metaobjects-authoring/references/requirements.md",
  "skills/metaobjects-verify/references/requirements.md",
];
/** The ports with an audit page of their own. */
const AUDIT_PAGE_PORTS = ["typescript", "csharp", "java", "kotlin", "python", "rust"];

/**
 * Every file the shared sources write, keyed by its path under the content root, with the
 * content it should have. The build script writes them; its `--check` and the drift test compare.
 * Throws when the capability list does not hold.
 */
export function buildAgentContextShared(repoRoot: string, ledger: Ledger): Map<string, string> {
  const contentRoot = join(repoRoot, "agent-context");
  const list = loadCapabilityList(contentRoot);
  const manifest = loadGeneratorManifest(repoRoot);
  const registry = loadTypeRegistry(repoRoot);
  const joined = joinCapabilities(list, manifest, registry, ledger);
  const problems = [
    ...checkCapabilityList(list, manifest, registry, repoRoot),
    ...checkLedgerLinks(list, ledger, new Map(joined.rows.map((r) => [r.id, r.ports]))),
  ];
  if (problems.length > 0) throw new Error(`${CAPABILITIES_FILE} does not hold:\n  ${problems.join("\n  ")}`);
  const names = portDisplayNames(contentRoot);
  const commands = readPortCommands(contentRoot, manifest.ports);
  const version = (JSON.parse(readFileSync(join(repoRoot, "server/typescript/packages/cli/package.json"), "utf8")) as { version: string }).version;

  const out = new Map<string, string>();
  out.set(JOINED_CAPABILITIES_FILE, `${JSON.stringify(joined, null, 2)}\n`);
  const fill = (rel: string, blocks: Record<string, { source: string; body: string }>): void => {
    out.set(rel, fillBlocks(readFileSync(join(contentRoot, rel), "utf8"), blocks));
  };
  const cap = (body: string) => ({ source: CAPABILITIES_FILE, body });

  fill(`${AUDIT_REFS}/capability-checklist.md`, { "capability-checklist": cap(renderChecklist(list, joined, names)) });
  fill(`${AUDIT_REFS}/calibration.md`, { "port-gaps": cap(renderPortGapsTable(joined, names)) });
  for (const p of AUDIT_PAGE_PORTS) fill(`${AUDIT_REFS}/${p}.md`, { [`port-gaps-${p}`]: cap(renderPortGaps(joined, p, names)) });
  fill("skills/metaobjects-fit-assessment/references/capability-sheet.md", {
    "release-line": { source: "servers (the CLI package version)", body: `Written for MetaObjects ${releaseLine(version)}.\n` },
    "port-matrix": cap(renderPortMatrix(joined, names)),
    "not-generated": cap(renderNotGenerated(joined)),
  });
  const rules = expandPortTokens(readFileSync(join(contentRoot, REQUIREMENT_RULES_FILE), "utf8"), joined, names);
  for (const rel of REQUIREMENT_PAGES) fill(rel, { "requirements-rules": { source: REQUIREMENT_RULES_FILE, body: rules } });
  fill("skills/metaobjects-verify/SKILL.md", { "verify-commands": { source: "servers/<port>.meta.json", body: renderVerifyCommands(commands) } });
  fill("skills/metaobjects-codegen/SKILL.md", { "codegen-commands": { source: "servers/<port>.meta.json", body: renderCodegenCommands(commands) } });
  return out;
}
