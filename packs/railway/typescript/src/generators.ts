// The railway pack's generator: the files that deploy to Railway, written by `meta gen` from the
// model and the project's settings file.
import { modelHashTree, type GenContext, type Generator } from "@metaobjectsdev/codegen-ts";
import { projectDirFrom } from "@metaobjectsdev/pack-delivery";
import { DEFAULT_METAOBJECTS_DIR, loadSettings, type Settings } from "@metaobjectsdev/sdk";
import { join } from "node:path";
import { RAILWAY_SETTINGS_KEYS, SETTINGS_INPUT } from "./constants.js";
import { railwayTree } from "./files.js";

export interface RailwayGeneratorOptions {
  /** The directory `deploy/` is written under, relative to the output directory. Default: none. The skills stay in `.claude/skills/` of the output directory. */
  readonly dir?: string;
  /** The named output target the files are written under. Default: the top-level `outDir`. */
  readonly target?: string;
}

async function load(ctx: GenContext): Promise<Settings | undefined> {
  const projectRoot = ctx.inputRoot ?? ctx.projectRoot;
  return projectRoot === undefined ? undefined : loadSettings(join(projectRoot, DEFAULT_METAOBJECTS_DIR));
}

/**
 * The Railway files: per project of a target whose platform's `emitter` is `railway-ts`,
 * `deploy/<platform>/<project>/` with `.railway/railway.ts` and its scripts, and a deploy skill;
 * per platform, `unexpressed.md`. Writes nothing when the project has no settings file or no such
 * target.
 */
export function railwayFiles(options: RailwayGeneratorOptions = {}): Generator {
  const dir = options.dir === undefined || options.dir === "" ? "" : `${options.dir.replace(/\/+$/, "")}/`;
  return {
    name: "railway",
    ...(options.target !== undefined ? { target: options.target } : {}),
    inputs: [SETTINGS_INPUT],
    settingsKeys: RAILWAY_SETTINGS_KEYS,
    async generate(ctx) {
      const settings = await load(ctx);
      return settings === undefined ? [] : railwayTree(ctx.loadedRoot, settings, modelHashTree(ctx.loadedRoot).model, dir, projectDirFrom(ctx)).map((f) => ({ ...f }));
    },
  };
}
