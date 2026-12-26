// React record template — emits a per-entity read-only `<Entity>Record` component rendered
// through the UI catalog v1 `Record` part (defaulting to `defaultComponents.Record`).
//
// Each visible field (or entry of the `view` group when declared) resolves its view on the
// `"record"` surface (`VIEW_CONTEXT_RECORD`) and draws its value through
// `renderRecordFieldValue` from `@metaobjectsdev/react`, which checks `defineScreens({ draw })`
// first (via `props.draw`, `<ScreensProvider>`, or the configured `screens` module) and falls
// back to the built-in record drawing or plain text. Nested and repeated value objects
// (`field.object` with `@objectRef`) check `draw` for the object field first, and otherwise
// render each member through `draw` / built-in formatting.

import { arr, props, str, TsWriter, type Props } from "@metaobjectsdev/codegen-ts/engine";
import {
  FIELD_SUBTYPE_OBJECT,
  GROUP_NAME_VIEW,
  VIEW_SUBTYPE_HIDDEN,
  groupViews,
  type MetaField,
  type MetaObject,
  type MetaRoot,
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
  isAppOwnedView,
  VIEW_CONTEXT_RECORD,
  assertNoProjectionWriteGroup,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  inferViewKind,
  labelFor,
  currencyMetaFor,
  valueObjectFor,
  viewKindForEntry,
  labelForEntry,
  currencyMetaForEntry,
} from "@metaobjectsdev/codegen-ts/templates/field-meta";
import { isTphDiscriminatorBase } from "@metaobjectsdev/codegen-ts/templates/tph-discriminator";

/** Max recursion depth when expanding nested value objects on a record view. */
const MAX_RECORD_VO_DEPTH = 5;

/** Options of the record template. */
export interface RecordFileRenderOpts {
  /**
   * The application's component map module (UI catalog v0/v1, exporting `components`).
   * Absent: renders through `defaultComponents.Record`.
   */
  componentMap?: string | undefined;
  /**
   * The application's shared screens module (`defineScreens({ draw, ... })`, exporting
   * `screens`). Absent: reads `draw` from `<ScreensProvider>` or `props.draw`.
   */
  screens?: string | undefined;
}

interface RecordEntrySpec {
  readonly key: string;
  readonly field: MetaField;
  readonly view: MetaView | undefined;
  readonly viewKind: string;
  readonly label: string;
  readonly currency: { currency: string; locale: string } | null;
}

function defaultRecordViewKind(field: MetaField, owner: MetaObject): string {
  return (
    viewForContext(field, VIEW_CONTEXT_RECORD, owner)?.subType ??
    (field.subType === FIELD_SUBTYPE_OBJECT ? FIELD_SUBTYPE_OBJECT : inferViewKind(field, VIEW_CONTEXT_RECORD, owner))
  );
}

function visibleRecordFields(entity: MetaObject): MetaField[] {
  const out: MetaField[] = [];
  for (const field of flatSurfaceFields(entity)) {
    if (isCredentialField(field)) continue;
    if (defaultRecordViewKind(field, entity) === VIEW_SUBTYPE_HIDDEN) continue;
    out.push(field);
  }
  return out;
}

function visibleRecordGroupEntries(entity: MetaObject): RecordEntrySpec[] {
  const out: RecordEntrySpec[] = [];
  for (const entry of groupViews(entity, GROUP_NAME_VIEW)) {
    if (entry.field === undefined) continue;
    if (isCredentialField(entry.field)) continue;
    const viewKind =
      entry.view?.subType ??
      (entry.field.subType === FIELD_SUBTYPE_OBJECT
        ? FIELD_SUBTYPE_OBJECT
        : viewKindForEntry(entry.field, entry.view));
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

export type RecordAppOwnedViewFallback = "text" | "nested" | "both";

function mergeRecordFallback(
  map: Map<string, RecordAppOwnedViewFallback>,
  subType: string,
  kind: "text" | "nested",
): void {
  const prev = map.get(subType);
  if (prev === undefined) map.set(subType, kind);
  else if (prev !== kind) map.set(subType, "both");
}

function collectNestedRecordViews(
  vo: MetaObject,
  loadedRoot: MetaRoot,
  out: Map<string, RecordAppOwnedViewFallback>,
  visited: Set<string>,
  depth: number,
): void {
  const key = vo.fqn();
  if (visited.has(key) || depth >= MAX_RECORD_VO_DEPTH) return;
  const nextVisited = new Set(visited);
  nextVisited.add(key);
  for (const sub of vo.fields()) {
    if (isCredentialField(sub)) continue;
    const view = viewForContext(sub, VIEW_CONTEXT_RECORD, vo);
    if (view?.subType === VIEW_SUBTYPE_HIDDEN) continue;
    const subVo = valueObjectFor(sub, loadedRoot);
    if (view !== undefined && isAppOwnedView(view.subType)) {
      mergeRecordFallback(out, view.subType, subVo !== undefined ? "nested" : "text");
    }
    if (subVo !== undefined) {
      collectNestedRecordViews(subVo, loadedRoot, out, nextVisited, depth + 1);
    }
  }
}

/**
 * App-owned view subtypes the record screen of `entity` renders (including views on
 * `field.object` fields, members inside nested or repeated value objects, and entries of
 * a written `view` group), mapped to what the record falls back to when no `draw` entry exists.
 */
export function recordAppOwnedViewFallbacks(
  entity: MetaObject,
  loadedRoot?: MetaRoot,
): Map<string, RecordAppOwnedViewFallback> {
  const out = new Map<string, RecordAppOwnedViewFallback>();
  if (entity.group(GROUP_NAME_VIEW) !== undefined) {
    for (const entry of visibleRecordGroupEntries(entity)) {
      const vo = loadedRoot !== undefined ? valueObjectFor(entry.field, loadedRoot) : undefined;
      if (isAppOwnedView(entry.viewKind)) {
        mergeRecordFallback(out, entry.viewKind, vo !== undefined ? "nested" : "text");
      }
      if (vo !== undefined && loadedRoot !== undefined) {
        collectNestedRecordViews(vo, loadedRoot, out, new Set<string>([entity.fqn()]), 0);
      }
    }
    return out;
  }
  for (const field of visibleRecordFields(entity)) {
    const vo = loadedRoot !== undefined ? valueObjectFor(field, loadedRoot) : undefined;
    const view = viewForContext(field, VIEW_CONTEXT_RECORD, entity);
    if (view !== undefined && isAppOwnedView(view.subType)) {
      mergeRecordFallback(out, view.subType, vo !== undefined ? "nested" : "text");
    }
    if (vo !== undefined && loadedRoot !== undefined) {
      collectNestedRecordViews(vo, loadedRoot, out, new Set<string>([entity.fqn()]), 0);
    }
  }
  return out;
}

/** Human-readable fallback clause for an undrawn app-owned view on the record surface. */
export function recordAppOwnedViewFallbackNote(kind: RecordAppOwnedViewFallback | undefined): string {
  if (kind === "nested") return "rendering the nested record fields";
  if (kind === "both") return "falling back to the value as text (and rendering nested record fields for value objects)";
  return "falling back to the value as text";
}

/** Build the JSX expression rendering a field value (scalar, single VO, or repeated VO). */
function recordValueExpr(
  w: TsWriter,
  field: MetaField,
  owner: MetaObject,
  valueExpr: string,
  fieldPathExpr: string,
  ctx: RenderContext,
  renderRecordFieldValue: string,
  visited: Set<string>,
  depth: number,
  explicit?: { viewKind: string; currency: { currency: string; locale: string } | null },
): string {
  const viewKind = explicit?.viewKind ?? defaultRecordViewKind(field, owner);
  const currency = explicit !== undefined ? explicit.currency : currencyMetaFor(field, VIEW_CONTEXT_RECORD, owner);
  const currencyArg = currency !== null
    ? `, { currency: ${str(currency.currency)}, locale: ${str(currency.locale)} }`
    : "";
  const scalarCall =
    `${renderRecordFieldValue}(draw, ${str(viewKind)}, ${valueExpr}, ` +
    `{ field: ${fieldPathExpr}, record: recordObj }${currencyArg})`;

  const vo = valueObjectFor(field, ctx.loadedRoot);
  if (vo === undefined) return scalarCall;

  const voKey = vo.fqn();
  if (visited.has(voKey) || depth >= MAX_RECORD_VO_DEPTH) return scalarCall;

  const nextVisited = new Set(visited);
  nextVisited.add(voKey);
  const resolveDraw = w.use("resolveDraw", "@metaobjectsdev/runtime-web");
  const voFields = vo.fields().filter(
    (sub) => !isCredentialField(sub) && defaultRecordViewKind(sub, vo) !== VIEW_SUBTYPE_HIDDEN,
  );
  if (voFields.length === 0) return scalarCall;

  const renderObjectBody = (objVar: string, pathPrefixExpr: string): string => {
    const items = voFields.map((sub) => {
      const subLabel = labelFor(sub, VIEW_CONTEXT_RECORD, vo);
      const subVal = `(${objVar} as Record<string, unknown>)[${str(sub.name)}]`;
      const subPath = `${pathPrefixExpr} + ${str(`.${sub.name}`)}`;
      const rendered = recordValueExpr(w, sub, vo, subVal, subPath, ctx, renderRecordFieldValue, nextVisited, depth + 1);
      return `<div key=${str(sub.name)} data-field=${str(sub.name)}><dt>{${str(subLabel)}}</dt><dd>{${rendered}}</dd></div>`;
    });
    return `<dl className="metaobjects-record-nested">${items.join("")}</dl>`;
  };

  if (!field.resolvedIsArray()) {
    const vVar = `v${depth}`;
    return (
      `(() => { ` +
      `const ${vVar} = ${valueExpr}; ` +
      `const customDraw = ${resolveDraw}(draw, ${str(viewKind)}, "record"); ` +
      `if (customDraw !== undefined) return customDraw(${vVar}, { surface: "record", field: ${fieldPathExpr}, view: ${str(viewKind)}, record: recordObj }); ` +
      `if (${vVar} == null || typeof ${vVar} !== "object") return ""; ` +
      `return (${renderObjectBody(vVar, fieldPathExpr)}); ` +
      `})()`
    );
  }

  const listVar = `list${depth}`;
  const itemVar = `item${depth}`;
  const idxVar = `idx${depth}`;
  return (
    `(() => { ` +
    `const ${listVar} = ${valueExpr}; ` +
    `const customDraw = ${resolveDraw}(draw, ${str(viewKind)}, "record"); ` +
    `if (customDraw !== undefined) return customDraw(${listVar}, { surface: "record", field: ${fieldPathExpr}, view: ${str(viewKind)}, record: recordObj }); ` +
    `if (!Array.isArray(${listVar})) return ""; ` +
    `return (<div className="metaobjects-record-nested-list">{${listVar}.map((${itemVar}, ${idxVar}) => (` +
    `<div key={${idxVar}} className="metaobjects-record-nested-item">` +
    `${renderObjectBody(itemVar, `${fieldPathExpr} + "." + ${idxVar}`)}` +
    `</div>))}</div>); ` +
    `})()`
  );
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
  const appScreens = opts.screens !== undefined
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
          const defaultCall = recordValueExpr(
            w,
            e.field,
            entity,
            `props.record.${e.field.name}`,
            str(e.key),
            ctx,
            renderRecordFieldValue,
            new Set<string>([entity.fqn()]),
            0,
            { viewKind: e.viewKind, currency: e.currency },
          );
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
          const label = labelFor(f, VIEW_CONTEXT_RECORD, entity);
          const valueCall = recordValueExpr(
            w,
            f,
            entity,
            `props.record.${f.name}`,
            str(f.name),
            ctx,
            renderRecordFieldValue,
            new Set<string>([entity.fqn()]),
            0,
          );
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
