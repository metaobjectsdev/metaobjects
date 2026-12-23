// Where `meta verify --templates` and `meta prompt-snapshot` resolve a template ref
// (`@textRef`, an email part ref) from.
//
// Three sources, first one wins:
//   1. `--prompts <dir>` on this invocation, resolved against the project root;
//   2. `templates` in metaobjects.config.ts, resolved against the directory that
//      file sits in — the same key, with the same meaning, that the Python port reads
//      from `metaobjects.config.yaml`;
//   3. `prompts/` under the project root.
//
// Before the second source existed this CLI always looked in `prompts/`, so a
// project whose bodies live elsewhere had a drift gate that reported every ref
// unresolved while Python's `verify` over the same project passed.

import { isAbsolute, join, resolve } from "node:path";

/** The directory name used when neither a flag nor the config names one. */
export const DEFAULT_PROMPTS_DIR = "prompts";

/** Which of the three sources decided the directory. */
export type PromptsDirSource = "flag" | "config" | "default";

export interface ResolvedPromptsDir {
  /** Absolute directory template refs resolve under. */
  dir: string;
  source: PromptsDirSource;
}

/**
 * Resolve the template directory for this run.
 *
 * `projectRoot` is the directory `.metaobjects/config.json` decided the metadata
 * belongs to; `genConfigDir` is where `metaobjects.config.ts` sits. They are the same
 * directory in every `meta init` project and differ only in a monorepo whose
 * collection is declared above the TypeScript package.
 */
export function resolvePromptsDir(
  projectRoot: string,
  genConfigDir: string,
  flag: string | undefined,
  configured: string | undefined,
): ResolvedPromptsDir {
  if (flag !== undefined) return { dir: resolve(projectRoot, flag), source: "flag" };
  if (configured !== undefined && configured !== "") {
    return { dir: isAbsolute(configured) ? configured : resolve(genConfigDir, configured), source: "config" };
  }
  return { dir: join(projectRoot, DEFAULT_PROMPTS_DIR), source: "default" };
}

/** How the unresolved-ref advice tells the author where the directory came from. */
export function promptsDirOrigin(source: PromptsDirSource): string {
  switch (source) {
    case "flag":
      return "named by --prompts";
    case "config":
      return "from `templates` in metaobjects.config.ts";
    case "default":
      return "the default; set `templates` in metaobjects.config.ts or pass --prompts to look elsewhere";
  }
}
