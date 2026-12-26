// Settings: tier 3 of the systems design (ADR-0070, calls 5 and 13).
//
// The model says WHAT runs and is kept, in which environment, at which locations. Everything a
// platform needs beyond that — which platform, which product and version, which size, which
// secret store — is a setting. Settings live in their own file, `.metaobjects/settings.json`,
// beside `config.json` and never inside it: only TypeScript reads settings, so no other port's
// config reader changes (ADR-0070, "Settings live in a separate settings file").
//
// A settings file may `extends` another (a shared estate file), and that one may extend a third.
// The files merge key by key, the extending file winning, so a fleet-wide upgrade is one line in
// the shared file. On top of the merged file, a value for one node is resolved through the layers
// below, lowest first; each answer says which layer, and which file, it came from:
//
//   1. generator   — the default a generator passes in
//   2. resourceDefaults.<platform>.<kind>   (resources: product and version)
//   3. resources.<resource> / apps.<app>    (one resource or one app across every environment)
//   4. purposes.<purpose>                   (sizes and counts for every environment of that purpose)
//   5. environments.<environment>.apps|resources|provisions.<node name>   (one environment, one node;
//                                            for a resource, its provision wins over the resource block)
//
// Which target a LOCATION means is `placement`: rules this module checks the shape of, and the
// delivery pack's settings rule reads against the model (it knows what a location, a system and an
// environment are). The file-transport products (`fileTransports`) belong to a later change; the
// block is accepted so a complete settings file loads.

import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve as resolvePath } from "node:path";
import { z } from "zod";

/** The settings file's basename, in the project's `.metaobjects/` directory. */
export const SETTINGS_FILE = "settings.json";

/** The closed set of environment purposes (ADR-0070, call 4: `environment.stage @purpose`). */
export const SETTINGS_PURPOSES = ["production", "staging", "test", "development"] as const;
export type SettingsPurpose = (typeof SETTINGS_PURPOSES)[number];

/** Whether a generator creates a resource (`create`, the default) or wires an existing one (`existing`). */
export const PROVISION_CREATE = "create";
export const PROVISION_EXISTING = "existing";
export const PROVISION_MODES = [PROVISION_CREATE, PROVISION_EXISTING] as const;
export type ProvisionMode = (typeof PROVISION_MODES)[number];

/** Reserved settings keys shared across every deploy pack. */
export const SETTING_PROVISION = "provision";
export const SETTING_RESOURCE_NAME = "name";
export const SETTING_BACKUP_SCHEDULE = "backupSchedule";
export const SETTING_BACKUP_DAYS = "backupDays";
export const SETTING_CONSUMER_GROUP = "consumerGroup";

/**
 * The open settings keys one generator reads from `.metaobjects/settings.json`.
 * Each pack declares this once from its own constants and attaches it to its generator;
 * `meta verify` collects every installed generator's declaration so no key is ignored in silence.
 */
export interface SettingsKeys {
  /** The `platforms.<p>.emitter` value this generator handles, when it is a platform emitter. */
  readonly emitter?: string;
  /** Extra keys read on `targets.<name>` (beyond `platform`, `country`, `region`, `zones`). */
  readonly target?: readonly string[];
  /** Extra keys read on `platforms.<name>` (beyond `emitter`). */
  readonly platform?: readonly string[];
  /** Keys read on an app (`apps.<app>`, `purposes.<p>`, `environments.<Env>.apps.<app>`). */
  readonly app?: readonly string[];
  /** Keys read on a resource (`resourceDefaults.<p>.<k>`, `resources.<r>`, `purposes.<p>.<k>`, `environments.<Env>.resources.<r>`, `environments.<Env>.provisions.<prov>`). */
  readonly resource?: readonly string[];
  /** Extra keys read on `secrets.stores.<name>`, keyed by store `product`. */
  readonly stores?: Readonly<Record<string, readonly string[]>>;
}

/** The codes a settings failure carries. Settings are read by TypeScript only, so these are not loader codes. */
export const SETTINGS_ERROR_CODES = [
  "ERR_SETTINGS_INVALID",
  "ERR_SETTINGS_EXTENDS_NOT_FOUND",
  "ERR_SETTINGS_EXTENDS_CYCLE",
  "ERR_SETTINGS_UNKNOWN_PLATFORM",
  "ERR_SETTINGS_UNKNOWN_TARGET",
  "ERR_SETTINGS_UNKNOWN_STORE",
] as const;
export type SettingsErrorCode = (typeof SETTINGS_ERROR_CODES)[number];

export class SettingsError extends Error {
  readonly code: SettingsErrorCode;
  constructor(code: SettingsErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
    this.name = "SettingsError";
  }
}

// ---------------------------------------------------------------------------------------------
// The schema. Strict wherever the design fixes the keys; open (a catch-all of plain values)
// where a platform or product names its own (an Amazon `account`, a Railway `project`, an
// `instanceClass`). A nested object is a typo trap, so open records hold scalars only, except
// where the design nests one level (a purpose's per-kind block).
// ---------------------------------------------------------------------------------------------

const Name = z.string().min(1);

/** A plain setting value: what a size, count, flag or identifier can be. */
const SettingValue = z.union([z.string(), z.number(), z.boolean()]);
export type SettingValue = z.infer<typeof SettingValue>;

/** What an environment variable may be called. */
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const VARIABLE_NAME_TEXT = "an environment variable's name has letters, digits and _, and does not start with a digit";

const PHYSICAL_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/** A node's settings: a flat record of plain values (`replicas`, `memoryMb`, `instanceClass`). */
const NodeSettings = z.record(Name, SettingValue);

/** Reserved resource keys: checked on every block that can hold resource settings. */
function checkResourceSettings(record: Record<string, unknown>, ctx: z.RefinementCtx): void {
  if (Object.hasOwn(record, "backup")) {
    ctx.addIssue({
      code: "custom",
      path: ["backup"],
      message: `"backup" was renamed to "${SETTING_BACKUP_SCHEDULE}" (a five-field cron expression in UTC)`,
    });
  }
  if (Object.hasOwn(record, "keepBackups")) {
    ctx.addIssue({
      code: "custom",
      path: ["keepBackups"],
      message: `"keepBackups" was renamed to "${SETTING_BACKUP_DAYS}" (how many days backups are kept)`,
    });
  }
  if (Object.hasOwn(record, SETTING_PROVISION)) {
    const v = record[SETTING_PROVISION];
    if (v !== PROVISION_CREATE && v !== PROVISION_EXISTING) {
      ctx.addIssue({
        code: "custom",
        path: [SETTING_PROVISION],
        message: `${SETTING_PROVISION} must be "${PROVISION_CREATE}" or "${PROVISION_EXISTING}" (got ${JSON.stringify(v)})`,
      });
    }
  }
  if (Object.hasOwn(record, SETTING_BACKUP_DAYS)) {
    const v = record[SETTING_BACKUP_DAYS];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
      ctx.addIssue({
        code: "custom",
        path: [SETTING_BACKUP_DAYS],
        message: `${SETTING_BACKUP_DAYS} must be a whole number, 0 or more`,
      });
    }
  }
  if (Object.hasOwn(record, SETTING_BACKUP_SCHEDULE)) {
    const v = record[SETTING_BACKUP_SCHEDULE];
    if (typeof v !== "string" || v.trim() === "") {
      ctx.addIssue({
        code: "custom",
        path: [SETTING_BACKUP_SCHEDULE],
        message: `${SETTING_BACKUP_SCHEDULE} must be a non-empty five-field cron expression in UTC`,
      });
    }
  }
  if (Object.hasOwn(record, SETTING_RESOURCE_NAME)) {
    const v = record[SETTING_RESOURCE_NAME];
    if (typeof v !== "string" || !PHYSICAL_NAME.test(v)) {
      ctx.addIssue({
        code: "custom",
        path: [SETTING_RESOURCE_NAME],
        message: `${SETTING_RESOURCE_NAME} must be letters, digits, _, . and -, not starting with . or - (got ${JSON.stringify(v)})`,
      });
    }
  }
}

/** Reserved app keys: checked on every block that can hold app settings. */
function checkAppSettings(record: Record<string, unknown>, ctx: z.RefinementCtx): void {
  if (Object.hasOwn(record, SETTING_CONSUMER_GROUP)) {
    const v = record[SETTING_CONSUMER_GROUP];
    if (typeof v !== "string" || v.trim() === "") {
      ctx.addIssue({
        code: "custom",
        path: [SETTING_CONSUMER_GROUP],
        message: `${SETTING_CONSUMER_GROUP} must be a non-empty string`,
      });
    }
  }
}

const ResourceNodeSettings = NodeSettings.superRefine(checkResourceSettings);
const AppNodeSettings = NodeSettings.superRefine(checkAppSettings);

/**
 * The schema, built twice. A file in an `extends` chain may leave out what the file it extends
 * supplies (a project that only moves `version` from "18" to "19"), so each FILE is checked with
 * the required keys optional; the MERGED document is then checked complete.
 */
function settingsSchema(complete: boolean) {
  // The static type is always the complete one: the layer schema's result is read only for its
  // `extends`, and everything else is read from the merged document, which is checked complete.
  const req = <T extends z.ZodType>(s: T): T => (complete ? s : (s.optional() as unknown as T));

  const target = z
    .object({
      platform: req(Name),
      /** ISO 3166 alpha-2 country, or `any` (accepted only for development and test; a later rule checks that). */
      country: req(Name),
      region: Name.optional(),
      /** The platform's name for each failure domain. A target with no zones is one failure domain. */
      zones: z.record(Name, Name).optional(),
    })
    .catchall(z.string());

  const platform = z.object({ emitter: req(Name) }).catchall(z.string());

  const resourceDefault = z.object({ product: req(Name), version: Name.optional() }).catchall(SettingValue).superRefine(checkResourceSettings);

  /** A purpose block: plain values apply to apps; an object value is one resource kind's block. */
  const purpose = z.record(Name, z.union([SettingValue, ResourceNodeSettings])).superRefine((block, ctx) => {
    const appPlain: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(block)) {
      if (typeof v !== "object" || v === null) appPlain[k] = v;
    }
    checkAppSettings(appPlain, ctx);
  });

  const address = z.union([Name, z.object({ borrow: Name }).strict()]);

  /** One variable of an app: its value, or the key the adopted store (`secrets.adopted`) keeps it under. */
  const variable = z.union([SettingValue, z.object({ key: Name }).strict()]);
  const variables = z.record(Name, variable).superRefine((own, ctx) => {
    for (const name of Object.keys(own)) {
      if (!VARIABLE_NAME.test(name)) ctx.addIssue({ code: "custom", path: [name], message: VARIABLE_NAME_TEXT });
    }
  });

  const environment = z
    .object({
      apps: z.record(Name, AppNodeSettings).optional(),
      resources: z.record(Name, ResourceNodeSettings).optional(),
      provisions: z.record(Name, ResourceNodeSettings).optional(),
      /** Public host names: one name, or one per jurisdiction. */
      hosts: z.record(Name, z.union([Name, z.record(Name, Name)])).optional(),
      /** Route paths for an app (e.g. ["/api/*", "/v2/*"]), beside `hosts`. */
      paths: z.record(Name, z.array(Name)).optional(),
      /** The address of each API on this environment's address list, or the environment it borrows it from. */
      addresses: z.record(Name, address).optional(),
      /** Values for fields of `object.settings` groups in this environment, keyed `pkg::Group.field`. Plain values for non-secret settings, or `{ "key": "<store key>" }` for secrets. */
      settings: z.record(Name, variable).optional(),
      /** An app's own environment variables, beside the ones its grants give it: keyed by app, then by variable name. */
      variables: z.record(Name, variables).optional(),
      /** Where this environment's adopted keys are kept, when it is not `secrets.adopted`. */
      secrets: z.object({ adopted: Name.optional() }).strict().optional(),
    })
    .strict();

  const secretStore = z.object({ product: req(Name) }).catchall(z.string());

  /**
   * One placement rule: the target a location means, narrowed by any of purpose, environment and
   * system. A rule with no `location` matches every location (a laptop for all of Development).
   */
  const placementRule = z
    .object({
      location: Name.optional(),
      purpose: z.enum(SETTINGS_PURPOSES).optional(),
      environment: Name.optional(),
      system: Name.optional(),
      target: Name,
    })
    .strict();

  const secrets = z
    .object({
      stores: req(z.record(Name, secretStore)),
      /** Which store keeps the credentials generated for each platform. */
      generated: z.record(Name, Name).optional(),
      /** Which store keeps adopted keys (issued by someone else, never generated here). */
      adopted: Name.optional(),
      /** A store for one target, ahead of its platform's `generated` store. */
      targets: z.record(Name, Name).optional(),
      /** The store a developer's tools use when no environment is named (`.keys-axi.toml`'s top-level scope). */
      default: Name.optional(),
    })
    .strict();

  return z
    .object({
      /** Another settings file this one extends: a path relative to this file, or a package specifier. */
      extends: Name.optional(),
      targets: z.record(Name, target).optional(),
      platforms: z.record(Name, platform).optional(),
      resourceDefaults: z.record(Name, z.record(Name, resourceDefault)).optional(),
      purposes: z.partialRecord(z.enum(SETTINGS_PURPOSES), purpose).optional(),
      environments: z.record(Name, environment).optional(),
      secrets: secrets.optional(),
      /** Which target each location means; the narrowest matching rule wins. */
      placement: z.array(placementRule).optional(),
      /** One app's settings for every environment: over generator defaults, under purpose and environment. Keyed by `pkg::System.app`. */
      apps: z.record(Name, AppNodeSettings).optional(),
      /** One resource's settings over its platform's `resourceDefaults`: chiefly its `product`, `name` or `provision`. Keyed by `pkg::System.resource`. */
      resources: z.record(Name, ResourceNodeSettings).optional(),
      /**
       * Where each declared credential's key is kept, keyed by the credential's fully qualified
       * name (`pkg::System.credential`): the key's name in its store and the store. Absent, the
       * name is derived from the system and the credential, and the store is the one for adopted
       * keys. Never a value: a credential's value lives only in its store.
       */
      credentials: z.record(Name, z.object({ key: Name.optional(), store: Name.optional() }).strict()).optional(),
      /**
       * The server the last step of a generated deploy script sends the metadata snapshot to: its
       * address, and the key its token is kept under. Absent, nothing is sent. Never the token.
       */
      snapshotServer: z
        .object({
          address: req(Name),
          key: req(Name),
          /** The store that keeps the key, when it is not `secrets.default`. */
          store: Name.optional(),
        })
        .strict()
        .optional(),
      /** Read by the file-transport change, not by this module. Accepted so a complete file loads. */
      fileTransports: z.record(Name, z.unknown()).optional(),
    })
    .strict();
}

/** The merged settings: every required key present. */
export const SettingsFileSchema = settingsSchema(true);
/** One file of an `extends` chain: what the file it extends supplies may be left out. */
const SettingsLayerSchema = settingsSchema(false);

type TargetSettings = NonNullable<SettingsFile["targets"]>[string];
type PlatformSettings = NonNullable<SettingsFile["platforms"]>[string];
type SecretStoreSettings = NonNullable<SettingsFile["secrets"]>["stores"][string];
/** One `placement` rule. */
export type PlacementRule = NonNullable<SettingsFile["placement"]>[number];

export type SettingsFile = z.infer<typeof SettingsFileSchema>;

// ---------------------------------------------------------------------------------------------
// Loading and merging.
// ---------------------------------------------------------------------------------------------

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

/** For every leaf of the merged document, the file that wrote it. Keyed by the JSON path joined with NUL. */
type Origins = Map<string, string>;

/** A settings file and everything it extends, merged, with the file each value came from. */
export interface Settings {
  /** The merged document. */
  readonly data: SettingsFile;
  /** The files read, the project file first, then each file it extends in turn. */
  readonly files: readonly string[];
  /** The file that wrote the value at `path` (a key path into {@link data}), or undefined. */
  originOf(path: readonly string[]): string | undefined;
}

function isPlainObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const pathKey = (path: readonly string[]): string => path.join("\u0000");

/** Record `file` as the origin of every leaf under `value` at `path`. Arrays are leaves: they replace, never merge. */
function markOrigins(value: Json, path: string[], file: string, origins: Origins): void {
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) markOrigins(v, [...path, k], file, origins);
  } else {
    origins.set(pathKey(path), file);
  }
}

/** Merge `over` onto `base`: objects merge key by key, anything else in `over` replaces. */
function mergeInto(base: JsonObject, over: JsonObject, path: string[], file: string, origins: Origins): JsonObject {
  const out: JsonObject = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const here = [...path, k];
    const prior = out[k];
    if (isPlainObject(prior) && isPlainObject(v)) {
      out[k] = mergeInto(prior, v, here, file, origins);
    } else {
      // Whatever `over` replaces, its old leaves no longer exist.
      for (const key of [...origins.keys()]) {
        if (key === pathKey(here) || key.startsWith(pathKey(here) + "\u0000")) origins.delete(key);
      }
      out[k] = v;
      markOrigins(v, here, file, origins);
    }
  }
  return out;
}

function describeIssues(file: string, error: z.ZodError): string {
  const lines = error.issues.map((issue) => {
    const at = issue.path.map(String).join(".");
    return `  ${at === "" ? "(top level)" : at}: ${issue.message}`;
  });
  return [`${file} is not a valid MetaObjects settings file:`, ...lines].join("\n");
}

async function readSettingsDocument(file: string): Promise<z.infer<typeof SettingsLayerSchema> & JsonObject> {
  let doc: unknown;
  try {
    doc = JSON.parse(await readFile(file, "utf8"));
  } catch (err) {
    throw new SettingsError("ERR_SETTINGS_INVALID", `${file} could not be read as JSON: ${(err as Error).message}`);
  }
  const result = SettingsLayerSchema.safeParse(doc);
  if (!result.success) throw new SettingsError("ERR_SETTINGS_INVALID", describeIssues(file, result.error));
  return doc as z.infer<typeof SettingsLayerSchema> & JsonObject;
}

/**
 * Where an `extends` value points: a path relative to the extending file, or a package specifier.
 * The package form is how a project reaches an estate's shared settings kept in another repository,
 * as tsconfig's `extends` does.
 */
function resolveExtends(spec: string, fromFile: string): string {
  if (spec.startsWith(".") || isAbsolute(spec)) {
    const target = resolvePath(dirname(fromFile), spec);
    if (!existsSync(target)) {
      throw new SettingsError("ERR_SETTINGS_EXTENDS_NOT_FOUND", `${fromFile} extends "${spec}", and ${target} does not exist.`);
    }
    return target;
  }
  try {
    return createRequire(fromFile).resolve(spec);
  } catch {
    throw new SettingsError(
      "ERR_SETTINGS_EXTENDS_NOT_FOUND",
      `${fromFile} extends "${spec}", which is neither a relative path nor a package this project can resolve.`,
    );
  }
}

/**
 * Read one settings file and everything it extends, and merge them: the file named here wins over
 * the file it extends, key by key. Then check that the names the merged file uses exist in it:
 * every target's platform is declared under `platforms`, and every store `secrets` names is
 * declared under `secrets.stores`.
 */
export async function loadSettingsFile(file: string): Promise<Settings> {
  const chain: { file: string; doc: z.infer<typeof SettingsLayerSchema> & JsonObject }[] = [];
  let current = resolvePath(file);
  for (;;) {
    if (chain.some((c) => c.file === current)) {
      const cycle = [...chain.map((c) => c.file), current].join(" -> ");
      throw new SettingsError("ERR_SETTINGS_EXTENDS_CYCLE", `settings files extend each other in a cycle: ${cycle}`);
    }
    const doc = await readSettingsDocument(current);
    chain.push({ file: current, doc });
    if (doc.extends === undefined) break;
    current = resolveExtends(doc.extends, current);
  }

  const origins: Origins = new Map();
  let merged: JsonObject = {};
  // The most distant file first, so each nearer file overrides it.
  for (const { file: f, doc } of [...chain].reverse()) {
    const { extends: _extends, ...rest } = doc;
    merged = mergeInto(merged, rest as JsonObject, [], f, origins);
  }

  const complete = SettingsFileSchema.safeParse(merged);
  if (!complete.success) {
    const names = chain.map((c) => c.file).join(", which extends ");
    throw new SettingsError("ERR_SETTINGS_INVALID", describeIssues(`the merged settings of ${names}`, complete.error));
  }
  const data = complete.data;
  checkNames(data, chain[0]!.file);
  return {
    data,
    files: chain.map((c) => c.file),
    originOf: (path) => origins.get(pathKey(path)),
  };
}

/**
 * Read the project's settings, `<metaRoot>/settings.json`. A project with no settings file has no
 * settings, and that is not an error: nothing in the model needs one until it deploys.
 */
export async function loadSettings(metaRoot: string): Promise<Settings | undefined> {
  const file = join(metaRoot, SETTINGS_FILE);
  if (!existsSync(file)) return undefined;
  return loadSettingsFile(file);
}

/** The value `record` itself holds under `key`; never one inherited from Object.prototype. */
function own<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

function checkNames(data: SettingsFile, file: string): void {
  const platformNames: [string, string][] = [
    ...Object.entries(data.targets ?? {}).map(([t, target]): [string, string] => [`target "${t}" is on platform`, target.platform]),
    ...Object.keys(data.resourceDefaults ?? {}).map((p): [string, string] => ["resourceDefaults names platform", p]),
    ...Object.keys(data.secrets?.generated ?? {}).map((p): [string, string] => ["secrets.generated names platform", p]),
  ];
  for (const [where, platform] of platformNames) {
    if (own(data.platforms, platform) === undefined) {
      throw new SettingsError("ERR_SETTINGS_UNKNOWN_PLATFORM", `${file}: ${where} "${platform}", which "platforms" does not declare.`);
    }
  }
  (data.placement ?? []).forEach((rule, i) => {
    if (own(data.targets, rule.target) === undefined) {
      throw new SettingsError("ERR_SETTINGS_UNKNOWN_TARGET", `${file}: placement[${i}] names target "${rule.target}", which "targets" does not declare.`);
    }
  });
  const named: [string, string][] = Object.entries(data.environments ?? {}).flatMap(([e, env]): [string, string][] =>
    env.secrets?.adopted === undefined ? [] : [[`environments.${e}.secrets.adopted`, env.secrets.adopted]],
  );
  const secrets = data.secrets ?? { stores: {} };
  const stores = secrets.stores;
  named.push(
    ...Object.entries(secrets.generated ?? {}).map(([p, s]): [string, string] => [`secrets.generated.${p}`, s]),
    ...Object.entries(secrets.targets ?? {}).map(([t, s]): [string, string] => [`secrets.targets.${t}`, s]),
    ...(secrets.adopted === undefined ? [] : [["secrets.adopted", secrets.adopted] as [string, string]]),
    ...(secrets.default === undefined ? [] : [["secrets.default", secrets.default] as [string, string]]),
    ...Object.entries(data.credentials ?? {}).flatMap(([c, k]): [string, string][] => (k.store === undefined ? [] : [[`credentials.${c}.store`, k.store]])),
    ...(data.snapshotServer?.store === undefined ? [] : [["snapshotServer.store", data.snapshotServer.store] as [string, string]]),
  );
  for (const [where, store] of named) {
    if (own(stores, store) === undefined) {
      throw new SettingsError("ERR_SETTINGS_UNKNOWN_STORE", `${file}: ${where} names store "${store}", which secrets.stores does not declare.`);
    }
  }
  for (const target of Object.keys(secrets.targets ?? {})) {
    if (own(data.targets, target) === undefined) {
      throw new SettingsError("ERR_SETTINGS_UNKNOWN_TARGET", `${file}: secrets.targets names target "${target}", which "targets" does not declare.`);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The resolver: which target, product, size and store for one node, and from which layer.
// ---------------------------------------------------------------------------------------------

/** The layer a resolved value came from, lowest first. */
export const SETTINGS_LAYERS = ["generator", "resourceDefaults", "resource", "app", "purpose", "environment"] as const;
export type SettingsLayer = (typeof SETTINGS_LAYERS)[number];

/** One resolved value, the layer that supplied it and, unless it is the generator's, the file that wrote it. */
export interface Resolved<T = SettingValue> {
  readonly value: T;
  readonly layer: SettingsLayer;
  /** The settings file, or undefined for a generator default. */
  readonly file: string | undefined;
  /** The key path in the merged settings, or undefined for a generator default. */
  readonly path: readonly string[] | undefined;
}

export interface ResolvedTarget {
  readonly name: string;
  readonly platform: string;
  readonly target: TargetSettings;
  readonly platformSettings: PlatformSettings;
  readonly file: string | undefined;
}

/** Which environment a node is resolved for: its name, and the purpose its `environment.stage` declares. */
export interface EnvironmentRef {
  readonly name: string;
  readonly purpose: SettingsPurpose;
}

function layerValues(
  out: Map<string, Resolved>,
  values: Record<string, unknown> | undefined,
  layer: SettingsLayer,
  settings: Settings,
  path: readonly string[],
  include: (value: unknown) => value is SettingValue,
): void {
  if (values === undefined) return;
  for (const [key, value] of Object.entries(values)) {
    if (!include(value)) continue;
    const at = [...path, key];
    out.set(key, { value, layer, file: settings.originOf(at), path: at });
  }
}

const isSettingValue = (v: unknown): v is SettingValue =>
  typeof v === "string" || typeof v === "number" || typeof v === "boolean";

function generatorLayer(defaults: Readonly<Record<string, SettingValue>> | undefined): Map<string, Resolved> {
  const out = new Map<string, Resolved>();
  for (const [key, value] of Object.entries(defaults ?? {})) {
    out.set(key, { value, layer: "generator", file: undefined, path: undefined });
  }
  return out;
}

/** The target a node is placed on, with its platform's settings. Throws when either is not declared. */
export function resolveTarget(settings: Settings, targetName: string): ResolvedTarget {
  const target = own(settings.data.targets, targetName);
  if (target === undefined) {
    throw new SettingsError("ERR_SETTINGS_UNKNOWN_TARGET", `no target "${targetName}" in ${settings.files[0]}.`);
  }
  const platformSettings = own(settings.data.platforms, target.platform);
  if (platformSettings === undefined) {
    // loadSettingsFile already refused this; reachable only for a hand-built Settings.
    throw new SettingsError("ERR_SETTINGS_UNKNOWN_PLATFORM", `target "${targetName}" names platform "${target.platform}", which is not declared.`);
  }
  return {
    name: targetName,
    platform: target.platform,
    target,
    platformSettings,
    file: settings.originOf(["targets", targetName, "platform"]),
  };
}

export interface ResolveResourceInput {
  /** The resource kind: the subtype of the `resource` node (`rdb`, `keyValue`, `objectStore`, ...). */
  readonly kind: string;
  /** The target the resource is placed on, by name. */
  readonly target: string;
  readonly environment?: EnvironmentRef;
  /** The resource's canonical name (`pkg::System.resource`), for the `resources` layer. */
  readonly resource?: string;
  /** The `provision.resource` node's name, for the environment layer. */
  readonly provision?: string;
  /** What the generator writes when no setting says otherwise. */
  readonly generatorDefaults?: Readonly<Record<string, SettingValue>>;
}

export interface ResolvedResource {
  readonly target: ResolvedTarget;
  /** Every resolved value by key: `product`, `version`, and the sizes (`instanceClass`, `backupDays`, ...). */
  readonly values: ReadonlyMap<string, Resolved>;
}

/**
 * The product, version and sizes of one resource on one target: the generator's defaults, then
 * `resourceDefaults.<platform>.<kind>`, then `resources.<resource>` (a product or name chosen for
 * this resource alone), then the environment purpose's `<kind>` block, then
 * `environments.<name>.resources.<resource>`, then `environments.<name>.provisions.<provision>`
 * (the more specific wins). Each value says which layer and file supplied it.
 */
export function resolveResource(settings: Settings, input: ResolveResourceInput): ResolvedResource {
  const target = resolveTarget(settings, input.target);
  const values = generatorLayer(input.generatorDefaults);
  const d = settings.data;
  layerValues(values, own(own(d.resourceDefaults, target.platform), input.kind), "resourceDefaults", settings,
    ["resourceDefaults", target.platform, input.kind], isSettingValue);
  if (input.resource !== undefined) {
    layerValues(values, own(d.resources, input.resource), "resource", settings, ["resources", input.resource], isSettingValue);
  }
  if (input.environment !== undefined) {
    const { name, purpose } = input.environment;
    const block = own(own(d.purposes, purpose), input.kind);
    if (isPlainObject(block)) {
      layerValues(values, block, "purpose", settings, ["purposes", purpose, input.kind], isSettingValue);
    }
    const env = own(d.environments, name);
    if (input.resource !== undefined) {
      layerValues(values, own(env?.resources, input.resource), "environment", settings,
        ["environments", name, "resources", input.resource], isSettingValue);
    }
    if (input.provision !== undefined) {
      layerValues(values, own(env?.provisions, input.provision), "environment", settings,
        ["environments", name, "provisions", input.provision], isSettingValue);
    }
  }
  return { target, values };
}

export interface ResolveAppInput {
  /** The app's canonical name (`pkg::System.app`), as the settings key it. */
  readonly app: string;
  readonly environment?: EnvironmentRef;
  readonly generatorDefaults?: Readonly<Record<string, SettingValue>>;
}

/**
 * The sizes, counts and tag of one app: the generator's defaults, then `apps.<app>` (for every
 * environment), then the plain values of the environment purpose's block (`replicas`), then
 * `environments.<name>.apps.<app>`.
 */
export function resolveApp(settings: Settings, input: ResolveAppInput): ReadonlyMap<string, Resolved> {
  const values = generatorLayer(input.generatorDefaults);
  layerValues(values, own(settings.data.apps, input.app), "app", settings, ["apps", input.app], isSettingValue);
  if (input.environment !== undefined) {
    const { name, purpose } = input.environment;
    layerValues(values, own(settings.data.purposes, purpose), "purpose", settings, ["purposes", purpose], isSettingValue);
    layerValues(values, own(own(settings.data.environments, name)?.apps, input.app), "environment", settings,
      ["environments", name, "apps", input.app], isSettingValue);
  }
  return values;
}

export interface ResolvedStore {
  readonly name: string;
  readonly store: SecretStoreSettings;
  /** The key path that chose the store: `secrets.targets.<t>`, `secrets.generated.<platform>`, `secrets.adopted` (or an environment's own) or `secrets.default`. */
  readonly chosenBy: readonly string[];
  readonly file: string | undefined;
}

/**
 * The store that keeps credentials generated for anything on `targetName`: the target's own store
 * (`secrets.targets`) if it has one, else its platform's (`secrets.generated`). Undefined when the
 * settings name neither.
 */
export function resolveGeneratedStore(settings: Settings, targetName: string): ResolvedStore | undefined {
  const target = resolveTarget(settings, targetName);
  const secrets = settings.data.secrets;
  if (secrets === undefined) return undefined;
  const byTarget = own(secrets.targets, targetName);
  const chosenBy = byTarget !== undefined ? ["secrets", "targets", targetName] : ["secrets", "generated", target.platform];
  const name = byTarget ?? own(secrets.generated, target.platform);
  if (name === undefined) return undefined;
  return { name, store: secrets.stores[name]!, chosenBy, file: settings.originOf(chosenBy) };
}

/** The store a scalar pointer (`secrets.adopted`, `secrets.default`) names, or undefined when the settings name none. */
function resolveNamedStore(settings: Settings, key: "adopted" | "default"): ResolvedStore | undefined {
  const secrets = settings.data.secrets;
  const name = secrets?.[key];
  if (secrets === undefined || name === undefined) return undefined;
  const chosenBy = ["secrets", key];
  return { name, store: secrets.stores[name]!, chosenBy, file: settings.originOf(chosenBy) };
}

/**
 * The store that keeps adopted keys, or undefined when the settings name none: `environment`'s own
 * (`environments.<Env>.secrets.adopted`) when it names one, else `secrets.adopted`.
 */
export function resolveAdoptedStore(settings: Settings, environment?: string): ResolvedStore | undefined {
  const name = environment === undefined ? undefined : own(settings.data.environments, environment)?.secrets?.adopted;
  if (name === undefined) return resolveNamedStore(settings, "adopted");
  const chosenBy = ["environments", environment!, "secrets", "adopted"];
  return { name, store: settings.data.secrets!.stores[name]!, chosenBy, file: settings.originOf(chosenBy) };
}

/**
 * The store that keeps the key of the declared credential `credential` (its fully qualified
 * name): the one `credentials.<credential>.store` names, else the store for adopted keys
 * ({@link resolveAdoptedStore}). Undefined when the settings name neither.
 */
export function resolveCredentialStore(settings: Settings, credential: string, environment?: string): ResolvedStore | undefined {
  const name = own(settings.data.credentials, credential)?.store;
  if (name === undefined) return resolveAdoptedStore(settings, environment);
  const chosenBy = ["credentials", credential, "store"];
  return { name, store: settings.data.secrets!.stores[name]!, chosenBy, file: settings.originOf(chosenBy) };
}

/**
 * The store that keeps the snapshot server's token: the one `snapshotServer.store` names, else
 * `secrets.default` ({@link resolveDefaultStore}). Undefined when the settings name neither.
 */
export function resolveSnapshotStore(settings: Settings): ResolvedStore | undefined {
  const name = settings.data.snapshotServer?.store;
  if (name === undefined) return resolveDefaultStore(settings);
  const chosenBy = ["snapshotServer", "store"];
  return { name, store: settings.data.secrets!.stores[name]!, chosenBy, file: settings.originOf(chosenBy) };
}

/** The store a developer's tools use when no environment is named (`secrets.default`), or undefined when the settings name none. */
export function resolveDefaultStore(settings: Settings): ResolvedStore | undefined {
  return resolveNamedStore(settings, "default");
}
