// Loads the Cloudflare pack's own small estates (packs/cloudflare/fixtures/<estate>/) and their settings.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders, type MetaRoot } from "@metaobjectsdev/metadata";
import { provider as deliveryProvider } from "@metaobjectsdev/pack-delivery";
import { loadSettingsFile, type Settings } from "@metaobjectsdev/sdk";
import { provider as cloudflareProvider } from "../src/index.js";

export const ESTATES = ["gatehouse", "quizbowl", "waypost"] as const;
export type Estate = (typeof ESTATES)[number];

const dir = (estate: Estate): string => resolve(import.meta.dir, "../../fixtures", estate);

export const yamlOf = (estate: Estate): string => readFileSync(join(dir(estate), `meta.${estate}.yaml`), "utf8");

/** The estate's settings: for Cloudflare, or for another platform (`settings.<platform>.json`) where the estate has them. */
export function settingsOf(estate: Estate, platform = ""): string {
  const file = join(dir(estate), platform === "" ? "settings.json" : `settings.${platform}.json`);
  if (!existsSync(file)) throw new Error(`${estate} has no ${file}`);
  return readFileSync(file, "utf8");
}

export async function load(estate: Estate, yaml: string = yamlOf(estate)): Promise<MetaRoot> {
  const registry = composeRegistry([...coreProviders, deliveryProvider, cloudflareProvider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(yaml, { id: `meta.${estate}.yaml`, format: "yaml" })]);
  if (res.errors.length > 0) throw new Error(`${estate} does not load:\n${res.errors.map((e) => e.message).join("\n")}`);
  return res.root;
}

export async function settingsFrom(json: string): Promise<Settings> {
  const d = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-cloudflare-settings-"));
  try {
    writeFileSync(join(d, "settings.json"), json);
    return await loadSettingsFile(join(d, "settings.json"));
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}
