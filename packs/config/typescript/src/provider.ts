/**
 * The config pack's provider (ADR-0069): an independent pack, outside the default bundle.
 * A project opts in by naming it (`defineConfig({ providers: [configProvider] })`).
 *
 * It owns `object.settings` and adds the optional `@envName` and `@phase` attributes to every field
 * subtype registered when it is composed (`@secret` was promoted to core). Leave it out and these
 * settings-only symbols are unknown to the loader, which refuses a model that uses them by name.
 */
import { MetaObject, TYPE_OBJECT, type MetaDataTypeProvider } from "@metaobjectsdev/metadata";
import { CONFIG_DEFINITION } from "./config-definition.embedded.js";
import { CONFIG_PROVIDER_ID, OBJECT_SUBTYPE_SETTINGS } from "./constants.js";
import { registerDefinition } from "./definition.js";

export const configProvider: MetaDataTypeProvider = {
  id: CONFIG_PROVIDER_ID,
  // After core-types: `field.*` in the definition's `extends` means the field subtypes
  // registered by then.
  dependencies: ["metaobjects-core-types"],
  description:
    "Settings and secrets (config pack): object.settings, @envName / @phase on fields.",
  registerTypes(registry) {
    registerDefinition(registry, CONFIG_DEFINITION, {
      [`${TYPE_OBJECT}.${OBJECT_SUBTYPE_SETTINGS}`]: (typeId, name) => new MetaObject(typeId, name),
    });
  },
};
