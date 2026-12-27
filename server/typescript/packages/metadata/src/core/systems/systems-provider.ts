// systemsCoreProvider — the systems vocabulary (ADR-0070, new in 1.4.0): organizations,
// systems, apps, builds, resources, roles and their grants, the document and search
// sources, and @resource on source.rdb, from spec/metamodel/systems.json.
//
// It is its OWN provider rather than part of metaobjects-core-types (GOVERNANCE.md,
// "Extension packs and the core metamodel"), and it is in the default bundle
// (`coreProviders`), so every port loads it. Its references (`system @owner`,
// `app @runsAs`, `role @memberOf`, `role.token @heldBy`) are reference facets in the
// definition file, enforced by the generic resolver; the provider adds no code checks.

import type { MetaDataTypeProvider } from "../../provider.js";
import type { TypeRegistry, TypeId } from "../../registry.js";
import { applyProviderDefinition, type FactoryMap } from "../../provider-data.js";
import { MetaSystemsNode } from "./meta-system-node.js";
import { MetaSource } from "../../persistence/source/meta-source.js";
import { TYPE_SOURCE } from "../../shared/base-types.js";
import { SYSTEMS_DEFINITION } from "./systems-definition.embedded.js";
import { apisRule, extractsRule, schedulesRule, securityRule, triggersRule } from "./systems-rules.js";

/** The systems provider's id (a logical id, shared by every port). */
export const SYSTEMS_CORE_PROVIDER_ID = "metaobjects-systems-core";

export const systemsCoreProvider: MetaDataTypeProvider = {
  id: SYSTEMS_CORE_PROVIDER_ID,
  dependencies: ["metaobjects-core-types"],
  description:
    "Systems (ADR-0070, experimental): organization, system.software, app (service, client, job), build.image, resource, role, grant and credential, and the resource reference on source.rdb, source.document and source.search.",
  registerTypes(registry: TypeRegistry): void {
    const factories: FactoryMap = {};
    for (const def of SYSTEMS_DEFINITION.types ?? []) {
      // source.document and source.search are sources: the one MetaSource class backs them,
      // as it backs core's source subtypes.
      factories[`${def.type}.${def.subType}`] =
        def.type === TYPE_SOURCE
          ? (typeId: TypeId, name: string) => new MetaSource(typeId, name)
          : (typeId: TypeId, name: string) => new MetaSystemsNode(typeId, name);
    }
    applyProviderDefinition(registry, SYSTEMS_DEFINITION, factories);
    // The whole-model rules `meta verify` runs over the vocabulary (systems-rules.ts). A model
    // that declares no system finds nothing.
    registry.registerModelRule(apisRule);
    registry.registerModelRule(extractsRule);
    registry.registerModelRule(schedulesRule);
    registry.registerModelRule(securityRule);
    registry.registerModelRule(triggersRule);
  },
};
