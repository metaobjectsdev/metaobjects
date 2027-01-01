/**
 * The secret stores the project's settings declare (`secrets.stores` in
 * `.metaobjects/settings.json`, ADR-0070 call 13), as the config pack's generators read them.
 *
 * Which store holds a project's secrets is a setting, not a model node: one model's secrets may
 * live in one store in one estate and in four in another. A store is `{ "product": ..., ...}`;
 * its other keys are the product's own names for the place (for Infisical, `project` and `env`).
 * Those are values in the external system, not links to the model: an Infisical store's `env` is
 * Infisical's environment slug, and nothing here claims it names a model environment.
 */
import { join } from "node:path";
import { DEFAULT_METAOBJECTS_DIR, SETTINGS_FILE, loadSettings, resolveDefaultStore, type Settings } from "@metaobjectsdev/sdk";
import { DEFAULT_INFISICAL_URL, STORE_KEY_ENV, STORE_KEY_PROJECT, STORE_KEY_URL, STORE_PRODUCT_INFISICAL } from "./constants.js";
import { ConfigModelError } from "./settings.js";

/** The settings file, relative to the project root: a generator that reads it declares it as an input. */
export const SETTINGS_INPUT = `${DEFAULT_METAOBJECTS_DIR}/${SETTINGS_FILE}`;

/** One declared store: its name in `secrets.stores`, its product, and the rest of its keys as written. */
export interface SecretStore {
  readonly name: string;
  readonly product: string;
  readonly values: Readonly<Record<string, string>>;
}

/** An Infisical store, as `.keys-axi.toml` needs it. */
export interface InfisicalStore {
  readonly name: string;
  /** The Infisical project slug or id. */
  readonly project: string;
  /** The Infisical environment slug: the store's `env`, else the store's name. */
  readonly env: string;
}

export interface Stores {
  /** Every declared store, in the merged settings' order. */
  readonly all: readonly SecretStore[];
  /** The stores whose product is `infisical`. */
  readonly infisical: readonly InfisicalStore[];
  /** `secrets.default`, when the settings name one. */
  readonly default?: SecretStore;
}

/** The project's settings, or undefined when it has no settings file (or the run names no project root). */
export async function loadProjectSettings(projectRoot: string | undefined): Promise<Settings | undefined> {
  return projectRoot === undefined ? undefined : loadSettings(join(projectRoot, DEFAULT_METAOBJECTS_DIR));
}

const NO_STORES: Stores = { all: [], infisical: [] };

/** Where an Infisical store keeps its keys: its project, undefined when the store names none, and its environment slug. */
export function infisicalPlace(store: SecretStore): { project: string | undefined; env: string } {
  return { project: store.values[STORE_KEY_PROJECT], env: store.values[STORE_KEY_ENV] ?? store.name };
}

/** The stores `settings` declare. Throws a {@link ConfigModelError} listing every problem. */
export function readStores(settings: Settings | undefined): Stores {
  const secrets = settings?.data.secrets;
  if (secrets === undefined) return NO_STORES;
  const all: SecretStore[] = Object.entries(secrets.stores).map(([name, { product, ...values }]) => ({ name, product, values }));
  const problems: string[] = [];
  const infisical: InfisicalStore[] = [];
  const byPlace = new Map<string, string>();
  for (const s of all) {
    if (s.product !== STORE_PRODUCT_INFISICAL) continue;
    const { project, env } = infisicalPlace(s);
    if (project === undefined) problems.push(`secrets.stores.${s.name}: an ${STORE_PRODUCT_INFISICAL} store needs "${STORE_KEY_PROJECT}" (the Infisical project slug or id)`);
    // Two stores may share an environment's name in two projects. In one project they are one place, and each key would be in both.
    const place = JSON.stringify([s.values[STORE_KEY_URL] ?? DEFAULT_INFISICAL_URL, project, env]);
    const same = project === undefined ? undefined : byPlace.get(place);
    if (same !== undefined) problems.push(`secrets.stores.${s.name}: stores ${same} and ${s.name} are the same place, environment "${env}" of Infisical project "${project}", so every key could come from both: keep one of them`);
    else byPlace.set(place, s.name);
    infisical.push({ name: s.name, project: project ?? "", env });
  }
  if (problems.length > 0) throw new ConfigModelError(problems);
  const chosen = resolveDefaultStore(settings!);
  const def = chosen === undefined ? undefined : all.find((s) => s.name === chosen.name);
  return { all, infisical, ...(def !== undefined ? { default: def } : {}) };
}
