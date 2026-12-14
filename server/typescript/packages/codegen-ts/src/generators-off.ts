// `generatorsOff` — turn a whole generator CATEGORY off, and back on, without losing its wiring.
//
// A category is one generator stable name (`queries`, `form`, `grid`, `hooks`, `names`, ...): the
// kind of file `meta gen --list` names, one file per entity or package. Turning a category off is a
// config line, not an edit to the `generators` array: the entry and its options stay where they
// are, so turning it back on is deleting that line again. Off means the run treats the entry as if
// it were not declared: nothing is written for it, and a full `meta gen` sweeps the files it wrote
// before exactly as it sweeps the output of a generator taken out of the list (unedited files are
// removed, an edited one is kept and named). On brings every file back on the next `meta gen`.
//
// Narrowing inside a category (a generator's `filter` option, or `meta gen <Entity>`) is still
// there for whoever wants it; nothing here or in `meta verify` asks for it.

import type { GeneratorRegistryEntry } from "./generator-registry.js";
import type { GeneratorSpec } from "./metaobjects-config.js";
import { stableNameIndex } from "./catalog-gates.js";

/** The stable name of one config entry: the string itself, or what the catalog calls its implementation name. */
function specStableName(spec: GeneratorSpec, index: ReadonlyMap<string, string>): string {
  if (typeof spec === "string") return spec;
  return index.get(spec.name) ?? spec.name;
}

/** What {@link partitionGeneratorsOff} decided. */
export interface GeneratorsOffPartition {
  /** The entries that run: every declared entry whose category is not off, in declared order. */
  on: GeneratorSpec[];
  /** The stable names that are off and declared, in `generatorsOff` order, without repeats. */
  off: string[];
  /** Names in `generatorsOff` that no declared entry carries: they change nothing. */
  unmatched: string[];
}

/**
 * Split a config's `generators` by its `generatorsOff`. A generator of the project's own (no
 * catalog entry) is matched by its implementation name, so it can be turned off the same way.
 */
export function partitionGeneratorsOff(
  generators: readonly GeneratorSpec[],
  generatorsOff: readonly string[] | undefined,
  catalog: Record<string, GeneratorRegistryEntry>,
): GeneratorsOffPartition {
  if (generatorsOff === undefined || generatorsOff.length === 0) {
    return { on: [...generators], off: [], unmatched: [] };
  }
  const index = stableNameIndex(catalog);
  const names = generators.map((g) => specStableName(g, index));
  const wanted = new Set(generatorsOff);
  const declared = new Set(names);
  const seen = new Set<string>();
  const off: string[] = [];
  const unmatched: string[] = [];
  for (const name of generatorsOff) {
    if (seen.has(name)) continue;
    seen.add(name);
    (declared.has(name) ? off : unmatched).push(name);
  }
  return { on: generators.filter((_, i) => !wanted.has(names[i]!)), off, unmatched };
}

/** The run's note for the categories that are off: what it means, and how to turn one back on. */
export function generatorsOffNote(off: readonly string[]): string {
  return (
    `generatorsOff: ${off.join(", ")} ${off.length === 1 ? "is" : "are"} off, so nothing is written for ` +
    `${off.length === 1 ? "it" : "them"}; a full meta gen removes the files ${off.length === 1 ? "it" : "they"} ` +
    `wrote before (an edited one is kept and named). Remove a name from generatorsOff in ` +
    `metaobjects.config.ts to turn it back on: the next meta gen writes every file again.`
  );
}

/** The run's warning for `generatorsOff` names that match no declared generator. */
export function generatorsOffUnmatchedWarning(unmatched: readonly string[]): string {
  return (
    `generatorsOff names ${unmatched.map((n) => `"${n}"`).join(", ")}, which no entry in \`generators\` ` +
    `carries, so ${unmatched.length === 1 ? "it changes" : "they change"} nothing. Use the stable names ` +
    `\`meta gen --list\` prints (queries, form, grid, hooks, names, ...), or remove the line.`
  );
}
