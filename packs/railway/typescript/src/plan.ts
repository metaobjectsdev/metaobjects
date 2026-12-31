// What runs on Railway, read from the one deploy model (ADR-0070): the delivery pack's placement,
// names contract and provisioning, and the project's settings. The files are written from this plan.
//
// A Railway project is a target's `project`; each environment of the model placed there is one of
// its environments. An app is a service, and a resource the settings keep in `railway-postgres` or
// `railway-redis` is a database declared beside it. A volume is mounted on the one app whose role is
// granted it. Any other product is kept elsewhere: the file never names it, and the apps' variables
// for it are set by hand.
//
// What the file cannot hold is a fact for unexpressed.md; what Railway would refuse is a problem,
// and every problem is reported at once.

import {
  APP_ATTR_ON_EVENTS,
  APP_ATTR_ON_FILES,
  APP_ATTR_ON_MESSAGES,
  APP_ATTR_PUBLIC,
  APP_ATTR_SCHEDULE,
  APP_ATTR_TIME_ZONE,
  APP_SUBTYPE_CLIENT,
  APP_SUBTYPE_JOB,
  BUILD_SUBTYPE_IMAGE,
  GRANT_ATTR_ACCESS,
  GRANT_ATTR_KEY_PREFIX,
  GRANT_SUBTYPE_KEY_VALUE,
  RESOURCE_SUBTYPE_KEY_VALUE,
  RESOURCE_SUBTYPE_RDB,
  RESOURCE_SUBTYPE_VOLUME,
  TYPE_GRANT,
  TYPE_ROLE,
  toKebabCase,
  type MetaData,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import {
  ADDRESS_RESOLVED,
  BUILD_SUBTYPE_STATIC,
  ENVIRONMENT_ATTR_LIFESPAN,
  OUTPUT_PATH,
  SETTING_MOUNT_PATH,
  addressList,
  appVariables,
  envRef,
  estateTargets,
  grantResource,
  isExistingResource,
  namesContract,
  nodeAddress,
  placesProblem,
  providers,
  provisioningSql,
  publicHosts,
  publicPaths,
  readBuild,
  readProcesses,
  readableKey,
  refList,
  regionOf,
  secretPlace,
  stringAttr,
  volumeMounts,
  type Build,
  type EstateTargets,
  type KeySource,
  type SecretPlace,
  type Lifespan,
  type NamesContract,
  type NameVariable,
  type Process,
  type ProvisioningScript,
  type ResourceOnTarget,
  type VolumeMount,
  imageDigest,
  imageName,
  SETTING_DIGEST,
  SETTING_REQUIRE_IMAGE_DIGEST,
  SETTING_REQUIRE_RELEASE_TAG,
  isOn,
  heldKeys,
  loadsKeys,
  READER_KEYS_AXI,
  SETTING_LOAD_KEYS,
  type LoadKey,
} from "@metaobjectsdev/pack-delivery";
import {
  SETTING_BACKUP_DAYS,
  SETTING_BACKUP_SCHEDULE,
  SETTING_CONSUMER_GROUP,
  SETTING_PROVISION,
  SETTING_RESOURCE_NAME,
  resolveAdoptedStore,
  resolveApp,
  resolveCredentialStore,
  resolveGeneratedStore,
  resolveResource,
  resolveTarget,
  type ResolvedStore,
  type Settings,
} from "@metaobjectsdev/sdk";
import {
  DATABASE_OUTPUTS,
  ERR_RAILWAY_NAME_CLASH,
  ERR_RAILWAY_SCHEDULE,
  ERR_RAILWAY_SETTING,
  ERR_RAILWAY_VOLUME,
  FILE_PROVISION,
  GITHUB_REPO_PATTERN,
  PARTIAL_PATTERN,
  PRODUCT_RAILWAY_POSTGRES,
  PRODUCT_RAILWAY_REDIS,
  RAILWAY_EMITTER,
  RAILWAY_GIT_COMMIT_SHA,
  RAILWAY_PRIVATE_DOMAIN,
  RAILWAY_RUN_UID,
  RAILWAY_SDK_VERSION,
  SETTING_BRANCH,
  SETTING_CHECK_SUITES,
  SETTING_GITHUB_REPO,
  SETTING_PRODUCT,
  SETTING_REPLICAS,
  SETTING_SERVICE,
  SETTING_SIZE_MB,
  SETTING_SOURCE,
  SETTING_TAG,
  SETTING_VERSION,
  SOURCES,
  SOURCE_REPO,
  SOURCE_UPLOAD,
  STORE_PRODUCT_RAILWAY,
  TARGET_PARTIAL,
  TARGET_PROJECT,
  TARGET_REGION,
  FILE_DEPLOY,
} from "./constants.js";
import { cronSchedule, volumeBackup } from "./schedule.js";

const UTC_TIME_ZONE = "UTC";

export interface RailwayProblem {
  readonly code: typeof ERR_RAILWAY_SETTING | typeof ERR_RAILWAY_SCHEDULE | typeof ERR_RAILWAY_NAME_CLASH | typeof ERR_RAILWAY_VOLUME;
  readonly message: string;
}

/** What the model and settings ask that Railway would refuse. Every problem is listed. */
export class RailwayError extends Error {
  readonly code: RailwayProblem["code"];
  constructor(readonly problems: readonly RailwayProblem[]) {
    super(`Railway cannot run what the model and settings ask:\n${problems.map((p) => `  - ${p.code}: ${p.message}`).join("\n")}`);
    this.name = "RailwayError";
    this.code = problems[0]!.code;
  }
}

export interface Variable {
  readonly name: string;
  /** What gives it, for the comment beside it. */
  readonly from: string;
  /** Its value, or an output of a database the file declares. Absent: the file only names it, and Railway holds the value. */
  readonly value?: string | { readonly database: string; readonly output: string };
  /** Set by deploy.sh at each upload, from the checkout it uploads. */
  readonly release?: true;
  /** A secret's key-store name. */
  readonly key?: string;
  /** Where sync-secrets.sh reads the value it copies, when it can. */
  readonly copy?: SecretPlace;
  /** The app says it starts without it, and its settings ask for the check at start: nothing stops when it is not set. */
  readonly optional?: true;
}

export interface Service {
  readonly node: MetaData;
  readonly name: string;
  readonly source?: Source;
  readonly build?: Build;
  /** The Dockerfile's path, from the directory Railway builds in. */
  readonly dockerfile?: string;
  readonly process?: Process;
  readonly port?: number;
  readonly cron?: string;
  readonly hosts: readonly string[];
  /** Public, and the settings give it no host name here: deploy.sh gives it Railway's own free address. */
  readonly freeAddress: boolean;
  readonly replicas?: number;
  /** Railway's watch patterns, from `/` of the repository: the build's own, or derived when services share a repository. */
  readonly watch: string[];
  /** The volume the file mounts on it, by its Railway name. */
  readonly mount?: { readonly volume: string; readonly path: string };
  readonly variables: Variable[];
  /** Its secrets, which its start command checks: Railway holds them, so no store is asked. Absent: the settings do not ask for it. */
  readonly checked?: Omit<LoadKey, "store">[];
}

/**
 * Where Railway gets a service's code: an image, a GitHub repository it builds on a push, or a
 * directory deploy.sh uploads with `railway up` (`upload`: its path from the repository's root,
 * "" for the root itself).
 */
export type Source =
  | { readonly image: string; readonly version?: string }
  | { readonly repo: string; readonly branch?: string; readonly rootDirectory?: string; readonly checkSuites?: boolean }
  | { readonly upload: string };

/** A login of a database, and how its password is set. */
export interface Login {
  readonly name: string;
  readonly password:
    | { readonly kind: "generate"; readonly to: readonly { readonly service: string; readonly variable: string }[] }
    | { readonly kind: "copy"; readonly from: SecretPlace };
}

export interface Database {
  readonly node: MetaData;
  readonly name: string;
  readonly engine: keyof typeof DATABASE_OUTPUTS;
  /** postgres: the provisioning script, and the logins provision.sh sets a password for. */
  readonly script?: ProvisioningScript;
  readonly logins: Login[];
}

/** A volume of the project, which one service mounts. */
export interface Volume {
  readonly node: MetaData;
  readonly name: string;
  readonly sizeMB?: number;
}

export interface RailwayEnvironment {
  /** Railway's name for it: the model's, in kebab case. */
  readonly name: string;
  readonly node: MetaData;
  readonly target: string;
  readonly region?: string;
  readonly databases: Database[];
  readonly volumes: Volume[];
  readonly services: Service[];
  readonly facts: string[];
}

export interface Project {
  readonly platform: string;
  readonly name: string;
  /** The project's name as a directory, a skill and the default partial. */
  readonly slug: string;
  readonly partial: string;
  readonly environments: RailwayEnvironment[];
}

/** Every key the scripts read for one environment. */
export const placesRead = (env: RailwayEnvironment): SecretPlace[] => [
  ...env.services.flatMap((s) => s.variables.flatMap((v) => (v.copy === undefined ? [] : [v.copy]))),
  ...env.databases.flatMap((d) => d.logins.flatMap((l) => (l.password.kind === "copy" ? [l.password.from] : []))),
];

/** What says which release an uploaded service is, as stamp.sh names it. */
export const RELEASE_VARIABLES = ["RELEASE_COMMIT", "RELEASE_VERSION", "RELEASE_CREATED", "RELEASE_REPOSITORY", "RELEASE_MODEL"] as const;

const LIFESPAN_EPHEMERAL: Lifespan = "ephemeral";
const OUTPUT_ADDRESS = "address";
const PORT = "PORT";

const kebab = (s: string): string => toKebabCase(s);
export const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The name of a project's deploy skill, and its directory under `.claude/skills/`. */
export const skillName = (p: Project): string => `${toKebabCase(p.platform)}-${toKebabCase(p.slug)}`.replace(/[^a-z0-9-]+/g, "-");

/** A node's name without its package: `Rates.db` for `quillhaven::rates::Rates.db`. */
export function local(node: MetaData): string {
  const names: string[] = [];
  for (let n: MetaData | undefined = node; n?.parent !== undefined; n = n.parent) names.unshift(n.name);
  return names.join(".");
}

type Values = ReadonlyMap<string, { readonly value: unknown; readonly path?: readonly (string | number)[] | undefined }>;

class Planner {
  readonly problems: RailwayProblem[] = [];
  private readonly projects: Project[] = [];
  private readonly estate: EstateTargets;
  private readonly names: NamesContract;
  private readonly contract: ReadonlyMap<string, readonly NameVariable[]>;
  private readonly scripts: ReadonlyMap<string, ProvisioningScript>;
  private readonly providerOf: ReadonlyMap<string, MetaData>;

  constructor(
    private readonly root: MetaRoot,
    private readonly settings: Settings,
  ) {
    this.estate = estateTargets(root, settings);
    this.names = namesContract(root);
    this.contract = new Map(this.names.systems.flatMap((s) => s.apps.map((a) => [a.app, a.variables] as const)));
    this.scripts = new Map(provisioningSql(root, this.names).map((s) => [s.resource, s] as const));
    this.providerOf = new Map([...providers(root)].map(([api, app]) => [api.resolutionKey(), app] as const));
  }

  plan(): Project[] {
    const on = this.targets();
    for (const kept of this.estate.resources) {
      const env = this.environment(on, kept.target, kept.environment);
      if (env !== undefined) this.database(env, kept);
    }
    for (const placed of this.estate.apps) {
      const env = this.environment(on, placed.target, placed.environment);
      if (env === undefined || env.services.some((s) => s.node === placed.app)) continue;
      const locations = this.estate.apps
        .filter((a) => a.app === placed.app && a.environment === placed.environment && a.target === placed.target)
        .flatMap((a) => a.locations);
      this.service(env, placed.app, locations);
    }
    const skills = new Map<string, Project>();
    for (const p of this.projects) {
      if (p.environments.length > 0) {
        const skill = skillName(p);
        const other = skills.get(skill);
        if (other !== undefined) this.clash(`Railway projects "${other.name}" (platform ${other.platform}) and "${p.name}" (platform ${p.platform}) would both be written to .claude/skills/${skill}/SKILL.md`);
        else skills.set(skill, p);
      }
      p.environments.sort((a, b) => cmp(a.name, b.name));
      for (const env of p.environments) {
        env.databases.sort((a, b) => cmp(a.name, b.name));
        env.volumes.sort((a, b) => cmp(a.name, b.name));
        env.services.sort((a, b) => cmp(a.name, b.name));
        this.checkNames(p, env);
        this.sharedRepositories(env);
        for (const s of env.services) this.variables(env, s);
        for (const d of env.databases) this.logins(env, d);
      }
      const unread = placesProblem(p.environments.map((e) => ({ name: e.node.name, places: placesRead(e) })));
      if (unread !== undefined) this.problem(ERR_RAILWAY_SETTING, `Railway project "${p.name}": ${unread}`);
    }
    return this.projects.sort((a, b) => cmp(a.platform, b.platform) || cmp(a.slug, b.slug));
  }

  private problem(code: RailwayProblem["code"], message: string): void {
    this.problems.push({ code, message });
  }

  /** Each target of a platform whose emitter is this pack's, by its project. */
  private targets(): Map<string, Project> {
    const out = new Map<string, Project>();
    for (const target of Object.keys(this.settings.data.targets ?? {}).sort()) {
      const { target: values, platform, platformSettings } = resolveTarget(this.settings, target);
      if (platformSettings.emitter !== RAILWAY_EMITTER) continue;
      const name = values[TARGET_PROJECT];
      const slug = (name ?? "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
      if (name === undefined || slug === "") {
        this.problem(ERR_RAILWAY_SETTING, `targets.${target}.${TARGET_PROJECT} is ${name === undefined ? "not set" : `"${name}"`}: give the Railway project's name`);
        continue;
      }
      const partial = values[TARGET_PARTIAL];
      if (!PARTIAL_PATTERN.test(partial ?? slug)) {
        this.problem(ERR_RAILWAY_SETTING, `targets.${target}.${TARGET_PARTIAL} is ${partial === undefined ? `not set, and the project's name does not serve` : `"${partial}"`}: give 1 to 64 letters, digits, ".", "_" or "-"`);
        continue;
      }
      let project = this.projects.find((p) => p.platform === platform && p.slug === slug);
      if (project === undefined) {
        project = { platform, name, slug, partial: partial ?? slug, environments: [] };
        this.projects.push(project);
      } else if (project.name !== name) {
        this.problem(ERR_RAILWAY_NAME_CLASH, `targets.${target}.${TARGET_PROJECT} "${name}" and project "${project.name}" would both be written to deploy/${platform}/${slug}`);
      } else if (project.partial !== (partial ?? slug)) {
        this.problem(ERR_RAILWAY_SETTING, `targets.${target}.${TARGET_PARTIAL} is "${partial ?? slug}", and another target of project "${name}" gives "${project.partial}": one file has one partial`);
      }
      out.set(target, project);
    }
    return out;
  }

  private environment(on: ReadonlyMap<string, Project>, target: string, node: MetaData): RailwayEnvironment | undefined {
    const project = on.get(target);
    if (project === undefined) return undefined;
    const name = kebab(node.name);
    const there = project.environments.find((e) => e.name === name);
    if (there !== undefined) {
      if (there.node !== node) this.clash(`environments ${there.node.name} and ${node.name} would both be environment "${name}" of Railway project "${project.name}"`);
      else if (there.target !== target) this.clash(`targets ${there.target} and ${target} both run ${node.name} in Railway project "${project.name}": give each target a project of its own`);
      return there.node === node && there.target === target ? there : undefined;
    }
    const { target: values } = resolveTarget(this.settings, target);
    const region = values[TARGET_REGION];
    const env: RailwayEnvironment = { name, node, target, ...(region !== undefined ? { region } : {}), databases: [], volumes: [], services: [], facts: [] };
    const zones = Object.keys(values.zones ?? {}).sort();
    if (zones.length > 0) env.facts.push(`Target ${target} has zones (${zones.join(", ")}): Railway chooses where in a region a service runs, so no zone is written.`);
    if (stringAttr(node, ENVIRONMENT_ATTR_LIFESPAN) === LIFESPAN_EPHEMERAL) {
      env.facts.push(`Environment ${node.name} is ephemeral: the file knows one Railway environment, "${name}", and not one per branch. Create it before a run and delete it after by hand (\`railway environment new ${name}\`, \`railway environment delete ${name}\`).`);
    }
    project.environments.push(env);
    return env;
  }

  private clash(message: string): void {
    if (!this.problems.some((p) => p.message === message)) this.problem(ERR_RAILWAY_NAME_CLASH, message);
  }

  private checkNames(project: Project, env: RailwayEnvironment): void {
    const seen = new Map<string, MetaData>();
    for (const { name, node } of [...env.databases, ...env.services]) {
      const other = seen.get(name);
      if (other !== undefined) {
        this.clash(`${other.type}.${other.subType} ${nodeAddress(other)} and ${node.type}.${node.subType} ${nodeAddress(node)} would both be service "${name}" in ${env.node.name} of Railway project "${project.name}": set "${SETTING_SERVICE}" on one of them`);
      } else seen.set(name, node);
    }
    const volumes = new Map<string, MetaData>();
    for (const { name, node } of env.volumes) {
      const other = volumes.get(name);
      if (other !== undefined) this.clash(`resource.volume ${nodeAddress(other)} and resource.volume ${nodeAddress(node)} would both be volume "${name}" in ${env.node.name} of Railway project "${project.name}": set "${SETTING_RESOURCE_NAME}" on one of them`);
      else volumes.set(name, node);
    }
  }

  /** A setting whose value this pack cannot use, or undefined when it can or there is none. */
  private checked<T>(values: Values, key: string, wants: string, read: (v: unknown) => T | undefined): T | undefined {
    const v = values.get(key);
    if (v === undefined) return undefined;
    const out = read(v.value);
    if (out === undefined) this.problem(ERR_RAILWAY_SETTING, `${(v.path ?? [key]).join(".")} is ${JSON.stringify(v.value)}: give ${wants}`);
    return out;
  }

  private serviceName(values: Values, node: MetaData): string {
    const set = this.checked(values, SETTING_SERVICE, "the service's name in Railway", (v) => (typeof v === "string" && v.trim() !== "" ? v : undefined));
    return set ?? `${kebab(node.parent!.name)}-${kebab(node.name)}`;
  }

  /** The settings no file here carries, as facts about `what`. */
  private unused(env: RailwayEnvironment, what: string, values: Values, used: readonly string[]): void {
    const rest = [...values.entries()].filter(([k]) => !used.includes(k)).sort(([a], [b]) => cmp(a, b));
    if (rest.length > 0) {
      env.facts.push(`${what} has ${rest.map(([k, v]) => `\`${k}\` ${JSON.stringify(v.value)}`).join(", ")} in the settings, and the file has no place for ${rest.length === 1 ? "it" : "them"}. Set ${rest.length === 1 ? "it" : "them"} on the service in Railway by hand, where Railway has such a setting.`);
    }
  }

  // ── databases ──────────────────────────────────────────────────────────────────────────────

  private database(env: RailwayEnvironment, kept: ResourceOnTarget): void {
    const node = kept.resource;
    if (env.databases.some((d) => d.node === node) || env.volumes.some((v) => v.node === node)) return;
    const kind = node.subType;
    const ref = envRef(kept.environment);
    const values = resolveResource(this.settings, {
      kind,
      target: kept.target,
      resource: nodeAddress(node),
      ...(ref !== undefined ? { environment: ref } : {}),
      ...(kept.provision !== undefined ? { provision: kept.provision.node.name } : {}),
    }).values;
    const what = `resource.${kind} ${local(node)}`;
    if (kind === RESOURCE_SUBTYPE_VOLUME) {
      this.volume(env, node, what, values);
      return;
    }
    if (isExistingResource(values)) {
      env.facts.push(`${what} is marked provision: "existing": the file does not declare, provision, back up or remove it. Set its apps' variables for it as listed below.`);
      return;
    }
    const product = values.get(SETTING_PRODUCT)?.value;
    const engine = kind === RESOURCE_SUBTYPE_RDB && product === PRODUCT_RAILWAY_POSTGRES ? "postgres" : kind === RESOURCE_SUBTYPE_KEY_VALUE && product === PRODUCT_RAILWAY_REDIS ? "redis" : undefined;
    if (engine === undefined) {
      const why = product === undefined ? "the settings name no product for it (meta verify reports ERR_PRODUCT_UNSET)" : `the settings keep it in ${String(product)}, and this pack declares only ${PRODUCT_RAILWAY_POSTGRES} and ${PRODUCT_RAILWAY_REDIS}`;
      env.facts.push(`${what} is not declared: ${why}. Create it and its logins by hand, and set its apps' variables for it as listed below.`);
      return;
    }
    const name = this.serviceName(values, node);
    const rawPhysical = values.get(SETTING_RESOURCE_NAME)?.value;
    const physicalName = typeof rawPhysical === "string" && rawPhysical.trim() !== "" ? rawPhysical : undefined;
    const script =
      engine === "postgres" && physicalName !== undefined
        ? provisioningSql(this.root, this.names, new Map([[nodeAddress(node), physicalName]])).find((s) => s.resource === nodeAddress(node))
        : this.scripts.get(nodeAddress(node));
    env.databases.push({ node, name, engine, ...(engine === "postgres" && script !== undefined ? { script } : {}), logins: [] });
    const version = values.get(SETTING_VERSION)?.value;
    if (version !== undefined) env.facts.push(`${what} is version ${String(version)} in the settings: the file has no version for a database, and Railway starts the one its template has. Check it on service "${name}" after the first apply.`);
    this.unused(env, what, values, [SETTING_PRODUCT, SETTING_VERSION, SETTING_SERVICE, SETTING_RESOURCE_NAME, SETTING_PROVISION]);
    const copies = new Set(this.estate.resources.filter((k) => k.resource === node && k.environment === kept.environment && k.provision?.node === kept.provision?.node).map((k) => k.target));
    if (copies.size > 1) {
      env.facts.push(`${what} is kept on ${[...copies].sort().join(", ")} (${kept.provision === undefined ? "no provision" : `provision ${kept.provision.node.name}`}): each project runs its own copy, and nothing copies data between them.`);
    }
    if (engine === "redis") this.cacheRoles(env, node, what);
  }

  // ── volumes ────────────────────────────────────────────────────────────────────────────────

  /** Provision name per resource address, of what is kept here. */
  private provisions(env: RailwayEnvironment): Map<string, string> {
    return new Map(
      this.estate.resources
        .filter((k) => k.environment === env.node && k.target === env.target && k.provision !== undefined)
        .map((k) => [nodeAddress(k.resource), k.provision!.node.name] as const),
    );
  }

  private mounts(env: RailwayEnvironment, app: MetaData): VolumeMount[] {
    return volumeMounts({ app, environment: env.node, target: env.target, provisions: this.provisions(env) }, this.settings);
  }

  /** A volume, for the one app that uses it: Railway mounts a volume on one service (docs.railway.com/infrastructure-as-code/reference). */
  private volume(env: RailwayEnvironment, node: MetaData, what: string, values: Values): void {
    const apps = new Set(this.estate.apps.filter((a) => a.environment === env.node && a.target === env.target).map((a) => a.app));
    const users = [...apps].flatMap((app) => this.mounts(env, app).filter((m) => m.resource === node).map((mount) => ({ app, mount, name: `app.${app.subType} ${local(app)}` })));
    if (users.length > 1) {
      this.problem(
        ERR_RAILWAY_VOLUME,
        `${what} in ${env.node.name} is used by ${users.map((u) => u.name).sort().join(" and ")}: Railway mounts a volume on one service. Let one app use it and serve the files to the others, keep the files in a resource.objectStore, or place the apps on a target where they share a directory`,
      );
      return;
    }
    const user = users[0];
    if (isExistingResource(values)) {
      env.facts.push(
        user === undefined
          ? `${what} is marked provision: "existing": the file does not declare, provision, back up or remove it. Set its apps' variables for it as listed below.`
          : `${what} is marked provision: "existing": the file does not declare, mount, back up or remove it. Attach it to ${user.name}'s service by hand at \`${user.mount.containerPath}\`, which is the path the app is given, and read each plan before you confirm it: stop if it detaches the volume.`,
      );
      return;
    }
    if (user === undefined) {
      env.facts.push(`${what} is not declared: no app here runs as a role with a grant.volume on it, and Railway mounts a volume on the service that uses it. A volume that an earlier apply created is deleted by an apply that no longer declares it, which Railway refuses without \`--confirm-destructive\`.`);
      return;
    }
    const product = values.get(SETTING_PRODUCT);
    if (product !== undefined) this.problem(ERR_RAILWAY_SETTING, `${(product.path ?? [SETTING_PRODUCT]).join(".")} is ${JSON.stringify(product.value)}: this pack makes ${what} a volume of Railway's own and nothing else. Remove it, or place the volume on a target whose pack can make one`);
    const given = this.checked(values, SETTING_RESOURCE_NAME, "the volume's name in Railway", (v) => (typeof v === "string" && v.trim() !== "" ? v : undefined));
    const sizeMB = this.checked(values, SETTING_SIZE_MB, "a whole number of megabytes, 1 or more", (v) => (typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : undefined));
    env.volumes.push({ node, name: given ?? `${kebab(node.parent!.name)}-${kebab(node.name)}`, ...(sizeMB !== undefined ? { sizeMB } : {}) });

    if (user.mount.readOnly) env.facts.push(`${what} is granted to ${user.name} with access read, and nothing enforces it: Railway has no read-only mount, so the app can also write there.`);
    env.facts.push(
      user.app.subType === APP_SUBTYPE_JOB
        ? `${what} is for ${user.name}, a job: Railway's documentation says nothing against a volume on a scheduled service, and it has not been tried. Look at the first run.`
        : `${what} is for ${user.name}: Railway stops the running deployment before it starts the next, so each deploy has a short downtime, also with a health check.`,
    );
    env.facts.push(`${what} is owned by root: when the image of ${user.name} runs as another account it cannot write there. Set environments.${env.node.name}.variables.${nodeAddress(user.app)}.${RAILWAY_RUN_UID} to "0", and Railway runs it as root.`);
    this.volumeBackups(env, what, user.name, values);
    this.unused(env, what, values, [SETTING_PRODUCT, SETTING_PROVISION, SETTING_RESOURCE_NAME, SETTING_MOUNT_PATH, SETTING_SIZE_MB, SETTING_BACKUP_SCHEDULE, SETTING_BACKUP_DAYS]);
  }

  /**
   * The backups the settings ask for, as a step to do by hand. The SDK's types have `backupSchedules`
   * on a mount, and version 3.17.0 leaves it out of what it sends, without a word: written in the
   * file, it would look like a backup and make none.
   */
  private volumeBackups(env: RailwayEnvironment, what: string, app: string, values: Values): void {
    const schedule = values.get(SETTING_BACKUP_SCHEDULE)?.value;
    const days = values.get(SETTING_BACKUP_DAYS)?.value;
    if (days === 0) {
      env.facts.push(`${what} has its backups off (\`${SETTING_BACKUP_DAYS}\` is 0): the file starts none. Turn off by hand any that the service's Backups tab in Railway shows.`);
      return;
    }
    if (schedule === undefined && days === undefined) return;
    const asked = [[SETTING_BACKUP_SCHEDULE, schedule], [SETTING_BACKUP_DAYS, days]].filter(([, v]) => v !== undefined).map(([k, v]) => `\`${String(k)}\` ${JSON.stringify(v)}`);
    const like = typeof schedule === "string" ? volumeBackup(schedule) : undefined;
    const step = like === undefined ? "Turn on the nearest of Railway's own: Daily (kept 6 days), Weekly (27) or Monthly (89)" : `Turn on ${like.name}, which Railway runs at a time of its own and keeps for ${like.days} days`;
    env.facts.push(`${what} has ${asked.join(", ")} in the settings, and nothing here starts a backup: version ${RAILWAY_SDK_VERSION} of the SDK drops a volume's backup schedule. ${step}, in the Backups tab of ${app}'s service.`);
  }

  /** Railway's Redis has one login, so what each role may touch is not enforced: one fact per role granted on it. */
  private cacheRoles(env: RailwayEnvironment, cache: MetaData, what: string): void {
    // ADR-0039: resolving, every system's effective roles and each role's effective grants.
    for (const role of this.root.children().flatMap((s) => s.children().filter((c) => c.type === TYPE_ROLE))) {
      const grants = role.children().filter((g) => g.type === TYPE_GRANT && g.subType === GRANT_SUBTYPE_KEY_VALUE && grantResource(g) === cache);
      if (grants.length === 0) continue;
      const asked = grants.map((g) => {
        const prefix = stringAttr(g, GRANT_ATTR_KEY_PREFIX);
        return `${String(g.attr(GRANT_ATTR_ACCESS))} on ${prefix === undefined ? "every key" : `keys starting \`${prefix}\``}`;
      });
      env.facts.push(`role.${role.subType} ${local(role)} is granted ${asked.join(" and ")} of ${what}, and nothing enforces it: Railway's Redis gives every app its one login, which reads and writes every key. Where that matters, give the role a cache of its own.`);
    }
  }

  private logins(env: RailwayEnvironment, d: Database): void {
    for (const l of d.script?.logins ?? []) {
      const to = env.services.flatMap((s) => s.variables.filter((v) => v.key === l.key).map((v) => ({ service: s.name, variable: v.name })));
      const store = this.store(env, l.keySource);
      const from = this.readable(store, l.key);
      if (from !== undefined) d.logins.push({ name: l.name, password: { kind: "copy", from } });
      else if (l.keySource === "generated" && store?.store.product === STORE_PRODUCT_RAILWAY && to.length > 0) d.logins.push({ name: l.name, password: { kind: "generate", to } });
      else {
        const where = l.keySource === "generated" && store?.store.product === STORE_PRODUCT_RAILWAY && to.length === 0 ? `no service here runs as it, so its password is kept nowhere on Railway` : `its password is key \`${l.key}\` in ${storeText(store)}, which ${FILE_PROVISION} cannot read`;
        env.facts.push(`Login ${l.name} of ${local(d.node)}: ${where}. Run \`${FILE_PROVISION} ${env.name}\`, then set it by hand: \`railway connect ${shellWord(d.name)} --environment ${env.name}\`, and \`\\password ${l.name}\` there.`);
      }
    }
  }

  // ── secrets ────────────────────────────────────────────────────────────────────────────────

  /** The store a key is kept in here: its credential's (`credentials.<credential>.store`, else adopted), else by where the key comes from. */
  private store(env: RailwayEnvironment, source: KeySource | undefined, credential?: string): ResolvedStore | undefined {
    if (credential !== undefined) return resolveCredentialStore(this.settings, credential, env.node.name);
    return source === "adopted" ? resolveAdoptedStore(this.settings, env.node.name) : resolveGeneratedStore(this.settings, env.target);
  }

  /** Where the scripts read `key`: undefined when they cannot, so that it is set by hand. */
  private readable(store: ResolvedStore | undefined, key: string): SecretPlace | undefined {
    // Railway never gives a sealed variable's value back.
    if (store === undefined || store.store.product === STORE_PRODUCT_RAILWAY) return undefined;
    const place = secretPlace(store, key);
    if ("problem" in place) {
      if (!this.problems.some((p) => p.message === place.problem)) this.problem(ERR_RAILWAY_SETTING, place.problem);
      return undefined;
    }
    return readableKey(place) ? place : undefined;
  }

  // ── services ───────────────────────────────────────────────────────────────────────────────

  private service(env: RailwayEnvironment, node: MetaData, locations: readonly MetaData[]): void {
    const what = `app.${node.subType} ${local(node)}`;
    const processes = readProcesses(node);
    const build = readBuild(node);
    const job = node.subType === APP_SUBTYPE_JOB;
    const fact = (text: string): void => void env.facts.push(`${what} ${text}`);
    if (node.subType === APP_SUBTYPE_CLIENT && processes.length === 0) {
      fact("is files a browser or a device loads, not a process: Railway has no setting that serves a directory. Serve it with a process (runtime.process @command), or from a static host.");
      return;
    }
    const ref = envRef(env.node);
    const values = resolveApp(this.settings, { app: nodeAddress(node), ...(ref !== undefined ? { environment: ref } : {}) });
    const at = `environments.${env.node.name}.apps.${nodeAddress(node)}`;
    const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v : undefined);
    const tag = this.checked(values, SETTING_TAG, "the image's tag", (v) => (typeof v === "number" ? String(v) : text(v)));
    const repo = this.checked(values, SETTING_GITHUB_REPO, 'the GitHub repository as "owner/name"', (v) => (typeof v === "string" && GITHUB_REPO_PATTERN.test(v) ? v : undefined));
    const branch = this.checked(values, SETTING_BRANCH, "a branch's name", text);
    const checkSuites = this.checked(values, SETTING_CHECK_SUITES, "true or false", (v) => (typeof v === "boolean" ? v : undefined));
    const replicas = this.checked(values, SETTING_REPLICAS, "a whole number, 1 or more", (v) => (typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : undefined));
    const chosen = this.checked(values, SETTING_SOURCE, `"${SOURCE_REPO}" or "${SOURCE_UPLOAD}"`, (v) => SOURCES.find((s) => s === v));
    const name = this.serviceName(values, node);

    const mounts = this.mounts(env, node);
    const ways = "keep the files in a resource.objectStore, or place the app on another target";
    if (mounts.length > 1) this.problem(ERR_RAILWAY_VOLUME, `${what} in ${env.node.name} uses ${mounts.map((m) => `resource.volume ${local(m.resource)}`).join(" and ")}: a Railway service has one volume. Keep both kinds of files on one volume, ${ways}`);
    if (mounts.length > 0 && !job && replicas !== undefined && replicas > 1) {
      this.problem(ERR_RAILWAY_VOLUME, `${what} in ${env.node.name} uses resource.volume ${local(mounts[0]!.resource)}, and ${(values.get(SETTING_REPLICAS)?.path ?? [SETTING_REPLICAS]).join(".")} is ${replicas}: Railway runs one copy of a service that has a volume. Run one copy, ${ways}`);
    }
    // One the file does not declare (it exists already, or was refused above) is not mounted by it either.
    const mounted = mounts.flatMap((m) => env.volumes.filter((v) => v.node === m.resource).map((v) => ({ volume: v.name, path: m.containerPath })))[0];

    const image = build?.kind === BUILD_SUBTYPE_IMAGE ? build.repository : undefined;
    const context = build?.context?.replace(/^\.?\/+|\/+$/g, "").replace(/^\.$/, "") ?? "";
    let dockerfile = build?.path?.replace(/^\.?\/+/, "");
    let source: Service["source"];
    if (image !== undefined) {
      const digest = imageDigest(values, node);
      if (tag === undefined && digest === undefined) {
        fact(`is not declared: the settings give its image no tag. Set ${at}.${SETTING_TAG}, or ${at}.${SETTING_DIGEST}. A service an earlier apply created is deleted by an apply that no longer declares it, which Railway refuses without \`--confirm-destructive\`.`);
        return;
      }
      source = { image: digest === undefined ? imageName(node, image, tag) : `${imageName(node, image)}@${digest}`, ...(tag !== undefined ? { version: tag } : {}) };
      if (chosen !== undefined) this.problem(ERR_RAILWAY_SETTING, `${at}.${SETTING_SOURCE} is "${chosen}", and the app runs the image ${image}: an image is its own source. Remove the setting`);
      const unused = ([[SETTING_GITHUB_REPO, repo], [SETTING_BRANCH, branch], [SETTING_CHECK_SUITES, checkSuites]] as const).filter(([, v]) => v !== undefined);
      if (unused.length > 0) fact(`runs an image, so the settings' ${unused.map(([k, v]) => `\`${k}\` ${JSON.stringify(v)}`).join(", ")} say nothing about it: an image has no repository, branch or check suites to wait for.`);
    } else {
      const upload = chosen === SOURCE_UPLOAD;
      if (upload && repo !== undefined) this.problem(ERR_RAILWAY_SETTING, `${at}.${SETTING_SOURCE} is "${SOURCE_UPLOAD}", and ${at}.${SETTING_GITHUB_REPO} names ${repo}: a service has one source. Remove one of them`);
      if (chosen === SOURCE_REPO && repo === undefined) this.problem(ERR_RAILWAY_SETTING, `${at}.${SETTING_SOURCE} is "${SOURCE_REPO}", and ${at}.${SETTING_GITHUB_REPO} is not set: give the GitHub repository as "owner/name"`);
      // Railway receives the build's directory alone, from GitHub by its root directory or from
      // deploy.sh by `railway up --path-as-root`, so a Dockerfile outside it cannot be read.
      const fetched = repo !== undefined || upload;
      const inside = context !== "" && (dockerfile === undefined || dockerfile.startsWith(`${context}/`));
      const rooted = fetched && inside;
      if (rooted && dockerfile !== undefined) dockerfile = dockerfile.slice(context.length + 1);
      if (context !== "" && !rooted) {
        fact(
          fetched
            ? `builds in \`${context}\`, and its Dockerfile \`${dockerfile}\` is outside it, where Railway would not find it. ${upload ? "deploy.sh uploads the repository's root" : "Railway builds it from the repository's root"}: write the Dockerfile for that, or move it into the directory.`
            : `builds in \`${context}\`, and only a GitHub source or an upload has a root directory in the file. Set the service's root directory in Railway.`,
        );
      }
      if (repo !== undefined) {
        source = { repo, ...(branch !== undefined ? { branch } : {}), ...(rooted ? { rootDirectory: `/${context}` } : {}), ...(checkSuites !== undefined ? { checkSuites } : {}) };
        if (isOn(values, SETTING_REQUIRE_RELEASE_TAG)) fact(`has \`${SETTING_REQUIRE_RELEASE_TAG}\` in the settings, and Railway builds ${repo} on each push: ${FILE_DEPLOY} checks only the checkout it runs in, so a commit no tag names can still be deployed. Let only tagged commits reach the branch.`);
      } else if (upload) {
        source = { upload: rooted ? context : "" };
        const unused = ([[SETTING_BRANCH, branch], [SETTING_CHECK_SUITES, checkSuites]] as const).filter(([, v]) => v !== undefined);
        if (unused.length > 0) fact(`is uploaded, so the settings' ${unused.map(([k, v]) => `\`${k}\` ${JSON.stringify(v)}`).join(", ")} say nothing about it: an upload has no branch or check suites to wait for.`);
        fact(`is uploaded by deploy.sh (\`railway up\` of \`${rooted ? context : "."}\` in the repository), on every run of it: a push deploys nothing, and the file declares the service with no source, as Railway records an uploaded one.`);
      } else {
        fact(`has no source: it declares no build.image, and the settings name no repository. Set ${at}.${SETTING_GITHUB_REPO} to have Railway build it from GitHub, or ${at}.${SETTING_SOURCE} to "${SOURCE_UPLOAD}" to have deploy.sh upload it with \`railway up\`.`);
      }
      if (tag !== undefined) fact(`has a \`${SETTING_TAG}\` in the settings, which names an image's tag: it is built from ${upload ? "an upload" : "a repository"}, so its version is ${upload ? "the uploaded checkout's" : "the commit"}.`);
    }
    if (build?.kind === BUILD_SUBTYPE_STATIC) {
      fact(`is a build.static${build.directory === undefined ? "" : ` of \`${build.directory}\``}: Railway has no setting that serves a directory of files. Serve it with its process's @command, or from a static host.`);
    }
    for (const p of processes) {
      if (p.pausable === true) fact(`has a process, ${p.name}, that is @pausable: Railway cannot hold a pause, since a push or a deploy starts the service again and a schedule cannot be switched off. \`control.sh pause\` changes nothing, says so and exits 2.`);
      if (p.healthCommand !== undefined) fact(`has a process, ${p.name}, with @healthCommand (${p.healthCommand.join(" ")}): Railway checks health only over HTTP (healthcheckPath), so no command health check is written.`);
    }
    for (const p of processes.slice(1)) fact(`has a second process, ${p.name}: a Railway service runs one, and the file declares the first. Run this one as an app of its own.`);

    let cron: string | undefined;
    const schedule = job ? stringAttr(node, APP_ATTR_SCHEDULE) : undefined;
    const triggers = job
      ? [
          ...refList(node, APP_ATTR_ON_MESSAGES).map((x) => `@onMessages ${x}`),
          ...refList(node, APP_ATTR_ON_EVENTS).map((x) => `@onEvents ${x}`),
          ...refList(node, APP_ATTR_ON_FILES).map((x) => `@onFiles ${x}`),
        ]
      : [];
    if (triggers.length > 0) {
      fact(`declares ${triggers.join(", ")}: Railway cannot start a job from a queue message, event or new file. Run an app.service worker that polls, or trigger it from outside.`);
    }
    if (schedule !== undefined) {
      const zone = stringAttr(node, APP_ATTR_TIME_ZONE);
      if (zone !== undefined && zone !== UTC_TIME_ZONE) {
        this.problem(
          ERR_RAILWAY_SCHEDULE,
          `${what}: Railway runs schedules in UTC only, and @timeZone is ${JSON.stringify(zone)}: remove @timeZone and give @schedule in UTC, or run the job on a platform that keeps a zone`,
        );
      } else {
        const read = cronSchedule(schedule);
        if ("why" in read) this.problem(ERR_RAILWAY_SCHEDULE, `${what}: Railway cannot keep @schedule "${schedule}": ${read.why}`);
        else {
          cron = read.cron;
          fact(`runs on "${schedule}" in UTC. Railway may start a run some minutes late, and skips one that is due while the last is still going; the job has to exit when it is done.`);
        }
      }
    } else if (job && triggers.length === 0) fact("has no schedule: Railway runs it once at each deployment. Run it again with `railway redeploy`.");

    const port = processes[0]?.port;
    const hosts = publicHosts(this.settings, env.node, node, locations);
    const freeAddress = hosts.length === 0 && node.attr(APP_ATTR_PUBLIC) === true;
    if (hosts.length > 0) {
      fact(`answers at ${hosts.join(", ")}: the file attaches ${hosts.length === 1 ? "the domain" : "the domains"}, and the DNS record Railway shows for ${hosts.length === 1 ? "it" : "each"} is set by hand at the DNS provider.`);
      if (port === undefined) fact("has a domain and declares no port: Railway sends the domain's requests to the port it finds the process listening on. Declare runtime.process @port to fix it.");
    } else if (freeAddress) {
      fact(`is public, and the settings give it no host name here: \`deploy.sh\` gives it Railway's own free address (\`railway domain\`, a name under \`up.railway.app\`), which the file cannot hold and the plan leaves out. For a name of your own, set environments.${env.node.name}.hosts.${nodeAddress(node)}. The address stays when the service stops being public: remove it by hand.`);
      if (port === undefined) fact("has a free address and declares no port: Railway sends the address's requests to the port it finds the process listening on. Declare runtime.process @port to fix it.");
    }
    const routePaths = publicPaths(this.settings, env.node, node);
    if (routePaths.length > 0) {
      fact(`has route paths (${routePaths.join(", ")}) in the settings: Railway custom domains route whole hosts, not paths.`);
    }
    this.unused(env, what, values, [SETTING_TAG, ...(image !== undefined ? [SETTING_DIGEST] : []), SETTING_REQUIRE_RELEASE_TAG, SETTING_REQUIRE_IMAGE_DIGEST, SETTING_GITHUB_REPO, SETTING_BRANCH, SETTING_CHECK_SUITES, SETTING_REPLICAS, SETTING_SERVICE, SETTING_SOURCE, SETTING_CONSUMER_GROUP, SETTING_LOAD_KEYS]);
    const checks = loadsKeys(values);
    if (checks && processes[0]?.command === undefined) {
      this.problem(ERR_RAILWAY_SETTING, `${(values.get(SETTING_LOAD_KEYS)?.path ?? [SETTING_LOAD_KEYS]).join(".")} is true, and ${what} has no process with a @command: Railway would start the image's own command, which checks no key. Declare runtime.process @command`);
    }
    const declared = build === undefined || (build.watchInclude.length === 0 && build.watchExclude.length === 0) ? [] : [...(build.watchInclude.length > 0 ? build.watchInclude : ["**"]), ...build.watchExclude.map((g) => `!${g}`)];

    env.services.push({
      node,
      name,
      ...(source !== undefined ? { source } : {}),
      ...(build !== undefined ? { build } : {}),
      ...(dockerfile !== undefined ? { dockerfile } : {}),
      ...(processes[0] !== undefined ? { process: processes[0] } : {}),
      ...(port !== undefined ? { port } : {}),
      ...(cron !== undefined ? { cron } : {}),
      hosts,
      freeAddress,
      ...(replicas !== undefined && !job ? { replicas } : {}),
      watch: declared,
      ...(mounted !== undefined ? { mount: mounted } : {}),
      variables: [],
      ...(checks ? { checked: [] } : {}),
    });
  }

  /**
   * Services of one environment built from one GitHub repository each deploy on a push to their
   * branch. Unless the build says which files it watches, a service with a root directory watches
   * that directory, and one built from the repository's root watches all but the others' root
   * directories, so a change in one service's folder does not deploy the others.
   */
  private sharedRepositories(env: RailwayEnvironment): void {
    const byRepo = new Map<string, Service[]>();
    for (const s of env.services) if (s.source !== undefined && "repo" in s.source) byRepo.set(s.source.repo, [...(byRepo.get(s.source.repo) ?? []), s]);
    for (const [repo, sharing] of byRepo) {
      if (sharing.length < 2) continue;
      const folder = (s: Service): string | undefined => (s.source !== undefined && "repo" in s.source ? s.source.rootDirectory : undefined);
      for (const s of sharing) {
        const what = `app.${s.node.subType} ${local(s.node)}`;
        const others = sharing.filter((o) => o !== s);
        const with_ = `shares repository ${repo} with ${others.map((o) => `service "${o.name}"`).join(", ")}`;
        if (s.watch.length > 0) continue;
        const own = folder(s);
        if (own !== undefined) {
          s.watch.push(`${own}/**`);
          env.facts.push(`${what} ${with_}, and deploys on a push that changes \`${own}/\`, its root directory: Railway fetches nothing else to build it.`);
          continue;
        }
        const theirs = [...new Set(others.map(folder).filter((f): f is string => f !== undefined))].sort();
        if (theirs.length === 0) {
          env.facts.push(`${what} ${with_}, and builds from the repository's root, as they do: a push that changes any file deploys each of them. Declare build @watchInclude for the files each one builds from.`);
          continue;
        }
        s.watch.push("**", ...theirs.map((f) => `!${f}/**`));
        env.facts.push(`${what} ${with_}, builds from the repository's root, and deploys on a push that changes a file outside ${theirs.map((f) => `\`${f}/\``).join(", ")}. If it builds from a file there, declare build @watchInclude.`);
      }
    }
  }

  // ── variables ──────────────────────────────────────────────────────────────────────────────

  private variables(env: RailwayEnvironment, s: Service): void {
    const what = `app.${s.node.subType} ${local(s.node)}`;
    const byHand: string[] = [];
    const provisions = this.provisions(env);
    const mounts = this.mounts(env, s.node);
    const buildOnlyOnImage: string[] = [];
    const all = appVariables(this.settings, env.node, s.node, this.contract.get(nodeAddress(s.node)) ?? [], { provisions });
    s.checked?.push(...heldKeys(all));
    const optional = new Set(s.checked?.filter((k) => !k.required).map((k) => k.name));
    for (const v of all) {
      if (v.phase === "build" && s.source !== undefined && "image" in s.source) {
        buildOnlyOnImage.push(`\`${v.name}\``);
        continue;
      }
      const found = this.variable(env, s, v, mounts);
      // keys-axi hands over a named key or fails, so with it every key has to be in the store.
      const read: Variable = optional.has(v.name) && found.copy?.reader !== READER_KEYS_AXI ? { ...found, optional: true } : found;
      s.variables.push(read);
      if (read.value === undefined && read.copy === undefined && !this.generated(env, v)) {
        byHand.push(`\`${v.name}\` (${v.key !== undefined ? `key \`${v.key}\` in ${storeText(this.store(env, v.keySource, v.credential))}` : `the ${v.output} of ${v.of}`})`);
      }
    }
    if (buildOnlyOnImage.length > 0) {
      env.facts.push(`${what} has build-time setting${buildOnlyOnImage.length === 1 ? "" : "s"} ${buildOnlyOnImage.join(", ")} (@phase: build): it runs a pre-built image, so Railway does not build it and cannot pass build variables.`);
    }
    if (byHand.length > 0) {
      env.facts.push(`${what} reads ${byHand.join(", ")}, and nothing here sets ${byHand.length === 1 ? "it" : "them"}. Pipe each value in: \`… | railway variable set <NAME> --stdin --service ${shellWord(s.name)} --environment ${env.name} --skip-deploys\`. Sealing one is done in Railway's dashboard.`);
    }
    const port = s.port;
    if (port !== undefined && !s.variables.some((v) => v.name === PORT)) {
      s.variables.push({ name: PORT, from: "the port its process listens on", value: String(port) });
      s.variables.sort((a, b) => cmp(a.name, b.name));
    }
    this.release(env, s, what);
  }

  /** True for the password of a login whose store is Railway: provision.sh makes it and sets it on every service that reads it. */
  private generated(env: RailwayEnvironment, v: NameVariable): boolean {
    if (v.keySource !== "generated" || this.store(env, v.keySource, v.credential)?.store.product !== STORE_PRODUCT_RAILWAY) return false;
    return env.databases.some((d) => d.script?.logins.some((l) => l.key === v.key) === true);
  }

  private variable(env: RailwayEnvironment, s: Service, v: NameVariable, mounts: readonly VolumeMount[]): Variable {
    const database = env.databases.find((d) => nodeAddress(d.node) === v.of);
    if (database !== undefined) {
      const outputs: Readonly<Record<string, string>> = DATABASE_OUTPUTS[database.engine];
      const output = outputs[v.output];
      if (output !== undefined) return { name: v.name, from: `the ${v.output} of ${local(database.node)}`, value: { database: database.name, output } };
    }
    if (v.secret === true && v.key !== undefined) {
      const store = this.store(env, v.keySource, v.credential);
      const copy = this.readable(store, v.key);
      const from = `key ${v.key}, in store ${store?.name ?? "(none named)"}`;
      return { name: v.name, from, key: v.key, ...(copy !== undefined ? { copy } : {}) };
    }
    if (v.value !== undefined) return { name: v.name, from: v.of === nodeAddress(s.node) ? "the settings" : `the ${v.output} of ${shortened(v.of)}`, value: v.value };
    const mount = v.output === OUTPUT_PATH ? mounts.find((m) => nodeAddress(m.resource) === v.of) : undefined;
    if (mount !== undefined) return { name: v.name, from: `the ${v.output} of ${shortened(v.of)}`, value: mount.containerPath };
    if (v.output === OUTPUT_ADDRESS) {
      const address = this.address(env, s, v.of);
      if (address !== undefined) return { name: v.name, from: `the address of ${shortened(v.of)}`, value: address };
    }
    return { name: v.name, from: `the ${v.output} of ${shortened(v.of)}, set by hand` };
  }

  /** Where `s` calls `api`: the settings' address, the provider's private one in this project, or the public host of the copy it reaches. */
  private address(env: RailwayEnvironment, s: Service, api: string): string | undefined {
    const given = this.settings.data.environments?.[env.node.name]?.addresses?.[api];
    if (typeof given === "string") return given;
    const provider = this.providerOf.get(api);
    if (provider === undefined) return undefined;
    const beside = env.services.find((x) => x.node === provider);
    if (beside?.port !== undefined) return `http://\${{${beside.name}.${RAILWAY_PRIVATE_DOMAIN}}}:${beside.port}`;
    const from = new Set(this.estate.apps.filter((a) => a.app === s.node && a.environment === env.node && a.target === env.target).flatMap((a) => a.locations.map((l) => nodeAddress(regionOf(l)))));
    const hosts = new Set<string>();
    for (const e of addressList(this.root)) {
      if (e.kind !== ADDRESS_RESOLVED || e.environment !== env.node.resolutionKey() || e.app !== nodeAddress(s.node) || e.api !== api || !from.has(e.from)) continue;
      for (const copy of this.estate.apps.filter((a) => a.app === provider && a.environment === env.node)) {
        const reached = copy.locations.filter((l) => e.reaches.includes(`${copy.deployment.name}@${nodeAddress(regionOf(l))}`));
        for (const host of publicHosts(this.settings, env.node, provider, reached)) hosts.add(host);
      }
    }
    return hosts.size === 1 ? `https://${[...hosts][0]!}` : undefined;
  }

  /** What says which release is running: the names the systemd pack gives an app, where Railway can fill them. */
  private release(env: RailwayEnvironment, s: Service, what: string): void {
    const add = (name: string, value: string, from: string): void => void s.variables.push({ name, value, from });
    add("RELEASE_PROJECT", s.node.parent!.resolutionKey(), "the system");
    add("RELEASE_APP", nodeAddress(s.node), "the app");
    add("RELEASE_ENVIRONMENT", env.node.name, "the environment");
    const source = s.source;
    if (source === undefined) {
      env.facts.push(`${what} is not told its version, git commit or repository (RELEASE_VERSION, RELEASE_COMMIT, RELEASE_REPOSITORY): it has no source here, and Railway knows none for an upload.`);
      return;
    }
    if ("upload" in source) {
      for (const name of RELEASE_VARIABLES) s.variables.push({ name, from: `set by ${FILE_DEPLOY} from the checkout it uploads`, release: true });
      env.facts.push(`${what} is told its release (${RELEASE_VARIABLES.join(", ")}) by ${FILE_DEPLOY}, which sets them before each upload and names the version and commit in the deployment's message (\`railway up --message\`): Railway knows none of them for an upload. An upload by hand leaves the values of the last one.`);
    } else if ("image" in source) {
      if (source.version !== undefined) add("RELEASE_VERSION", source.version, "the image's tag");
      env.facts.push(`${what} runs an image Railway pulls itself, so ${FILE_DEPLOY} cannot see whether it was built from uncommitted changes, or from a release tag. Build it with a script that refuses them, and pin its digest (${SETTING_DIGEST}).`);
      env.facts.push(`${what} is not told its git commit or repository (RELEASE_COMMIT, RELEASE_REPOSITORY): Railway knows none for an image. Read them from the image's labels \`org.opencontainers.image.revision\` and \`org.opencontainers.image.source\`, where its publisher sets them: \`docker buildx imagetools inspect --format '{{json .Image}}' ${source.image}\`.`);
    } else {
      const commit = `\${{${RAILWAY_GIT_COMMIT_SHA}}}`;
      add("RELEASE_VERSION", commit, "the commit, which is its version");
      add("RELEASE_COMMIT", commit, "filled in by Railway");
      add("RELEASE_REPOSITORY", `https://github.com/${source.repo}`, "the repository it is built from");
      env.facts.push(`${what} is told its version and git commit by Railway, which knows them only for a deployment that a push to GitHub started: RELEASE_VERSION and RELEASE_COMMIT are empty after any other.`);
    }
    env.facts.push(`${what} is not told which commit of the deploying repository the files came from (RELEASE_DEPLOY_COMMIT): naming it in the file would change the file at every commit. Railway's deployment history has who applied what, and when.`);
  }
}

/** The package left off an address: `Rates.db` for `quillhaven::rates::Rates.db`. */
const shortened = (address: string): string => address.slice(address.lastIndexOf("::") + 2);

function storeText(s: ResolvedStore | undefined): string {
  if (s === undefined) return "no store: the settings name none";
  const { product, ...rest } = s.store;
  return `store ${s.name} (${[product, ...Object.entries(rest).map(([k, v]) => `${k} ${String(v)}`)].join(", ")})`;
}

/** A word for bash: bare when safe, else single-quoted. */
export function shellWord(s: string): string {
  return /^[A-Za-z0-9_./:@-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Every project of `root` under `settings` that runs on Railway. Throws one {@link RailwayError} with every problem. */
export function railwayProjects(root: MetaRoot, settings: Settings): Project[] {
  const platforms = Object.values(settings.data.platforms ?? {});
  if (!platforms.some((p) => p.emitter === RAILWAY_EMITTER)) return [];
  const planner = new Planner(root, settings);
  const projects = planner.plan();
  if (planner.problems.length > 0) throw new RailwayError(planner.problems);
  return projects.filter((p) => p.environments.length > 0);
}
