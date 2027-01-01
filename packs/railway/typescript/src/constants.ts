import { STORE_KEY_ENV, STORE_KEY_PATH, STORE_KEY_PROJECT, STORE_PRODUCT_ENV_FILE, STORE_PRODUCT_INFISICAL } from "@metaobjectsdev/pack-config";
import { DELIVERY_SETTINGS_KEYS, RESTART_ALWAYS, RESTART_NEVER, RESTART_ON_FAILURE, STORE_KEY_READER } from "@metaobjectsdev/pack-delivery";
import { DEFAULT_METAOBJECTS_DIR, SETTINGS_FILE, type SettingsKeys } from "@metaobjectsdev/sdk";

// The settings this pack reads and the Railway spellings it writes, one constant each. The pack
// registers no vocabulary: the model is the delivery pack's.

export const RAILWAY_PROVIDER_ID = "metaobjects-railway";
export const RAILWAY_PACKAGE = "@metaobjectsdev/pack-railway";

/** A target runs on Railway when its platform's `emitter` is this. */
export const RAILWAY_EMITTER = "railway-ts";

/** The settings file, relative to the project root: the generator declares it as an input. */
export const SETTINGS_INPUT = `${DEFAULT_METAOBJECTS_DIR}/${SETTINGS_FILE}`;

/** `targets.<name>` keys: the Railway project, its region, and the name this file manages its services under. */
export const TARGET_PROJECT = "project";
export const TARGET_REGION = "region";
export const TARGET_PARTIAL = "partial";

/** `environments.<Env>.apps.<app>` keys; `service` is also a key of `resources.<resource>`. */
export const SETTING_SERVICE = "service";
export const SETTING_TAG = "tag";
export const SETTING_REPLICAS = "replicas";
export const SETTING_GITHUB_REPO = "githubRepo";
export const SETTING_BRANCH = "branch";
export const SETTING_CHECK_SUITES = "checkSuites";
export const SETTING_PRODUCT = "product";
export const SETTING_VERSION = "version";
/** The size of a Railway volume, in megabytes (`volume(name, { sizeMB })`). */
export const SETTING_SIZE_MB = "sizeMB";
/** How Railway gets an app's code: from its GitHub repository (`repo`), or uploaded by deploy.sh (`upload`). */
export const SETTING_SOURCE = "source";
export const SOURCE_REPO = "repo";
export const SOURCE_UPLOAD = "upload";
export const SOURCES = [SOURCE_REPO, SOURCE_UPLOAD] as const;
export type SourceSetting = (typeof SOURCES)[number];

/** The databases Railway keeps that this pack declares; any other product is kept elsewhere. */
export const PRODUCT_RAILWAY_POSTGRES = "railway-postgres";
export const PRODUCT_RAILWAY_REDIS = "railway-redis";

/** The secret store that is Railway itself: a variable set to be sealed, whose value nobody reads back. */
export const STORE_PRODUCT_RAILWAY = "railway-sealed-variables";

/** A target key, a setting or a name Railway would refuse. */
export const ERR_RAILWAY_SETTING = "ERR_RAILWAY_SETTING";
/** A schedule Railway cannot keep. */
export const ERR_RAILWAY_SCHEDULE = "ERR_RAILWAY_SCHEDULE";
/** Two things would be one service, one environment or one skill. */
export const ERR_RAILWAY_NAME_CLASH = "ERR_RAILWAY_NAME_CLASH";

/** A volume used in a way Railway has no form for: by two apps, two on one app, or by several copies. */
export const ERR_RAILWAY_VOLUME = "ERR_RAILWAY_VOLUME";

/** Railway starts scheduled runs at least this many minutes apart (docs.railway.com/cron-jobs). */
export const MIN_CRON_MINUTES = 5;

/** The `railway` npm package version the generated file and scripts were written against. */
export const RAILWAY_SDK_VERSION = "3.17.0";

/** The module the generated file imports the DSL from. */
export const RAILWAY_IAC_MODULE = "railway/iac";

/** A Railway named partial: 1 to 64 of `a-z A-Z 0-9 . _ -` (Railway's IaC page). */
export const PARTIAL_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/** `owner/name`, as GitHub spells a repository. */
export const GITHUB_REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/;

/** The values of Railway's `deploy.restartPolicyType`. */
export type RestartPolicyType = "ALWAYS" | "ON_FAILURE" | "NEVER";

/** `runtime.process @restart` → Railway's `deploy.restartPolicyType`. */
export const RESTART_POLICY: Readonly<Record<string, RestartPolicyType>> = {
  [RESTART_ALWAYS]: "ALWAYS",
  [RESTART_ON_FAILURE]: "ON_FAILURE",
  [RESTART_NEVER]: "NEVER",
};

/** The variable Railway's own databases give for each output of the names contract. */
export const DATABASE_OUTPUTS = {
  postgres: { host: "PGHOST", port: "PGPORT" },
  redis: { host: "REDISHOST", port: "REDISPORT", username: "REDISUSER", password: "REDISPASSWORD" },
} as const;

/** Railway's variable for a service's address inside its project. */
export const RAILWAY_PRIVATE_DOMAIN = "RAILWAY_PRIVATE_DOMAIN";
/** Runs an image that sets another account as root, which owns a mounted volume (docs.railway.com/volumes/reference). */
export const RAILWAY_RUN_UID = "RAILWAY_RUN_UID";
/** The commit of the running deployment; set only when a push to GitHub started it. */
export const RAILWAY_GIT_COMMIT_SHA = "RAILWAY_GIT_COMMIT_SHA";

/** The files of one project's directory (`deploy/<platform>/<project>/`). */
export const FILE_RAILWAY_TS = ".railway/railway.ts";
export const FILE_DEPLOY = "deploy.sh";
export const FILE_DOCTOR = "doctor.sh";
export const FILE_PROVISION = "provision.sh";
export const FILE_SYNC_SECRETS = "sync-secrets.sh";
/** Per platform, beside the projects. */
export const FILE_UNEXPRESSED = "unexpressed.md";

/** Settings keys this pack reads, declared once for `meta verify` (`Generator.settingsKeys`). */
export const RAILWAY_SETTINGS_KEYS: SettingsKeys = {
  emitter: RAILWAY_EMITTER,
  target: [TARGET_PROJECT, TARGET_REGION, TARGET_PARTIAL],
  app: [
    ...(DELIVERY_SETTINGS_KEYS.app ?? []),
    SETTING_SERVICE,
    SETTING_TAG,
    SETTING_REPLICAS,
    SETTING_GITHUB_REPO,
    SETTING_BRANCH,
    SETTING_CHECK_SUITES,
    SETTING_SOURCE,
  ],
  resource: [...(DELIVERY_SETTINGS_KEYS.resource ?? []), SETTING_PRODUCT, SETTING_VERSION, SETTING_SERVICE, SETTING_SIZE_MB],
  stores: { [STORE_PRODUCT_INFISICAL]: [STORE_KEY_PROJECT, STORE_KEY_ENV, STORE_KEY_READER], [STORE_PRODUCT_ENV_FILE]: [STORE_KEY_PATH, STORE_KEY_READER] },
};
