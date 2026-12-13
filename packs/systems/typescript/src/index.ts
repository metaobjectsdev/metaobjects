// @metaobjectsdev/pack-systems: what is left of the systems pack (ADR-0069 independent pack).
//
// Core registers the systems vocabulary (ADR-0070), and the loader resolves `System.child`
// references itself. This pack holds only what the Cloudflare emitter still
// reads: the product resource kinds (`resource.database`, `.bucket`, `.keyvalue`),
// `@engine` and `@managedBy` on resources, and `@needs` and `@settings` on apps.
// Plan row CF moves that pack onto core's kinds, grants and settings, and removes this one. `@needs` is resolved by the loader through the reference
// facet; this module only registers the definition.

import {
  MetaData,
  SYSTEMS_CORE_PROVIDER_ID,
  applyProviderDefinition,
  type FactoryMap,
  type MetaDataTypeProvider,
  type ProviderDefinition,
  type TypeId,
  type TypeRegistry,
} from "@metaobjectsdev/metadata";
import definition from "../../metamodel/systems.json" with { type: "json" };
import { SYSTEMS_PROVIDER_ID } from "./constants.js";

export * from "./constants.js";

/** A node of this pack's vocabulary. Its attributes are read with the resolving accessors. */
export class MetaSystemNode extends MetaData {}

export const SYSTEMS_DEFINITION = definition as ProviderDefinition;

export const provider: MetaDataTypeProvider = {
  id: SYSTEMS_PROVIDER_ID,
  dependencies: ["metaobjects-core-types", SYSTEMS_CORE_PROVIDER_ID],
  description:
    "Systems (retiring, plan row CF): the product resources (database, bucket, keyvalue) with @engine / @managedBy, and @needs / @settings on core's apps.",
  registerTypes(registry: TypeRegistry): void {
    const factories: FactoryMap = {};
    for (const def of SYSTEMS_DEFINITION.types ?? []) {
      factories[`${def.type}.${def.subType}`] = (typeId: TypeId, name: string) => new MetaSystemNode(typeId, name);
    }
    applyProviderDefinition(registry, SYSTEMS_DEFINITION, factories, {});
  },
};
