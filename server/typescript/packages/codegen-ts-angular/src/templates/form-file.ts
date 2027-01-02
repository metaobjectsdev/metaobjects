// Angular 18 form template — emits `<Entity>.form.component.ts`.
// Reuses `@metaobjectsdev/codegen-ts/templates/form-whole` so Angular and React share the
// exact same takesInput, view-group, view-validator, dependent-field, joined-section,
// reference-picker, defaults, and operation-input rules.

import {
  arr, importType, json, jsonNamesMember, props, str, TsWriter,
  assertNoProjectionWriteGroup, effectivePackage, entityModuleSpecifier, flatSurfaceFields,
  GENERATED_EDIT_NOTE, GENERATED_HEADER, getPkFields, isAppendOnlyObject, isCredentialField,
  restPath, VIEW_CONTEXT_FORM, viewForContext, type RenderContext,
} from "@metaobjectsdev/codegen-ts/engine";
import { currencyMetaForEntry, labelForEntry, viewKindForEntry } from "@metaobjectsdev/codegen-ts/templates/field-meta";
import {
  collectJoinedSections, collectLayoutSectionKeys, collectWholeViewValidatorChecks,
  extractDependentFieldRules, extractModelDefaults, extractReferencePickers, findLockField,
  flattenLayoutFields, isOperationInputObject, modelUsesWholeForms, resolveWholeFormLayout,
  type FormLayoutNode, type WholeFormFieldEntry, type WholeFormViewCheck,
} from "@metaobjectsdev/codegen-ts/templates/form-whole";
import {
  databaseDefaultExpression, FIELD_ATTR_FORM_EXCLUDE, FIELD_ATTR_MAX_LENGTH,
  FIELD_ATTR_REQUIRED, FIELD_SUBTYPE_BOOLEAN, FIELD_SUBTYPE_CURRENCY, FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_ENUM, FIELD_SUBTYPE_FLOAT, FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_OBJECT, FIELD_SUBTYPE_TIME, FIELD_SUBTYPE_TIMESTAMP,
  hasStartingValue, isCurrentTimestampExpression, takesInput, tenantOwnerFieldOf,
  VIEW_SUBTYPE_CHECKBOX, VIEW_SUBTYPE_IMAGE, type MetaField, type MetaObject,
} from "@metaobjectsdev/metadata";

const ANGULAR = "@metaobjectsdev/angular";
const JSON_NAMES_TYPE = importType("JsonNames", ANGULAR);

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

function fieldChecks(entries: readonly WholeFormFieldEntry[], mode: "create" | "update"): WholeFormViewCheck[] {
  const out: WholeFormViewCheck[] = [];
  const seen = new Set<string>();
  const startingFields = new Set<string>();
  for (const e of entries) {
    if (e.mode !== "input" || seen.has(e.field.name)) continue;
    seen.add(e.field.name);
    const f = e.field;
    if (hasStartingValue(f)) startingFields.add(f.name);
    if (f.isRequired && !(mode === "create" && hasStartingValue(f))) {
      out.push({ kind: "required", fieldName: f.name, nonEmptyString: f.subType === "string", message: `${labelForEntry(f, e.view)} is required` });
    }
    const max = f.attr(FIELD_ATTR_MAX_LENGTH);
    if (typeof max === "number") out.push({ kind: "maxLength", fieldName: f.name, value: max, message: `Must be ${max} characters or fewer` });
  }
  const viewChecks = collectWholeViewValidatorChecks(entries).filter(
    (c) => !(mode === "create" && c.kind === "required" && startingFields.has(c.fieldName)),
  );
  return [...out, ...viewChecks];
}

function blankFieldsOf(entries: readonly WholeFormFieldEntry[], mode: "create" | "update"): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.mode !== "input" || seen.has(e.field.name)) continue;
    seen.add(e.field.name);
    const f = e.field;
    if ((f.attr(FIELD_ATTR_REQUIRED) === true && !(mode === "create" && hasStartingValue(f)))
      || f.subType === FIELD_SUBTYPE_OBJECT || f.resolvedIsArray()) continue;
    if (f.subType === FIELD_SUBTYPE_BOOLEAN) continue;
    const k = e.view?.subType ?? null;
    if (k === VIEW_SUBTYPE_CHECKBOX || k === VIEW_SUBTYPE_IMAGE) continue;
    out.push(f.name);
  }
  return out;
}

const NUMERIC_SUBTYPES = new Set<string>([
  FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT, FIELD_SUBTYPE_CURRENCY,
]);

function fieldInputType(f: MetaField): string {
  if (f.subType === FIELD_SUBTYPE_CURRENCY) return "currency";
  if (f.subType === FIELD_SUBTYPE_BOOLEAN) return "boolean";
  if (f.subType === FIELD_SUBTYPE_DATE) return "date";
  if (f.subType === FIELD_SUBTYPE_TIME) return "time";
  if (f.subType === FIELD_SUBTYPE_TIMESTAMP) return "timestamp";
  if (f.subType === FIELD_SUBTYPE_ENUM) return "enum";
  if (f.subType === "decimal") return "decimal";
  if (NUMERIC_SUBTYPES.has(f.subType)) return "number";
  if (f.subType === FIELD_SUBTYPE_OBJECT) return "object";
  return "string";
}

function serializeFieldEntry(e: WholeFormFieldEntry, mode: "create" | "update") {
  const f = e.field;
  const currency = currencyMetaForEntry(f, e.view);
  const rawVals = f.subType === FIELD_SUBTYPE_ENUM ? f.attr("values") : undefined;
  const options = Array.isArray(rawVals) ? rawVals.map((v) => String(v)) : undefined;
  const required = f.isRequired && !(mode === "create" && hasStartingValue(f));
  return {
    kind: "field" as const,
    key: e.key,
    field: f.name,
    mode: e.mode,
    duplicateOfInput: e.duplicateOfInput,
    view: viewKindForEntry(f, e.view),
    label: labelForEntry(f, e.view),
    fieldType: fieldInputType(f),
    ...(required ? { required: true } : {}),
    ...(options && options.length > 0 ? { options } : {}),
    ...(currency ? { currency } : {}),
    ...(f.resolvedIsArray() ? { isArray: true } : {}),
  };
}

function serializeLayoutNode(node: FormLayoutNode, mode: "create" | "update"): unknown {
  if (node.kind === "field") return serializeFieldEntry(node.entry, mode);
  if (node.kind === "section") return { kind: "section", key: node.key, title: node.title, items: node.items.map((n) => serializeLayoutNode(n, mode)) };
  return {
    kind: "joinedSection", key: node.spec.key, title: node.spec.title, fkField: node.spec.fkField,
    targetEntity: node.spec.target.name,
    entries: node.spec.entries.map((e) => serializeFieldEntry(e, "update")),
  };
}

function controlDefaultFor(field: MetaField, modelDefaults: Readonly<Record<string, unknown>>): string {
  if (field.name in modelDefaults) return JSON.stringify(modelDefaults[field.name]);
  return field.subType === FIELD_SUBTYPE_BOOLEAN ? "false" : field.subType === FIELD_SUBTYPE_CURRENCY ? "0" : str("");
}

function controlValidatorsFor(field: MetaField, validators: () => string): string[] {
  const out: string[] = [];
  if (field.isRequired && !hasStartingValue(field)) out.push(`${validators()}.required`);
  const max = field.attr(FIELD_ATTR_MAX_LENGTH);
  if (typeof max === "number") out.push(`${validators()}.maxLength(${max})`);
  return out;
}

/** What a project may ask of one form file. */
export interface AngularFormFileOptions {
  /** The form guides the person filling it in, and takes `guided`, `testId`, `optionalMark` and `onCancel`. */
  readonly guided?: boolean | undefined;
  /** `entity` is the input of an operation: the form gives its values to the page. */
  readonly operationInput?: boolean | undefined;
}

/** The Angular form component for `entity`, as a file. */
export function renderFormFile(entity: MetaObject, ctx: RenderContext, opts: AngularFormFileOptions = {}): string {
  const w = new TsWriter();
  writeFormFile(w, entity, ctx, opts);
  return w.toString();
}

/** Write `<Entity>FormComponent` into `w`. */
export function writeFormFile(w: TsWriter, entity: MetaObject, ctx: RenderContext, opts: AngularFormFileOptions = {}): void {
  assertNoProjectionWriteGroup(entity);
  const isOpInput = opts.operationInput ?? isOperationInputObject(entity, ctx.loadedRoot);
  const guided = opts.guided === true;
  const entityName = isOpInput ? ctx.valueObjectEmittedName(entity) : entity.name;
  const entityFileSpec = entityModuleSpecifier(ctx.selfTarget, ctx.entityModuleTarget, effectivePackage(entity), entityName, ctx.extStyle);

  if (guided || isOpInput || modelUsesWholeForms(entity, ctx.loadedRoot)) {
    writeWholeFormFile(w, entity, entityName, entityFileSpec, isOpInput, guided, ctx);
    return;
  }

  // Non-grouped entity form: honours `takesInput` + `viewForContext("form")` while keeping reactive FormBuilder ergonomics.
  const appendOnly = isAppendOnlyObject(entity);
  const fields = defaultVisibleFields(entity);
  const createFields = fields.filter((f) => takesInput(f, "create", entity));
  const updateReadOnly = appendOnly ? [] : fields.filter((f) => !takesInput(f, "update", entity));
  for (const f of fields) viewForContext(f, VIEW_CONTEXT_FORM, entity); // enforces #356 view selection

  const modelDefaults = extractModelDefaults(entity);
  const optionalBoolFields = createFields
    .filter((f) => f.subType === FIELD_SUBTYPE_BOOLEAN && !f.resolvedIsArray() && (!f.isRequired || hasStartingValue(f)) && !(f.name in modelDefaults))
    .map((f) => f.name);
  const dbDefaultBlankFields = createFields
    .filter((f) => f.subType !== FIELD_SUBTYPE_BOOLEAN && f.subType !== FIELD_SUBTYPE_OBJECT && !f.resolvedIsArray() && hasStartingValue(f) && !(f.name in modelDefaults))
    .map((f) => f.name);
  const editRequiredDefaultFields = appendOnly
    ? []
    : createFields.filter((f) => f.isRequired && hasStartingValue(f) && f.subType !== FIELD_SUBTYPE_BOOLEAN).map((f) => f.name);

  w.header(`// ${GENERATED_HEADER}-angular — ${GENERATED_EDIT_NOTE}`, `// Source metadata: ${entityName} (${entity.fqn()})`);
  const row = w.useType(entityName, entityFileSpec, `${entityName}Row`);
  const validators = (): string => w.use("Validators", "@angular/forms");
  const controls = props();
  for (const f of createFields) controls.set(f.name, arr([controlDefaultFor(f, modelDefaults), arr(controlValidatorsFor(f, validators))]));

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
    if (!appendOnly) {
      w.line(`readonly mode = ${w.use("input", "@angular/core")}<"create" | "update">("create");`);
      w.line(`readonly entity = ${w.use("input", "@angular/core")}<${row} | null>(null);`);
    }
    w.line(`readonly submitted = ${w.use("output", "@angular/core")}<Partial<${row}>>();`);
    w.line("readonly form = this.fb.group(", controls, ");");
    w.block("onSubmit(): void {", () => {
      w.line("if (this.form.invalid) return;");
      if (editRequiredDefaultFields.length > 0) {
        w.block('if (this.mode() === "update") {', () => {
          w.line("const raw = this.form.value as Record<string, unknown>;");
          w.block(`for (const key of ${JSON.stringify(editRequiredDefaultFields)}) {`, () => {
            w.line('if (raw[key] === "" || raw[key] == null) return;');
          });
        });
      }
      if (optionalBoolFields.length === 0 && dbDefaultBlankFields.length === 0) {
        w.line(`this.submitted.emit(this.form.value as Partial<${row}>);`);
      } else {
        w.line("const value: Record<string, unknown> = { ...this.form.value };");
        for (const name of optionalBoolFields) {
          w.line(`if (!this.form.controls.${name}.dirty) delete value.${name};`);
        }
        if (dbDefaultBlankFields.length > 0) {
          const omitOnCreate = () => {
            for (const name of dbDefaultBlankFields) {
              w.line(`if (value.${name} === "" || value.${name} === undefined) delete value.${name};`);
            }
          };
          if (appendOnly) omitOnCreate();
          else w.block('if (this.mode() !== "update") {', omitOnCreate);
        }
        w.line(`this.submitted.emit(value as Partial<${row}>);`);
      }
    });
  });
}

function writeWholeFormFile(
  w: TsWriter,
  entity: MetaObject,
  entityName: string,
  entityFileSpec: string,
  isOpInput: boolean,
  guided: boolean,
  ctx: RenderContext,
): void {
  const pkFields = isOpInput ? [] : getPkFields(entity);
  const compositePk = pkFields.length > 1;
  const editable = !isOpInput && !isAppendOnlyObject(entity) && !compositePk;
  const defaults = defaultVisibleFields(entity);
  const createLayout = resolveWholeFormLayout(entity, "create", undefined, defaults);
  const updateLayout = editable ? resolveWholeFormLayout(entity, "update", undefined, defaults) : createLayout;
  const createEntries = flattenLayoutFields(createLayout);
  const updateEntries = flattenLayoutFields(updateLayout);
  const joinedSpecs = !editable ? [] : collectJoinedSections(updateLayout);
  const pickers = extractReferencePickers(entity, ctx.loadedRoot);
  const fieldKeys = [...new Set([...createEntries, ...updateEntries].map((e) => e.key))];
  const sectionKeys = [...new Set([...collectLayoutSectionKeys(createLayout), ...collectLayoutSectionKeys(updateLayout)])];
  const camel = entityName.charAt(0).toLowerCase() + entityName.slice(1);
  const pkField = isOpInput || compositePk ? undefined : pkFields[0];
  const lockField = isOpInput ? undefined : findLockField(entity);

  const fieldTypes: Record<string, "number" | "boolean"> = {};
  for (const f of entity.fields()) {
    if (f.resolvedIsArray()) continue;
    if (f.subType === FIELD_SUBTYPE_BOOLEAN) fieldTypes[f.name] = "boolean";
    else if (NUMERIC_SUBTYPES.has(f.subType)) fieldTypes[f.name] = "number";
  }

  const createOmittedFields = isOpInput ? [] : entity.fields().filter((f) => !takesInput(f, "create", entity)).map((f) => f.name);

  const descriptor = {
    entityName,
    ...(isOpInput ? {} : { entityPath: restPath(entity), ...jsonNamesMember(w, entity, JSON_NAMES_TYPE) }),
    ...(pkField !== undefined ? { pkField } : {}),
    ...(lockField !== undefined ? { lockField } : {}),
    editable,
    ...(Object.keys(fieldTypes).length > 0 ? { fieldTypes } : {}),
    modelDefaults: extractModelDefaults(entity),
    dependentRules: extractDependentFieldRules(entity),
    createEditableFields: [...new Set(createEntries.filter((e) => e.mode === "input").map((e) => e.field.name))],
    ...(createOmittedFields.length > 0 ? { createOmittedFields } : {}),
    updateEditableFields: [...new Set(updateEntries.filter((e) => e.mode === "input").map((e) => e.field.name))],
    createBlankFields: blankFieldsOf(createEntries, "create"),
    updateBlankFields: blankFieldsOf(updateEntries, "update"),
    createChecks: fieldChecks(createEntries, "create"),
    updateChecks: fieldChecks(updateEntries, "update"),
    ...(joinedSpecs.length > 0 ? {
      joinedSections: joinedSpecs.map((s) => ({
        key: s.key, relationship: s.relationshipName, fkField: s.fkField,
        targetEntity: s.target.name, targetPath: s.targetPath, targetPkField: s.targetPkField,
        ...jsonNamesMember(w, s.target, JSON_NAMES_TYPE, "targetJsonNames"),
        targetChoiceFields: [...s.targetChoiceFields],
        ...(s.targetLockField ? { targetLockField: s.targetLockField } : {}),
        targetUpdatePermission: s.targetUpdatePermission, title: s.title,
        editableFields: s.editable ? [...s.editableFields] : [], blankFields: s.editable ? [...s.blankFields] : [],
        checks: s.editable ? fieldChecks(s.entries, "update") : [], dependentRules: [...s.dependentRules],
      })),
    } : {}),
    ...(guided ? { guided: true } : {}),
  };

  w.header(
    `// ${GENERATED_HEADER}-angular — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${entityName} (${entity.fqn()})`,
    ...(compositePk
      ? [`// Composite primary key (${pkFields.join(", ")}): single-id edit is omitted; create stays generated.`]
      : []),
  );
  const row = w.useType(entityName, entityFileSpec, `${entityName}Row`);
  const layoutType = w.useType("WholeFormLayout", ANGULAR);
  const draftAdapterType = w.useType("FormDraftAdapter", ANGULAR);
  w.blank();
  w.line(`export type ${entityName}FormFieldKey = ${fieldKeys.length === 0 ? "never" : fieldKeys.map(str).join(" | ")};`);
  w.line(`export type ${entityName}FormSectionKey = ${sectionKeys.length === 0 ? "never" : sectionKeys.map(str).join(" | ")};`);
  w.blank();
  w.line(`export const ${camel}FormDescriptor: ${w.useType("WholeFormDescriptor", ANGULAR)} = `, json(descriptor), ";");
  w.line(`export const ${camel}FormLayout: ${layoutType} = `, json({ create: createLayout.map((n) => serializeLayoutNode(n, "create")), update: updateLayout.map((n) => serializeLayoutNode(n, "update")) }), ";");
  if (pickers.size > 0) {
    const pickerType = w.useType("WholeFormPickerMeta", ANGULAR);
    w.line(`export const ${camel}FormPickers: Readonly<Record<string, ${pickerType}>> = `, json(Object.fromEntries([...pickers.entries()].map(([k, p]) => [k, { targetPath: p.targetPath, pkField: p.pkField, choiceFields: [...p.choiceFields], numericKey: p.numericKey, ...(p.maxLimit !== undefined ? { maxLimit: p.maxLimit } : {}), ...jsonNamesMember(w, p.target, JSON_NAMES_TYPE) }]))), ";");
  }

  const injectFn = w.use("inject", "@angular/core");
  const inputDec = w.use("Input", "@angular/core");
  const outputDec = w.use("Output", "@angular/core");
  const eventEmitter = w.use("EventEmitter", "@angular/core");
  const onInit = w.useType("OnInit", "@angular/core");
  const onChanges = w.useType("OnChanges", "@angular/core");
  const onDestroy = w.useType("OnDestroy", "@angular/core");
  const simpleChanges = w.useType("SimpleChanges", "@angular/core");
  const ctrl = w.use("WholeFormController", ANGULAR);
  const viewComp = w.use("WholeFormViewComponent", ANGULAR);
  const screensTok = w.use("ScreensToken", ANGULAR);
  const fetcherTok = w.use("EntityFetcherToken", ANGULAR);

  w.blank();
  w.block(`@${w.use("Component", "@angular/core")}({`, () => {
    w.line(`selector: ${str(`${entityName.toLowerCase()}-form`)},`);
    w.line("standalone: true,");
    w.line("imports: ", arr([w.use("CommonModule", "@angular/common"), viewComp]), ",");
    w.line(
      `template: \`<mo-whole-form entityName="${entityName}" [controller]="controller" [layout]="formLayout"${pickers.size > 0 ? ' [pickers]="formPickers"' : ""} [screens]="screens" [fetcher]="fetcher" [fields]="$any(fields)" [sections]="$any(sections)" [submitLabel]="submitLabel" [given]="$any(given)" [hideGiven]="${String(isOpInput)}"></mo-whole-form>\`,`,
    );
  }, "})");
  w.block(`export class ${entityName}FormComponent implements ${onInit}, ${onChanges}, ${onDestroy} {`, () => {
    w.line(`readonly screens = ${injectFn}(${screensTok}, { optional: true }) ?? undefined;`);
    w.line(`readonly fetcher = ${injectFn}(${fetcherTok}, { optional: true }) ?? undefined;`);
    w.line(`readonly formLayout = ${camel}FormLayout;`);
    if (pickers.size > 0) w.line(`readonly formPickers = ${camel}FormPickers;`);
    if (!compositePk) {
      w.line(`@${inputDec}() mode?: "create" | "update";`);
      w.line(`@${inputDec}() id?: string | number;`);
      w.line(`@${inputDec}() defaultValues?: Partial<${row}>;`);
    }
    w.line(`@${inputDec}() parent?: Partial<${row}>;`);
    w.line(`@${inputDec}() initialValues?: Partial<${row}>;`);
    w.line(`@${inputDec}() given?: Partial<${row}>;`);
    w.line(`@${inputDec}() onSubmit?: (values: Partial<${row}>) => unknown;`);
    w.line(`@${inputDec}() draft?: ${draftAdapterType} | false${isOpInput ? " = false" : ""};`);
    w.line(`@${inputDec}() submitLabel?: string;`);
    w.line(`@${inputDec}() fields?: Partial<Record<${entityName}FormFieldKey, (ctx: unknown) => unknown>>;`);
    w.line(`@${inputDec}() sections?: Partial<Record<${entityName}FormSectionKey, (ctx: unknown) => unknown>>;`);
    if (guided) {
      const guideOptions = w.useType("WholeFormGuideOptions", ANGULAR);
      w.line(`@${inputDec}() guided?: boolean;`);
      w.line(`@${inputDec}() testId?: ${guideOptions}["testId"];`);
      w.line(`@${inputDec}() optionalMark?: boolean;`);
      w.line(`@${inputDec}() onCancel?: () => void;`);
    }
    w.line(`@${outputDec}() readonly done = new ${eventEmitter}<${row}>();`);
    w.line(`controller!: ${ctrl}<${row}>;`);
    w.block("private buildOptions() {", () => {
      const editOptions = compositePk ? "" : "mode: this.mode, id: this.id, defaultValues: this.defaultValues, ";
      w.line(`return { ${editOptions}parent: this.parent, initialValues: this.initialValues, given: this.given, onSubmit: this.onSubmit, ${guided ? "guided: this.guided, testId: this.testId, optionalMark: this.optionalMark, onCancel: this.onCancel, " : ""}draft: ${isOpInput ? "this.draft ?? false" : "this.draft"}, screens: this.screens, fetcher: this.fetcher, onDone: (saved: ${row}) => this.done.emit(saved) };`);
    });
    w.block("ngOnInit(): void {", () => {
      w.line(`this.controller = new ${ctrl}<${row}>(${camel}FormDescriptor, this.buildOptions());`);
    });
    w.block(`ngOnChanges(changes: ${simpleChanges}): void {`, () => {
      w.line("if (!this.controller) return;");
      const editChecks = compositePk ? "" : 'changes["mode"] || changes["id"] || changes["defaultValues"] || ';
      w.block(`if (${editChecks}changes["parent"] || changes["initialValues"] || changes["given"] || changes["onSubmit"] || changes["draft"]) {`, () => {
        w.line("this.controller.open(this.buildOptions());");
      });
      if (guided) w.line("else this.controller.setGuide(this.buildOptions());");
    });
    w.block("ngOnDestroy(): void {", () => { w.line("this.controller?.destroy();"); });
    w.block("submit(): Promise<boolean> {", () => { w.line("return this.controller.submit();"); });
  });
}
