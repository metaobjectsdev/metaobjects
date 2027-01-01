import { STORE_KEY_ENV, STORE_KEY_PATH, STORE_KEY_PROJECT, STORE_PRODUCT_ENV_FILE, STORE_PRODUCT_INFISICAL } from "@metaobjectsdev/pack-config";
import { DELIVERY_SETTINGS_KEYS, STORE_KEY_READER } from "@metaobjectsdev/pack-delivery";
import { DEFAULT_METAOBJECTS_DIR, SETTINGS_FILE, type SettingsKeys } from "@metaobjectsdev/sdk";

// The settings this pack reads and the Cloudflare spellings it writes, one constant each. The
// pack registers no vocabulary: the model is the delivery pack's and core's (ADR-0070).

export const CLOUDFLARE_PROVIDER_ID = "metaobjects-cloudflare";
export const CLOUDFLARE_PACKAGE = "@metaobjectsdev/pack-cloudflare";

/** A target runs on Cloudflare when its platform's `emitter` is this. */
export const CLOUDFLARE_EMITTER = "wrangler";

/** The settings file, relative to the project root: the generator declares it as an input. */
export const SETTINGS_INPUT = `${DEFAULT_METAOBJECTS_DIR}/${SETTINGS_FILE}`;

// ── targets.<name> ────────────────────────────────────────────────────────────

/** The Cloudflare account the target's Workers and Pages projects are in. */
export const TARGET_ACCOUNT_ID = "accountId";
/** The key the deploy token is kept under, in the token's store. */
export const TARGET_TOKEN = "token";
/** The store that keeps the deploy token: one of `secrets.stores`. Absent: `secrets.default`. */
export const TARGET_TOKEN_STORE = "tokenStore";

// ── environments.<Env>.apps.<app> (and purposes.<purpose>) ────────────────────

/** The Worker's or the Pages project's name on Cloudflare. */
export const SETTING_NAME = "name";
/** `workers` or `pages`. Absent: a Pages project for an app.client with no process, else a Worker. */
export const SETTING_PRODUCT = "product";
export const PRODUCT_WORKERS = "workers";
export const PRODUCT_PAGES = "pages";
export const APP_PRODUCTS = [PRODUCT_WORKERS, PRODUCT_PAGES] as const;
export type AppProduct = (typeof APP_PRODUCTS)[number];
export const SETTING_MAIN = "main";
export const SETTING_COMPATIBILITY_DATE = "compatibilityDate";
/** Compatibility flags, separated by spaces or commas. */
export const SETTING_COMPATIBILITY_FLAGS = "compatibilityFlags";
export const SETTING_WORKERS_DEV = "workersDev";
export const SETTING_ASSETS_BINDING = "assetsBinding";
export const SETTING_NOT_FOUND = "notFound";
/** true, false, or route patterns separated by spaces or commas. */
export const SETTING_WORKER_FIRST = "workerFirst";
/** A Pages project's branch for this environment. */
export const SETTING_BRANCH = "branch";

/** Wrangler's `assets.not_found_handling` values. */
export const NOT_FOUND_VALUES = ["single-page-application", "404-page", "none"] as const;

// ── resources.<resource>, environments.<Env>.provisions.<provision> ───────────

export const SETTING_RESOURCE_PRODUCT = "product";
export const SETTING_DATABASE_NAME = "databaseName";
export const SETTING_DATABASE_ID = "databaseId";
export const SETTING_MIGRATIONS_DIR = "migrationsDir";
export const SETTING_NAMESPACE_ID = "namespaceId";
export const SETTING_BUCKET = "bucket";
export const SETTING_QUEUE = "queue";

/** The products this pack binds a Worker to, by the resource kind each keeps. */
export const PRODUCT_D1 = "cloudflare-d1";
export const PRODUCT_KV = "cloudflare-kv";
export const PRODUCT_R2 = "cloudflare-r2";
export const PRODUCT_QUEUES = "cloudflare-queues";

// ── errors ────────────────────────────────────────────────────────────────────

/** A target key, a setting or a name Cloudflare would refuse. */
export const ERR_CLOUDFLARE_SETTING = "ERR_CLOUDFLARE_SETTING";
/** A schedule a Cron Trigger cannot keep as the model means it. */
export const ERR_CLOUDFLARE_SCHEDULE = "ERR_CLOUDFLARE_SCHEDULE";
/** Two things would be one Worker, one Pages project, one directory or one skill. */
export const ERR_CLOUDFLARE_NAME_CLASH = "ERR_CLOUDFLARE_NAME_CLASH";
/** An app relies on a consume grant without an app.job declaring @onMessages for its queue. */
export const ERR_CLOUDFLARE_TRIGGER = "ERR_CLOUDFLARE_TRIGGER";
/** An app whose role is granted a volume: a Worker or a Pages project has no disk that lasts. */
export const ERR_CLOUDFLARE_VOLUME = "ERR_CLOUDFLARE_VOLUME";

// ── wrangler and the deploy token ─────────────────────────────────────────────

/** What Wrangler reads the account from. */
export const ACCOUNT_ID_VARIABLE = "CLOUDFLARE_ACCOUNT_ID";
/** What Wrangler reads the token from; the runner sets it from the target's deploy token. */
export const API_TOKEN_VARIABLE = "CLOUDFLARE_API_TOKEN";
/** The global-key variables Wrangler would prefer over a token: the runner unsets them. */
export const GLOBAL_KEY_VARIABLES: readonly string[] = ["CLOUDFLARE_EMAIL", "CLOUDFLARE_API_KEY"];
/** What the runner clears before it sets the store's token: the global key, and any token the shell holds. */
export const CLEARED_VARIABLES: readonly string[] = [...GLOBAL_KEY_VARIABLES, API_TOKEN_VARIABLE, ACCOUNT_ID_VARIABLE];

/** What a Worker reads its own version, and the version's tag, from. Cloudflare's name for it in its own examples. */
export const VERSION_METADATA_BINDING = "CF_VERSION_METADATA";
/** The most bytes Cloudflare keeps as a version's tag (https://developers.cloudflare.com/api/workers/versions/methods/create/). */
export const VERSION_TAG_BYTES = 100;

/** The `wrangler` npm package version the generated file and scripts were written against, and that the scripts pin. */
export const WRANGLER_VERSION = "4.168.0";
/** Where the generated file points editors for Wrangler's JSON schema, from the repository root. */
export const WRANGLER_SCHEMA_REF = "node_modules/wrangler/config-schema.json";

/** The two environments a Pages project has, each with its own secrets: what `pages secret put|list --env` takes. */
export const PAGES_ENV_PRODUCTION = "production";
export const PAGES_ENV_PREVIEW = "preview";
export type PagesEnvironment = typeof PAGES_ENV_PRODUCTION | typeof PAGES_ENV_PREVIEW;

/** The files of one Worker's or Pages project's directory (`deploy/<platform>/<site>/`). */
export const FILE_WRANGLER = "wrangler.jsonc";
export const FILE_RUNNER = "wrangler.sh";
export const FILE_DEPLOY = "deploy.sh";
export const FILE_DOCTOR = "doctor.sh";
export const FILE_SYNC_SECRETS = "sync-secrets.sh";
/** Per platform, beside the sites. */
export const FILE_UNEXPRESSED = "unexpressed.md";

/** Settings keys this pack reads, declared once for `meta verify` (`Generator.settingsKeys`). */
export const CLOUDFLARE_SETTINGS_KEYS: SettingsKeys = {
  emitter: CLOUDFLARE_EMITTER,
  target: [TARGET_ACCOUNT_ID, TARGET_TOKEN, TARGET_TOKEN_STORE],
  app: [
    ...(DELIVERY_SETTINGS_KEYS.app ?? []),
    SETTING_NAME,
    SETTING_PRODUCT,
    SETTING_MAIN,
    SETTING_COMPATIBILITY_DATE,
    SETTING_COMPATIBILITY_FLAGS,
    SETTING_WORKERS_DEV,
    SETTING_ASSETS_BINDING,
    SETTING_NOT_FOUND,
    SETTING_WORKER_FIRST,
    SETTING_BRANCH,
  ],
  resource: [
    ...(DELIVERY_SETTINGS_KEYS.resource ?? []),
    SETTING_RESOURCE_PRODUCT,
    SETTING_DATABASE_NAME,
    SETTING_DATABASE_ID,
    SETTING_MIGRATIONS_DIR,
    SETTING_NAMESPACE_ID,
    SETTING_BUCKET,
    SETTING_QUEUE,
  ],
  stores: { [STORE_PRODUCT_INFISICAL]: [STORE_KEY_PROJECT, STORE_KEY_ENV, STORE_KEY_READER], [STORE_PRODUCT_ENV_FILE]: [STORE_KEY_PATH, STORE_KEY_READER] },
};
