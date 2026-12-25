// screensProvider — the screens vocabulary (ADR-0075, new in 1.4.0): named, ordered view groups
// (`group.views`, written `group`) on any `object.*`, and `validator.*` admitted under any
// `view.*`, from spec/metamodel/screens.json.
//
// Bundled in `coreProviders` (in every port's default bundle and in expected-registry.json).

import type { MetaDataTypeProvider } from "../../provider.js";
import type { TypeRegistry, TypeId } from "../../registry.js";
import { applyProviderDefinition, type FactoryMap } from "../../provider-data.js";
import { TYPE_GROUP } from "../../shared/base-types.js";
import {
  GROUP_SUBTYPE_VIEWS,
  SCREENS_PROVIDER_ID,
} from "./screens-constants.js";
import { MetaGroup } from "./meta-group.js";
import { SCREENS_DEFINITION } from "./screens-definition.embedded.js";
import { groupsRule } from "./screens-rules.js";

export { SCREENS_PROVIDER_ID };

export const screensProvider: MetaDataTypeProvider = {
  id: SCREENS_PROVIDER_ID,
  dependencies: ["metaobjects-core-types", "metaobjects-rules"],
  description:
    "Screens (ADR-0075): named, ordered view groups (`group.views`) on any `object.*`, validators (`validator.*`) allowed under any `view.*`, and `@confirm` on `operation.command` and `transition.action`.",
  registerTypes(registry: TypeRegistry): void {
    const factories: FactoryMap = {
      [`${TYPE_GROUP}.${GROUP_SUBTYPE_VIEWS}`]: (typeId: TypeId, name: string) =>
        new MetaGroup(typeId, name),
    };
    applyProviderDefinition(registry, SCREENS_DEFINITION, factories);
    registry.setDefaultSubType(TYPE_GROUP, GROUP_SUBTYPE_VIEWS);
    registry.registerModelRule(groupsRule);
  },
};
