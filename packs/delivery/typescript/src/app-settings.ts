// What an environment's settings say about one app beyond its sizes, read for every platform
// pack in one place: its own variables (`environments.<Env>.variables.<app>`) and its public
// host names (`environments.<Env>.hosts.<app>`).
//
// An app's own variables are the ones no grant gives it: a log level, a feature switch, a key
// somebody else issued. They join the names contract's, so every platform gives the app the same
// names. names.json holds the model's alone and never reads them.
//
// A contract variable that presents a declared credential takes its key's name and store from
// `credentials.<credential>` when the settings give them; names.json keeps the derived name.

import type { MetaData } from "@metaobjectsdev/metadata";
import type { Settings } from "@metaobjectsdev/sdk";
import { OUTPUT_VARIABLE, RECORDED_VARIABLES, RELEASE_VARIABLES } from "./constants.js";
import { credentialKey } from "./credentials.js";
import { NamesError, variableCredential, type NameVariable } from "./names.js";
import { nodeAddress } from "./placement.js";
import { jurisdictionOf } from "./residency.js";

/** The settings' variables of `app` in `environment`, sorted by name: a plain value is fixed, `{ "key": ... }` is a secret in the adopted store. */
function settingsVariables(settings: Settings, environment: MetaData, app: MetaData): NameVariable[] {
  const of = nodeAddress(app);
  const own = settings.data.environments?.[environment.name]?.variables?.[of] ?? {};
  return Object.entries(own).map(([name, v]): NameVariable =>
    typeof v === "object"
      ? { name, of, output: OUTPUT_VARIABLE, secret: true, key: v.key, keySource: "adopted" }
      : { name, of, output: OUTPUT_VARIABLE, value: String(v) },
  );
}

/** Each variable the settings give `app` that already has a meaning: one its grants give it, or one a platform writes to say which release runs. */
export function variableClashes(settings: Settings, environment: MetaData, app: MetaData, contract: readonly NameVariable[]): { name: string; with: string }[] {
  const taken = new Map<string, string>([
    ...[...RELEASE_VARIABLES, ...RECORDED_VARIABLES].map((n) => [n, "what says which release is running"] as const),
    ...contract.map((v) => [v.name, `the ${v.output} of ${v.of}`] as const),
  ]);
  return settingsVariables(settings, environment, app).flatMap((v) => (taken.has(v.name) ? [{ name: v.name, with: taken.get(v.name)! }] : []));
}

/**
 * Every variable `app` reads in `environment`, sorted by name: the names contract's and the
 * settings' own. Throws {@link NamesError} when the settings give one that already has a meaning.
 */
export function appVariables(settings: Settings, environment: MetaData, app: MetaData, contract: readonly NameVariable[]): NameVariable[] {
  const clashes = variableClashes(settings, environment, app, contract);
  if (clashes.length > 0) {
    throw new NamesError(clashes.map((c) => `variable "${c.name}" of ${nodeAddress(app)} in ${environment.name}: ${c.with}, and environments.${environment.name}.variables`));
  }
  return [...contract.map((v) => withCredentialSettings(settings, v)), ...settingsVariables(settings, environment, app)].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
}

/** `v` with the key name `credentials.<credential>` gives the credential it presents, and that credential's address; `v` itself when it presents none. */
function withCredentialSettings(settings: Settings, v: NameVariable): NameVariable {
  const credential = variableCredential(v);
  if (credential === undefined) return v;
  return { ...v, key: credentialKey(credential, settings), credential: nodeAddress(credential) };
}

/** The public host names of `app` where it runs at `locations`: its one name, or the one of each jurisdiction those locations are in. */
export function publicHosts(settings: Settings, environment: MetaData, app: MetaData, locations: readonly MetaData[]): string[] {
  const hosts = settings.data.environments?.[environment.name]?.hosts?.[nodeAddress(app)];
  if (hosts === undefined) return [];
  if (typeof hosts === "string") return [hosts];
  const names = new Set(locations.map((l) => jurisdictionOf(l)).flatMap((j) => (j === undefined ? [] : [j.name, nodeAddress(j)])));
  return Object.entries(hosts).filter(([j]) => names.has(j)).map(([, host]) => host);
}
