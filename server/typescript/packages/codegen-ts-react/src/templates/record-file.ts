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
//
// When the model declares view groups (`group.views`), the generated record additionally:
//   - draws group entries in `view` as titled sections in their exact order;
//   - draws to-many relationship / `relationship.group` entries as related lists (target's
//     `list` or named group without the back-reference column, 20 rows, See all link, New
//     button) and to-one `relationship.group` entries as related sections;
//   - draws reference fields using the target's `choice` group in batched `filter[id][in]`
//     requests (up to 100 at a time), falling back to the raw id on 401/403;
//   - exposes typed `fields` and `sections` hooks keyed by entry text, plus pure data hooks
//     (`use<Entity>Record`, `use<Entity><Relation>RelatedList`) that draw nothing;
//   - reads `parts`, `words`, `draw`, `open`, `can`, and `fetcher` from the shared screens file.

import { arr, frag, importType, json, jsonNamesMember, localJsonNames, props, str, TsWriter, type Props } from "@metaobjectsdev/codegen-ts/engine";
import {
  apiPaginationOf,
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
  type HasInputForm,
  type RenderContext,
  recordActionsOf,
  writeScreenAction,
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
  getPkInfo,
  hasItemRoute,
  restPath,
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
import {
  buildRecordLayout,
  modelHasAnyGroup,
  type RecordFieldEntryMeta,
  type RecordSectionBlock,
  type ReferenceTargetMeta,
  type RelatedListMeta,
  type ToOneGroupFieldMeta,
} from "@metaobjectsdev/codegen-ts/templates/record-groups";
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
  /** Whether this run writes the form of a command's input beside the record. */
  hasInputForm?: HasInputForm | undefined;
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
  if (modelHasAnyGroup(ctx.loadedRoot)) {
    writeGroupedRecordFile(w, entity, ctx, opts);
    return;
  }
  writeLegacyRecordFile(w, entity, ctx, opts);
}

/**
 * Legacy path for models without any `group.views` — kept byte-for-byte identical so
 * non-grouped models and existing golden files never change.
 */
function writeLegacyRecordFile(
  w: TsWriter,
  entity: MetaObject,
  ctx: RenderContext,
  opts: RecordFileRenderOpts,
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
  const appScreens = opts.screens !== undefined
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

function toPascalSegment(text: string): string {
  return text
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

/** The type of a names table in a file that runs in the browser. */
const JSON_NAMES_TYPE = importType("JsonNames", "@metaobjectsdev/runtime-web");

function serializeReferenceTarget(w: TsWriter, ref: ReferenceTargetMeta): Record<string, unknown> {
  return {
    entity: ref.entity,
    path: ref.path,
    pkField: ref.pkField,
    choice: ref.choice.map((c) => ({
      key: c.key,
      field: c.field,
      view: c.view,
      ...(c.currency !== undefined ? { currency: c.currency } : {}),
    })),
    ...(ref.maxLimit !== undefined ? { maxLimit: ref.maxLimit } : {}),
    ...jsonNamesMember(w, ref.target, JSON_NAMES_TYPE),
  };
}

function serializeRelatedListColumns(w: TsWriter, spec: RelatedListMeta): unknown[] {
  return spec.columns.map((c) => ({
    key: c.key,
    field: c.field,
    label: c.label,
    view: c.view,
    ...(c.currency !== undefined ? { currency: c.currency } : {}),
    ...(c.reference !== undefined ? { reference: serializeReferenceTarget(w, c.reference) } : {}),
    ...(c.link ? { link: true } : {}),
    ...(c.linkTarget !== undefined ? { linkTarget: c.linkTarget } : {}),
  }));
}

function serializeToOneFields(w: TsWriter, fields: readonly ToOneGroupFieldMeta[]): unknown[] {
  return fields.map((f) => ({
    key: f.key,
    field: f.field,
    label: f.label,
    view: f.view,
    ...(f.currency !== undefined ? { currency: f.currency } : {}),
    ...(f.reference !== undefined ? { reference: serializeReferenceTarget(w, f.reference) } : {}),
  }));
}

/** Full grouped record emitter: sections, related lists, references by choice, data hooks, shared file parts & words. */
function writeGroupedRecordFile(
  w: TsWriter,
  entity: MetaObject,
  ctx: RenderContext,
  opts: RecordFileRenderOpts,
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

  const layout = buildRecordLayout(entity, ctx);
  const keyed = hasItemRoute(entity);
  const pkInfo = keyed ? getPkInfo(entity, ctx) : undefined;
  const entityPath = restPath(entity);

  const reactElement = w.useType("ReactElement", "react");
  const reactNode = w.useType("ReactNode", "react");
  const screenDraw = w.useType("ScreenDraw", "@metaobjectsdev/runtime-web");
  const drawRenderer = w.useType("DrawRenderer", "@metaobjectsdev/runtime-web");
  const recordFieldType = w.useType("UiRecordField", "@metaobjectsdev/runtime-web");
  const defaultComponents = w.use("defaultComponents", "@metaobjectsdev/react");
  const useOptionalScreens = w.use("useOptionalScreens", "@metaobjectsdev/react");
  const renderRecordFieldValue = w.use("renderRecordFieldValue", "@metaobjectsdev/react");
  const resolveScreenWord = w.use("resolveScreenWord", "@metaobjectsdev/react");
  const RecordStateNotice = w.use("RecordStateNotice", "@metaobjectsdev/react");
  const uiComponentMapType = w.useType("UiComponentMap", "@metaobjectsdev/react");

  const ui = opts.componentMap === undefined
    ? undefined
    : w.use("components", relativeModuleSpecifier(ctx.outputLayout, pkg, opts.componentMap, ctx.extStyle), "ui");
  const appScreens = opts.screens !== undefined
    ? w.use("screens", relativeModuleSpecifier(ctx.outputLayout, pkg, opts.screens, ctx.extStyle), "appScreens")
    : undefined;

  const maxLimit = apiPaginationOf(ctx.loadedRoot)?.maxLimit;
  const maxLimitProp = maxLimit === undefined ? "" : `, maxLimit: ${maxLimit}`;
  /** `, jsonNames: <table>` for a request that reads `obj`, or nothing. */
  const namesProp = (obj: MetaObject): string => {
    const names = localJsonNames(w, obj, JSON_NAMES_TYPE);
    return names === undefined ? "" : `, jsonNames: ${names}`;
  };

  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${entityName} (${entity.fqn()})`,
    sidecarComment(`${entityName}.extra.tsx`),
  );

  // Static reference-target descriptors (deduplicated per target path).
  const refConstByPath = new Map<string, string>();
  if (layout.referenceEntries.length > 0) {
    const refTargetType = w.useType("ReferenceTargetSpec", "@metaobjectsdev/runtime-web");
    for (const item of layout.referenceEntries) {
      if (refConstByPath.has(item.reference.path)) continue;
      const constName = `REF_${toPascalSegment(item.reference.entity).toUpperCase()}`;
      refConstByPath.set(item.reference.path, constName);
      w.blank();
      w.line(`const ${constName}: ${refTargetType} = `, json(serializeReferenceTarget(w, item.reference)), ";");
    }
  }

  // Static related-list column descriptors and to-one group field descriptors.
  const relatedColsConst = new Map<string, string>();
  const toOneFieldsConst = new Map<string, string>();
  const collectBlockConsts = (blocks: readonly RecordSectionBlock[]): void => {
    for (const block of blocks) {
      if (block.kind === "relatedList") {
        if (!relatedColsConst.has(block.key)) {
          const constName = `RELATED_COLS_${toPascalSegment(block.key).toUpperCase()}`;
          relatedColsConst.set(block.key, constName);
          const colSpecType = w.useType("RelatedListColumnSpec", "@metaobjectsdev/react");
          w.blank();
          w.line(
            `const ${constName}: readonly ${colSpecType}[] = `,
            json(serializeRelatedListColumns(w, block.spec)),
            ";",
          );
        }
      } else if (block.kind === "toOneGroup") {
        if (!toOneFieldsConst.has(block.key)) {
          const constName = `TO_ONE_FIELDS_${toPascalSegment(block.key).toUpperCase()}`;
          toOneFieldsConst.set(block.key, constName);
          const fieldSpecType = w.useType("ToOneGroupFieldSpec", "@metaobjectsdev/react");
          w.blank();
          w.line(
            `const ${constName}: readonly ${fieldSpecType}[] = `,
            json(serializeToOneFields(w, block.fields)),
            ";",
          );
        }
      } else if (block.kind === "section") {
        collectBlockConsts(block.nestedBlocks);
      }
    }
  };
  collectBlockConsts(layout.blocks);

  // Pure data hook for the record itself (draws nothing).
  let recordDataHookName: string | undefined;
  if (keyed && pkInfo !== undefined) {
    recordDataHookName = `use${entityName}Record`;
    const useRecordData = w.use("useRecordData", "@metaobjectsdev/react");
    const optsType = w.useType("UseRecordDataOptions", "@metaobjectsdev/react");
    const resultType = w.useType("UseRecordDataResult", "@metaobjectsdev/react");
    w.blank();
    w.doc(`Pure data hook for ${entityName} (\`GET ${entityPath}/:id\`). Draws nothing.`);
    w.block(
      `export function ${recordDataHookName}(id: ${pkInfo.tsType} | undefined, opts?: Omit<${optsType}<${rowType}>, "screens">): ${resultType}<${rowType}> {`,
      () => {
        const extra = `${appScreens !== undefined ? `, screens: ${appScreens}` : ""}${namesProp(entity)}`;
        w.line(`return ${useRecordData}<${rowType}>(${str(entityPath)}, id, ${extra === "" ? "opts" : `{ ...opts${extra} }`});`);
      },
    );
  }

  // Pure data hooks for each related list (1:N and M:N — draw nothing).
  if (pkInfo !== undefined && layout.relatedLists.length > 0) {
    const emittedHookNames = new Set<string>();
    const useRelatedListData = w.use("useRelatedListData", "@metaobjectsdev/react");
    const relResultType = w.useType("UseRelatedListDataResult", "@metaobjectsdev/react");
    for (const rel of layout.relatedLists) {
      const hookName = `use${entityName}${toPascalSegment(rel.entryKey)}RelatedList`;
      if (emittedHookNames.has(hookName)) continue;
      emittedHookNames.add(hookName);

      const targetSpec = entityModuleSpecifier(
        ctx.selfTarget,
        ctx.entityModuleTarget,
        effectivePackage(rel.target),
        rel.targetEntity,
        ctx.extStyle,
      );
      const targetRowType = w.useType(rel.targetEntity, targetSpec, `${rel.targetEntity}RelRow`);
      w.blank();
      w.doc(
        `Pure data hook for ${entityName}'s \`${rel.entryKey}\` (${rel.kind === "manyToMany" ? "many-to-many" : "one-to-many"}) related list. Draws nothing.`,
      );
      w.block(
        `export function ${hookName}(parentId: ${pkInfo.tsType} | undefined, opts?: { readonly limit?: number | undefined; readonly offset?: number | undefined; readonly enabled?: boolean | undefined }): ${relResultType}<${targetRowType}> {`,
        () => {
          const specExpr =
            rel.kind === "oneToMany"
              ? `{ kind: "oneToMany", targetPath: ${str(rel.targetPath)}, fkField: ${str(rel.backRefField!)}, parentId, limit: opts?.limit, offset: opts?.offset${maxLimitProp}${namesProp(rel.target)} }`
              : `{ kind: "manyToMany", sourcePath: ${str(rel.sourcePath)}, relationName: ${str(rel.relationName)}, parentId, limit: opts?.limit, offset: opts?.offset${maxLimitProp}${namesProp(rel.target)} }`;
          w.line(
            appScreens !== undefined
              ? `return ${useRelatedListData}<${targetRowType}>(${specExpr}, { enabled: opts?.enabled, screens: ${appScreens} });`
              : `return ${useRelatedListData}<${targetRowType}>(${specExpr}, { enabled: opts?.enabled });`,
          );
        },
      );
    }
  }

  const drawType = `${screenDraw}<string, ${drawRenderer}<any, ${reactNode}>> | undefined`;

  if (layout.hasViewGroup) {
    w.blank();
    w.line(
      `export type ${entityName}RecordEntryKey = ${layout.entryKeys.length === 0 ? "never" : layout.entryKeys.map(str).join(" | ")};`,
    );
    w.line(
      `export type ${entityName}RecordSectionKey = ${layout.sectionKeys.length === 0 ? "never" : layout.sectionKeys.map(str).join(" | ")};`,
    );
  }

  const offered = recordActionsOf(entity, ctx.loadedRoot, opts.hasInputForm ?? (() => false), []);
  const actionsConst = `${entityName.charAt(0).toLowerCase()}${entityName.slice(1)}Actions`;
  if (offered !== undefined) {
    const spec = props()
      .set("object", str(entityName))
      .set("keyFields", json(offered.keyFields))
      .set("actions", arr(offered.actions.map((action) => writeScreenAction(w, action, entity, ctx))));
    if (offered.guarded) spec.set("guarded", "true");
    w.blank();
    w.doc(`What one ${entityName} offers. A page written by hand draws the same with \`useRecordActions\`.`);
    w.line(`export const ${actionsConst}: ${w.useType("RecordActionsSpec", "@metaobjectsdev/react")} = `, spec, ";");
  }

  w.blank();
  w.block(`export interface ${entityName}RecordProps {`, () => {
    w.line(`record?: ${rowType} | undefined;`);
    if (keyed && pkInfo !== undefined) {
      w.line(`id?: ${pkInfo.tsType} | undefined;`);
    }
    w.line("title?: string | undefined;");
    if (offered !== undefined) w.line("/** Replaces the buttons the model declares; `null` draws none. */");
    w.line(`actions?: ${reactNode} | undefined;`);
    if (offered !== undefined) {
      w.line("/** Called after one of them succeeded, with its name and what it answered. */");
      w.line("onDone?: ((action: string, result: unknown) => void) | undefined;");
    }
    w.line(`draw?: ${drawType};`);
    if (layout.hasViewGroup) {
      w.line(`fields?: Partial<Record<${entityName}RecordEntryKey, (record: ${rowType}, value: unknown) => ${reactNode}>> | undefined;`);
      w.line(`sections?: Partial<Record<${entityName}RecordSectionKey, (record: ${rowType}) => ${reactNode}>> | undefined;`);
    }
    w.line(`children?: ${reactNode} | undefined;`);
  });

  const viewGroupTitleRaw = entity.group(GROUP_NAME_VIEW)?.attr("title");
  const viewGroupTitle =
    typeof viewGroupTitleRaw === "string" && viewGroupTitleRaw.length > 0 ? viewGroupTitleRaw : "";

  const renderFieldValueCall = (e: RecordFieldEntryMeta): string => {
    const baseExpr = e.reference !== undefined
      ? (() => {
          const renderRef = w.use("renderReferenceDisplay", "@metaobjectsdev/react");
          const refConst = refConstByPath.get(e.reference.path)!;
          const linkArg = e.link ? ", link: true" : "";
          return `${renderRef}(record.${e.field.name}, ${refConst}, refLookup, { draw, open${linkArg} })`;
        })()
      : recordValueExpr(
          w,
          e.field,
          entity,
          `record.${e.field.name}`,
          str(e.key),
          ctx,
          renderRecordFieldValue,
          new Set<string>([entity.fqn()]),
          0,
          { viewKind: e.viewKind, currency: e.currency },
        );

    if (!layout.hasViewGroup) return baseExpr;
    return (
      `props.fields?.[${str(e.key)}] !== undefined ` +
      `? props.fields[${str(e.key)}]!(record, record.${e.field.name}) ` +
      `: ${baseExpr}`
    );
  };

  const fieldEntryProps = (e: RecordFieldEntryMeta): Props =>
    props()
      .set("key", str(e.key))
      .set("label", `${resolveScreenWord}(words, ${str(`${entityName}.${e.field.name}.label`)}, record, ${str(e.label)})`)
      .set("value", renderFieldValueCall(e));

  const renderBlockContentExpr = (block: RecordSectionBlock): string => {
    if (block.kind === "relatedList") {
      const RelatedListSection = w.use("RecordRelatedListSection", "@metaobjectsdev/react");
      const colsConst = relatedColsConst.get(block.key)!;
      const spec = block.spec;
      const parentIdExpr = pkInfo !== undefined ? `record.${pkInfo.fieldName}` : "undefined";
      const fetchSpecExpr =
        spec.kind === "oneToMany"
          ? `{ kind: "oneToMany", targetPath: ${str(spec.targetPath)}, fkField: ${str(spec.backRefField!)}, parentId: ${parentIdExpr}${maxLimitProp}${namesProp(spec.target)} }`
          : `{ kind: "manyToMany", sourcePath: ${str(spec.sourcePath)}, relationName: ${str(spec.relationName)}, parentId: ${parentIdExpr}${maxLimitProp}${namesProp(spec.target)} }`;
      const attrs: string[] = [
        `parentEntity=${str(entityName)}`,
        `relationName=${str(spec.relationName)}`,
        `targetEntity=${str(spec.targetEntity)}`,
        `targetGroup=${str(spec.targetGroup)}`,
        `targetPkField=${str(spec.targetPkField)}`,
        `title={${str(spec.title)}}`,
        `fetchSpec={${fetchSpecExpr}}`,
        `columns={${colsConst}}`,
      ];
      if (spec.backRefField !== undefined) attrs.push(`backRefField=${str(spec.backRefField)}`);
      if (spec.createEntity !== undefined) attrs.push(`createEntity=${str(spec.createEntity)}`);
      if (spec.createParentField !== undefined) attrs.push(`createParentField=${str(spec.createParentField)}`);
      if (spec.createPermission !== undefined) attrs.push(`createPermission=${str(spec.createPermission)}`);
      attrs.push("draw={draw}", "parts={parts}", "screens={effectiveScreens}");
      return `<${RelatedListSection} ${attrs.join(" ")} />`;
    }
    if (block.kind === "toOneGroup") {
      const ToOneSection = w.use("RecordToOneGroupSection", "@metaobjectsdev/react");
      const fieldsConst = toOneFieldsConst.get(block.key)!;
      const names = localJsonNames(w, block.target, JSON_NAMES_TYPE);
      return (
        `<${ToOneSection} targetEntity=${str(block.targetEntity)} targetPath=${str(block.targetPath)} ${names === undefined ? "" : `jsonNames={${names}} `}` +
        `targetGroup=${str(block.targetGroup)} fkValue={record.${block.fkField} ?? undefined} ` +
        `fields={${fieldsConst}} draw={draw} parts={parts} screens={effectiveScreens} />`
      );
    }
    return "null";
  };

  const renderSectionProp = (block: RecordSectionBlock): Props => {
    if (block.kind === "fields") {
      return props()
        .set("key", str(block.key))
        .set("fields", arr(block.entries.map(fieldEntryProps)));
    }
    if (block.kind === "section") {
      const titleExpr = `${resolveScreenWord}(words, ${str(`${entityName}.${block.groupName}.title`)}, record, ${str(block.title)})`;
      const hasOverride = `props.sections?.[${str(block.key)}] !== undefined`;
      const p = props()
        .set("key", str(block.key))
        .set("title", titleExpr);
      if (block.entries.length > 0) {
        p.set("fields", frag(`${hasOverride} ? undefined : (`, arr(block.entries.map(fieldEntryProps)), ")"));
      }
      if (block.nestedBlocks.length === 0) {
        p.set("content", `${hasOverride} ? props.sections![${str(block.key)}]!(record) : undefined`);
      } else {
        const RecordSection = w.use("RecordSection", "@metaobjectsdev/react");
        const nestedJsx = block.nestedBlocks.map((nb) => frag(`<${RecordSection} section={`, renderSectionProp(nb), "} />"));
        p.set("content", frag(`${hasOverride} ? props.sections![${str(block.key)}]!(record) : (<>`, ...nestedJsx, "</>)"));
      }
      return p;
    }
    if (block.kind === "relatedList") {
      return props()
        .set("key", str(block.key))
        .set(
          "content",
          `props.sections?.[${str(block.key)}] !== undefined ? props.sections[${str(block.key)}]!(record) : (${renderBlockContentExpr(block)})`,
        );
    }
    // toOneGroup
    const titleExpr = `${resolveScreenWord}(words, ${str(`${entityName}.${block.key}.title`)}, record, ${str(block.title)})`;
    return props()
      .set("key", str(block.key))
      .set("title", titleExpr)
      .set(
        "content",
        `props.sections?.[${str(block.key)}] !== undefined ? props.sections[${str(block.key)}]!(record) : (${renderBlockContentExpr(block)})`,
      );
  };

  w.blank();
  w.doc(
    `Generated React record view for ${entityName}.`,
    "Draws the `view` group with sections, related lists, and batched references by choice,",
    "reading parts, words, drawings, and navigation from the shared screens file.",
  );
  w.block(`export function ${entityName}Record(props: ${entityName}RecordProps): ${reactElement} {`, () => {
    w.line(`const screens = ${useOptionalScreens}();`);
    w.line(appScreens !== undefined ? `const effectiveScreens = screens ?? ${appScreens};` : "const effectiveScreens = screens;");
    w.line(
      ui !== undefined
        ? `const parts = (effectiveScreens?.parts ?? ${ui}) as Partial<${uiComponentMapType}> | undefined;`
        : `const parts = effectiveScreens?.parts as Partial<${uiComponentMapType}> | undefined;`,
    );
    w.line("const words = effectiveScreens?.words;");
    w.line("const open = effectiveScreens?.open;");
    w.line(`const draw = props.draw ?? (effectiveScreens?.draw as ${drawType});`);
    w.line(`const RecordPart = parts?.Record ?? ${defaultComponents}.Record;`);

    if (recordDataHookName !== undefined) {
      w.line(`const loaded = ${recordDataHookName}(props.id, { initialRecord: props.record });`);
      w.line("const record = loaded.record;");
    } else {
      w.line("const record = props.record;");
    }

    if (layout.referenceEntries.length > 0) {
      const useMemo = w.use("useMemo", "react");
      const useRefBatch = w.use("useReferenceBatchLookup", "@metaobjectsdev/react");
      const refReqType = w.useType("ReferenceBatchRequest", "@metaobjectsdev/react");
      const reqItems = layout.referenceEntries.map(
        (item) => `{ target: ${refConstByPath.get(item.reference.path)!}, ids: [record.${item.fieldName}] }`,
      );
      w.line(
        `const refRequests = ${useMemo}<${refReqType}[]>(() => (record === undefined ? [] : [${reqItems.join(", ")}]), [record]);`,
      );
      w.line(`const refLookup = ${useRefBatch}(refRequests, { screens: effectiveScreens });`);
    }

    if (offered !== undefined) {
      const options = ["screens: effectiveScreens", "components: parts", "onDone: props.onDone"];
      w.line(`const acting = ${w.use("useRecordActions", "@metaobjectsdev/react")}(${actionsConst}, record, { ${options.join(", ")} });`);
    }

    if (recordDataHookName !== undefined) {
      w.block('if (loaded.state.status !== "ready" || record === undefined) {', () => {
        w.line(
          `return <${RecordStateNotice} state={loaded.state.status === "ready" ? { status: "gone" } : loaded.state} entity=${str(entityName)} parts={parts} words={words} />;`,
        );
      });
    } else {
      w.block("if (record === undefined) {", () => {
        w.line(
          `return <${RecordStateNotice} state={{ status: "gone" }} entity=${str(entityName)} parts={parts} words={words} />;`,
        );
      });
    }

    w.line("const recordObj = record as unknown as Readonly<Record<string, unknown>>;");
    w.line(
      `const resolvedTitle = props.title ?? (${resolveScreenWord}(words, ${str(`${entityName}.view.title`)}, record, ${str(viewGroupTitle)}) || undefined);`,
    );

    const fieldSpecs = layout.leadingFields.map(fieldEntryProps);
    if (fieldSpecs.length > 0) {
      w.line(`const fields: ${recordFieldType}<${reactNode}>[] = `, arr(fieldSpecs), ";");
    }

    if (layout.blocks.length > 0) {
      const sectionType = w.useType("UiRecordSection", "@metaobjectsdev/runtime-web");
      w.line(`const sections: ${sectionType}<${reactNode}>[] = `, arr(layout.blocks.map(renderSectionProp)), ";");
    }

    w.block("return (", () => {
      const writeRecord = (): void => {
        w.open("<RecordPart");
        w.line(`entity=${str(entityName)}`);
        w.line("title={resolvedTitle}");
        w.line(offered !== undefined ? "actions={props.actions !== undefined ? props.actions : acting.buttons}" : "actions={props.actions}");
        if (fieldSpecs.length > 0) w.line("fields={fields}");
        if (layout.blocks.length > 0) w.line("sections={sections}");
        w.reopen(">");
        w.line("{props.children}");
        w.close("</RecordPart>");
      };
      if (offered === undefined) return writeRecord();
      w.block("<>", () => {
        w.line("{acting.panel}");
        writeRecord();
      }, "</>");
    }, ");");
  });
}

/** What the `view` group of `entity` asks for that its record cannot offer. */
export function recordActionWarnings(entity: MetaObject, root: MetaRoot, hasInputForm: HasInputForm): string[] {
  const warnings: string[] = [];
  if (modelHasAnyGroup(root)) recordActionsOf(entity, root, hasInputForm, warnings);
  return warnings;
}
