// The offline half of "every language has an answer for every feature" (ADR-0078): everything a
// user can ask for is in the capability list, every gap is written properly, and the joined file
// the pull request's last job reads is current.
//
// It also writes what each language's tool says to a user who asks for a feature the language lacks
// (lib/port-messages.ts), and the tables of features by language in the public pages (lib/port-page.ts).
//
//   bun scripts/build-port-answers.ts           write agent-context/shared/generated/port-answers.json,
//                                               one message file per language and the pages' tables
//   bun scripts/build-port-answers.ts --check   exit 1, one line per problem, writing nothing
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type CapabilityList, type CapabilityRow, type GeneratorManifest, loadCapabilityList, loadGeneratorManifest, loadTypeRegistry, type TypeRegistryEntry } from "../server/typescript/packages/sdk/src/agent-context/capabilities.js";
import { portDisplayNames } from "../server/typescript/packages/sdk/src/agent-context/joined-capabilities.js";
import { commandNames, commandsByLanguage, settingNames } from "./lib/port-inventories.js";
import { buildPortMessages, MESSAGE_FILES, type PortMessages, renderMessages } from "./lib/port-messages.js";
import { buildPages } from "./lib/port-page.js";
import { expandProof, type Gap, gapProblems, globPattern, LANGUAGES, PORT_ANSWERS_FILE, type Row, unnamedCases, unnamedFolders, unprovedRows } from "./port-answers.mjs";

/** What the pull request's last job reads. `noFeature` is the folders whose proof lines it ignores. */
export interface PortAnswers {
  rows: Row[];
  noFeature: string[];
  /** What each language's tool tells a user. */
  messages: Record<string, PortMessages>;
  problems: string[];
}

/** Marks a `proof` pattern whose cases belong to another row: `!conformance/api-docs-cross-port`. */
const LEAVE_OUT = "!";

/** `without` and `cases` may name many cases at once: `api-contract-conformance/report/*` is every one of the row's below it. */
function withCaseNames(at: string, cases: string[], gap: Gap, problems: string[]): Gap {
  const out = { ...gap };
  for (const key of ["without", "cases"] as const) {
    const globs = gap[key];
    if (!Array.isArray(globs)) continue;
    out[key] = [...new Set(globs.flatMap((glob) => {
      const named = cases.filter((c) => globPattern(glob).test(c));
      if (named.length === 0) problems.push(`${at} lists a case under ${key} that is not one of the feature's: ${glob}`);
      return named;
    }))].sort();
  }
  return out;
}

/** One gap may answer for several languages at once: `[csharp, java]` or `csharp, java`. */
function gapsByLanguage(id: string, cases: string[], gaps: Record<string, unknown>, problems: string[]): Record<string, Gap> {
  const out: Record<string, Gap> = {};
  for (const [key, gap] of Object.entries(gaps)) {
    for (const language of key.replace(/[[\]]/g, "").split(",").map((s) => s.trim())) {
      if (!LANGUAGES.includes(language)) problems.push(`${id}: a gap names the unknown language "${language}"`);
      else if (language in out) problems.push(`${id}: ${language} has two gaps`);
      else if (typeof gap !== "object" || gap === null) problems.push(...gapProblems(id, language, { state: String(gap) }));
      else {
        problems.push(...gapProblems(id, language, gap as Gap));
        out[language] = withCaseNames(`${id}: ${language}`, cases, gap as Gap, problems);
      }
    }
  }
  return out;
}

/** Entries of one inventory that no row names, and names in rows that are no such entry. */
function inventoryProblems(kind: string, known: string[], named: string[], exempt: Record<string, string>): string[] {
  const claimed = new Set([...named, ...Object.keys(exempt)]);
  return [
    ...known.filter((n) => !claimed.has(n)).map((n) => `${n}: a ${kind} that no row of the list names`),
    ...[...claimed].filter((n) => !known.includes(n)).map((n) => `${n}: the list names this ${kind}, which does not exist`),
    ...Object.entries(exempt).filter(([, why]) => !why?.trim()).map(([n]) => `${n}: listed as no feature with no reason`),
  ];
}

/** Packs no row names, and rows of a pack that say more than a pack's row can. */
function packProblems(repoRoot: string, rows: CapabilityRow[]): string[] {
  const packs = readdirSync(join(repoRoot, "packs"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  const named = rows.filter((r) => r.pack !== undefined);
  return [
    ...packs.filter((p) => !named.some((r) => r.pack === p)).map((p) => `packs/${p}: a pack that no row of the list names`),
    ...named.filter((r) => !packs.includes(r.pack!)).map((r) => `${r.id}: names the pack "${r.pack}", which does not exist`),
    ...named.filter((r) => r.proof !== undefined || r.gaps !== undefined)
      .map((r) => `${r.id}: a pack is no language's own, so its row has no proof and no gaps`),
  ];
}

/** The languages that ship none of a row's generators, or that do not act on one of its types by its nature (`ports`). */
function ungeneratedIn(row: CapabilityRow, manifest: GeneratorManifest, registry: TypeRegistryEntry[]): string[] {
  const shipped = (row.generators ?? []).map((g) => manifest.generators[g]?.ports ?? []);
  const readBy = registry.filter((t) => (row.types ?? []).includes(`${t.type}.${t.subType}`))
    .flatMap((t) => (t.ports === undefined ? [] : [t.ports]));
  return LANGUAGES.filter((l) =>
    (shipped.length > 0 && !shipped.some((ports) => ports.includes(l))) || readBy.some((ports) => !ports.includes(l)));
}

export function buildPortAnswers(repoRoot: string, list: CapabilityList = loadCapabilityList(join(repoRoot, "agent-context"))): PortAnswers {
  const fixtures = join(repoRoot, "fixtures");
  const manifest = loadGeneratorManifest(repoRoot);
  const registry = loadTypeRegistry(repoRoot);
  const problems: string[] = [];
  const leftOutCases = new Set<string>();
  const rows = list.rows.map((row): Row => {
    const cases = new Set<string>();
    for (const entry of row.proof ?? []) {
      const leftOut = entry.startsWith(LEAVE_OUT);
      const pattern = leftOut ? entry.slice(LEAVE_OUT.length) : entry;
      const found = expandProof(fixtures, pattern);
      if (found.length === 0) problems.push(`${row.id}: its proof names no test case: ${pattern}`);
      for (const c of found) {
        if (leftOut) { cases.delete(c); leftOutCases.add(c); } else cases.add(c);
      }
    }
    const ungenerated = ungeneratedIn(row, manifest, registry);
    return {
      id: row.id, capability: row.capability, cases: [...cases].sort(), gaps: gapsByLanguage(row.id, [...cases], row.gaps ?? {}, problems),
      ...(ungenerated.length > 0 ? { ungenerated } : {}),
      ...(row.pack !== undefined ? { pack: row.pack } : {}),
    };
  });
  const patterns = list.rows.flatMap((r) => r.proof ?? []).filter((p) => !p.startsWith(LEAVE_OUT));
  const { corpora = {}, settings = {}, commands = {} } = list.noFeature ?? {};
  const noFeature = Object.keys(corpora).flatMap((f) => expandProof(fixtures, f));
  const named = new Set(rows.flatMap((r) => r.cases));
  const leftOver = [...leftOutCases].filter((c) => !named.has(c) && !noFeature.includes(c));
  problems.push(
    ...unprovedRows(rows),
    ...packProblems(repoRoot, list.rows),
    ...Object.keys(corpora).filter((f) => expandProof(fixtures, f).length === 0).map((f) => `${f}: the list names this shared test folder, which does not exist`),
    ...Object.keys(corpora).filter((f) => !corpora[f]?.trim()).map((f) => `${f}: listed as no feature with no reason`),
    ...unnamedFolders(fixtures, patterns, noFeature).map((f) => `${f}: a new shared test folder that no row of the list names`),
    ...[...new Set([...unnamedCases(fixtures, patterns, noFeature), ...leftOver])]
      .map((c) => `${c}: a new shared test case that no row of the list names`),
    ...inventoryProblems("setting", settingNames(), list.rows.flatMap((r) => r.settings ?? []), settings),
    ...inventoryProblems("command", commandNames(repoRoot), list.rows.flatMap((r) => r.commands ?? []), commands),
  );
  const told = buildPortMessages({
    list, rows, manifest, registry, settings: settingNames(), commands: commandsByLanguage(repoRoot), names: portDisplayNames(join(repoRoot, "agent-context")),
  });
  problems.push(...told.problems);
  for (const row of rows) if (told.asks[row.id] !== undefined) row.asks = told.asks[row.id]!;
  return { rows, noFeature, messages: told.messages, problems };
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, "..");
  const list = loadCapabilityList(join(root, "agent-context"));
  const { rows, noFeature, messages, problems } = buildPortAnswers(root, list);
  const files: Array<[string, string]> = [
    [PORT_ANSWERS_FILE, `${JSON.stringify({ $comment: "GENERATED from agent-context/shared/capabilities.yaml by scripts/build-port-answers.ts. Do not edit.", noFeature, rows }, null, 1)}\n`],
    ...Object.entries(messages).map(([language, m]): [string, string] => [MESSAGE_FILES[language]!, renderMessages(language, m)]),
    ...buildPages(root, { list, rows, names: portDisplayNames(join(root, "agent-context")) }),
  ];
  const stale = files.filter(([path, body]) => !existsSync(join(root, path)) || readFileSync(join(root, path), "utf8") !== body);
  const check = process.argv.includes("--check");
  if (check) problems.push(...stale.map(([path]) => `${path} is not current. Run: bun scripts/build-port-answers.ts`));
  for (const p of problems) console.error(p);
  if (problems.length > 0) process.exit(1);
  if (!check) {
    for (const [path, body] of stale) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), body);
    }
  }
  console.log(`port answers: ${rows.length} features`);
}
