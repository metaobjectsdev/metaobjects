// The compose pack's names, one constant each. The pack registers no vocabulary: it reads the
// delivery pack's estate and core's systems vocabulary, and writes Docker Compose projects.

import { DELIVERY_SETTINGS_KEYS, LOADED_STORE_KEYS, LOAD_KEYS_SECONDS, SETTING_HOST_PATH } from "@metaobjectsdev/pack-delivery";
import { DEFAULT_METAOBJECTS_DIR, SETTINGS_FILE, type SettingsKeys } from "@metaobjectsdev/sdk";

export const COMPOSE_PROVIDER_ID = "metaobjects-compose";

/** The package the generated files name as their writer. */
export const COMPOSE_PACKAGE = "@metaobjectsdev/pack-compose";

/** A platform's `emitter` setting that hands its targets to this pack. */
export const COMPOSE_EMITTER = "compose";

/** The settings file, relative to the project root: a generator input and the files' named source. */
export const SETTINGS_INPUT = `${DEFAULT_METAOBJECTS_DIR}/${SETTINGS_FILE}`;

/** Compose projects would clash: two services of one project sharing a name, two projects sharing a directory, or one variable holding two values. Also a name no service or script can carry. */
export const ERR_COMPOSE_SERVICE_CLASH = "ERR_COMPOSE_SERVICE_CLASH";

/** A volume cannot be mounted as the settings have it: they name a product for it, or a `hostPath` this pack cannot use, or it is kept on another target than its app. */
export const ERR_COMPOSE_VOLUME = "ERR_COMPOSE_VOLUME";

/** An app cannot load its own keys here, as `loadKeys` in the settings asks: it has no command to start, or its key store cannot be asked from a container. */
export const ERR_COMPOSE_KEYS = "ERR_COMPOSE_KEYS";

/** The products this pack starts, by kind: the settings name one (`resourceDefaults.<platform>.<kind>.product`). */
export const PRODUCT_POSTGRES = "postgres";
export const PRODUCT_VALKEY = "valkey";

/** Where each product listens, inside the project's network. */
export const POSTGRES_PORT = 5432;
export const VALKEY_PORT = 6379;

/** PostgreSQL 18's image keeps its data one level up from the older images' PGDATA. */
export const POSTGRES_DATA_DIR_SINCE = 18;

/** The profile a job's service is in: `docker compose up` leaves it alone, `docker compose run` starts it. */
export const JOBS_PROFILE = "jobs";

/**
 * The file a throwaway test environment (`purpose: test`, `lifespan: ephemeral`) gets beside its
 * compose.yaml, and what sets its project's name apart from the standing one's.
 */
export const COMPOSE_TEST_FILE = "compose.test.yaml";
export const TEST_PROJECT_SUFFIX = "-test";

/** The most memory each database, cache or volume of a test stack may fill (a tmpfs `size`). */
export const TEST_DATA_CAP = "2g";

/** The oldest PostgreSQL provision.sh runs on: psql's `\getenv` arrived in 15. */
export const POSTGRES_SINCE = 15;

/** The release variables deploy.sh reads from the checkout; the other three are the model's. */
export const CHECKOUT_VARIABLES = ["RELEASE_VERSION", "RELEASE_COMMIT", "RELEASE_REPOSITORY", "RELEASE_DEPLOY_COMMIT"] as const;

/** How long a deployment may take to pass a process's health check when `runtime.process @healthTimeoutSeconds` does not say: the systemd pack's. */
export const DEFAULT_HEALTH_TIMEOUT_SECONDS = 60;

/** How long a process has to stay up to count as healthy when it declares no page to ask: the systemd pack's. */
export const STEADY_SECONDS = 5;

/** The same for a process that loads its keys first: one that still waits for a silent key store does not count as up. */
export const STEADY_LOADING_SECONDS = LOAD_KEYS_SECONDS + STEADY_SECONDS;

/** The only address a process's port is published on: Docker's own firewall rules would open any other to the network. */
export const LOOPBACK = "127.0.0.1";

/** Settings keys this pack reads, declared once for `meta verify` (`Generator.settingsKeys`). */
export const TARGET_HOST = "host";
export const APP_SETTING_REPLICAS = "replicas";
export const STORE_ENV_FILE = "env-file";
export const STORE_KEY_PATH = "path";

export const COMPOSE_SETTINGS_KEYS: SettingsKeys = {
  emitter: COMPOSE_EMITTER,
  target: [TARGET_HOST],
  app: [...(DELIVERY_SETTINGS_KEYS.app ?? []), APP_SETTING_REPLICAS],
  resource: [...(DELIVERY_SETTINGS_KEYS.resource ?? []), SETTING_HOST_PATH],
  stores: LOADED_STORE_KEYS,
};
