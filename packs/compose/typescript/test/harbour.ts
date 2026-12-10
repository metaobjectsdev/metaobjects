// Loads the compose pack's own small estate (packs/compose/fixtures/harbour/) and its settings.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders, type MetaRoot } from "@metaobjectsdev/metadata";
import { provider as deliveryProvider } from "@metaobjectsdev/pack-delivery";
import { loadSettingsFile, type Settings } from "@metaobjectsdev/sdk";
import { provider as composeProvider } from "../src/index.js";

export const HARBOUR = resolve(import.meta.dir, "../../fixtures/harbour");

export async function harbour(yaml: string = readFileSync(join(HARBOUR, "meta.harbour.yaml"), "utf8")): Promise<MetaRoot> {
  const registry = composeRegistry([...coreProviders, deliveryProvider, composeProvider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(yaml, { id: "meta.harbour.yaml", format: "yaml" })]);
  if (res.errors.length > 0) throw new Error(`harbour does not load:\n${res.errors.map((e) => e.message).join("\n")}`);
  return res.root;
}

export function harbourSettings(): Promise<Settings> {
  return loadSettingsFile(join(HARBOUR, "settings.json"));
}
