/**
 * @metaobjectsdev/pack-railway — the railway pack (ADR-0069): Railway's `.railway/railway.ts` and
 * the scripts beside it, for the targets whose platform's `emitter` setting is `railway-ts`. It
 * registers no vocabulary; it reads the delivery pack's estate and the settings file.
 *
 *   import { provider as railwayProvider, railwayFiles } from "@metaobjectsdev/pack-railway";
 *   export default defineConfig({ providers: [..., railwayProvider], generators: [railwayFiles()] });
 */
import type { MetaDataTypeProvider } from "@metaobjectsdev/metadata";
import { DELIVERY_PROVIDER_ID } from "@metaobjectsdev/pack-delivery";
import { RAILWAY_PROVIDER_ID } from "./constants.js";

export * from "./constants.js";
export { RailwayError, type RailwayProblem } from "./plan.js";
export { cronSchedule } from "./schedule.js";
export { railwayTree, type RailwayFile } from "./files.js";
export { railwayFiles, type RailwayGeneratorOptions } from "./generators.js";

export const provider: MetaDataTypeProvider = {
  id: RAILWAY_PROVIDER_ID,
  dependencies: ["metaobjects-core-types", DELIVERY_PROVIDER_ID],
  description: "Railway: generators only, no vocabulary of its own.",
  registerTypes() {},
};
