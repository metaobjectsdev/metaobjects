// The two example estates and their settings: the pack's own Ferrypoint, and the delivery pack's
// Quillhaven in its setup A, which runs on AWS.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders, type MetaRoot } from "@metaobjectsdev/metadata";
import { provider as deliveryProvider } from "@metaobjectsdev/pack-delivery";
import { estateFiles, loadEstate } from "../../../delivery/typescript/test/estate.js";
import { provider as terraformAwsProvider } from "../src/index.js";

const FIXTURES = resolve(import.meta.dir, "../../fixtures");
export const FERRYPOINT_YAML = readFileSync(join(FIXTURES, "ferrypoint/meta.ferrypoint.yaml"), "utf8");
export const FERRYPOINT_SETTINGS = join(FIXTURES, "ferrypoint/settings.json");
export const QUILLHAVEN_SETTINGS = join(FIXTURES, "quillhaven/settings.json");

export async function ferrypoint(yaml: string = FERRYPOINT_YAML): Promise<MetaRoot> {
  const registry = composeRegistry([...coreProviders, deliveryProvider, terraformAwsProvider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(yaml, { id: "meta.ferrypoint.yaml", format: "yaml" })]);
  if (res.errors.length > 0) throw new Error(`Ferrypoint does not load:\n${res.errors.map((e) => e.message).join("\n")}`);
  return res.root;
}

export async function quillhaven(): Promise<MetaRoot> {
  const { root, errors } = await loadEstate(estateFiles());
  if (root === undefined) throw new Error(`Quillhaven does not load:\n${errors.map((e) => e.message).join("\n")}`);
  return root;
}
