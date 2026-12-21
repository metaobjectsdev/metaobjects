/**
 * The files pack's provider (ADR-0069): an independent pack, outside the default bundle.
 * A project opts in by naming it (`defineConfig({ providers: [filesProvider] })`).
 *
 * Adds optional `@fileKey`, per-subtype `@fileFormat`, and `@fileListFormat` attributes to
 * core `field.*` subtypes. Leave it out and all three are unknown to the loader in strict mode.
 */
import type { MetaDataTypeProvider } from "@metaobjectsdev/metadata";
import { FILES_PROVIDER_ID } from "./constants.js";
import { registerDefinition } from "./definition.js";
import { FILES_DEFINITION } from "./files-definition.embedded.js";

export const filesProvider: MetaDataTypeProvider = {
  id: FILES_PROVIDER_ID,
  // After core-types: `field.*` in the definition's `extends` means the field subtypes
  // registered by then.
  dependencies: ["metaobjects-core-types"],
  description:
    "Local and record file codecs (files pack): @fileKey, per-subtype @fileFormat and @fileListFormat on fields.",
  registerTypes(registry) {
    registerDefinition(registry, FILES_DEFINITION);
  },
};
