/** The config pack's metamodel strings: one definition each (the project's constants rule). */

/** The provider id; pack.json's `id`. */
export const CONFIG_PROVIDER_ID = "metaobjects-config";

export const OBJECT_SUBTYPE_SETTINGS = "settings";

/** On an `app.*`: the concrete `object.settings` groups the application reads. */
export const APP_ATTR_SETTINGS = "settings";

/** The secret-store product `.keys-axi.toml` is written for, and the keys of such a store in `secrets.stores`. */
export const STORE_PRODUCT_INFISICAL = "infisical";
export const STORE_KEY_PROJECT = "project";
export const STORE_KEY_ENV = "env";

export { FIELD_ATTR_SECRET } from "@metaobjectsdev/metadata";
export const FIELD_ATTR_ENV_NAME = "envName";
export const FIELD_ATTR_PHASE = "phase";

export const PHASE_RUNTIME = "runtime";
export const PHASE_BUILD = "build";
export const PHASES = [PHASE_RUNTIME, PHASE_BUILD] as const;
export type Phase = (typeof PHASES)[number];

/** What an environment variable name may be: upper case, digits and underscores, no leading digit. */
export const ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/;
