// The systemd pack's generator: the host tree, written by `meta gen` from the model and the
// project's settings file. The settings are read once per run.
import { type GenContext, type Generator } from "@metaobjectsdev/codegen-ts";
import { DEFAULT_METAOBJECTS_DIR, loadSettings, type Settings } from "@metaobjectsdev/sdk";
import { join } from "node:path";
import { systemdTree, type HostFile } from "./systemd.js";
import { SETTINGS_INPUT } from "./constants.js";

export interface SystemdGeneratorOptions {
  /** The directory the tree is written under, relative to the output directory. Default: none. */
  readonly dir?: string;
}

const treeByRun = new WeakMap<object, Promise<HostFile[]>>();

async function load(ctx: GenContext): Promise<Settings | undefined> {
  const projectRoot = ctx.inputRoot ?? ctx.projectRoot;
  return projectRoot === undefined ? undefined : loadSettings(join(projectRoot, DEFAULT_METAOBJECTS_DIR));
}

function treeOf(ctx: GenContext): Promise<HostFile[]> {
  let tree = treeByRun.get(ctx.entities);
  if (tree === undefined) {
    tree = load(ctx).then((settings) => (settings === undefined ? [] : systemdTree(ctx.loadedRoot, settings)));
    treeByRun.set(ctx.entities, tree);
  }
  return tree;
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
    async generate(ctx) {
      return (await treeOf(ctx)).map((f) => ({ path: `${dir}${f.path}`, content: f.content }));
    },
  };
}
