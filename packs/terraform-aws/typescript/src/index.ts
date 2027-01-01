/**
 * @metaobjectsdev/pack-terraform-aws — the terraform-aws pack (ADR-0069): Terraform for AWS, for the
 * targets whose platform's `emitter` setting is `terraform`. It registers no vocabulary; it reads
 * the delivery pack's estate and the settings file.
 *
 *   import { provider as terraformAwsProvider, terraformAwsFiles } from "@metaobjectsdev/pack-terraform-aws";
 *   export default defineConfig({ providers: [..., terraformAwsProvider], generators: [terraformAwsFiles()] });
 */
import type { MetaDataTypeProvider } from "@metaobjectsdev/metadata";
import { DELIVERY_PROVIDER_ID } from "@metaobjectsdev/pack-delivery";
import { TERRAFORM_AWS_PROVIDER_ID } from "./constants.js";

export * from "./constants.js";
export { TerraformAwsError, type TerraformAwsProblem } from "./plan.js";
export { terraformAwsTree, type TerraformAwsFile } from "./files.js";
export { terraformAwsFiles, type TerraformAwsGeneratorOptions } from "./generators.js";

export const provider: MetaDataTypeProvider = {
  id: TERRAFORM_AWS_PROVIDER_ID,
  dependencies: ["metaobjects-core-types", DELIVERY_PROVIDER_ID],
  description: "Terraform for AWS: generators only, no vocabulary of its own.",
  registerTypes() {},
};
