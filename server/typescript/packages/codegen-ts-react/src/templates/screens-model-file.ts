// Screens-model template — emits `screens-model.ts` with the model's typed `draw` keys
// (`AppViewKey`, `ScreensDrawKey`, `ScreensModel`) so `defineScreens<ScreensModel>({ draw })`
// accepts every built-in draw key plus every app-owned `view.<name>` declared by a field
// in the model, and fails to compile on any view key the model does not have.

import { str, TsWriter } from "@metaobjectsdev/codegen-ts/engine";
import type { MetaObject, MetaRoot } from "@metaobjectsdev/metadata";
import {
  GENERATED_HEADER,
  GENERATED_EDIT_NOTE,
  modelAppOwnedViews,
} from "@metaobjectsdev/codegen-ts/engine";

/** The typed screens model file for `entities`. */
export function renderScreensModelFile(entities: readonly MetaObject[], loadedRoot?: MetaRoot): string {
  const w = new TsWriter();
  writeScreensModelFile(w, entities, loadedRoot);
  return w.toString();
}

/** Write the typed screens model declarations into `w`. */
export function writeScreensModelFile(w: TsWriter, entities: readonly MetaObject[], loadedRoot?: MetaRoot): void {
  const appViews = modelAppOwnedViews(entities, loadedRoot);

  const componentType = w.useType("ComponentType", "react");
  const reactNode = w.useType("ReactNode", "react");
  const builtinDrawKey = w.useType("BuiltinDrawKey", "@metaobjectsdev/runtime-web");
  const drawRenderer = w.useType("DrawRenderer", "@metaobjectsdev/runtime-web");
  const uiComponentMap = w.useType("UiComponentMap", "@metaobjectsdev/react");

  w.header(
    `// ${GENERATED_HEADER}-react — ${GENERATED_EDIT_NOTE}`,
  );

  w.blank();
  w.doc(
    "Application-owned `view.<name>` subtypes declared by fields in this model.",
    "Never when the model declares only built-in views.",
  );
  const appViewUnion = appViews.length === 0 ? "never" : appViews.map(str).join(" | ");
  w.line(`export type AppViewKey = ${appViewUnion};`);

  w.blank();
  w.doc(
    "Every `draw` key accepted by `defineScreens<ScreensModel>({ draw })`:",
    "built-in value/view kinds plus every app-owned view present in this model.",
    "A key for a view the model does not declare fails to compile.",
  );
  w.line(`export type ScreensDrawKey = ${builtinDrawKey} | AppViewKey;`);

  w.blank();
  w.doc(
    "Model-derived type spec for `defineScreens<ScreensModel>({ ... })`.",
  );
  w.block("export interface ScreensModel {", () => {
    w.line("readonly draw: ScreensDrawKey;");
    w.line(`readonly component: ${componentType}<any>;`);
    w.line(`readonly parts: ${uiComponentMap};`);
    w.line(`readonly render: ${drawRenderer}<any, ${reactNode}>;`);
  });
}
