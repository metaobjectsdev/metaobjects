// The tables of features by language that people read, written from the capability list (ADR-0078):
// the page of language differences, the README's short table, and which shared tests each language passes.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITIES_FILE, type CapabilityList, type CapabilityRow, fillBlocks } from "../../server/typescript/packages/sdk/src/agent-context/capabilities.js";
import { joinNames } from "../../server/typescript/packages/sdk/src/agent-context/joined-capabilities.js";
import { type Gap, LANGUAGES, type Row, stated } from "../port-answers.mjs";

/** The public page of language differences. Its anchors are the ids of the rows. */
export const DIFFERENCES_PAGE = "docs/features/language-differences.md";
const README = "README.md";
const CONFORMANCE = "docs/CONFORMANCE.md";

/** What a table says for each state of a gap. A language with no gap works. */
const WORDS: Record<string, string> = { partly: "Partly", refused: "Refused", missing: "Missing", untested: "Not tested" };
const WORKS = "Works";
const LOADS_ONLY = "Reads the model";

/** The features the README's table shows, in its order. Their answers come from the list. */
const README_ROWS = [
  "object-entity", "relationship-fk", "relationship-m2m", "table-per-hierarchy", "source-views", "callable-sources", "field-object",
  "rest-routes", "list-surface", "template-prompt", "jinja-bodies", "business-rules-services", "reports", "tenancy",
  "object-manager", "load-model", "requirement-gate", "skip-unchanged", "schema-migrate", "libraries", "model-dependencies",
  "own-a-generator", "web-forms-grids-hooks",
];

export interface PageInput {
  list: CapabilityList;
  /** The rows of the list with one gap per language. */
  rows: Row[];
  names: Record<string, string>;
}

/** Rows the audit checklist has no section for, by what a user meets them as. */
const OTHER_GROUPS: Array<{ title: string; holds: (row: CapabilityRow) => boolean }> = [
  { title: "Commands and settings", holds: (r) => r.commands !== undefined || r.settings !== undefined },
  { title: "Other generators", holds: (r) => r.generators !== undefined },
  { title: "Other behaviour", holds: () => true },
];

const cell = (text: string): string => text.replaceAll("|", "\\|").replace(/\s+/g, " ").trim();
const line = (cells: string[]): string => `| ${cells.join(" | ")} |`;

function table(first: string, names: Record<string, string>, body: string[][]): string[] {
  return [line([first, ...LANGUAGES.map((l) => names[l] ?? l)]), line([first, ...LANGUAGES].map(() => "---")), ...body.map(line)];
}

const answer = (listed: CapabilityRow, row: Row, language: string): string =>
  listed.loadsOnly === true ? LOADS_ONLY : WORDS[stated(row, language)?.state ?? ""] ?? WORKS;

/** A row's reasons: one entry per different gap, with every language that has it. */
function reasons(row: Row, names: Record<string, string>): string[] {
  const byGap = new Map<string, { gap: Gap; languages: string[] }>();
  for (const language of LANGUAGES) {
    const gap = stated(row, language);
    if (gap?.state === undefined) continue;
    const key = JSON.stringify([gap.state, gap.why, gap.instead]);
    const same = byGap.get(key) ?? { gap, languages: [] };
    same.languages.push(names[language] ?? language);
    byGap.set(key, same);
  }
  return [...byGap.values()].map(({ gap, languages }) =>
    `${WORDS[gap.state!]} in ${joinNames(languages)}: ${cell(gap.why ?? "")}${gap.instead === undefined ? "" : ` ${cell(gap.instead)}`}`);
}

const anchor = (id: string): string => `<a id="${id}"></a>`;

/** Every feature with its answer in every language, and below each table the reason for every gap. */
export function renderDifferences({ list, rows, names }: PageInput): string {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const own = list.rows.filter((r) => r.pack === undefined);
  const others = own.filter((r) => r.section === undefined);
  const groups = [
    ...list.sections.map(({ id, title }) => ({ title, held: own.filter((r) => r.section === id) })),
    ...OTHER_GROUPS.map(({ title, holds }, i) => ({
      title, held: others.filter((r) => holds(r) && !OTHER_GROUPS.slice(0, i).some((g) => g.holds(r))),
    })),
  ].filter((g) => g.held.length > 0);

  const out: string[] = [];
  for (const { title, held } of groups) {
    const why = new Map(held.map((r) => [r.id, reasons(byId.get(r.id)!, names)]));
    out.push(`### ${title}`, "", ...table("Feature", names, held.map((r) => {
      const name = cell(r.capability);
      return [why.get(r.id)!.length > 0 ? `[${name}](#${r.id})` : `${anchor(r.id)}${name}`, ...LANGUAGES.map((l) => answer(r, byId.get(r.id)!, l))];
    })), "");
    for (const r of held) {
      const texts = why.get(r.id)!;
      if (texts.length === 0) continue;
      out.push(`- ${anchor(r.id)}**${cell(r.capability)}**`, ...texts.map((t) => `  - ${t}`));
    }
    if (out.at(-1) !== "") out.push("");
  }
  const packs = list.rows.filter((r) => r.pack !== undefined);
  if (packs.length > 0) {
    out.push("### Packs", "", "A pack is no language's own. The Node `meta` runs it for an app in any of the six languages.", "",
      ...packs.map((r) => `- ${anchor(r.id)}${cell(r.capability)}`), "");
  }
  return out.join("\n");
}

/** The README's short table. */
export function renderReadmeTable({ list, rows, names }: PageInput, ids: readonly string[] = README_ROWS): string {
  return table("Feature", names, ids.map((id) => {
    const listed = list.rows.find((r) => r.id === id);
    const row = rows.find((r) => r.id === id);
    if (listed === undefined || row === undefined) throw new Error(`The README's table names the feature ${id}, which is not in the list`);
    return [`[${cell(listed.capability)}](${DIFFERENCES_PAGE}#${id})`, ...LANGUAGES.map((l) => answer(listed, row, l))];
  })).join("\n");
}

/** Whether a feature's row says that `language` passes `sharedCase`. */
function passes(row: Row, language: string, sharedCase: string): boolean {
  const gap = stated(row, language);
  return gap?.state === undefined || (gap.state === "partly" && gap.without?.includes(sharedCase) !== true);
}

/** How many cases of each shared test folder each language passes for a feature it has. */
export function renderCorpora({ rows, names }: PageInput): string {
  const folders = new Map<string, Map<string, Row[]>>();
  for (const row of rows) {
    for (const c of row.cases) {
      if (c.startsWith("own/")) continue;
      const folder = c.split(/[/#]/)[0]!;
      const cases = folders.get(folder) ?? new Map<string, Row[]>();
      folders.set(folder, cases.set(c, [...(cases.get(c) ?? []), row]));
    }
  }
  return table("Shared tests", names, [...folders].sort(([a], [b]) => a.localeCompare(b, "en")).map(([folder, cases]) => [
    `\`${folder}/\``,
    ...LANGUAGES.map((l) => {
      const passed = [...cases].filter(([c, named]) => named.some((r) => passes(r, l, c))).length;
      return passed === cases.size ? `all ${passed}` : passed === 0 ? "none" : `${passed} of ${cases.size}`;
    }),
  ])).join("\n");
}

/** Every page that holds a generated table, as it must read: path and text. */
export function buildPages(repoRoot: string, input: PageInput): Array<[string, string]> {
  const page = (path: string, name: string, body: string): [string, string] =>
    [path, fillBlocks(readFileSync(join(repoRoot, path), "utf8"), { [name]: { source: CAPABILITIES_FILE, body } })];
  return [
    page(DIFFERENCES_PAGE, "language-differences", renderDifferences(input)),
    page(README, "capability-matrix", renderReadmeTable(input)),
    page(CONFORMANCE, "corpus-languages", renderCorpora(input)),
  ];
}
