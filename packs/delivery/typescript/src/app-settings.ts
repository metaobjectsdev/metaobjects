// What an environment's settings say about one app beyond its sizes, read for every platform
// pack in one place: its own variables (`environments.<Env>.variables.<app>`), its public host
// names (`environments.<Env>.hosts.<app>`), its route paths (`environments.<Env>.paths.<app>`),
// and per-environment overrides for physical resource names (`name`) and consumer groups
// (`consumerGroup`).
//
// An app's own variables are the ones no grant gives it: a log level, a feature switch, a key
// somebody else issued. They join the names contract's, so every platform gives the app the same
// names. names.json holds the model's defaults alone and never reads them.
//
// A contract variable that presents a declared credential takes its key's name and store from
// `credentials.<credential>` when the settings give them; names.json keeps the derived name.

import type { MetaData } from "@metaobjectsdev/metadata";
import {
  PROVISION_EXISTING,
  SETTING_CONSUMER_GROUP,
  SETTING_PROVISION,
  SETTING_RESOURCE_NAME,
  resolveApp,
  type Settings,
} from "@metaobjectsdev/sdk";
import { OUTPUT_VARIABLE, RECORDED_VARIABLES, RELEASE_VARIABLES } from "./constants.js";
import { credentialKey } from "./credentials.js";
import { NamesError, variableCredential, type NameVariable } from "./names.js";
import { nodeAddress } from "./placement.js";
import { jurisdictionOf } from "./residency.js";
import { envRef } from "./settings-rules.js";

/** True when a resource's resolved settings mark it as already existing (`provision: "existing"`). */
export function isExistingResource(values: ReadonlyMap<string, { readonly value: unknown }>): boolean {
  return values.get(SETTING_PROVISION)?.value === PROVISION_EXISTING;
}

/**
 * The physical name of a resource in `environment`: `environments.<Env>.provisions.<provision>.name`,
 * else `environments.<Env>.resources.<resource>.name`, else `resources.<resource>.name`, else
 * `fallback` (the default from `names.json`).
 */
export function resourcePhysicalName(
  settings: Settings,
  environment: MetaData,
  resourceAddress: string,
  fallback: string | undefined,
  provision?: string,
): string | undefined {
  const env = settings.data.environments?.[environment.name];
  const fromProvision = provision === undefined ? undefined : env?.provisions?.[provision]?.[SETTING_RESOURCE_NAME];
  const fromEnvResource = env?.resources?.[resourceAddress]?.[SETTING_RESOURCE_NAME];
  const fromResource = settings.data.resources?.[resourceAddress]?.[SETTING_RESOURCE_NAME];
  const chosen = fromProvision ?? fromEnvResource ?? fromResource;
  return typeof chosen === "string" && chosen.trim() !== "" ? chosen : fallback;
}

/** Options that let {@link appVariables} resolve provision-scoped physical names. */
export interface AppVariablesOptions {
  /** Provision name per resource address (`pkg::System.resource`) for this app's environment/target. */
  readonly provisions?: ReadonlyMap<string, string>;
}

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
 * Every variable `app` reads in `environment`, sorted by name: the names contract's (with any
 * credential key, resource physical `name`, and app `consumerGroup` overrides from `settings`
 * applied) and the settings' own. Throws {@link NamesError} when the settings give one that
 * already has a meaning.
 */
export function appVariables(
  settings: Settings,
  environment: MetaData,
  app: MetaData,
  contract: readonly NameVariable[],
  options?: AppVariablesOptions,
): NameVariable[] {
  const clashes = variableClashes(settings, environment, app, contract);
  if (clashes.length > 0) {
    throw new NamesError(clashes.map((c) => `variable "${c.name}" of ${nodeAddress(app)} in ${environment.name}: ${c.with}, and environments.${environment.name}.variables`));
  }
  const ref = envRef(environment);
  const appResolved = resolveApp(settings, { app: nodeAddress(app), ...(ref !== undefined ? { environment: ref } : {}) });
  const rawGroup = appResolved.get(SETTING_CONSUMER_GROUP)?.value;
  const consumerGroup = typeof rawGroup === "string" && rawGroup.trim() !== "" ? rawGroup : undefined;
  return [
    ...contract.map((v) => {
      let out = withCredentialSettings(settings, v);
      if (out.output === "name" || out.output === "bucket") {
        const physical = resourcePhysicalName(settings, environment, out.of, out.value, options?.provisions?.get(out.of));
        if (physical !== undefined && physical !== out.value) out = { ...out, value: physical };
      } else if (out.output === "group" && consumerGroup !== undefined && consumerGroup !== out.value) {
        out = { ...out, value: consumerGroup };
      }
      return out;
    }),
    ...settingsVariables(settings, environment, app),
  ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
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

/** The route paths configured for `app` in `environment` (`environments.<Env>.paths.<app>`), beside `hosts`. */
export function publicPaths(settings: Settings, environment: MetaData, app: MetaData): readonly string[] {
  return settings.data.environments?.[environment.name]?.paths?.[nodeAddress(app)] ?? [];
}
