// Loads the Quillhaven estate (packs/delivery/fixtures/quillhaven/) as one model: the systems
// half's repository files (fixtures/systems-conformance/quillhaven/repos/, each package once)
// and the estate repository's four files, with the delivery pack and the packs it requires.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders, type MetaRoot } from "@metaobjectsdev/metadata";
import { provider as systemsProvider } from "@metaobjectsdev/pack-systems";
import { provider as deliveryProvider } from "../src/index.js";

export const ESTATE_CORPUS = resolve(import.meta.dir, "../../fixtures/quillhaven");
export const ESTATE_DIR = join(ESTATE_CORPUS, "estate");
export const SYSTEMS_REPOS = resolve(import.meta.dir, "../../../../fixtures/systems-conformance/quillhaven/repos");

/** One metadata file: where it came from, and its text. */
export interface EstateFile {
  readonly id: string;
  readonly yaml: string;
}

/** The systems half's files, in repository then file-name order, then the estate's. */
export function estateFiles(): EstateFile[] {
  const files: EstateFile[] = [];
  for (const repo of readdirSync(SYSTEMS_REPOS).sort()) {
    const dir = join(SYSTEMS_REPOS, repo, "metaobjects");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".yaml")).sort()) {
      files.push({ id: `${repo}/${f}`, yaml: readFileSync(join(dir, f), "utf8") });
    }
  }
  for (const f of readdirSync(ESTATE_DIR).filter((n) => n.endsWith(".yaml")).sort()) {
    files.push({ id: `estate/${f}`, yaml: readFileSync(join(ESTATE_DIR, f), "utf8") });
  }
  return files;
}

/** The load's outcome: the root, or the codes of the errors that stopped it. */
export async function loadEstate(files: readonly EstateFile[]): Promise<{ root?: MetaRoot; errors: { code: string; message: string }[] }> {
  const registry = composeRegistry([...coreProviders, systemsProvider, deliveryProvider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load(
    files.map((f) => new InMemoryStringSource(f.yaml, { id: f.id, format: "yaml" })),
  );
  const errors = res.errors.map((e) => ({ code: String((e as { code?: unknown }).code ?? ""), message: e.message }));
  return errors.length > 0 ? { errors } : { root: res.root, errors };
}
