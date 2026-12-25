// React record template — emits a per-entity read-only `<Entity>Record` component rendered
// through the UI catalog v1 `Record` part (defaulting to `defaultComponents.Record`).
//
// Each visible field resolves its view on the `"record"` surface (`VIEW_CONTEXT_RECORD`)
// and draws its value through `renderRecordFieldValue` from `@metaobjectsdev/react`, which
// checks `defineScreens({ draw })` first (via `props.draw`, `<ScreensProvider>`, or the
// configured `screens` module) and falls back to the built-in record drawing or plain text.

import { arr, props, str, TsWriter, type Props } from "@metaobjectsdev/codegen-ts/engine";
import {
  GROUP_NAME_VIEW,
  VIEW_SUBTYPE_HIDDEN,
  groupViews,
  type MetaField,
  type MetaObject,
  type MetaView,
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
  viewForContext,
  VIEW_CONTEXT_RECORD,
  assertNoProjectionWriteGroup,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  inferViewKind,
  labelFor,
  currencyMetaFor,
  viewKindForEntry,
  labelForEntry,
  currencyMetaForEntry,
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

interface RecordEntrySpec {
  readonly key: string;
  readonly field: MetaField;
  readonly view: MetaView | undefined;
  readonly viewKind: string;
  readonly label: string;
  readonly currency: { currency: string; locale: string } | null;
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

function visibleRecordGroupEntries(entity: MetaObject): RecordEntrySpec[] {
  const out: RecordEntrySpec[] = [];
  for (const entry of groupViews(entity, GROUP_NAME_VIEW)) {
    if (entry.field === undefined) continue;
    if (isCredentialField(entry.field)) continue;
    const viewKind = viewKindForEntry(entry.field, entry.view);
    if (viewKind === VIEW_SUBTYPE_HIDDEN) continue;
    out.push({
      key: entry.text,
      field: entry.field,
      view: entry.view,
      viewKind,
      label: labelForEntry(entry.field, entry.view),
      currency: currencyMetaForEntry(entry.field, entry.view),
    });
  }
  return out;
}

/** The view subtypes the record of `entity` renders, one per entry it shows. */
export function recordViewSubTypes(entity: MetaObject): string[] {
  if (entity.group(GROUP_NAME_VIEW) !== undefined) {
    return visibleRecordGroupEntries(entity).map((e) => e.viewKind);
  }
  const out: string[] = [];
  for (const field of flatSurfaceFields(entity)) {
    if (isCredentialField(field)) continue;
    const view = viewForContext(field, VIEW_CONTEXT_RECORD);
    if (view !== undefined && view.subType !== VIEW_SUBTYPE_HIDDEN) out.push(view.subType);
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
  assertNoProjectionWriteGroup(entity);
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

  const hasViewGroup = entity.group(GROUP_NAME_VIEW) !== undefined;
  const groupEntries = hasViewGroup ? visibleRecordGroupEntries(entity) : undefined;
  const fields = hasViewGroup ? [] : visibleRecordFields(entity);
  const drawType = `${screenDraw}<string, ${drawRenderer}<any, ${reactNode}>> | undefined`;

  if (groupEntries !== undefined) {
    const entryKeys = [...new Set(groupEntries.map((e) => e.key))];
    w.blank();
    w.line(`export type ${entityName}RecordEntryKey = ${entryKeys.length === 0 ? "never" : entryKeys.map(str).join(" | ")};`);
  }

  w.blank();
  w.block(`export interface ${entityName}RecordProps {`, () => {
    w.line(`record: ${rowType};`);
    w.line("title?: string | undefined;");
    w.line(`actions?: ${reactNode} | undefined;`);
    w.line(`draw?: ${drawType};`);
    if (groupEntries !== undefined) {
      w.line(`fields?: Partial<Record<${entityName}RecordEntryKey, (record: ${rowType}, value: unknown) => ${reactNode}>> | undefined;`);
    }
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
    const fieldSpecs: Props[] = groupEntries !== undefined
      ? groupEntries.map((e) => {
          const currencyArg = e.currency !== null
            ? `, { currency: ${str(e.currency.currency)}, locale: ${str(e.currency.locale)} }`
            : "";
          const defaultCall =
            `${renderRecordFieldValue}(draw, ${str(e.viewKind)}, props.record.${e.field.name}, ` +
            `{ field: ${str(e.key)}, record: recordObj }${currencyArg})`;
          const valueCall =
            `props.fields?.[${str(e.key)}] !== undefined ` +
            `? props.fields[${str(e.key)}]!(props.record, props.record.${e.field.name}) ` +
            `: ${defaultCall}`;
          return props()
            .set("key", str(e.key))
            .set("label", str(e.label))
            .set("value", valueCall);
        })
      : fields.map((f) => {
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
