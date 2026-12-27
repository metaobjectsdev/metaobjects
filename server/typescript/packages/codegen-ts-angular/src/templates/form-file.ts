// Angular 18 form template — emits `<Entity>.form.component.ts`.
// Reuses `@metaobjectsdev/codegen-ts/templates/form-whole` so Angular and React share the
// exact same takesInput, view-group, view-validator, dependent-field, joined-section,
// reference-picker, defaults, and operation-input rules.

import {
  arr, json, props, str, TsWriter,
  assertNoProjectionWriteGroup, effectivePackage, entityModuleSpecifier, flatSurfaceFields,
  GENERATED_EDIT_NOTE, GENERATED_HEADER, getPkFields, isCredentialField, restPath,
  VIEW_CONTEXT_FORM, viewForContext, type RenderContext,
} from "@metaobjectsdev/codegen-ts/engine";
import { labelForEntry, viewKindForEntry } from "@metaobjectsdev/codegen-ts/templates/field-meta";
import {
  collectJoinedSections, collectLayoutSectionKeys, collectWholeViewValidatorChecks,
  extractDependentFieldRules, extractModelDefaults, extractReferencePickers, findLockField,
  flattenLayoutFields, isOperationInputObject, modelUsesWholeForms, resolveWholeFormLayout,
  type FormLayoutNode, type WholeFormFieldEntry, type WholeFormViewCheck,
} from "@metaobjectsdev/codegen-ts/templates/form-whole";
import {
  databaseDefaultExpression, FIELD_ATTR_FORM_EXCLUDE, FIELD_ATTR_MAX_LENGTH,
  FIELD_ATTR_REQUIRED, FIELD_SUBTYPE_BOOLEAN, FIELD_SUBTYPE_CURRENCY, FIELD_SUBTYPE_OBJECT,
  isCurrentTimestampExpression, takesInput, tenantOwnerFieldOf,
  VIEW_SUBTYPE_CHECKBOX, VIEW_SUBTYPE_IMAGE, type MetaField, type MetaObject,
} from "@metaobjectsdev/metadata";

const ANGULAR = "@metaobjectsdev/angular";

function defaultVisibleFields(entity: MetaObject): MetaField[] {
  const tenantOwner = tenantOwnerFieldOf(entity);
  const generatedPk = new Set(entity.primaryIdentity()?.attr("generation") && entity.primaryIdentity()?.attr("generation") !== "assigned" ? getPkFields(entity) : []);
  return flatSurfaceFields(entity).filter((f) =>
    f.attr(FIELD_ATTR_FORM_EXCLUDE) !== true
    && f.name !== tenantOwner
    && !isCredentialField(f)
    && !generatedPk.has(f.name)
    && !isCurrentTimestampExpression(databaseDefaultExpression(f)));
}

function fieldChecks(entries: readonly WholeFormFieldEntry[]): WholeFormViewCheck[] {
  const out: WholeFormViewCheck[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.mode !== "input" || seen.has(e.field.name)) continue;
    seen.add(e.field.name);
    const f = e.field;
    if (f.isRequired) out.push({ kind: "required", fieldName: f.name, nonEmptyString: f.subType === "string", message: `${labelForEntry(f, e.view)} is required` });
    const max = f.attr(FIELD_ATTR_MAX_LENGTH);
    if (typeof max === "number") out.push({ kind: "maxLength", fieldName: f.name, value: max, message: `Must be ${max} characters or fewer` });
  }
  return [...out, ...collectWholeViewValidatorChecks(entries)];
}

function blankFieldsOf(entries: readonly WholeFormFieldEntry[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.mode !== "input" || seen.has(e.field.name)) continue;
    seen.add(e.field.name);
    const f = e.field;
    if (f.attr(FIELD_ATTR_REQUIRED) === true || f.subType === FIELD_SUBTYPE_OBJECT || f.resolvedIsArray()) continue;
    const k = e.view?.subType ?? null;
    if (k === VIEW_SUBTYPE_CHECKBOX || k === VIEW_SUBTYPE_IMAGE) continue;
    out.push(f.name);
  }
  return out;
}

function serializeLayoutNode(node: FormLayoutNode): unknown {
  if (node.kind === "field") {
    const e = node.entry;
    return { kind: "field", key: e.key, field: e.field.name, mode: e.mode, duplicateOfInput: e.duplicateOfInput, view: viewKindForEntry(e.field, e.view), label: labelForEntry(e.field, e.view) };
  }
  if (node.kind === "section") return { kind: "section", key: node.key, title: node.title, items: node.items.map(serializeLayoutNode) };
  return {
    kind: "joinedSection", key: node.spec.key, title: node.spec.title, fkField: node.spec.fkField,
    targetEntity: node.spec.target.name,
    entries: node.spec.entries.map((e) => ({ key: e.key, field: e.field.name, mode: e.mode, duplicateOfInput: e.duplicateOfInput, view: viewKindForEntry(e.field, e.view), label: labelForEntry(e.field, e.view) })),
  };
}

function controlDefaultFor(field: MetaField): string {
  return field.subType === FIELD_SUBTYPE_BOOLEAN ? "false" : field.subType === FIELD_SUBTYPE_CURRENCY ? "0" : str("");
}

function controlValidatorsFor(field: MetaField, validators: () => string): string[] {
  const out: string[] = [];
  if (field.isRequired) out.push(`${validators()}.required`);
  const max = field.attr(FIELD_ATTR_MAX_LENGTH);
  if (typeof max === "number") out.push(`${validators()}.maxLength(${max})`);
  return out;
}

/** The Angular form component for `entity`, as a file. */
export function renderFormFile(entity: MetaObject, ctx: RenderContext): string {
  const w = new TsWriter();
  writeFormFile(w, entity, ctx);
  return w.toString();
}

/** Write `<Entity>FormComponent` into `w`. */
export function writeFormFile(w: TsWriter, entity: MetaObject, ctx: RenderContext): void {
  assertNoProjectionWriteGroup(entity);
  const isOpInput = isOperationInputObject(entity, ctx.loadedRoot);
  const entityName = isOpInput ? ctx.valueObjectEmittedName(entity) : entity.name;
  const entityFileSpec = entityModuleSpecifier(ctx.selfTarget, ctx.entityModuleTarget, effectivePackage(entity), entityName, ctx.extStyle);

  if (modelUsesWholeForms(entity, ctx.loadedRoot)) {
    writeWholeFormFile(w, entity, entityName, entityFileSpec, isOpInput, ctx);
    return;
  }

  // Non-grouped entity form: honours `takesInput` + `viewForContext("form")` while keeping reactive FormBuilder ergonomics.
  const fields = defaultVisibleFields(entity);
  const createFields = fields.filter((f) => takesInput(f, "create", entity));
  const updateReadOnly = fields.filter((f) => !takesInput(f, "update", entity));
  for (const f of fields) viewForContext(f, VIEW_CONTEXT_FORM, entity); // enforces #356 view selection

  w.header(`// ${GENERATED_HEADER}-angular — ${GENERATED_EDIT_NOTE}`, `// Source metadata: ${entityName} (${entity.fqn()})`);
  const row = w.useType(entityName, entityFileSpec, `${entityName}Row`);
  const validators = (): string => w.use("Validators", "@angular/forms");
  const controls = props();
  for (const f of createFields) controls.set(f.name, arr([controlDefaultFor(f), arr(controlValidatorsFor(f, validators))]));

  w.blank();
  w.block(`@${w.use("Component", "@angular/core")}({`, () => {
    w.line(`selector: ${str(`${entityName.toLowerCase()}-form`)},`);
    w.line("standalone: true,");
    w.line("imports: ", arr([w.use("CommonModule", "@angular/common"), w.use("ReactiveFormsModule", "@angular/forms"), w.use("CurrencyInputComponent", ANGULAR)]), ",");
    w.block("template: `", () => {
      w.block('<form [formGroup]="form" (ngSubmit)="onSubmit()">', () => {
        for (const f of createFields) {
          const label = labelForEntry(f, viewForContext(f, VIEW_CONTEXT_FORM, entity));
          const control = `formControlName="${f.name}"`;
          if (f.subType === FIELD_SUBTYPE_BOOLEAN) w.line(`<label>${label}<input type="checkbox" ${control} /></label>`);
          else if (f.subType === FIELD_SUBTYPE_CURRENCY) w.line(`<label>${label}<mo-currency-input ${control}></mo-currency-input></label>`);
          else w.line(`<label>${label}<input type="text" ${control} /></label>`);
        }
        for (const f of updateReadOnly) {
          const label = labelForEntry(f, viewForContext(f, VIEW_CONTEXT_FORM, entity));
          w.line(`<div *ngIf="mode() === 'update'" data-readonly="${f.name}"><dt>${label}</dt><dd>{{ entity()?.[${str(f.name)}] }}</dd></div>`);
        }
        w.line('<button type="submit" [disabled]="form.invalid || form.pristine">Save</button>');
      }, "</form>");
    }, "`,");
  }, "})");
  w.block(`export class ${entityName}FormComponent {`, () => {
    w.line(`private readonly fb = ${w.use("inject", "@angular/core")}(${w.use("FormBuilder", "@angular/forms")});`);
    w.line(`readonly mode = ${w.use("input", "@angular/core")}<"create" | "update">("create");`);
    w.line(`readonly entity = ${w.use("input", "@angular/core")}<${row} | null>(null);`);
    w.line(`readonly submitted = ${w.use("output", "@angular/core")}<Partial<${row}>>();`);
    w.line("readonly form = this.fb.group(", controls, ");");
    w.block("onSubmit(): void {", () => {
      w.line("if (this.form.invalid) return;");
      w.line(`this.submitted.emit(this.form.value as Partial<${row}>);`);
    });
  });
}

function writeWholeFormFile(
  w: TsWriter,
  entity: MetaObject,
  entityName: string,
  entityFileSpec: string,
  isOpInput: boolean,
  ctx: RenderContext,
): void {
  const defaults = defaultVisibleFields(entity);
  const createLayout = resolveWholeFormLayout(entity, "create", undefined, defaults);
  const updateLayout = isOpInput ? createLayout : resolveWholeFormLayout(entity, "update", undefined, defaults);
  const createEntries = flattenLayoutFields(createLayout);
  const updateEntries = flattenLayoutFields(updateLayout);
  const joinedSpecs = isOpInput ? [] : collectJoinedSections(updateLayout);
  const pickers = extractReferencePickers(entity, ctx.loadedRoot);
  const fieldKeys = [...new Set([...createEntries, ...updateEntries].map((e) => e.key))];
  const sectionKeys = [...new Set([...collectLayoutSectionKeys(createLayout), ...collectLayoutSectionKeys(updateLayout)])];
  const camel = entityName.charAt(0).toLowerCase() + entityName.slice(1);
  const pkField = isOpInput ? undefined : getPkFields(entity)[0];
  const lockField = isOpInput ? undefined : findLockField(entity);

  const descriptor = {
    entityName,
    ...(isOpInput ? {} : { entityPath: restPath(entity) }),
    ...(pkField !== undefined ? { pkField } : {}),
    ...(lockField !== undefined ? { lockField } : {}),
    editable: !isOpInput,
    modelDefaults: extractModelDefaults(entity),
    dependentRules: extractDependentFieldRules(entity),
    createEditableFields: [...new Set(createEntries.filter((e) => e.mode === "input").map((e) => e.field.name))],
    updateEditableFields: [...new Set(updateEntries.filter((e) => e.mode === "input").map((e) => e.field.name))],
    createBlankFields: blankFieldsOf(createEntries),
    updateBlankFields: blankFieldsOf(updateEntries),
    createChecks: fieldChecks(createEntries),
    updateChecks: fieldChecks(updateEntries),
    ...(joinedSpecs.length > 0 ? {
      joinedSections: joinedSpecs.map((s) => ({
        key: s.key, relationship: s.relationshipName, fkField: s.fkField,
        targetEntity: s.target.name, targetPath: s.targetPath, targetPkField: s.targetPkField,
        targetChoiceFields: [...s.targetChoiceFields],
        ...(s.targetLockField ? { targetLockField: s.targetLockField } : {}),
        targetUpdatePermission: s.targetUpdatePermission, title: s.title,
        editableFields: [...s.editableFields], blankFields: [...s.blankFields],
        checks: fieldChecks(s.entries), dependentRules: [...s.dependentRules],
      })),
    } : {}),
  };

  w.header(`// ${GENERATED_HEADER}-angular — ${GENERATED_EDIT_NOTE}`, `// Source metadata: ${entityName} (${entity.fqn()})`);
  const row = w.useType(entityName, entityFileSpec, `${entityName}Row`);
  w.blank();
  w.line(`export type ${entityName}FormFieldKey = ${fieldKeys.length === 0 ? "never" : fieldKeys.map(str).join(" | ")};`);
  w.line(`export type ${entityName}FormSectionKey = ${sectionKeys.length === 0 ? "never" : sectionKeys.map(str).join(" | ")};`);
  w.blank();
  w.line(`export const ${camel}FormDescriptor: ${w.useType("WholeFormDescriptor", ANGULAR)} = `, json(descriptor), ";");
  w.line(`export const ${camel}FormLayout = `, json({ create: createLayout.map(serializeLayoutNode), update: updateLayout.map(serializeLayoutNode) }), " as const;");
  if (pickers.size > 0) {
    w.line(`export const ${camel}FormPickers = `, json(Object.fromEntries([...pickers.entries()].map(([k, p]) => [k, { targetPath: p.targetPath, pkField: p.pkField, choiceFields: [...p.choiceFields], numericKey: p.numericKey, ...(p.maxLimit !== undefined ? { maxLimit: p.maxLimit } : {}) }]))), " as const;");
  }

  const injectFn = w.use("inject", "@angular/core");
  const inputFn = w.use("input", "@angular/core");
  const outputFn = w.use("output", "@angular/core");
  const onInit = w.useType("OnInit", "@angular/core");
  const onDestroy = w.useType("OnDestroy", "@angular/core");
  const ctrl = w.use("WholeFormController", ANGULAR);
  const screensTok = w.use("ScreensToken", ANGULAR);
  const fetcherTok = w.use("EntityFetcherToken", ANGULAR);

  w.blank();
  w.block(`@${w.use("Component", "@angular/core")}({`, () => {
    w.line(`selector: ${str(`${entityName.toLowerCase()}-form`)},`);
    w.line("standalone: true,");
    w.line("imports: ", arr([w.use("CommonModule", "@angular/common"), w.use("CurrencyInputComponent", ANGULAR)]), ",");
    w.line(`template: \`<form (ngSubmit)="onSubmit()"><button type="submit" [disabled]="controller.isSaving()">Save</button></form>\`,`);
  }, "})");
  w.block(`export class ${entityName}FormComponent implements ${onInit}, ${onDestroy} {`, () => {
    w.line(`private readonly screens = ${injectFn}(${screensTok}, { optional: true }) ?? undefined;`);
    w.line(`private readonly fetcher = ${injectFn}(${fetcherTok}, { optional: true }) ?? undefined;`);
    w.line(`readonly mode = ${inputFn}<"create" | "update" | undefined>(undefined);`);
    w.line(`readonly id = ${inputFn}<string | number | undefined>(undefined);`);
    w.line(`readonly defaultValues = ${inputFn}<Partial<${row}> | undefined>(undefined);`);
    w.line(`readonly parent = ${inputFn}<Partial<${row}> | undefined>(undefined);`);
    w.line(`readonly initialValues = ${inputFn}<Partial<${row}> | undefined>(undefined);`);
    w.line(`readonly given = ${inputFn}<Partial<${row}> | undefined>(undefined);`);
    w.line(`readonly done = ${outputFn}<${row}>();`);
    w.line(`readonly controller = new ${ctrl}<${row}>(${camel}FormDescriptor, { screens: this.screens, fetcher: this.fetcher, onDone: (saved) => this.done.emit(saved) });`);
    w.block("ngOnInit(): void {", () => {
      w.line("this.controller.open({ mode: this.mode(), id: this.id(), defaultValues: this.defaultValues(), parent: this.parent(), initialValues: this.initialValues(), given: this.given(), screens: this.screens, fetcher: this.fetcher, onDone: (saved) => this.done.emit(saved) });");
    });
    w.block("ngOnDestroy(): void {", () => { w.line("this.controller.destroy();"); });
    w.block("onSubmit(): Promise<boolean> {", () => { w.line("return this.controller.submit();"); });
  });
}
