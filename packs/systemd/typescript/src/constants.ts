// The systemd pack's names, one constant each. The pack registers no vocabulary: it reads the
// delivery pack's estate and core's systems vocabulary, and writes unit files and deploy scripts.

import { DELIVERY_SETTINGS_KEYS, LOADED_STORE_KEYS, LOAD_KEYS_SECONDS, SETTING_HOST_PATH } from "@metaobjectsdev/pack-delivery";
import {
  DEFAULT_METAOBJECTS_DIR,
  SETTINGS_FILE,
  SETTING_BACKUP_DAYS,
  SETTING_BACKUP_SCHEDULE,
  type SettingsKeys,
} from "@metaobjectsdev/sdk";

export const SYSTEMD_PROVIDER_ID = "metaobjects-systemd";

/** The package the generated files name as their writer. */
export const SYSTEMD_PACKAGE = "@metaobjectsdev/pack-systemd";

/** A platform's `emitter` setting that hands its targets to this pack. */
export const SYSTEMD_EMITTER = "systemd";

/** The settings file, relative to the project root: a generator input and the files' named source. */
export const SETTINGS_INPUT = `${DEFAULT_METAOBJECTS_DIR}/${SETTINGS_FILE}`;

/** What a target on this platform states: `targets.<name>.host`, `.scope` and `.installRoot`. None has a default. */
export const TARGET_HOST = "host";
export const TARGET_SCOPE = "scope";
export const TARGET_INSTALL_ROOT = "installRoot";

/** The `host` that means the machine deploy.sh runs on. */
export const HOST_LOCAL = "local";

/** Whose service manager runs the units: the machine's (root installs them) or one user's (no root). */
export const SCOPES = ["system", "user"] as const;
export type Scope = (typeof SCOPES)[number];

/** The default time zone of a job's schedule when `@timeZone` is absent. */
export const DEFAULT_TIME_ZONE = "UTC";

/** What `systemdFiles()` writes: the whole host tree, every app's `.service` and `.timer` units alone, or only those of scheduled jobs. */
export const WRITE_TREE = "tree";
export const WRITE_UNITS = "units";
export const WRITE_JOB_UNITS = "job-units";
export type SystemdWriteMode = typeof WRITE_TREE | typeof WRITE_UNITS | typeof WRITE_JOB_UNITS;

/** An app's settings this pack reads, beside the `tag` and `replicas` every platform shares. */
export const APP_SETTING_TAG = "tag";
export const APP_SETTING_REPLICAS = "replicas";
/** The command that migrates the schema, run in the new release before the swap. */
export const APP_SETTING_MIGRATE = "migrate";
/** Scripts of the application's repository, in order with spaces between, run before and after that command (`migrate-steps.ts`). */
export const APP_SETTING_BEFORE_MIGRATE = "beforeMigrate";
export const APP_SETTING_AFTER_MIGRATE = "afterMigrate";
/** Commands that print the names of database changes, one a line: what the database has, and what a release knows. */
export const APP_SETTING_APPLIED_MIGRATIONS = "appliedMigrations";
export const APP_SETTING_KNOWN_MIGRATIONS = "knownMigrations";
/** How long either command may take, so that a key store or database that does not answer never holds up a rollback for good. */
export const LIST_MIGRATIONS_SECONDS = 120;
/** The account a system unit runs as; without it systemd makes an unprivileged one (`DynamicUser=`). An image's units take none. */
export const APP_SETTING_USER = "user";
/** How many releases the host keeps. */
export const APP_SETTING_KEEP_RELEASES = "keepReleases";
export const DEFAULT_KEEP_RELEASES = 5;
/** The running release and the one before it, so there is always one to return to by hand. */
export const MIN_KEEP_RELEASES = 2;

/** What the settings add to an app's units. Each is off unless it is set (`service-settings.ts`). */
/** Private files systemd hands to the app: `<name>:<file>`, with spaces between. */
export const APP_SETTING_LOAD_CREDENTIALS = "loadCredentials";
/** A standard set of what the process may not do. */
export const APP_SETTING_LOCKDOWN = "lockdown";
/** Single protections, `<Directive>=<value>; ...`: added to `lockdown`, or in place of its own of that name. */
export const APP_SETTING_PROTECTIONS = "protections";
export const APP_SETTING_MEMORY_MAX = "memoryMax";
export const APP_SETTING_MEMORY_HIGH = "memoryHigh";
/** How long systemd waits before it starts a process again, and when it gives up. */
export const APP_SETTING_RESTART_SECONDS = "restartSeconds";
export const APP_SETTING_RESTART_LIMIT_COUNT = "restartLimitCount";
export const APP_SETTING_RESTART_LIMIT_SECONDS = "restartLimitSeconds";
/** Units of the same machine to start after, such as its database's. */
export const APP_SETTING_START_AFTER = "startAfter";
/** A job that repeats at an interval, counted from the start of its last run. */
export const APP_SETTING_REPEAT_EVERY = "repeatEvery";
export const APP_SETTING_REPEAT_FIRST_AFTER = "repeatFirstAfter";
/** Makes up a scheduled run that was missed while the host was off. */
export const APP_SETTING_CATCH_UP_MISSED = "catchUpMissed";
/** An app that is not in a release directory: where it is, and the file its variables are in. */
export const APP_SETTING_WORKING_DIRECTORY = "workingDirectory";
export const APP_SETTING_ENVIRONMENT_FILE = "environmentFile";

/** How long systemd waits before it starts a process again. Five starts in ten seconds are its own limit, so one that loads keys waits longer. */
export const DEFAULT_RESTART_SECONDS = 2;
export const DEFAULT_RESTART_LOADING_SECONDS = 5;

/** How long a new release may take to pass its health check when `runtime.process @healthTimeoutSeconds` does not say. */
export const DEFAULT_HEALTH_TIMEOUT_SECONDS = 60;

/** How long one process has to stay up to count as healthy when it declares no health path. */
export const STEADY_SECONDS = 5;

/** The same for a process that loads its keys first: one that still waits for a silent key store does not count as up. */
export const STEADY_LOADING_SECONDS = LOAD_KEYS_SECONDS + STEADY_SECONDS;

/** The file an app's unit reads its variables from, in `<install root>/<app>/`. Whoever operates the host writes it. */
export const ENV_FILE = "app.env";
/** Variables only the migrate command reads: an owner login's password has no place in the app's environment. */
export const MIGRATE_ENV_FILE = "migrate.env";

/** In each release: what was deployed, its units and its health checks. */
export const RELEASE_DIR = ".release";
export const RELEASE_FILE = "release.env";
/** Beside it: which source, version and model the release was built from. `stamp.sh show file` prints it. */
export const BUILD_INFO_FILE = "build-info.json";
/** What deploy.sh writes into release.env that each process of the app has in its environment. */
export { RELEASE_VARIABLES } from "@metaobjectsdev/pack-delivery";
/** In each release of an image that migrates: the names Docker fills from the unit's environment. */
export const MIGRATE_NAMES_FILE = "migrate.names";
/** In each release whose settings name scripts around the migration: the order, the unit and the path of each. */
export const MIGRATE_STEPS_FILE = "migrate.steps";
/** In each release on the host: the database changes it knows, and the ones the database had when it was last asked. */
export const KNOWN_MIGRATIONS_FILE = "migrations.known";
export const APPLIED_MIGRATIONS_FILE = "migrations.applied";
/** Beside them: what a release from before the settings knows could not be found out, and must not be guessed later. */
export const UNKNOWN_MIGRATIONS_FILE = "migrations.unknown";
/** In each release: the processes control.sh acts on, with their units and stop times. */
export const PROCESSES_FILE = "processes";
/** In a release that was healthy when it was last deployed: rollback.sh goes back to these. */
export const PASSED_FILE = "passed";
/** In a release rollback.sh does not choose by itself: one a rollback left, or one started and not yet healthy. */
export const LEFT_FILE = "left";
/** In a release with a process marked `@pausable`: the units a pause holds, one a line. */
export const PAUSABLE_FILE = "pausable";
/** In an app's directory on the host while it is paused, beside its releases: since when, by whom, and the units held. */
export const PAUSED_FILE = "paused";

/**
 * A resource kept on a host target (plan row HS3). `product` is the settings' (`resourceDefaults`,
 * `resources`): `postgres` is a database in the PostgreSQL cluster already running on the host,
 * `sqlite` a database file; a `resource.volume` is a directory. None of them installs a server.
 */
export const PRODUCT_POSTGRES = "postgres";
export const PRODUCT_SQLITE = "sqlite";
/** The provisioning SQL grants with INHERIT and SET, which PostgreSQL 16 added. */
export const POSTGRES_PROVISION_SINCE = 16;
/** The cluster's port: a host may run several. */
export const RESOURCE_SETTING_PORT = "port";
export const DEFAULT_POSTGRES_PORT = 5432;
/** The cluster's administrator: the account psql runs as over the local socket, and the role it connects as. */
export const RESOURCE_SETTING_ADMIN = "admin";
export const DEFAULT_POSTGRES_ADMIN = "postgres";
/** When a volume or SQLite file is backed up: a five-field cron expression in UTC, as a timer. */
export const RESOURCE_SETTING_BACKUP_SCHEDULE = SETTING_BACKUP_SCHEDULE;
export const DEFAULT_BACKUP_SCHEDULE = "0 3 * * *";
/** How many days backups are kept of each resource: scheduled ones, and a database's dumps before a migration. 0 turns backups off. */
export const RESOURCE_SETTING_BACKUP_DAYS = SETTING_BACKUP_DAYS;
export const DEFAULT_BACKUP_DAYS = 7;
/** The account that owns a volume's or SQLite file's directory, on system units. */
export const RESOURCE_SETTING_USER = "user";
/** Where an app on the host reaches the cluster: over TCP on the loopback address, as a password login. */
export const LOOPBACK = "127.0.0.1";
/** In a resource's directory on the host: what it keeps, its backups, and the script that makes one. */
export const DATA_DIR = "data";
export const BACKUPS_DIR = "backups";
export const BACKUP_SCRIPT = "backup.sh";

/** A target leaves out its host, scope or install root, or a setting this pack reads has a value it cannot use. */
export const ERR_SYSTEMD_SETTING = "ERR_SYSTEMD_SETTING";
/** A job's schedule is not a five-field cron expression that systemd can run at exactly the same times. */
export const ERR_SYSTEMD_SCHEDULE = "ERR_SYSTEMD_SCHEDULE";
/** Two apps on one host would share a unit and a release directory. */
export const ERR_SYSTEMD_UNIT_CLASH = "ERR_SYSTEMD_UNIT_CLASH";
/** A name in the model is one a unit or a script cannot carry. */
export const ERR_SYSTEMD_NAME = "ERR_SYSTEMD_NAME";
export type SystemdErrorCode = typeof ERR_SYSTEMD_NAME | typeof ERR_SYSTEMD_SETTING | typeof ERR_SYSTEMD_SCHEDULE | typeof ERR_SYSTEMD_UNIT_CLASH;

/** Settings keys this pack reads, declared once for `meta verify` (`Generator.settingsKeys`). */
export const SYSTEMD_SETTINGS_KEYS: SettingsKeys = {
  emitter: SYSTEMD_EMITTER,
  target: [TARGET_HOST, TARGET_SCOPE, TARGET_INSTALL_ROOT],
  app: [
    ...(DELIVERY_SETTINGS_KEYS.app ?? []),
    APP_SETTING_TAG,
    APP_SETTING_REPLICAS,
    APP_SETTING_MIGRATE,
    APP_SETTING_BEFORE_MIGRATE,
    APP_SETTING_AFTER_MIGRATE,
    APP_SETTING_APPLIED_MIGRATIONS,
    APP_SETTING_KNOWN_MIGRATIONS,
    APP_SETTING_USER,
    APP_SETTING_KEEP_RELEASES,
    APP_SETTING_LOAD_CREDENTIALS,
    APP_SETTING_LOCKDOWN,
    APP_SETTING_PROTECTIONS,
    APP_SETTING_MEMORY_MAX,
    APP_SETTING_MEMORY_HIGH,
    APP_SETTING_RESTART_SECONDS,
    APP_SETTING_RESTART_LIMIT_COUNT,
    APP_SETTING_RESTART_LIMIT_SECONDS,
    APP_SETTING_START_AFTER,
    APP_SETTING_REPEAT_EVERY,
    APP_SETTING_REPEAT_FIRST_AFTER,
    APP_SETTING_CATCH_UP_MISSED,
    APP_SETTING_WORKING_DIRECTORY,
    APP_SETTING_ENVIRONMENT_FILE,
  ],
  resource: [
    ...(DELIVERY_SETTINGS_KEYS.resource ?? []),
    RESOURCE_SETTING_PORT,
    RESOURCE_SETTING_ADMIN,
    RESOURCE_SETTING_BACKUP_SCHEDULE,
    RESOURCE_SETTING_BACKUP_DAYS,
    RESOURCE_SETTING_USER,
    SETTING_HOST_PATH,
  ],
  stores: LOADED_STORE_KEYS,
};
