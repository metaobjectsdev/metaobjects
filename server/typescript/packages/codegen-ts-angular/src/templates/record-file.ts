// Angular 18 record template — emits `<Entity>.record.component.ts` driven by the same
// `buildRecordLayout` and `recordActionsOf` rules as React's `<Entity>.record.tsx`,
// including recursive single and repeated value objects (R8, `MAX_RECORD_VO_DEPTH = 5`).

import {
  arr, json, props, str, TsWriter,
  assertNoProjectionWriteGroup, crossEntitySpecifier, effectivePackage, entityModuleSpecifier,
  GENERATED_EDIT_NOTE, GENERATED_HEADER, getPkInfo, hasItemRoute, isCredentialField,
  recordActionsOf, restPath, viewForContext, VIEW_CONTEXT_RECORD,
  type HasInputForm, type Props, type RenderContext, type ScreenActionEntry,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  currencyMetaFor, inferViewKind, labelFor, valueObjectFor,
} from "@metaobjectsdev/codegen-ts/templates/field-meta";
import {
  buildRecordLayout, type RecordFieldEntryMeta, type RecordSectionBlock,
  type ReferenceTargetMeta, type RelatedListMeta,
} from "@metaobjectsdev/codegen-ts/templates/record-groups";
import { isTphDiscriminatorBase } from "@metaobjectsdev/codegen-ts/templates/tph-discriminator";
import {
  apiPaginationOf, FIELD_SUBTYPE_OBJECT, VIEW_SUBTYPE_HIDDEN,
  type MetaField, type MetaObject, type MetaRoot,
} from "@metaobjectsdev/metadata";

const ANGULAR = "@metaobjectsdev/angular";
/** Max recursion depth when expanding nested value objects on a record view (matches React). */
const MAX_RECORD_VO_DEPTH = 5;

export interface AngularRecordRenderOpts {
  hasInputForm?: HasInputForm | undefined;
}

const serializeRef = (ref: ReferenceTargetMeta) => ({
  entity: ref.entity, path: ref.path, pkField: ref.pkField,
  choice: ref.choice.map((c) => ({ key: c.key, field: c.field, view: c.view, ...(c.currency ? { currency: c.currency } : {}) })),
  ...(ref.maxLimit !== undefined ? { maxLimit: ref.maxLimit } : {}),
});

function defaultRecordViewKind(field: MetaField, owner: MetaObject): string {
  return (
    viewForContext(field, VIEW_CONTEXT_RECORD, owner)?.subType ??
    (field.subType === FIELD_SUBTYPE_OBJECT ? FIELD_SUBTYPE_OBJECT : inferViewKind(field, VIEW_CONTEXT_RECORD, owner))
  );
}

function serializeNestedVoFields(
  vo: MetaObject,
  root: MetaRoot,
  visited: Set<string>,
  depth: number,
): unknown[] | undefined {
  const voKey = vo.fqn();
  if (visited.has(voKey) || depth >= MAX_RECORD_VO_DEPTH) return undefined;
  const nextVisited = new Set(visited);
  nextVisited.add(voKey);
  const out: unknown[] = [];
  for (const sub of vo.fields()) {
    if (isCredentialField(sub)) continue;
    const view = defaultRecordViewKind(sub, vo);
    if (view === VIEW_SUBTYPE_HIDDEN) continue;
    const currency = currencyMetaFor(sub, VIEW_CONTEXT_RECORD, vo);
    const subVo = valueObjectFor(sub, root);
    const nested = subVo !== undefined ? serializeNestedVoFields(subVo, root, nextVisited, depth + 1) : undefined;
    out.push({
      key: sub.name,
      field: sub.name,
      label: labelFor(sub, VIEW_CONTEXT_RECORD, vo),
      view,
      ...(currency ? { currency } : {}),
      ...(sub.resolvedIsArray() ? { isArray: true } : {}),
      ...(nested !== undefined && nested.length > 0 ? { nested } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

const serializeField = (e: RecordFieldEntryMeta, owner: MetaObject, root: MetaRoot) => {
  const vo = valueObjectFor(e.field, root);
  const nested = vo !== undefined ? serializeNestedVoFields(vo, root, new Set<string>([owner.fqn()]), 0) : undefined;
  return {
    key: e.key, field: e.field.name, label: e.label, view: e.viewKind,
    ...(e.currency ? { currency: e.currency } : {}),
    ...(e.reference ? { reference: serializeRef(e.reference) } : {}),
    ...(e.link ? { link: true } : {}),
    ...(e.field.resolvedIsArray() ? { isArray: true } : {}),
    ...(nested !== undefined ? { nested } : {}),
  };
};

const serializeRelated = (spec: RelatedListMeta) => ({
  key: spec.entryKey, relationName: spec.relationName, kind: spec.kind,
  targetEntity: spec.targetEntity, targetPath: spec.targetPath, targetGroup: spec.targetGroup,
  targetPkField: spec.targetPkField, title: spec.title, sourcePath: spec.sourcePath,
  ...(spec.backRefField ? { backRefField: spec.backRefField } : {}),
  ...(spec.createEntity ? { createEntity: spec.createEntity } : {}),
  ...(spec.createParentField ? { createParentField: spec.createParentField } : {}),
  ...(spec.createPermission ? { createPermission: spec.createPermission } : {}),
  columns: spec.columns.map((c) => ({
    key: c.key, field: c.field, label: c.label, view: c.view,
    ...(c.currency ? { currency: c.currency } : {}),
    ...(c.reference ? { reference: serializeRef(c.reference) } : {}),
    ...(c.link ? { link: true, ...(c.linkTarget ? { linkTarget: c.linkTarget } : {}) } : {}),
  })),
});

function serializeBlock(block: RecordSectionBlock, owner: MetaObject, root: MetaRoot): unknown {
  if (block.kind === "fields") return { kind: "fields", key: block.key, entries: block.entries.map((e) => serializeField(e, owner, root)) };
  if (block.kind === "section") return { kind: "section", key: block.key, groupName: block.groupName, title: block.title, entries: block.entries.map((e) => serializeField(e, owner, root)), nestedBlocks: block.nestedBlocks.map((b) => serializeBlock(b, owner, root)) };
  if (block.kind === "relatedList") return { kind: "relatedList", key: block.key, spec: serializeRelated(block.spec) };
  return {
    kind: "toOneGroup", key: block.key, title: block.title, fkField: block.fkField,
    targetEntity: block.targetEntity, targetPath: block.targetPath, targetGroup: block.targetGroup,
    fields: block.fields.map((f) => ({ key: f.key, field: f.field, label: f.label, view: f.view, ...(f.currency ? { currency: f.currency } : {}), ...(f.reference ? { reference: serializeRef(f.reference) } : {}) })),
  };
}

function writeAngularAction(w: TsWriter, action: ScreenActionEntry, entity: MetaObject, ctx: RenderContext): Props {
  const { form, ...rest } = action;
  const out = props();
  for (const [k, v] of Object.entries(rest)) out.set(k, typeof v === "string" ? str(v) : json(v));
  if (form !== undefined) {
    const name = ctx.valueObjectEmittedName(form);
    out.set("form", w.use(`${name}FormComponent`, crossEntitySpecifier(ctx.outputLayout, effectivePackage(entity), effectivePackage(form), `${name}.form.component`, ctx.extStyle)));
  }
  return out;
}

export function renderRecordFile(entity: MetaObject, ctx: RenderContext, opts: AngularRecordRenderOpts = {}): string {
  const w = new TsWriter();
  writeRecordFile(w, entity, ctx, opts);
  return w.toString();
}

export function writeRecordFile(w: TsWriter, entity: MetaObject, ctx: RenderContext, opts: AngularRecordRenderOpts = {}): void {
  assertNoProjectionWriteGroup(entity);
  const name = entity.name;
  const pkg = effectivePackage(entity);
  const entitySpec = entityModuleSpecifier(ctx.selfTarget, ctx.entityModuleTarget, pkg, name, ctx.extStyle);
  const row = isTphDiscriminatorBase(entity, ctx.loadedRoot) ? w.useType(`${name}Row`, entitySpec) : w.useType(name, entitySpec, `${name}Row`);
  const layout = buildRecordLayout(entity, ctx);
  const keyed = hasItemRoute(entity);
  const pk = keyed ? getPkInfo(entity, ctx) : undefined;
  const path = restPath(entity);
  const maxLimit = apiPaginationOf(ctx.loadedRoot)?.maxLimit;
  const offered = recordActionsOf(entity, ctx.loadedRoot, opts.hasInputForm ?? (() => false), []);
  const camel = name.charAt(0).toLowerCase() + name.slice(1);

  w.header(`// ${GENERATED_HEADER}-angular — ${GENERATED_EDIT_NOTE}`, `// Source metadata: ${name} (${entity.fqn()})`);
  if (layout.hasViewGroup) {
    w.blank();
    w.line(`export type ${name}RecordEntryKey = ${layout.entryKeys.length === 0 ? "never" : layout.entryKeys.map(str).join(" | ")};`);
    w.line(`export type ${name}RecordSectionKey = ${layout.sectionKeys.length === 0 ? "never" : layout.sectionKeys.map(str).join(" | ")};`);
  }
  w.blank();
  const layoutType = w.useType("EntityRecordLayout", ANGULAR);
  w.line(`export const ${camel}RecordLayout: ${layoutType} = `, json({
    entity: name, path, ...(pk ? { pkField: pk.fieldName } : {}), ...(maxLimit !== undefined ? { maxLimit } : {}),
    leadingFields: layout.leadingFields.map((e) => serializeField(e, entity, ctx.loadedRoot)),
    blocks: layout.blocks.map((b) => serializeBlock(b, entity, ctx.loadedRoot)),
  }), ";");

  if (offered !== undefined) {
    const spec = props()
      .set("object", str(name))
      .set("keyFields", json(offered.keyFields))
      .set("actions", arr(offered.actions.map((a) => writeAngularAction(w, a, entity, ctx))));
    if (offered.guarded) spec.set("guarded", "true");
    w.blank();
    w.line(`export const ${camel}Actions: ${w.useType("RecordActionsSpec", ANGULAR)} = `, spec, ";");
  }

  const injectFn = w.use("inject", "@angular/core");
  const inputDec = w.use("Input", "@angular/core");
  const onInit = w.useType("OnInit", "@angular/core");
  const onChanges = w.useType("OnChanges", "@angular/core");
  const onDestroy = w.useType("OnDestroy", "@angular/core");
  const simpleChanges = w.useType("SimpleChanges", "@angular/core");
  const recCtrl = w.use("RecordController", ANGULAR);
  const refCtrl = w.use("ReferenceBatchController", ANGULAR);
  const collectFields = w.use("collectRecordFieldDescriptors", ANGULAR);
  const viewComp = w.use("EntityRecordViewComponent", ANGULAR);
  const screensTok = w.use("ScreensToken", ANGULAR);
  const fetcherTok = w.use("EntityFetcherToken", ANGULAR);
  const resolveNested = w.use("resolveNestedRecordValue", ANGULAR);
  const resolveNotice = w.use("resolvePartNotice", ANGULAR);
  const wordsOverride = w.use("lookupWordOverride", "@metaobjectsdev/runtime-web");

  w.blank();
  w.block(`@${w.use("Component", "@angular/core")}({`, () => {
    w.line(`selector: ${str(`${name.toLowerCase()}-record`)},`);
    w.line("standalone: true,");
    w.line("imports: ", arr([w.use("CommonModule", "@angular/common"), viewComp]), ",");
    w.line(
      `template: \`<mo-entity-record [layout]="recordLayout" [controller]="controller" [references]="references"${offered !== undefined ? ' [actions]="actions"' : ""} [screens]="screens" [fetcher]="fetcher" [title]="title"${layout.hasViewGroup ? ' [fields]="$any(fields)" [sections]="$any(sections)"' : ""}></mo-entity-record>\`,`,
    );
  }, "})");
  w.block(`export class ${name}RecordComponent implements ${onInit}, ${onChanges}, ${onDestroy} {`, () => {
    w.line(`readonly screens = ${injectFn}(${screensTok}, { optional: true }) ?? undefined;`);
    w.line(`readonly fetcher = ${injectFn}(${fetcherTok}, { optional: true }) ?? undefined;`);
    w.line(`readonly recordLayout = ${camel}RecordLayout;`);
    w.line(`@${inputDec}() record?: ${row};`);
    if (pk) w.line(`@${inputDec}() id?: ${pk.tsType};`);
    w.line(`@${inputDec}() title?: string;`);
    if (layout.hasViewGroup) {
      w.line(`@${inputDec}() fields?: Partial<Record<${name}RecordEntryKey, (record: ${row}, value: unknown) => unknown>>;`);
      w.line(`@${inputDec}() sections?: Partial<Record<${name}RecordSectionKey, (record: ${row}) => unknown>>;`);
    }
    w.line(`readonly controller = new ${recCtrl}<${row}>(${str(path)}, { screens: this.screens, fetcher: this.fetcher });`);
    w.line(`readonly references = new ${refCtrl}({ screens: this.screens, fetcher: this.fetcher });`);
    if (offered !== undefined) {
      w.line(`readonly actions = new ${w.use("RecordActionsController", ANGULAR)}(${camel}Actions, { screens: this.screens, fetcher: this.fetcher });`);
    }
    w.block("constructor() {", () => {
      w.block(`${w.use("effect", "@angular/core")}(() => {`, () => {
        w.line("const rec = this.controller.record() as Record<string, unknown> | undefined;");
        w.block(`${w.use("untracked", "@angular/core")}(() => {`, () => {
          if (offered !== undefined) w.line("this.actions.setRecord(rec);");
          w.line(`void this.references.load(rec === undefined ? [] : ${collectFields}(${camel}RecordLayout).flatMap((e) => e.reference ? [{ target: e.reference, ids: [rec[e.field]] }] : []));`);
        }, "});");
      }, "}, { allowSignalWrites: true });");
    });
    w.block("private syncRecord(): void {", () => {
      w.line("if (this.record !== undefined) { this.controller.setInitialRecord(this.record); }");
      if (pk) w.line("else if (this.id !== undefined) { void this.controller.load(this.id); }");
    });
    w.block("ngOnInit(): void {", () => {
      w.line("this.syncRecord();");
    });
    w.block(`ngOnChanges(changes: ${simpleChanges}): void {`, () => {
      w.line(`if (changes["record"]${pk ? ' || changes["id"]' : ""}) this.syncRecord();`);
    });
    w.block("ngOnDestroy(): void {", () => { w.line("this.controller.destroy();"); });
    w.block("notice() {", () => {
      w.line("const s = this.controller.state();");
      w.line(`return s.status === "ready" ? null : ${resolveNotice}(s, ${str(name)}, "view", this.screens?.words as never);`);
    });
    w.block("fieldEntries() {", () => {
      w.line("const rec = this.controller.record() as Record<string, unknown> | undefined;");
      w.line("if (!rec) return [];");
      w.line("const words = this.screens?.words as never;");
      w.block(`return ${camel}RecordLayout.leadingFields.map((e) => {`, () => {
        w.line("const val = rec[e.field];");
        if (layout.hasViewGroup) {
          w.line(`const custom = this.fields?.[e.key as ${name}RecordEntryKey];`);
          w.line(`const out = custom?.(rec as unknown as ${row}, val);`);
          w.line(`const resolved = custom ? { kind: "custom" as const, value: out, text: String(out ?? "") } : (e.reference ? { kind: "text" as const, text: this.references.display(val, e.reference, { draw: this.screens?.draw as never, open: this.screens?.open as never, link: Boolean(e.link) }).text } : ${resolveNested}(this.screens?.draw as never, e, val, e.key, rec));`);
        } else {
          w.line(`const resolved = e.reference ? { kind: "text" as const, text: this.references.display(val, e.reference, { draw: this.screens?.draw as never, open: this.screens?.open as never, link: Boolean(e.link) }).text } : ${resolveNested}(this.screens?.draw as never, e, val, e.key, rec);`);
        }
        w.line(`return { key: e.key, label: ${wordsOverride}(words, \`${name}.\${e.field}.label\`, rec) ?? e.label, text: resolved.text, resolved };`);
      }, "});");
    });
  });
}
