// The systemd pack's generator: the host tree, written by `meta gen` from the model and the
// project's settings file. The settings are read once per run.
import { modelHashTree, type GenContext, type Generator } from "@metaobjectsdev/codegen-ts";
import { projectDirFrom } from "@metaobjectsdev/pack-delivery";
import { DEFAULT_METAOBJECTS_DIR, loadSettings, type Settings } from "@metaobjectsdev/sdk";
import { join } from "node:path";
import { systemdTree } from "./systemd.js";
import { SETTINGS_INPUT, SYSTEMD_SETTINGS_KEYS, type SystemdWriteMode } from "./constants.js";

export interface SystemdGeneratorOptions {
  /** The directory the tree is written under, relative to the output directory. Default: none. */
  readonly dir?: string;
  /** `tree` (the default) writes everything. `units` writes only each app's .service (and .timer where a timer starts it), and `job-units` only a scheduled job's, for a project that deploys itself. */
  readonly write?: SystemdWriteMode;
}

async function load(ctx: GenContext): Promise<Settings | undefined> {
  const projectRoot = ctx.inputRoot ?? ctx.projectRoot;
  return projectRoot === undefined ? undefined : loadSettings(join(projectRoot, DEFAULT_METAOBJECTS_DIR));
}

/**
 * The host tree: per environment, system and target whose platform's `emitter` is `systemd`, a
 * directory per app (`deploy/<platform>/<environment>/<system>/<target>/<app>/`) with its units and
 * deploy script, and `unexpressed.md` per platform. Writes nothing when the project has no
 * settings file or no such target.
 */
export function systemdFiles(options: SystemdGeneratorOptions = {}): Generator {
  const dir = options.dir === undefined || options.dir === "" ? "" : `${options.dir.replace(/\/+$/, "")}/`;
  return {
    name: "systemd",
    inputs: [SETTINGS_INPUT],
    settingsKeys: SYSTEMD_SETTINGS_KEYS,
    async generate(ctx) {
      const settings = await load(ctx);
      if (settings === undefined) return [];
      return systemdTree(
        ctx.loadedRoot,
        settings,
        modelHashTree(ctx.loadedRoot).model,
        projectDirFrom(ctx, dir),
        options.write === undefined ? {} : { write: options.write },
      ).map((f) => ({ path: `${dir}${f.path}`, content: f.content }));
    },
  };
}
