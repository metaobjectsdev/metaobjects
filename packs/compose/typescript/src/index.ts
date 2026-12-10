/**
 * @metaobjectsdev/pack-compose — the compose pack (ADR-0069): Docker Compose for the targets
 * whose platform's `emitter` setting is `compose`, one site per project (design slice 8, part 1).
 * It registers no vocabulary; it reads the delivery pack's estate and the settings file.
 *
 *   import { provider as composeProvider, composeFiles } from "@metaobjectsdev/pack-compose";
 *   export default defineConfig({ providers: [..., composeProvider], generators: [composeFiles()] });
 */
import type { MetaDataTypeProvider } from "@metaobjectsdev/metadata";
import { DELIVERY_PROVIDER_ID } from "@metaobjectsdev/pack-delivery";
import { COMPOSE_PROVIDER_ID } from "./constants.js";

export * from "./constants.js";
export { ComposeError, composeTree, keyVariable, type ComposeFile } from "./compose.js";
export { SETTINGS_INPUT, composeFiles, type ComposeGeneratorOptions } from "./generators.js";

export const provider: MetaDataTypeProvider = {
  id: COMPOSE_PROVIDER_ID,
  dependencies: ["metaobjects-core-types", DELIVERY_PROVIDER_ID],
  description: "Docker Compose, one site: generators only, no vocabulary of its own.",
  registerTypes() {},
};
