// Loads the compose pack's own small estate (packs/compose/fixtures/harbour/) and its settings,
// with or without its throwaway test environment (meta.trial.yaml).
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders, type MetaRoot } from "@metaobjectsdev/metadata";
import { provider as deliveryProvider } from "@metaobjectsdev/pack-delivery";
import { loadSettingsFile, type Settings } from "@metaobjectsdev/sdk";
import { composeTree as tree, provider as composeProvider, type ComposeFile } from "../src/index.js";

/** The tree with a model hash of the tests' own: the generator passes the generator fingerprint's. */
export const composeTree = (root: MetaRoot, settings: Settings): ComposeFile[] => tree(root, settings, "ab".repeat(32));

export const HARBOUR = resolve(import.meta.dir, "../../fixtures/harbour");
/** The estate whose apps declare processes. */
export const PILOT = resolve(import.meta.dir, "../../fixtures/pilot");

export async function harbour(yaml: string = readFileSync(join(HARBOUR, "meta.harbour.yaml"), "utf8"), trial?: string): Promise<MetaRoot> {
  const registry = composeRegistry([...coreProviders, deliveryProvider, composeProvider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([
    new InMemoryStringSource(yaml, { id: "meta.harbour.yaml", format: "yaml" }),
    ...(trial === undefined ? [] : [new InMemoryStringSource(trial, { id: "meta.trial.yaml", format: "yaml" })]),
  ]);
  if (res.errors.length > 0) throw new Error(`harbour does not load:\n${res.errors.map((e) => e.message).join("\n")}`);
  return res.root;
}

/** The estate with its throwaway test environment added by a second file. */
export function harbourTrial(trial: string = readFileSync(join(HARBOUR, "meta.trial.yaml"), "utf8")): Promise<MetaRoot> {
  return harbour(undefined, trial);
}

export function pilot(yaml: string = readFileSync(join(PILOT, "meta.pilot.yaml"), "utf8")): Promise<MetaRoot> {
  return harbour(yaml);
}

export function harbourSettings(): Promise<Settings> {
  return loadSettingsFile(join(HARBOUR, "settings.json"));
}
