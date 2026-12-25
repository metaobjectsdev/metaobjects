// Application-owned metamodel provider for examples/advanced-modeling.
//
// Registers `view.badge` under the core `view` family so fields can declare `- view.badge: {}`,
// `screensModelFile()` adds `"badge"` to `ScreensDrawKey`, and generated grids, forms and
// records look up its drawing in `src/screens.tsx`.

import {
  MetaView,
  TYPE_VIEW,
  TypeId,
  type MetaDataTypeProvider,
} from "@metaobjectsdev/metadata";

export const catalogViewsProvider: MetaDataTypeProvider = {
  id: "acme-learn-views",
  dependencies: ["metaobjects-core-types"],
  description: "Application-owned view types for the acme::learn worked example (view.badge).",
  registerTypes(registry): void {
    registry.register({
      typeId: new TypeId(TYPE_VIEW, "badge"),
      description: "Renders a status value as a coloured badge using the app's `draw.badge` renderer.",
      factory: (typeId, name) => new MetaView(typeId, name),
      childRules: [],
      attributes: [],
    });
  },
};
