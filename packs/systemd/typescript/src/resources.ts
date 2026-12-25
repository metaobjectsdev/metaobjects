// A resource kept on a host target (plan row HS3): a database in the PostgreSQL cluster already
// running on the host, a SQLite file, or a directory for a volume. Nothing here installs a server.
//
// The database's roles, schemas and grants are the delivery pack's provisioning script, copied
// byte for byte (`provisioningSql`); its names are the names contract's; the product, port,
// administrator and backup schedule are the settings' (`resolveResource`). Each resource gets a
// directory of its own beside its system's apps, with a provision.sh that creates what is missing
// and can be run again, and a backup.sh that the host keeps: a timer runs it for a file or a
// volume, and an app's deployment runs it for a database before it migrates.
import { RESOURCE_SUBTYPE_RDB, RESOURCE_SUBTYPE_VOLUME, toKebabCase, type MetaData, type MetaRoot } from "@metaobjectsdev/metadata";
import {
  envRef,
  isExistingResource,
  nodeAddress,
  provisioningSql,
  type EstateTargets,
  type NameResource,
  type NamesContract,
  type ProvisioningLogin,
  type ProvisioningScript,
} from "@metaobjectsdev/pack-delivery";
import { SETTING_RESOURCE_NAME, resolveAdoptedStore, resolveGeneratedStore, resolveResource, type ResolvedStore, type Settings } from "@metaobjectsdev/sdk";
import { GENERATED_EDIT_NOTE } from "@metaobjectsdev/codegen-ts";
import {
  BACKUP_SCRIPT,
  BACKUPS_DIR,
  DATA_DIR,
  DEFAULT_BACKUP_DAYS,
  DEFAULT_BACKUP_SCHEDULE,
  DEFAULT_POSTGRES_ADMIN,
  DEFAULT_POSTGRES_PORT,
  ENV_FILE,
  ERR_SYSTEMD_SCHEDULE,
  ERR_SYSTEMD_SETTING,
  HOST_LOCAL,
  LOOPBACK,
  POSTGRES_PROVISION_SINCE,
  PRODUCT_POSTGRES,
  PRODUCT_SQLITE,
  RESOURCE_SETTING_ADMIN,
  RESOURCE_SETTING_BACKUP_DAYS,
  RESOURCE_SETTING_BACKUP_SCHEDULE,
  RESOURCE_SETTING_PORT,
  RESOURCE_SETTING_USER,
  SETTINGS_INPUT,
  SYSTEMD_PACKAGE,
  type Scope,
  type SystemdErrorCode,
} from "./constants.js";

/** One reason the tree cannot be written; the same shape as systemd.ts's SystemdProblem. */
export interface SystemdProblem {
  readonly code: SystemdErrorCode;
  readonly message: string;
}
import { onCalendar } from "./schedule.js";
import { BACKUP_SH, PROVISION_SH, RESOURCE_HOST_SH } from "./resource-scripts.js";
import { unitText } from "./unit.js";

/** What a resource's files need of the target it is kept on. */
export interface ResourceHost {
  readonly target: string;
  readonly platform: string;
  readonly host: string;
  readonly scope: Scope;
  readonly installRoot: string;
}

/** A login of a database, and the app on the same host whose environment file holds its password. */
export interface HostLogin {
  readonly login: ProvisioningLogin;
  readonly from?: { readonly app: string; readonly variable: string };
}

export type HostResourceKind = "postgres" | "sqlite" | "volume";

/** One resource on one host, with everything its files are written from. */
export interface HostResource {
  readonly node: MetaData;
  readonly environment: MetaData;
  readonly on: ResourceHost;
  readonly kind: HostResourceKind;
  /** Its directory's name on the host, and its units' prefix: `<system>-<environment>-<resource>`. */
  readonly name: string;
  readonly group: string;
  readonly dir: string;
  readonly backupDays: number;
  /** postgres: the cluster, and the delivery pack's script for the database. */
  readonly port?: number;
  readonly admin?: string;
  readonly script?: ProvisioningScript;
  logins: HostLogin[];
  /** sqlite: the file's name in the data directory. */
  readonly file?: string;
  /** sqlite and volume: when the timer backs it up, and who owns the data directory. */
  readonly schedule?: string;
  readonly calendar?: readonly string[];
  readonly owner?: string;
}

const kebab = (s: string): string => toKebabCase(s);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const local = (node: MetaData): string => {
  const address = nodeAddress(node);
  return address.slice(address.lastIndexOf("::") + 2);
};
const shell = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;
const ACCOUNT_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/;
/** What a database's name has to be to sit in a file name and a shell word unquoted. */
const FILE_WORD = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/** The facts the tree lists in unexpressed.md, by the directory they are about. */
export type AddFact = (group: string, fact: string) => void;

/**
 * Every resource the estate keeps on a host this pack writes for, once per environment and
 * target. A resource whose product this pack does not set up is a fact, as before; one it does is
 * a {@link HostResource}. The provisioning scripts are written only when a database needs one.
 */
export function hostResources(
  root: MetaRoot,
  settings: Settings,
  estate: EstateTargets,
  contract: NamesContract,
  hosts: ReadonlyMap<string, ResourceHost>,
  groupOf: (environment: MetaData, system: MetaData, host: ResourceHost) => string,
  problems: SystemdProblem[],
  fact: AddFact,
): HostResource[] {
  const out: HostResource[] = [];
  const names = new Map<string, NameResource>(contract.systems.flatMap((s) => s.resources.map((r) => [r.resource, r] as const)));
  let scripts: Map<string, ProvisioningScript> | undefined;
  const scriptOf = (node: MetaData, databaseName?: string): ProvisioningScript | undefined => {
    if (databaseName !== undefined) {
      return provisioningSql(root, contract, new Map([[nodeAddress(node), databaseName]])).find((s) => s.resource === nodeAddress(node));
    }
    scripts ??= new Map(provisioningSql(root, contract).map((s) => [s.resource, s] as const));
    return scripts.get(nodeAddress(node));
  };
  const seen = new Set<string>();

  for (const kept of estate.resources) {
    const host = hosts.get(kept.target);
    if (host === undefined) continue;
    const node = kept.resource;
    const key = `${nodeAddress(node)}|${nodeAddress(kept.environment)}|${kept.target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const system = node.parent!;
    const group = groupOf(kept.environment, system, host);
    const what = `resource.${node.subType} ${local(node)}`;
    const manual = (why: string): void => fact(group, `${what} is not created on the host${why}. Install and set it up by hand, with its roles and grants, and put its outputs in each app's ${ENV_FILE}.`);

    const env = envRef(kept.environment);
    const values = resolveResource(settings, {
      kind: node.subType,
      target: kept.target,
      resource: nodeAddress(node),
      generatorDefaults: {
        [RESOURCE_SETTING_PORT]: DEFAULT_POSTGRES_PORT,
        [RESOURCE_SETTING_ADMIN]: DEFAULT_POSTGRES_ADMIN,
        [RESOURCE_SETTING_BACKUP_SCHEDULE]: DEFAULT_BACKUP_SCHEDULE,
        [RESOURCE_SETTING_BACKUP_DAYS]: DEFAULT_BACKUP_DAYS,
      },
      ...(env !== undefined ? { environment: env } : {}),
      ...(kept.provision !== undefined ? { provision: kept.provision.node.name } : {}),
    }).values;
    const setting = (k: string): unknown => values.get(k)?.value;
    if (isExistingResource(values)) {
      fact(group, `${what} is marked provision: "existing": nothing here creates, backs up or removes it. Put its connection details in each app's ${ENV_FILE}.`);
      continue;
    }
    let valid = true;
    const invalid = (k: string, message: string): void => {
      valid = false;
      problems.push({ code: ERR_SYSTEMD_SETTING, message: `${(values.get(k)?.path ?? [k]).join(".")} is ${JSON.stringify(setting(k))}: ${message}` });
    };

    const product = setting("product");
    const kind: HostResourceKind | undefined =
      node.subType === RESOURCE_SUBTYPE_VOLUME
        ? "volume"
        : node.subType === RESOURCE_SUBTYPE_RDB && product === PRODUCT_POSTGRES
          ? "postgres"
          : node.subType === RESOURCE_SUBTYPE_RDB && product === PRODUCT_SQLITE
            ? "sqlite"
            : undefined;
    if (kind === undefined) {
      manual(typeof product === "string" ? `: this pack sets up a ${RESOURCE_SUBTYPE_RDB} on ${PRODUCT_POSTGRES} or ${PRODUCT_SQLITE}, and a ${RESOURCE_SUBTYPE_VOLUME}, and the settings keep it in ${product}` : "");
      continue;
    }
    if (kind === "postgres") {
      const version = setting("version");
      const major = version === undefined ? undefined : Number.parseInt(String(version), 10);
      if (major !== undefined && !Number.isNaN(major) && major < POSTGRES_PROVISION_SINCE) {
        manual(`: its provisioning SQL needs PostgreSQL ${POSTGRES_PROVISION_SINCE} or later (GRANT ... WITH INHERIT, SET), and the settings give version ${String(version)}`);
        continue;
      }
    }

    const backupDays = setting(RESOURCE_SETTING_BACKUP_DAYS);
    if (typeof backupDays !== "number" || !Number.isInteger(backupDays) || backupDays < 0) invalid(RESOURCE_SETTING_BACKUP_DAYS, "give a whole number, 0 or more");
    const rawPhysical = setting(SETTING_RESOURCE_NAME);
    const physicalName = typeof rawPhysical === "string" && rawPhysical.trim() !== "" ? rawPhysical : undefined;
    const name = `${kebab(system.name)}-${kebab(kept.environment.name)}-${kebab(node.name)}`;
    const base = { node, environment: kept.environment, on: host, kind, name, group, dir: `${group}/${kebab(node.name)}`, backupDays: backupDays as number, logins: [] };

    if (kind === "postgres") {
      const port = setting(RESOURCE_SETTING_PORT);
      if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) invalid(RESOURCE_SETTING_PORT, "give the port the cluster listens on, a whole number from 1 to 65535");
      const admin = setting(RESOURCE_SETTING_ADMIN);
      if (typeof admin !== "string" || !ACCOUNT_PATTERN.test(admin)) invalid(RESOURCE_SETTING_ADMIN, "give the account that administers the cluster, which psql runs as and connects as over the local socket");
      const script = scriptOf(node, physicalName);
      if (!valid || script === undefined) continue;
      if (values.get(RESOURCE_SETTING_BACKUP_SCHEDULE)?.layer !== "generator") {
        fact(group, `${what} has \`${RESOURCE_SETTING_BACKUP_SCHEDULE}\` ${JSON.stringify(setting(RESOURCE_SETTING_BACKUP_SCHEDULE))} in the settings: a PostgreSQL database on a host has no backup timer here (it is dumped before migrations; the cluster is backed up by whoever runs it).`);
      }
      out.push({ ...base, port: port as number, admin: admin as string, script });
      continue;
    }

    const schedule = setting(RESOURCE_SETTING_BACKUP_SCHEDULE);
    const calendar = (backupDays as number) > 0 && typeof schedule === "string" ? onCalendar(schedule) : undefined;
    if ((backupDays as number) > 0) {
      if (calendar === undefined) invalid(RESOURCE_SETTING_BACKUP_SCHEDULE, "give when it is backed up, as a five-field cron expression in UTC");
      else if ("why" in calendar) {
        valid = false;
        problems.push({ code: ERR_SYSTEMD_SCHEDULE, message: `${what}: systemd has no exact form of the backup schedule "${String(schedule)}" (${(values.get(RESOURCE_SETTING_BACKUP_SCHEDULE)?.path ?? [RESOURCE_SETTING_BACKUP_SCHEDULE]).join(".")}): ${calendar.why}` });
      }
    }
    const owner = setting(RESOURCE_SETTING_USER);
    if (owner !== undefined && (typeof owner !== "string" || !ACCOUNT_PATTERN.test(owner))) invalid(RESOURCE_SETTING_USER, "give the name of an account on the host");
    const database = physicalName ?? names.get(nodeAddress(node))?.database;
    if (kind === "sqlite" && (database === undefined || !FILE_WORD.test(database))) {
      invalid(physicalName !== undefined ? SETTING_RESOURCE_NAME : "product", `the database name ${JSON.stringify(database)} cannot name a SQLite file`);
    }
    if (!valid || ((backupDays as number) > 0 && (calendar === undefined || "why" in calendar))) continue;
    out.push({
      ...base,
      ...((backupDays as number) > 0 && calendar !== undefined && !("why" in calendar)
        ? { schedule: schedule as string, calendar: calendar.onCalendar }
        : {}),
      ...(kind === "sqlite" ? { file: `${database}.sqlite3` } : {}),
      ...(owner !== undefined && host.scope === "system" ? { owner: owner as string } : {}),
    });
    if (owner !== undefined && host.scope === "user") fact(group, `${what} has a ${RESOURCE_SETTING_USER} in the settings: on user units its directory belongs to the account that provisions it, so it is not used.`);
  }
  return out.sort((a, b) => cmp(a.dir, b.dir));
}

/** What the tree says of each resource it sets up, in unexpressed.md. */
export function resourceFacts(r: HostResource, settings: Settings, fact: AddFact): void {
  const what = `resource.${r.node.subType} ${local(r.node)}`;
  const at = `${r.on.installRoot}/${r.name}`;
  if (r.kind === "postgres") {
    fact(
      r.group,
      `${what} is database ${r.script!.database} in the PostgreSQL cluster already on the host (port ${r.port}, administrator ${r.admin}); its provision.sh creates what is missing of its roles, schemas and grants and never touches another database. Nothing here installs or configures PostgreSQL: its pg_hba.conf has to accept a password login from ${LOOPBACK}, and the cluster is backed up by whoever runs it.${r.backupDays > 0 ? " The database alone is dumped before each migration." : " Backups are off (`backupDays` is 0)."}`,
    );
    for (const l of r.logins.filter((x) => x.from === undefined)) {
      const store = l.login.keySource === "adopted" ? resolveAdoptedStore(settings, r.environment.name) : resolveGeneratedStore(settings, r.on.target);
      fact(
        r.group,
        `Login ${l.login.name} of ${local(r.node)}: no app on this host runs as it, so provision.sh does not set its password (key \`${l.login.key}\`, ${storeText(store)}). Set it by hand: ${adminPsql(r)} -c '\\password ${l.login.name}'.`,
      );
    }
  } else if (r.kind === "sqlite") {
    fact(r.group, `${what} is the SQLite file ${at}/${DATA_DIR}/${r.file}${r.backupDays > 0 ? ", backed up by a timer" : " (backups are off: `backupDays` is 0)"}. The variables the names contract gives a database (host, port, login, password) carry no file's path, so give the path to the app that uses it by hand.`);
  } else {
    fact(r.group, `${what} is the directory ${at}/${DATA_DIR}${r.backupDays > 0 ? ", backed up by a timer" : " (backups are off: `backupDays` is 0)"}. The model does not say which app uses a volume, so no unit names it: give its path to the app that needs it by hand.`);
  }
}

/** How a person runs psql as the cluster's administrator on the host. */
function adminPsql(r: HostResource): string {
  return r.on.scope === "system" ? `sudo -u ${r.admin} psql -p ${r.port}` : `psql -p ${r.port} -U ${r.admin}`;
}

function storeText(s: ResolvedStore | undefined): string {
  if (s === undefined) return "no store: the settings name none";
  const { product, ...rest } = s.store;
  return `store ${s.name} (${[product, ...Object.entries(rest).map(([k, v]) => `${k} ${v}`)].join(", ")})`;
}

// ---------------------------------------------------------------------------------------------
// The files
// ---------------------------------------------------------------------------------------------

function header(r: HostResource, what: string, comment = "#"): string[] {
  return [
    `${comment} @generated by ${SYSTEMD_PACKAGE} (${what}) — ${GENERATED_EDIT_NOTE}`,
    `${comment} resource.${r.node.subType} ${nodeAddress(r.node)}, environment ${r.environment.name}, target ${r.on.target} (platform ${r.on.platform}), from the model and ${SETTINGS_INPUT}.`,
  ];
}

/** The resource's directory as its units name it: `%h` is the account's home. */
const unitDir = (r: HostResource): string => `${r.on.installRoot.replace(/^~/, "%h")}/${r.name}`;

function provisionSh(r: HostResource): string {
  return [
    "#!/usr/bin/env bash",
    ...header(r, "provision.sh"),
    `# Creates what is missing of this resource on the host: bash provision.sh. Running it again changes nothing.`,
    "# README.md says what it does and what it leaves to whoever operates the host.",
    `NAME=${r.name}`,
    `HOST=${r.on.host}`,
    `SCOPE=${r.on.scope}`,
  ].join("\n") + `\n${PROVISION_SH}`;
}

function hostSh(r: HostResource): string {
  const logins = r.logins.map((l) => shell(`${l.login.name} ${l.from?.app ?? "-"} ${l.from?.variable ?? "-"}`));
  return [
    "#!/usr/bin/env bash",
    ...header(r, "host.sh"),
    "# The host's half of provision.sh, which runs it from a copy of this directory. Nothing else runs it.",
    `NAME=${r.name}`,
    `SCOPE=${r.on.scope}`,
    ...(r.on.installRoot.startsWith("~") ? ["# shellcheck disable=SC2088 # the body expands it, to the home of whoever runs it there"] : []),
    `INSTALL_ROOT=${shell(r.on.installRoot)}`,
    `KIND=${r.kind}`,
    "# shellcheck disable=SC2034 # a database reads these, and a file or a volume the others",
    `PORT=${r.port ?? "''"} ADMIN=${r.admin ?? "''"} DATABASE=${r.script?.database ?? "''"} OWNER=${r.owner ?? "''"}`,
    "# Each login of the database: its name, the app whose app.env holds its password (- for none) and that variable.",
    `LOGINS=(${logins.join(" ")})`,
  ].join("\n") + `\n${RESOURCE_HOST_SH}`;
}

function backupSh(r: HostResource): string {
  return [
    "#!/usr/bin/env bash",
    ...header(r, BACKUP_SCRIPT),
    `# Kept on the host as ${r.on.installRoot}/${r.name}/${BACKUP_SCRIPT}: bash ${BACKUP_SCRIPT} [<label>]. It writes one backup to ${BACKUPS_DIR}/ and keeps backups for ${r.backupDays} ${r.backupDays === 1 ? "day" : "days"}.`,
    r.kind === "postgres" ? "# Each deployment of an app that migrates this database runs it first." : `# ${r.name}-backup.timer runs it.`,
    `NAME=${r.name}`,
    `SCOPE=${r.on.scope}`,
    `KIND=${r.kind}`,
    `BACKUP_DAYS=${r.backupDays}`,
    "# shellcheck disable=SC2034 # a database reads these, and a SQLite file FILE",
    `PORT=${r.port ?? "''"} ADMIN=${r.admin ?? "''"} DATABASE=${r.script?.database ?? "''"} FILE=${r.file ?? "''"}`,
  ].join("\n") + `\n${BACKUP_SH}`;
}

function backupService(r: HostResource): string {
  return `${[
    ...header(r, `${r.name}-backup.service`),
    "",
    "[Unit]",
    `Description=${unitText(`${nodeAddress(r.node)}, backup (${r.environment.name})`)}`,
    "",
    "[Service]",
    "Type=oneshot",
    `ExecStart=/bin/bash ${unitDir(r)}/${BACKUP_SCRIPT}`,
  ].join("\n")}\n`;
}

function backupTimer(r: HostResource): string {
  return `${[
    ...header(r, `${r.name}-backup.timer`),
    "",
    "[Unit]",
    `Description=${unitText(`${nodeAddress(r.node)}, backup schedule (${r.environment.name})`)}`,
    "",
    "[Timer]",
    `# ${JSON.stringify(r.schedule)}, in UTC (the settings' ${RESOURCE_SETTING_BACKUP_SCHEDULE}).${r.calendar!.length > 1 ? " Cron runs when either day field matches, and so do two OnCalendar lines." : ""}`,
    ...r.calendar!.map((c) => `OnCalendar=${c}`),
    "",
    "[Install]",
    "WantedBy=timers.target",
  ].join("\n")}\n`;
}

function readme(r: HostResource): string {
  const user = r.on.scope === "user";
  const at = `${r.on.installRoot}/${r.name}`;
  const where = r.on.host === HOST_LOCAL ? "this machine" : `host \`${r.on.host}\``;
  const lines = [
    ...header(r, "README.md", "<!--").map((l) => `${l} -->`),
    "",
    `# ${r.name} on ${r.on.target}`,
    "",
    `\`${nodeAddress(r.node)}\` in environment ${r.environment.name}, on ${where}${user ? ", as the account that provisions it: no root" : ""}.`,
    "",
    "## Provision",
    "",
    "```bash",
    "bash provision.sh",
    "```",
    "",
    `${r.kind === "postgres" ? "Run it before the first deployment of an app that uses it, and again whenever the model's roles or grants change" : "Run it once, before an app uses it, and again when its backup schedule changes"}: it creates what is missing and changes nothing that is already as the model says.${r.on.host === HOST_LOCAL ? "" : " It connects with `ssh`, without a password prompt."}${user ? "" : " Every step on the host runs as root: the account connects as root, or may run `sudo` without a password."}`,
    "",
  ];
  if (r.kind === "postgres") {
    const db = r.script!.database;
    lines.push(
      `1. Checks that a PostgreSQL cluster on the host answers on port ${r.port} to \`${r.admin}\` over its local socket${user ? `, connecting as role \`${r.admin}\`` : `, running psql as the account \`${r.admin}\``}. It installs no server: the cluster is already there, and may serve other apps' databases.`,
      `2. Runs \`${db}.sql\`, the delivery pack's provisioning script for the database: it creates the roles that are missing, database \`${db}\` and its schemas with their owners, and grants what the model grants. It names no other database, so the cluster's others are not touched, and it never removes a privilege.`,
      `3. Sets each login's password to the one its app's \`${ENV_FILE}\` on this host holds, read through systemd as the app's unit reads it, unless the login already logs in with it over ${LOOPBACK}. No password is written to a file or a command line.`,
      ...(r.backupDays > 0
        ? [`4. Installs \`${at}/${BACKUP_SCRIPT}\`. Each deployment of an app that migrates the database runs it first: a \`pg_dump\` of \`${db}\` alone, to \`${at}/${BACKUPS_DIR}/\`, kept for ${r.backupDays} ${r.backupDays === 1 ? "day" : "days"}.`]
        : []),
      "",
      "## Logins",
      "",
      "| Login | Password from |",
      "|---|---|",
      ...r.logins.map((l) => `| \`${l.login.name}\` | ${l.from === undefined ? `nowhere on this host: no app here runs as it. Set it by hand: \`${adminPsql(r)} -c '\\password ${l.login.name}'\`` : `\`${l.from.variable}\` in \`${r.on.installRoot}/${l.from.app}/${ENV_FILE}\``} |`),
      "",
      "Write each app's `app.env` before running provision.sh, or run it again after.",
      ...(r.backupDays > 0
        ? [
            "",
            "## Restore",
            "",
            "```bash",
            `${r.on.scope === "system" ? `sudo -u ${r.admin} ` : ""}pg_restore -p ${r.port}${user ? ` -U ${r.admin}` : ""} --clean --if-exists -d ${db} ${at}/${BACKUPS_DIR}/<file>.dump`,
            "```",
          ]
        : []),
    );
  } else {
    const what = r.kind === "sqlite" ? `the SQLite file \`${at}/${DATA_DIR}/${r.file}\`` : `the directory \`${at}/${DATA_DIR}\``;
    lines.push(
      `1. Creates \`${at}/${DATA_DIR}\`${r.owner !== undefined ? `, owned by \`${r.owner}\`` : ""}${r.backupDays > 0 ? `, and \`${at}/${BACKUPS_DIR}\`, which only ${user ? "the account" : "root"} reads` : ""}.`,
      ...(r.backupDays > 0
        ? [
            `2. Installs \`${at}/${BACKUP_SCRIPT}\` and starts \`${r.name}-backup.timer\`, which backs up ${what} at \`${r.schedule}\` in UTC${r.kind === "sqlite" ? " with SQLite's own `.backup`, safe while the file is in use" : " as a tar archive"}, and keeps backups for ${r.backupDays} ${r.backupDays === 1 ? "day" : "days"}.`,
            "",
            "```bash",
            `systemctl ${user ? "--user " : ""}list-timers ${r.name}-backup.timer`,
            `bash ${at}/${BACKUP_SCRIPT}        # one backup now`,
            "```",
          ]
        : r.kind === "sqlite"
          ? [`2. Backups are off (\`backupDays\` is 0); the app opens ${what}.`]
          : []),
    );
  }
  return `${lines.join("\n")}\n`;
}

/** Every file of a resource's directory. */
export function resourceFiles(r: HostResource): { path: string; content: string }[] {
  const files = [
    { path: "README.md", content: readme(r) },
    { path: "provision.sh", content: provisionSh(r) },
    { path: "host.sh", content: hostSh(r) },
    ...(r.backupDays > 0 ? [{ path: BACKUP_SCRIPT, content: backupSh(r) }] : []),
  ];
  if (r.kind === "postgres") files.push({ path: `${r.script!.database}.sql`, content: r.script!.sql });
  else if (r.backupDays > 0) files.push({ path: `units/${r.name}-backup.service`, content: backupService(r) }, { path: `units/${r.name}-backup.timer`, content: backupTimer(r) });
  return files.map((f) => ({ path: `${r.dir}/${f.path}`, content: f.content }));
}

/** The resource a variable of an app's is about, when it is a database in the cluster on the app's own host. */
export function clusterOf(resources: readonly HostResource[], of: string, environment: MetaData, target: string): HostResource | undefined {
  return resources.find((r) => r.kind === "postgres" && nodeAddress(r.node) === of && r.environment === environment && r.on.target === target);
}
