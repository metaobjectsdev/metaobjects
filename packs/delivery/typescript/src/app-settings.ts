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

import { TYPE_RESOURCE, type MetaData } from "@metaobjectsdev/metadata";
import { settingEnvText } from "@metaobjectsdev/pack-config";
import {
  PROVISION_EXISTING,
  SETTING_CONSUMER_GROUP,
  SETTING_PROVISION,
  SETTING_RESOURCE_NAME,
  resolveApp,
  resolveResource,
  type Settings,
} from "@metaobjectsdev/sdk";
import {
  ERR_SECRET_VALUE_IN_SETTINGS,
  ERR_SETTING_REQUIRED,
  OUTPUT_VARIABLE,
  RECORDED_VARIABLES,
  RELEASE_VARIABLES,
} from "./constants.js";
import { credentialKey } from "./credentials.js";
import { NamesError, productHasOutput, sameResource, sameSetting, variableCredential, variableResource, variableSetting, type NameVariable } from "./names.js";
import { nodeAddress } from "./placement.js";
import { jurisdictionOf } from "./residency.js";
import { envRef } from "./settings-rules.js";

/** Raised when an app's settings-group variables cannot be resolved for an environment (missing `@required` setting or plain value for a `@secret` setting). */
export class AppSettingsError extends Error {
  constructor(
    readonly code: typeof ERR_SETTING_REQUIRED | typeof ERR_SECRET_VALUE_IN_SETTINGS,
    readonly problems: readonly string[],
  ) {
    super(`${code}:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "AppSettingsError";
  }
}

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

/** Options that let {@link appVariables} resolve provision-scoped physical names and target-scoped resource products. */
export interface AppVariablesOptions {
  /** Provision name per resource address (`pkg::System.resource`) for this app's environment/target. */
  readonly provisions?: ReadonlyMap<string, string>;
  /** Target name this app runs on, so resource products (such as `sqlite`) resolve with platform defaults. */
  readonly target?: string;
}

/** Resolves the product setting for a resource in `environment`, using `target` (when present) for platform defaults. */
function resolvedProduct(
  settings: Settings,
  environment: MetaData,
  resourceAddress: string,
  kind: string,
  target: string | undefined,
  provision: string | undefined,
): string | undefined {
  const ref = envRef(environment);
  if (target !== undefined && settings.data.targets?.[target] !== undefined) {
    const resolved = resolveResource(settings, {
      kind,
      target,
      resource: resourceAddress,
      ...(ref !== undefined ? { environment: ref } : {}),
      ...(provision !== undefined ? { provision } : {}),
    });
    const p = resolved.values.get("product")?.value;
    return typeof p === "string" ? p : undefined;
  }
  const env = settings.data.environments?.[environment.name];
  const fromProvision = provision === undefined ? undefined : env?.provisions?.[provision]?.["product"];
  const fromEnvResource = env?.resources?.[resourceAddress]?.["product"];
  const purposeBlock = ref?.purpose === undefined ? undefined : settings.data.purposes?.[ref.purpose]?.[kind];
  const fromPurpose = typeof purposeBlock === "object" && purposeBlock !== null && !Array.isArray(purposeBlock) ? purposeBlock["product"] : undefined;
  const fromResource = settings.data.resources?.[resourceAddress]?.["product"];
  const chosen = fromProvision ?? fromEnvResource ?? fromPurpose ?? fromResource;
  return typeof chosen === "string" ? chosen : undefined;
}

/** Drops resource outputs that the resource's resolved product does not produce (such as `host`, `port`, `username` and `password` for `sqlite`). */
export function filterContractByProduct(
  settings: Settings,
  environment: MetaData,
  app: MetaData,
  contract: readonly NameVariable[],
  options?: AppVariablesOptions,
): NameVariable[] {
  return contract.filter((v) => {
    if (variableSetting(v) !== undefined) return true;
    const res = variableResource(v) ?? app.parent?.children().find((c) => c.type === TYPE_RESOURCE && nodeAddress(c) === v.of);
    if (res === undefined) return true;
    // Cross-system held tokens reach another system's resource, whose platform defaults belong to that system's target, not this app's.
    const sameSystem = res.parent === app.parent;
    const target = sameSystem ? options?.target : undefined;
    const provision = sameSystem ? options?.provisions?.get(v.of) : undefined;
    const product = resolvedProduct(settings, environment, v.of, res.subType, target, provision);
    return productHasOutput(res.subType, product, v.output);
  });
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

/** Each variable the settings give `app` that already has a meaning: one its grants give it, or one a platform writes to say which release runs. Variables from `app @settings` groups are excluded here because `environments.<Env>.variables.<app>` is the per-app override layer for them. */
export function variableClashes(settings: Settings, environment: MetaData, app: MetaData, contract: readonly NameVariable[]): { name: string; with: string }[] {
  const taken = new Map<string, string>([
    ...[...RELEASE_VARIABLES, ...RECORDED_VARIABLES].map((n) => [n, "what says which release is running"] as const),
    ...contract.filter((v) => variableSetting(v) === undefined).map((v) => [v.name, `the ${v.output} of ${v.of}`] as const),
  ]);
  return settingsVariables(settings, environment, app).flatMap((v) => (taken.has(v.name) ? [{ name: v.name, with: taken.get(v.name)! }] : []));
}

/**
 * Every variable `app` reads in `environment`, sorted by name: the names contract's (with any
 * credential key, resource physical `name`, app `consumerGroup`, and `environments.<Env>.settings`
 * values applied, and `environments.<Env>.variables.<app>` winning over settings-group values)
 * plus any remaining loose variables from `environments.<Env>.variables.<app>`.
 *
 * Throws {@link NamesError} when `environments.<Env>.variables.<app>` gives a name already taken
 * by a grant, an API call, or a release variable; throws {@link AppSettingsError} when a `@secret`
 * setting is given a plain value or a `@required` setting has no default and no value.
 */
export function appVariables(
  settings: Settings,
  environment: MetaData,
  app: MetaData,
  contract: readonly NameVariable[],
  options?: AppVariablesOptions,
): NameVariable[] {
  const effectiveContract = filterContractByProduct(settings, environment, app, contract, options);
  const clashes = variableClashes(settings, environment, app, effectiveContract);
  if (clashes.length > 0) {
    throw new NamesError(clashes.map((c) => `variable "${c.name}" of ${nodeAddress(app)} in ${environment.name}: ${c.with}, and environments.${environment.name}.variables`));
  }
  const appAddr = nodeAddress(app);
  const envBlock = settings.data.environments?.[environment.name];
  const envSettings = envBlock?.settings;
  const ownVars = envBlock?.variables?.[appAddr];
  const ref = envRef(environment);
  const appResolved = resolveApp(settings, { app: appAddr, ...(ref !== undefined ? { environment: ref } : {}) });
  const rawGroup = appResolved.get(SETTING_CONSUMER_GROUP)?.value;
  const consumerGroup = typeof rawGroup === "string" && rawGroup.trim() !== "" ? rawGroup : undefined;

  const consumedVars = new Set<string>();
  const secretProblems: string[] = [];
  const missingRequired: string[] = [];
  const resolved: NameVariable[] = [];

  for (const v of effectiveContract) {
    const s = variableSetting(v);
    if (s === undefined) {
      let out = withCredentialSettings(settings, v);
      if (out.output === "name" || out.output === "bucket") {
        const physical = resourcePhysicalName(settings, environment, out.of, out.value, options?.provisions?.get(out.of));
        if (physical !== undefined && physical !== out.value) out = sameResource(v, { ...out, value: physical });
      } else if (out.output === "group" && consumerGroup !== undefined && consumerGroup !== out.value) {
        out = sameResource(v, { ...out, value: consumerGroup });
      }
      resolved.push(out);
      continue;
    }

    const fromEnv = envSettings !== undefined && Object.hasOwn(envSettings, s.setting) ? envSettings[s.setting] : undefined;
    const fromApp = ownVars !== undefined && Object.hasOwn(ownVars, v.name) ? ownVars[v.name] : undefined;
    if (fromApp !== undefined) consumedVars.add(v.name);

    if (s.secret) {
      if (fromEnv !== undefined && typeof fromEnv !== "object") {
        secretProblems.push(`environments.${environment.name}.settings["${s.setting}"] writes a plain value for @secret setting "${s.setting}": keep its value in a secret store`);
      }
      if (fromApp !== undefined && typeof fromApp !== "object") {
        secretProblems.push(`environments.${environment.name}.variables["${appAddr}"].${v.name} writes a plain value for @secret setting "${s.setting}": keep its value in a secret store`);
      }
      const key =
        (typeof fromApp === "object" ? fromApp.key : undefined) ??
        (typeof fromEnv === "object" ? fromEnv.key : undefined) ??
        v.key ??
        s.envName;
      resolved.push(sameSetting(v, {
        name: v.name,
        of: v.of,
        output: v.output,
        secret: true,
        key,
        keySource: "adopted",
        ...(v.phase !== undefined ? { phase: v.phase } : {}),
      }));
      continue;
    }

    // Precedence, most specific wins: model @default < environments.<Env>.settings < environments.<Env>.variables.<app>.
    const chosen = fromApp !== undefined ? fromApp : fromEnv;
    if (chosen !== undefined) {
      if (typeof chosen === "object") {
        resolved.push(sameSetting(v, {
          name: v.name,
          of: v.of,
          output: v.output,
          secret: true,
          key: chosen.key,
          keySource: "adopted",
          ...(v.phase !== undefined ? { phase: v.phase } : {}),
        }));
      } else {
        resolved.push(sameSetting(v, {
          name: v.name,
          of: v.of,
          output: v.output,
          value: settingEnvText(chosen),
          ...(v.phase !== undefined ? { phase: v.phase } : {}),
        }));
      }
    } else if (v.value !== undefined) {
      resolved.push(v);
    } else if (s.required) {
      missingRequired.push(
        `app "${appAddr}" in environment "${environment.name}" requires setting "${s.setting}" (${v.name}), which has no @default and no value: add environments.${environment.name}.settings["${s.setting}"].`,
      );
    }
    // An optional setting with no @default and no value in this environment is simply omitted.
  }

  if (secretProblems.length > 0) throw new AppSettingsError(ERR_SECRET_VALUE_IN_SETTINGS, secretProblems);
  if (missingRequired.length > 0) throw new AppSettingsError(ERR_SETTING_REQUIRED, missingRequired);

  return [
    ...resolved,
    ...settingsVariables(settings, environment, app).filter((v) => !consumedVars.has(v.name)),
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
