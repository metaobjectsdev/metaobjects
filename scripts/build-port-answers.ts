// The offline half of "every language has an answer for every feature" (ADR-0078): everything a
// user can ask for is in the capability list, every gap is written properly, and the joined file
// the pull request's last job reads is current.
//
//   bun scripts/build-port-answers.ts           write agent-context/shared/generated/port-answers.json
//   bun scripts/build-port-answers.ts --check   exit 1, one line per problem, writing nothing
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type CapabilityList, type CapabilityRow, type GeneratorManifest, loadCapabilityList, loadGeneratorManifest } from "../server/typescript/packages/sdk/src/agent-context/capabilities.js";
import { commandNames, settingNames } from "./lib/port-inventories.js";
import { expandProof, type Gap, gapProblems, globPattern, LANGUAGES, PORT_ANSWERS_FILE, readUnjoined, type Row, unjoinedProblems, unnamedCases, unnamedFolders } from "./port-answers.mjs";

/** What the pull request's last job reads. `noFeature` is the folders whose proof lines it ignores. */
export interface PortAnswers {
  rows: Row[];
  noFeature: string[];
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

/** The languages that ship none of a row's generators, when it names any. */
function ungeneratedIn(row: CapabilityRow, manifest: GeneratorManifest): string[] {
  const shipped = (row.generators ?? []).map((g) => manifest.generators[g]?.ports ?? []);
  return shipped.length === 0 ? [] : LANGUAGES.filter((l) => !shipped.some((ports) => ports.includes(l)));
}

export function buildPortAnswers(repoRoot: string, list: CapabilityList = loadCapabilityList(join(repoRoot, "agent-context"))): PortAnswers {
  const fixtures = join(repoRoot, "fixtures");
  const manifest = loadGeneratorManifest(repoRoot);
  const problems: string[] = [];
  const leftOutCases = new Set<string>();
  const rows = list.rows.map((row): Row => {
    const cases = new Set<string>();
    for (const entry of row.proof ?? []) {
      const leftOut = entry.startsWith(LEAVE_OUT);
      const pattern = leftOut ? entry.slice(LEAVE_OUT.length) : entry;
      const found = expandProof(fixtures, pattern);
      if (found.length === 0) problems.push(`${row.id}: its proof names no shared test case: ${pattern}`);
      for (const c of found) {
        if (leftOut) { cases.delete(c); leftOutCases.add(c); } else cases.add(c);
      }
    }
    const ungenerated = ungeneratedIn(row, manifest);
    return {
      id: row.id, capability: row.capability, cases: [...cases].sort(), gaps: gapsByLanguage(row.id, [...cases], row.gaps ?? {}, problems),
      ...(ungenerated.length > 0 ? { ungenerated } : {}),
    };
  });
  const patterns = list.rows.flatMap((r) => r.proof ?? []).filter((p) => !p.startsWith(LEAVE_OUT));
  const { corpora = {}, settings = {}, commands = {} } = list.noFeature ?? {};
  const noFeature = Object.keys(corpora).flatMap((f) => expandProof(fixtures, f));
  const named = new Set(rows.flatMap((r) => r.cases));
  const leftOver = [...leftOutCases].filter((c) => !named.has(c) && !noFeature.includes(c));
  problems.push(
    ...unjoinedProblems(rows, readUnjoined(repoRoot)),
    ...Object.keys(corpora).filter((f) => expandProof(fixtures, f).length === 0).map((f) => `${f}: the list names this shared test folder, which does not exist`),
    ...Object.keys(corpora).filter((f) => !corpora[f]?.trim()).map((f) => `${f}: listed as no feature with no reason`),
    ...unnamedFolders(fixtures, patterns, noFeature).map((f) => `${f}: a new shared test folder that no row of the list names`),
    ...[...new Set([...unnamedCases(fixtures, patterns, noFeature), ...leftOver])]
      .map((c) => `${c}: a new shared test case that no row of the list names`),
    ...inventoryProblems("setting", settingNames(), list.rows.flatMap((r) => r.settings ?? []), settings),
    ...inventoryProblems("command", commandNames(repoRoot), list.rows.flatMap((r) => r.commands ?? []), commands),
  );
  return { rows, noFeature, problems };
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, "..");
  const { rows, noFeature, problems } = buildPortAnswers(root);
  const body = `${JSON.stringify({ $comment: "GENERATED from agent-context/shared/capabilities.yaml by scripts/build-port-answers.ts. Do not edit.", noFeature, rows }, null, 1)}\n`;
  const file = join(root, PORT_ANSWERS_FILE);
  const current = existsSync(file) && readFileSync(file, "utf8") === body;
  const check = process.argv.includes("--check");
  if (check && !current) problems.push(`${PORT_ANSWERS_FILE} is not current. Run: bun scripts/build-port-answers.ts`);
  for (const p of problems) console.error(p);
  if (problems.length > 0) process.exit(1);
  if (!check && !current) writeFileSync(file, body);
  console.log(`port answers: ${rows.length} features, ${rows.filter((r) => r.cases.length === 0).length} not yet joined to a shared test`);
}
