/**
 * @metaobjectsdev/pack-cloudflare — the cloudflare pack (ADR-0069): a Worker's `wrangler.jsonc`, a
 * Pages project's deploy, and the scripts beside them, for the apps placed on a target whose
 * platform's `emitter` setting is `wrangler`. It registers no vocabulary; it reads the delivery
 * pack's estate and the settings file.
 *
 *   import { provider as cloudflareProvider, cloudflareFiles } from "@metaobjectsdev/pack-cloudflare";
 *   export default defineConfig({ providers: [..., cloudflareProvider], generators: [cloudflareFiles()] });
 */
import type { MetaDataTypeProvider } from "@metaobjectsdev/metadata";
import { DELIVERY_PROVIDER_ID } from "@metaobjectsdev/pack-delivery";
import { CLOUDFLARE_PROVIDER_ID } from "./constants.js";

export * from "./constants.js";
export { CloudflareError, cloudflareSites, type CloudflareProblem, type Site, type SiteEnvironment } from "./plan.js";
export { parseGeneratedJsonc } from "./wrangler.js";
export { cloudflareTree, type CloudflareFile } from "./files.js";
export { cloudflareFiles, type CloudflareGeneratorOptions } from "./generators.js";

export const provider: MetaDataTypeProvider = {
  id: CLOUDFLARE_PROVIDER_ID,
  dependencies: ["metaobjects-core-types", DELIVERY_PROVIDER_ID],
  description: "Cloudflare Workers and Pages: generators only, no vocabulary of its own.",
  registerTypes() {},
};
