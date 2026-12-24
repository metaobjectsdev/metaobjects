// The compose pack's generator: the Compose tree, written by `meta gen` from the model and the
// project's settings file. The settings are read once per run.
import { type GenContext, type Generator } from "@metaobjectsdev/codegen-ts";
import { projectDirFrom } from "@metaobjectsdev/pack-delivery";
import { DEFAULT_METAOBJECTS_DIR, loadSettings, type Settings } from "@metaobjectsdev/sdk";
import { join } from "node:path";
import { composeTree } from "./compose.js";
import { SETTINGS_INPUT } from "./constants.js";

export interface ComposeGeneratorOptions {
  /** The directory the tree is written under, relative to the output directory. Default: none. */
  readonly dir?: string;
}

async function load(ctx: GenContext): Promise<Settings | undefined> {
  const projectRoot = ctx.inputRoot ?? ctx.projectRoot;
  return projectRoot === undefined ? undefined : loadSettings(join(projectRoot, DEFAULT_METAOBJECTS_DIR));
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
      const settings = await load(ctx);
      if (settings === undefined) return [];
      return composeTree(ctx.loadedRoot, settings, projectDirFrom(ctx, dir)).map((f) => ({ path: `${dir}${f.path}`, content: f.content }));
    },
  };
}
