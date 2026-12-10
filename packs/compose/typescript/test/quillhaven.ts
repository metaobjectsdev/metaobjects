// Loads the delivery pack's Quillhaven estate and one of its setups' settings.
import { join } from "node:path";
import type { MetaRoot } from "@metaobjectsdev/metadata";
import { loadSettingsFile, type Settings } from "@metaobjectsdev/sdk";
import { ESTATE_CORPUS, estateFiles, loadEstate } from "../../../delivery/typescript/test/estate.js";

export async function quillhaven(): Promise<MetaRoot> {
  const { root, errors } = await loadEstate(estateFiles());
  if (root === undefined) throw new Error(`Quillhaven does not load: ${errors.map((e) => e.code).join(", ")}`);
  return root;
}

export function setupSettings(setup: string): Promise<Settings> {
  return loadSettingsFile(join(ESTATE_CORPUS, "setups", setup, "settings.json"));
}
