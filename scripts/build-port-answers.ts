// The offline half of "every language has an answer for every feature" (ADR-0077): everything a
// user can ask for is in the capability list, every gap is written properly, and the joined file
// the pull request's last job reads is current.
//
//   bun scripts/build-port-answers.ts           write agent-context/shared/generated/port-answers.json
//   bun scripts/build-port-answers.ts --check   exit 1, one line per problem, writing nothing
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type CapabilityList, loadCapabilityList } from "../server/typescript/packages/sdk/src/agent-context/capabilities.js";
import { commandNames, settingNames } from "./lib/port-inventories.js";
import { expandProof, type Gap, gapProblems, LANGUAGES, PORT_ANSWERS_FILE, type Row, unnamedCases, unnamedFolders } from "./port-answers.mjs";

/** What the pull request's last job reads. `noFeature` is the folders whose proof lines it ignores. */
export interface PortAnswers {
  rows: Row[];
  noFeature: string[];
  problems: string[];
}

/** One gap may answer for several languages at once: `[csharp, java]` or `csharp, java`. */
function gapsByLanguage(id: string, gaps: Record<string, unknown>, problems: string[]): Record<string, Gap> {
  const out: Record<string, Gap> = {};
  for (const [key, gap] of Object.entries(gaps)) {
    for (const language of key.replace(/[[\]]/g, "").split(",").map((s) => s.trim())) {
      if (!LANGUAGES.includes(language)) problems.push(`${id}: a gap names the unknown language "${language}"`);
      else if (language in out) problems.push(`${id}: ${language} has two gaps`);
      else if (typeof gap !== "object" || gap === null) problems.push(...gapProblems(id, language, { state: String(gap) }));
      else {
        problems.push(...gapProblems(id, language, gap as Gap));
        out[language] = gap as Gap;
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

export function buildPortAnswers(repoRoot: string, list: CapabilityList = loadCapabilityList(join(repoRoot, "agent-context"))): PortAnswers {
  const fixtures = join(repoRoot, "fixtures");
  const problems: string[] = [];
  const rows = list.rows.map((row): Row => {
    const cases = new Set<string>();
    for (const pattern of row.proof ?? []) {
      const found = expandProof(fixtures, pattern);
      if (found.length === 0) problems.push(`${row.id}: its proof names no shared test case: ${pattern}`);
      for (const c of found) cases.add(c);
    }
    return { id: row.id, capability: row.capability, cases: [...cases].sort(), gaps: gapsByLanguage(row.id, row.gaps ?? {}, problems) };
  });
  const patterns = list.rows.flatMap((r) => r.proof ?? []);
  const { corpora = {}, settings = {}, commands = {} } = list.noFeature ?? {};
  const noFeature = Object.keys(corpora);
  problems.push(
    ...noFeature.filter((f) => !existsSync(join(fixtures, f))).map((f) => `${f}: the list names this shared test folder, which does not exist`),
    ...noFeature.filter((f) => !corpora[f]?.trim()).map((f) => `${f}: listed as no feature with no reason`),
    ...unnamedFolders(fixtures, patterns, noFeature).map((f) => `${f}: a new shared test folder that no row of the list names`),
    ...unnamedCases(fixtures, patterns, noFeature).map((c) => `${c}: a new shared test case that no row of the list names`),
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
