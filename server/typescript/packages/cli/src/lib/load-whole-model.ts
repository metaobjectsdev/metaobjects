import { FileSource } from "@metaobjectsdev/metadata/core";
import {
  composeRegistry, MetaDataLoader, type MetaDataTypeProvider, type MetaRoot, type TypeRegistry,
} from "@metaobjectsdev/metadata";
import { resolveCollection, type Collection } from "@metaobjectsdev/sdk";
import { collectionLoadOptions } from "./collection-load-options.js";
import { describeError } from "./error-text.js";
import { loadProjectProviders } from "./load-metaobjects-config.js";
import { log } from "./log.js";

/** A project's whole model, loaded without an error, and what it was loaded with. */
export interface WholeModel {
  collection: Collection;
  registry: TypeRegistry;
  root: MetaRoot;
}

export interface LoadWholeModelOptions {
  /** The providers composed before the project's own. One the project lists too is composed once. */
  base: readonly MetaDataTypeProvider[];
  /** Refuse an attribute no provider declares, as a strict reader of the written file will. */
  strict?: boolean;
}

/**
 * Load everything a project's collection holds, for a command that writes the model out
 * (`meta export`, `meta metadata-snapshot`). Prints each warning and each error; returns
 * undefined when there was an error, so a model with errors is never written.
 */
export async function loadWholeModel(cwd: string, opts: LoadWholeModelOptions): Promise<WholeModel | undefined> {
  let collection: Collection;
  let providers: readonly MetaDataTypeProvider[];
  try {
    collection = await resolveCollection(cwd);
    // A config that exists but fails to load is reported as itself, not as an
    // unknown-subtype error.
    providers = await loadProjectProviders(cwd, collection.configDir);
  } catch (err) {
    log.error(describeError(err));
    return undefined;
  }
  const registry = composeRegistry([
    ...opts.base,
    ...providers.filter((p) => !opts.base.some((b) => b.id === p.id)),
  ]);

  // Everything the collection contributes to a load comes from `collectionLoadOptions`,
  // the helper every other command uses: `export` loaded `files` alone, so the libraries
  // a project opts into never loaded here and every reference into one failed to resolve.
  const load = collectionLoadOptions(collection);
  const libSources = load.libraries.length > 0
    ? (await import("@metaobjectsdev/metadata/library")).librarySources([...load.libraries])
    : [];
  const { root, errors, warnings } = await new MetaDataLoader({ registry, strict: opts.strict === true }).load([
    ...libSources,
    ...load.files.map((f) => {
      const id = load.fileIds.get(f);
      return id === undefined ? new FileSource(f) : new FileSource(f, { id });
    }),
  ]);

  for (const w of warnings) log.warn(w.message);
  if (errors.length > 0) {
    for (const err of errors) log.error(err.message);
    return undefined;
  }
  return { collection, registry, root };
}
