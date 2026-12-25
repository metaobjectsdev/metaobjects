// The reading process of manifest-provider.test.ts. It has the core providers, a registry
// manifest and a model, and never imports the project's own provider.
//
//   bun load-with-manifest.ts <manifest.json> <model.json>
//
// Prints { errors, warnings, canonical } as JSON.
import { readFileSync } from "node:fs";
import {
  InMemoryStringSource,
  MetaDataLoader,
  canonicalSerialize,
  composeRegistry,
  coreProviders,
  providerFromManifest,
  type RegistryManifest,
} from "../../src/index.js";

const [manifestPath, modelPath] = process.argv.slice(2) as [string, string];
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as RegistryManifest;
const registry = composeRegistry([...coreProviders, providerFromManifest(manifest)], { validate: true });
const { root, errors, warnings } = await new MetaDataLoader({ registry, strict: true }).load([
  new InMemoryStringSource(readFileSync(modelPath, "utf8"), { id: "model.json" }),
]);
console.log(JSON.stringify({ errors: errors.map((e) => e.message), warnings, canonical: canonicalSerialize(root) }));
