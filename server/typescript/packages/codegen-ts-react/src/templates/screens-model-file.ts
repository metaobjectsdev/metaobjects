// Screens-model template — emits `screens-model.ts` with the model's typed `draw` keys,
// `words` keys/records (`ScreenWordKey`, `ScreenWordRecords`), and `ScreensModel`.

import {
  GENERATED_EDIT_NOTE,
  GENERATED_HEADER,
  TsWriter,
  effectivePackage,
  modelAppOwnedViews,
  screenWordKeysOf,
  screensPlacesModelOf,
  str,
  writeScreenWordRecords,
  type RenderContext,
} from "@metaobjectsdev/codegen-ts/engine";
import type { MetaObject, MetaRoot } from "@metaobjectsdev/metadata";

/** The typed screens model file for `entities`. */
export function renderScreensModelFile(
  entities: readonly MetaObject[],
  loadedRoot?: MetaRoot,
  ctx?: RenderContext,
): string {
  const w = new TsWriter();
  writeScreensModelFile(w, entities, loadedRoot, ctx);
  return w.toString();
}

/** Write the typed screens model declarations into `w`. */
export function writeScreensModelFile(
  w: TsWriter,
  entities: readonly MetaObject[],
  loadedRoot?: MetaRoot,
  ctx?: RenderContext,
): void {
  const appViews = modelAppOwnedViews(entities, loadedRoot);
  const componentType = w.useType("ComponentType", "react");
  const reactNode = w.useType("ReactNode", "react");
  const builtinDrawKey = w.useType("BuiltinDrawKey", "@metaobjectsdev/runtime-web");
  const drawRenderer = w.useType("DrawRenderer", "@metaobjectsdev/runtime-web");
  const uiComponentMap = w.useType("UiComponentMap", "@metaobjectsdev/react");

  const placesModel = loadedRoot !== undefined && ctx !== undefined ? screensPlacesModelOf(loadedRoot) : undefined;
  const matchedIds = new Set(entities.map((e) => `${effectivePackage(e) ?? ""}\0${e.name}`));
  const wordObjects = placesModel?.objects.filter((o) => matchedIds.has(`${o.pkg ?? ""}\0${o.name}`)) ?? [];
  const wordKeys = placesModel !== undefined ? screenWordKeysOf(placesModel.places, wordObjects) : undefined;

  w.header(`// ${GENERATED_HEADER}-react — ${GENERATED_EDIT_NOTE}`);

  w.blank();
  w.doc(
    "Application-owned `view.<name>` subtypes declared by fields in this model.",
    "Never when the model declares only built-in views.",
  );
  w.line(`export type AppViewKey = ${appViews.length === 0 ? "never" : appViews.map(str).join(" | ")};`);

  w.blank();
  w.doc(
    "Every `draw` key accepted by `defineScreens<ScreensModel>({ draw })`:",
    "built-in value/view kinds plus every app-owned view present in this model.",
    "A key for a view the model does not declare fails to compile.",
  );
  w.line(`export type ScreensDrawKey = ${builtinDrawKey} | AppViewKey;`);

  if (wordKeys !== undefined && ctx !== undefined) {
    w.blank();
    w.doc("Every generated word key for places, groups, fields, enums, and actions.");
    w.line(`export type ScreenWordKey = ${wordKeys.length === 0 ? "never" : wordKeys.map(str).join(" | ")};`);
    writeScreenWordRecords(w, wordObjects, ctx);
  }

  w.blank();
  w.doc("Model-derived type spec for `defineScreens<ScreensModel>({ ... })`.");
  w.block("export interface ScreensModel {", () => {
    w.line("readonly draw: ScreensDrawKey;");
    if (wordKeys !== undefined) {
      w.line("readonly words: ScreenWordKey;");
      w.line("readonly wordRecords: ScreenWordRecords;");
    }
    w.line(`readonly component: ${componentType}<any>;`);
    w.line(`readonly parts: ${uiComponentMap};`);
    w.line(`readonly render: ${drawRenderer}<any, ${reactNode}>;`);
  });
}
