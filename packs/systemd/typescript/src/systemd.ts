// An app as a systemd service on a Linux host (plan row HS1): per environment, system and target
// whose platform's `emitter` setting is `systemd`, a directory per app holding its units, a
// deploy script and a README.
//
// Nothing here names or places anything itself. What runs on each target is the delivery pack's
// placement (`estateTargets`); every variable and key is the names contract's (`namesContract`);
// the build and the processes are the model's (`readBuild`, `readProcesses`); the tag, migrate
// command and account are the settings' (`resolveApp`); the store a key is read from is the
// settings' (`resolveGeneratedStore`, `resolveAdoptedStore`).
//
// What the host needs and these files do not do (the variables' file, databases and caches, a
// public address, a build kind with no host form) is listed in `unexpressed.md` with the manual step.
import { readdirSync } from "node:fs";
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
  BUILD_SUBTYPE_IMAGE,
  toKebabCase,
  type MetaData,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import {
  BUILD_SUBTYPE_COMMAND,
  CONTROL_ARGS_SH,
  CONTROL_NAME,
  ENVIRONMENT_ATTR_LIFESPAN,
  RESTART_ALWAYS,
  RESTART_NEVER,
  FILE_CONTROL,
  FILE_LOAD_KEYS,
  FILE_ROLLBACK,
  LoadKeysError,
  ROLLBACK_NOTE,
  ROLLBACK_NEW_TABLES,
  ROLLBACK_SCHEMA,
  ROLLBACK_SECTION,
  RESTART_ON_FAILURE,
  STAYS_STOPPED,
  appVariables,
  controlUsage,
  credentialName,
  envRef,
  estateTargets,
  imageDigest,
  imageName,
  isLoaded,
  keyFiles,
  loadPlan,
  loadReadme,
  loadScript,
  namesContract,
  type EstateTargets,
  type NamesContract,
  nodeAddress,
  ownerOf,
  OUTPUT_PATH,
  publicPaths,
  readBuild,
  readProcesses,
  refList,
  snapshotStep,
  stampChecks,
  stampFiles,
  stampFrom,
  stringAttr,
  SETTING_MOUNT_PATH,
  mountPathSetting,
  volumeMounts,
  type Lifespan,
  type LoadPlan,
  type NameVariable,
  type Process,
  type SnapshotStep,
} from "@metaobjectsdev/pack-delivery";
import { resolveAdoptedStore, resolveApp, resolveCredentialStore, resolveGeneratedStore, resolveTarget, type ResolvedStore, type Settings } from "@metaobjectsdev/sdk";
import { GENERATED_EDIT_NOTE } from "@metaobjectsdev/codegen-ts";
import {
  APP_SETTING_KEEP_RELEASES,
  APP_SETTING_MIGRATE,
  APP_SETTING_REPLICAS,
  APP_SETTING_TAG,
  APP_SETTING_USER,
  DEFAULT_HEALTH_TIMEOUT_SECONDS,
  DEFAULT_KEEP_RELEASES,
  DEFAULT_TIME_ZONE,
  ENV_FILE,
  ERR_SYSTEMD_NAME,
  ERR_SYSTEMD_SCHEDULE,
  ERR_SYSTEMD_SETTING,
  ERR_SYSTEMD_UNIT_CLASH,
  HOST_LOCAL,
  BACKUP_SCRIPT,
  BACKUPS_DIR,
  BUILD_INFO_FILE,
  LOOPBACK,
  MIGRATE_ENV_FILE,
  LIST_MIGRATIONS_SECONDS,
  MIGRATE_NAMES_FILE,
  MIGRATE_STEPS_FILE,
  MIN_KEEP_RELEASES,
  PAUSABLE_FILE,
  PAUSED_FILE,
  PROCESSES_FILE,
  RELEASE_DIR,
  RELEASE_FILE,
  RELEASE_VARIABLES,
  SCOPES,
  SETTINGS_INPUT,
  STEADY_LOADING_SECONDS,
  STEADY_SECONDS,
  SYSTEMD_EMITTER,
  SYSTEMD_PACKAGE,
  TARGET_HOST,
  TARGET_INSTALL_ROOT,
  TARGET_SCOPE,
  DEFAULT_RESTART_LOADING_SECONDS,
  DEFAULT_RESTART_SECONDS,
  WRITE_JOB_UNITS,
  WRITE_TREE,
  type Scope,
  type SystemdErrorCode,
  type SystemdWriteMode,
} from "./constants.js";
import { onCalendar } from "./schedule.js";
import { AFTER, APPLIED, BEFORE, KNOWN, listUnitName, migrateSteps, stepUnitName, stepsFile, stepsOnHost, type MigrateSteps, type Step } from "./migrate-steps.js";
import { serviceSettings, type ServiceSettings } from "./service-settings.js";
import { CONTROL_SH, DEPLOY_LAST, DEPLOY_MAIN, DEPLOY_SH, HOST_SH, ROLLBACK_SH } from "./scripts.js";
import { assignment, execText, execWord, unitText } from "./unit.js";
import { clusterOf, databaseOf, hostResources, resourceFacts, resourceFiles, type HostResource, type HostVolume } from "./resources.js";

/** One file of the tree, its path relative to the generator's output directory. */
export interface HostFile {
  readonly path: string;
  readonly content: string;
}

export interface SystemdProblem {
  readonly code: SystemdErrorCode;
  readonly message: string;
}

/** What keeps the host tree from being written. Every problem is listed; `code` is the first one's. */
export class SystemdError extends Error {
  readonly code: SystemdErrorCode;
  constructor(readonly problems: readonly [SystemdProblem, ...SystemdProblem[]]) {
    super(`The systemd files cannot be written:\n${problems.map((p) => `  - ${p.code}: ${p.message}`).join("\n")}`);
    this.name = "SystemdError";
    this.code = problems[0].code;
  }
}

const LIFESPAN_EPHEMERAL: Lifespan = "ephemeral";
const OUTPUT_ADDRESS = "address";
const OUTPUT_DATABASE = "database";
const OUTPUT_HOST = "host";
const OUTPUT_PORT = "port";
const OUTPUT_PASSWORD = "password";
const RESTARTS: Readonly<Record<string, string>> = { [RESTART_ALWAYS]: "always", [RESTART_ON_FAILURE]: "on-failure", [RESTART_NEVER]: "no" };

// What a host, an install root and an account may be spelled with: they are written into unit files
// and shell scripts, and everything else would need quoting in both.
const HOST_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.@:-]*$/;
const ROOT_PATTERN = /^(~|\/[A-Za-z0-9_.-]+)(\/[A-Za-z0-9_.-]+)*$/;
const ACCOUNT_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/;
// No space, line break, or numeric offset such as +05:00 reaches a unit file.
const ZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+\-/]*$/;
const SUPPORTED_ZONES = new Map<string, string>(
  [...Intl.supportedValuesOf("timeZone"), DEFAULT_TIME_ZONE].map((z) => [z.toLowerCase(), z]),
);
const ZONEINFO = "/usr/share/zoneinfo";

/**
 * Whether `zone` is a known IANA time zone with exact letter case. `Intl` ignores case and systemd
 * does not, and `Intl.supportedValuesOf("timeZone")` leaves out aliases and newer spellings, so
 * any other name is checked against the generating machine's zone database when one is present.
 * Without a zone database, a name `Intl` accepts is accepted as written.
 */
function knownZone(zone: string, zoneinfo = ZONEINFO): boolean {
  if (!ZONE_PATTERN.test(zone)) return false;
  const canonical = SUPPORTED_ZONES.get(zone.toLowerCase());
  if (canonical !== undefined) return canonical === zone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    return false;
  }
  let entries: string[];
  try {
    entries = readdirSync(zoneinfo);
  } catch {
    return true;
  }
  try {
    let dir = zoneinfo;
    const parts = zone.split("/");
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      const list = i === 0 ? entries : readdirSync(dir);
      if (!list.includes(part)) return false;
      dir = posix.join(dir, part);
    }
    return true;
  } catch {
    return false;
  }
}

const kebab = (s: string): string => toKebabCase(s);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A node's name without its package: `Tides.web` for `harbour::Tides.web`. */
const local = (node: MetaData): string => {
  const address = nodeAddress(node);
  return address.slice(address.lastIndexOf("::") + 2);
};

/** A word for bash, single-quoted. */
const shell = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;

interface Host {
  readonly target: string;
  readonly platform: string;
  readonly host: string;
  readonly scope: Scope;
  readonly installRoot: string;
  /** The target's zone names, sorted; the files say only that the host is in them. */
  readonly zones: readonly string[];
}

/** A volume an app has: a command runs on the host's own files, and an image has the directory mounted. */
interface Mount {
  readonly volume: HostVolume;
  readonly readOnly: boolean;
  /** Where the app finds it: the directory itself for a command, a path in the container for an image. */
  readonly at: string;
  /** The variable that holds that path. */
  readonly variable: string;
}

/** One app on one host, with everything its files are written from. */
interface App {
  readonly node: MetaData;
  readonly environment: MetaData;
  /** The deployment.system or deployment.app that places it. */
  readonly deployment: MetaData;
  readonly on: Host;
  /** The unit's and the install directory's name: `<system>-<environment>-<app>`. */
  readonly name: string;
  /** The directory of its system's files, and of its own inside that. */
  readonly group: string;
  readonly dir: string;
  /** An image is named by its tag or its digest; `tag` is the setting, empty when only a digest is given. */
  readonly build: { readonly command: string } | { readonly image: string; readonly tag: string };
  /** stamp.sh's options for the environment, each with a space before it. */
  readonly checks: string;
  readonly units: readonly { readonly name: string; readonly process: Process }[];
  readonly calendar?: readonly string[];
  readonly timeZone?: string;
  readonly migrate?: string;
  /** What the settings run around it, and how a rollback sees whether the database has moved on. */
  readonly steps: MigrateSteps;
  readonly user?: string;
  /** Where the settings name that account. */
  readonly userSetting: string;
  readonly keep: number;
  readonly mounts: readonly Mount[];
  /** The variables these files fix, and the ones the environment file supplies. A `path` is a directory of the host, as a unit spells it. */
  readonly fixed: readonly ({ readonly name: string; readonly value: string } | { readonly name: string; readonly path: string })[];
  readonly supplied: readonly NameVariable[];
  /** What the app loads from its key stores when it starts, where the settings ask for it. None of it is in `supplied`. */
  readonly load?: LoadPlan;
  /** Non-secret `@phase: build` variables passed to `build.command` in `deploy.sh`. */
  readonly buildEnv: readonly { readonly name: string; readonly value: string }[];
  /** What the settings add to its units. */
  readonly service: ServiceSettings;
  /** The databases (PostgreSQL or SQLite) on its host that a deployment backs up before it migrates, by their directories' names. */
  readonly backups: readonly HostResource[];
}

/** What the model and settings say that the files do not carry, by the directory it is about. */
type Facts = Map<string, string[]>;

function addFact(facts: Facts, group: string, fact: string): void {
  const list = facts.get(group) ?? [];
  if (!list.includes(fact)) list.push(fact);
  facts.set(group, list);
}

function hosts(settings: Settings, problems: SystemdProblem[]): Map<string, Host> {
  const out = new Map<string, Host>();
  for (const name of Object.keys(settings.data.targets ?? {}).sort()) {
    const { target, platform, platformSettings } = resolveTarget(settings, name);
    if (platformSettings.emitter !== SYSTEMD_EMITTER) continue;
    const problem = (key: string, message: string): void => void problems.push({ code: ERR_SYSTEMD_SETTING, message: `targets.${name}.${key} ${message}` });
    const host = target[TARGET_HOST];
    const scope = SCOPES.find((s) => s === target[TARGET_SCOPE]);
    const installRoot = target[TARGET_INSTALL_ROOT]?.replace(/(?<=.)\/+$/, "");
    if (host === undefined) problem(TARGET_HOST, `is not set: give what ssh connects to, or "${HOST_LOCAL}" for the machine deploy.sh runs on`);
    else if (!HOST_PATTERN.test(host)) problem(TARGET_HOST, `is "${host}", which is not a name ssh connects to ([user@]host, or a Host of your ssh configuration)`);
    if (scope === undefined) problem(TARGET_SCOPE, `is ${target[TARGET_SCOPE] === undefined ? "not set" : `"${target[TARGET_SCOPE]}"`}: give "system" (root installs the units) or "user" (one account's own units, no root)`);
    if (installRoot === undefined) problem(TARGET_INSTALL_ROOT, "is not set: give the directory each app's releases are kept under");
    else if (!ROOT_PATTERN.test(installRoot) || installRoot === "~" || installRoot.split("/").some((p) => p === "." || p === "..")) {
      problem(TARGET_INSTALL_ROOT, `is "${installRoot}": give an absolute directory, or one under ~/ with scope "user", spelled with letters, digits, ".", "_" and "-"`);
    } else if (installRoot.startsWith("~") && scope === "system") {
      problem(TARGET_INSTALL_ROOT, `is "${installRoot}": system units have no home directory, so give an absolute directory`);
    } else if (host !== undefined && scope !== undefined) {
      const zones = Object.keys(target.zones ?? {}).sort();
      out.set(name, { target: name, platform, host, scope, installRoot, zones });
    }
  }
  return out;
}

/** How the app is built for a host, or why these files do not deploy it. */
function buildOf(node: MetaData, values: ReadonlyMap<string, { readonly value: unknown }>): App["build"] | string {
  const build = readBuild(node);
  if (build?.kind === BUILD_SUBTYPE_COMMAND && build.command !== undefined) return { command: build.command };
  if (build?.kind === BUILD_SUBTYPE_IMAGE && build.repository !== undefined) {
    const digest = imageDigest(values, node);
    const tag = values.get(APP_SETTING_TAG)?.value;
    if (digest !== undefined) return { image: `${imageName(node, build.repository)}@${digest}`, tag: tag === undefined ? "" : String(tag) };
    if (tag === undefined) return `the settings give its image no ${APP_SETTING_TAG}. Set environments.<environment>.apps.${nodeAddress(node)}.${APP_SETTING_TAG}`;
    return { image: imageName(node, build.repository, String(tag)), tag: String(tag) };
  }
  if (build === undefined) return "it declares no build. Give it a build.command or a build.image";
  return `this pack deploys build.command and build.image, and it declares build.${build.kind}. Build and install it by hand, or declare the command that builds it`;
}

const groupOf = (environment: MetaData, system: MetaData, host: { readonly platform: string; readonly target: string }): string =>
  `deploy/${host.platform}/${kebab(environment.name)}/${kebab(system.name)}/${host.target}`;

function apps(
  settings: Settings,
  on: ReadonlyMap<string, Host>,
  estate: EstateTargets,
  contract: NamesContract,
  { resources, volumes }: { readonly resources: readonly HostResource[]; readonly volumes: readonly HostVolume[] },
  problems: SystemdProblem[],
  facts: Facts,
  unitsOnly: boolean,
  zoneinfo = ZONEINFO,
): App[] {
  const variables = new Map(contract.systems.flatMap((s) => s.apps.map((a) => [a.app, a.variables] as const)));
  const out: App[] = [];

  for (const placed of estate.apps) {
    const host = on.get(placed.target);
    if (host === undefined) continue;
    const { app: node, environment } = placed;
    const system = node.parent!;
    const group = groupOf(environment, system, host);
    if (out.some((a) => a.node === node && a.environment === environment && a.on === host)) continue;
    const what = `app.${node.subType} ${local(node)}`;
    const fact = (text: string): void => addFact(facts, group, `${what} ${text}`);
    if (node.subType === APP_SUBTYPE_CLIENT) {
      fact("is files a browser or a device loads, not a process: nothing here serves it. Copy its build to a web server by hand.");
      continue;
    }

    const env = envRef(environment);
    const values = resolveApp(settings, {
      app: nodeAddress(node),
      generatorDefaults: { [APP_SETTING_KEEP_RELEASES]: DEFAULT_KEEP_RELEASES },
      ...(env !== undefined ? { environment: env } : {}),
    });
    const setting = (key: string): unknown => values.get(key)?.value;
    const invalid = (key: string, message: string): void =>
      void problems.push({ code: ERR_SYSTEMD_SETTING, message: `${(values.get(key)?.path ?? [key]).join(".")} is ${JSON.stringify(setting(key))}: ${message}` });

    const job = node.subType === APP_SUBTYPE_JOB;
    const schedule = stringAttr(node, APP_ATTR_SCHEDULE);
    const rawZone = job ? stringAttr(node, APP_ATTR_TIME_ZONE) : undefined;
    const zone = rawZone ?? DEFAULT_TIME_ZONE;
    if (job && schedule !== undefined && rawZone !== undefined && !knownZone(rawZone, zoneinfo)) {
      problems.push({ code: ERR_SYSTEMD_SCHEDULE, message: `${what}: @timeZone ${JSON.stringify(rawZone)} is not an IANA time zone this machine knows` });
      continue;
    }
    const calendar = job && schedule !== undefined ? onCalendar(schedule, zone) : undefined;
    if (calendar !== undefined && "why" in calendar) {
      problems.push({ code: ERR_SYSTEMD_SCHEDULE, message: `${what}: systemd has no exact form of @schedule "${schedule}": ${calendar.why}` });
      continue;
    }

    const build = buildOf(node, values);
    if (typeof build === "string") {
      fact(`is not deployed: ${build}.`);
      continue;
    }
    const image = "image" in build;
    const declared = readProcesses(node);
    // An image starts its own command; a built directory has none but the model's.
    const processes = declared.length === 0 && image ? [{ name: "" }] : declared;
    const runnable = processes.filter((p, i) => {
      if (job && i > 0) fact(`declares a second process, ${p.name}: a job runs one command to completion, so only the first is started.`);
      else if (!image && p.command === undefined) fact(`has a process, ${p.name}, with no @command: nothing says how to start it, so it gets no unit. Declare its command.`);
      else return true;
      return false;
    });
    if (runnable.length === 0) {
      if (processes.length === 0) fact("is not deployed: it declares no runtime.process, so nothing says how to start it. Declare one with its @command.");
      continue;
    }

    const keep = setting(APP_SETTING_KEEP_RELEASES);
    if (typeof keep !== "number" || !Number.isInteger(keep) || keep < MIN_KEEP_RELEASES) {
      invalid(APP_SETTING_KEEP_RELEASES, `give a whole number, ${MIN_KEEP_RELEASES} or more (the running release and the one a rollback returns to)`);
      continue;
    }
    const migrate = setting(APP_SETTING_MIGRATE);
    if (migrate !== undefined && (typeof migrate !== "string" || migrate.trim() === "")) {
      invalid(APP_SETTING_MIGRATE, "give the command that migrates the schema");
      continue;
    }
    const steps = migrateSteps(setting, invalid);
    const user = setting(APP_SETTING_USER);
    if (user !== undefined && (typeof user !== "string" || !ACCOUNT_PATTERN.test(user))) {
      invalid(APP_SETTING_USER, "give the name of an account on the host");
      continue;
    }

    const name = `${kebab(system.name)}-${kebab(environment.name)}-${kebab(node.name)}`;
    const addresses = settings.data.environments?.[environment.name]?.addresses;
    const provisions = new Map(
      estate.resources
        .filter((k) => k.environment === environment && k.target === host.target && k.provision !== undefined)
        .map((k) => [nodeAddress(k.resource), k.provision!.node.name] as const),
    );
    const read = appVariables(settings, environment, node, variables.get(nodeAddress(node)) ?? [], { provisions, target: host.target });
    const mounts: Mount[] = [];
    const userSetting = (values.get(APP_SETTING_USER)?.path ?? ["environments", environment.name, "apps", nodeAddress(node), APP_SETTING_USER]).join(".");
    for (const m of volumeMounts({ app: node, environment, target: host.target, provisions }, settings)) {
      const name = local(m.resource);
      const volume = volumes.find((x) => x.node === m.resource && x.environment === environment && x.target === host.target);
      // A volume is kept on each target an app uses it on, so one with no directory here has its own problem already.
      if (volume === undefined) continue;
      if (!image && !m.readOnly && host.scope === "system" && user === undefined) {
        problems.push({ code: ERR_SYSTEMD_SETTING, message: `${userSetting} is not set, and ${what} writes resource.volume ${name}: without it systemd makes an account at each start, which owns no directory. Name the account the app runs as` });
      }
      const variable = read.find((v) => v.output === OUTPUT_PATH && v.of === nodeAddress(m.resource));
      if (!image && mountPathSetting(settings, m.resource, environment, host.target, provisions.get(nodeAddress(m.resource))) !== undefined) {
        fact(`is a command, which runs on the host's own files, so the ${SETTING_MOUNT_PATH} of resource.volume ${name} is not used: \`${variable?.name ?? OUTPUT_PATH}\` is the directory itself.`);
      }
      mounts.push({ volume, readOnly: m.readOnly, at: image ? m.containerPath : volume.path, variable: variable?.name ?? "" });
    }
    let load: LoadPlan | undefined;
    try {
      load = loadPlan({ settings, app: node, environment, target: host.target, values, variables: read });
    } catch (e) {
      if (!(e instanceof LoadKeysError)) throw e;
      problems.push(...e.problems.map((message) => ({ code: ERR_SYSTEMD_SETTING, message }) as const));
      continue;
    }
    const service = serviceSettings({
      setting,
      invalid,
      job,
      scheduled: calendar !== undefined,
      image,
      scope: host.scope,
      ...(user !== undefined ? { user } : {}),
      restarts: runnable.some((p) => restartOf(job, p) !== undefined),
      unitsOnly,
      ...(load !== undefined ? { load } : {}),
      installRoot: host.installRoot,
      volumes: mounts.map((m) => m.volume.path),
    });
    const logins = fileLogins({ load, service });
    const fixed: ({ name: string; value: string } | { name: string; path: string })[] = [];
    const supplied: NameVariable[] = [];
    const buildEnv: { name: string; value: string }[] = [];
    const buildSkipped: string[] = [];
    const buildSecrets: string[] = [];
    const backups: HostResource[] = [];
    for (const v of read) {
      if (v.phase === "build") {
        if (image) buildSkipped.push(`\`${v.name}\``);
        else if (v.secret === true) buildSecrets.push(`\`${v.name}\``);
        else if (v.value !== undefined) buildEnv.push({ name: v.name, value: v.value });
        continue;
      }
      const mount = v.output === OUTPUT_PATH && v.value === undefined ? mounts.find((m) => nodeAddress(m.volume.node) === v.of) : undefined;
      if (mount !== undefined) {
        fixed.push(image ? { name: v.name, value: mount.at } : { name: v.name, path: unitPath(mount.volume.path) });
        continue;
      }
      const address = v.output === OUTPUT_ADDRESS ? addresses?.[v.of] : undefined;
      // Any database kept on this host (PostgreSQL or SQLite) is backed up before each migration.
      const db = databaseOf(resources, v.of, environment, host.target);
      if (db !== undefined && db.backupDays > 0 && migrate !== undefined && !backups.includes(db)) backups.push(db);
      // A database in the PostgreSQL cluster on this host is reached on the loopback address, at the cluster's port.
      const cluster = clusterOf(resources, v.of, environment, host.target);
      const local = cluster === undefined ? undefined : v.output === OUTPUT_HOST ? LOOPBACK : v.output === OUTPUT_PORT ? String(cluster.port) : undefined;
      const value = v.secret === true ? undefined : (v.value ?? local ?? (typeof address === "string" ? address : undefined));
      if (value !== undefined) fixed.push({ name: v.name, value });
      else if (!isLoaded(load, v.name)) supplied.push(v);
    }
    if (buildSkipped.length > 0) {
      fact(`has build-time setting${buildSkipped.length === 1 ? "" : "s"} ${buildSkipped.join(", ")} (@phase: build): it runs a pre-built image, so systemd cannot pass build variables.`);
    }
    if (buildSecrets.length > 0) {
      fact(`has build-time secret${buildSecrets.length === 1 ? "" : "s"} ${buildSecrets.join(", ")} (@phase: build): deploy.sh never writes a secret to disk, so pass ${buildSecrets.length === 1 ? "it" : "them"} in the build environment by hand.`);
    }

    const usesDatabase = read.some((v) => v.output === OUTPUT_DATABASE);
    if (migrate === undefined && usesDatabase) fact(`has no ${APP_SETTING_MIGRATE} setting, so a deployment migrates nothing for it. Where it owns a schema, set environments.${environment.name}.apps.${nodeAddress(node)}.${APP_SETTING_MIGRATE} to the command that migrates it, or migrate by hand before deploying.`);
    if (supplied.length > 0) fact(`reads ${supplied.map((v) => v.name).join(", ")} from ${ENV_FILE} on the host, and nothing here writes that file. Write it by hand from the stores its README.md names, and again when a key changes.`);
    if (logins.length > 0) fact(`opens its key store when it starts with ${logins.map((l) => l.variable).join(", ")} from ${ENV_FILE} on the host, and nothing here writes that file. Write the login there by hand, and again when it changes.`);
    for (const f of keyFiles(load)) fact(`reads its keys when it starts from ${f.path} on the host (store ${f.store}), and nothing here writes that file. Write it by hand.`);
    for (const c of service.credentials) fact(`is handed ${c.path} on the host by systemd, as ${c.name}, and nothing here writes that file. Write it by hand, mode 600.`);
    if (node.attr(APP_ATTR_PUBLIC) === true) fact("is public, and nothing here gives it a public address or a certificate. Point a reverse proxy or a tunnel at its port by hand.");
    const routePaths = publicPaths(settings, environment, node);
    if (routePaths.length > 0) fact(`has route paths (${routePaths.join(", ")}) in the settings: nothing here runs a reverse proxy, so configure path routing on the proxy by hand.`);
    if (!job) {
      for (const p of runnable) {
        if ((p.healthPath === undefined || p.port === undefined) && p.healthCommand === undefined) {
          fact(`has a process${p.name === "" ? "" : `, ${p.name},`} with no @port and @healthPath: a deployment checks only that it stays up for ${load !== undefined ? STEADY_LOADING_SECONDS : STEADY_SECONDS} seconds. Declare both, or @healthCommand, to have its answer checked.`);
        }
        if (p.drainSeconds !== undefined) {
          fact(`is given ${p.drainSeconds} seconds to finish when it is replaced. One unit runs one process, so the old one stops first, with that long to finish what it has in hand, and the port is closed until the new one listens.`);
        }
      }
    } else {
      const triggers = [
        ...refList(node, APP_ATTR_ON_MESSAGES).map((x) => `@onMessages ${x}`),
        ...refList(node, APP_ATTR_ON_EVENTS).map((x) => `@onEvents ${x}`),
        ...refList(node, APP_ATTR_ON_FILES).map((x) => `@onFiles ${x}`),
      ];
      if (triggers.length > 0) {
        fact(`declares ${triggers.join(", ")}: systemd cannot start a job from a queue message, event or new file. Run a consumer or watcher that starts ${name}.service (systemctl ${host.scope === "user" ? "--user " : ""}start ${name}.service), or use a long-running app.service.`);
      }
      if (schedule === undefined && triggers.length === 0 && service.repeat === undefined) {
        fact(`has no schedule, so nothing starts it. Run it by hand: systemctl ${host.scope === "user" ? "--user " : ""}start ${name}.service.`);
      }
    }
    if (job && schedule === undefined && service.repeat === undefined && runnable[0]!.pausable === true) fact("is marked @pausable and has no schedule, so control.sh pause has nothing to hold: hold it by not starting it.");
    const replicas = setting(APP_SETTING_REPLICAS);
    if (!job && typeof replicas === "number" && replicas > 1) fact(`has ${replicas} replicas in the settings: one unit runs one copy on the host's port. Run more on other targets.`);
    if (!image && setting(APP_SETTING_TAG) !== undefined) fact(`has a ${APP_SETTING_TAG} in the settings, which names an image's tag: its release takes its version from git instead.`);
    if (user !== undefined && image) fact(`has a ${APP_SETTING_USER} in the settings: its units only run the docker client, and an account that may use docker is root in practice, so it is not used. The image sets the account its process runs as.`);
    else if (user !== undefined && host.scope === "user") fact(`has a ${APP_SETTING_USER} in the settings: user units run as the account that installs them, so it is not used.`);

    out.push({
      node,
      environment,
      deployment: placed.deployment,
      on: host,
      name,
      group,
      dir: `${group}/${kebab(node.name)}`,
      build,
      checks: stampChecks(environment, [values]),
      units: runnable.map((p, i) => ({ name: i === 0 ? name : `${name}-${kebab(p.name)}`, process: p })),
      ...(calendar !== undefined ? { calendar: calendar.onCalendar, timeZone: zone } : {}),
      ...(migrate !== undefined ? { migrate } : {}),
      steps,
      ...(user !== undefined && host.scope === "system" && !image ? { user } : {}),
      userSetting,
      keep,
      mounts,
      fixed,
      supplied,
      ...(load !== undefined ? { load } : {}),
      buildEnv,
      service,
      backups,
    });
    if (host.zones.length > 0) addFact(facts, group, `Target ${host.target} has zones (${host.zones.join(", ")}): these units run on its one host, and which zone that is in is not written.`);
    if (stringAttr(environment, ENVIRONMENT_ATTR_LIFESPAN) === LIFESPAN_EPHEMERAL) {
      addFact(facts, group, `Environment ${environment.name} is ephemeral: the units have one name, so one branch at a time runs on the host. Stop and remove them by hand when the branch is gone.`);
    }
  }
  return out.sort((a, b) => cmp(a.dir, b.dir));
}

/**
 * A volume's directory belongs to the account of the app that writes it, unless the settings name
 * its owner. A command runs as its own account, so two of them, or an owner that is neither, could
 * not all write there. An image's process has the account the image sets, which nothing here knows,
 * and a directory that is already there keeps its owner.
 */
function setOwners(volumes: readonly HostVolume[], all: readonly App[], problems: SystemdProblem[]): void {
  for (const v of volumes) {
    if (v.made === undefined || v.made.on.scope !== "system") continue;
    const writers = all.filter((a) => a.user !== undefined && a.mounts.some((m) => m.volume === v && !m.readOnly));
    const first = writers[0];
    if (first === undefined) continue;
    const what = `resource.volume ${local(v.node)} in ${v.environment.name} on target ${v.target}`;
    const other = writers.find((a) => a.user !== first.user);
    if (other !== undefined) {
      problems.push({ code: ERR_SYSTEMD_SETTING, message: `${first.userSetting} is ${JSON.stringify(first.user)} and ${other.userSetting} is ${JSON.stringify(other.user)}, and both apps write ${what}, whose directory has one owner: give them one account` });
    } else if (v.made.owner === undefined) {
      v.made.owner = first.user!;
    } else if (v.made.owner !== first.user) {
      problems.push({ code: ERR_SYSTEMD_SETTING, message: `${v.ownerSetting ?? "user"} is ${JSON.stringify(v.made.owner)} and ${first.userSetting} is ${JSON.stringify(first.user)}, so the app could not write ${what}: give both one account, or remove the volume's` });
    }
  }
}

/** Each login of a database, with the first app on its host (by name) whose environment file holds its password. */
function loginsOf(r: HostResource, all: readonly App[]): HostResource["logins"] {
  const here = all.filter((a) => a.environment === r.environment && a.on.target === r.on.target).sort((x, y) => cmp(x.name, y.name));
  return (r.script?.logins ?? []).map((login) => {
    for (const a of here) {
      const v = a.supplied.find((s) => s.key === login.key && s.output === OUTPUT_PASSWORD);
      if (v !== undefined) return { login, from: { app: a.name, variable: v.name } };
    }
    const loader = here.find((a) => a.load?.keys.some((k) => k.key === login.key));
    return loader === undefined ? { login } : { login, loadedBy: loader.name };
  });
}

/** Every name is one a unit and a script can carry, and one host runs one unit per name, whichever target, environment or system asked for it. */
function checkClashes(all: readonly App[], resources: readonly HostResource[], problems: SystemdProblem[]): void {
  for (const a of all) {
    for (const name of [a.name, ...a.units.flatMap((u) => (u.process.name === "" ? [u.name] : [u.name, u.process.name]))]) {
      if (CONTROL_NAME.test(name)) continue;
      problems.push({ code: ERR_SYSTEMD_NAME, message: `${nodeAddress(a.node)} in ${a.environment.name} would be, or have a process called, ${JSON.stringify(name)}: units and scripts carry these names, so spell them with letters, digits, ".", "_" and "-", not beginning with "." or "-"` });
      break;
    }
  }
  const taken = new Map<string, App | HostResource>();
  const of = (x: App | HostResource): string => `${nodeAddress(x.node)} in ${x.environment.name} on target ${x.on.target}`;
  // An app's units and directory share its name; a resource's directory has its name, and its backup units add -backup.
  const named = [
    ...all.map((a) => ({ x: a as App | HostResource, names: [a.name, ...a.units.slice(1).map((u) => u.name)] })),
    ...resources.map((r) => ({ x: r as App | HostResource, names: [r.name, ...(r.kind === "postgres" || r.backupDays === 0 ? [] : [`${r.name}-backup`])] })),
  ];
  for (const { x, names } of named) {
    for (const unit of names) {
      const key = `${x.on.host}|${x.on.scope}|${unit}`;
      const first = taken.get(key);
      if (first === undefined) taken.set(key, x);
      else problems.push({ code: ERR_SYSTEMD_UNIT_CLASH, message: `${of(first)} and ${of(x)} would both be unit or directory "${unit}" on host ${x.on.host}` });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The units
// ---------------------------------------------------------------------------------------------

/** A directory as a unit spells it: `%h` is the account's home. */
const unitPath = (path: string): string => path.replace(/^~/, "%h");
const unitRoot = (h: Host): string => unitPath(h.installRoot);

/** The app's directory on its host, as the units name it. */
const unitAppDir = (a: App): string => `${unitRoot(a.on)}/${a.name}`;

function header(a: App, what: string, comment = "#"): string[] {
  return [
    `${comment} @generated by ${SYSTEMD_PACKAGE} (${what}) — ${GENERATED_EDIT_NOTE}`,
    `${comment} app.${a.node.subType} ${nodeAddress(a.node)}, environment ${a.environment.name}, target ${a.on.target} (platform ${a.on.platform}), from the model and ${SETTINGS_INPUT}.`,
  ];
}

/** Whether a timer starts the app: a job with a `@schedule`, or one the settings repeat. */
const timed = (a: App): boolean => a.calendar !== undefined || a.service.repeat !== undefined;

/** The key stores' login variables that systemd hands over as files of their names (`loadCredentials`), and the others, which app.env holds. */
const handedLogins = (a: App): string[] => (a.load?.logins ?? []).map((l) => l.variable).filter((v) => a.service.credentials.some((c) => c.name === v));
const fileLogins = (a: { readonly load?: LoadPlan | undefined; readonly service: ServiceSettings }): LoadPlan["logins"] =>
  (a.load?.logins ?? []).filter((l) => !a.service.credentials.some((c) => c.name === l.variable));

/** Whether app.env has to be there: it holds a variable the host gives, or the login of a key store. */
const needsEnvFile = (a: App): boolean => a.supplied.length > 0 || fileLogins(a).length > 0;

/** The directory of a release, or the one the settings say the app is in. */
const workDir = (a: App, release: string): string => (a.service.directory === undefined ? `${unitAppDir(a)}/${release}` : unitPath(a.service.directory));

/** The key files systemd hands to the app, so that its account need not read them. A user's service manager may be too old for it, and an image's script runs as root. */
const handedOver = (a: App): { readonly store: string; readonly path: string }[] => (a.on.scope === "system" && !("image" in a.build) ? keyFiles(a.load) : []);

/** The part of a `[Service]` block every unit of the app shares: who runs it, where, and with which variables. */
function runIn(a: App, release: string, optionalReleaseEnv = false): string[] {
  const dir = unitAppDir(a);
  const work = workDir(a, release);
  const docker = "image" in a.build; // the container runs the app; the unit runs the docker command
  const { credentials, environmentFile, protections, readOnlySystem } = a.service;
  return [
    ...(a.on.scope === "user" || docker ? [] : [a.user !== undefined ? `User=${a.user}` : "DynamicUser=yes"]),
    `WorkingDirectory=${work}`,
    ...(environmentFile === undefined
      ? [`# Whoever operates the host writes ${ENV_FILE}: README.md lists every variable and where its value is kept.`, `EnvironmentFile=${needsEnvFile(a) ? "" : "-"}${dir}/${ENV_FILE}`]
      : ["# Whoever operates the host writes this file, and the app does not start without it.", `EnvironmentFile=${unitPath(environmentFile)}`]),
    ...handedOver(a).map((f) => `LoadCredential=${credentialName(f.store)}:${unitText(f.path)}`),
    ...(credentials.length === 0 ? [] : ["# Private files: systemd reads them, and hands the app alone a copy of each in $CREDENTIALS_DIRECTORY."]),
    ...credentials.map((c) => `LoadCredential=${c.name}:${unitPath(c.path)}`),
    `# What is deployed: project, version and commit. deploy.sh writes it into each release.`,
    `EnvironmentFile=${optionalReleaseEnv ? "-" : ""}${work}/${RELEASE_DIR}/${RELEASE_FILE}`,
    ...a.fixed.map((v) => `Environment=${"path" in v ? `"${v.name}=${v.path}"` : assignment(v.name, v.value)}`),
    // A user's service manager cannot set this up everywhere, so there the files' permissions decide.
    ...(a.on.scope === "user" || docker ? [] : a.mounts.filter((m) => m.readOnly).map((m) => `ReadOnlyPaths=${unitPath(m.volume.path)}`)),
    ...(protections.length === 0 ? [] : ["# What the process may not do, from the settings."]),
    ...protections,
    ...(readOnlySystem ? a.mounts.filter((m) => !m.readOnly).map((m) => `ReadWritePaths=${unitPath(m.volume.path)}`) : []),
  ];
}

/** The `[Unit]` lines that stop a unit whose volume is not there, so that it never runs on an empty directory. */
const needsVolumes = (a: App): string[] => a.mounts.map((m) => `AssertPathIsDirectory=${unitPath(m.volume.path)}`);

/** Docker's options for the app's volumes. `--mount` fails when the directory is not there; `--volume` would make an empty one. */
const mountOptions = (a: App): string[] =>
  a.mounts.map((m) => `--mount "type=bind,src=${unitPath(m.volume.path)},dst=${execText(m.at)}${m.readOnly ? ",readonly" : ""}"`);

/** The names of the variables a container takes from its unit's environment: no value is on a command line. */
const passed = (a: App): string[] => [...a.fixed.map((v) => v.name), ...a.supplied.map((v) => v.name), ...(a.load?.keys ?? []).map((k) => k.name), ...RELEASE_VARIABLES].sort(cmp);

/**
 * What stands before a unit's own command, for an app that loads its keys: the start script of the same release.
 * For an image it runs on the host, around the docker client, so the image needs nothing and never sees the store's login.
 */
const loader = (a: App, release: string): string => (a.load === undefined ? "" : `${loginFiles(a)}/bin/sh ${workDir(a, release)}/${RELEASE_DIR}/${FILE_LOAD_KEYS} `);

/** Tells the start script where systemd put the login it handed over. systemd fills in the directory when it starts the unit. */
const loginFiles = (a: App): string => {
  const names = handedLogins(a);
  return names.length === 0 ? "" : `/usr/bin/env ${names.map((n) => `${n}_FILE=\${CREDENTIALS_DIRECTORY}/${n}`).join(" ")} `;
};

/** The `Exec*=` lines that run `command` (the image's own when absent) in a release. */
function exec(a: App, release: string, container: string, command: string | undefined, environment: readonly string[] = passed(a).map((n) => `--env ${n}`)): string[] {
  if (!("image" in a.build)) return [`ExecStart=${loader(a, release)}/bin/sh -c ${execWord(command!)}`];
  // systemd fills in RELEASE_IMAGE, the image by its digest, so a tag moved later changes no release.
  const run = ["/usr/bin/env docker run --rm --network host --log-driver none", `--name ${container}`, ...mountOptions(a), ...environment];
  const start = command === undefined ? "${RELEASE_IMAGE}" : `--entrypoint /bin/sh \${RELEASE_IMAGE} -c ${execWord(command)}`;
  return [`ExecStartPre=-/usr/bin/env docker rm --force ${container}`, `ExecStart=${loader(a, release)}${run.join(" ")} ${start}`,
    // The unit runs the docker client: one that is cut off leaves its container running.
    `ExecStopPost=-/usr/bin/env docker rm --force ${container}`];
}

function description(a: App, what = ""): string {
  return `Description=${unitText(`${nodeAddress(a.node)}${what} (${a.environment.name})`)}`;
}

/** What systemd does when the process ends, or undefined when it does nothing: a oneshot that it restarted after success would never complete. */
function restartOf(job: boolean, p: Process): string | undefined {
  const restart = RESTARTS[p.restart ?? (job ? RESTART_NEVER : RESTART_ALWAYS)]!;
  return restart === "no" || (job && restart === "always") ? undefined : restart;
}

function serviceUnit(a: App, unit: string, p: Process, optionalReleaseEnv = false): string {
  const job = a.node.subType === APP_SUBTYPE_JOB;
  const restart = restartOf(job, p);
  const { restartSeconds, restartLimit, startAfter, memory } = a.service;
  const network = a.on.scope === "system" ? ["Wants=network-online.target", "After=network-online.target"] : [];
  const lines = [
    ...header(a, `${unit}.service`),
    "",
    "[Unit]",
    description(a, a.units[0]!.name === unit ? "" : `, process ${p.name}`),
    ...network,
    ...(startAfter.length === 0 ? [] : [`After=${startAfter.join(" ")}`]),
    ...needsVolumes(a),
    ...(restart === undefined || restartLimit === undefined
      ? []
      : [`# After ${restartLimit.count} starts in ${restartLimit.seconds} seconds systemd gives up, until the next start by hand or deployment.`, `StartLimitIntervalSec=${restartLimit.seconds}`, `StartLimitBurst=${restartLimit.count}`]),
    "",
    "[Service]",
    `Type=${job ? "oneshot" : "exec"}`,
    ...runIn(a, "current", optionalReleaseEnv),
    ...exec(a, "current", unit, p.command),
    ...memory,
    ...(restart === undefined ? [] : [
          `Restart=${restart}`,
          // systemd gives up after five starts in ten seconds, and a key store may come up later than this.
          ...(restartSeconds !== undefined
            ? [`RestartSec=${restartSeconds}`]
            : a.load === undefined
              ? [`RestartSec=${DEFAULT_RESTART_SECONDS}`]
              : ["# Slow enough that systemd keeps trying while the key store is not there yet.", `RestartSec=${DEFAULT_RESTART_LOADING_SECONDS}`]),
        ]),
    // systemd reads 0 as no limit.
    ...(p.drainSeconds !== undefined ? [`TimeoutStopSec=${p.drainSeconds === 0 ? "1ms" : p.drainSeconds}`] : []),
    ...(job ? [] : ["", "[Install]", `WantedBy=${a.on.scope === "system" ? "multi-user.target" : "default.target"}`]),
  ];
  return `${lines.join("\n")}\n`;
}

function timerUnit(a: App): string {
  const { repeat, catchUp } = a.service;
  const lines = [
    ...header(a, `${a.name}.timer`),
    "",
    "[Unit]",
    description(a, ", schedule"),
    "",
    "[Timer]",
    ...(repeat !== undefined
      ? [
          "# The first run is so long after the timer starts, at a boot; each next one so long after the start of the last.",
          `OnActiveSec=${repeat.firstAfter}`,
          `OnUnitActiveSec=${repeat.every}`,
          "# systemd's default may start it up to a minute late.",
        ]
      : [
          `# @schedule ${JSON.stringify(stringAttr(a.node, APP_ATTR_SCHEDULE))}, in ${a.timeZone!}.${a.calendar!.length > 1 ? " Cron runs when either day field matches, and so do two OnCalendar lines." : ""}`,
          ...a.calendar!.map((c) => `OnCalendar=${c}`),
          ...(catchUp ? ["# A run missed while the host was off is made up when it is on again: once, however many were missed.", "Persistent=true"] : []),
          "# On the minute, as cron is: systemd's default may start it up to a minute late.",
        ]),
    "AccuracySec=1s",
    "",
    "[Install]",
    "WantedBy=timers.target",
  ];
  return `${lines.join("\n")}\n`;
}

/** A unit deploy.sh starts for one release, whose commit is its instance. `owner`: it also has what only the migration reads. */
function onceUnit(a: App, unit: string, why: readonly string[], what: string, command: string, owner: boolean, output: readonly string[] = []): string {
  const image = "image" in a.build;
  const lines = [
    ...header(a, `${unit}@.service`),
    ...why,
    "",
    "[Unit]",
    description(a, what),
    ...(a.on.scope === "system" ? ["Wants=network-online.target", "After=network-online.target"] : []),
    ...(a.service.startAfter.length === 0 ? [] : [`After=${a.service.startAfter.join(" ")}`]),
    ...needsVolumes(a),
    "",
    "[Service]",
    "Type=oneshot",
    ...runIn(a, "releases/%i"),
    ...(!owner
      ? []
      : image
        ? [`# Docker reads ${MIGRATE_ENV_FILE}, what only the migration reads (NAME=value, taken literally), after the names this release passes on, so it wins.`]
        : ["# Optional: what only the migration reads, such as the password of the login that owns the schema.", `EnvironmentFile=-${unitAppDir(a)}/${MIGRATE_ENV_FILE}`]),
    ...output,
    ...exec(a, "releases/%i", `${unit}-%i`, command, owner
      ? [`--env-file ${unitAppDir(a)}/releases/%i/${RELEASE_DIR}/${MIGRATE_NAMES_FILE}`, `--env-file ${unitAppDir(a)}/${MIGRATE_ENV_FILE}`]
      : undefined),
  ];
  return `${lines.join("\n")}\n`;
}

function migrateUnit(a: App): string {
  return onceUnit(a, `${a.name}-migrate`, ["# deploy.sh starts it with the new release's commit as its instance, before that release is current."], ", migration", a.migrate!, true);
}

/** One of the app's own scripts: it runs as the app does, with the same variables and keys. */
function stepUnit(a: App, s: Step): string {
  return onceUnit(a, stepUnitName(a.name, s), [`# deploy.sh starts it with the new release's commit as its instance, ${s.when} the migration.`], `, ${s.script} ${s.when} the migration`, `exec ./${s.script}`, false);
}

/** Lists the changes the database has, or the ones a release knows, into the release. */
function listUnit(a: App, which: typeof APPLIED | typeof KNOWN, command: string): string {
  const unit = listUnitName(a.name, which);
  const text = onceUnit(
    a,
    unit,
    [`# Lists the changes ${which === APPLIED ? "the database has" : "this release knows"}. deploy.sh${which === APPLIED ? " and rollback.sh start" : " starts"} it, to see whether an older release knows the database.`],
    `, ${which} migrations`,
    command,
    true,
    [`StandardOutput=file:${unitAppDir(a)}/releases/%i/${RELEASE_DIR}/migrations.${which}`, "StandardError=journal", `TimeoutStartSec=${LIST_MIGRATIONS_SECONDS}`],
  );
  // What docker itself prints is no name of a change.
  return text.replaceAll(/=-\/usr\/bin\/env (docker rm --force \S+)$/gm, '=-/bin/sh -c "$1 >/dev/null"');
}

function migrateStepsFile(a: App): string {
  return `${[...header(a, MIGRATE_STEPS_FILE), "# The app's own scripts around the migration, in order: when, the unit, the script.", ...stepsFile(a.name, a.steps)].join("\n")}\n`;
}

function migrateNames(a: App): string {
  return `${[...header(a, MIGRATE_NAMES_FILE), "# The variables the migration's container takes from its unit's environment, one name a line.", ...passed(a)].join("\n")}\n`;
}

interface HealthCheck {
  readonly unit: string;
  readonly seconds: number;
  /** What has to answer 2xx; undefined when command-checked or steady-state. */
  readonly url?: string;
  /** Command and arguments that must exit 0. */
  readonly command?: readonly string[];
}

/** How long a process with no check has to stay up. */
const steadyOf = (a: { readonly load?: LoadPlan }): number => (a.load !== undefined ? STEADY_LOADING_SECONDS : STEADY_SECONDS);

/** One check per service. A job has none: it is not running when it is deployed. */
function healthChecks(a: App): HealthCheck[] {
  if (a.node.subType === APP_SUBTYPE_JOB) return [];
  return a.units.map(({ name, process: p }) => {
    const seconds = p.healthTimeoutSeconds ?? DEFAULT_HEALTH_TIMEOUT_SECONDS;
    if (p.port !== undefined && p.healthPath !== undefined) {
      return { unit: `${name}.service`, seconds, url: `http://127.0.0.1:${p.port}${p.healthPath.startsWith("/") ? "" : "/"}${encodeURI(p.healthPath)}` };
    }
    if (p.healthCommand !== undefined && p.healthCommand.length > 0) {
      return { unit: `${name}.service`, seconds, command: p.healthCommand };
    }
    return { unit: `${name}.service`, seconds: Math.max(seconds, 2 * steadyOf(a)) };
  });
}

function healthFile(a: App): string {
  const rows = healthChecks(a).map((h) => `${h.unit} ${h.seconds} ${h.url ?? (h.command !== undefined ? `cmd ${h.command.map(shell).join(" ")}` : "-")}`);
  return `${[...header(a, "health"), "# <unit> <seconds it may take> <URL that answers 2xx, `cmd <quoted argv>`, or - for a process that only has to stay up>", ...rows].join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------
// deploy.sh, control.sh, host.sh, README.md and unexpressed.md
// ---------------------------------------------------------------------------------------------

function deploySh(a: App, send: SnapshotStep | undefined, project: string): string {
  const image = "image" in a.build ? a.build : undefined;
  const owner = ownerOf(a.node.parent!);
  const body = send === undefined ? DEPLOY_SH : sending(a, send, project);
  const deployBody =
    a.migrate !== undefined
      ? body
      : swap(
          body,
          'say "commit $commit is the running release: migrating and restarting it, nothing to build or copy"',
          'say "commit $commit is the running release: restarting it, nothing to build or copy"',
        );
  return [
    "#!/usr/bin/env bash",
    ...header(a, "deploy.sh"),
    "# Deploys a commit of this repository: bash deploy.sh [<commit, tag or branch>], HEAD by default.",
    a.migrate !== undefined
      ? "# It builds, copies to a new release directory, migrates, swaps the `current` symlink, checks the new release's"
      : "# It builds, copies to a new release directory, swaps the `current` symlink, checks the new release's",
    "# health and rolls back when the check fails. README.md describes each step.",
    ...(send === undefined ? [] : [`# Last, it ${send.summary}.`]),
    `NAME=${a.name}`,
    `HOST=${a.on.host}`,
    `SCOPE=${a.on.scope}`,
    `PROJECT=${shell(a.node.parent!.resolutionKey())}`,
    `APP=${shell(nodeAddress(a.node))}`,
    `ENVIRONMENT=${shell(a.environment.name)}`,
    `STAMP=${stampFrom(a.dir)}`,
    `CHECKS=(${a.checks.trim()})`,
    `DEPLOYMENT=${shell(nodeAddress(a.deployment))}`,
    `IDENTITY=(--system "$PROJECT" --app "$APP" --deployment "$DEPLOYMENT"${owner === undefined ? "" : ` --owner ${shell(owner.name)}`})`,
    // Both kinds of build are assigned, so the body reads no unset variable; only one is non-empty.
    "# shellcheck disable=SC2034 # an app has a build command or an image, and the other is empty",
    `BUILD_COMMAND=${shell("command" in a.build ? a.build.command : "")}`,
    ...(a.buildEnv.length > 0 ? [`BUILD_ENV=(${a.buildEnv.map((v) => shell(`${v.name}=${v.value}`)).join(" ")})`] : []),
    `IMAGE=${shell(image?.image ?? "")} IMAGE_TAG=${shell(image?.tag ?? "")}`,
  ].join("\n") + `\n${applyBuildEnv(a, deployBody)}`;
}

function applyBuildEnv(a: App, body: string): string {
  if (a.buildEnv.length === 0) return body;
  return body.replace(
    '(cd "$tree" && bash -c "$BUILD_COMMAND")',
    '(cd "$tree" && env "${BUILD_ENV[@]}" bash -c "$BUILD_COMMAND")',
  );
}

/** deploy.sh's body with the sending step: defined before `main`, called as its last statement. */
function sending(a: App, send: SnapshotStep, project: string): string {
  const calls = send.calls({
    root: `"$here"/${shell(posix.join(posix.relative(a.dir, "."), project))}`,
    deployed: [a.node],
    environment: a.environment,
    commit: '"$commit"',
    version: '"$version"',
    refusal: '"$why_not"',
  });
  const last = [
    "",
    "  # The snapshot is written from the checkout, so only a checkout that is the deployed commit says what was deployed.",
    '  local why_not=""',
    '  if [ "$(git -C "$repo" rev-parse HEAD)" != "$commit" ] || [ -n "$(git -C "$repo" status --porcelain)" ]; then',
    '    why_not="the checkout is not commit $commit without changes, so its metadata may not be what was deployed"',
    "  fi",
    ...calls.map((c) => `  ${c}`),
  ];
  return DEPLOY_SH.replace(DEPLOY_MAIN, () => `${send.definition.join("\n")}\n\n${DEPLOY_MAIN}`).replace(DEPLOY_LAST, () => `${DEPLOY_LAST}${last.join("\n")}\n`);
}

const ROLLBACK_USAGE = "bash rollback.sh [<version, commit or tag> | --list]";

/** One line per process: what control.sh on this release acts on. */
function processesFile(a: App): string {
  const kind = a.node.subType !== APP_SUBTYPE_JOB ? "service" : timed(a) ? "timer" : "job";
  const rows = a.units.map((u) => `${kind} ${u.name} ${u.process.drainSeconds ?? "-"} ${processName(a, u.process)}`);
  return `${[...header(a, PROCESSES_FILE), "# <service, timer or job> <unit, without its ending> <seconds it is given to finish, or -> <process>", ...rows].join("\n")}\n`;
}

/** The unit that starts a process, now and at a boot: a job's is its timer, and one with no schedule has none. */
const starterUnit = (a: App, unit: string): string | undefined => (a.node.subType !== APP_SUBTYPE_JOB ? `${unit}.service` : timed(a) ? `${unit}.timer` : undefined);

/** The units a pause holds, for a release with a process marked `@pausable`. */
function pausableFile(a: App): string {
  const units = a.units.flatMap((u) => (u.process.pausable === true ? (starterUnit(a, u.name) ?? []) : []));
  return `${[...header(a, PAUSABLE_FILE), units.length > 0 ? "# The units control.sh pause holds until control.sh resume, one a line." : "# This job has no schedule, so there is nothing for control.sh pause to hold.", ...units].join("\n")}\n`;
}

/** What a pause of this app does, for its README. */
function pauseText(a: App, dir: string): string {
  if (a.node.subType === APP_SUBTYPE_JOB && !timed(a)) return "The job is marked `@pausable` and has no schedule, so `pause` has nothing to hold and exits 2.";
  const kept = `The pause is the file \`${dir}/${PAUSED_FILE}\` on the host, so a deploy, a rollback and a reboot all keep it. \`start\` and \`restart\` leave what is held alone, and \`status\` shows it as \`paused\` and still exits 0.`;
  if (timed(a)) {
    const missed = a.service.catchUp
      ? "and a run missed during the pause is made up at once"
      : a.service.repeat !== undefined
        ? "and the next run is counted from the last one"
        : "a run missed during the pause is not made up, and `resume` prints the command that runs it once";
    return `\`pause\` switches the schedule off and leaves a run in hand to finish. ${kept} \`resume\` switches it on again${a.service.catchUp || a.service.repeat !== undefined ? ", " : "; "}${missed}.`;
  }
  const held = a.units.filter((u) => u.process.pausable === true).map((u) => `\`${processName(a, u.process)}\``);
  const rest = a.units.filter((u) => u.process.pausable !== true).map((u) => `\`${processName(a, u.process)}\``);
  return `\`pause\` stops ${held.join(", ")} as \`stop\` does${rest.length > 0 ? ` and leaves ${rest.join(", ")} running` : ""}. ${kept} No health check asks a held process. \`resume\` starts it on the release that is current then, and exits 1 when it is not healthy. A queue is left alone: messages wait in it until its reader is back.`;
}

const pausable = (a: App): boolean => a.units.some((u) => u.process.pausable === true);

/** What control.sh calls a process: its name, or the app's when the image declares none. */
const processName = (a: App, p: Process): string => (p.name === "" ? kebab(a.node.name) : p.name);

function controlSh(a: App): string {
  return [
    "#!/usr/bin/env bash",
    ...header(a, FILE_CONTROL),
    "# Runs what deploy.sh deployed: start, stop, restart, pause, resume, status, logs. `status` and `logs` only read.",
    "# Exit 0: running and healthy, or the word worked. 1: not. 2: wrong use, or this host cannot do it.",
    "set -euo pipefail",
    `NAME=${shell(a.name)}`,
    `TARGET=${shell(a.on.target)}`,
    `HOST=${shell(a.on.host)}`,
    `SCOPE=${a.on.scope}`,
    "",
    `usage() { printf '%s\\n' ${shell(controlUsage("bash control.sh ", "process"))} ${shell(`processes: ${a.units.map((u) => processName(a, u.process)).join(", ")}`)} >&2; exit 2; }`,
    ...CONTROL_ARGS_SH,
  ].join("\n") + `\n${CONTROL_SH}`;
}

function rollbackSh(a: App): string {
  return [
    "#!/usr/bin/env bash",
    ...header(a, FILE_ROLLBACK),
    "# Goes back to an earlier release that is still on the host: its units and its directory are current again, and its",
    a.migrate !== undefined
      ? "# health is checked. Nothing is built, copied or migrated, and the database stays as it is."
      : "# health is checked. Nothing is built or copied.",
    "#",
    `#   ${ROLLBACK_USAGE}`,
    "#",
    "# With no argument: the newest release that passed its health checks, does not run now and that no rollback has left.",
    "# deploy.sh goes back by itself when a new release is not healthy.",
    "# Exit 0: the older release runs and is healthy, or --list printed. 1: not. 2: wrong use.",
    "set -euo pipefail",
    `NAME=${shell(a.name)}`,
    `HOST=${shell(a.on.host)}`,
    `SCOPE=${a.on.scope}`,
    "",
    `usage() { printf '%s: %s\\n' "$NAME" ${shell(`usage: ${ROLLBACK_USAGE}`)} >&2; exit 2; }`,
    "mode=back",
    'case "${1:-}" in',
    '  --list) mode="list"; shift; [ $# -eq 0 ] || usage ;;',
    "  -*) usage ;;",
    "esac",
    "[ $# -le 1 ] || usage",
    'wanted="${1:-}"',
  ].join("\n") + `\n${ROLLBACK_SH}`;
}

function hostSh(a: App): string {
  const checks = healthChecks(a);
  const hasCmd = checks.some((h) => h.command !== undefined);
  const isImage = "image" in a.build;
  const tools = [
    "flock",
    "tar",
    ...(a.load !== undefined ? ["awk"] : []),
    ...(checks.some((h) => h.url !== undefined) || (a.load?.logins.length ?? 0) > 0 ? ["curl"] : []),
    ...(hasCmd ? ["timeout"] : []),
    ...(isImage ? ["docker"] : []),
  ].sort(cmp);
  return [
    "#!/usr/bin/env bash",
    ...header(a, "host.sh"),
    "# The host's half of deploy.sh, rollback.sh and control.sh, which hand it to bash over ssh. Nothing else runs it.",
    `NAME=${a.name}`,
    `SCOPE=${a.on.scope}`,
    ...(a.on.installRoot.startsWith("~") ? ["# shellcheck disable=SC2088 # the body expands it, to the home of whoever runs it there"] : []),
    `INSTALL_ROOT=${shell(a.on.installRoot)}`,
    `RUN_AS=${a.user ?? "''"}`,
    `IS_IMAGE=${isImage ? "1" : "''"}`,
    ...(a.migrate !== undefined ? [`NEEDS_MIGRATE_ENV=${isImage ? "1" : "''"}`] : []),
    `KEEP=${a.keep}`,
    `TOOLS=(${tools.join(" ")})`,
    `REQUIRED=(${a.supplied.map((v) => v.name).join(" ")})`,
    ...(a.migrate !== undefined
      ? [
          "# The databases backed up before each migration, by the directories their provision.sh made beside this app's.",
          `BACKUPS=(${a.backups.map((r) => r.name).join(" ")})`,
          `ROLLBACK_NOTE=${shell(ROLLBACK_NOTE)}`,
        ]
      : []),
  ].join("\n") + `\n${stepsOnHost(a.steps, serviceOnHost(a, withoutMigrate(a, loadedOnHost(a, healthInHome(a, HOST_SH)))))}`;
}

/** host.sh's body for an app with no migrate command: omits every migration step, check and note. */
function withoutMigrate(a: App, body: string): string {
  if (a.migrate !== undefined) return body;
  const checkMigrate = [
    '  for name in "${BACKUPS[@]}"; do',
    `    [ -f "\${dir%/*}/$name/${BACKUP_SCRIPT}" ] || stop "\${dir%/*}/$name/${BACKUP_SCRIPT} does not exist: run the provision.sh of database $name first"`,
    "  done",
    `  [ -z "$NEEDS_MIGRATE_ENV" ] || [ -f "$dir/${MIGRATE_ENV_FILE}" ] ||`,
    `    stop "$dir/${MIGRATE_ENV_FILE} does not exist. On the host, make the directory (install -d $dir), then write that file as README.md says, even empty"`,
    `  for file in "$dir/${ENV_FILE}" "$dir/${MIGRATE_ENV_FILE}"; do`,
    '    [ -f "$file" ] || continue',
    '    mode="$(stat -c %a "$file")"',
    '    case "$mode" in *0) ;; *) stop "$file has mode $mode, so any account can read it: chmod 600 it" ;; esac',
    "  done",
  ].join("\n");
  const checkEnvOnly = [
    `  file="$dir/${ENV_FILE}"`,
    '  if [ -f "$file" ]; then',
    '    mode="$(stat -c %a "$file")"',
    '    case "$mode" in *0) ;; *) stop "$file has mode $mode, so any account can read it: chmod 600 it" ;; esac',
    "  fi",
  ].join("\n");
  const migrateBlock = [
    `  if [ -e "$releases/$sha/${RELEASE_DIR}/units/$migration" ]; then`,
    '    for name in "${BACKUPS[@]}"; do',
    '      say "backing up database $name before the migration"',
    `      bash "\${dir%/*}/$name/${BACKUP_SCRIPT}" "before-$sha" || stop "the backup of $name failed, so nothing was migrated. The running release (\${previous:-none}) was not touched."`,
    "    done",
    '    say "migrating. $ROLLBACK_NOTE"',
    '    mkdir -p "$units"',
    `    install -m 644 "$releases/$sha/${RELEASE_DIR}/units/$migration" "$units/"`,
    "    systemctl daemon-reload",
    '    if ! systemctl start "$NAME-migrate@$sha.service"; then',
    '      journal --lines=20 --unit "$NAME-migrate@$sha.service" >&2 || true',
    '      systemctl reset-failed "$NAME-migrate@$sha.service" 2>/dev/null || true',
    '      stop "the migration failed. The running release (${previous:-none}) was not touched; the schema is as the failed migration left it."',
    "    fi",
    "  else",
    '    say "no migration command is set, so none ran. $ROLLBACK_NOTE"',
    "  fi",
    "",
    "",
  ].join("\n");
  return [
    ...(a.load === undefined ? [["  local tool name file mode\n", "  local tool file mode\n"] as const] : []),
    [checkMigrate, checkEnvOnly],
    ["# started by its timer, or by the migration step", "# started by its timer"],
    [`older_note() { printf 'If a migration changed a table so that %s cannot use it, README.md says what to do: ${ROLLBACK_SECTION}.' "$(title "$1")"; } # <release>\n\n`, ""],
    ["# Starts a release that is still here, without building, copying or migrating anything.", "# Starts a release that is still here, without building or copying anything."],
    [', which builds it again and runs its migration command."', ', which builds it again."'],
    ["# Named by hand after a stop and a restored database, the current one is only started again.", "# Named by hand, the current one is only started again."],
    ['stop "release $(title "$goal") was started again and is not healthy. $(older_note "$goal")"', 'stop "release $(title "$goal") was started again and is not healthy."'],
    ['say "going back to $(title "$goal"). $ROLLBACK_NOTE"', 'say "going back to $(title "$goal")"'],
    ['stop "THE ROLLBACK FAILED: release $(title "$goal") is installed and is not healthy. $(older_note "$goal")$before"', 'stop "THE ROLLBACK FAILED: release $(title "$goal") is installed and is not healthy.$before"'],
    ['say "rolled back: release $(title "$goal") is running $(runs "$goal") $(older_note "$goal")"', 'say "rolled back: release $(title "$goal") is running $(runs "$goal")"'],
    ['local sha="$1" staging="$2" previous goal next migration="$NAME-migrate@.service" unit name', 'local sha="$1" staging="$2" previous goal next unit name'],
    [migrateBlock, ""],
    ['say "release $sha failed: rolling back to $goal. $ROLLBACK_NOTE" >&2', 'say "release $sha failed: rolling back to $goal" >&2'],
    [' The failed release is kept in $releases/$sha. $(older_note "$goal")"', ' The failed release is kept in $releases/$sha."'],
    ['stop "THE ROLLBACK FAILED TOO: release $goal is installed and is not healthy. $(older_note "$goal")"', 'stop "THE ROLLBACK FAILED TOO: release $goal is installed and is not healthy."'],
  ].reduce((text, [from, to]) => swap(text, from!, to!), body);
}

/** `text` with `from` replaced. */
function swap(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`host.sh has no ${JSON.stringify(from)}`);
  return text.replace(from, () => to);
}

const HEALTH_LINES = "User=* | DynamicUser=* | WorkingDirectory=* | EnvironmentFile=*";

/** host.sh's body for what the settings add to the units: the private files systemd hands over are looked at before anything changes, and a job's next run is shown as its timer counts it. */
function serviceOnHost(a: App, body: string): string {
  const { credentials, repeat, catchUp } = a.service;
  let text = body;
  if (credentials.length > 0) {
    const paths = credentials.map((c) => (c.path.startsWith("~") ? `"$HOME"${shell(c.path.slice(1))}` : shell(c.path)));
    text = swap(
      text,
      "  local name absent=()\n",
      [
        "  local name absent=()",
        "  local private",
        `  local -a privates=(${paths.join(" ")})`,
        '  for private in "${privates[@]}"; do',
        '    [ -f "$private" ] || { say "$private does not exist, or $(id -un) cannot see it, and systemd hands it to the app: README.md names it" >&2; return 1; }',
        '    case "$(stat -L -c %a "$private")" in *00) ;; *) say "others than its owner can read $private: chmod 600 it" >&2; return 1 ;; esac',
        "  done",
        "",
      ].join("\n"),
    );
    if (!("image" in a.build) && a.load === undefined) text = swap(text, `${HEALTH_LINES})`, `${HEALTH_LINES} | LoadCredential=*)`);
  }
  if (repeat !== undefined) {
    // The property for a timer that counts from its last run is a time since the boot; the list has the date.
    text = swap(text, '$(when "$(prop "$base.timer" NextElapseUSecRealtime)")', '$(when "$(TZ=UTC systemctl list-timers --all --full --no-legend --no-pager "$base.timer")")');
  }
  if (repeat !== undefined || catchUp) {
    text = swap(text, "A run missed during the pause is not made up. To run", catchUp ? "A run missed during the pause is made up now. To run" : "The next run is counted from the last one. To run");
  }
  return text;
}

/** host.sh's body for an app that loads its keys: what the start script needs is looked at before anything changes, and a health command gets the keys too. */
function loadedOnHost(a: App, body: string): string {
  const { load } = a;
  if (load === undefined) return body;
  const names = load.keys.map((k) => k.name).join(" ");
  const env = `$dir/${ENV_FILE}`;
  const files = keyFiles(load);
  const logins = fileLogins(a);
  const handed = handedLogins(a);
  // With the variables, so that a rollback looks at them too before it changes anything.
  const refused = (when: string, message: string): string => `${when} || { say "${message}" >&2; return 1; }`;
  const opens = [
    ...(logins.length === 0
      ? []
      : [
          refused(`  [ -f "${env}" ]`, `${env} does not exist. On the host, make the directory (install -d $dir), then write that file, mode 600, with the key store's login README.md names`),
          // shellcheck takes a loop over one word for a mistake.
          ...(logins.length === 1 ? [`  local -a logins=(${logins[0]!.variable})`] : []),
          `  for name in ${logins.length === 1 ? '"${logins[@]}"' : logins.map((l) => l.variable).join(" ")}; do grep -Eq "^\${name}(_FILE)?=" "${env}" || absent+=("$name"); done`,
          refused('  [ "${#absent[@]}" -eq 0 ]', `${env} does not set \${absent[*]}, which the app opens its key store with`),
        ]),
    ...(files.length === 0
      ? []
      : [
          "  local file mode",
          `  local -a files=(${files.map((f) => shell(f.path)).join(" ")})`,
          '  for file in "${files[@]}"; do',
          refused('    [ -f "$file" ]', "$file does not exist, or $(id -un) cannot see it, and the app reads its keys from it: README.md names them"),
          '    mode="$(stat -L -c %a "$file")"',
          '    case "$mode" in *00) ;; *) say "$file has mode $mode, so others than its owner can read it: chmod 600 it" >&2; return 1 ;; esac',
          "  done",
        ]),
  ];
  const checks = [
    `  local -a loaded=(${names})`,
    '  for name in "${loaded[@]}"; do',
    `    ! grep -qs "^$name=" "${env}" || say "note: ${env} still sets $name, which the app now gets from its key store. Take it out when no release kept here reads it there" >&2`,
    // The start script comes after the unit's files, so what the migration's own file says would be lost without a word.
    ...("image" in a.build || a.migrate === undefined
      ? []
      : [`    ! grep -qs "^$name=" "$dir/${MIGRATE_ENV_FILE}" || stop "$dir/${MIGRATE_ENV_FILE} sets $name, which the start script takes from the key store: give the migration's own value another name"`]),
    "  done",
  ].join("\n");
  const checked = [
    ["  local name absent=()\n", ["  local name absent=()", ...opens, ""].join("\n")],
    ['  for name in "${BACKUPS[@]}"; do\n', `${checks}\n  for name in "\${BACKUPS[@]}"; do\n`],
    [`stays up ${STEADY_SECONDS} seconds.`, `stays up ${STEADY_LOADING_SECONDS} seconds.`],
    [`[ "$steady" -lt ${STEADY_SECONDS} ]`, `[ "$steady" -lt ${STEADY_LOADING_SECONDS} ]`],
  ].reduce((text, [from, to]) => swap(text, from!, to!), body);
  if ("image" in a.build || !healthChecks(a).some((h) => h.command !== undefined)) return checked;
  // The unit's keys are not in its file, so the health command gets them as the unit did. A wait loads the keys once
  // in a transient unit and asks the health command through it, keeping each check to 5 seconds.
  const envHome = a.fixed.some((v) => "path" in v && v.path.startsWith("%h")) ? 'line="${line/=%h/=$HOME}"; ' : "";
  const singleSet =
    handed.length === 0
      ? `set -- /bin/sh "$dir/current/${RELEASE_DIR}/${FILE_LOAD_KEYS}" timeout -k 1 5 "$@"`
      : `# shellcheck disable=SC2016 # the shell in the unit fills it in
  set -- /bin/sh -c 'exec /usr/bin/env ${handed.map((n) => `${n}_FILE="$CREDENTIALS_DIRECTORY/${n}"`).join(" ")} /bin/sh "$@"' sh "$dir/current/${RELEASE_DIR}/${FILE_LOAD_KEYS}" timeout -k 1 5 "$@"`;
  const loopScript = `'printf "ready\\n"; while IFS= read -r _; do timeout -k 1 5 "$@" </dev/null >/dev/null 2>&1; printf "%d\\n" "$?"; done'`;
  const waitSet =
    handed.length === 0
      ? `# shellcheck disable=SC2016 # the inner shell runs the loop with the loaded keys in its environment
  set -- /bin/sh "$dir/current/${RELEASE_DIR}/${FILE_LOAD_KEYS}" /bin/sh -c ${loopScript} sh "$@"`
      : `# shellcheck disable=SC2016 # the shells in the unit fill these in
  set -- /bin/sh -c 'exec /usr/bin/env ${handed.map((n) => `${n}_FILE="$CREDENTIALS_DIRECTORY/${n}"`).join(" ")} /bin/sh "$@"' sh "$dir/current/${RELEASE_DIR}/${FILE_LOAD_KEYS}" /bin/sh -c ${loopScript} sh "$@"`;
  const waitHealth = [
    "# Waits until a service passes its health command: loads the keys once in a transient unit and asks the",
    "# command through it until it passes or the deadline runs out. Each check still has 5 seconds.",
    "wait_health_cmd() { # <unit> <seconds> <shell-quoted command and arguments>",
    '  local unit="$1" seconds="$2" deadline=$((SECONDS + $2)) line properties=() pid="" status="" ready="" left in_fd="" out_fd="" health_pid=""',
    '  eval "set -- $3"',
    "  while IFS= read -r line; do",
    '    case "$line" in',
    `      Environment=*) ${envHome}properties+=("--property=\${line//%%/%}") ;;`,
    `      ${HEALTH_LINES} | LoadCredential=*) properties+=("--property=\${line//%h/$HOME}") ;;`,
    "    esac",
    '  done < "$units/$unit"',
    `  ${waitSet}`,
    "  while :; do",
    '    pid="$(systemctl show --property=MainPID --value "$unit")"',
    '    if systemctl is-active --quiet "$unit" && [ "$pid" != 0 ]; then',
    '      if [ -z "$ready" ]; then',
    "        left=$((deadline - SECONDS))",
    '        [ "$left" -ge 15 ] || left=15',
    "        coproc MO_HEALTH {",
    '          systemd_run --quiet --wait --collect --pipe --property=RuntimeMaxSec="$((left + 20))" --property=TimeoutStopSec=1 \\',
    '            "${properties[@]}" -- "${@//\\$/\\$\\$}" 2>/dev/null',
    "        }",
    '        health_pid="${MO_HEALTH_PID:-}" in_fd="${MO_HEALTH[1]:-}" out_fd="${MO_HEALTH[0]:-}"',
    '        if [ -n "$out_fd" ] && IFS= read -r -t "$left" line <&"$out_fd" && [ "$line" = ready ]; then',
    "          ready=1",
    "        else",
    '          [ -z "$in_fd" ] || exec {in_fd}>&-',
    '          [ -z "$out_fd" ] || exec {out_fd}<&-',
    '          [ -z "$health_pid" ] || { kill "$health_pid" 2>/dev/null || true; wait "$health_pid" 2>/dev/null || true; }',
    '          in_fd="" out_fd="" health_pid=""',
    "        fi",
    "      fi",
    '      if [ -n "$ready" ]; then',
    "        trap '' PIPE",
    "        if printf '\\n' 2>/dev/null 1>&\"$in_fd\" && IFS= read -r -t 10 status <&\"$out_fd\"; then",
    "          trap - PIPE",
    '          if [ "$status" = 0 ] && [ "$(systemctl show --property=MainPID --value "$unit")" = "$pid" ]; then',
    "            exec {in_fd}>&- {out_fd}<&-",
    '            wait "$health_pid" 2>/dev/null || true',
    "            return 0",
    "          fi",
    "        else",
    "          trap - PIPE",
    '          ready=""',
    "          exec {in_fd}>&- {out_fd}<&-",
    '          kill "$health_pid" 2>/dev/null || true',
    '          wait "$health_pid" 2>/dev/null || true',
    '          in_fd="" out_fd="" health_pid=""',
    "        fi",
    "      fi",
    "    fi",
    '    if [ "$SECONDS" -ge "$deadline" ]; then',
    '      if [ -n "$in_fd" ]; then exec {in_fd}>&- {out_fd}<&-; fi',
    '      if [ -n "$health_pid" ]; then wait "$health_pid" 2>/dev/null || true; fi',
    '      say "$unit was not healthy within $seconds seconds (health command failed)" >&2',
    "      return 1",
    "    fi",
    "    sleep 1",
    "  done",
    "}",
  ].join("\n");
  return [
    [`${HEALTH_LINES})`, `${HEALTH_LINES} | LoadCredential=*)`],
    [`set -- /bin/sh -c 'exec "$@"' sh "$@"`, singleSet],
    ["--property=RuntimeMaxSec=5 ", "--property=RuntimeMaxSec=20 "],
    [
      "wait_for() { # <unit> <seconds> <url, cmd ..., or ->\n",
      `${waitHealth}\n\nwait_for() { # <unit> <seconds> <url, cmd ..., or ->\n  case "$3" in "cmd "*) wait_health_cmd "$1" "$2" "\${3#cmd }"; return ;; esac\n`,
    ],
  ].reduce((text, [from, to]) => swap(text, from!, to!), checked);
}

/** host.sh's body: a health command gets the unit's variables, and one that is a directory under the account's home is spelled `%h` there. */
function healthInHome(a: App, body: string): string {
  if (!a.fixed.some((v) => "path" in v && v.path.startsWith("%h")) || !healthChecks(a).some((h) => h.command !== undefined)) return body;
  // A value of the settings' has its own % doubled, so `=%h` is only ever the home.
  return body.replace('      Environment=*) properties', () => '      Environment=*) line="${line/=%h/=$HOME}"; properties');
}

function storeText(s: ResolvedStore | undefined, missing: string): string {
  if (s === undefined) return `no store: the settings name none (${missing})`;
  const { product, ...rest } = s.store;
  return `store ${s.name} (${[product, ...Object.entries(rest).map(([k, v]) => `${k} ${v}`)].join(", ")})`;
}

function readme(a: App, settings: Settings, send: SnapshotStep | undefined): string {
  const { scope, host, installRoot, target, platform } = a.on;
  const user = scope === "user";
  const dir = `${installRoot}/${a.name}`;
  const ctl = `systemctl ${user ? "--user " : ""}`;
  const where = host === HOST_LOCAL ? "this machine" : `host \`${host}\``;
  const service = a.node.subType !== APP_SUBTYPE_JOB;
  const image = "image" in a.build ? a.build : undefined;
  const ordered = (when: Step["when"]): string[] => a.steps.scripts.filter((s) => s.when === when).map((s) => `\`${s.script}\``);
  const steps = [
    image === undefined
      ? `Builds: exports the commit to an empty directory and runs \`${("command" in a.build ? a.build.command : "").replace(/\s*\n\s*/g, "; ")}\` there. Uncommitted changes are not in it.`
      : `Pulls \`${image.image}\` on the host and pins its digest. The image has to say which commit it was built from (label \`org.opencontainers.image.revision\`)${a.checks.includes(" production") ? ", and one built from uncommitted changes is refused" : ""}.`,
    `Copies ${image === undefined ? "the built directory" : "the units and the release record"} to \`${dir}/releases/<commit>\`, a new directory. Nothing is ever copied into the running one.`,
    ...(a.migrate === undefined
      ? []
      : [`Migrates: ${a.backups.length > 0 ? `first ${a.backups.every((r) => r.kind === "postgres") ? "dumps" : "backs up"} ${a.backups.map((r) => (r.kind === "postgres" ? `database \`${r.script!.database}\`` : `SQLite file \`${r.file!}\``) + ` (\`${installRoot}/${r.name}/${BACKUP_SCRIPT}\`)`).join(" and ")}, then ` : ""}${ordered(BEFORE).map((s) => `runs ${s}, then `).join("")}runs \`${a.migrate.replace(/\s*\n\s*/g, "; ")}\` in the new release${ordered(AFTER).map((s) => `, then runs ${s}`).join("")}. If it fails, the deployment stops and the running release is not touched.`]),
    `Points \`${dir}/current\` at the new release and ${
      service
        ? "restarts the service. The old process stops before the new one starts, so the port is closed in between"
        : timed(a)
          ? "restarts the timer. A run already started finishes in its own release"
          : "updates the unit, ready to run by hand"
    }.`,
    ...(service ? ["Checks health, as below."] : []),
    "Rolls back when a step from the swap on fails: the previous release's units and directory are current again, and deploy.sh exits with an error.",
    ...(a.steps.lists === undefined ? [] : ["Goes back to no release that does not know every change the database has: then the failed one stays installed, and deploy.sh says what can be done."]),
    `After a deployment that succeeds, keeps ${a.keep} releases (the running one, the one it replaced and the newest others) and removes the rest.`,
    ...(send === undefined ? [] : [`Then it ${send.summary}. The snapshot is written from the checkout, so it is not sent when that is another commit or has uncommitted changes. This needs ${send.neededTools}.`]),
  ];
  const generated = resolveGeneratedStore(settings, target);
  const adopted = resolveAdoptedStore(settings, a.environment.name);
  const lines = [
    ...header(a, "README.md", "<!--").map((l) => `${l} -->`),
    "",
    `# ${a.name} on ${target}`,
    "",
    `\`${nodeAddress(a.node)}\` in environment ${a.environment.name}, as ${user ? "a user" : "a system"} unit on ${where}${user ? ": no root, and it belongs to the account that deploys it" : ""}.`,
    "",
    "## Deploy",
    "",
    "With no name it deploys the current commit; `<commit>` is another commit, a tag or a branch.",
    "",
    "```bash",
    "bash deploy.sh",
    "bash deploy.sh <commit>",
    "```",
    "",
    `The commit has to hold this directory's \`release/\`, so commit what \`meta gen\` writes first.${host === HOST_LOCAL ? "" : " It connects with `ssh`, without a password prompt."}${user ? "" : " Every step on the host runs as root: the account connects as root, or may run `sudo` without a password."}`,
    "",
    ...steps.map((s, i) => `${i + 1}. ${s}`),
    "",
    ...rollbackText(a),
    ...scriptsReadme(a, user),
    "",
    "## Before the first deployment",
    "",
    ...a.backups.map((r) =>
      r.kind === "postgres"
        ? `- Run \`${posix.relative(a.dir, r.dir)}/provision.sh\`, which creates database \`${r.script!.database}\` in the cluster on the host and installs the script that dumps it.`
        : `- Run \`${posix.relative(a.dir, r.dir)}/provision.sh\`, which creates the directory for SQLite file \`${r.file!}\` and installs the script that backs it up.`,
    ),
    `- Create the directory \`${dir}\` on the host: \`${user ? "" : "sudo "}install -d ${dir}\`.`,
    ...(user ? [`- \`loginctl enable-linger <account>\` on the host, once, so the units run while the account is not logged in.`] : []),
    ...(a.user !== undefined ? [`- Create the account \`${a.user}\`, which the unit runs as.`] : []),
    ...a.mounts.map((m) =>
      m.volume.made === undefined
        ? `- The directory \`${m.volume.path}\` has to be there: it is marked as existing, and nothing here creates it.`
        : `- Run \`${posix.relative(a.dir, m.volume.made.dir)}/provision.sh\`, which creates the directory \`${m.volume.path}\`.`,
    ),
    ...(image !== undefined ? [`- Install Docker${user ? ", and let the account use it" : ""}; log in to the registry if it needs one.`] : []),
    ...(needsEnvFile(a)
      ? [`- Write \`${dir}/${ENV_FILE}\`, mode 600${user ? "" : ", owned by root"}: one \`NAME=value\` a line for each variable below. Whoever operates the host writes it; nothing here does.`]
      : [`- \`${dir}/${ENV_FILE}\` is optional: the model gives this app no variable that needs one.`]),
    ...(a.migrate === undefined
      ? []
      : image === undefined
        ? [`- Where the migration needs more than the app reads, such as the password of the login that owns the schema, write it to \`${dir}/${MIGRATE_ENV_FILE}\` the same way.`]
        : [`- Write \`${dir}/${MIGRATE_ENV_FILE}\`, mode 600${user ? "" : ", owned by root"}, with what only the migration reads, such as the password of the login that owns the schema. It has to exist, even empty. Docker reads this file and systemd reads \`${ENV_FILE}\`, so here each \`NAME=value\` line is taken literally, with no quotes.`]),
  ];
  if (needsEnvFile(a)) {
    lines.push("", "## Variables", "", "| Variable | Holds | Kept in |", "|---|---|---|");
    for (const v of a.supplied) {
      const holds = v.key !== undefined ? `key \`${v.key}\` (${v.keySource ?? "generated"})` : `the ${v.output} of ${v.of}`;
      const kept =
        v.key === undefined
          ? "set by whoever operates the host"
          : v.credential !== undefined
            ? storeText(resolveCredentialStore(settings, v.credential, a.environment.name), `credentials."${v.credential}".store or secrets.adopted`)
            : v.keySource === "adopted"
              ? storeText(adopted, "secrets.adopted")
              : storeText(generated, `secrets.targets.${target} or secrets.generated.${platform}`);
      lines.push(`| \`${v.name}\` | ${holds} | ${kept} |`);
    }
    for (const l of fileLogins(a)) lines.push(`| \`${l.variable}\` | the login of key store ${l.store} | the key store, which makes it |`);
  }
  if (a.load !== undefined) lines.push(...keysReadme(a, a.load));
  lines.push(...serviceReadme(a));
  if (a.mounts.length > 0) lines.push(...volumesReadme(a));
  if (service) {
    lines.push("", "## Health", "", "| Unit | Healthy when | Within |", "|---|---|---|");
    for (const h of healthChecks(a)) {
      const how =
        h.url !== undefined
          ? `\`GET ${h.url}\` answers 2xx`
          : h.command !== undefined
            ? `\`${h.command.join(" ")}\` exits 0`
            : `one process has stayed up for ${steadyOf(a)} seconds`;
      lines.push(`| \`${h.unit}\` | ${how} | ${h.seconds} s |`);
    }
  } else if (timed(a)) {
    const { repeat, catchUp } = a.service;
    lines.push(
      "",
      "## Schedule",
      "",
      repeat !== undefined
        ? `Every ${repeat.every}, as \`${a.name}.timer\`, counted from the start of the last run; the first run is at most ${repeat.firstAfter} after a boot or a deployment. A run that is still going when the next is due is not started twice: the next one then starts when it ends.`
        : `\`${stringAttr(a.node, APP_ATTR_SCHEDULE)}\` in ${a.timeZone!}, as \`${a.name}.timer\`. A run that is still going when the next is due is not started twice, and a run missed while the host was off is ${catchUp ? "made up when it is on again, once however many were missed" : "not made up"}.`,
    );
  }
  lines.push(
    "",
    "## Start, stop and look",
    "",
    `\`status\` shows each process, its health and the release. \`stop\`, \`start\` and \`restart\` take a process name for one alone.${pausable(a) ? " `pause` holds what is marked `@pausable`, until `resume`." : ""}`,
    "",
    "```bash",
    "bash control.sh status",
    "bash control.sh stop",
    ...(pausable(a) ? ["bash control.sh pause"] : []),
    "bash control.sh logs [--follow]",
    "```",
    "",
    `The processes are ${a.units.map((u) => `\`${processName(a, u.process)}\``).join(", ")}. It needs only bash${host === HOST_LOCAL ? "" : " and ssh"} here, and nothing on the host that deploy.sh did not. \`status\` and \`logs\` only read. It exits 0 when the app runs and is healthy or the word worked, 1 when not, 2 for wrong use.`,
    "",
    ...(service
      ? [`\`stop\` gives each process ${a.units.some((u) => u.process.drainSeconds !== undefined) ? "its `@drainSeconds`" : "systemd's own 90 seconds"} to finish what it has in hand, says how long it took, and ends it after that. ${STAYS_STOPPED}`]
      : timed(a)
        ? [`\`stop\` stops the schedule and a run in hand, which gets ${a.units[0]!.process.drainSeconds === undefined ? "systemd's own 90 seconds" : "its `@drainSeconds`"} to finish. No run starts until \`start\` or the next deploy, also after a reboot. \`restart\` restarts the schedule and leaves a run in hand alone.`]
        : [`Nothing schedules this job, so \`start\` and \`restart\` are refused; \`stop\` ends a run in hand. Run it with \`${ctl}start ${a.name}.service\` on the host.`]),
    ...(pausable(a) ? ["", pauseText(a, dir)] : []),
    "",
    "## What is running",
    "",
    `\`${dir}/current/${RELEASE_DIR}/${RELEASE_FILE}\` names the project, version, git commit and repository of the running release; every process of the app has the same values in its environment (${RELEASE_VARIABLES.map((v) => `\`${v}\``).join(", ")}). It also names the deployment (\`RELEASE_DEPLOYMENT\`) and when \`deploy.sh\` last deployed this release (\`RELEASE_DEPLOYED\`), which \`status\` prints.`,
    "",
    `\`${dir}/current/${RELEASE_DIR}/${BUILD_INFO_FILE}\` is the record of what it was built from: the system, app and deployment, the repository, commit, version and the commit's time (\`created\`), and the hash of the model. To see it:`,
    "",
    "```bash",
    host === HOST_LOCAL ? `sh ${stampFrom(a.dir)} show file ${dir}/current/${RELEASE_DIR}` : `ssh ${host} sh -s -- show file ${dir}/current/${RELEASE_DIR} < ${stampFrom(a.dir)}`,
    "```",
  );
  return `${lines.join("\n")}\n`;
}

/** Going back: by itself, by hand, and what to do about a table the newer release changed. */
function rollbackText(a: App): string[] {
  const dumps = a.backups.map((r) => posix.relative(a.dir, r.dir));
  return [
    `## ${ROLLBACK_SECTION}`,
    "",
    "With no name it starts the newest good release that does not run now; `<version>` is also a commit or a tag; `--list` shows the releases kept.",
    "",
    "```bash",
    "bash rollback.sh",
    "bash rollback.sh <version>",
    "bash rollback.sh --list",
    "```",
    "",
    `${a.node.subType === APP_SUBTYPE_JOB ? "It" : "`deploy.sh` goes back by itself when a new release is not healthy. `rollback.sh`"} starts a release that is still on the host: ${a.migrate !== undefined ? "nothing is built, copied or migrated." : "nothing is built or copied."}`,
    "With no name it starts the newest release that passed its health checks, does not run now and was not left by an earlier rollback. When there is none it says so and changes nothing.",
    ...(pausable(a) && a.node.subType !== APP_SUBTYPE_JOB
      ? [`A release deployed while \`control.sh pause\` holds a process was not checked, so it is not kept as good. \`control.sh resume\` does not change that: run \`bash deploy.sh\` once more after it. A release that was good before the pause stays good${"image" in a.build ? ", unless it is deployed again with another image" : ""}.`]
      : []),
    a.migrate !== undefined
      ? "For one that is no longer kept, `bash deploy.sh <commit or tag>` builds it again; that runs its migration command too."
      : "For one that is no longer kept, `bash deploy.sh <commit or tag>` builds it again.",
    ...(a.migrate === undefined
      ? []
      : [
          "",
          ...(a.steps.lists === undefined
            ? []
            : [
                "### When the database has moved on",
                "",
                "Going back stops, and changes nothing, when the database has a change the older release does not know. It names those changes and says what can be done instead. `deploy.sh` keeps to this too when a new release is not healthy: the failed release then stays installed and the app stays down. The last line `deploy.sh` prints says so and names the command to run next.",
                "",
                `Each deployment asks the new release which changes it knows: \`${a.steps.lists.known}\`. Going back asks the database which it has: \`${a.steps.lists.applied}\`. When either cannot be told, nothing goes back either.`,
                "",
                "An older release may still run on the database, as when the change only added a column. If you know that it does, `bash deploy.sh <commit or tag>` deploys it again and does not ask.",
                "",
              ]),
          "### When the newer release changed a table",
          "",
          `**${ROLLBACK_NOTE}** Nothing here runs a migration backwards.`,
          ...ROLLBACK_SCHEMA,
          ...(dumps.length > 0
            ? [
                "",
                a.backups.every((r) => r.kind === "postgres")
                  ? `Each deployment that migrates dumps the database first. If the older release cannot use the changed table, either deploy a fixed newer release, or stop the app (\`bash control.sh stop\`), put the dump \`before-<commit>\` back as "Restore" in ${dumps.map((d) => `\`${d}/README.md\``).join(" and ")} says, and run \`bash rollback.sh <version>\`. That loses everything written since the dump.`
                  : `Each deployment that migrates backs up the database first. If the older release cannot use the changed table, either deploy a fixed newer release, or stop the app (\`bash control.sh stop\`), restore the backup \`before-<commit>\` (${a.backups.map((r) => (r.kind === "postgres" ? `"Restore" in \`${posix.relative(a.dir, r.dir)}/README.md\`` : `\`${r.on.installRoot}/${r.name}/${BACKUPS_DIR}/\``)).join(" and ")}), and run \`bash rollback.sh <version>\`. That loses everything written since the backup.`,
                "",
                ROLLBACK_NEW_TABLES,
              ]
            : [
                "",
                "Back up the database before a migration that renames or drops something: nothing here does it for this app. If the older release cannot use the changed table, either deploy a fixed newer release, or stop the app (`bash control.sh stop`), put the backup back and run `bash rollback.sh <version>`. That loses everything written since the backup.",
                "",
                ROLLBACK_NEW_TABLES,
              ]),
        ]),
  ];
}

/** The app's own scripts around its migration: the order, and what is left when one fails. Nothing when there are none. */
function scriptsReadme(a: App, user: boolean): string[] {
  if (a.steps.scripts.length === 0) return [];
  return [
    "",
    "## Scripts around the migration",
    "",
    "| Order | Script | Runs |",
    "|---|---|---|",
    ...a.steps.scripts.map((s, i) => `| ${i + 1} | \`${s.script}\` | ${s.when} the migration |`),
    "",
    `Each is a file of ${"image" in a.build ? "the image, found from its working directory" : "the repository"} that may be run (\`git add --chmod=+x\`) and starts with its \`#!\` line. It runs in the new release, with the variables, keys and account the app starts with. Every deployment runs all of them, so each has to be safe to run again.`,
    "",
    `The first that fails stops the deployment, and the release that runs is not touched. **Before** the migration, the database is then as it was. **After** it, the database has been changed and the running release runs on it: mend the script and deploy again. \`deploy.sh\` names the script and prints nothing it wrote, since it has the app's keys; \`journalctl${user ? " --user" : ""} -u '${a.name}-*-migrate-*'\` on the host shows it.`,
  ];
}

/** The README's section on the keys the app loads itself. */
function keysReadme(a: App, load: LoadPlan): string[] {
  const image = "image" in a.build;
  const files = keyFiles(load);
  const env = `${a.on.installRoot}/${a.name}/${ENV_FILE}`;
  const logins = fileLogins(a);
  return [
    "",
    "## Keys",
    "",
    ...loadReadme(load),
    ...(logins.length > 0 ? ["", `The login of a key store is all \`${env}\` has to hold for these: ${logins.map((l) => `\`${l.variable}\``).join(", ")}, or each with \`_FILE\` behind its name and the path of a file that holds the value. Give the login the right to read this app's keys and no more. The app itself never sees it.`] : []),
    ...files.flatMap((f) => [
      "",
      `Store ${f.store} is the file \`${f.path}\` on the host: one \`KEY=value\` a line, with the keys above. Keep it out of the repository, owned by ${a.on.scope === "user" ? "the account that deploys" : "root"}, mode 600; a file others can read is refused.${handedOver(a).length > 0 ? " systemd hands the app a copy in memory (`LoadCredential=`, systemd 247 or newer), so the app's account needs no right to the file." : ""} The app could read the whole file, so give apps that must not see each other's keys a file, and a store, each.`,
    ]),
    "",
    image
      ? `The script runs on the host, around the docker client, so the image needs nothing for it. It needs \`awk\`${load.logins.length > 0 ? " and `curl`" : ""} on the host.`
      : `It needs \`awk\`${load.logins.length > 0 ? " and `curl`" : ""} on the host.${a.migrate !== undefined ? ` The migration loads the same keys, and they come before what \`${MIGRATE_ENV_FILE}\` sets: give a value only the migration reads a name of its own.` : ""}${healthChecks(a).some((h) => h.command !== undefined) ? " A health command loads them too: once for a wait, and once when status checks." : ""}`,
  ];
}

/** What the settings add to the units, for whoever operates the host. Nothing when they add nothing. */
function serviceReadme(a: App): string[] {
  const { credentials, protections, memory, restartLimit, startAfter } = a.service;
  const logins = handedLogins(a);
  const lines: string[] = [];
  if (credentials.length > 0) {
    lines.push(
      "",
      "## Private files",
      "",
      "| File on the host | The app finds it as |",
      "|---|---|",
      ...credentials.map((c) => `| \`${c.path}\` | ${logins.includes(c.name) ? "nothing: the start script signs in to the key store with it" : `\`$CREDENTIALS_DIRECTORY/${c.name}\``} |`),
      "",
      `Write each by hand, ${a.on.scope === "user" ? "" : "owned by root, "}mode 600; the deployment stops when one is missing or others can read it. systemd hands the app a copy when it starts (\`LoadCredential=\`, systemd 247 or newer), so the app's account needs no right to the file, and a changed file reaches the app when it is started again.`,
    );
  }
  const limits = [
    ...(startAfter.length > 0 ? [`At a boot the app starts after ${startAfter.map((u) => `\`${u}\``).join(", ")}. That is the order alone: the app still runs when one of them is stopped or fails.`] : []),
    ...(memory.length > 0 ? [`Memory: ${memory.map((m) => `\`${m}\``).join(", ")}. systemd ends a process of the app that needs more than \`MemoryMax\`, and slows the app down above \`MemoryHigh\`.`] : []),
    ...(restartLimit !== undefined ? [`After ${restartLimit.count} starts in ${restartLimit.seconds} seconds systemd leaves a process that keeps failing stopped. \`bash control.sh start\` or the next deployment tries it again.`] : []),
    ...(protections.length > 0 ? ["systemd limits what the app may do: the units say how, under `What the process may not do`. An app that fails with `Permission denied`, `Read-only file system` or `Operation not permitted` may need one of them changed in the settings (`protections`). `systemd-analyze security <unit>` rates what is left open."] : []),
  ];
  if (limits.length > 0) lines.push("", "## Limits", "", ...limits.map((l) => `- ${l}`));
  return lines;
}

function volumesReadme(a: App): string[] {
  const image = "image" in a.build;
  const lines = ["", "## Volumes", "", `| Variable | Directory on the host |${image ? " In the container |" : ""} Access |`, `|---|---|${image ? "---|" : ""}---|`];
  for (const m of a.mounts) lines.push(`| \`${m.variable}\` | \`${m.volume.path}\` |${image ? ` \`${m.at}\` |` : ""} ${m.readOnly ? "read only" : "read and write"} |`);
  lines.push("", "The app does not start while a directory is missing.");
  const reads = a.mounts.some((m) => m.readOnly);
  if (image && a.mounts.some((m) => !m.readOnly)) {
    lines.push("An image whose process does not run as root can write only where the host's directory lets that user id: give it the directory by hand (`chown`).");
  }
  if (!image && reads) {
    lines.push(
      a.on.scope === "user"
        ? "User units run as one account, so nothing stops this app from writing a volume it should only read: the files' own permissions decide."
        : "systemd makes a read-only volume unwritable for this app. The files' own permissions still have to let its account read them.",
    );
  }
  return lines;
}

function unexpressedMd(platform: string, facts: Facts): string {
  const lines = [
    `<!-- @generated by ${SYSTEMD_PACKAGE} (unexpressed.md) — ${GENERATED_EDIT_NOTE} -->`,
    "",
    `# Not expressed in the ${platform} systemd files`,
    "",
    `What the model and ${SETTINGS_INPUT} say that these files do not carry, and what to do by hand instead.`,
  ];
  for (const [group, list] of [...facts].filter(([g]) => g.startsWith(`deploy/${platform}/`)).sort(([a], [b]) => cmp(a, b))) {
    lines.push("", `## ${group}`, "", ...list.map((f) => `- ${f}`));
  }
  return `${lines.join("\n")}\n`;
}

export interface SystemdTreeOptions {
  readonly write?: SystemdWriteMode;
  readonly zoneinfoDir?: string;
}

/**
 * Every file of the systemd tree for `root` under `settings`: per app `deploy.sh`, `rollback.sh`, `control.sh`, `host.sh`,
 * `README.md` and `release/` (its units and health checks, which deploy.sh puts in each release);
 * per platform `unexpressed.md`; and the two stamp files. When `options.write` is `"units"`,
 * writes only each app's `.service` unit, and its `.timer` where a timer starts it (with an optional `release.env`);
 * `"job-units"` writes only those of jobs a timer starts.
 * Empty when no target's platform names the systemd emitter.
 * Throws one {@link SystemdError} listing every problem: a target without its host, scope or
 * install root, a schedule systemd cannot run exactly, two apps that would share a unit.
 */
export function systemdTree(
  root: MetaRoot,
  settings: Settings,
  modelHash: string,
  project = ".",
  options: SystemdTreeOptions = {},
): HostFile[] {
  const unitsOnly = (options.write ?? WRITE_TREE) !== WRITE_TREE;
  const written = (a: App): boolean => options.write !== WRITE_JOB_UNITS || timed(a);
  const problems: SystemdProblem[] = [];
  const facts: Facts = new Map();
  const on = hosts(settings, problems);
  if (on.size === 0) {
    const [first, ...rest] = problems;
    if (first !== undefined) throw new SystemdError([first, ...rest]);
    return [];
  }
  const estate = estateTargets(root, settings);
  const contract = namesContract(root);
  const fact = (group: string, text: string): void => addFact(facts, group, text);
  const { resources, volumes } = hostResources(root, settings, estate, contract, on, groupOf, problems, fact);
  const all = apps(settings, on, estate, contract, { resources, volumes }, problems, facts, unitsOnly, options.zoneinfoDir ?? ZONEINFO);
  setOwners(volumes, all, problems);
  for (const r of resources) r.logins = loginsOf(r, all);
  checkClashes(all, resources, problems);
  if (unitsOnly) {
    for (const a of all) {
      if (written(a) && "image" in a.build) {
        problems.push({
          code: ERR_SYSTEMD_SETTING,
          message: `app.${a.node.subType} ${local(a.node)} in ${a.environment.name}: ${options.write} needs an app with a build directory; an image is started by its release file`,
        });
      }
    }
  }
  const [first, ...rest] = problems;
  if (first !== undefined) throw new SystemdError([first, ...rest]);

  const send = all.length === 0 ? undefined : snapshotStep(settings);
  const files: HostFile[] = unitsOnly || all.length === 0 ? [] : stampFiles(modelHash);
  for (const a of all) {
    const put = (path: string, content: string): void => void files.push({ path: `${a.dir}/${path}`, content });
    if (unitsOnly) {
      if (!written(a)) continue;
      for (const u of a.units) put(`release/units/${u.name}.service`, serviceUnit(a, u.name, u.process, true));
      if (timed(a)) put(`release/units/${a.name}.timer`, timerUnit(a));
      if (a.load !== undefined) put(`release/${FILE_LOAD_KEYS}`, loadScript(a.load, header(a, FILE_LOAD_KEYS)));
      continue;
    }
    put("README.md", readme(a, settings, send));
    put("deploy.sh", deploySh(a, send, project));
    put(FILE_ROLLBACK, rollbackSh(a));
    put(FILE_CONTROL, controlSh(a));
    put("host.sh", hostSh(a));
    if (a.load !== undefined) put(`release/${FILE_LOAD_KEYS}`, loadScript(a.load, header(a, FILE_LOAD_KEYS)));
    put("release/health", healthFile(a));
    put(`release/${PROCESSES_FILE}`, processesFile(a));
    if (pausable(a)) put(`release/${PAUSABLE_FILE}`, pausableFile(a));
    for (const u of a.units) put(`release/units/${u.name}.service`, serviceUnit(a, u.name, u.process));
    if (timed(a)) put(`release/units/${a.name}.timer`, timerUnit(a));
    if (a.migrate !== undefined) put(`release/units/${a.name}-migrate@.service`, migrateUnit(a));
    for (const s of a.steps.scripts) put(`release/units/${stepUnitName(a.name, s)}@.service`, stepUnit(a, s));
    if (a.steps.scripts.length > 0) put(`release/${MIGRATE_STEPS_FILE}`, migrateStepsFile(a));
    if (a.steps.lists !== undefined) for (const which of [APPLIED, KNOWN] as const) put(`release/units/${listUnitName(a.name, which)}@.service`, listUnit(a, which, a.steps.lists[which]));
    if (a.migrate !== undefined && "image" in a.build) put(`release/${MIGRATE_NAMES_FILE}`, migrateNames(a));
  }
  if (!unitsOnly) {
    for (const r of resources) {
      resourceFacts(r, settings, all.some((a) => a.mounts.some((m) => m.volume.made === r)), fact);
      files.push(...resourceFiles(r));
    }
    for (const platform of [...new Set([...facts.keys()].map((g) => g.split("/")[1]!))].sort()) {
      files.push({ path: `deploy/${platform}/unexpressed.md`, content: unexpressedMd(platform, facts) });
    }
  }
  return files.sort((x, y) => cmp(x.path, y.path));
}
