// The terraform-aws pack's generator: the Terraform stacks, written by `meta gen` from the model
// and the project's settings file.
import type { GenContext, Generator } from "@metaobjectsdev/codegen-ts";
import { DEFAULT_METAOBJECTS_DIR, loadSettings, type Settings } from "@metaobjectsdev/sdk";
import { join } from "node:path";
import { SETTINGS_INPUT, TERRAFORM_AWS_SETTINGS_KEYS } from "./constants.js";
import { terraformAwsTree } from "./files.js";

export interface TerraformAwsGeneratorOptions {
  /** The directory `deploy/` is written under, relative to the output directory. Default: none. */
  readonly dir?: string;
  /** The named output target the files are written under. Default: the top-level `outDir`. */
  readonly target?: string;
}

async function load(ctx: GenContext): Promise<Settings | undefined> {
  const projectRoot = ctx.inputRoot ?? ctx.projectRoot;
  return projectRoot === undefined ? undefined : loadSettings(join(projectRoot, DEFAULT_METAOBJECTS_DIR));
}

/**
 * The Terraform files: per environment, target and system on a platform whose `emitter` is
 * `terraform`, the stack `deploy/<platform>/<environment>/<target>/<system>/shared/`; per platform,
 * `unexpressed.md`. Writes nothing when the project has no settings file or no such target.
 */
export function terraformAwsFiles(options: TerraformAwsGeneratorOptions = {}): Generator {
  const dir = options.dir === undefined || options.dir === "" ? "" : `${options.dir.replace(/\/+$/, "")}/`;
  return {
    name: "terraform-aws",
    ...(options.target !== undefined ? { target: options.target } : {}),
    inputs: [SETTINGS_INPUT],
    settingsKeys: TERRAFORM_AWS_SETTINGS_KEYS,
    async generate(ctx) {
      const settings = await load(ctx);
      return settings === undefined ? [] : terraformAwsTree(ctx.loadedRoot, settings, dir).map((f) => ({ ...f }));
    },
  };
}
