// Runs the generator the way `meta gen` does (a dry run through runGen) against a throwaway project
// whose settings file extends the given one, and returns every rendered file by its path.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import type { MetaRoot } from "@metaobjectsdev/metadata";
import { DEFAULT_METAOBJECTS_DIR, SETTINGS_FILE } from "@metaobjectsdev/sdk";
import { terraformAwsFiles, type TerraformAwsGeneratorOptions } from "../src/index.js";

export async function render(metadata: MetaRoot, settingsFile: string | undefined, options?: TerraformAwsGeneratorOptions, overlay: object = {}): Promise<Map<string, string>> {
  const project = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "pack-terraform-aws-"));
  try {
    if (settingsFile !== undefined) {
      mkdirSync(join(project, DEFAULT_METAOBJECTS_DIR), { recursive: true });
      writeFileSync(join(project, DEFAULT_METAOBJECTS_DIR, SETTINGS_FILE), JSON.stringify({ extends: settingsFile, ...overlay }));
    }
    const target = options?.target;
    const out = join(project, target ?? "out");
    const res = await runGen({
      config: defineConfig({
        outDir: join(project, "out"),
        ...(target !== undefined ? { targets: { [target]: { outDir: out } } } : {}),
        extStyle: "none",
        dbImport: "../db",
        dialect: "sqlite",
        generators: [terraformAwsFiles(options)],
      }),
      metadata,
      projectRoot: project,
      dryRun: true,
    });
    const files = new Map<string, string>();
    for (const [abs, content] of res.rendered ?? []) files.set(abs.slice(out.length + 1), content);
    return files;
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}
