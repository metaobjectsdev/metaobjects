// screensProvider — the screens vocabulary (ADR-0075, new in 1.4.0): named, ordered view groups
// (`group.views`, written `group`) on any `object.*`, `validator.*` admitted under any `view.*`,
// `place.page` (written `place`) at the document root or nested as steps, and `@opens` on
// `place.page`, `view.hotlink`, `operation.command` and `transition.action`, from
// spec/metamodel/screens.json.
//
// Bundled in `coreProviders` (in every port's default bundle and in expected-registry.json).

import type { MetaDataTypeProvider } from "../../provider.js";
import type { TypeRegistry, TypeId } from "../../registry.js";
import { applyProviderDefinition, type FactoryMap } from "../../provider-data.js";
import { TYPE_GROUP, TYPE_PLACE } from "../../shared/base-types.js";
import {
  GROUP_SUBTYPE_VIEWS,
  PLACE_SUBTYPE_PAGE,
  SCREENS_PROVIDER_ID,
} from "./screens-constants.js";
import { MetaGroup } from "./meta-group.js";
import { MetaPlace } from "./meta-place.js";
import { SCREENS_DEFINITION } from "./screens-definition.embedded.js";
import { groupsRule } from "./screens-rules.js";

export { SCREENS_PROVIDER_ID };

export const screensProvider: MetaDataTypeProvider = {
  id: SCREENS_PROVIDER_ID,
  dependencies: ["metaobjects-core-types", "metaobjects-rules"],
  description:
    "Screens (ADR-0075): named view groups (`group.views`) on objects, validators under views, places (`place.page`) at root or nested as steps, `@opens` on places, links and actions, and `@confirm` on actions.",
  registerTypes(registry: TypeRegistry): void {
    const factories: FactoryMap = {
      [`${TYPE_GROUP}.${GROUP_SUBTYPE_VIEWS}`]: (typeId: TypeId, name: string) =>
        new MetaGroup(typeId, name),
      [`${TYPE_PLACE}.${PLACE_SUBTYPE_PAGE}`]: (typeId: TypeId, name: string) =>
        new MetaPlace(typeId, name),
    };
    applyProviderDefinition(registry, SCREENS_DEFINITION, factories);
    registry.setDefaultSubType(TYPE_GROUP, GROUP_SUBTYPE_VIEWS);
    registry.setDefaultSubType(TYPE_PLACE, PLACE_SUBTYPE_PAGE);
    registry.registerModelRule(groupsRule);
  },
};
