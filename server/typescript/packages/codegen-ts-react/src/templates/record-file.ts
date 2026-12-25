// React record template — emits a per-entity read-only `<Entity>Record` component rendered
// through the UI catalog v1 `Record` part (defaulting to `defaultComponents.Record`).
//
// Each visible field resolves its view on the `"record"` surface (`VIEW_CONTEXT_RECORD`)
// and draws its value through `renderRecordFieldValue` from `@metaobjectsdev/react`, which
// checks `defineScreens({ draw })` first (via `props.draw`, `<ScreensProvider>`, or the
// configured `screens` module) and falls back to the built-in record drawing or plain text.

import { arr, props, str, TsWriter, type Props } from "@metaobjectsdev/codegen-ts/engine";
import {
  VIEW_SUBTYPE_HIDDEN,
  type MetaField,
  type MetaObject,
} from "@metaobjectsdev/metadata";
import {
  type RenderContext,
  entityModuleSpecifier,
  GENERATED_HEADER,
  GENERATED_EDIT_NOTE,
  sidecarComment,
  effectivePackage,
  isCredentialField,
  flatSurfaceFields,
  relativeModuleSpecifier,
  VIEW_CONTEXT_RECORD,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  inferViewKind,
  labelFor,
  currencyMetaFor,
} from "@metaobjectsdev/codegen-ts/templates/field-meta";
import { isTphDiscriminatorBase } from "@metaobjectsdev/codegen-ts/templates/tph-discriminator";

/** Options of the record template. */
export interface RecordFileRenderOpts {
  /**
   * The application's component map module (UI catalog v0/v1, exporting `components`).
   * Absent: renders through `defaultComponents.Record`.
   */
  componentMap?: string | undefined;
  /**
   * The application's shared screens module (`defineScreens({ draw, ... })`, exporting
   * `screens`), or `true` to read `draw` from `<ScreensProvider>` / the `draw` prop without
   * importing a module.
   */
  screens?: string | boolean | undefined;
}

function visibleRecordFields(entity: MetaObject): MetaField[] {
  const out: MetaField[] = [];
  for (const field of flatSurfaceFields(entity)) {
    if (isCredentialField(field)) continue;
    const viewKind = inferViewKind(field, VIEW_CONTEXT_RECORD);
    if (viewKind === VIEW_SUBTYPE_HIDDEN) continue;
    out.push(field);
  }
  return out;
}

/** The React record view for `entity`, as a file. */
export function renderRecordFile(entity: MetaObject, ctx: RenderContext, opts: RecordFileRenderOpts = {}): string {
  const w = new TsWriter();
  writeRecordFile(w, entity, ctx, opts);
  return w.toString();
}

/** Write the React record view for `entity` into `w`. */
export function writeRecordFile(
  w: TsWriter,
  entity: MetaObject,
  ctx: RenderContext,
  opts: RecordFileRenderOpts = {},
): void {
  const entityName = entity.name;
  const pkg = effectivePackage(entity);
  const entityFileSpec = entityModuleSpecifier(
    ctx.selfTarget,
    ctx.entityModuleTarget,
    pkg,
    entityName,
    ctx.extStyle,
  );
  const tphBase = isTphDiscriminatorBase(entity, ctx.loadedRoot);
  const rowType = tphBase
    ? w.useType(`${entityName}Row`, entityFileSpec)
    : w.useType(entityName, entityFileSpec, `${entityName}Row`);

  const reactElement = w.useType("ReactElement", "react");
  const reactNode = w.useType("ReactNode", "react");
  const screenDraw = w.useType("ScreenDraw", "@metaobjectsdev/runtime-web");
  const drawRenderer = w.useType("DrawRenderer", "@metaobjectsdev/runtime-web");
  const recordFieldType = w.useType("UiRecordField", "@metaobjectsdev/runtime-web");
  const defaultComponents = w.use("defaultComponents", "@metaobjectsdev/react");
  const useOptionalScreens = w.use("useOptionalScreens", "@metaobjectsdev/react");
  const renderRecordFieldValue = w.use("renderRecordFieldValue", "@metaobjectsdev/react");

  const ui = opts.componentMap === undefined
    ? undefined
    : w.use("components", relativeModuleSpecifier(ctx.outputLayout, pkg, opts.componentMap, ctx.extStyle), "ui");
  const appScreens = typeof opts.screens === "string"
    ? w.use("screens", relativeModuleSpecifier(ctx.outputLayout, pkg, opts.screens, ctx.extStyle), "appScreens")
    : undefined;

  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${entityName} (${entity.fqn()})`,
    sidecarComment(`${entityName}.extra.tsx`),
  );

  const fields = visibleRecordFields(entity);
  const drawType = `${screenDraw}<string, ${drawRenderer}<any, ${reactNode}>> | undefined`;

  w.blank();
  w.block(`export interface ${entityName}RecordProps {`, () => {
    w.line(`record: ${rowType};`);
    w.line("title?: string | undefined;");
    w.line(`actions?: ${reactNode} | undefined;`);
    w.line(`draw?: ${drawType};`);
    w.line(`children?: ${reactNode} | undefined;`);
  });

  w.blank();
  w.doc(
    `Generated read-only React record view for ${entityName}.`,
    "Each field looks up its drawing in `defineScreens({ draw })` by view type on the",
    '`"record"` surface, else keeps the default record drawing (falling back to text for',
    "an app-owned view with no drawing).",
  );
  w.block(`export function ${entityName}Record(props: ${entityName}RecordProps): ${reactElement} {`, () => {
    w.line(`const screens = ${useOptionalScreens}();`);
    const fallback = appScreens !== undefined ? ` ?? (${appScreens}.draw as ${drawType})` : "";
    w.line(`const draw = props.draw ?? (screens?.draw as ${drawType})${fallback};`);
    w.line(
      ui !== undefined
        ? `const RecordPart = ${ui}.Record ?? ${defaultComponents}.Record;`
        : `const RecordPart = ${defaultComponents}.Record;`,
    );
    w.line("const recordObj = props.record as unknown as Readonly<Record<string, unknown>>;");
    const fieldSpecs: Props[] = fields.map((f) => {
      const viewKind = inferViewKind(f, VIEW_CONTEXT_RECORD);
      const label = labelFor(f, VIEW_CONTEXT_RECORD);
      const currency = currencyMetaFor(f, VIEW_CONTEXT_RECORD);
      const currencyArg = currency !== null
        ? `, { currency: ${str(currency.currency)}, locale: ${str(currency.locale)} }`
        : "";
      const valueCall =
        `${renderRecordFieldValue}(draw, ${str(viewKind)}, props.record.${f.name}, ` +
        `{ field: ${str(f.name)}, record: recordObj }${currencyArg})`;
      return props()
        .set("key", str(f.name))
        .set("label", str(label))
        .set("value", valueCall);
    });
    w.line(`const fields: ${recordFieldType}<${reactNode}>[] = `, arr(fieldSpecs), ";");
    w.block("return (", () => {
      w.open("<RecordPart");
      w.line(`entity=${str(entityName)}`);
      w.line("title={props.title}");
      w.line("actions={props.actions}");
      w.line("fields={fields}");
      w.reopen(">");
      w.line("{props.children}");
      w.close("</RecordPart>");
    }, ");");
  });
}
