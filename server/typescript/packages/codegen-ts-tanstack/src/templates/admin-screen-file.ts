// Record-admin screen template — emits one `<Entity>Admin` component per entity that has
// both a generated form and a `layout.dataGrid`: the grid as a list, a "New" action, and
// the form in a panel to create a record or edit the clicked row.
//
// The screen is DERIVED, not declared: it reads nothing the form, grid, grid-hook and
// hooks generators do not already read, and it adds no metadata. It composes their
// output through the application's component map (UI catalog v0, `UiCatalogProps` in
// `@metaobjectsdev/runtime-web`) — `Page`, `Button`, `DataGrid`, `Panel` — so the look is
// the app's. With no map configured it uses the default map: the plain-markup components
// of `@metaobjectsdev/react` plus `@metaobjectsdev/tanstack`'s `<EntityGrid>`.
//
// What gets emitted, for an entity `Subscriber` with a `default` grid:
//   - `SubscriberAdminProps` (an optional title);
//   - `SubscriberAdmin()`: `useSubscriberDefaultGrid()` feeding `<ui.DataGrid>`,
//     `useCreateSubscriber()` / `useUpdateSubscriber()` behind `<SubscriberForm>` in a
//     `<ui.Panel>`. The mutation hooks invalidate the entity's query keys, which the grid
//     hook's query sits under, so the list refreshes after a save.
//
// The sibling modules it imports (`.grid`, `.columns`, `.form`, `.hooks`) must be emitted
// into the SAME target as this screen.

import { str, TsWriter } from "@metaobjectsdev/codegen-ts/engine";
import type { MetaObject, MetaLayout } from "@metaobjectsdev/metadata";
import { GROUP_NAME_LIST, LAYOUT_SUBTYPE_DATA_GRID } from "@metaobjectsdev/metadata";
import type { RenderContext } from "@metaobjectsdev/codegen-ts/engine";
import {
  GENERATED_HEADER,
  GENERATED_EDIT_NOTE,
  entityModuleSpecifier,
  siblingSpecifier,
  effectivePackage,
  getPkInfo,
  relativeModuleSpecifier,
  pluralize,
  assertNoProjectionWriteGroup,
} from "@metaobjectsdev/codegen-ts/engine";
import { humanize } from "@metaobjectsdev/codegen-ts/templates/field-meta";

/** Options of the record-admin screen template. */
export interface AdminScreenFileRenderOpts {
  /**
   * The application's component map module (UI catalog v0), which exports `components`.
   * A relative specifier is relative to the output root, like `dbImport`. Absent: the
   * default map (`@metaobjectsdev/react` + `@metaobjectsdev/tanstack`).
   */
  componentMap?: string | undefined;
  /**
   * The application's shared screens module (`defineScreens({ draw, ... })`, exporting
   * `screens`). Set, forwards `screens.draw` to the grid and form.
   */
  screens?: string | boolean | undefined;
}

/**
 * The grid layout the screen lists through: the one named `default` when there is one,
 * otherwise the first declared. Undefined when the entity declares no `layout.dataGrid`.
 */
export function adminGridLayout(entity: MetaObject): MetaLayout | undefined {
  // layouts() is effective — own + inherited layouts (from extends:/super:).
  const grids = (entity.layouts() as MetaLayout[]).filter((l) => l.subType === LAYOUT_SUBTYPE_DATA_GRID);
  return grids.find((l) => (l.name || "default") === "default") ?? grids[0];
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The record-admin screen for `entity`, as a file. */
export function renderAdminScreenFile(entity: MetaObject, ctx: RenderContext, opts: AdminScreenFileRenderOpts = {}): string {
  const w = new TsWriter();
  writeAdminScreenFile(w, entity, ctx, opts);
  return w.toString();
}

/** Write the record-admin screen for `entity` (header, imports and the component) into `w`. */
export function writeAdminScreenFile(
  w: TsWriter,
  entity: MetaObject,
  ctx: RenderContext,
  opts: AdminScreenFileRenderOpts = {},
): void {
  assertNoProjectionWriteGroup(entity);
  const layout = adminGridLayout(entity);
  const gridName = layout !== undefined
    ? (layout.name || "default")
    : entity.group(GROUP_NAME_LIST) !== undefined
      ? GROUP_NAME_LIST
      : undefined;
  if (gridName === undefined) {
    throw new Error(`record-admin: entity "${entity.name}" declares no layout.dataGrid or list group (the generator's filter admits only entities that do)`);
  }
  const entityName = entity.name;
  const lcEntity = entityName.charAt(0).toLowerCase() + entityName.slice(1);
  const gridCap = capitalize(gridName);
  const pkg = effectivePackage(entity);
  const pk = getPkInfo(entity, ctx).fieldName;
  const sibling = (basename: string) => siblingSpecifier(ctx.selfTarget, pkg, `${entityName}.${basename}`, ctx.extStyle);
  const entityModule = entityModuleSpecifier(ctx.selfTarget, ctx.entityModuleTarget, pkg, entityName, ctx.extStyle);
  const singular = humanize(entityName);
  const plural = pluralize(singular);
  const lcSingular = singular.toLowerCase();

  w.header(
    `// ${GENERATED_HEADER}-tanstack — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${entityName} (${entity.fqn()})`,
  );

  const row = w.useType(entityName, entityModule, `${entityName}Row`);
  const insert = w.useType(`${entityName}Insert`, entityModule);
  const update = w.useType(`${entityName}Update`, entityModule);
  const useGrid = w.use(`use${entityName}${gridCap}Grid`, sibling("grid"));
  const columns = w.use(`${lcEntity}${gridCap}Columns`, sibling("columns"));
  const gridConfig = w.use(`${lcEntity}${gridCap}Grid`, sibling("columns"));
  const form = w.use(`${entityName}Form`, sibling("form"));
  const useCreate = w.use(`useCreate${entityName}`, sibling("hooks"));
  const useUpdate = w.use(`useUpdate${entityName}`, sibling("hooks"));
  const useState = w.use("useState", "react");
  const useRef = w.use("useRef", "react");
  const reactElement = w.useType("ReactElement", "react");

  let ui: string;
  if (opts.componentMap !== undefined) {
    ui = w.use("components", relativeModuleSpecifier(ctx.outputLayout, pkg, opts.componentMap, ctx.extStyle), "ui");
  } else {
    // No map configured: the default one, assembled from the two runtime packages.
    const defaults = w.use("defaultComponents", "@metaobjectsdev/react");
    const dataGrid = w.use("defaultDataGrid", "@metaobjectsdev/tanstack");
    ui = "ui";
    w.blank();
    w.line(`const ${ui} = { ...${defaults}, DataGrid: ${dataGrid} };`);
  }
  const appScreens = typeof opts.screens === "string"
    ? w.use("screens", relativeModuleSpecifier(ctx.outputLayout, pkg, opts.screens, ctx.extStyle), "appScreens")
    : undefined;
  const drawType = appScreens === undefined
    ? undefined
    : `${w.useType("ScreenDraw", "@metaobjectsdev/runtime-web")}<string, ${w.useType("DrawRenderer", "@metaobjectsdev/runtime-web")}<any, ${w.useType("ReactNode", "react")}>> | undefined`;
  const useOptionalScreens = appScreens === undefined
    ? undefined
    : w.use("useOptionalScreens", "@metaobjectsdev/tanstack");
  const drawAttr = appScreens === undefined ? "" : " draw={draw}";

  w.blank();
  w.block(`export interface ${entityName}AdminProps {`, () => {
    w.doc(`The screen title; defaults to ${str(plural)}.`);
    w.line("title?: string | undefined;");
  });
  w.blank();
  w.doc(
    `Generated record-admin screen for ${entityName}: the ${gridName} grid as a list,`,
    `a "New" action, and the generated form in a panel to create a ${lcSingular} or edit the`,
    "clicked row. Every piece of chrome comes from the component map.",
  );
  w.block(`export function ${entityName}Admin(props: ${entityName}AdminProps): ${reactElement} {`, () => {
    if (useOptionalScreens !== undefined && drawType !== undefined) {
      w.line(`const screens = ${useOptionalScreens}();`);
      w.line(`const draw = (screens?.draw as ${drawType}) ?? (${appScreens}.draw as ${drawType});`);
    }
    w.line(`const grid = ${useGrid}();`);
    w.line(`const create = ${useCreate}();`);
    w.line(`const update = ${useUpdate}();`);
    w.line(`const [editing, setEditing] = ${useState}<${row} | null>(null);`);
    w.line(`const [creating, setCreating] = ${useState}(false);`);
    w.line(`const panelId = ${useRef}(0);`);
    w.line(`const [panelKey, setPanelKey] = ${useState}(0);`);
    w.block("const close = (): void => {", () => {
      w.line("panelId.current += 1;");
      w.line("setPanelKey(panelId.current);");
      w.line("create.reset();");
      w.line("update.reset();");
      w.line("setEditing(null);");
      w.line("setCreating(false);");
    }, "};");
    w.block("const closeIfStillOpen = (opened: number) => (): void => {", () => {
      w.line("if (panelId.current === opened) close();");
    }, "};");
    w.block("const startCreate = (): void => {", () => {
      w.line("close();");
      w.line("setCreating(true);");
    }, "};");
    w.block(`const startEdit = (row: ${row}): void => {`, () => {
      w.line("close();");
      w.line("setEditing(row);");
    }, "};");
    w.block("return (", () => {
      w.open(`<${ui}.Page`);
      w.line(`title={props.title ?? ${str(plural)}}`);
      w.line(`actions={<${ui}.Button type="button" variant="primary" onClick={startCreate}>New ${lcSingular}</${ui}.Button>}`);
      w.reopen(">");
      w.line(`<${ui}.DataGrid {...grid} columns={${columns}} grid={${gridConfig}} onRowClick={startEdit}${drawAttr} />`);
      w.block("{creating && (", () => {
        w.block(`<${ui}.Panel title=${str(`New ${lcSingular}`)} onClose={close} error={create.error?.message}>`, () => {
          w.line(`<${form} key={panelKey} submitLabel="Create"${drawAttr} onSubmit={(values) => create.mutateAsync(values as ${insert}).then(closeIfStillOpen(panelId.current), () => undefined)} />`);
        }, `</${ui}.Panel>`);
      }, ")}");
      w.block("{editing !== null && (", () => {
        w.block(`<${ui}.Panel title=${str(`Edit ${lcSingular}`)} onClose={close} error={update.error?.message}>`, () => {
          w.open(`<${form}`);
          w.line("key={panelKey}");
          w.line("defaultValues={editing}");
          w.line(`submitLabel="Save"`);
          if (drawAttr !== "") w.line(drawAttr.trim());
          w.line(`onSubmit={(values) => update.mutateAsync({ id: editing.${pk}, input: values as ${update} }).then(closeIfStillOpen(panelId.current), () => undefined)}`);
          w.close("/>");
        }, `</${ui}.Panel>`);
      }, ")}");
      w.close(`</${ui}.Page>`);
    }, ");");
  });
}
