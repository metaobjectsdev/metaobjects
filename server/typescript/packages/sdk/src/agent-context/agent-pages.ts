// The always-on file's pointer at the pages `meta gen` writes for a coding agent.
//
// The pointer is there only when the pages are: a project that wires no agent-pages generator
// is never told to read a file that does not exist. What is wired is read off the committed
// `.metaobjects/.gen-state/.hashes/` (one file per package, keyed by the project-relative path
// of every file a run wrote), which every port's `gen` writes, so the check needs no config
// evaluation and reads the same in every port. Python's init renders the same section from the
// same template (`agent_context/agent_pages.py`); fixtures/agent-pages-pointer/ pins both.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The template of the section, under the content tree's `templates/`. */
export const AGENT_PAGES_TEMPLATE = "agent-pages.md.mustache";

/** The heading the section is inserted above: the always-on file's rules. */
export const AGENT_PAGES_ANCHOR = "\n## Rules\n";

/** Each agent page, by the path it ends with, and when to read it. In the order they are listed. */
export const AGENT_PAGES: readonly { readonly suffix: string; readonly when: string }[] = [
  { suffix: "agent/schema.md", when: "before you touch persistence: tables, columns, keys and views" },
  { suffix: "agent/ui.md", when: "before you touch a form or a grid" },
  { suffix: "agent/requirements.md", when: "before you add or change a capability" },
  { suffix: "AGENT-API.md", when: "before you call or change the generated API" },
  { suffix: "requirements.toon", when: "the requirement ledger, in the form a tool reads" },
];

const HASHES_DIR = join(".metaobjects", ".gen-state", ".hashes");

function pageIndex(path: string): number {
  return AGENT_PAGES.findIndex((p) => path === p.suffix || path.endsWith(`/${p.suffix}`));
}

/** The agent pages the project's last `gen` wrote, as project-relative paths, in page order
 *  and then by path. Empty when nothing records one. */
export function wiredAgentPages(cwd: string): string[] {
  const dir = join(cwd, HASHES_DIR);
  if (!existsSync(dir)) return [];
  const found = new Set<string>();
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(join(dir, name), "utf8"));
    } catch {
      continue; // an unreadable hashes file is `gen`'s to report, not this pointer's
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    for (const path of Object.keys(parsed)) if (pageIndex(path) >= 0) found.add(path);
  }
  return [...found].sort((a, b) => pageIndex(a) - pageIndex(b) || (a < b ? -1 : a > b ? 1 : 0));
}

/** The section for `pages`, from `template`; "" when there are none. */
export function renderAgentPagesSection(template: string, pages: readonly string[]): string {
  if (pages.length === 0) return "";
  const list = pages.map((p) => `- \`${p}\`: ${AGENT_PAGES[pageIndex(p)]!.when}.`).join("\n");
  return template.replace("{{pageList}}", list);
}

/** `alwaysOn` with `section` inserted above its rules. Throws when the anchor is missing. */
export function withAgentPagesSection(alwaysOn: string, section: string): string {
  if (section === "") return alwaysOn;
  const at = alwaysOn.indexOf(AGENT_PAGES_ANCHOR);
  if (at < 0) throw new Error(`agent-context: the always-on file has no "${AGENT_PAGES_ANCHOR.trim()}" heading to place the agent pages above`);
  return `${alwaysOn.slice(0, at + 1)}${section}${alwaysOn.slice(at + 1)}`;
}
