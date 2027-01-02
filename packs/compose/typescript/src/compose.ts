// Docker Compose, one site (design slice 8, part 1): one Compose project per environment, system
// and target, for every target whose platform's `emitter` setting is `compose`.
//
// Nothing here names or places anything itself. What runs on each target is the delivery pack's
// placement (`estateTargets`); every name, variable and key is the names contract's
// (`namesContract`, `adminKey`); each database's roles and grants are the delivery pack's
// provisioning script, copied byte for byte (`provisioningSql`); the product, version and sizes are
// the settings' (`resolveResource`, `resolveApp`); the store a key is read from is the settings'
// (`resolveGeneratedStore`, `resolveAdoptedStore`). This module lays those out as Compose files.
//
// Each `runtime.process` of an app is one service, with the systemd pack's meaning; its health page is
// asked by deploy.sh (health.ts), and what Compose does not keep of it is listed.
//
// It runs `resource.rdb` (PostgreSQL), `resource.keyValue` (Valkey) and `resource.volume`. Every
// other kind, and a product it does not start, is left to the apps' variables and listed in
// `unexpressed.md`, as is everything a single site cannot hold: copies on other targets, zones,
// schedules and the address of an API run elsewhere.
import { posix } from "node:path";
import {
  APP_ATTR_ON_EVENTS,
  APP_ATTR_ON_FILES,
  APP_ATTR_ON_MESSAGES,
  APP_ATTR_PUBLIC,
  APP_ATTR_SCHEDULE,
  APP_ATTR_TIME_ZONE,
  APP_SUBTYPE_CLIENT,
  APP_SUBTYPE_JOB,
  GRANT_ATTR_ACCESS,
  GRANT_ATTR_KEY_PREFIX,
  GRANT_SUBTYPE_KEY_VALUE,
  RESOURCE_ATTR_VOLATILE,
  RESOURCE_SUBTYPE_KEY_VALUE,
  RESOURCE_SUBTYPE_RDB,
  RESOURCE_SUBTYPE_VOLUME,
  ROLE_SUBTYPE_GROUP,
  TYPE_GRANT,
  TYPE_ROLE,
  toKebabCase,
  toSnakeCase,
  type MetaData,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import {
  BUILD_SUBTYPE_DOCKERFILE,
  CONTROL_NAME,
  FILE_CONTROL,
  FILE_LOAD_KEYS,
  FILE_ROLLBACK,
  KEPT_RELEASES,
  LoadKeysError,
  NOTHING_PAUSABLE,
  ROLLBACK_NOTE,
  ROLLBACK_NEW_TABLES,
  ROLLBACK_SCHEMA,
  ROLLBACK_SECTION,
  STAYS_STOPPED,
  controlUsage,
  credentialName,
  ENVIRONMENT_ATTR_LIFESPAN,
  ENVIRONMENT_ATTR_PURPOSE,
  OUTPUT_PATH,
  RDB_ACCESS_READ_WRITE,
  adminKey,
  appVariables,
  envRef,
  estateTargets,
  grantResource,
  identityLabels,
  imageDigest,
  imageName,
  infisicalAddress,
  isLoaded,
  isExistingResource,
  keyFiles,
  keyVariable,
  loadPlan,
  loadReadme,
  loadScript,
  localFileVariable,
  PASSWORD_OUTPUT,
  namesContract,
  type NamesContract,
  LABEL_MODEL,
  nodeAddress,
  ownerOf,
  provisioningSql,
  publicPaths,
  readBuild,
  readProcesses,
  refList,
  RESTART_ALWAYS,
  RESTART_NEVER,
  RESTART_ON_FAILURE,
  roleName,
  roleOf,
  rolesHeldBy,
  roleSecretKey,
  SETTING_HOST_PATH,
  SETTING_LOAD_KEYS,
  STORE_PRODUCT_INFISICAL,
  snapshotStep,
  stampChecks,
  stampFiles,
  stampFrom,
  StampError,
  stringAttr,
  volumeMounts,
  type AppOnTarget,
  type EstateTargets,
  type KeySource,
  type Lifespan,
  type LoadPlan,
  type NameApp,
  type NameResource,
  type NameVariable,
  type Process,
  type ProvisioningScript,
  type Purpose,
  type ResourceOnTarget,
  type SnapshotStep,
  type VolumeMount,
} from "@metaobjectsdev/pack-delivery";
import {
  SETTING_BACKUP_DAYS,
  SETTING_BACKUP_SCHEDULE,
  SETTING_RESOURCE_NAME,
  resolveAdoptedStore,
  resolveCredentialStore,
  resolveApp,
  resolveGeneratedStore,
  resolveResource,
  resolveTarget,
  type ResolvedStore,
  type Settings,
} from "@metaobjectsdev/sdk";
import {
  APP_SETTING_REPLICAS,
  CHECKOUT_VARIABLES,
  COMPOSE_EMITTER,
  COMPOSE_PACKAGE,
  COMPOSE_TEST_FILE,
  DEFAULT_HEALTH_TIMEOUT_SECONDS,
  ERR_COMPOSE_KEYS,
  ERR_COMPOSE_SERVICE_CLASH,
  ERR_COMPOSE_VOLUME,
  JOBS_PROFILE,
  LOOPBACK,
  POSTGRES_DATA_DIR_SINCE,
  POSTGRES_SINCE,
  POSTGRES_PORT,
  PRODUCT_POSTGRES,
  PRODUCT_VALKEY,
  STORE_ENV_FILE,
  VALKEY_PORT,
  SETTINGS_INPUT,
  STEADY_LOADING_SECONDS,
  STEADY_SECONDS,
  TEST_DATA_CAP,
  TEST_PROJECT_SUFFIX,
} from "./constants.js";
import { controlBody, type ControlledService } from "./control.js";
import { DOCKER_HOST_SH, healthySh } from "./health.js";
import { PAUSE_SH } from "./pause.js";
import { GO_BACK_SH, keepSh, ROLLBACK_USAGE, rollbackBody } from "./rollback.js";
import { composeLiteral, required, yamlKey, yamlString } from "./yaml.js";
import { GENERATED_EDIT_NOTE } from "@metaobjectsdev/codegen-ts";

/** One file of the tree, its path relative to the generator's output directory. */
export interface ComposeFile {
  readonly path: string;
  readonly content: string;
}

/**
 * Two services of a project, two projects or one variable's two values would clash, or a name is one no script can carry
 * (`ERR_COMPOSE_SERVICE_CLASH`); or a volume cannot be mounted as the settings have it (`ERR_COMPOSE_VOLUME`); or an app cannot load its own keys (`ERR_COMPOSE_KEYS`). Every case is listed.
 */
export class ComposeError extends Error {
  constructor(
    readonly clashes: readonly string[],
    readonly code: typeof ERR_COMPOSE_SERVICE_CLASH | typeof ERR_COMPOSE_VOLUME | typeof ERR_COMPOSE_KEYS = ERR_COMPOSE_SERVICE_CLASH,
  ) {
    super(`The Compose projects cannot be written:\n${clashes.map((c) => `  - ${c}`).join("\n")}`);
    this.name = "ComposeError";
  }
}

const LIFESPAN_EPHEMERAL: Lifespan = "ephemeral";
const PURPOSE_TEST: Purpose = "test";
const PURPOSE_PRODUCTION: Purpose = "production";
const OUTPUT_HOST = "host";
const OUTPUT_PORT = "port";
const OUTPUT_ADDRESS = "address";
// `unless-stopped`: Docker's `always` starts a container stopped by hand again after a reboot.
/** Docker's machine, as a container calls it. */
const DOCKER_MACHINE = "host.docker.internal";
const RESTARTS: Readonly<Record<string, string>> = { [RESTART_ALWAYS]: "unless-stopped", [RESTART_ON_FAILURE]: "on-failure", [RESTART_NEVER]: "no" };

const upper = (s: string): string => toSnakeCase(s).toUpperCase();
const kebab = (s: string): string => toKebabCase(s);

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A node's name without its package: `Rates.db` for `quillhaven::rates::Rates.db`. */
function local(node: MetaData): string {
  const names: string[] = [];
  for (let n: MetaData | undefined = node; n?.parent !== undefined; n = n.parent) names.unshift(n.name);
  return names.join(".");
}

// ---------------------------------------------------------------------------------------------
// What a project holds
// ---------------------------------------------------------------------------------------------

/** How this pack runs a resource kept on the project's target. */
type Run =
  | { readonly kind: "postgres"; readonly version?: string }
  | { readonly kind: "valkey"; readonly version?: string }
  | { readonly kind: "volume" }
  | { readonly kind: "existing" }
  | { readonly kind: "elsewhere"; readonly why: string };

interface Resource {
  readonly node: MetaData;
  readonly kept: ResourceOnTarget;
  readonly names: NameResource | undefined;
  readonly service: string;
  readonly run: Run;
  readonly values: ReadonlyMap<string, { readonly value: unknown }>;
  readonly physicalName?: string;
}

interface App {
  readonly node: MetaData;
  readonly placed: AppOnTarget;
  readonly names: NameApp | undefined;
  readonly service: string;
  /** The settings' tag, replicas and the rest. */
  readonly values: ReadonlyMap<string, { value: unknown }>;
  /** Its services: one per process the model declares, or the one its image starts by itself. A job has one. */
  readonly units: readonly Unit[];
  /** The volumes the role it runs as is given. */
  readonly mounts: readonly VolumeMount[];
  /** What it loads from its key stores when it starts, where the settings ask for it. */
  readonly load?: LoadPlan;
}

/** One service of an app. */
interface Unit {
  readonly service: string;
  readonly node: MetaData;
  /** Absent when the model declares no process: the service is then written as the image runs by itself. */
  readonly process?: Process;
  /** Why Docker picks the port on its machine, when that cannot be the process's own. */
  freePort?: string;
}

/** One variable the project reads from its environment, and where its value comes from. */
interface Needed {
  readonly variable: string;
  /** A key-store key, with the store it is kept in, and the declared credential it belongs to when there is one. */
  readonly key?: { readonly key: string; readonly source: KeySource; readonly credential?: string };
  /** What a non-secret variable holds, when no key store keeps it. */
  readonly holds?: string;
  readonly usedBy: Set<string>;
}

interface Project {
  readonly platform: string;
  readonly environment: MetaData;
  readonly system: MetaData;
  readonly target: string;
  readonly dir: string;
  readonly name: string;
  readonly resources: Resource[];
  readonly apps: App[];
  readonly needed: Map<string, Needed>;
  readonly facts: string[];
  /** What in this project would clash or cannot be named, reported together once every project is written. */
  readonly clashes: string[];
  /** Volumes this pack cannot mount as the settings have them, reported together too. */
  readonly refused: string[];
  /** Why an app cannot load its keys as the settings ask, reported together too. */
  readonly unloadable: string[];
}

function need(p: Project, variable: string, usedBy: string, from: { key?: { key: string; source: KeySource; credential?: string }; holds?: string }): string {
  const n = p.needed.get(variable);
  if (n === undefined) p.needed.set(variable, { variable, ...from, usedBy: new Set([usedBy]) });
  else if (n.key?.key !== from.key?.key || n.holds !== from.holds) {
    const what = (x: { key?: { key: string }; holds?: string }): string => (x.key !== undefined ? `key ${x.key.key}` : (x.holds ?? ""));
    p.clashes.push(`${p.dir}: variable ${variable} would hold both ${what(n)} and ${what(from)}`);
  } else n.usedBy.add(usedBy);
  return variable;
}

function needKey(p: Project, key: string, source: KeySource, usedBy: string, credential?: string): string {
  return need(p, keyVariable(key), usedBy, { key: { key, source, ...(credential !== undefined ? { credential } : {}) } });
}

function resolveResourcePlan(
  kept: ResourceOnTarget,
  settings: Settings,
): { readonly run: Run; readonly values: ReadonlyMap<string, { readonly value: unknown }>; readonly physicalName?: string } {
  const kind = kept.resource.subType;
  const env = envRef(kept.environment);
  const values = resolveResource(settings, {
    kind,
    target: kept.target,
    resource: nodeAddress(kept.resource),
    ...(env !== undefined ? { environment: env } : {}),
    ...(kept.provision !== undefined ? { provision: kept.provision.node.name } : {}),
  }).values;
  const rawName = values.get(SETTING_RESOURCE_NAME)?.value;
  const physicalName = typeof rawName === "string" && rawName.trim() !== "" ? rawName : undefined;
  const extra = physicalName === undefined ? {} : { physicalName };
  if (isExistingResource(values)) return { run: { kind: "existing" }, values, ...extra };
  if (kind === RESOURCE_SUBTYPE_VOLUME) return { run: { kind: "volume" }, values, ...extra };
  const product = values.get("product")?.value;
  const v = settingValue(values, "version");
  const version = v !== undefined ? String(v) : undefined;
  const at = version !== undefined ? { version } : {};
  if (kind === RESOURCE_SUBTYPE_RDB && product === PRODUCT_POSTGRES) {
    const major = version === undefined ? undefined : Number.parseInt(version, 10);
    if (major !== undefined && major < POSTGRES_SINCE) {
      return {
        run: { kind: "elsewhere", why: `provision.sh sets passwords with psql's \\getenv, which PostgreSQL ${POSTGRES_SINCE} added, and the settings give version ${version}` },
        values,
        ...extra,
      };
    }
    return { run: { kind: "postgres", ...at }, values, ...extra };
  }
  if (kind === RESOURCE_SUBTYPE_KEY_VALUE && product === PRODUCT_VALKEY) return { run: { kind: "valkey", ...at }, values, ...extra };
  if (typeof product !== "string") return { run: { kind: "elsewhere", why: "the settings name no product for it (meta verify reports ERR_PRODUCT_UNSET)" }, values, ...extra };
  return { run: { kind: "elsewhere", why: `this pack starts no resource.${kind} on ${product} yet` }, values, ...extra };
}

const ephemeral = (p: Project): boolean => stringAttr(p.environment, ENVIRONMENT_ATTR_LIFESPAN) === LIFESPAN_EPHEMERAL;
/** A throwaway test environment, by its typed attributes and never its name: it also gets compose.test.yaml. */
const throwawayTest = (p: Project): boolean => ephemeral(p) && stringAttr(p.environment, ENVIRONMENT_ATTR_PURPOSE) === PURPOSE_TEST;

/** The provision that keeps each resource here, for the settings that differ by one. */
const provisionsOf = (p: Project): Map<string, string> =>
  new Map(p.resources.filter((r) => r.kept.provision !== undefined).map((r) => [nodeAddress(r.node), r.kept.provision!.node.name] as const));

const isVolume = (r: Resource): boolean => r.node.subType === RESOURCE_SUBTYPE_VOLUME;
/** Whether a service of this project mounts it. */
const mounted = (p: Project, r: Resource): boolean => p.apps.some((a) => a.mounts.some((m) => m.resource === r.node));
/** The Docker volume it is. */
const volumeName = (r: Resource): string => r.physicalName ?? r.names?.volume ?? r.service;

/** The directory of Docker's machine an existing volume is, when the settings say it is one and not a Docker volume. */
function hostPathOf(r: Resource): string | undefined {
  const path = r.values.get(SETTING_HOST_PATH)?.value;
  return r.run.kind === "existing" && typeof path === "string" ? path : undefined;
}

/** Records why a volume cannot be a Docker volume, or be mounted, as the settings have it. */
function checkVolumes(p: Project): void {
  for (const r of p.resources.filter(isVolume)) {
    const what = `${p.dir}: resource.volume ${local(r.node)}`;
    const product = r.values.get("product")?.value;
    const hostPath = r.values.get(SETTING_HOST_PATH)?.value;
    if (r.run.kind !== "existing") {
      if (product !== undefined) p.refused.push(`${what} has product ${JSON.stringify(product)} in the settings, and this pack makes plain Docker volumes only: remove \`product\`, or place it on a target whose pack can make one`);
      if (hostPath !== undefined) p.refused.push(`${what} has ${SETTING_HOST_PATH} ${JSON.stringify(hostPath)}, a directory that is already there, and is not marked as existing: add \`"provision": "existing"\` to it, or remove ${SETTING_HOST_PATH}`);
    } else if (hostPath !== undefined && (typeof hostPath !== "string" || !hostPath.startsWith("/"))) {
      p.refused.push(`${what} has ${SETTING_HOST_PATH} ${JSON.stringify(hostPath)}, which is not an absolute path`);
    }
  }
  for (const a of p.apps) {
    for (const m of a.mounts) {
      if (p.resources.some((r) => r.node === m.resource)) continue;
      p.refused.push(`${p.dir}: app.${a.node.subType} ${local(a.node)} uses resource.volume ${local(m.resource)}, which is not kept on target ${p.target}: a Docker volume is on one machine, so keep both on one target`);
    }
  }
}

const started = (r: Resource): boolean => r.run.kind === "postgres" || r.run.kind === "valkey";
/** An app this pack runs: every kind but app.client. */
const served = (a: App): boolean => a.node.subType !== APP_SUBTYPE_CLIENT;
const isJob = (a: App): boolean => a.node.subType === APP_SUBTYPE_JOB;

/** How many copies of each of an app's services run. */
function copiesOf(a: App): number {
  const replicas = settingValue(a.values, APP_SETTING_REPLICAS);
  return typeof replicas === "number" ? replicas : 1;
}

/** The first process is the app's own service, and each other one is `<app>-<process>`, as the systemd pack names its units. */
function unitsOf(node: MetaData): Unit[] {
  const service = kebab(node.name);
  const processes = node.subType === APP_SUBTYPE_JOB ? readProcesses(node).slice(0, 1) : readProcesses(node);
  if (processes.length === 0) return [{ service, node }];
  return processes.map((process, i) => ({ service: i === 0 ? service : `${service}-${kebab(process.name)}`, node, process }));
}

/**
 * Says which services cannot have their own port on Docker's machine. One port there has one holder,
 * so where several want it Docker picks each one's: a copy of a service, a branch's own project, or
 * another service on the same machine, whichever project it is in.
 */
function sharePorts(ps: readonly Project[], settings: Settings): void {
  const wanting = new Map<string, { p: Project; u: Unit }[]>();
  for (const p of ps) {
    const machine = resolveTarget(settings, p.target).target.host ?? p.target;
    for (const a of p.apps.filter((x) => served(x) && !isJob(x))) {
      for (const u of a.units) {
        if (u.process?.port === undefined) continue;
        if (copiesOf(a) > 1) u.freePort = `its ${copiesOf(a)} copies cannot share one`;
        else if (ephemeral(p)) u.freePort = "each branch's project needs its own";
        else {
          const key = `${machine}|${u.process.port}`;
          wanting.set(key, [...(wanting.get(key) ?? []), { p, u }]);
        }
      }
    }
  }
  for (const all of wanting.values()) {
    if (all.length < 2) continue;
    for (const { u } of all) {
      const others = all.filter((x) => x.u !== u).map((x) => `service ${x.u.service} of ${x.p.name}`);
      u.freePort = `${others.join(" and ")} ${others.length === 1 ? "listens" : "listen"} on the same one`;
    }
  }
}

/** Where the start script and what opens its stores are, inside a container. */
const LOADER_AT = `/run/${FILE_LOAD_KEYS}`;
const SECRETS_AT = "/run/secrets";

/** What one app loads when it starts, or undefined; every reason it could not is put in `p.unloadable`. */
function loadOf(p: Project, app: MetaData, units: readonly Unit[], values: App["values"], names: NameApp | undefined, settings: Settings): LoadPlan | undefined {
  const variables = appVariables(settings, p.environment, app, names?.variables ?? [], { provisions: provisionsOf(p), target: p.target });
  let load: LoadPlan | undefined;
  try {
    load = loadPlan({ settings, app, environment: p.environment, target: p.target, values, variables });
  } catch (e) {
    if (!(e instanceof LoadKeysError)) throw e;
    p.unloadable.push(...e.problems);
    return undefined;
  }
  if (load === undefined) return undefined;
  const at = `${nodeAddress(app)} in ${p.environment.name}`;
  if (units.some((u) => u.process?.command === undefined)) {
    p.unloadable.push(`${at}: "${SETTING_LOAD_KEYS}" needs the command its container starts, and the model has none: a script that loads the keys has to start it. Give each runtime.process of the app a @command, such as the CMD of its image`);
  }
  for (const s of load.stores) {
    const url = infisicalAddress(s);
    if (s.product === STORE_PRODUCT_INFISICAL && url !== undefined && /^(localhost|127\..*|\[::1\])$/.test(new URL(url).hostname)) {
      p.unloadable.push(`${at}: secrets.stores.${s.name}.url is ${url}, which inside a container is the container itself. For a relay on Docker's machine use http://${DOCKER_MACHINE}:<port>, and let the relay listen on an address containers can reach`);
    }
  }
  return load;
}

function projects(settings: Settings, estate: EstateTargets, contract: NamesContract): Project[] {
  const platforms = settings.data.platforms ?? {};
  const composeTargets = new Map<string, string>();
  for (const name of Object.keys(settings.data.targets ?? {})) {
    const t = resolveTarget(settings, name);
    if (platforms[t.platform]?.emitter === COMPOSE_EMITTER) composeTargets.set(name, t.platform);
  }
  if (composeTargets.size === 0) return [];

  const resourceNames = new Map<string, NameResource>();
  const appNames = new Map<string, NameApp>();
  for (const s of contract.systems) {
    for (const r of s.resources) resourceNames.set(r.resource, r);
    for (const a of s.apps) appNames.set(a.app, a);
  }

  const byKey = new Map<string, Project>();
  const projectOf = (environment: MetaData, system: MetaData, target: string): Project => {
    const platform = composeTargets.get(target)!;
    const key = [platform, nodeAddress(environment), system.resolutionKey(), target].join("|");
    let p = byKey.get(key);
    if (p === undefined) {
      const env = kebab(environment.name);
      const sys = kebab(system.name);
      p = {
        platform,
        environment,
        system,
        target,
        dir: `deploy/${platform}/${env}/${sys}/${target}`,
        name: `${sys}-${env}-${kebab(target)}`,
        resources: [],
        apps: [],
        needed: new Map(),
        facts: [],
        clashes: [],
        refused: [],
        unloadable: [],
      };
      byKey.set(key, p);
    }
    return p;
  };

  for (const kept of estate.resources) {
    if (!composeTargets.has(kept.target)) continue;
    const p = projectOf(kept.environment, kept.resource.parent!, kept.target);
    const names = resourceNames.get(nodeAddress(kept.resource));
    const plan = resolveResourcePlan(kept, settings);
    p.resources.push({ node: kept.resource, kept, names, service: kebab(kept.resource.name), ...plan });
  }
  for (const placed of estate.apps) {
    if (!composeTargets.has(placed.target)) continue;
    const p = projectOf(placed.environment, placed.app.parent!, placed.target);
    if (p.apps.some((a) => a.node === placed.app)) continue;
    const env = envRef(placed.environment);
    const values = resolveApp(settings, { app: nodeAddress(placed.app), ...(env !== undefined ? { environment: env } : {}) });
    const mounts = placed.app.subType === APP_SUBTYPE_CLIENT ? [] : volumeMounts({ ...placed, provisions: provisionsOf(p) }, settings);
    const names = appNames.get(nodeAddress(placed.app));
    const units = unitsOf(placed.app);
    const load = placed.app.subType === APP_SUBTYPE_CLIENT ? undefined : loadOf(p, placed.app, units, values, names, settings);
    p.apps.push({ node: placed.app, placed, names, service: kebab(placed.app.name), values, units, mounts, ...(load !== undefined ? { load } : {}) });
  }

  const out = [...byKey.values()].sort((a, b) => cmp(a.dir, b.dir));
  for (const p of out) {
    p.resources.sort((a, b) => cmp(a.service, b.service));
    p.apps.sort((a, b) => cmp(a.service, b.service));
    const first = out.find((o) => o.dir === p.dir);
    if (first !== p) {
      const of = (x: Project): string => `${local(x.system)} in ${x.environment.name}`;
      p.clashes.push(`${p.dir}: ${of(first!)} and ${of(p)} would share one project`);
    }
    const seen = new Map<string, MetaData>();
    for (const n of [...p.resources.filter(started), ...p.apps.filter(served).flatMap((a) => a.units)]) {
      const other = seen.get(n.service);
      if (other !== undefined) p.clashes.push(`${p.dir}: ${other.type}.${other.subType} ${nodeAddress(other)} and ${n.node.type}.${n.node.subType} ${nodeAddress(n.node)} would both be service "${n.service}"`);
      else seen.set(n.service, n.node);
    }
  }
  sharePorts(out, settings);
  return out;
}

// ---------------------------------------------------------------------------------------------
// compose.yaml, and compose.test.yaml for a throwaway test environment
// ---------------------------------------------------------------------------------------------

/** The settings' tag, number or string, as a value. */
function settingValue(values: ReadonlyMap<string, { value: unknown }>, key: string): string | number | undefined {
  const v = values.get(key)?.value;
  return typeof v === "string" || typeof v === "number" ? v : undefined;
}

function postgresDataDir(version: string | undefined): string {
  const major = version === undefined ? undefined : Number.parseInt(version, 10);
  return major === undefined || Number.isNaN(major) || major >= POSTGRES_DATA_DIR_SINCE ? "/var/lib/postgresql" : "/var/lib/postgresql/data";
}

/** The page that says a process is healthy: a path needs a port to be asked on. */
const pageOf = (p: Process): string | undefined =>
  p.port === undefined || p.healthPath === undefined ? undefined : `${p.healthPath.startsWith("/") ? "" : "/"}${encodeURI(p.healthPath)}`;

/** How long a deployment waits for a process; one with no page needs time to show that it stays up, or for Docker's first probe. */
function secondsFor(p: Process, steady: number): number {
  const seconds = p.healthTimeoutSeconds ?? DEFAULT_HEALTH_TIMEOUT_SECONDS;
  return pageOf(p) === undefined ? Math.max(seconds, 2 * steady) : seconds;
}

/** How long a process of the project with no check has to stay up: longer where one loads its keys first. */
const steadyOf = (p: Project): number =>
  p.apps.some((a) => a.load !== undefined && served(a) && !isJob(a) && a.units.some((u) => u.process !== undefined && pageOf(u.process) === undefined && u.process.healthCommand === undefined))
    ? STEADY_LOADING_SECONDS
    : STEADY_SECONDS;

/** Compose's word for when a service's process is restarted: whatever ends it but a stop, unless the model says otherwise. */
const restartOf = (p: Process): string => RESTARTS[p.restart ?? RESTART_ALWAYS]!;

/** Which file a service is written for: the environment's own, or its throwaway test stack. */
type Stack = "standing" | "test";

/** A server's health check (a shell test) and restart policy; a test stack's server stays down once it stops. */
function healthAndRestart(test: string, stack: Stack): string[] {
  return [
    "    healthcheck:",
    `      test: ["CMD-SHELL", "${test}"]`,
    "      interval: 5s",
    "      timeout: 3s",
    "      retries: 20",
    ...(stack === "standing" ? ["    restart: unless-stopped"] : []),
  ];
}

/** A test server's data in capped memory, and its port on this machine only, on a free port Docker picks. */
function testDataAndPort(dataDir: string, port: number): string[] {
  return ["    tmpfs:", `      - ${yamlString(`${dataDir}:size=${TEST_DATA_CAP}`)}`, "    ports:", `      - ${yamlString(`127.0.0.1::${port}`)}`];
}

/** What a service is, on its container: `docker ps --filter label=…` finds it by the model's names. */
function labels(p: Project, a?: App): string[] {
  const pairs = identityLabels({ system: p.system, environment: p.environment, ...(a === undefined ? {} : { app: a.node, deployment: a.placed.deployment }) });
  return ["    labels:", ...pairs.map(([name, value]) => `      ${name}: ${yamlString(composeLiteral(value))}`)];
}

/** How an app's image is named: by the settings' digest, by its repository and a tag, or wholly by whoever deploys. */
interface Image {
  /** The variable deploy.sh holds the exact image in; absent when the settings give a digest. */
  readonly variable?: string;
  /** The image for bash, inside double quotes. */
  readonly shell: string;
  /** The image for Compose. */
  readonly compose: string;
}

function imageOf(p: Project, { node: app, values }: App): Image {
  const usedBy = local(app);
  const repository = readBuild(app)?.repository;
  const digest = imageDigest(values, app);
  const prefix = `${upper(p.system.name)}_${upper(app.name)}`;
  const variable = `${prefix}_IMAGE`;
  if (repository === undefined) {
    if (digest !== undefined) throw new StampError(`${nodeAddress(app)}: the settings give a digest, and no build.image says whose. Declare its repository, or give the whole image in ${variable}`);
    need(p, variable, usedBy, { holds: `the image of ${usedBy}, which declares no build.image` });
    return { variable, shell: `\${${variable}:?}`, compose: required(variable) };
  }
  if (digest !== undefined) {
    const image = `${imageName(app, repository)}@${digest}`;
    return { shell: image, compose: image };
  }
  const tag = settingValue(values, "tag");
  const image =
    tag !== undefined
      ? imageName(app, repository, tag)
      : `${imageName(app, repository)}:${required(need(p, `${prefix}_TAG`, usedBy, { holds: `the image tag of ${usedBy}` }))}`;
  return { variable, shell: image, compose: `\${${variable}:-${image}}` };
}

function adminSecret(r: Resource): string {
  return `${r.service}-admin`;
}

function resourceService(p: Project, r: Resource, stack: Stack, lines: string[], volumes: string[]): void {
  needKey(p, adminKey(r.node), "generated", `${local(r.node)} (its administrator)`);
  if (r.run.kind === "postgres") {
    const version = r.run.version;
    lines.push(
      "",
      `  # resource.rdb ${local(r.node)} (database ${r.physicalName ?? r.names?.database ?? "?"}), ${PRODUCT_POSTGRES}${version !== undefined ? ` ${version}` : ""}.`,
      "  # provision.sh creates its roles, database, schemas and grants from the model, and sets each login's password.",
      `  ${r.service}:`,
      `    image: ${yamlString(version !== undefined ? `postgres:${version}` : "postgres")}`,
      ...labels(p),
      ...(stack === "test" ? ['    command: ["postgres", "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off"]'] : []),
      "    environment:",
      `      POSTGRES_PASSWORD_FILE: ${yamlString(`/run/secrets/${adminSecret(r)}`)}`,
      "    secrets:",
      `      - ${adminSecret(r)}`,
      ...(stack === "test"
        ? testDataAndPort(postgresDataDir(version), POSTGRES_PORT)
        : ["    volumes:", `      - ${yamlString(`${r.service}-data:${postgresDataDir(version)}`)}`]),
      ...healthAndRestart("pg_isready -h 127.0.0.1 -U postgres -d postgres", stack),
    );
    if (stack === "standing") volumes.push(`${r.service}-data`);
    return;
  }
  // Valkey keeps its users in an ACL file under /data, so a restart keeps what provision.sh set.
  // The administrator is the default user: its password's hash is written into the file at each
  // start, from the secret, so the plain password is never on disk or on a command line.
  const volatile = r.node.attr(RESOURCE_ATTR_VOLATILE) === true;
  const version = r.run.kind === "valkey" ? r.run.version : undefined;
  lines.push(
    "",
    `  # resource.keyValue ${local(r.node)}${volatile ? " (volatile: nothing is saved)" : ""}, ${PRODUCT_VALKEY}${version !== undefined ? ` ${version}` : ""}.`,
    "  # provision.sh creates a user per role granted on it; the administrator is the default user.",
    `  ${r.service}:`,
    `    image: ${yamlString(version !== undefined ? `valkey/valkey:${version}` : "valkey/valkey")}`,
    ...labels(p),
    "    command:",
    "      - sh",
    "      - -c",
    "      - |",
    "        set -eu",
    "        acl=/data/users.acl",
    '        touch "$$acl"',
    `        hash=$$(tr -d '\\n' < /run/secrets/${adminSecret(r)} | sha256sum | cut -d' ' -f1)`,
    `        { printf 'user default on #%s ~* &* +@all\\n' "$$hash"; grep -v '^user default ' "$$acl" || true; } > "$$acl.new"`,
    '        mv "$$acl.new" "$$acl"',
    volatile || stack === "test"
      ? '        exec valkey-server --aclfile "$$acl" --save "" --appendonly no'
      : '        exec valkey-server --aclfile "$$acl" --appendonly yes',
    "    secrets:",
    `      - ${adminSecret(r)}`,
  );
  if (stack === "test") lines.push(...testDataAndPort("/data", VALKEY_PORT));
  else if (!volatile) {
    lines.push("    volumes:", `      - ${yamlString(`${r.service}-data:/data`)}`);
    volumes.push(`${r.service}-data`);
  }
  lines.push(...healthAndRestart(`REDISCLI_AUTH=\\"$$(cat /run/secrets/${adminSecret(r)})\\" valkey-cli ping | grep -q PONG`, stack));
}

/** The value an app's variable is given here, written for Compose. */
function variableValue(p: Project, app: App, v: NameVariable, byAddress: ReadonlyMap<string, Resource>, settings: Settings): string {
  const usedBy = local(app.node);
  if (v.secret === true && v.key !== undefined) return required(needKey(p, v.key, v.keySource ?? "generated", usedBy, v.credential));
  if (v.value !== undefined) return composeLiteral(v.value);
  if (v.output === OUTPUT_PATH) {
    const mount = app.mounts.find((m) => nodeAddress(m.resource) === v.of);
    if (mount !== undefined) return composeLiteral(mount.containerPath);
  }
  const r = byAddress.get(v.of);
  if (r !== undefined && started(r)) {
    if (v.output === OUTPUT_HOST) return r.service;
    if (v.output === OUTPUT_PORT) return String(r.run.kind === "postgres" ? POSTGRES_PORT : VALKEY_PORT);
  }
  // The owner's own name (`<system>::<System>.<name>`, or `<System>.<name>` when the model has no package) names the variable, so two apps reading it share one.
  const sep = v.of.lastIndexOf("::");
  const owned = (sep === -1 ? v.of : v.of.slice(sep + 2)).replaceAll(".", "_");
  if (v.output === OUTPUT_ADDRESS) {
    const given = settings.data.environments?.[p.environment.name]?.addresses?.[v.of];
    if (typeof given === "string") return composeLiteral(given);
    return required(need(p, `${upper(owned)}_ADDRESS`, usedBy, { holds: `the address of ${v.of}, which this project does not run` }));
  }
  const holds = `the ${v.output} of ${v.of}, which ${
    r !== undefined
      ? r.run.kind === "existing"
        ? 'already exists (provision: "existing")'
        : "this pack does not start"
      : "this project does not run"
  }`;
  return required(need(p, `${upper(owned)}_${upper(v.output)}`, usedBy, { holds }));
}

/** What says which release is running. The model knows the first three; deploy.sh sets the rest from the checkout, and a hand-run command may leave them empty. */
function releaseVariables(p: Project, app: MetaData): (readonly [string, string])[] {
  return [
    ["RELEASE_PROJECT", composeLiteral(p.system.resolutionKey())],
    ["RELEASE_APP", composeLiteral(nodeAddress(app))],
    ["RELEASE_ENVIRONMENT", composeLiteral(p.environment.name)],
    ...CHECKOUT_VARIABLES.map((name) => [name, `\${${name}:-}`] as const),
  ];
}

/** What the model says about how a process runs, as Compose keys. Its health page is deploy.sh's to ask (health.ts); a health command is written as the container's healthcheck. */
function processKeys(p: Process, u: Unit, job: boolean, stack: Stack, loads: boolean): string[] {
  const publish = !job && p.port !== undefined;
  const free = stack === "test" || u.freePort !== undefined;
  const cmdCheck = !job && p.healthCommand !== undefined && p.healthCommand.length > 0;
  return [
    // As the systemd pack runs it in an image: the whole command, in a shell of the container's own.
    ...(p.command !== undefined ? [`    entrypoint: ["/bin/sh", ${loads ? `${yamlString(LOADER_AT)}, "/bin/sh", ` : ""}"-c"]`, `    command: [${yamlString(composeLiteral(p.command))}]`] : []),
    ...(publish ? ["    ports:", `      - ${yamlString(`${LOOPBACK}:${free ? "" : p.port}:${p.port}`)}`] : []),
    ...(cmdCheck
      ? [
          "    healthcheck:",
          `      test: ["CMD", ${p.healthCommand!.map((arg) => yamlString(composeLiteral(arg))).join(", ")}]`,
          "      interval: 5s",
          "      timeout: 5s",
          "      retries: 3",
        ]
      : []),
    ...(p.drainSeconds !== undefined ? [`    stop_grace_period: ${p.drainSeconds}s`] : []),
  ];
}

/** The volumes a service mounts. A test stack's are all in memory, so there an existing one is a volume too. */
function mountLines(a: App, stack: Stack, byAddress: ReadonlyMap<string, Resource>): string[] {
  const keys = keyFiles(a.load).flatMap(({ store, path }) => [
    "      - type: bind",
    `        source: ${yamlString(composeLiteral(path))}`,
    `        target: ${yamlString(fileInContainer(store))}`,
    "        read_only: true",
    "        bind:",
    "          create_host_path: false",
  ]);
  const lines = a.mounts.flatMap((m) => {
    const r = byAddress.get(nodeAddress(m.resource));
    if (r === undefined) return [];
    const hostPath = stack === "standing" ? hostPathOf(r) : undefined;
    return [
      `      - type: ${hostPath === undefined ? "volume" : "bind"}`,
      `        source: ${hostPath === undefined ? yamlKey(volumeName(r)) : yamlString(composeLiteral(hostPath))}`,
      `        target: ${yamlString(composeLiteral(m.containerPath))}`,
      ...(m.readOnly ? ["        read_only: true"] : []),
      // Docker would otherwise make an empty directory where the disk is missing.
      ...(hostPath === undefined ? [] : ["        bind:", "          create_host_path: false"]),
    ];
  });
  return lines.length + keys.length === 0 ? [] : ["    volumes:", ...lines, ...keys];
}

/** Where a container has the file of a local store. */
const fileInContainer = (store: string): string => `${SECRETS_AT}/${credentialName(store)}`;

/** The top-level name of an app's start script. A login variable's secret has the variable's own name: Compose names it when it is not set. */
const loaderConfig = (a: App): string => `${a.service}-load-keys`;

/** What opens an app's stores, as variables only the start script sees. The login is needed from whoever deploys. */
function loginVariables(p: Project, a: App): (readonly [string, string])[] {
  if (a.load === undefined) return [];
  for (const l of a.load.logins) need(p, l.variable, local(a.node), { holds: `the login of key store ${l.store}` });
  return [
    ...a.load.logins.map((l) => [`${l.variable}_FILE`, `${SECRETS_AT}/${l.variable}`] as const),
    ...keyFiles(a.load).map((f) => [localFileVariable(f.store), fileInContainer(f.store)] as const),
  ];
}

/** The start script, the login it opens the stores with, and a name for Docker's machine where a store is there. */
function loaderKeys(a: App): string[] {
  if (a.load === undefined) return [];
  const { logins, stores } = a.load;
  const onMachine = stores.some((s) => s.product === STORE_PRODUCT_INFISICAL && new URL(infisicalAddress(s)!).hostname === DOCKER_MACHINE);
  return [
    "    configs:",
    `      - source: ${yamlKey(loaderConfig(a))}`,
    `        target: ${yamlString(LOADER_AT)}`,
    ...(logins.length === 0 ? [] : ["    secrets:", ...logins.map((l) => `      - ${l.variable}`)]),
    ...(onMachine ? ["    extra_hosts:", `      - ${yamlString(`${DOCKER_MACHINE}:host-gateway`)}`] : []),
  ];
}

function appService(p: Project, a: App, u: Unit, stack: Stack, byAddress: ReadonlyMap<string, Resource>, settings: Settings, lines: string[]): void {
  const app = a.node;
  const job = isJob(a);
  const { values } = a;
  const { process } = u;
  const role = roleOf(app);
  const schedule = stringAttr(app, APP_ATTR_SCHEDULE);
  const zone = stringAttr(app, APP_ATTR_TIME_ZONE);
  lines.push(
    "",
    `  # app.${app.subType} ${local(app)}${u === a.units[0] ? "" : `, process ${process!.name}`}${role !== undefined ? `, runs as role.${role.subType} ${role.name}` : ""}${schedule !== undefined ? `, schedule "${schedule}"${zone !== undefined ? ` in ${zone}` : ""}` : ""}.`,
  );
  if (job) lines.push(`  # A job: \`docker compose run --rm ${u.service}\` starts it; nothing here starts it on its schedule.`);
  const page = job || process === undefined ? undefined : pageOf(process);
  if (page !== undefined && stack === "standing") lines.push(`  # Healthy when GET ${page} on port ${process!.port} answers 2xx, within ${secondsFor(process!, steadyOf(p))} seconds: deploy.sh asks it.`);
  else if (!job && process?.healthCommand !== undefined && stack === "standing") lines.push(`  # Healthy when \`${process.healthCommand.join(" ")}\` exits 0, within ${secondsFor(process, steadyOf(p))} seconds: Docker runs it and deploy.sh waits for it.`);
  lines.push(`  ${u.service}:`, `    image: ${yamlString(imageOf(p, a).compose)}`, ...labels(p, a));
  if (job) lines.push("    profiles:", `      - ${JOBS_PROFILE}`);
  if (process !== undefined) lines.push(...processKeys(process, u, job, stack, a.load !== undefined));
  lines.push(...loaderKeys(a));
  const vars = appVariables(settings, p.environment, app, a.names?.variables ?? [], { provisions: provisionsOf(p), target: p.target }).filter((v) => v.phase !== "build");
  const environment = [
    ...vars.filter((v) => !isLoaded(a.load, v.name)).map((v) => [v.name, variableValue(p, a, v, byAddress, settings)] as const),
    ...loginVariables(p, a),
    ...releaseVariables(p, app),
  ];
  lines.push("    environment:", ...environment.sort(([x], [y]) => cmp(x, y)).map(([name, value]) => `      ${yamlKey(name)}: ${yamlString(value)}`));
  lines.push(...mountLines(a, stack, byAddress));
  const deps = [...new Set(vars.map((v) => byAddress.get(v.of)).filter((r): r is Resource => r !== undefined && started(r)))].sort((x, y) =>
    cmp(x.service, y.service),
  );
  if (deps.length > 0) {
    lines.push("    depends_on:");
    for (const r of deps) lines.push(`      ${r.service}:`, "        condition: service_healthy");
  }
  const replicas = settingValue(values, "replicas");
  if (!job && typeof replicas === "number") lines.push("    deploy:", `      replicas: ${replicas}`);
  if (!job && stack === "standing") lines.push(`    restart: ${process === undefined ? "unless-stopped" : yamlString(restartOf(process))}`);
}

function header(p: Project, what: string, comment: string): string[] {
  return [
    `${comment} @generated by ${COMPOSE_PACKAGE} (${what}) — ${GENERATED_EDIT_NOTE}`,
    `${comment} System ${p.system.resolutionKey()}, environment ${p.environment.name}, target ${p.target} (platform ${p.platform}), from the model and ${SETTINGS_INPUT}.`,
  ];
}

function composeYaml(p: Project, settings: Settings, stack: Stack): string {
  const test = stack === "test";
  const lines = [
    ...header(p, test ? COMPOSE_TEST_FILE : "compose.yaml", "#"),
    ...(test
      ? [
          `# A throwaway test stack (purpose ${PURPOSE_TEST}, lifespan ${LIFESPAN_EPHEMERAL}): compose.yaml's services with their data in memory (at most`,
          `# ${TEST_DATA_CAP} each), PostgreSQL's durability off, and each database and cache on a free port of 127.0.0.1. README.md says how to run it.`,
        ]
      : []),
    "# Every docker compose command stops while a required variable is unset: README.md lists each and where it is kept.",
    `name: ${yamlKey(test ? `${p.name}${TEST_PROJECT_SUFFIX}` : p.name)}`,
    "",
    "services:",
  ];
  const volumes: string[] = [];
  const byAddress = new Map(p.resources.map((r) => [nodeAddress(r.node), r] as const));
  const servers = p.resources.filter(started);
  for (const r of servers) resourceService(p, r, stack, lines, volumes);
  for (const a of p.apps.filter(served)) for (const u of a.units) appService(p, a, u, stack, byAddress, settings, lines);
  if (lines[lines.length - 1] === "services:") lines.push("  {}");

  const loading = p.apps.filter((a) => served(a) && a.load !== undefined);
  const logins = [...new Set(loading.flatMap((a) => a.load!.logins.map((l) => l.variable)))].sort(cmp);
  if (servers.length > 0 || logins.length > 0) {
    lines.push("", "secrets:");
    for (const r of servers) lines.push(`  ${adminSecret(r)}:`, `    environment: ${keyVariable(adminKey(r.node))}`);
    // Without `:+`, Compose makes the containers first and only then misses the variable: the next `up` would start them with no login and no script in them.
    for (const v of logins) lines.push(`  ${v}:`, `    environment: ${yamlString(`\${${v}:+${v}}`)}`);
  }
  if (loading.length > 0) {
    lines.push("", "# What each app starts through: it asks the key store for the app's own keys. No value is in it. Compose writes one $ as two.", "configs:");
    for (const a of loading) {
      lines.push(`  ${yamlKey(loaderConfig(a))}:`, "    content: |", ...composeLiteral(loadScript(a.load!, [])).trimEnd().split("\n").map((l) => (l === "" ? "" : `      ${l}`)));
    }
  }
  // An existing volume is declared only where a service mounts it, and a directory of the machine never is.
  const declared = p.resources.filter((r) => r.run.kind === "volume" || (isVolume(r) && mounted(p, r) && (test || hostPathOf(r) === undefined)));
  if (volumes.length > 0 || declared.length > 0) {
    lines.push("", "volumes:");
    for (const v of volumes) lines.push(`  ${yamlKey(v)}: {}`);
    for (const r of declared) {
      if (!mounted(p, r)) lines.push(`  # resource.volume ${local(r.node)}: declared so it exists; no service mounts it, since no app here runs as a role with a grant.volume on it.`);
      const name = yamlKey(volumeName(r));
      if (!test && r.run.kind === "existing") lines.push(`  ${name}:`, "    external: true", `    name: ${yamlString(composeLiteral(volumeName(r)))}`);
      else if (!test) lines.push(`  ${name}: {}`);
      else lines.push(`  ${name}:`, "    driver_opts:", "      type: tmpfs", "      device: tmpfs", `      o: ${yamlString(`size=${TEST_DATA_CAP}`)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------
// provision.sh and provision/<database>.sql
// ---------------------------------------------------------------------------------------------

interface KeyValueUser {
  readonly name: string;
  readonly variable: string;
  readonly patterns: readonly string[];
  readonly write: boolean;
}

/**
 * Each role that logs in and holds a grant.keyValue on `r` (directly or through `@memberOf`
 * groups), as a Valkey user. Valkey has no groups, so a member's effective prefixes are
 * flattened onto its own Valkey user, matching the credentials `namesContract` gives its apps.
 */
function keyValueUsers(p: Project, root: MetaRoot, r: Resource): KeyValueUser[] {
  // Per login-capable role, each key prefix its effective grants cover ("" is every key) and whether one of them may write there.
  const byRole = new Map<MetaData, Map<string, boolean>>();
  // ADR-0039: resolving, every system's effective roles and each role's effective grants.
  for (const system of root.children()) {
    for (const role of system.children().filter((c) => c.type === TYPE_ROLE)) {
      if (role.subType === ROLE_SUBTYPE_GROUP) continue;
      for (const holder of rolesHeldBy(role)) {
        for (const g of holder.children().filter((c) => c.type === TYPE_GRANT && c.subType === GRANT_SUBTYPE_KEY_VALUE)) {
          if (grantResource(g) !== r.node) continue;
          const prefixes = byRole.get(role) ?? new Map<string, boolean>();
          const prefix = stringAttr(g, GRANT_ATTR_KEY_PREFIX) ?? "";
          prefixes.set(prefix, prefixes.get(prefix) === true || g.attr(GRANT_ATTR_ACCESS) === RDB_ACCESS_READ_WRITE);
          byRole.set(role, prefixes);
        }
      }
    }
  }
  return [...byRole.entries()]
    .map(([role, prefixes]) => {
      const write = [...prefixes.values()].includes(true);
      const { key, keySource } = roleSecretKey(role, r.node, PASSWORD_OUTPUT);
      return {
        name: roleName(role),
        variable: needKey(p, key, keySource, `provision.sh (${roleName(role)} on ${local(r.node)})`),
        // +@write is the user's, for every key it may touch, so beside a prefix it writes, one it only reads says so (%R~).
        patterns: [...prefixes.entries()]
          .filter(([prefix, w]) => prefix === "" || (prefixes.get("") !== true && (w || !prefixes.has(""))))
          .sort(([a], [b]) => cmp(a, b))
          .map(([prefix, w]) => `${write && !w ? "%R" : ""}~${prefix}*`),
        write,
      };
    })
    .sort((a, b) => cmp(a.name, b.name));
}

/** A word for bash: bare when safe, else single-quoted. */
function shellWord(s: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;
}

function provisionSh(p: Project, root: MetaRoot, scripts: ReadonlyMap<string, ProvisioningScript>): string | undefined {
  const runs = p.resources.filter(started);
  if (runs.length === 0) return undefined;
  const body: string[] = [];
  const checks: string[] = [];
  const check = (variable: string, why: string): void => {
    const line = `: "\${${variable}:?${why}}"`;
    if (!checks.includes(line)) checks.push(line);
  };
  let usesPg = false;
  let usesValkey = false;
  for (const r of runs) {
    if (r.run.kind === "postgres") {
      const script = scripts.get(nodeAddress(r.node));
      if (script === undefined) continue;
      usesPg = true;
      body.push(
        "",
        `# resource.rdb ${local(r.node)}: its roles, database, schemas and grants (provision/${script.database}.sql).`,
        `pg ${r.service} < provision/${script.database}.sql`,
      );
      if (script.logins.length > 0) {
        const vars = new Set<string>();
        const sql: string[] = [];
        for (const l of script.logins) {
          const variable = needKey(p, l.key, l.keySource, `provision.sh (${l.name} on ${local(r.node)})`);
          check(variable, `the password of ${l.name}`);
          vars.add(variable);
          sql.push(`\\getenv pw ${variable}`, `ALTER ROLE ${l.name} PASSWORD :'pw';`);
        }
        body.push(
          "# Each login's password, read inside the container from the variable passed through by name.",
          `pg ${[...vars].map((v) => `-e ${v}`).join(" ")} ${r.service} <<'SQL'`,
          ...sql,
          "SQL",
        );
      }
    } else {
      usesValkey = true;
      const admin = keyVariable(adminKey(r.node));
      check(admin, `the administrator password of ${local(r.node)}`);
      const users = keyValueUsers(p, root, r);
      body.push("", `# resource.keyValue ${local(r.node)}: a user per role granted on it, then ACL SAVE so a restart keeps them.`, "{");
      for (const u of users) {
        check(u.variable, `the password of ${u.name}`);
        const rights = ["+@read", ...(u.write ? ["+@write"] : [])];
        body.push(`  acl_user ${u.name} "$${u.variable}" ${[...u.patterns, ...rights].map(shellWord).join(" ")}`);
      }
      body.push('  echo "ACL SAVE"', `} | REDISCLI_AUTH="$${admin}" valkey ${r.service}`);
    }
  }
  const lines = [
    "#!/usr/bin/env bash",
    ...header(p, "provision.sh", "#"),
    "# Starts the databases and caches of this project and sets them up from the model's grants. Run it before",
    "# `docker compose up -d`, and again after any command that recreates one of them: running it again changes nothing.",
    "# Every password comes from the environment (README.md says from which store) and never reaches a command line or a file.",
    "set -euo pipefail",
    'cd "$(dirname "$0")"',
    "",
    ...checks,
  ];
  if (usesPg) {
    lines.push(
      "",
      "# Runs psql in a database's container as its administrator, over the local socket.",
      'pg() { docker compose exec -T "$@" psql -v ON_ERROR_STOP=1 -U postgres -d postgres -q; }',
    );
  }
  if (usesValkey) {
    lines.push(
      "",
      "# A word quoted for valkey-cli, so a space in a password or a key prefix stays inside one ACL rule.",
      "vq() {",
      "  local s=${1//\\\\/\\\\\\\\}",
      '  s=${s//\\"/\\\\\\"}',
      `  printf '"%s"' "$s"`,
      "}",
      "",
      "# One ACL SETUSER line, sent on valkey-cli's input: the password never reaches a command line.",
      "acl_user() {",
      "  local line rule",
      '  line="ACL SETUSER $1 reset on $(vq ">$2")"',
      "  shift 2",
      '  for rule in "$@"; do line+=" $(vq "$rule")"; done',
      `  printf '%s +@connection -@dangerous\\n' "$line"`,
      "}",
      "",
      "# Runs the commands on its input in a cache's container as the administrator (REDISCLI_AUTH); any reply but OK fails.",
      "valkey() {",
      "  local out",
      '  out=$(docker compose exec -T -e REDISCLI_AUTH "$1" valkey-cli --no-auth-warning)',
      `  if grep -qv '^OK$' <<<"$out"; then printf '%s\\n' "$out" >&2; return 1; fi`,
      "}",
    );
  }
  lines.push("", `docker compose up -d --wait ${runs.map((r) => r.service).join(" ")}`, ...body);
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------
// deploy.sh
// ---------------------------------------------------------------------------------------------

/** Every name of a project, service and process is one a script can carry. */
function checkNames(p: Project): void {
  const names = [p.name, ...p.apps.filter(served).flatMap((a) => a.units.flatMap((u) => [u.service, ...(u.process === undefined ? [] : [u.process.name])]))];
  for (const name of new Set(names.filter((n) => !CONTROL_NAME.test(n)))) {
    p.clashes.push(`${p.dir}: ${JSON.stringify(name)} would name a project, service or process: spell it with letters, digits, ".", "_" and "-", not beginning with "." or "-"`);
  }
}

const servicesOf = (p: Project): App[] => p.apps.filter((a) => served(a) && !isJob(a));

/** The services that keep running and that Compose waits for: every started resource, and every app with no process in the model. */
const waitedFor = (p: Project): string[] =>
  [...p.resources.filter(started), ...servicesOf(p).flatMap((a) => a.units.filter((u) => u.process === undefined))].map((x) => x.service).sort(cmp);

interface HealthCheck {
  readonly service: string;
  readonly copies: number;
  readonly seconds: number;
  /** What has to answer 2xx; absent: command check or the process has to stay up. */
  readonly page?: { readonly port: number; readonly path: string };
  /** Command run as the container's healthcheck; deploy.sh waits for Docker to report healthy. */
  readonly command?: readonly string[];
}

/** One check per process the model declares, in the services' order. */
const healthChecks = (p: Project): HealthCheck[] =>
  servicesOf(p).flatMap((a) =>
    a.units.flatMap(({ service, process }) => {
      if (process === undefined || copiesOf(a) < 1) return [];
      const path = pageOf(process);
      return [
        {
          service,
          copies: copiesOf(a),
          seconds: secondsFor(process, steadyOf(p)),
          ...(path !== undefined ? { page: { port: process.port!, path } } : {}),
          ...(process.healthCommand !== undefined ? { command: process.healthCommand } : {}),
        },
      ];
    }),
  );

/** Checks each app's image, a job's too, and holds its digest, so a tag moved after this cannot change what runs. A digest from the settings is only checked. */
function pinImages(p: Project): string[] {
  return p.apps.filter(served).flatMap((a) => {
    const { variable, shell } = imageOf(p, a);
    const pin = `sh ${stampFrom(p.dir)} pin${stampChecks(p.environment, [a.values])} "${shell}"`;
    return variable === undefined ? [`${pin} >/dev/null`] : [`${variable}=$(${pin})`, `export ${variable}`];
  });
}

/** The services whose stop Docker forgets at a reboot: control.sh stop turns their rule off, and start and deploy.sh put it back. */
const forgetsAStop = (u: Unit): boolean => u.process !== undefined && restartOf(u.process) === "on-failure";

function controlled(p: Project): ControlledService[] {
  return p.apps.filter(served).flatMap((a) =>
    a.units
      .filter(() => isJob(a) || copiesOf(a) > 0)
      .map((u) => {
        const path = u.process === undefined || isJob(a) ? undefined : pageOf(u.process);
        return {
          kind: isJob(a) ? ("job" as const) : ("service" as const),
          service: u.service,
          copies: isJob(a) ? 1 : copiesOf(a),
          pausable: u.process?.pausable === true,
          restart: !isJob(a) && forgetsAStop(u) ? "on-failure" : "-",
          ...(u.process?.drainSeconds !== undefined ? { limit: u.process.drainSeconds } : {}),
          seconds: secondsFor(u.process ?? { name: "" }, steadyOf(p)),
          ...(path !== undefined ? { page: { port: u.process!.port!, path } } : {}),
          ...(!isJob(a) && u.process?.healthCommand !== undefined ? { command: u.process.healthCommand } : {}),
        };
      }),
  );
}

function controlSh(p: Project): string {
  const services = controlled(p);
  const pages = services.some((s) => s.page !== undefined);
  return `${[
    "#!/usr/bin/env bash",
    ...header(p, FILE_CONTROL, "#"),
    "# Runs what deploy.sh deployed: start, stop, restart, pause, resume, status, logs. `status` and `logs` only read.",
    "# It acts on the apps' containers and never on a database or a cache, and needs none of the variables README.md lists.",
    "# Exit 0: running and healthy, or the word worked. 1: not. 2: wrong use, or this host cannot do it.",
    `# Needs: docker${pages ? ", and curl on the machine Docker runs on" : ""}. A project started under another name: COMPOSE_PROJECT_NAME=<name>.`,
    "# shellcheck disable=SC2086 # container ids are split into words on purpose",
    "set -euo pipefail",
    `name="\${COMPOSE_PROJECT_NAME:-${p.name}}"`,
    `target=${shellWord(p.target)}`,
    "",
    ...controlBody(services, `${shellWord(controlUsage("bash control.sh ", "process"))} ${shellWord(`processes: ${services.map((s) => s.service).join(", ")}`)}`, steadyOf(p)),
  ].join("\n").trimEnd()}\n`;
}

/** Starts the project, except what a pause holds: that gets its new container and stays stopped. */
function upUnlessHeld(p: Project, running: readonly ControlledService[]): string[] {
  const all = [...p.resources.filter(started), ...running].map((x) => shellWord(x.service)).sort(cmp);
  return [
    'if [ -z "$paused" ]; then',
    "  docker compose up -d",
    "else",
    "  going=() left=()",
    `  all=(${all.join(" ")})`,
    '  for service in "${all[@]}"; do',
    '    if is_held "$service"; then left+=("$service"); else going+=("$service"); fi',
    "  done",
    "  # A held service gets this release's container, which control.sh resume starts.",
    '  if [ "${#left[@]}" -gt 0 ]; then',
    '    docker compose up --no-start --no-deps "${left[@]}"',
    '    ids="$(docker compose ps --all --quiet "${left[@]}")"',
    "    # shellcheck disable=SC2086 # container ids are split into words on purpose",
    "    forget_restarts $ids",
    '    docker compose stop "${left[@]}"',
    "  fi",
    '  [ "${#going[@]}" -eq 0 ] || docker compose up -d "${going[@]}"',
    '  echo "$name: paused $(since "$paused"): ${left[*]:-nothing in this release} left stopped. To continue: bash control.sh resume"',
    "fi",
  ];
}

/** A health check, as the arguments of `healthy`; `path` writes the page for the reader, a shell or a kept release. */
const checkWords = (c: HealthCheck, path: (s: string) => string): string =>
  `${path(c.service)} ${c.copies} ${c.seconds} ${c.page !== undefined ? `${c.page.port} ${path(c.page.path)}` : c.command !== undefined ? "cmd -" : "-"}`;

/** The services whose restart rule control.sh stop turns off, so that a start has to put it back. */
const restartedOnFailure = (p: Project): string[] => servicesOf(p).flatMap((a) => (copiesOf(a) < 1 ? [] : a.units.filter(forgetsAStop).map((u) => u.service)));

/** The apps a rollback starts: each process that keeps running. */
const rolledBack = (p: Project): ControlledService[] => controlled(p).filter((s) => s.kind === "service");

function rollbackSh(p: Project): string {
  const running = rolledBack(p);
  const names = running.map((s) => s.service);
  return `${[
    "#!/usr/bin/env bash",
    ...header(p, FILE_ROLLBACK, "#"),
    "#",
    "# Goes back to an earlier release of the apps: its exact images, its version and its Compose file, then its",
    "# health checks. The databases, their contents and the jobs' images stay as they are.",
    "#",
    `#   ${ROLLBACK_USAGE}`,
    "#",
    "# With no argument: the newest kept release that does not run now and that no rollback has left. deploy.sh keeps each release",
    `# that passed its health checks (--keep), so not one a pause held back from them, the last ${KEPT_RELEASES} of them, and goes back by itself when a new one does not (--after-failure).`,
    "# Every variable README.md lists must be set. Exit 0: the older release runs and is healthy. 1: not. 2: wrong use.",
    "#",
    `# Needs: docker${running.some((s) => s.page !== undefined) ? ", and curl on the machine Docker runs on" : ""}.`,
    ...rollbackBody(
      {
        name: p.name,
        services: names,
        checks: healthChecks(p).map((c) => checkWords(c, (x) => x)),
        waits: waitedFor(p).filter((s) => names.includes(s)),
        restarts: restartedOnFailure(p).filter((s) => names.includes(s)),
        images: p.apps.filter((a) => served(a) && !isJob(a) && copiesOf(a) > 0).map((a) => {
          const { variable, shell } = imageOf(p, a);
          return { service: a.service, image: shell, ...(variable !== undefined ? { variable } : {}) };
        }),
        pausable: running.filter((s) => s.pausable).map((s) => s.service),
        steady: steadyOf(p),
      },
      shellWord,
    ),
  ].join("\n")}\n`;
}

function deploySh(p: Project, hasProvision: boolean, send: SnapshotStep | undefined, project: string): string {
  // Compose reports a failure when it is asked to start nothing, and when a container it waits for
  // finishes, even with 0: so everything is started first, and only these are waited for.
  const services = waitedFor(p);
  const checks = healthChecks(p);
  const pages = checks.some((c) => c.page !== undefined);
  const resumed = restartedOnFailure(p);
  // Docker cannot update a container at the moment it stops, and one that is refused a key stops at once: the check after it says why.
  const loadedServices = new Set(p.apps.filter((x) => x.load !== undefined).flatMap((x) => x.units.map((u) => u.service)));
  const running = rolledBack(p);
  const starts = services.length > 0 || servicesOf(p).length > 0;
  const images = pinImages(p);
  const steps = [
    ...(images.length === 0 ? [] : ["finds the exact image of each app, by its digest, and checks what its labels say it was built from"]),
    ...(hasProvision ? ["provision.sh: starts the databases and caches and sets them up from the model's grants"] : []),
    starts
      ? services.length === 0
        ? "docker compose up: starts the apps, and stops with its exit status when Docker cannot"
        : `docker compose up: starts the apps, waits until each service${checks.length === 0 ? "" : ` that step ${hasProvision ? 4 : 3} does not check`} runs, and stops with its exit status when one does not`
      : "nothing else: no service here runs until a job is run (`docker compose run --rm <job>`)",
    ...(checks.length === 0 ? [] : ["checks each process the model declares: its health page answers, or it stays up; one that does not in time is named"]),
    ...(running.length === 0 ? [] : [`${FILE_ROLLBACK}: keeps this release as the last good one, on the Docker host`]),
    ...(send === undefined ? [] : [send.summary]),
  ];
  return `${[
    "#!/usr/bin/env bash",
    ...header(p, "deploy.sh", "#"),
    "#",
    "# Deploys the project, with the release variables of compose.yaml set from the checkout it is run in:",
    ...steps.map((s, i) => `#   ${i + 1}. ${s}${i < steps.length - 1 ? "," : "."}`),
    ...(running.length === 0 ? [] : [`# When the apps do not start or are not healthy, ${FILE_ROLLBACK} starts the last good release again and this script still fails.`]),
    "# Every variable README.md lists must be set. Each step also runs by hand.",
    "#",
    `# Needs: docker and git${pages ? ", and curl on the machine Docker runs on" : ""}${send === undefined ? "" : `; ${send.needs}`}.`,
    "set -euo pipefail",
    'cd "$(dirname "$0")"',
    "",
    "# The release: the checkout's commit, its version and its remote with any login dropped. Uncommitted changes never go to production.",
    `stamp=$(sh ${stampFrom(p.dir)}${stampChecks(p.environment, p.apps.filter(served).map((a) => a.values))})`,
    'eval "$stamp"',
    'RELEASE_DEPLOY_COMMIT="$RELEASE_COMMIT"',
    `export ${CHECKOUT_VARIABLES.join(" ")}`,
    "",
    ...(send === undefined ? [] : [...send.definition, ""]),
    ...(running.length === 0 ? [] : [`name="\${COMPOSE_PROJECT_NAME:-${p.name}}"`]),
    ...(checks.length === 0 ? [] : [ 'compose() { docker compose "$@"; }', "", ...(pages ? [...DOCKER_HOST_SH, ""] : []), ...healthySh(steadyOf(p)), ""]),
    ...(running.length === 0 ? [] : ["# The processes the model marks @pausable.", `marked=${shellWord(running.filter((s) => s.pausable).map((s) => s.service).join(" "))}`, ...PAUSE_SH, "read_pause", ""]),
    ...(images.length === 0 ? [] : ["# The images: what each tag names now, held by its digest for the rest of this script.", ...images, ""]),
    ...(hasProvision ? ["bash provision.sh"] : []),
    ...(starts
      ? [
          ...(running.length === 0 ? ["docker compose up -d"] : [...GO_BACK_SH, ...upUnlessHeld(p, running)]),
          ...(services.length === 0
            ? []
            : running.some((s) => services.includes(s.service))
              ? [
                  "# Only the services that keep running are waited for: one that finishes by itself is no failure.",
                  "waited=()",
                  ...services.map((x) => `is_held ${shellWord(x)} || waited+=(${shellWord(x)})`),
                  '[ "${#waited[@]}" -eq 0 ] || docker compose up -d --no-deps --wait "${waited[@]}"',
                ]
              : ["# Only the services that keep running are waited for: one that finishes by itself is no failure.", `docker compose up -d --no-deps --wait ${services.map(shellWord).join(" ")}`]),
          ...(resumed.length === 0
            ? []
            : [
                "# control.sh stop turns these restart rules off, and Compose does not put one back on a container it keeps.",
                ...resumed.map((x) => `is_held ${shellWord(x)} || docker compose ps --all --quiet ${shellWord(x)} | while read -r id; do docker update --restart on-failure "$id"${loadedServices.has(x) ? ` || echo "$name: could not set the restart rule of ${x} again" >&2` : ""}; done >/dev/null`),
              ]),
          ...checks.map((c) => `is_held ${shellWord(c.service)} || healthy ${checkWords(c, shellWord)}`),
          ...(running.length === 0 ? [] : keepSh(running.map((r) => r.service).filter((s) => services.includes(s) || checks.some((c) => c.service === s)).map(shellWord))),
        ]
      : [`echo ${shellWord(`${p.name}: no service to start`)}`]),
    ...(send?.calls({
      root: shellWord(posix.join(posix.relative(p.dir, "."), project)),
      deployed: [p.system],
      environment: p.environment,
      commit: '"$RELEASE_COMMIT"',
      version: '"$RELEASE_VERSION"',
    }) ?? []),
  ].join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------
// build.sh
// ---------------------------------------------------------------------------------------------

/** Builds one app's image with the labels that say what it was built from. */
function buildSh(p: Project, settings: Settings, project: string): string | undefined {
  const apps = p.apps.filter(served);
  if (apps.length === 0) return undefined;
  const checks = stampChecks(p.environment, apps.map((a) => a.values));
  const stamp = `sh "$here/${stampFrom(p.dir)}"`;
  const owner = ownerOf(p.system);
  const names = apps.map((a) => a.service).join("|");
  const provisions = new Map(
    p.resources
      .filter((r) => r.kept.provision !== undefined)
      .map((r) => [nodeAddress(r.node), r.kept.provision!.node.name] as const),
  );
  const buildArgsByApp = new Map<App, readonly NameVariable[]>(
    apps.map((a) => {
      const build = readBuild(a.node);
      if (build?.kind !== BUILD_SUBTYPE_DOCKERFILE) return [a, []] as const;
      const bvars = appVariables(settings, p.environment, a.node, a.names?.variables ?? [], { provisions, target: p.target }).filter(
        (v) => v.phase === "build" && v.secret !== true && v.value !== undefined,
      );
      return [a, bvars] as const;
    }),
  );
  const hasAnyBuildArgs = [...buildArgsByApp.values()].some((xs) => xs.length > 0);
  const cases = apps.flatMap((a) => {
    const build = readBuild(a.node);
    const prefix = `${upper(p.system.name)}_${upper(a.node.name)}`;
    const tag = settingValue(a.values, "tag");
    const file = build?.kind === BUILD_SUBTYPE_DOCKERFILE;
    const bvars = buildArgsByApp.get(a) ?? [];
    return [
      `  ${a.service})`,
      `    app=${shellWord(nodeAddress(a.node))}`,
      `    title=${shellWord(local(a.node))}`,
      ...(build?.repository !== undefined
        ? [`    repository=${imageName(a.node, build.repository)}`, `    tag=${tag !== undefined ? imageName(a.node, build.repository, tag).slice(build.repository.length + 1) : `\${${prefix}_TAG:-}`}`]
        : [`    image=\${${prefix}_IMAGE:?the image to build, with its tag}`]),
      ...(bvars.length > 0
        ? [`    build_args=(${bvars.map((v) => `--build-arg ${shellWord(`${v.name}=${v.value!}`)}`).join(" ")})`]
        : []),
      ...(file
        ? [
            "    if [ $# -eq 0 ]; then",
            `      cd "$here/${posix.join(posix.relative(p.dir, "."), project)}"`,
            `      set -- --file ${shellWord(build.path ?? "Dockerfile")} -- ${shellWord(build.context ?? ".")}`,
            "    fi",
          ]
        : []),
      "    ;;",
    ];
  });
  return `${[
    "#!/usr/bin/env bash",
    ...header(p, "build.sh", "#"),
    "#",
    "# Builds the image of one app and labels it with what it was built from: the commit and version of the git",
    "# checkout it is run in, that commit's time, and the hash of the model.",
    "#",
    `#   bash build.sh [--push] ${names} [the arguments of docker build]`,
    "#",
    `# The arguments are docker build's own, such as the directory to build${apps.some((a) => readBuild(a.node)?.kind === BUILD_SUBTYPE_DOCKERFILE) ? "; an app whose Dockerfile the model names needs none" : ""}.`,
    "# To keep the record inside the image too, its Dockerfile copies it: COPY --from=metaobjects build-info.json ./",
    "#",
    "# That needs docker's buildx plugin: without it the image has the labels only.",
    "#",
    "# Needs: docker and git.",
    "set -euo pipefail",
    'here=$(cd "$(dirname "$0")" && pwd)',
    "",
    "usage() {",
    `  echo ${shellWord(`usage: bash build.sh [--push] ${names} [the arguments of docker build]`)} >&2`,
    "  exit 2",
    "}",
    "push=no",
    'if [ "${1:-}" = --push ]; then',
    "  push=yes",
    "  shift",
    "fi",
    "[ $# -gt 0 ] || usage",
    "service=$1",
    "shift",
    "image=",
    "repository=",
    "tag=",
    ...(hasAnyBuildArgs ? ["build_args=()"] : []),
    'case "$service" in',
    ...cases,
    "  *) usage ;;",
    "esac",
    "[ $# -gt 0 ] || usage",
    "",
    "# The release: the checkout this runs in. Uncommitted changes never go to production.",
    `stamp=$(${stamp}${checks} -C "$PWD")`,
    'eval "$stamp"',
    "# A version may hold characters a tag may not.",
    `[ -n "$image" ] || image="$repository:\${tag:-$(printf '%s' "$RELEASE_VERSION" | tr -c 'A-Za-z0-9_.-' '-' | cut -c1-128)}"`,
    "",
    "info=$(mktemp -d)",
    `trap 'rm -rf "$info"' EXIT`,
    `${stamp} build-info${checks} -C "$PWD" --system ${shellWord(p.system.resolutionKey())} --app "$app"${owner === undefined ? "" : ` --owner ${shellWord(owner.name)}`} > "$info/build-info.json"`,
    "",
    "if docker buildx version >/dev/null 2>&1; then",
    '  set -- --build-context "metaobjects=$info" "$@"',
    "else",
    "  echo 'note: docker has no buildx plugin here, so the image gets the labels, and a Dockerfile cannot copy build-info.json' >&2",
    "fi",
    "",
    "# Every label is given on each build, so none is left over from the base image.",
    "docker build \\",
    '  --label "org.opencontainers.image.title=$title" \\',
    `  --label org.opencontainers.image.vendor=${owner === undefined ? "" : shellWord(owner.name)} \\`,
    '  --label "org.opencontainers.image.source=$RELEASE_REPOSITORY" \\',
    '  --label "org.opencontainers.image.revision=$RELEASE_COMMIT" \\',
    '  --label "org.opencontainers.image.version=$RELEASE_VERSION" \\',
    '  --label "org.opencontainers.image.created=$RELEASE_CREATED" \\',
    `  --label "${LABEL_MODEL}=$RELEASE_MODEL" \\`,
    ...(hasAnyBuildArgs ? ['  ${build_args[@]+"${build_args[@]}"} \\'] : []),
    '  --tag "$image" "$@"',
    'if [ "$push" = yes ]; then docker push "$image"; fi',
    `printf 'built %s, version %s, from commit %s\\n' "$image" "$RELEASE_VERSION" "$RELEASE_COMMIT"`,
  ].join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------
// README.md and unexpressed.md
// ---------------------------------------------------------------------------------------------

function storeText(s: ResolvedStore | undefined, missing: string): string {
  if (s === undefined) return `no store: the settings name none (${missing})`;
  const { product, ...rest } = s.store;
  const details = Object.entries(rest).map(([k, v]) => `${k} ${v}`);
  return `store ${s.name} (${[product, ...details].join(", ")})`;
}

/** Where each app's volumes are inside it, and what the image has to do for its files. */
function volumesReadme(p: Project): string[] {
  const apps = p.apps.filter((a) => a.mounts.length > 0);
  if (apps.length === 0) return [];
  const byNode = new Map(p.resources.map((r) => [r.node, r] as const));
  const lines = ["", "## Volumes", "", "| App | Volume | Path in the container | Access |", "|---|---|---|---|"];
  for (const a of apps) {
    for (const m of a.mounts) {
      const r = byNode.get(m.resource);
      if (r === undefined) continue;
      const hostPath = hostPathOf(r);
      const source = hostPath === undefined ? `\`${volumeName(r)}\`` : `directory \`${hostPath}\` of Docker's machine`;
      lines.push(`| \`${a.service}\` | ${source} | \`${m.containerPath}\` | ${m.readOnly ? "read only" : "read and write"} |`);
    }
  }
  const writers = apps.filter((a) => a.mounts.some((m) => !m.readOnly));
  if (writers.length > 0) {
    lines.push(
      "",
      "Docker gives a new volume to the owner the path has in the image, and to root when the image has no such directory.",
      "An image that runs as another user therefore has to create the path, owned by that user, or it cannot write.",
    );
  }
  for (const a of writers) {
    const copies = copiesOf(a);
    if (!isJob(a) && copies > 1) lines.push("", `${copies} copies of ${a.service} write one directory; the app must not assume it is alone.`);
  }
  return lines;
}

/** A database provision.sh sets up: the service it runs in, and its name there. */
interface Database {
  readonly service: string;
  readonly database: string;
}

function readme(p: Project, settings: Settings, hasProvision: boolean, send: SnapshotStep | undefined, databases: readonly Database[]): string {
  const target = resolveTarget(settings, p.target);
  const host = target.target.host;
  const generated = resolveGeneratedStore(settings, p.target);
  const adopted = resolveAdoptedStore(settings, p.environment.name);
  const checks = healthChecks(p);
  const lines = [
    ...header(p, "README.md", "<!--").map((l) => `${l} -->`),
    "",
    `# ${p.name} on ${p.target}`,
    "",
    `System \`${p.system.resolutionKey()}\` in environment ${p.environment.name}, on target \`${p.target}\`${
      host !== undefined ? (host === "local" ? ", this machine" : `, host \`${host}\``) : ""
    }.`,
    "",
    "## Run it",
    "",
    `1. Set every variable below${host !== undefined && host !== "local" ? `, with \`DOCKER_HOST=ssh://${host}\`` : ""}.`,
  ];
  const credentialStores = [...p.needed.values()].flatMap((n) =>
    n.key?.credential === undefined ? [] : [resolveCredentialStore(settings, n.key.credential, p.environment.name)],
  );
  const envFiles = [generated, adopted, ...credentialStores].filter(
    (s, i, all): s is ResolvedStore => s !== undefined && s.store.product === STORE_ENV_FILE && all.findIndex((x) => x?.name === s.name) === i,
  );
  for (const s of envFiles) {
    lines.push(`   Store ${s.name} is a file: from the project root, \`set -a; . ${s.store.path ?? "<path>"}; set +a\` loads it.`);
  }
  lines.push(
    `2. \`bash deploy.sh\`, from a git checkout: ${hasProvision ? "runs `provision.sh`, then starts the apps" : "starts the apps"} and waits until each runs${checks.length === 0 ? "" : " and passes its health check below"}, telling each which commit is deployed${send === undefined ? "" : `. Then it ${send.summary}; that needs ${send.neededTools}`}.`,
    "",
    ...(hasProvision
      ? [
          "Or each step by hand:",
          "",
          "- `bash provision.sh`: starts the databases and caches and sets up their roles, users and passwords.",
          "- `docker compose up -d`: starts the apps.",
        ]
      : ["Or by hand: `docker compose up -d`."]),
    "",
    `By hand, each app runs the image its tag names at that moment, and ${CHECKOUT_VARIABLES.map((v) => `\`${v}\``).join(", ")} are empty unless you set them.`,
  );
  if (p.apps.some((a) => a.node.subType === APP_SUBTYPE_JOB)) lines.push("", "Run a job with `docker compose run --rm <job>`.");
  if (checks.length > 0) {
    lines.push("", "## Health", "", "| Service | Healthy when | Within |", "|---|---|---|");
    for (const c of checks) {
      const every = c.copies > 1 ? `, in each of its ${c.copies} copies` : "";
      const how =
        c.page !== undefined
          ? `\`GET ${c.page.path}\` on port ${c.page.port} answers 2xx`
          : c.command !== undefined
            ? `\`${c.command.join(" ")}\` exits 0`
            : `it has stayed up for ${steadyOf(p)} seconds`;
      lines.push(`| \`${c.service}\` | ${how}${every} | ${c.seconds} s |`);
    }
    lines.push(
      "",
      `\`deploy.sh\` checks each once, after the start${checks.some((c) => c.page !== undefined) ? `, with \`curl\` on the machine Docker runs on (over ssh when \`DOCKER_HOST\` or the Docker context is \`ssh://\`); the image needs no program for it` : ""}.`,
      "When one fails, the script names the service, shows the end of its log, starts the last good release again and exits with an error: see \"Go back a version\".",
    );
  }
  lines.push(...keysReadme(p));
  lines.push(...rollbackReadme(p, databases));
  lines.push(...volumesReadme(p));
  lines.push(...recordReadme(p));
  if (controlled(p).length > 0) lines.push(...controlReadme(p));
  if (throwawayTest(p)) lines.push(...testStackReadme(p));
  lines.push("", "## Variables", "", "| Variable | Holds | Kept in | Read by |", "|---|---|---|---|");
  for (const n of [...p.needed.values()].sort((a, b) => cmp(a.variable, b.variable))) {
    const holds = n.key !== undefined ? `key \`${n.key.key}\` (${n.key.source})` : n.holds!;
    const kept =
      n.key === undefined
        ? "set by whoever deploys"
        : n.key.credential !== undefined
          ? storeText(resolveCredentialStore(settings, n.key.credential, p.environment.name), `credentials."${n.key.credential}".store or secrets.adopted`)
          : n.key.source === "adopted"
            ? storeText(adopted, "secrets.adopted")
          : storeText(generated, `secrets.targets.${p.target} or secrets.generated.${p.platform}`);
    lines.push(`| \`${n.variable}\` | ${holds} | ${kept} | ${[...n.usedBy].sort().join(", ")} |`);
  }
  return `${lines.join("\n")}\n`;
}

/** The keys each app loads itself, and what its image and Docker's machine have to hold for it. */
function keysReadme(p: Project): string[] {
  const loading = p.apps.filter((a) => served(a) && a.load !== undefined);
  if (loading.length === 0) return [];
  const logins = [...new Set(loading.flatMap((a) => a.load!.logins.map((l) => l.variable)))].sort(cmp);
  const files = [...new Map(loading.flatMap((a) => keyFiles(a.load)).map((f) => [f.path, f] as const)).values()];
  return [
    "",
    "## Keys",
    ...loading.flatMap((a) => ["", `### ${a.service}`, "", ...loadReadme(a.load!)]),
    "",
    `The script is part of \`compose.yaml\` and runs inside each container, as the user the container has. The image has to hold \`sh\`, \`awk\`${logins.length > 0 ? ", `curl` and the certificates curl trusts (the `ca-certificates` package)" : " and `ls`"}. Docker Compose has to be 2.23.1 or newer.`,
    ...(logins.length === 0
      ? []
      : [
          "",
          `Whoever deploys sets the login of the key store, ${logins.map((v) => `\`${v}\``).join(", ")}, and Compose puts it in \`${SECRETS_AT}\` in the container. Give the login the right to read these keys and no more. It is not in the app's environment, but the app's user can read that directory. After changing the login, run \`docker compose up -d --force-recreate\`.`,
        ]),
    ...files.flatMap((f) => [
      "",
      `Store ${f.store} is the file \`${f.path}\` on Docker's machine, one \`NAME=value\` a line. Nothing here writes it. Its owner has to be the user the container runs as, with mode 600: a file others can read is refused. An app can read the whole file, so apps that must not see each other's keys need a file, and a store, each.`,
    ]),
  ];
}

/** Going back: by itself, by hand, and what to do about a table the newer release changed. */
function rollbackReadme(p: Project, databases: readonly Database[]): string[] {
  const job = p.apps.find(isJob);
  if (rolledBack(p).length === 0) return [];
  return [
    "",
    `## ${ROLLBACK_SECTION}`,
    "",
    "With no name it starts the newest good release that does not run now; `<version>` is also a commit, or an image as `--list` shows it; `--list` shows the releases kept.",
    "",
    "```bash",
    "bash rollback.sh",
    "bash rollback.sh <version>",
    "bash rollback.sh --list",
    "```",
    "",
    `\`deploy.sh\` keeps each release that passed its health checks, the last ${KEPT_RELEASES} of them. When a new one does not start or is not healthy, it starts the last good one again,`,
    "checks its health, names both and exits with an error. With no earlier good release it says so and leaves things as they are.",
    "",
    "With no name, `rollback.sh` starts the newest kept release that does not run now, was not left by an earlier rollback and has not failed a later start.",
    "When there is none it says so and changes nothing. Any kept release can be named.",
    "It asks for every variable and image before it starts anything: when one is missing, no container and no kept release has changed, and the same command works once it is there.",
    ...(rolledBack(p).some((s) => s.pausable)
      ? ["", "A release deployed while `control.sh pause` holds a process was not checked, so it is not kept as good. `control.sh resume` does not change that: run `bash deploy.sh` once more after it. A release that was good before the pause stays good."]
      : []),
    "",
    "A release is the exact image of each app, its version and the Compose file it ran with. The variables below come from your environment, as for `deploy.sh`.",
    `Each is an empty volume \`${p.name}-release-<time>\` on the Docker host, so it is the same from any checkout; no password is in it. \`docker volume prune --all\` removes them.`,
    "The image itself has to be on the Docker host still, or in its registry. After going back, change the checkout too: the next `deploy.sh` runs what that says.",
    ...(job === undefined ? [] : [`A job is not part of it: \`docker compose run\` uses the image its tag or variable names, so set that to the older one too.`]),
    "",
    "### When the newer release changed a table",
    "",
    `${ROLLBACK_NOTE} Nothing here runs a migration backwards.`,
    ...ROLLBACK_SCHEMA,
    ...(databases.length === 0
      ? ["Back the database up before a migration that renames or drops something."]
      : [
          "",
          "Back the database up before each migration:",
          "",
          "```bash",
          ...databases.map((d) => `docker compose exec -T ${d.service} pg_dump -U postgres --format=custom ${d.database} > ${d.database}.dump`),
          "```",
          "",
          "If the older release cannot use the changed table, either deploy a fixed newer release, or put the backup back and go back again.",
          "Putting it back loses everything written since the backup:",
          "",
          "```bash",
          "bash control.sh stop",
          ...databases.map((d) => `docker compose exec -T ${d.service} pg_restore -U postgres --clean --if-exists --single-transaction -d ${d.database} < ${d.database}.dump`),
          "bash rollback.sh <version>",
          "```",
          "",
          ROLLBACK_NEW_TABLES,
        ]),
  ];
}

/** How an image gets its record, which image runs, and how to see both. */
function recordReadme(p: Project): string[] {
  const apps = p.apps.filter(served);
  if (apps.length === 0) return [];
  const production = stringAttr(p.environment, ENVIRONMENT_ATTR_PURPOSE) === PURPOSE_PRODUCTION;
  const stamp = stampFrom(p.dir);
  const job = apps.find(isJob);
  const jobImage = job === undefined ? undefined : imageOf(p, job);
  const pinned = apps.every((a) => imageOf(p, a).variable === undefined);
  return [
    "",
    "## What runs, and from which commit",
    "",
    `- \`bash build.sh [--push] <app> [the arguments of docker build]\` builds an app's image and labels it with its commit, version, commit time and model.`,
    ...(pinned
      ? ["- Each app runs the image digest the settings give, and no other."]
      : [
          "- `deploy.sh` reads which image each app's tag names, and runs that image by its digest: a tag moved later changes nothing until the next deployment.",
          "  A `digest` in the app's settings (`sha256:…`) names the image itself, and then every command here runs it.",
        ]),
    ...(production ? ["- `deploy.sh` and `build.sh` refuse a checkout with uncommitted changes, and `deploy.sh` an image built from one. No setting allows it."] : []),
    ...(jobImage?.variable === undefined
      ? []
      : [
          `- \`deploy.sh\` checks a job's image and starts no job, so a later run uses what its tag names. For the exact image: \`${jobImage.variable}=$(sh ${stamp} pin${stampChecks(p.environment, [job!.values])} "${jobImage.shell}") docker compose run --rm ${job!.service}\`.`,
        ]),
    "",
    "To see the record of each container, running or stopped:",
    "",
    "```bash",
    `sh ${stamp} show compose ${shellWord(p.name)}`,
    "```",
  ];
}

function pauseReadme(p: Project, services: readonly ControlledService[]): string[] {
  const names = (kind: ControlledService["kind"], pausable: boolean): string => services.filter((s) => s.kind === kind && s.pausable === pausable).map((s) => `\`${s.service}\``).join(", ");
  const [held, on, jobs] = [names("service", true), names("service", false), names("job", true)];
  if (held === "" && jobs === "") return ["", NOTHING_PAUSABLE];
  return [
    ...(held === ""
      ? []
      : [
          "",
          `\`pause\` stops ${held} as \`stop\` does${on === "" ? "" : ` and leaves ${on} running`}. The pause is the empty volume \`${p.name}-paused\` on the Docker host, so \`deploy.sh\` from any checkout and a reboot keep it: a deploy gives a held process its new container and leaves it stopped, and no health check asks it. \`start\` and \`restart\` leave what is held alone, and \`status\` shows it as \`paused\` and still exits 0. \`resume\` starts it on the release that is current then, and exits 1 when it is not healthy. A queue is left alone: messages wait in it until its reader is back.`,
          "",
          "Two things get past it: `docker compose up` by hand starts what is held, which `status` then reports with exit 1, and `docker volume prune --all` removes the pause itself, after which the next deploy starts everything.",
        ]),
    ...(jobs === "" ? [] : ["", `${jobs} is marked too, and \`pause\` cannot hold it: nothing here starts it on its schedule. \`pause\` says so and exits ${held === "" ? 2 : 1}. Stop whatever starts it by hand.`]),
  ];
}

function controlReadme(p: Project): string[] {
  const services = controlled(p);
  const jobs = services.filter((s) => s.kind === "job");
  const service = services.find((s) => s.kind === "service");
  return [
    "",
    "## Start, stop and look",
    "",
    "`status` shows each process, its health and the release. `stop`, `start` and `restart` take a process name for one alone. `pause` holds what is marked `@pausable`, until `resume`.",
    "",
    "```bash",
    "bash control.sh status",
    "bash control.sh stop",
    "bash control.sh pause",
    "bash control.sh logs [--follow]",
    "```",
    "",
    `The processes are ${services.map((s) => `\`${s.service}\``).join(", ")}: this project's services, without its databases and caches, which no word touches. It needs only bash and docker${services.some((s) => s.page !== undefined) ? ", with curl on the machine Docker runs on for a health page" : ""}, and none of the variables below. \`status\` and \`logs\` only read. It exits 0 when the apps run and are healthy or the word worked, 1 when not, 2 for wrong use.`,
    ...(service === undefined
      ? []
      : ["", `\`stop\` gives each process its \`@drainSeconds\`, or Docker's own 10 seconds, to finish what it has in hand, says how long it took, and ends it after that. ${STAYS_STOPPED}`]),
    ...(jobs.length === 0
      ? []
      : [
          "",
          `Nothing here starts a job, so \`start\` and \`restart\` leave it alone and \`stop\` ends a run in hand. A timer of your own is not held back by \`stop\`: ${
            service === undefined ? "stop that timer too." : `let it run \`bash control.sh status ${service.service} && docker compose run --rm ${jobs[0]!.service}\`, and it starts nothing while the app is stopped.`
          }`,
        ]),
    ...pauseReadme(p, services),
  ];
}

/** How to run compose.test.yaml: provision.sh is the same script, pointed at it by COMPOSE_FILE. */
function testStackReadme(p: Project): string[] {
  const servers = p.resources.filter(started);
  return [
    "",
    "## Throwaway test stack",
    "",
    `\`${COMPOSE_TEST_FILE}\` is the same project for a test run: each database's and cache's data in memory (at most ${TEST_DATA_CAP} each),`,
    "PostgreSQL's durability off, and each of their ports on 127.0.0.1 of the Docker host, on a free port Docker picks. With the variables below set, and a project name of this run's own:",
    "",
    "```bash",
    `export COMPOSE_FILE=${COMPOSE_TEST_FILE} COMPOSE_PROJECT_NAME=${p.name}${TEST_PROJECT_SUFFIX}-$$`,
    "trap 'docker compose down -v' EXIT",
    ...(servers.length > 0 ? ["bash provision.sh"] : []),
    "docker compose up -d --wait",
    ...servers.map((r) => `docker compose port ${r.service} ${r.run.kind === "postgres" ? POSTGRES_PORT : VALKEY_PORT}`),
    "```",
    ...(servers.length > 0 ? ["", "Restarting a database or cache empties it: run `bash provision.sh` again."] : []),
  ];
}

/** What the model says about an app's processes that Compose holds in part or not at all. */
function processFacts(p: Project, a: App): void {
  const app = `app.${a.node.subType} ${local(a.node)}`;
  for (const f of keyFiles(a.load)) p.facts.push(`${app} reads its keys when it starts from ${f.path} on Docker's machine (store ${f.store}), and nothing here writes that file. Write it by hand.`);
  if (isJob(a)) {
    for (const extra of readProcesses(a.node).slice(1)) {
      p.facts.push(`${app} declares a second process, ${extra.name}: a job runs one command to completion, so only the first is started.`);
    }
    const first = a.units[0]!.process;
    const dropped = [
      ...(first?.port !== undefined ? ["@port"] : []),
      ...(first?.healthPath !== undefined ? ["@healthPath"] : []),
      ...(first?.healthCommand !== undefined ? ["@healthCommand"] : []),
      ...(first?.healthTimeoutSeconds !== undefined ? ["@healthTimeoutSeconds"] : []),
    ];
    if (dropped.length > 0) p.facts.push(`${app} has ${dropped.join(", ")} on its process: a job is not running when it is deployed, so its port is not published and nothing checks its health.`);
    if (first?.restart !== undefined && first.restart !== RESTART_NEVER) {
      p.facts.push(`${app} has @restart ${first.restart} on its process: \`docker compose run\` runs a job once and Compose starts it no second time. Whatever starts it has to start it again.`);
    }
    if (first?.pausable === true) {
      p.facts.push(`${app} is @pausable: \`control.sh pause\` cannot hold it, since this Compose project does not start it on its schedule, and says so. Stop whatever starts it by hand.`);
    }
    return;
  }
  if (a.load !== undefined && a.units.some((u) => u.process?.healthCommand !== undefined)) {
    p.facts.push(`${app} loads its keys when it starts, and Docker runs its @healthCommand beside it without them: the command must not need ${a.load.keys.map((k) => k.name).join(", ")}.`);
  }
  for (const u of a.units) {
    const { process } = u;
    if (process === undefined) continue;
    const what = `${app} has a process, ${process.name},`;
    const page = pageOf(process);
    if (page === undefined && process.healthCommand === undefined) {
      const missing = [...(process.port === undefined ? ["@port"] : []), ...(process.healthPath === undefined ? ["@healthPath"] : [])].join(" and no ");
      p.facts.push(`${what} with no ${missing}: a deployment checks only that it stays up for ${steadyOf(p)} seconds. With a port and a health page, or @healthCommand, its answer is checked too.`);
    } else if (page !== undefined) {
      p.facts.push(
        `${what} with a health page, ${page}: deploy.sh asks it at each deployment, and nothing asks it afterwards. compose.yaml has no healthcheck for it, since the image may hold no program that could ask, so \`docker compose ps\` does not show its health.`,
      );
    }
    if (process.drainSeconds !== undefined) {
      p.facts.push(
        `${what} that is given ${process.drainSeconds} seconds to finish when it is stopped or replaced. Compose stops the old container before it starts the new one, with that long to finish its work${process.port === undefined ? "" : ", and its port is closed until the new one listens"}.`,
      );
    }
    const restart = process.restart ?? RESTART_ALWAYS;
    p.facts.push(
      restart === RESTART_ALWAYS
        ? `${what} that is always restarted: Docker also starts it again after a reboot or its own restart, unless it was stopped.`
        : `${what} with @restart ${restart}: Docker keeps that while it runs, and does not start the process again after a reboot or its own restart. Run \`bash control.sh start\` then.`,
    );
    if (process.port !== undefined) {
      if (u.freePort !== undefined) {
        p.facts.push(`${what} on port ${process.port}, which it does not get on Docker's machine: ${u.freePort}. Docker picks a free one each time; \`docker compose port ${u.service} ${process.port}\` prints it.`);
      }
      if (a.node.attr(APP_ATTR_PUBLIC) === true) {
        p.facts.push(`${app} is public, and port ${process.port} of ${u.service} is open on ${LOOPBACK} of Docker's machine only: nothing here gives it a public address or a certificate. Point a reverse proxy or a tunnel at it by hand.`);
      }
    }
  }
  if (throwawayTest(p) && a.units.some((u) => u.process !== undefined)) {
    p.facts.push(`${app} has no restart rule in ${COMPOSE_TEST_FILE}, so a process that stops stays stopped and the test run sees it, and nothing there waits for a health page.`);
  }
}

/** What the model and settings say that these files do not carry, per project. */
function collectFacts(p: Project, settings: Settings, estateKept: readonly ResourceOnTarget[]): void {
  const target = resolveTarget(settings, p.target);
  const zones = target.target.zones;
  if (zones !== undefined && Object.keys(zones).length > 0) {
    p.facts.push(
      `Target ${p.target} has zones (${Object.keys(zones).sort().join(", ")}): Compose runs one copy of each service on one Docker host, so which zone runs it is not written.`,
    );
  }
  if (ephemeral(p)) {
    p.facts.push(
      throwawayTest(p)
        ? `Environment ${p.environment.name} is ephemeral: start ${COMPOSE_TEST_FILE} once per test run, under a project name of that run's own (README.md has the commands); the files do not name the run.`
        : `Environment ${p.environment.name} is ephemeral: start one project per branch (\`docker compose -p ${p.name}-<branch>\`); the files do not name the branch.`,
    );
  }
  for (const r of p.resources) {
    const copies = new Set(
      estateKept
        .filter((k) => k.resource === r.node && k.environment === p.environment && k.provision?.node === r.kept.provision?.node)
        .map((k) => k.target),
    );
    if (copies.size > 1) {
      const via = r.kept.provision !== undefined ? `provision ${r.kept.provision.node.name}` : "no provision";
      p.facts.push(
        `${local(r.node)} is kept on ${[...copies].sort().join(", ")} (${via}): each project runs its own copy, and nothing copies data between them.`,
      );
    }
    if (r.run.kind === "existing") {
      p.facts.push(`resource.${r.node.subType} ${local(r.node)} is marked provision: "existing": this pack does not create, back up or remove it. ${isVolume(r) && mounted(p, r) ? "Its apps mount it." : "Its apps read its outputs from variables README.md lists."}`);
    }
    if (r.run.kind === "elsewhere") {
      p.facts.push(`resource.${r.node.subType} ${local(r.node)} is not started: ${r.run.why}. Its apps read its outputs from variables README.md lists.`);
    }
    if (r.run.kind === "volume" && !mounted(p, r)) {
      p.facts.push(`resource.volume ${local(r.node)} is declared, and no service mounts it: no app here runs as a role with a grant.volume on it.`);
    }
    if (started(r) || r.run.kind === "volume") {
      const backups = [SETTING_BACKUP_SCHEDULE, SETTING_BACKUP_DAYS]
        .filter((k) => r.values.has(k))
        .map((k) => `\`${k}\` ${JSON.stringify(r.values.get(k)!.value)}`);
      if (backups.length > 0) {
        p.facts.push(`resource.${r.node.subType} ${local(r.node)} has ${backups.join(", ")} in the settings, and Compose writes no backup schedule or retention: back up its volume or database from the host.`);
      }
    }
  }
  for (const a of p.apps) {
    if (a.node.subType === APP_SUBTYPE_CLIENT) {
      p.facts.push(`app.client ${local(a.node)} is not a server: Compose does not run it.`);
      continue;
    }
    const routePaths = publicPaths(settings, p.environment, a.node);
    if (routePaths.length > 0) {
      p.facts.push(`app.${a.node.subType} ${local(a.node)} has route paths (${routePaths.join(", ")}) in the settings: Compose has no reverse proxy, so configure path routing on the proxy by hand.`);
    }
    const buildVars = appVariables(settings, p.environment, a.node, a.names?.variables ?? [], { provisions: provisionsOf(p), target: p.target }).filter((v) => v.phase === "build");
    if (buildVars.length > 0) {
      const build = readBuild(a.node);
      if (build?.kind === BUILD_SUBTYPE_DOCKERFILE) {
        const secrets = buildVars.filter((v) => v.secret === true);
        if (secrets.length > 0) {
          p.facts.push(
            `app.${a.node.subType} ${local(a.node)} has build-time secret${secrets.length === 1 ? "" : "s"} ${secrets.map((v) => `\`${v.name}\``).join(", ")} (@phase: build): build.sh does not pass secrets via --build-arg (which persists in image layers); pass ${secrets.length === 1 ? "it" : "them"} with Docker BuildKit --secret when building.`,
          );
        }
      } else {
        p.facts.push(
          `app.${a.node.subType} ${local(a.node)} has build-time setting${buildVars.length === 1 ? "" : "s"} ${buildVars.map((v) => `\`${v.name}\``).join(", ")} (@phase: build): ${build?.kind === "image" ? "it runs a pre-built image" : "it declares no build.dockerfile"}, so Compose cannot pass build variables.`,
        );
      }
    }
    processFacts(p, a);
    const schedule = stringAttr(a.node, APP_ATTR_SCHEDULE);
    const zone = stringAttr(a.node, APP_ATTR_TIME_ZONE);
    if (isJob(a)) {
      const triggers = [
        ...refList(a.node, APP_ATTR_ON_MESSAGES).map((x) => `@onMessages ${x}`),
        ...refList(a.node, APP_ATTR_ON_EVENTS).map((x) => `@onEvents ${x}`),
        ...refList(a.node, APP_ATTR_ON_FILES).map((x) => `@onFiles ${x}`),
      ];
      if (triggers.length > 0) {
        p.facts.push(
          `app.job ${local(a.node)} declares ${triggers.join(", ")}: Docker Compose cannot start a job from a queue message, event or new file; run a consumer or watcher that invokes \`docker compose run --rm ${a.service}\`.`,
        );
      }
      if (schedule !== undefined || triggers.length === 0) {
        p.facts.push(
          `app.job ${local(a.node)}${schedule !== undefined ? ` runs on "${schedule}"${zone !== undefined ? ` in ${zone}` : ""}` : ""}: nothing starts it on a schedule; a host timer runs \`docker compose run --rm ${a.service}\`.`,
        );
      }
    }
  }
}

function unexpressedMd(platform: string, ps: readonly Project[]): string {
  const lines = [
    `<!-- @generated by ${COMPOSE_PACKAGE} (unexpressed.md) — ${GENERATED_EDIT_NOTE} -->`,
    "",
    `# Not expressed in the ${platform} Compose files`,
    "",
    `What the model and ${SETTINGS_INPUT} say that these files do not carry. Each project runs one site: copies on other`,
    "targets, zones, schedules and the resources this pack does not start yet are listed so nobody reads their absence as a decision.",
  ];
  for (const p of ps) {
    if (p.facts.length === 0) continue;
    lines.push("", `## ${p.dir}`, "");
    for (const f of [...new Set(p.facts)]) lines.push(`- ${f}`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Every file of the Compose tree for `root` under `settings`: per project `compose.yaml`,
 * `compose.test.yaml` when its environment is a throwaway test one, `deploy.sh`, `control.sh` and `build.sh` when it runs an app, `README.md`, and when it starts a database or cache `provision.sh` with a copy of each
 * database's provisioning script; per platform `unexpressed.md`; and the two stamp files. Empty when no target's platform
 * names the compose emitter. Throws one {@link ComposeError} listing every clash of every project
 * (two services sharing a name, two projects sharing a directory, one variable given two values),
 * or, when there is none, every volume it cannot mount or every app that cannot load its keys,
 * and whatever the names contract and the provisioning scripts throw. `modelHash` is the generator
 * fingerprint's (`modelHashTree(root).model`), for the stamp files every deploy pack shares.
 */
export function composeTree(root: MetaRoot, settings: Settings, modelHash: string, project = "."): ComposeFile[] {
  const estate = estateTargets(root, settings);
  const contract = namesContract(root);
  const ps = projects(settings, estate, contract);
  if (ps.length === 0) return [];
  const send = snapshotStep(settings);
  const defaultScripts = new Map(provisioningSql(root, contract).map((s) => [s.resource, s] as const));
  const files: ComposeFile[] = stampFiles(modelHash);
  for (const p of ps) {
    checkNames(p);
    checkVolumes(p);
    const dbNames = new Map(
      p.resources
        .filter((r) => r.run.kind === "postgres" && r.physicalName !== undefined)
        .map((r) => [nodeAddress(r.node), r.physicalName!] as const),
    );
    const scripts =
      dbNames.size === 0
        ? defaultScripts
        : new Map(provisioningSql(root, contract, dbNames).map((s) => [s.resource, s] as const));
    files.push({ path: `${p.dir}/compose.yaml`, content: composeYaml(p, settings, "standing") });
    if (throwawayTest(p)) files.push({ path: `${p.dir}/${COMPOSE_TEST_FILE}`, content: composeYaml(p, settings, "test") });
    const sh = provisionSh(p, root, scripts);
    const databases: Database[] = [];
    if (sh !== undefined) {
      files.push({ path: `${p.dir}/provision.sh`, content: sh });
      for (const r of p.resources.filter((x) => x.run.kind === "postgres")) {
        const s = scripts.get(nodeAddress(r.node));
        if (s === undefined) continue;
        files.push({ path: `${p.dir}/provision/${s.database}.sql`, content: s.sql });
        databases.push({ service: r.service, database: s.database });
      }
    }
    files.push({ path: `${p.dir}/deploy.sh`, content: deploySh(p, sh !== undefined, send, project) });
    const build = buildSh(p, settings, project);
    if (build !== undefined) files.push({ path: `${p.dir}/build.sh`, content: build });
    if (rolledBack(p).length > 0) files.push({ path: `${p.dir}/${FILE_ROLLBACK}`, content: rollbackSh(p) });
    if (controlled(p).length > 0) files.push({ path: `${p.dir}/${FILE_CONTROL}`, content: controlSh(p) });
    collectFacts(p, settings, estate.resources);
    files.push({ path: `${p.dir}/README.md`, content: readme(p, settings, sh !== undefined, send, databases) });
  }
  const clashes = [...new Set(ps.flatMap((p) => p.clashes))];
  if (clashes.length > 0) throw new ComposeError(clashes);
  const refused = [...new Set(ps.flatMap((p) => p.refused))];
  if (refused.length > 0) throw new ComposeError(refused, ERR_COMPOSE_VOLUME);
  const unloadable = [...new Set(ps.flatMap((p) => p.unloadable))];
  if (unloadable.length > 0) throw new ComposeError(unloadable, ERR_COMPOSE_KEYS);
  for (const platform of [...new Set(ps.map((p) => p.platform))].sort()) {
    files.push({ path: `deploy/${platform}/unexpressed.md`, content: unexpressedMd(platform, ps.filter((p) => p.platform === platform)) });
  }
  return files.sort((a, b) => cmp(a.path, b.path));
}
