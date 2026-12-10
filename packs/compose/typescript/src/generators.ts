// The compose pack's generator: the Compose tree, written by `meta gen` from the model and the
// project's settings file. The settings are read once per run.
import { type GenContext, type Generator } from "@metaobjectsdev/codegen-ts";
import { DEFAULT_METAOBJECTS_DIR, SETTINGS_FILE, loadSettings, type Settings } from "@metaobjectsdev/sdk";
import { join } from "node:path";
import { composeTree, type ComposeFile } from "./compose.js";

/** The settings file, as a generator input path relative to the project root. */
export const SETTINGS_INPUT = `${DEFAULT_METAOBJECTS_DIR}/${SETTINGS_FILE}`;

export interface ComposeGeneratorOptions {
  /** The directory the tree is written under, relative to the output directory. Default: none. */
  readonly dir?: string;
}

const treeByRun = new WeakMap<object, Promise<ComposeFile[]>>();

async function load(ctx: GenContext): Promise<Settings | undefined> {
  const projectRoot = ctx.inputRoot ?? ctx.projectRoot;
  return projectRoot === undefined ? undefined : loadSettings(join(projectRoot, DEFAULT_METAOBJECTS_DIR));
}

function treeOf(ctx: GenContext): Promise<ComposeFile[]> {
  let tree = treeByRun.get(ctx.entities);
  if (tree === undefined) {
    tree = load(ctx).then((settings) => (settings === undefined ? [] : composeTree(ctx.loadedRoot, settings)));
    treeByRun.set(ctx.entities, tree);
  }
  return tree;
}

/**
 * The Compose tree: a project per environment, system and target whose platform's `emitter` is
 * `compose` (`deploy/<platform>/<environment>/<system>/<target>/`), and `unexpressed.md` per
 * platform. Writes nothing when the project has no settings file or no such target.
 */
export function composeFiles(options: ComposeGeneratorOptions = {}): Generator {
  const dir = options.dir === undefined || options.dir === "" ? "" : `${options.dir.replace(/\/+$/, "")}/`;
  return {
    name: "compose",
    inputs: [SETTINGS_INPUT],
    async generate(ctx) {
      return (await treeOf(ctx)).map((f) => ({ path: `${dir}${f.path}`, content: f.content }));
    },
  };
}
