// The systemd pack's names, one constant each. The pack registers no vocabulary: it reads the
// delivery pack's estate and core's systems vocabulary, and writes unit files and deploy scripts.

import { DEFAULT_METAOBJECTS_DIR, SETTINGS_FILE } from "@metaobjectsdev/sdk";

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

/** An app's settings this pack reads, beside the `tag` and `replicas` every platform shares. */
export const APP_SETTING_TAG = "tag";
export const APP_SETTING_REPLICAS = "replicas";
/** The command that migrates the schema, run in the new release before the swap. */
export const APP_SETTING_MIGRATE = "migrate";
/** The account a system unit runs as; without it systemd makes an unprivileged one (`DynamicUser=`). An image's units take none. */
export const APP_SETTING_USER = "user";
/** How many releases the host keeps. */
export const APP_SETTING_KEEP_RELEASES = "keepReleases";
export const DEFAULT_KEEP_RELEASES = 5;
/** The running release and the one before it, so there is always one to return to by hand. */
export const MIN_KEEP_RELEASES = 2;

/** How long a new release may take to pass its health check when `runtime.process @healthTimeoutSeconds` does not say. */
export const DEFAULT_HEALTH_TIMEOUT_SECONDS = 60;

/** How long one process has to stay up to count as healthy when it declares no health path. */
export const STEADY_SECONDS = 5;

/** The file an app's unit reads its variables from, in `<install root>/<app>/`. Whoever operates the host writes it. */
export const ENV_FILE = "app.env";
/** Variables only the migrate command reads: an owner login's password has no place in the app's environment. */
export const MIGRATE_ENV_FILE = "migrate.env";

/** In each release: what was deployed, its units and its health checks. */
export const RELEASE_DIR = ".release";
export const RELEASE_FILE = "release.env";
/** What deploy.sh writes into release.env that each process of the app has in its environment. */
export const RELEASE_VARIABLES = [
  "RELEASE_PROJECT",
  "RELEASE_APP",
  "RELEASE_ENVIRONMENT",
  "RELEASE_VERSION",
  "RELEASE_COMMIT",
  "RELEASE_REPOSITORY",
  "RELEASE_DEPLOY_COMMIT",
] as const;
/** In each release of an image that migrates: the names Docker fills from the unit's environment. */
export const MIGRATE_NAMES_FILE = "migrate.names";

/** A target leaves out its host, scope or install root, or a setting this pack reads has a value it cannot use. */
export const ERR_SYSTEMD_SETTING = "ERR_SYSTEMD_SETTING";
/** A job's schedule is not a five-field cron expression that systemd can run at exactly the same times. */
export const ERR_SYSTEMD_SCHEDULE = "ERR_SYSTEMD_SCHEDULE";
/** Two apps on one host would share a unit and a release directory. */
export const ERR_SYSTEMD_UNIT_CLASH = "ERR_SYSTEMD_UNIT_CLASH";
export type SystemdErrorCode = typeof ERR_SYSTEMD_SETTING | typeof ERR_SYSTEMD_SCHEDULE | typeof ERR_SYSTEMD_UNIT_CLASH;
