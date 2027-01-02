// The settings rules (ADR-0070; round 2 design section 4.3, round 3 section 6.2 faults 6 and 7).
// Each reads the model and the project's settings (`.metaobjects/settings.json` and what it
// extends) and touches no platform. They are one model rule of the delivery pack, which
// `meta verify` runs with the settings in its context; a project with no settings file gets
// none of them, because nothing has been said yet about where anything runs.
//
//   A key in the settings names a node the model holds: an environment, an
//   app, a provision, a resource, a system, an API, a location, a
//   jurisdiction or a credential. Settings are keyed by name, so a rename would otherwise
//   orphan them silently.                                                   ERR_SETTING_NAMES_NOTHING
//   Every location a deployment or provision names (its witness included)
//   is placed on one target for its environment and system: the narrowest
//   matching `placement` rule wins.                                         ERR_LOCATION_UNPLACED
//                                                                            ERR_PLACEMENT_AMBIGUOUS
//   A zone is a zone of its target; a target with no zones is one failure
//   domain, and a zone placed on it runs in the region (advisory).          WARN_TARGET_NO_ZONES
//   Two regions of one deployment or provision are two targets (fault 7),
//   outside development and test.                                           ERR_REGIONS_SHARE_TARGET
//   A target's country is one of its location's jurisdiction's countries;
//   `any` only for development and test.                                    ERR_TARGET_OUTSIDE_JURISDICTION
//   Every kind of resource used on a platform has a product. A volume needs
//   none: without one it is the target's own disk, which keeps one copy.    ERR_PRODUCT_UNSET
//   The product can do what the provision asks (products.ts).               ERR_PRODUCT_CANNOT
//   The product speaks the protocol a binding of an API it carries pins.    ERR_PRODUCT_PROTOCOL_MISMATCH
//   What a product gives up to offer what it offers (advisory).             WARN_PRODUCT_LIMITATION
//   A volume's mountPath is a path a container can mount, and two volumes
//   of one app are on two paths.                                            ERR_SETTING_INVALID_VALUE
//   Apps that share one copy of a volume with no product are on one target. ERR_VOLUME_SPLIT
//   A variable the settings give an app has a name nothing else uses.        ERR_NAMES_CLASH
//   A settings file never writes a plain value for a secret variable (a
//   secret contract variable or a `@secret` field of an `object.settings`).  ERR_SECRET_VALUE_IN_SETTINGS
//   Every target in use has a store for generated credentials; a model
//   that presents a declared credential names a store for it: its own
//   (credentials.<credential>.store) or the one for adopted keys.          ERR_SECRET_STORE_UNSET
//   An app in a production environment runs an image by its `digest`, or by
//   the one the deploy script finds when the settings give neither; a
//   literal `tag` alone is the finding. Advisory, unless the app's
//   settings say `requireImageDigest`.                                      WARN_IMAGE_NOT_PINNED
//
// "Narrowest" is ordered: a rule naming the environment beats one naming the system, which beats
// one naming the purpose, which beats one naming only the location; between rules equal on those,
// one naming a zone beats one naming its region, which beats one naming no location. Rules that
// tie at the top and name different targets are ambiguous.
//
// A product for one resource (`resources.<resource>.product`, fault 6) is read through the
// resolver's `resource` layer, over the platform's `resourceDefaults`.

import {
  BINDING_ATTR_PROTOCOL,
  BINDING_SUBTYPE_MESSAGING,
  FIELD_ATTR_DEFAULT,
  RESOURCE_ATTR_CARRIES,
  RESOURCE_SUBTYPE_VOLUME,
  TYPE_API,
  TYPE_APP,
  TYPE_BINDING,
  TYPE_CREDENTIAL,
  TYPE_GRANT,
  TYPE_OBJECT,
  TYPE_OPERATION,
  TYPE_RESOURCE,
  TYPE_ROLE,
  TYPE_SYSTEM,
  isMetaObject,
  type MetaData,
  type MetaField,
  type MetaObject,
  type MetaRoot,
  type ModelRule,
  type ModelRuleContext,
  type ModelRuleFinding,
} from "@metaobjectsdev/metadata";
import {
  FIELD_ATTR_SECRET,
  OBJECT_SUBTYPE_SETTINGS,
  appSettingsGroups,
  readAppSettings,
  settingEnvName,
  validateSettingValue,
  validateSettingsGroup,
} from "@metaobjectsdev/pack-config";
import {
  SETTING_BACKUP_DAYS,
  SETTING_BACKUP_SCHEDULE,
  SETTING_CONSUMER_GROUP,
  SETTING_PROVISION,
  SETTING_RESOURCE_NAME,
  resolveAdoptedStore,
  resolveApp,
  resolveGeneratedStore,
  resolveResource,
  type EnvironmentRef,
  type PlacementRule,
  type Settings,
  type SettingsKeys,
  type SettingsPurpose,
} from "@metaobjectsdev/sdk";
import { credentialSetting, grantOwnCredential, roleCredential } from "./credentials.js";
import { refList, resolveIn } from "./refs.js";
import {
  CONSISTENCY_STRONG,
  ENVIRONMENT_ATTR_PURPOSE,
  ERR_LOCATION_UNPLACED,
  ERR_NAMES_CLASH,
  ERR_PLACEMENT_AMBIGUOUS,
  ERR_PRODUCT_CANNOT,
  ERR_PRODUCT_PROTOCOL_MISMATCH,
  ERR_PRODUCT_UNSET,
  ERR_REGIONS_SHARE_TARGET,
  ERR_SECRET_STORE_UNSET,
  ERR_SECRET_VALUE_IN_SETTINGS,
  ERR_SETTING_INVALID_VALUE,
  ERR_SETTING_NAMES_NOTHING,
  ERR_SETTING_REQUIRED,
  ERR_TARGET_OUTSIDE_JURISDICTION,
  ERR_VOLUME_SPLIT,
  LOCATION_ATTR_COUNTRIES,
  LOCATION_SUBTYPE_JURISDICTION,
  LOCATION_SUBTYPE_REGION,
  LOCATION_SUBTYPE_ZONE,
  PROVISION_ATTR_CONSISTENCY,
  PROVISION_ATTR_REPLICATION,
  PROVISION_SUBTYPE_RESOURCE,
  RECORDED_VARIABLES,
  RELEASE_VARIABLES,
  REPLICATION_MULTI_WRITER,
  REPLICATION_NONE,
  REPLICATION_STANDBY,
  SETTING_MOUNT_PATH,
  TYPE_ENVIRONMENT,
  TYPE_LOCATION,
  TYPE_PROVISION,
  WARN_IMAGE_NOT_PINNED,
  WARN_PRODUCT_LIMITATION,
  WARN_SETTING_UNREAD,
  WARN_TARGET_NO_ZONES,
} from "./constants.js";
import { Estate, grantResource, heldTokens, nodeAddress, regionOf, rolesHeldBy, runsAtFirstLocationOnly, stringAttr, usesOf, where, type Deployment, type Provision } from "./placement.js";
import { filterContractByProduct, variableClashes } from "./app-settings.js";
import { contractVariables, variableSetting } from "./names.js";
import { SETTING_LOAD_KEYS } from "./load-keys.js";
import { readBuild } from "./readers.js";
import { SETTING_DIGEST, SETTING_REQUIRE_IMAGE_DIGEST, SETTING_REQUIRE_RELEASE_TAG, SETTING_TAG, isOn } from "./stamp.js";
import { CAPABILITY_TEXT, productFacts, type ProductCapability } from "./products.js";
import { mountPathProblem, mountPathSetting, readVolumeMounts } from "./volumes.js";

/** The purpose whose images are to be pinned. */
const PRODUCTION: SettingsPurpose = "production";
/** The country a target may give for a lab or a laptop: accepted for these purposes only. */
const ANY_COUNTRY = "any";
/** The purposes a laptop may serve: a target of country `any`, and every region on one target. */
const ANY_COUNTRY_PURPOSES: readonly SettingsPurpose[] = ["development", "test"];

/** The open settings keys the delivery pack itself reads across every platform. */
export const DELIVERY_SETTINGS_KEYS: SettingsKeys = {
  app: [SETTING_TAG, SETTING_DIGEST, SETTING_REQUIRE_RELEASE_TAG, SETTING_REQUIRE_IMAGE_DIGEST, SETTING_CONSUMER_GROUP, SETTING_LOAD_KEYS],
  resource: ["product", "version", SETTING_RESOURCE_NAME, SETTING_PROVISION, SETTING_BACKUP_SCHEDULE, SETTING_BACKUP_DAYS, SETTING_MOUNT_PATH],
};

/** `context.settings` when it is the sdk's loaded settings. */
function settingsOf(context: ModelRuleContext | undefined): Settings | undefined {
  const s = context?.settings;
  if (typeof s !== "object" || s === null) return undefined;
  const data = (s as { data?: unknown }).data;
  return typeof data === "object" && data !== null && typeof (s as { originOf?: unknown }).originOf === "function"
    ? (s as Settings)
    : undefined;
}

/** `context.settingsKeys` when it is an array of installed generators' settings-key declarations. */
function settingsKeysOf(context: ModelRuleContext | undefined): readonly SettingsKeys[] | undefined {
  const k = context?.settingsKeys;
  if (!Array.isArray(k)) return undefined;
  return k.filter((x): x is SettingsKeys => typeof x === "object" && x !== null);
}

/** A JSON Pointer (RFC 6901) into the merged settings. */
function pointer(path: readonly (string | number)[]): string {
  return path.map((p) => "/" + String(p).replace(/~/g, "~0").replace(/\//g, "~1")).join("");
}

function error(code: string, message: string, at: { node?: MetaData; path?: string }): ModelRuleFinding {
  return { severity: "error", code, message, ...at };
}

function warn(code: string, message: string, at: { node?: MetaData; path?: string }): ModelRuleFinding {
  return { severity: "warn", code, message, ...at };
}

/** A node's address without its package: `EU.EuWest` for `quillhaven::estate::EU.EuWest`. */
function localAddress(node: MetaData): string {
  const names: string[] = [];
  let n: MetaData = node;
  while (n.parent !== undefined) {
    names.unshift(n.name);
    n = n.parent;
  }
  return names.join(".");
}

/** Every name a settings key may use for `node`: its full address and, unqualified, its local one. */
function namesOf(node: MetaData): string[] {
  return [nodeAddress(node), localAddress(node)];
}

/**
 * Nodes indexed by every name a settings key may use for them. Each index takes exactly the key
 * forms its reader looks the node up by, because a key in any other form would pass this check
 * and then never apply. Locations, systems and APIs, and the environment of a placement rule, may
 * be named with or without their package (`EU.EuWest`): the placement rules match both. Apps and
 * resources take their full address only, and an `environments.<key>` block (and the environment
 * a `borrow` names) takes the bare environment name only, because that is how the resolver reads
 * them.
 */
class Names {
  private readonly byName = new Map<string, MetaData[]>();
  constructor(private readonly keysOf: (node: MetaData) => string[] = namesOf) {}
  add(node: MetaData): void {
    for (const n of new Set(this.keysOf(node))) {
      const list = this.byName.get(n);
      if (list === undefined) this.byName.set(n, [node]);
      else list.push(node);
    }
  }
  get(name: string): readonly MetaData[] {
    return this.byName.get(name) ?? [];
  }
  has(name: string): boolean {
    return this.byName.has(name);
  }
  keys(): string[] {
    return [...this.byName.keys()];
  }
}

function descendants(node: MetaData): MetaData[] {
  // ADR-0039: resolving, so what a node inherits counts.
  return node.children().flatMap((c) => [c, ...descendants(c)]);
}

/** What the settings rules know about the model, besides the placement rules' estate. */
class Model {
  readonly environments = new Names();
  /** Environments by the key of their `environments` block. */
  readonly environmentBlocks = new Names((n) => [n.name]);
  readonly systems = new Names();
  readonly apps = new Names((n) => [nodeAddress(n)]);
  readonly resources = new Names((n) => [nodeAddress(n)]);
  readonly apis = new Names();
  readonly locations = new Names();
  readonly jurisdictions = new Names();
  /** Provisions by name, each with its environment. */
  readonly provisions = new Map<string, MetaData[]>();
  /** The declared credentials, by address (`pkg::System.credential`). */
  readonly credentials = new Names((n) => [nodeAddress(n)]);
  /** The nodes that present a declared credential: a role or a grant with `@credential`, each with the credential. */
  readonly adopting: { readonly node: MetaData; readonly credential: MetaData }[] = [];
  /** Roles holding a token of another system (`role.service @holds`) that carries secret outputs. */
  readonly heldTokenAdopting: { readonly role: MetaData; readonly token: MetaData }[] = [];
  /** Env-var names of `@secret: true` fields declared on non-abstract `object.settings` nodes (config pack), keyed by envName to `pkg::Group.field`. */
  readonly secretSettings = new Map<string, string>();
  /** Non-abstract `object.settings` groups keyed by resolutionKey (`pkg::Group`). */
  readonly settingsGroups = new Map<string, MetaObject>();
  /** Abstract `object.settings` groups by resolutionKey, so a setting key naming one explains why it is refused. */
  readonly abstractSettingsGroups = new Set<string>();
  /** Every concrete setting field keyed by `pkg::Group.field`. */
  readonly settingsFields = new Map<
    string,
    {
      readonly group: MetaObject;
      readonly field: MetaField;
      readonly envName: string;
      readonly secret: boolean;
      readonly required: boolean;
      readonly hasDefault: boolean;
    }
  >();

  constructor(
    root: MetaRoot,
    readonly estate: Estate,
  ) {
    // ADR-0039: resolving throughout.
    for (const top of root.children()) {
      if (top.isAbstract) {
        if (top.type === TYPE_OBJECT && top.subType === OBJECT_SUBTYPE_SETTINGS) {
          this.abstractSettingsGroups.add(top.resolutionKey());
        }
        continue;
      }
      if (top.type === TYPE_ENVIRONMENT) {
        this.environments.add(top);
        this.environmentBlocks.add(top);
      }
      else if (top.type === TYPE_API) this.apis.add(top);
      else if (top.type === TYPE_OBJECT && top.subType === OBJECT_SUBTYPE_SETTINGS && isMetaObject(top)) {
        const groupKey = top.resolutionKey();
        this.settingsGroups.set(groupKey, top);
        for (const f of top.fields()) {
          const envName = settingEnvName(top, f);
          const settingKey = `${groupKey}.${f.name}`;
          const secret = f.attr(FIELD_ATTR_SECRET) === true;
          this.settingsFields.set(settingKey, {
            group: top,
            field: f,
            envName,
            secret,
            required: f.isRequired,
            hasDefault: f.attr(FIELD_ATTR_DEFAULT) !== undefined,
          });
          if (secret) this.secretSettings.set(envName, settingKey);
        }
      } else if (top.type === TYPE_LOCATION && top.subType === LOCATION_SUBTYPE_JURISDICTION) {
        this.jurisdictions.add(top);
        for (const l of descendants(top)) if (l.type === TYPE_LOCATION) this.locations.add(l);
      } else if (top.type === TYPE_SYSTEM) {
        this.systems.add(top);
        for (const n of descendants(top)) {
          if (n.type === TYPE_APP) this.apps.add(n);
          else if (n.type === TYPE_RESOURCE) this.resources.add(n);
          else if (n.type === TYPE_CREDENTIAL) this.credentials.add(n);
          else if (n.type === TYPE_ROLE || n.type === TYPE_GRANT) {
            const credential = n.type === TYPE_ROLE ? roleCredential(n) : grantOwnCredential(n);
            if (credential !== undefined) this.adopting.push({ node: n, credential });
            if (n.type === TYPE_ROLE) {
              for (const token of heldTokens(n)) {
                const hasSecret = rolesHeldBy(token)
                  .flatMap((r) => r.children())
                  .some((g) => {
                    if (g.type !== TYPE_GRANT) return false;
                    if (g.subType === "api") return true;
                    const res = grantResource(g);
                    return res !== undefined && res.subType !== "volume";
                  });
                if (hasSecret) this.heldTokenAdopting.push({ role: n, token });
              }
            }
          }
        }
      } else if (top.type === TYPE_PROVISION && top.subType === PROVISION_SUBTYPE_RESOURCE) {
        const list = this.provisions.get(top.name);
        if (list === undefined) this.provisions.set(top.name, [top]);
        else list.push(top);
      }
    }
  }
}

function purposeOf(env: MetaData): SettingsPurpose | undefined {
  return stringAttr(env, ENVIRONMENT_ATTR_PURPOSE) as SettingsPurpose | undefined;
}

/** An environment as the settings resolvers take it, or undefined when it states no purpose. */
export function envRef(env: MetaData): EnvironmentRef | undefined {
  const purpose = purposeOf(env);
  return purpose === undefined ? undefined : { name: env.name, purpose };
}

// ---------------------------------------------------------------------------------------------
// ERR_SETTING_NAMES_NOTHING
// ---------------------------------------------------------------------------------------------

function* checkNames(model: Model, settings: Settings): Iterable<ModelRuleFinding> {
  const d = settings.data;
  const nothing = (path: (string | number)[], what: string, name: string, scope = ""): ModelRuleFinding =>
    error(
      ERR_SETTING_NAMES_NOTHING,
      `the settings key ${pointer(path)} names ${what} "${name}", and the model has none by that name${scope}. A setting is tied to a node by name: if the node was renamed or removed, rename or remove the setting, or it silently stops applying.`,
      { path: pointer(path) },
    );

  for (const [envName, env] of Object.entries(d.environments ?? {})) {
    const envs = model.environmentBlocks.get(envName);
    if (envs.length === 0) {
      yield nothing(["environments", envName], "an environment", envName);
      continue;
    }
    for (const app of Object.keys(env.apps ?? {})) {
      if (!model.apps.has(app)) yield nothing(["environments", envName, "apps", app], "an app", app);
    }
    for (const resource of Object.keys(env.resources ?? {})) {
      if (!model.resources.has(resource)) yield nothing(["environments", envName, "resources", resource], "a resource", resource);
    }
    for (const name of Object.keys(env.provisions ?? {})) {
      const inEnv = (model.provisions.get(name) ?? []).filter((p) =>
        model.estate.provisions.some((v) => v.node === p && envs.includes(v.environment)),
      );
      if (inEnv.length === 0) yield nothing(["environments", envName, "provisions", name], "a provision", name, ` in environment "${envName}"`);
    }
    for (const [app, host] of Object.entries(env.hosts ?? {})) {
      if (!model.apps.has(app)) yield nothing(["environments", envName, "hosts", app], "an app", app);
      if (typeof host === "object") {
        for (const j of Object.keys(host)) {
          if (!model.jurisdictions.has(j)) yield nothing(["environments", envName, "hosts", app, j], "a jurisdiction", j);
        }
      }
    }
    for (const app of Object.keys(env.paths ?? {})) {
      if (!model.apps.has(app)) yield nothing(["environments", envName, "paths", app], "an app", app);
    }
    for (const settingKey of Object.keys(env.settings ?? {})) {
      if (!model.settingsFields.has(settingKey)) {
        const dot = settingKey.lastIndexOf(".");
        const groupKey = dot > 0 ? settingKey.slice(0, dot) : settingKey;
        const scope = model.abstractSettingsGroups.has(groupKey)
          ? ` ("${groupKey}" is an abstract object.settings; set values on its concrete children instead)`
          : "";
        yield nothing(["environments", envName, "settings", settingKey], "a setting", settingKey, scope);
      }
    }
    for (const app of Object.keys(env.variables ?? {})) {
      if (!model.apps.has(app)) yield nothing(["environments", envName, "variables", app], "an app", app);
    }
    for (const [api, address] of Object.entries(env.addresses ?? {})) {
      if (!model.apis.has(api)) yield nothing(["environments", envName, "addresses", api], "an API", api);
      if (typeof address === "object" && !model.environmentBlocks.has(address.borrow)) {
        yield nothing(["environments", envName, "addresses", api, "borrow"], "an environment", address.borrow);
      }
    }
  }
  for (const [i, rule] of (d.placement ?? []).entries()) {
    if (rule.location !== undefined && !model.locations.has(rule.location)) yield nothing(["placement", i, "location"], "a location", rule.location);
    if (rule.environment !== undefined && !model.environments.has(rule.environment)) {
      yield nothing(["placement", i, "environment"], "an environment", rule.environment);
    }
    if (rule.system !== undefined && !model.systems.has(rule.system)) yield nothing(["placement", i, "system"], "a system", rule.system);
  }
  for (const app of Object.keys(d.apps ?? {})) {
    if (!model.apps.has(app)) yield nothing(["apps", app], "an app", app);
  }
  for (const resource of Object.keys(d.resources ?? {})) {
    if (!model.resources.has(resource)) yield nothing(["resources", resource], "a resource", resource);
  }
  for (const credential of Object.keys(d.credentials ?? {})) {
    if (!model.credentials.has(credential)) yield nothing(["credentials", credential], "a credential", credential);
  }
}

/** The variables settings give an app: none may hold a secret's value or take a name that already has a meaning, and a key needs the adopted store. */
function* checkVariables(model: Model, settings: Settings, placements: Placements, apps: readonly AppOnTarget[]): Iterable<ModelRuleFinding> {
  const resources = keptOf(model, placements, apps);
  for (const [envName, env] of Object.entries(settings.data.environments ?? {})) {
    const environment = model.environmentBlocks.get(envName)[0];
    if (environment === undefined) continue;
    for (const [address, variables] of Object.entries(env.variables ?? {})) {
      const app = model.apps.get(address)[0];
      if (app === undefined) continue;
      const at = (name: string): string => pointer(["environments", envName, "variables", address, name]);
      const rawContract = contractVariables(app);
      const targets = [...new Set(apps.filter((a) => a.environment === environment && a.app === app).map((a) => a.target))];
      const contract =
        targets.length === 0
          ? filterContractByProduct(settings, environment, app, rawContract)
          : (() => {
              const kept = new Set<string>();
              for (const target of targets) {
                const provisions = new Map(
                  resources
                    .filter((r) => r.environment === environment && r.target === target && r.provision !== undefined)
                    .map((r) => [nodeAddress(r.resource), r.provision!.node.name] as const),
                );
                for (const v of filterContractByProduct(settings, environment, app, rawContract, { provisions, target })) kept.add(v.name);
              }
              return rawContract.filter((v) => kept.has(v.name));
            })();
      const secretContract = new Map(contract.filter((v) => v.secret === true).map((v) => [v.name, v]));
      const secretValueNames = new Set<string>();
      const appSettingsByEnv = new Map(readAppSettings(app).map((s) => [s.envName, s] as const));
      for (const [name, v] of Object.entries(variables)) {
        if (typeof v === "object") continue;
        const fromContract = secretContract.get(name);
        if (fromContract !== undefined) {
          secretValueNames.add(name);
          yield error(
            ERR_SECRET_VALUE_IN_SETTINGS,
            `${at(name)} writes a value for secret variable "${name}" (the ${fromContract.output} of ${fromContract.of}) in the settings file. Remove it: secrets stay in a secret store, never in settings.`,
            { path: at(name) },
          );
          continue;
        }
        const fromSettings = model.secretSettings.get(name);
        if (fromSettings !== undefined) {
          secretValueNames.add(name);
          yield error(
            ERR_SECRET_VALUE_IN_SETTINGS,
            `${at(name)} writes a value for @secret setting "${fromSettings}" in the settings file. Replace it with { "key": "<store key>" } so the value stays in a secret store.`,
            { path: at(name) },
          );
          continue;
        }
        const appSetting = appSettingsByEnv.get(name);
        if (appSetting !== undefined && !appSetting.secret) {
          for (const problem of validateSettingValue(appSetting.field, v)) {
            yield error(ERR_SETTING_INVALID_VALUE, `${at(name)} (${appSetting.setting}): ${problem}.`, { path: at(name) });
          }
        }
      }
      for (const clash of variableClashes(settings, environment, app, contract)) {
        if (secretValueNames.has(clash.name)) continue;
        yield error(ERR_NAMES_CLASH, `${at(clash.name)} gives app "${address}" a variable that is already ${clash.with}. Remove it, or give it another name.`, { path: at(clash.name) });
      }
      const key = Object.entries(variables).find(([, v]) => typeof v === "object")?.[0];
      if (key !== undefined && resolveAdoptedStore(settings, envName) === undefined) {
        yield error(ERR_SECRET_STORE_UNSET, `${at(key)} reads a key, and no store for adopted keys is named: add secrets.adopted or environments.${envName}.secrets.adopted.`, { path: at(key) });
      }
    }
  }
}

/**
 * `environments.<Env>.settings` and `app @settings`:
 * - plain values on `@secret` settings are `ERR_SECRET_VALUE_IN_SETTINGS`
 * - non-secret values are checked against the field's subtype and validators (`ERR_SETTING_INVALID_VALUE`)
 * - two sources giving one variable name on an app (or colliding with release variables) are `ERR_NAMES_CLASH`
 * - `@required` non-secret settings with no `@default` and no value in an environment where a consumer app is deployed are `ERR_SETTING_REQUIRED` naming the exact key to add
 */
function* checkEnvironmentSettings(model: Model, settings: Settings): Iterable<ModelRuleFinding> {
  const envs = settings.data.environments ?? {};
  const touchedGroupsByEnv = new Map<string, Map<MetaObject, Set<string>>>();
  const touchGroup = (envName: string, group: MetaObject, appAddr?: string): void => {
    let groups = touchedGroupsByEnv.get(envName);
    if (groups === undefined) touchedGroupsByEnv.set(envName, (groups = new Map()));
    let apps = groups.get(group);
    if (apps === undefined) groups.set(group, (apps = new Set()));
    if (appAddr !== undefined) apps.add(appAddr);
  };

  for (const [envName, env] of Object.entries(envs)) {
    if (!model.environmentBlocks.has(envName)) continue;
    for (const [settingKey, val] of Object.entries(env.settings ?? {})) {
      const entry = model.settingsFields.get(settingKey);
      if (entry === undefined) continue;
      touchGroup(envName, entry.group);
      const at = pointer(["environments", envName, "settings", settingKey]);
      if (entry.secret) {
        if (typeof val !== "object") {
          yield error(
            ERR_SECRET_VALUE_IN_SETTINGS,
            `${at} writes a plain value for @secret setting "${settingKey}" in the settings file. Remove it or replace it with { "key": "<store key>" } so the value stays in a secret store.`,
            { path: at },
          );
        } else if (resolveAdoptedStore(settings, envName) === undefined) {
          yield error(
            ERR_SECRET_STORE_UNSET,
            `${at} reads a key, and no store for adopted keys is named: add secrets.adopted or environments.${envName}.secrets.adopted.`,
            { path: at },
          );
        }
        continue;
      }
      if (typeof val === "object") {
        if (resolveAdoptedStore(settings, envName) === undefined) {
          yield error(
            ERR_SECRET_STORE_UNSET,
            `${at} reads a key, and no store for adopted keys is named: add secrets.adopted or environments.${envName}.secrets.adopted.`,
            { path: at },
          );
        }
        continue;
      }
      for (const problem of validateSettingValue(entry.field, val)) {
        yield error(ERR_SETTING_INVALID_VALUE, `${at} (${settingKey}): ${problem}.`, { path: at });
      }
    }
  }

  // Check per-app variable clashes (e.g. a setting clashing with a grant or another setting) and
  // missing @required settings in every environment where each app is deployed.
  const reserved = new Set<string>([...RELEASE_VARIABLES, ...RECORDED_VARIABLES]);
  const checkedClashes = new Set<MetaData>();
  const checkedAppEnv = new Set<string>();
  const missingRequired = new Map<string, { envName: string; setting: string; envVar: string; apps: Set<string> }>();

  for (const pl of model.estate.placements()) {
    const app = pl.app;
    const envName = pl.deployment.environment.name;
    if (!checkedClashes.has(app)) {
      checkedClashes.add(app);
      const seen = new Map<string, string>();
      for (const v of contractVariables(app)) {
        const s = variableSetting(v);
        const source = s !== undefined ? s.setting : `the ${v.output} of ${v.of}`;
        if (reserved.has(v.name)) {
          yield error(
            ERR_NAMES_CLASH,
            `app "${nodeAddress(app)}" variable "${v.name}" comes from both ${source} and what says which release is running. Give the setting another @envName.`,
            { node: app },
          );
        }
        const first = seen.get(v.name);
        if (first === undefined) seen.set(v.name, source);
        else {
          yield error(
            ERR_NAMES_CLASH,
            `app "${nodeAddress(app)}" variable "${v.name}" comes from two sources: ${first} and ${source}. Give one of them another name.`,
            { node: app },
          );
        }
      }
    }

    const appEnvKey = `${envName}\u0000${nodeAddress(app)}`;
    if (checkedAppEnv.has(appEnvKey)) continue;
    checkedAppEnv.add(appEnvKey);

    const appAddr = nodeAddress(app);
    for (const group of appSettingsGroups(app)) touchGroup(envName, group, appAddr);
    const envBlock = envs[envName];
    for (const s of readAppSettings(app)) {
      if (s.secret || !s.required || s.default !== undefined) continue;
      const fromEnv = envBlock?.settings !== undefined && Object.hasOwn(envBlock.settings, s.setting) ? envBlock.settings[s.setting] : undefined;
      const fromApp = envBlock?.variables?.[appAddr] !== undefined && Object.hasOwn(envBlock.variables[appAddr]!, s.envName) ? envBlock.variables[appAddr]![s.envName] : undefined;
      if (fromEnv === undefined && fromApp === undefined) {
        const key = `${envName}\u0000${s.setting}`;
        let rec = missingRequired.get(key);
        if (rec === undefined) {
          rec = { envName, setting: s.setting, envVar: s.envName, apps: new Set() };
          missingRequired.set(key, rec);
        }
        rec.apps.add(appAddr);
      }
    }
  }

  for (const { envName, setting, envVar, apps } of missingRequired.values()) {
    const appList = [...apps].sort().map((a) => `"${a}"`).join(", ");
    const at = pointer(["environments", envName, "settings", setting]);
    yield error(
      ERR_SETTING_REQUIRED,
      `app ${appList} in environment "${envName}" requires setting "${setting}" (${envVar}), which has no @default and no value: add environments.${envName}.settings["${setting}"].`,
      { path: at },
    );
  }

  // Group-level cross-field validators per environment for every group touched or used there.
  for (const [envName, groups] of touchedGroupsByEnv) {
    const envSettings = envs[envName]?.settings ?? {};
    for (const [group, apps] of groups) {
      const groupKey = group.resolutionKey();
      const reported = new Set<string>();
      for (const appAddr of apps.size > 0 ? apps : [undefined]) {
        const own = appAddr === undefined ? {} : (envs[envName]?.variables?.[appAddr] ?? {});
        const effective = new Map<string, unknown>();
        const presentSecrets = new Set<string>();
        const unknownPresence = new Set<string>();
        let at = ["environments", envName, "settings"];
        for (const f of group.fields()) {
          const settingKey = `${groupKey}.${f.name}`;
          const secret = f.attr(FIELD_ATTR_SECRET) === true;
          if (secret) {
            unknownPresence.add(f.name);
            continue;
          }
          const envVar = settingEnvName(group, f);
          const fromApp = Object.hasOwn(own, envVar) ? own[envVar] : undefined;
          if (appAddr !== undefined && fromApp !== undefined) at = ["environments", envName, "variables", appAddr];
          const raw = fromApp ?? (Object.hasOwn(envSettings, settingKey) ? envSettings[settingKey] : undefined);
          if (raw !== undefined) {
            if (typeof raw === "object") presentSecrets.add(f.name);
            else effective.set(f.name, raw);
          } else {
            const def = f.attr(FIELD_ATTR_DEFAULT);
            if (def !== undefined) effective.set(f.name, def);
          }
        }
        for (const problem of validateSettingsGroup(group, effective, presentSecrets, unknownPresence)) {
          const message = `${at.join(".")} (${groupKey}): ${problem}.`;
          if (reported.has(message)) continue;
          reported.add(message);
          yield error(ERR_SETTING_INVALID_VALUE, message, { path: pointer(at) });
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Placement: which target each location means.
// ---------------------------------------------------------------------------------------------

/** One place a node is put: a location, in an environment, for a system. */
interface Site {
  /** The deployment or provision that names it. */
  readonly node: MetaData;
  readonly location: MetaData;
  readonly environment: MetaData;
  readonly system: MetaData;
}

type Placed = { readonly target: string } | { readonly unplaced: string } | { readonly ambiguous: readonly string[] };

/** How narrow a matching rule is; compared element by element, larger is narrower. */
function narrowness(rule: PlacementRule, model: Model): number[] {
  const loc = rule.location === undefined ? 0 : model.locations.get(rule.location).some((l) => l.subType === LOCATION_SUBTYPE_ZONE) ? 2 : 1;
  return [rule.environment !== undefined ? 1 : 0, rule.system !== undefined ? 1 : 0, rule.purpose !== undefined ? 1 : 0, loc];
}

function compare(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

function placeSite(site: Site, model: Model, settings: Settings): Placed {
  const region = regionOf(site.location);
  const purpose = purposeOf(site.environment);
  const matching = (settings.data.placement ?? []).filter((rule) => {
    if (rule.location !== undefined) {
      const named = model.locations.get(rule.location);
      if (!named.includes(site.location) && !named.includes(region)) return false;
    }
    if (rule.purpose !== undefined && rule.purpose !== purpose) return false;
    if (rule.environment !== undefined && !model.environments.get(rule.environment).includes(site.environment)) return false;
    if (rule.system !== undefined && !model.systems.get(rule.system).includes(site.system)) return false;
    return true;
  });
  if (matching.length === 0) return { unplaced: "no placement rule matches it" };
  const ranked = matching.map((rule) => ({ rule, rank: narrowness(rule, model) }));
  const top = ranked.reduce((best, r) => (compare(r.rank, best) > 0 ? r.rank : best), ranked[0]!.rank);
  const targets = [...new Set(ranked.filter((r) => compare(r.rank, top) === 0).map((r) => r.rule.target))];
  return targets.length === 1 ? { target: targets[0]! } : { ambiguous: targets };
}

/** The sites of every deployment and provision, in model order: each location, then a provision's witness. */
function sitesOf(estate: Estate): Site[] {
  const out: Site[] = [];
  for (const d of estate.deployments) {
    const system = systemOfDeployment(d);
    if (system === undefined) continue;
    for (const location of d.locations) out.push({ node: d.node, location, environment: d.environment, system });
  }
  for (const p of estate.provisions) {
    const system = p.resource.parent;
    if (system?.type !== TYPE_SYSTEM) continue;
    for (const location of [...p.locations, ...(p.witness !== undefined ? [p.witness] : [])]) {
      out.push({ node: p.node, location, environment: p.environment, system });
    }
  }
  return out;
}

function systemOfDeployment(d: Deployment): MetaData | undefined {
  const s = d.system ?? d.app?.parent;
  return s?.type === TYPE_SYSTEM ? s : undefined;
}

/** Each site's target, keyed by node and location; the findings placing them raised. */
interface Placements {
  readonly target: Map<MetaData, Map<MetaData, string>>;
  readonly findings: ModelRuleFinding[];
}

function place(model: Model, settings: Settings): Placements {
  const target = new Map<MetaData, Map<MetaData, string>>();
  const findings: ModelRuleFinding[] = [];
  // A target outside a jurisdiction is said once per node, environment, target and jurisdiction,
  // not once per location on it.
  const countryChecked = new Set<string>();
  const targets = settings.data.targets ?? {};
  const sites = sitesOf(model.estate);
  for (const site of sites) {
    const at = `${nodeAddress(site.location)} in environment "${site.environment.name}" for system "${nodeAddress(site.system)}"`;
    const placed = placeSite(site, model, settings);
    if ("unplaced" in placed) {
      findings.push(
        error(ERR_LOCATION_UNPLACED, `${where(site.node)} names ${at}, and ${placed.unplaced}. Add a placement rule that says which target it means.`, {
          node: site.node,
        }),
      );
      continue;
    }
    if ("ambiguous" in placed) {
      findings.push(
        error(
          ERR_PLACEMENT_AMBIGUOUS,
          `${where(site.node)} names ${at}, and the narrowest placement rules that match it name different targets: ${placed.ambiguous.map((t) => `"${t}"`).join(", ")}. Narrow one by environment, system or purpose.`,
          { node: site.node },
        ),
      );
      continue;
    }
    const t = targets[placed.target]!;
    if (site.location.subType === LOCATION_SUBTYPE_ZONE) {
      if (t.zones === undefined) {
        findings.push(
          warn(
            WARN_TARGET_NO_ZONES,
            `${where(site.node)} names zone ${at}, and target "${placed.target}" has no zones: it is one failure domain, so this runs in the region.`,
            { node: site.node },
          ),
        );
      } else if (!Object.hasOwn(t.zones, site.location.name)) {
        findings.push(
          error(
            ERR_LOCATION_UNPLACED,
            `${where(site.node)} names zone ${at}, and target "${placed.target}" has no zone "${site.location.name}" (it has ${Object.keys(t.zones).map((z) => `"${z}"`).join(", ")}).`,
            { node: site.node },
          ),
        );
        continue;
      }
    }
    const byLocation = target.get(site.node) ?? new Map<MetaData, string>();
    byLocation.set(site.location, placed.target);
    target.set(site.node, byLocation);
    const countryKey = `${nodeAddress(site.node)}|${nodeAddress(site.environment)}|${placed.target}|${nodeAddress(regionOf(site.location).parent ?? site.location)}`;
    if (!countryChecked.has(countryKey)) {
      countryChecked.add(countryKey);
      const outside = checkCountry(site, placed.target, settings);
      if (outside !== undefined) findings.push(outside);
    }
  }
  const environmentOf = new Map<MetaData, MetaData>();
  for (const site of sites) environmentOf.set(site.node, site.environment);
  findings.push(...checkSharedTargets(target, environmentOf));
  return { target, findings };
}

function checkCountry(site: Site, targetName: string, settings: Settings): ModelRuleFinding | undefined {
  const country = settings.data.targets![targetName]!.country;
  const jurisdiction = regionOf(site.location).parent;
  if (jurisdiction?.type !== TYPE_LOCATION || jurisdiction.subType !== LOCATION_SUBTYPE_JURISDICTION) return undefined;
  const purpose = purposeOf(site.environment);
  if (country === ANY_COUNTRY) {
    if (purpose !== undefined && ANY_COUNTRY_PURPOSES.includes(purpose)) return undefined;
  } else if (refList(jurisdiction, LOCATION_ATTR_COUNTRIES).includes(country)) {
    return undefined;
  }
  const why =
    country === ANY_COUNTRY
      ? `whose country is "any", which only a development or test environment may use (this one's purpose is ${purpose ?? "unstated"})`
      : `in country "${country}", which is not one of jurisdiction "${jurisdiction.name}"'s countries`;
  return error(
    ERR_TARGET_OUTSIDE_JURISDICTION,
    `${where(site.node)} names ${nodeAddress(site.location)} in environment "${site.environment.name}", placed on target "${targetName}" ${why}.`,
    { node: site.node },
  );
}

/**
 * Fault 7: two regions of one node on one target are one failure domain. Development and test
 * are exempt, as they are from the country rule: one laptop for every location of Development
 * is the design's own setup C.
 */
function checkSharedTargets(target: Map<MetaData, Map<MetaData, string>>, environmentOf: Map<MetaData, MetaData>): ModelRuleFinding[] {
  const out: ModelRuleFinding[] = [];
  for (const [node, byLocation] of target) {
    const purpose = purposeOf(environmentOf.get(node)!);
    if (purpose !== undefined && ANY_COUNTRY_PURPOSES.includes(purpose)) continue;
    const regionsByTarget = new Map<string, MetaData[]>();
    for (const [location, t] of byLocation) {
      const r = regionOf(location);
      const list = regionsByTarget.get(t) ?? [];
      if (!list.includes(r)) list.push(r);
      regionsByTarget.set(t, list);
    }
    for (const [t, regions] of regionsByTarget) {
      if (regions.length > 1) {
        out.push(
          error(
            ERR_REGIONS_SHARE_TARGET,
            `${where(node)} names ${regions.length} regions (${regions.map(nodeAddress).join(", ")}) that are all placed on target "${t}", so they are one failure domain: losing it loses every copy the model keeps apart. Place each region on a target of its own.`,
            { node },
          ),
        );
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Products.
// ---------------------------------------------------------------------------------------------


/**
 * Every app placed on a target in an environment, with the locations placed there: the placed
 * locations of its deployment whose region is in `pl.regions`, or the first of them alone for a
 * job that {@link runsAtFirstLocationOnly} (P9).
 */
function appsOnTargets(model: Model, placements: Placements): AppOnTarget[] {
  const apps: AppOnTarget[] = [];
  for (const pl of model.estate.placements()) {
    const byLocation = placements.target.get(pl.deployment.node);
    if (byLocation === undefined) continue;
    const d = pl.deployment;
    const byTarget = new Map<string, MetaData[]>();
    const locations = runsAtFirstLocationOnly(pl.app, d) ? d.locations.slice(0, 1) : [...byLocation.keys()];
    for (const location of locations) {
      const t = byLocation.get(location);
      if (t === undefined || !pl.regions.includes(regionOf(location))) continue;
      byTarget.set(t, [...(byTarget.get(t) ?? []), location]);
    }
    for (const [target, locations] of byTarget) {
      apps.push({ app: pl.app, environment: pl.deployment.environment, target, deployment: pl.deployment.node, locations });
    }
  }
  return apps;
}

/** Every resource kept on a target: each provision's copies, and each resource an app uses where it runs. */
function keptOf(model: Model, placements: Placements, apps: readonly AppOnTarget[] = appsOnTargets(model, placements)): ResourceOnTarget[] {
  const out = new Map<string, ResourceOnTarget>();
  const add = (u: ResourceOnTarget): void => {
    const key = `${nodeAddress(u.resource)}|${nodeAddress(u.environment)}|${u.target}`;
    if (!out.has(key)) out.set(key, u);
  };
  for (const p of model.estate.provisions) {
    for (const location of p.locations) {
      const t = placements.target.get(p.node)?.get(location);
      if (t !== undefined) add({ resource: p.resource, environment: p.environment, target: t, provision: p });
    }
  }
  for (const a of apps) {
    const used = usesOf(a.app).map((u) => u.resource);
    for (const location of a.locations) {
      for (const resource of used) {
        const provision = model.estate.provisions.find(
          (v) => v.resource === resource && v.environment === a.environment && v.regions.includes(regionOf(location)),
        );
        add({ resource, environment: a.environment, target: a.target, ...(provision !== undefined ? { provision } : {}) });
      }
    }
  }
  return [...out.values()];
}

function productOf(use: ResourceOnTarget, settings: Settings): string | undefined {
  const env = envRef(use.environment);
  const r = resolveResource(settings, {
    kind: use.resource.subType,
    target: use.target,
    resource: nodeAddress(use.resource),
    ...(env !== undefined ? { environment: env } : {}),
    ...(use.provision !== undefined ? { provision: use.provision.node.name } : {}),
  });
  const p = r.values.get("product")?.value;
  return typeof p === "string" ? p : undefined;
}

/** What a provision asks of its product, or undefined when it asks for one plain copy per site. */
function demandOf(p: Provision): ProductCapability | undefined {
  const replication = p.node.attr(PROVISION_ATTR_REPLICATION);
  if (replication === REPLICATION_MULTI_WRITER && p.node.attr(PROVISION_ATTR_CONSISTENCY) === CONSISTENCY_STRONG) {
    return p.regions.length > 1 ? "strongRegions" : "strongZones";
  }
  if (replication === REPLICATION_STANDBY && p.regions.length > 1) return "standbyRegions";
  return undefined;
}

/** The protocols the bindings of the APIs `resource` carries pin. */
function pinnedProtocols(resource: MetaData): string[] {
  const out: string[] = [];
  for (const raw of refList(resource, RESOURCE_ATTR_CARRIES)) {
    const api = resolveIn(resource, RESOURCE_ATTR_CARRIES, raw, [TYPE_API]);
    if (api?.type !== TYPE_API) continue;
    // ADR-0039: resolving, the operations and bindings the API effectively holds.
    for (const op of api.children().filter((c) => c.type === TYPE_OPERATION)) {
      for (const b of op.children().filter((c) => c.type === TYPE_BINDING && c.subType === BINDING_SUBTYPE_MESSAGING)) {
        const p = b.attr(BINDING_ATTR_PROTOCOL);
        if (typeof p === "string" && !out.includes(p)) out.push(p);
      }
    }
  }
  return out;
}

function checkProducts(model: Model, settings: Settings, placements: Placements, apps: readonly AppOnTarget[]): ModelRuleFinding[] {
  const findings: ModelRuleFinding[] = [];
  const unset = new Map<string, { platform: string; kind: string; resources: MetaData[] }>();
  const reported = new Set<string>();
  const once = (key: string): boolean => (reported.has(key) ? false : (reported.add(key), true));
  const pinned = new Map<MetaData, string[]>();
  const pinnedBy = (resource: MetaData): string[] => {
    let p = pinned.get(resource);
    if (p === undefined) pinned.set(resource, (p = pinnedProtocols(resource)));
    return p;
  };
  for (const use of keptOf(model, placements, apps)) {
    const platform = settings.data.targets![use.target]!.platform;
    const kind = use.resource.subType;
    const product = productOf(use, settings);
    if (product === undefined && kind === RESOURCE_SUBTYPE_VOLUME) {
      // The target's own disk: nothing to choose, unless the provision asks more than one disk gives.
      const asked = use.provision !== undefined ? demandOf(use.provision) : undefined;
      if (asked !== undefined && once(`cannot|${nodeAddress(use.provision!.node)}|`)) {
        findings.push(
          error(
            ERR_PRODUCT_CANNOT,
            `${where(use.provision!.node)} asks for ${CAPABILITY_TEXT[asked]}, and on target "${use.target}" volume "${nodeAddress(use.resource)}" has no product, so it is the target's own disk, which does not replicate. Choose a product that does (resources.${nodeAddress(use.resource)}.product), or change what the model asks; a setup never falls back to less.`,
            { node: use.provision!.node },
          ),
        );
      }
      continue;
    }
    if (product === undefined) {
      const key = `${platform}|${kind}`;
      const entry = unset.get(key) ?? { platform, kind, resources: [] };
      if (!entry.resources.includes(use.resource)) entry.resources.push(use.resource);
      unset.set(key, entry);
      continue;
    }
    const facts = productFacts(product);
    const demand = use.provision !== undefined ? demandOf(use.provision) : undefined;
    if (demand !== undefined && !(facts?.can ?? []).includes(demand) && once(`cannot|${nodeAddress(use.provision!.node)}|${product}`)) {
      const known =
        facts === undefined ? `"${product}", which this check does not know, so it cannot show the product offers it` : `"${product}", which does not offer it`;
      findings.push(
        error(
          ERR_PRODUCT_CANNOT,
          `${where(use.provision!.node)} asks for ${CAPABILITY_TEXT[demand]}, and on target "${use.target}" resource "${nodeAddress(use.resource)}" is given product ${known}. Choose a product that does (resources.${nodeAddress(use.resource)}.product), or change what the model asks; a setup never falls back to less.`,
          { node: use.provision!.node },
        ),
      );
    }
    for (const protocol of pinnedBy(use.resource)) {
      if ((facts?.protocols ?? []).includes(protocol) || !once(`protocol|${nodeAddress(use.resource)}|${product}|${protocol}`)) continue;
      const speaks = facts?.protocols === undefined ? "which this check does not know to speak any messaging protocol" : `which speaks ${facts.protocols.join(", ")}`;
      findings.push(
        error(
          ERR_PRODUCT_PROTOCOL_MISMATCH,
          `resource "${nodeAddress(use.resource)}" carries an API whose binding.messaging pins protocol "${protocol}", and on target "${use.target}" it is given product "${product}", ${speaks}.`,
          { node: use.resource },
        ),
      );
    }
    if (facts?.limitation !== undefined && once(`limitation|${nodeAddress(use.resource)}|${product}`)) {
      findings.push(
        warn(WARN_PRODUCT_LIMITATION, `resource "${nodeAddress(use.resource)}" is given product "${product}": ${facts.limitation}.`, {
          node: use.resource,
        }),
      );
    }
  }
  const unsetFindings: ModelRuleFinding[] = [];
  for (const { platform, kind, resources } of unset.values()) {
    unsetFindings.push(
      error(
        ERR_PRODUCT_UNSET,
        `platform "${platform}" keeps ${kind} resources (${resources.map((r) => `"${nodeAddress(r)}"`).join(", ")}), and no product is set for them: add resourceDefaults.${platform}.${kind}.product, or a product for each resource under resources.`,
        { path: pointer(["resourceDefaults", platform, kind]) },
      ),
    );
  }
  return [...unsetFindings, ...findings];
}

// ---------------------------------------------------------------------------------------------
// Volumes.
// ---------------------------------------------------------------------------------------------

/** Mount paths a container cannot have, and two volumes of one app on one path, each settings key once. */
function* checkMountPaths(model: Model, settings: Settings, placements: Placements, apps: readonly AppOnTarget[]): Iterable<ModelRuleFinding> {
  const reported = new Set<string>();
  const found = function* (problems: readonly { message: string; path?: readonly string[] }[], node: MetaData): Iterable<ModelRuleFinding> {
    for (const p of problems) {
      if (reported.has(p.message)) continue;
      reported.add(p.message);
      yield error(ERR_SETTING_INVALID_VALUE, `${p.message}.`, p.path === undefined ? { node } : { path: pointer(p.path) });
    }
  };
  const kept = keptOf(model, placements, apps).filter((u) => u.resource.subType === RESOURCE_SUBTYPE_VOLUME);
  // Every kept volume, so the path of one no app uses yet is checked too.
  for (const use of kept) {
    const setting = mountPathSetting(settings, use.resource, use.environment, use.target, use.provision?.node.name);
    const problem = setting === undefined ? undefined : mountPathProblem(use.resource, setting);
    if (problem !== undefined) yield* found([problem], use.resource);
  }
  for (const a of apps) {
    const provisions = new Map(
      kept.flatMap((u) =>
        u.environment === a.environment && u.target === a.target && u.provision !== undefined ? [[nodeAddress(u.resource), u.provision.node.name] as const] : [],
      ),
    );
    yield* found(readVolumeMounts({ app: a.app, environment: a.environment, target: a.target, provisions }, settings).problems, a.app);
  }
}

/**
 * ERR_VOLUME_SPLIT: a volume with no product is a directory of one host, so apps sharing one copy
 * of it are on one target. A copy is one per provision, or per location a `replication: none`
 * provision lists; without a provision, one per region the volume is used in.
 */
function checkVolumeSplit(model: Model, settings: Settings, placements: Placements, apps: readonly AppOnTarget[]): ModelRuleFinding[] {
  interface Copy {
    readonly volume: MetaData;
    readonly environment: MetaData;
    readonly byTarget: Map<string, Set<string>>;
  }
  const copies = new Map<string, Copy>();
  for (const a of apps) {
    for (const { resource } of usesOf(a.app)) {
      if (resource.subType !== RESOURCE_SUBTYPE_VOLUME) continue;
      for (const location of a.locations) {
        const region = regionOf(location);
        const provision = model.estate.provisions.find((v) => v.resource === resource && v.environment === a.environment && v.regions.includes(region));
        const use: ResourceOnTarget = { resource, environment: a.environment, target: a.target, ...(provision !== undefined ? { provision } : {}) };
        if (productOf(use, settings) !== undefined) continue;
        // What one disk cannot do is ERR_PRODUCT_CANNOT, said already.
        if (provision !== undefined && demandOf(provision) !== undefined) continue;
        const replication = provision?.node.attr(PROVISION_ATTR_REPLICATION);
        const site =
          provision === undefined || replication === undefined
            ? region
            : replication === REPLICATION_NONE
              ? (provision.locations.find((l) => l === location) ?? region)
              : undefined;
        const key = [a.environment, resource, provision?.node, site].map((n) => (n === undefined ? "" : nodeAddress(n))).join("|");
        const copy = copies.get(key) ?? { volume: resource, environment: a.environment, byTarget: new Map<string, Set<string>>() };
        copies.set(key, copy);
        const on = copy.byTarget.get(a.target) ?? new Set<string>();
        copy.byTarget.set(a.target, on.add(nodeAddress(a.app)));
      }
    }
  }
  return [...copies.values()]
    .filter((c) => c.byTarget.size > 1)
    .map(({ volume, environment, byTarget }) =>
      error(
        ERR_VOLUME_SPLIT,
        `in environment "${environment.name}" the apps that share volume "${nodeAddress(volume)}" are on ${byTarget.size} targets: ${[...byTarget].map(([t, on]) => `${[...on].map((x) => `"${x}"`).join(", ")} on "${t}"`).join("; ")}. The volume has no product, so each target keeps a disk of its own and neither sees the other's files. Place the apps on one target, or, when separate copies are meant, write a provision.resource for the volume with replication: none that lists each location.`,
        { node: volume },
      ),
    );
}

// ---------------------------------------------------------------------------------------------
// Secret stores.
// ---------------------------------------------------------------------------------------------

function checkSecrets(model: Model, settings: Settings, placements: Placements): ModelRuleFinding[] {
  const findings: ModelRuleFinding[] = [];
  const inUse = [...new Set([...placements.target.values()].flatMap((m) => [...m.values()]))];
  const missing = new Map<string, string[]>();
  for (const t of inUse) {
    if (resolveGeneratedStore(settings, t) !== undefined) continue;
    const platform = settings.data.targets![t]!.platform;
    missing.set(platform, [...(missing.get(platform) ?? []), t]);
  }
  for (const [platform, targets] of missing) {
    findings.push(
      error(
        ERR_SECRET_STORE_UNSET,
        `platform "${platform}" is in use (targets ${targets.map((t) => `"${t}"`).join(", ")}) and no store keeps the credentials generated for it: add secrets.generated.${platform}, or a store per target under secrets.targets.`,
        { path: pointer(["secrets", "generated", platform]) },
      ),
    );
  }
  const environments = model.environmentBlocks.keys();
  const adoptedUnset =
    resolveAdoptedStore(settings) === undefined &&
    (environments.length === 0 || environments.some((e) => resolveAdoptedStore(settings, e) === undefined));
  // A credential whose settings name its own store needs no store for adopted keys.
  const adopting = model.adopting.filter((a) => credentialSetting(a.credential, settings).store === undefined);
  let reportedAdopted = false;
  if (adopting.length > 0 && adoptedUnset) {
    reportedAdopted = true;
    const { node: first, credential } = adopting[0]!;
    findings.push(
      error(
        ERR_SECRET_STORE_UNSET,
        `the model presents ${adopting.length === 1 ? "a declared credential" : `${adopting.length} declared credentials`} (first: ${where(first)} in "${nodeAddress(first.name !== "" ? first : (first.parent ?? first))}", @credential "${nodeAddress(credential)}"), and no store for adopted keys is named: add secrets.adopted, or environments.<Env>.secrets.adopted for every environment, or a store for the credential at credentials."${nodeAddress(credential)}".store.`,
        { path: pointer(["secrets", "adopted"]) },
      ),
    );
  } else if (model.heldTokenAdopting.length > 0 && adoptedUnset) {
    reportedAdopted = true;
    const { role, token } = model.heldTokenAdopting[0]!;
    findings.push(
      error(
        ERR_SECRET_STORE_UNSET,
        `role "${nodeAddress(role)}" holds token "${nodeAddress(token)}" (@holds), whose secret is generated by the token's owning system and copied by a person into the adopted store, and no store for adopted keys is named: add secrets.adopted, or environments.<Env>.secrets.adopted for every environment.`,
        { path: pointer(["secrets", "adopted"]) },
      ),
    );
  }
  if (!reportedAdopted) {
    for (const pl of model.estate.placements()) {
      const envName = pl.deployment.environment.name;
      if (resolveAdoptedStore(settings, envName) !== undefined) continue;
      const secret = readAppSettings(pl.app).find((s) => s.secret);
      if (secret !== undefined) {
        findings.push(
          error(
            ERR_SECRET_STORE_UNSET,
            `app "${nodeAddress(pl.app)}" in environment "${envName}" reads @secret setting "${secret.setting}" (${secret.envName}), and no store for adopted keys is named: add secrets.adopted or environments.${envName}.secrets.adopted.`,
            { path: pointer(["secrets", "adopted"]) },
          ),
        );
        break;
      }
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// WARN_IMAGE_NOT_PINNED
// ---------------------------------------------------------------------------------------------

/** Which key is given decides, never what a tag looks like: any tag can be moved. */
function* checkPinned(model: Model, settings: Settings): Iterable<ModelRuleFinding> {
  const seen = new Set<string>();
  for (const { app, deployment } of model.estate.placements()) {
    const { environment } = deployment;
    const env = envRef(environment);
    if (env?.purpose !== PRODUCTION) continue;
    const values = resolveApp(settings, { app: nodeAddress(app), environment: env });
    const tag = values.get(SETTING_TAG);
    if (tag === undefined || values.has(SETTING_DIGEST) || readBuild(app)?.repository === undefined) continue;
    const key = `${environment.resolutionKey()} ${nodeAddress(app)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const message = `${nodeAddress(app)} in ${environment.name} runs its image by the tag ${JSON.stringify(tag.value)}, which can be moved to another image: give the image's digest (${SETTING_DIGEST}), or leave both out and the deploy script runs the digest of the tag it is given`;
    yield (isOn(values, SETTING_REQUIRE_IMAGE_DIGEST) ? error : warn)(WARN_IMAGE_NOT_PINNED, message, tag.path === undefined ? { node: app } : { path: pointer(tag.path) });
  }
}

// ---------------------------------------------------------------------------------------------
// What runs on each target: the placement above, read by a platform emitter.
// ---------------------------------------------------------------------------------------------

/** One app run on one target in one environment, through one deployment, at the locations placed there. */
export interface AppOnTarget {
  readonly app: MetaData;
  readonly environment: MetaData;
  readonly target: string;
  /** The deployment.system or deployment.app that places it. */
  readonly deployment: MetaData;
  /** The deployment's locations placed on this target, in model order. */
  readonly locations: readonly MetaData[];
}

/** One resource kept on one target in one environment, and the provision that says how, if any. */
export interface ResourceOnTarget {
  readonly resource: MetaData;
  readonly environment: MetaData;
  readonly target: string;
  /** The written provision whose copy this is; absent for a provision derived by rule P3. */
  readonly provision?: Provision;
}

/** What the estate runs on each target, read through the settings' placement. */
export interface EstateTargets {
  readonly apps: readonly AppOnTarget[];
  /** Every resource kept on a target: each provision's copies, and each resource an app uses where it runs. */
  readonly resources: readonly ResourceOnTarget[];
}

/**
 * What runs where, under `settings`: every app and every kept resource with its target, from the
 * same placement the settings rules check. A location the rules cannot place (no rule, two
 * targets, a zone the target lacks) places nothing; `settingsFindings` reports it.
 */
export function estateTargets(root: MetaRoot, settings: Settings): EstateTargets {
  const model = new Model(root, new Estate(root));
  const placements = place(model, settings);
  const apps = appsOnTargets(model, placements);
  return { apps, resources: keptOf(model, placements, apps) };
}

// ---------------------------------------------------------------------------------------------
// WARN_SETTING_UNREAD: every key in open blocks must be read by delivery or an installed generator.
// ---------------------------------------------------------------------------------------------

const FIXED_TARGET_KEYS = ["platform", "country", "region", "zones"] as const;
const FIXED_PLATFORM_KEYS = ["emitter"] as const;
const FIXED_STORE_KEYS = ["product"] as const;

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const curr = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr.push(Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost));
    }
    prev = curr;
  }
  return prev[n]!;
}

/** The closest key in `known` to `key` (case-insensitive distance, then exact, then name order). */
function nearestKey(key: string, known: readonly string[]): string | undefined {
  if (known.length === 0) return undefined;
  const lower = key.toLowerCase();
  let best: string | undefined;
  let bestLowerDist = Infinity;
  let bestExactDist = Infinity;
  for (const candidate of [...new Set(known)].sort()) {
    const ld = levenshtein(lower, candidate.toLowerCase());
    const ed = levenshtein(key, candidate);
    if (ld < bestLowerDist || (ld === bestLowerDist && ed < bestExactDist)) {
      best = candidate;
      bestLowerDist = ld;
      bestExactDist = ed;
    }
  }
  return best;
}

function* checkUnreadKeys(
  model: Model,
  settings: Settings,
  placements: Placements,
  installed: readonly SettingsKeys[],
  apps: readonly AppOnTarget[],
): Iterable<ModelRuleFinding> {
  const d = settings.data;
  const emitterOfTarget = (t: string): string | undefined => {
    const p = d.targets?.[t]?.platform;
    return p === undefined ? undefined : d.platforms?.[p]?.emitter;
  };
  const matching = (emitters: ReadonlySet<string>): readonly SettingsKeys[] =>
    installed.filter((g) => g.emitter === undefined || emitters.has(g.emitter));
  const bySingleEmitter = (emitter: string | undefined): readonly SettingsKeys[] =>
    installed.filter((g) => g.emitter === undefined || (emitter !== undefined && g.emitter === emitter));

  const appEmitters = new Map<MetaData, Set<string>>();
  const appEnvEmitters = new Map<string, Set<string>>();
  const purposeAppEmitters = new Map<SettingsPurpose, Set<string>>();
  for (const a of apps) {
    const em = emitterOfTarget(a.target);
    if (em === undefined) continue;
    const env = a.environment;
    const purpose = purposeOf(env);
    let s = appEmitters.get(a.app);
    if (s === undefined) appEmitters.set(a.app, (s = new Set()));
    s.add(em);
    const ek = `${env.name}\u0000${nodeAddress(a.app)}`;
    let se = appEnvEmitters.get(ek);
    if (se === undefined) appEnvEmitters.set(ek, (se = new Set()));
    se.add(em);
    if (purpose !== undefined) {
      let sp = purposeAppEmitters.get(purpose);
      if (sp === undefined) purposeAppEmitters.set(purpose, (sp = new Set()));
      sp.add(em);
    }
  }

  const resEmitters = new Map<MetaData, Set<string>>();
  const resEnvEmitters = new Map<string, Set<string>>();
  const provEmitters = new Map<string, Set<string>>();
  const purposeKindEmitters = new Map<string, Set<string>>();
  for (const use of keptOf(model, placements, apps)) {
    const em = emitterOfTarget(use.target);
    if (em === undefined) continue;
    let sr = resEmitters.get(use.resource);
    if (sr === undefined) resEmitters.set(use.resource, (sr = new Set()));
    sr.add(em);
    const rk = `${use.environment.name}\u0000${nodeAddress(use.resource)}`;
    let sre = resEnvEmitters.get(rk);
    if (sre === undefined) resEnvEmitters.set(rk, (sre = new Set()));
    sre.add(em);
    if (use.provision !== undefined) {
      const pk = `${use.environment.name}\u0000${use.provision.node.name}`;
      let sp = provEmitters.get(pk);
      if (sp === undefined) provEmitters.set(pk, (sp = new Set()));
      sp.add(em);
    }
    const purpose = purposeOf(use.environment);
    if (purpose !== undefined) {
      const pkk = `${purpose}\u0000${use.resource.subType}`;
      let spk = purposeKindEmitters.get(pkk);
      if (spk === undefined) purposeKindEmitters.set(pkk, (spk = new Set()));
      spk.add(em);
    }
  }

  const checkBlock = (
    record: Record<string, unknown> | undefined,
    basePath: readonly string[],
    known: readonly string[],
  ): ModelRuleFinding[] => {
    if (record === undefined) return [];
    const allowed = new Set(known);
    const out: ModelRuleFinding[] = [];
    for (const key of Object.keys(record).sort()) {
      if (allowed.has(key)) continue;
      const at = [...basePath, key];
      const file = settings.originOf(at) ?? settings.files[0] ?? "(settings)";
      const nearest = nearestKey(key, known);
      const hint = nearest === undefined ? "" : `; nearest known key: "${nearest}"`;
      out.push(
        warn(
          WARN_SETTING_UNREAD,
          `${file}: ${pointer(at)} sets "${key}", which no installed generator reads${hint}.`,
          { path: pointer(at) },
        ),
      );
    }
    return out;
  };

  const appKnown = (emitters: ReadonlySet<string>): string[] => [
    ...(DELIVERY_SETTINGS_KEYS.app ?? []),
    ...matching(emitters).flatMap((g) => g.app ?? []),
  ];
  const resKnown = (emitters: ReadonlySet<string>): string[] => [
    ...(DELIVERY_SETTINGS_KEYS.resource ?? []),
    ...matching(emitters).flatMap((g) => g.resource ?? []),
  ];
  const allInstalledEmitters = new Set(installed.flatMap((g) => (g.emitter === undefined ? [] : [g.emitter])));

  for (const [name, target] of Object.entries(d.targets ?? {})) {
    const em = d.platforms?.[target.platform]?.emitter;
    const known = [...FIXED_TARGET_KEYS, ...bySingleEmitter(em).flatMap((g) => g.target ?? [])];
    yield* checkBlock(target, ["targets", name], known);
  }
  for (const [name, platform] of Object.entries(d.platforms ?? {})) {
    const known = [...FIXED_PLATFORM_KEYS, ...bySingleEmitter(platform.emitter).flatMap((g) => g.platform ?? [])];
    yield* checkBlock(platform, ["platforms", name], known);
  }
  for (const [platform, kinds] of Object.entries(d.resourceDefaults ?? {})) {
    const em = d.platforms?.[platform]?.emitter;
    const known = [...(DELIVERY_SETTINGS_KEYS.resource ?? []), ...bySingleEmitter(em).flatMap((g) => g.resource ?? [])];
    for (const [kind, block] of Object.entries(kinds)) {
      yield* checkBlock(block, ["resourceDefaults", platform, kind], known);
    }
  }
  for (const [appAddr, block] of Object.entries(d.apps ?? {})) {
    const node = model.apps.get(appAddr)[0];
    if (node === undefined) continue;
    yield* checkBlock(block, ["apps", appAddr], appKnown(appEmitters.get(node) ?? new Set()));
  }
  for (const [resAddr, block] of Object.entries(d.resources ?? {})) {
    const node = model.resources.get(resAddr)[0];
    if (node === undefined) continue;
    yield* checkBlock(block, ["resources", resAddr], resKnown(resEmitters.get(node) ?? new Set()));
  }
  for (const [purpose, block] of Object.entries(d.purposes ?? {})) {
    if (block === undefined) continue;
    const p = purpose as SettingsPurpose;
    const appPlain: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(block)) {
      if (typeof v === "object" && v !== null) {
        const emitters = purposeKindEmitters.get(`${p}\u0000${k}`) ?? allInstalledEmitters;
        yield* checkBlock(v as Record<string, unknown>, ["purposes", purpose, k], resKnown(emitters));
      } else {
        appPlain[k] = v;
      }
    }
    const emitters = purposeAppEmitters.get(p) ?? allInstalledEmitters;
    yield* checkBlock(appPlain, ["purposes", purpose], appKnown(emitters));
  }
  for (const [envName, env] of Object.entries(d.environments ?? {})) {
    if (!model.environmentBlocks.has(envName)) continue;
    for (const [appAddr, block] of Object.entries(env.apps ?? {})) {
      if (!model.apps.has(appAddr)) continue;
      yield* checkBlock(block, ["environments", envName, "apps", appAddr], appKnown(appEnvEmitters.get(`${envName}\u0000${appAddr}`) ?? new Set()));
    }
    for (const [resAddr, block] of Object.entries(env.resources ?? {})) {
      if (!model.resources.has(resAddr)) continue;
      yield* checkBlock(block, ["environments", envName, "resources", resAddr], resKnown(resEnvEmitters.get(`${envName}\u0000${resAddr}`) ?? new Set()));
    }
    for (const [provName, block] of Object.entries(env.provisions ?? {})) {
      if (!model.provisions.has(provName)) continue;
      yield* checkBlock(block, ["environments", envName, "provisions", provName], resKnown(provEmitters.get(`${envName}\u0000${provName}`) ?? new Set()));
    }
  }
  const declaredStoreProducts = new Map<string, Set<string>>();
  for (const g of installed) {
    for (const [product, keys] of Object.entries(g.stores ?? {})) {
      let s = declaredStoreProducts.get(product);
      if (s === undefined) declaredStoreProducts.set(product, (s = new Set()));
      for (const k of keys) s.add(k);
    }
  }
  for (const [storeName, store] of Object.entries(d.secrets?.stores ?? {})) {
    const productKeys = declaredStoreProducts.get(store.product);
    if (productKeys === undefined) continue;
    yield* checkBlock(store, ["secrets", "stores", storeName], [...FIXED_STORE_KEYS, ...productKeys]);
  }
}

/**
 * Every settings finding over `root`, in order: names, variables, placement, products, secret
 * stores, pinned images, and (when installed generators' `settingsKeys` are provided) keys no
 * installed generator reads. Empty without settings.
 */
export function settingsFindings(
  root: MetaRoot,
  settings: Settings | undefined,
  settingsKeys?: readonly SettingsKeys[],
): ModelRuleFinding[] {
  if (settings === undefined) return [];
  const model = new Model(root, new Estate(root));
  const placements = place(model, settings);
  const apps = appsOnTargets(model, placements);
  return [
    ...checkNames(model, settings),
    ...checkVariables(model, settings, placements, apps),
    ...checkEnvironmentSettings(model, settings),
    ...placements.findings,
    ...checkProducts(model, settings, placements, apps),
    ...checkMountPaths(model, settings, placements, apps),
    ...checkVolumeSplit(model, settings, placements, apps),
    ...checkSecrets(model, settings, placements),
    ...checkPinned(model, settings),
    ...(settingsKeys === undefined ? [] : checkUnreadKeys(model, settings, placements, settingsKeys, apps)),
  ];
}

/** The settings rules as one model rule, registered by the delivery provider. */
export const settingsRule: ModelRule = {
  id: "settings",
  description:
    "ADR-0070's settings rules: keys that name nothing, locations with no target or two, regions sharing a target, targets outside their jurisdiction, products that are unset, cannot do what a provision asks or do not speak a pinned protocol, volumes mounted where they cannot be or split over two targets, secret stores that are unset, production images run by a tag, and settings keys no installed generator reads.",
  check: (root, context) => settingsFindings(root, settingsOf(context), settingsKeysOf(context)),
};
