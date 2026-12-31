// `"loadKeys": true` on an app in the settings: the app gets its own keys when it starts, instead of
// from a file or an environment that somebody filled in before. This module says which keys, from
// which stores, and what the host still has to give; pack-config writes the script that asks.
//
// Every platform pack reads the setting here, so an app means the same by it everywhere. Where the
// platform holds the keys itself (Railway, Cloudflare), no store is asked at the start, and only
// `heldKeys` is used: every key has to be there before the app runs.
import type { MetaData } from "@metaobjectsdev/metadata";
import {
  FILE_LOAD_KEYS,
  LOADED_PRODUCTS,
  LoadKeysError,
  STORE_KEY_ENV,
  STORE_KEY_PATH,
  STORE_KEY_PROJECT,
  STORE_KEY_URL,
  STORE_PRODUCT_ENV_FILE,
  STORE_PRODUCT_INFISICAL,
  hostVariables,
  renderStartScript,
  type LoadKey,
  type SecretStore,
} from "@metaobjectsdev/pack-config";
import { resolveAdoptedStore, resolveCredentialStore, resolveGeneratedStore, type ResolvedStore, type Settings } from "@metaobjectsdev/sdk";
import { variableSetting, type NameVariable } from "./names.js";
import { nodeAddress } from "./placement.js";
import { isOn } from "./stamp.js";

export type { LoadKey };

/** On an app: it loads its own keys at the start. Absent or `false`: its host gives them, as it always did. */
export const SETTING_LOAD_KEYS = "loadKeys";

/** What a start script reads of a store, for a pack's `settingsKeys.stores`. */
export const LOADED_STORE_KEYS: Readonly<Record<string, readonly string[]>> = {
  [STORE_PRODUCT_INFISICAL]: [STORE_KEY_PROJECT, STORE_KEY_ENV, STORE_KEY_URL],
  [STORE_PRODUCT_ENV_FILE]: [STORE_KEY_PATH],
};

type Values = ReadonlyMap<string, { readonly value: unknown }>;

/** What one app loads when it starts. */
export interface LoadPlan {
  readonly app: string;
  /** Sorted by variable. */
  readonly keys: readonly LoadKey[];
  /** The stores the keys are in, sorted by name. */
  readonly stores: readonly SecretStore[];
  /** What the host has to give the script to open those stores: each variable, or a file that `<variable>_FILE` names. */
  readonly logins: readonly { readonly variable: string; readonly store: string }[];
}

/** Whether the settings let `app` load its own keys. */
export const loadsKeys = (values: Values): boolean => isOn(values, SETTING_LOAD_KEYS);

/** The secrets an app reads while it runs. */
const secretsOf = (variables: readonly NameVariable[]): (NameVariable & { readonly key: string })[] =>
  variables.filter((v): v is NameVariable & { readonly key: string } => v.secret === true && v.key !== undefined && v.phase !== "build");

/** One secret as a message and a check know it. */
function keyOf(v: NameVariable & { readonly key: string }): Omit<LoadKey, "store"> {
  const s = variableSetting(v);
  return {
    name: v.name,
    what: s !== undefined ? `setting ${s.setting}` : v.credential !== undefined ? `credential ${v.credential}` : `the ${v.output} of ${v.of}`,
    key: v.key,
    // Only a setting can say that an app runs without it.
    required: s === undefined || s.required,
    ...(s?.default !== undefined ? { default: s.default } : {}),
  };
}

/** Every secret of an app, for a platform that holds the values itself and only checks that they are there. */
export const heldKeys = (variables: readonly NameVariable[]): Omit<LoadKey, "store">[] => secretsOf(variables).map(keyOf);

export interface LoadPlanInput {
  readonly settings: Settings;
  readonly app: MetaData;
  readonly environment: MetaData;
  /** The target the app runs on, by its name in the settings. */
  readonly target: string;
  /** The app's resolved settings. */
  readonly values: Values;
  /** What {@link appVariables} gives for the app there. */
  readonly variables: readonly NameVariable[];
}

/**
 * What the app loads when it starts, or undefined when the settings do not ask for it. A secret in a
 * store no service can ask (another product) is not in the plan: its host gives it, as without the
 * setting. Throws a {@link LoadKeysError} that lists every reason the app could not start.
 */
export function loadPlan({ settings, app, environment, target, values, variables }: LoadPlanInput): LoadPlan | undefined {
  if (!loadsKeys(values)) return undefined;
  const at = `${nodeAddress(app)} in ${environment.name}`;
  const problems: string[] = [];
  const keys: LoadKey[] = [];
  const stores = new Map<string, SecretStore>();
  for (const v of secretsOf(variables)) {
    const key = keyOf(v);
    const { store, unset } = storeOf(settings, v, environment, target);
    if (store === undefined) {
      problems.push(`${at}: ${key.what} (${v.name}) has no key store: set ${unset}`);
      continue;
    }
    const { product, ...rest } = store.store;
    if (!LOADED_PRODUCTS.includes(product)) continue;
    stores.set(store.name, { name: store.name, product, values: rest });
    keys.push({ ...key, store: store.name });
  }
  if (keys.length === 0 && problems.length === 0) {
    problems.push(`${at}: "${SETTING_LOAD_KEYS}" is on, and the app has no secret in a store that can be asked when it starts (${LOADED_PRODUCTS.join(", ")}): leave it out`);
  }
  const plan: LoadPlan = {
    app: nodeAddress(app),
    keys: keys.sort((a, b) => (a.name < b.name ? -1 : 1)),
    stores: [...stores.values()].sort((a, b) => (a.name < b.name ? -1 : 1)),
    logins: [...stores.values()].sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((s) => hostVariables(s).map((variable) => ({ variable, store: s.name }))),
  };
  const taken = new Set(plan.logins.flatMap(({ variable }) => [variable, `${variable}_FILE`]));
  for (const v of variables) if (taken.has(v.name)) problems.push(`${at}: variable ${v.name} (${v.output} of ${v.of}) is the one a key store is opened with: give the app's another name`);
  if (keys.length > 0) {
    try {
      renderStartScript({ ...plan, header: [] });
    } catch (e) {
      if (!(e instanceof LoadKeysError)) throw e;
      problems.push(...e.problems.map((p) => `${at}: ${p}`));
    }
  }
  if (problems.length > 0) throw new LoadKeysError(problems);
  return plan;
}

function storeOf(settings: Settings, v: NameVariable, environment: MetaData, target: string): { readonly store: ResolvedStore | undefined; readonly unset: string } {
  if (v.credential !== undefined) return { store: resolveCredentialStore(settings, v.credential, environment.name), unset: `credentials.${v.credential}.store or secrets.adopted` };
  if (v.keySource === "adopted") return { store: resolveAdoptedStore(settings, environment.name), unset: "secrets.adopted" };
  return { store: resolveGeneratedStore(settings, target), unset: `secrets.targets.${target}, or secrets.generated for its platform` };
}

/** Whether the script fills `variable`, so that the host does not have to. */
export const isLoaded = (plan: LoadPlan | undefined, variable: string): boolean => plan !== undefined && plan.keys.some((k) => k.name === variable);

/** The script itself, under a pack's own header lines (each starting with `#`). */
export const loadScript = (plan: LoadPlan, header: readonly string[]): string => renderStartScript({ ...plan, header });

/** The file stores of a plan, by the path the settings give. */
export const keyFiles = (plan: LoadPlan | undefined): { readonly store: string; readonly path: string }[] =>
  (plan?.stores ?? []).filter((s) => s.product === STORE_PRODUCT_ENV_FILE).map((s) => ({ store: s.name, path: s.values[STORE_KEY_PATH]! }));

/** A README's lines on what an app loads: what happens at a start, and each key with its store. */
export function loadReadme(plan: LoadPlan): string[] {
  const store = (name: string): string => {
    const s = plan.stores.find((x) => x.name === name)!;
    return `${name} (${[s.product, ...Object.entries(s.values).map(([k, v]) => `${k} ${v}`)].join(", ")})`;
  };
  return [
    `Each start runs \`${FILE_LOAD_KEYS}\` first: it asks the key store for the keys below and no other, then becomes the app's own command. When a store does not answer, or a required key is not there, the app does not start and its log names the setting. No value is written to a file or a log. A changed key is read at the next start.`,
    "",
    "| Variable | Holds | Key | Store | Without it |",
    "|---|---|---|---|---|",
    ...plan.keys.map((k) => `| \`${k.name}\` | ${k.what} | \`${k.key}\` | ${store(k.store)} | ${k.required ? "does not start" : k.default !== undefined ? "has its default" : "is left out"} |`),
  ];
}
