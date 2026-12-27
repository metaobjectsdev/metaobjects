import type { MetaDataTypeProvider } from "../../provider.js";
import type { TypeRegistry } from "../../registry.js";
import { applyProviderDefinition } from "../../provider-data.js";
import { RENAMES_PROVIDER_ID } from "./renames-constants.js";
import { RENAMES_DEFINITION } from "./renames-definition.embedded.js";

export const renamesProvider: MetaDataTypeProvider = {
  id: RENAMES_PROVIDER_ID,
  dependencies: ["metaobjects-core-types"],
  description: "The rename record: the universal @renamedFrom attribute, accepted on every metatype.",
  registerTypes(registry: TypeRegistry): void {
    applyProviderDefinition(registry, RENAMES_DEFINITION, {});
  },
};
