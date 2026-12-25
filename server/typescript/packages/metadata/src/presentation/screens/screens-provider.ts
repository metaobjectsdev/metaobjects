// screensProvider — the screens vocabulary (ADR-0075, new in 1.4.0): named, ordered field groups
// (`group.members`, written `group`) and their field entries (`member.field`, written `member`),
// from spec/metamodel/screens.json.
//
// Bundled in `coreProviders` (in every port's default bundle and in expected-registry.json).

import type { MetaDataTypeProvider } from "../../provider.js";
import type { TypeRegistry, TypeId } from "../../registry.js";
import { applyProviderDefinition, type FactoryMap } from "../../provider-data.js";
import { TYPE_GROUP, TYPE_MEMBER } from "../../shared/base-types.js";
import {
  GROUP_SUBTYPE_MEMBERS,
  MEMBER_SUBTYPE_FIELD,
  SCREENS_PROVIDER_ID,
} from "./screens-constants.js";
import { MetaGroup, MetaMember } from "./meta-group.js";
import { SCREENS_DEFINITION } from "./screens-definition.embedded.js";
import { groupsRule } from "./screens-rules.js";

export { SCREENS_PROVIDER_ID };

export const screensProvider: MetaDataTypeProvider = {
  id: SCREENS_PROVIDER_ID,
  dependencies: ["metaobjects-core-types"],
  description:
    "Screens (ADR-0075): named, ordered field groups (`group.members`) and their field entries (`member.field`) on any `object.*`.",
  registerTypes(registry: TypeRegistry): void {
    const factories: FactoryMap = {
      [`${TYPE_GROUP}.${GROUP_SUBTYPE_MEMBERS}`]: (typeId: TypeId, name: string) =>
        new MetaGroup(typeId, name),
      [`${TYPE_MEMBER}.${MEMBER_SUBTYPE_FIELD}`]: (typeId: TypeId, name: string) =>
        new MetaMember(typeId, name),
    };
    applyProviderDefinition(registry, SCREENS_DEFINITION, factories);
    registry.setDefaultSubType(TYPE_GROUP, GROUP_SUBTYPE_MEMBERS);
    registry.setDefaultSubType(TYPE_MEMBER, MEMBER_SUBTYPE_FIELD);
    registry.registerModelRule(groupsRule);
  },
};
