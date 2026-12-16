// Runs the Cloudflare generator the way `meta gen` does (a dry run through runGen) against a
// throwaway project holding a settings file, and returns every rendered file by its path.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import type { MetaRoot } from "@metaobjectsdev/metadata";
import { DEFAULT_METAOBJECTS_DIR, SETTINGS_FILE } from "@metaobjectsdev/sdk";
import { cloudflareFiles, type CloudflareGeneratorOptions } from "../src/index.js";

export async function render(metadata: MetaRoot, settingsJson: string | undefined, options?: CloudflareGeneratorOptions): Promise<Map<string, string>> {
  const project = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-cloudflare-"));
  try {
    if (settingsJson !== undefined) {
      mkdirSync(join(project, DEFAULT_METAOBJECTS_DIR), { recursive: true });
      writeFileSync(join(project, DEFAULT_METAOBJECTS_DIR, SETTINGS_FILE), settingsJson);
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
        generators: [cloudflareFiles(options)],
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
