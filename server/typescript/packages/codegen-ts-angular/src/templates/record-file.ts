// Angular 18 record template — emits `<Entity>.record.component.ts` driven by the same
// `buildRecordLayout` and `recordActionsOf` rules as React's `<Entity>.record.tsx`.

import {
  arr, json, props, str, TsWriter,
  assertNoProjectionWriteGroup, crossEntitySpecifier, effectivePackage, entityModuleSpecifier,
  GENERATED_EDIT_NOTE, GENERATED_HEADER, getPkInfo, hasItemRoute, recordActionsOf, restPath,
  type HasInputForm, type Props, type RenderContext, type ScreenActionEntry,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  buildRecordLayout, type RecordFieldEntryMeta, type RecordSectionBlock,
  type ReferenceTargetMeta, type RelatedListMeta,
} from "@metaobjectsdev/codegen-ts/templates/record-groups";
import { isTphDiscriminatorBase } from "@metaobjectsdev/codegen-ts/templates/tph-discriminator";
import { apiPaginationOf, type MetaObject } from "@metaobjectsdev/metadata";

const ANGULAR = "@metaobjectsdev/angular";

export interface AngularRecordRenderOpts {
  hasInputForm?: HasInputForm | undefined;
}

const serializeRef = (ref: ReferenceTargetMeta) => ({
  entity: ref.entity, path: ref.path, pkField: ref.pkField,
  choice: ref.choice.map((c) => ({ key: c.key, field: c.field, view: c.view, ...(c.currency ? { currency: c.currency } : {}) })),
  ...(ref.maxLimit !== undefined ? { maxLimit: ref.maxLimit } : {}),
});

const serializeField = (e: RecordFieldEntryMeta) => ({
  key: e.key, field: e.field.name, label: e.label, view: e.viewKind,
  ...(e.currency ? { currency: e.currency } : {}),
  ...(e.reference ? { reference: serializeRef(e.reference) } : {}),
  ...(e.link ? { link: true } : {}),
});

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

function serializeBlock(block: RecordSectionBlock): unknown {
  if (block.kind === "fields") return { kind: "fields", key: block.key, entries: block.entries.map(serializeField) };
  if (block.kind === "section") return { kind: "section", key: block.key, groupName: block.groupName, title: block.title, entries: block.entries.map(serializeField), nestedBlocks: block.nestedBlocks.map(serializeBlock) };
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
  const fieldDescType = w.useType("ReferenceTargetSpec", ANGULAR);
  w.line(`export const ${camel}RecordLayout: { readonly entity: string; readonly path: string; readonly pkField?: string; readonly maxLimit?: number; readonly leadingFields: readonly { readonly key: string; readonly field: string; readonly label: string; readonly view: string; readonly currency?: { readonly currency: string; readonly locale: string }; readonly reference?: ${fieldDescType}; readonly link?: boolean }[]; readonly blocks: readonly unknown[] } = `, json({
    entity: name, path, ...(pk ? { pkField: pk.fieldName } : {}), ...(maxLimit !== undefined ? { maxLimit } : {}),
    leadingFields: layout.leadingFields.map(serializeField),
    blocks: layout.blocks.map(serializeBlock),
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
  const onInit = w.useType("OnInit", "@angular/core");
  const onDestroy = w.useType("OnDestroy", "@angular/core");
  const inputFn = w.use("input", "@angular/core");
  const recCtrl = w.use("RecordController", ANGULAR);
  const refCtrl = w.use("ReferenceBatchController", ANGULAR);
  const screensTok = w.use("ScreensToken", ANGULAR);
  const fetcherTok = w.use("EntityFetcherToken", ANGULAR);
  const resolveVal = w.use("resolveRecordFieldValue", ANGULAR);
  const resolveNotice = w.use("resolvePartNotice", ANGULAR);
  const wordsOverride = w.use("lookupWordOverride", "@metaobjectsdev/runtime-web");

  w.blank();
  w.block(`@${w.use("Component", "@angular/core")}({`, () => {
    w.line(`selector: ${str(`${name.toLowerCase()}-record`)},`);
    w.line("standalone: true,");
    w.line("imports: ", arr([w.use("CommonModule", "@angular/common")]), ",");
    w.line("template: `<article [attr.data-entity]=\"'${name}'\"><p *ngIf=\"notice() as n\">{{ n.message }}</p><dl *ngIf=\"controller.record()\"><ng-container *ngFor=\"let f of fieldEntries()\"><dt>{{ f.label }}</dt><dd>{{ f.text }}</dd></ng-container></dl></article>`,".replace("${name}", name));
  }, "})");
  w.block(`export class ${name}RecordComponent implements ${onInit}, ${onDestroy} {`, () => {
    w.line(`private readonly screens = ${injectFn}(${screensTok}, { optional: true }) ?? undefined;`);
    w.line(`private readonly fetcher = ${injectFn}(${fetcherTok}, { optional: true }) ?? undefined;`);
    w.line(`readonly record = ${inputFn}<${row} | undefined>(undefined);`);
    if (pk) w.line(`readonly id = ${inputFn}<${pk.tsType} | undefined>(undefined);`);
    w.line(`readonly title = ${inputFn}<string | undefined>(undefined);`);
    if (layout.hasViewGroup) {
      w.line(`readonly fields = ${inputFn}<Partial<Record<${name}RecordEntryKey, (record: ${row}, value: unknown) => unknown>> | undefined>(undefined);`);
      w.line(`readonly sections = ${inputFn}<Partial<Record<${name}RecordSectionKey, (record: ${row}) => unknown>> | undefined>(undefined);`);
    }
    w.line(`readonly controller = new ${recCtrl}<${row}>(${str(path)}, { screens: this.screens, fetcher: this.fetcher });`);
    w.line(`readonly references = new ${refCtrl}({ screens: this.screens, fetcher: this.fetcher });`);
    if (offered !== undefined) {
      w.line(`readonly actions = new ${w.use("RecordActionsController", ANGULAR)}(${camel}Actions, { screens: this.screens, fetcher: this.fetcher });`);
    }
    w.block("ngOnInit(): void {", () => {
      w.line("const rec = this.record();");
      w.line("if (rec !== undefined) { this.controller.setInitialRecord(rec); }");
      if (pk) w.line("else if (this.id() !== undefined) { void this.controller.load(this.id()); }");
      if (offered !== undefined) w.line("this.actions.setRecord(this.controller.record());");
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
          w.line(`const custom = this.fields()?.[e.key as ${name}RecordEntryKey];`);
          w.line(`const text = custom ? String(custom(rec as unknown as ${row}, val) ?? "") : (e.reference ? this.references.display(val, e.reference, { draw: this.screens?.draw as never, open: this.screens?.open as never, link: Boolean(e.link) }).text : ${resolveVal}(this.screens?.draw as never, e.view, val, { field: e.key, record: rec }, e.currency).text);`);
        } else {
          w.line(`const text = e.reference ? this.references.display(val, e.reference, { draw: this.screens?.draw as never, open: this.screens?.open as never, link: Boolean(e.link) }).text : ${resolveVal}(this.screens?.draw as never, e.view, val, { field: e.key, record: rec }, e.currency).text;`);
        }
        w.line(`return { key: e.key, label: ${wordsOverride}(words, \`${name}.\${e.field}.label\`, rec) ?? e.label, text };`);
      }, "});");
    });
  });
}
