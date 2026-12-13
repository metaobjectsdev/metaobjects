// Loads the Railway pack's own small estate (packs/railway/fixtures/switchyard/) and its settings.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders, type MetaRoot } from "@metaobjectsdev/metadata";
import { provider as deliveryProvider } from "@metaobjectsdev/pack-delivery";
import { loadSettingsFile, type Settings } from "@metaobjectsdev/sdk";
import { provider as railwayProvider } from "../src/index.js";

const SWITCHYARD = resolve(import.meta.dir, "../../fixtures/switchyard");
export const YAML = readFileSync(join(SWITCHYARD, "meta.switchyard.yaml"), "utf8");
export const SETTINGS = readFileSync(join(SWITCHYARD, "settings.json"), "utf8");

export async function switchyard(yaml: string = YAML): Promise<MetaRoot> {
  const registry = composeRegistry([...coreProviders, deliveryProvider, railwayProvider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(yaml, { id: "meta.switchyard.yaml", format: "yaml" })]);
  if (res.errors.length > 0) throw new Error(`switchyard does not load:\n${res.errors.map((e) => e.message).join("\n")}`);
  return res.root;
}

export async function settingsFrom(json: string = SETTINGS): Promise<Settings> {
  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-railway-settings-"));
  try {
    writeFileSync(join(dir, "settings.json"), json);
    return await loadSettingsFile(join(dir, "settings.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
