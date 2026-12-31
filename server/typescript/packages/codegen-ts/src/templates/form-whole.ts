// Whole-form metadata analysis helpers for `templates/form-file.ts` (build 12).
//
// Keeps all screens-whole analysis cleanly separated from the legacy form renderer:
//   - detects whether a model uses groups, view validators, or operation inputs (so models
//     without them stay byte-for-byte identical)
//   - detects operation `@inputRef` value objects so operation input forms are emitted
//   - validates forbidden form group entries (to-many in create/update, to-one
//     `relationship.group` in create) with clear `CodegenError` diagnostics
//   - resolves structured form layout (fields, nested sections, joined `relationship.group`
//     sections in `update`) in exact declaration order
//   - extracts dependent-field rules (`validator.presentIff` / `validator.requiredWhen`),
//     reference pickers (`identity.reference` -> target `choice` + list route), model
//     `@default` literals, and `@autoSet: onUpdate` lock fields.

import { isAppendOnlyObject } from "../append-only.js";
import { CodegenError } from "../errors.js";
import {
  apiPaginationOf,
  AUTO_SET_ON_UPDATE,
  BINDING_ATTR_METHOD,
  BINDING_SUBTYPE_REST,
  CARDINALITY_MANY,
  CARDINALITY_ONE,
  DB_COLUMN_TYPE_JSONB,
  FIELD_ATTR_AUTO_SET,
  FIELD_ATTR_DB_COLUMN_TYPE,
  FIELD_ATTR_DEFAULT,
  FIELD_ATTR_FORM_EXCLUDE,
  FIELD_ATTR_REQUIRED,
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_OBJECT,
  FIELD_SUBTYPE_STRING,
  GROUP_ATTR_VIEWS,
  GROUP_NAME_CHOICE,
  GROUP_NAME_CREATE,
  GROUP_NAME_UPDATE,
  GROUP_SUBTYPE_VIEWS,
  IDENTITY_REFERENCE_ATTR_REFERENCES,
  OBJECT_SUBTYPE_VALUE,
  OPERATION_ATTR_INPUT_REF,
  OPERATION_SUBTYPE_COMMAND,
  RELATIONSHIP_ATTR_CARDINALITY,
  RELATIONSHIP_ATTR_OBJECT_REF,
  RELATIONSHIP_ATTR_SOURCE_REF_FIELD,
  TYPE_API,
  TYPE_BINDING,
  TYPE_GROUP,
  TYPE_OPERATION,
  TYPE_RELATIONSHIP,
  TYPE_VIEW,
  VALIDATOR_ATTR_EQUALS,
  VALIDATOR_ATTR_FIELD,
  VALIDATOR_ATTR_MAX,
  VALIDATOR_ATTR_MIN,
  VALIDATOR_ATTR_PATTERN,
  VALIDATOR_ATTR_WHEN,
  VALIDATOR_SUBTYPE_ARRAY,
  VALIDATOR_SUBTYPE_LENGTH,
  VALIDATOR_SUBTYPE_NUMERIC,
  VALIDATOR_SUBTYPE_PRESENT_IFF,
  VALIDATOR_SUBTYPE_REGEX,
  VALIDATOR_SUBTYPE_REQUIRED,
  VALIDATOR_SUBTYPE_REQUIRED_WHEN,
  VIEW_SUBTYPE_CHECKBOX,
  VIEW_SUBTYPE_IMAGE,
  crudPermission,
  databaseDefaultExpression,
  groupViews,
  isCurrentTimestampExpression,
  isMetaObject,
  isMetaRoot,
  refTarget,
  resolveRelationshipReference,
  lifecyclesOf,
  rulesSettingsOfModel,
  takesInput,
  tenantOwnerFieldOf,
  type MetaData,
  type MetaField,
  type MetaObject,
  type MetaRoot,
  type MetaView,
} from "@metaobjectsdev/metadata";
import { VIEW_CONTEXT_FORM, viewForContext } from "../view-context.js";
import { flatSurfaceFields } from "../flattened.js";
import { getPkFields } from "../pk-resolver.js";
import { hasGeneratedForm, isCredentialField, servesReadApi } from "../api-surface.js";
import { restPath } from "./entity-ui-descriptor.js";
import { humanize, labelForEntry, viewKindForEntry } from "./field-meta.js";
import { drawsWholeForms, modelHasAnyGroup } from "./record-groups.js";
import {
  NUMERIC_FIELD_SUBTYPES,
  crossFieldLiteral,
} from "./zod-validators.js";

export interface WholeFormFieldEntry {
  readonly key: string;
  readonly field: MetaField;
  readonly view: MetaView | undefined;
  readonly mode: "input" | "readOnly";
  readonly duplicateOfInput: boolean;
  readonly fromGroup: boolean;
  readonly groupName: "create" | "update";
}

export interface WholeFormViewCheck {
  readonly kind: "required" | "minLength" | "maxLength" | "regex" | "numMin" | "numMax" | "arrMin" | "arrMax";
  readonly fieldName: string;
  readonly nonEmptyString?: boolean | undefined;
  readonly value?: number | undefined;
  readonly pattern?: string | undefined;
  readonly message: string;
}

export interface JoinedSectionSpec {
  readonly key: string;
  readonly relationshipName: string;
  readonly fkField: string;
  readonly target: MetaObject;
  readonly targetGroup: MetaData;
  readonly targetPath: string;
  readonly targetPkField: string;
  readonly targetChoiceFields: readonly string[];
  readonly targetLockField: string | undefined;
  readonly targetUpdatePermission: string;
  readonly title: string;
  /** False when the joined record is append-only: the section only shows it (ADR-0074). */
  readonly editable: boolean;
  readonly entries: readonly WholeFormFieldEntry[];
  readonly viewChecks: readonly WholeFormViewCheck[];
  readonly editableFields: readonly string[];
  readonly blankFields: readonly string[];
  readonly dependentRules: readonly DependentFieldRuleSpec[];
}

export type FormLayoutNode =
  | { readonly kind: "field"; readonly entry: WholeFormFieldEntry }
  | {
      readonly kind: "section";
      readonly key: string;
      readonly title: string;
      readonly items: readonly FormLayoutNode[];
    }
  | {
      readonly kind: "joinedSection";
      readonly spec: JoinedSectionSpec;
    };

export interface DependentFieldRuleSpec {
  readonly kind: "presentIff" | "requiredWhen";
  readonly field: string;
  readonly when: string;
  readonly equals: string | number | boolean;
  readonly numeric: boolean;
}

export interface ReferencePickerSpec {
  readonly fieldName: string;
  readonly target: MetaObject;
  readonly targetPath: string;
  readonly pkField: string;
  readonly numericKey: boolean;
  readonly choiceFields: readonly string[];
  readonly targetLabel: string;
  /** The configured `api.pagination.maxLimit`, when one is set. */
  readonly maxLimit?: number | undefined;
}

/** True when `entity` is a concrete `object.value` referenced by any operation's `@inputRef`. */
export function isOperationInputObject(entity: MetaObject, root?: MetaRoot): boolean {
  if (entity.subType !== OBJECT_SUBTYPE_VALUE || entity.isAbstract) return false;
  const resolvedRoot = root ?? (isMetaRoot(entity.root()) ? entity.root() : undefined);
  if (resolvedRoot === undefined) return false;
  for (const api of resolvedRoot.childrenOfType(TYPE_API)) {
    for (const op of api.childrenOfType(TYPE_OPERATION)) {
      const target = refTarget(op, OPERATION_ATTR_INPUT_REF);
      if (target === entity) return true;
    }
  }
  return false;
}

/** True when `entity` is a concrete `object.value` referenced by any `operation.command`'s `@inputRef`. */
export function isCommandInputObject(entity: MetaObject, root?: MetaRoot): boolean {
  if (entity.subType !== OBJECT_SUBTYPE_VALUE || entity.isAbstract) return false;
  const resolvedRoot = root ?? (isMetaRoot(entity.root()) ? entity.root() : undefined);
  if (resolvedRoot === undefined) return false;
  for (const api of resolvedRoot.childrenOfType(TYPE_API)) {
    for (const op of api.childrenOfType(TYPE_OPERATION)) {
      if (op.subType !== OPERATION_SUBTYPE_COMMAND) continue;
      if (refTarget(op, OPERATION_ATTR_INPUT_REF) === entity) return true;
    }
  }
  return false;
}

/** True when every `operation.command` referencing `entity` via `@inputRef` uses HTTP `PATCH` or `PUT`. */
export function isOperationUpdateInputObject(entity: MetaObject, root?: MetaRoot): boolean {
  if (entity.subType !== OBJECT_SUBTYPE_VALUE || entity.isAbstract) return false;
  const resolvedRoot = root ?? (isMetaRoot(entity.root()) ? entity.root() : undefined);
  if (resolvedRoot === undefined) return false;
  let found = false;
  for (const api of resolvedRoot.childrenOfType(TYPE_API)) {
    for (const op of api.childrenOfType(TYPE_OPERATION)) {
      if (op.subType !== OPERATION_SUBTYPE_COMMAND) continue;
      if (refTarget(op, OPERATION_ATTR_INPUT_REF) !== entity) continue;
      found = true;
      const binding = op.children().find((c) => c.type === TYPE_BINDING && c.subType === BINDING_SUBTYPE_REST);
      const rawMethod = binding?.attr(BINDING_ATTR_METHOD);
      const method = typeof rawMethod === "string" ? rawMethod.toUpperCase() : "POST";
      if (method !== "PATCH" && method !== "PUT") return false;
    }
  }
  return found;
}

/** True when `formFile()` emits a form for `entity` (writable entity, TPH subtype, or operation `@inputRef`). */
export function hasGeneratedFormTarget(entity: MetaObject, root?: MetaRoot): boolean {
  return hasGeneratedForm(entity) || isOperationInputObject(entity, root);
}

/**
 * True when the model declares at least one `group.views`, at least one validator under a
 * `view.*`, or when `entity` is an operation `@inputRef` value object.
 *
 * Models that satisfy none of these keep the byte-identical legacy form output.
 */
export function modelUsesWholeForms(entity: MetaObject, root?: MetaRoot): boolean {
  if (isOperationInputObject(entity, root)) return true;
  return drawsWholeForms(root !== undefined ? root.objects() : [entity]);
}

function isAutoManagedField(field: MetaField): boolean {
  return isCurrentTimestampExpression(databaseDefaultExpression(field));
}

function readGroupViewList(group: MetaData): string[] {
  const raw = group.attr(GROUP_ATTR_VIEWS);
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === "string");
}

function findEffectiveGroup(obj: MetaObject, name: string): MetaData | undefined {
  return obj
    .children()
    .find((c) => c.type === TYPE_GROUP && c.subType === GROUP_SUBTYPE_VIEWS && c.name === name);
}

function findEffectiveRelationship(obj: MetaObject, name: string): MetaData | undefined {
  return obj.children().find((c) => c.type === TYPE_RELATIONSHIP && c.name === name);
}

function resolveFieldToken(
  fieldMap: ReadonlyMap<string, MetaField>,
  text: string,
): { field: MetaField; view: MetaView | undefined } | undefined {
  const dotIdx = text.indexOf(".");
  if (dotIdx === -1) {
    const field = fieldMap.get(text);
    if (field === undefined) return undefined;
    const defaultView = field.children().find((c): c is MetaView => c.type === TYPE_VIEW);
    return { field, view: defaultView };
  }
  const fieldName = text.slice(0, dotIdx);
  const viewName = text.slice(dotIdx + 1);
  if (fieldName.length === 0 || viewName.length === 0 || viewName.includes(".")) return undefined;
  const field = fieldMap.get(fieldName);
  if (field === undefined) return undefined;
  const view = field.children().find((c): c is MetaView => c.type === TYPE_VIEW && c.name === viewName);
  if (view === undefined) return undefined;
  return { field, view };
}

function resolveFkFieldForRelationship(entity: MetaObject, rel: MetaData, target: MetaObject): string | undefined {
  const declaredRefField = rel.attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD) as string | undefined;
  const matching = resolveRelationshipReference(entity, rel.name, target, declaredRefField);
  if (matching !== undefined) return matching.fields.length === 1 ? matching.fields[0] : undefined;
  for (const ref of entity.referenceIdentities()) {
    if (refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES) === target && ref.fields.length === 1) {
      return ref.fields[0];
    }
  }
  return undefined;
}

/** Find the first `@autoSet: "onUpdate"` field of `entity` (the optimistic concurrency lock field). */
export function findLockField(entity: MetaObject): string | undefined {
  for (const field of flatSurfaceFields(entity)) {
    if (field.attr(FIELD_ATTR_AUTO_SET) === AUTO_SET_ON_UPDATE) {
      return field.name;
    }
  }
  return undefined;
}

/** Extract literal `@default` starting values for `entity` (skipping SQL timestamp expressions). */
export function extractModelDefaults(entity: MetaObject): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const tenantOwner = tenantOwnerFieldOf(entity);
  for (const field of flatSurfaceFields(entity)) {
    if (field.attr(FIELD_ATTR_FORM_EXCLUDE) === true) continue;
    if (field.name === tenantOwner || isCredentialField(field)) continue;
    if (!takesInput(field, "create", entity)) continue;
    const raw = field.attr(FIELD_ATTR_DEFAULT);
    if (raw === undefined || raw === null) continue;
    if (typeof raw === "string" && isCurrentTimestampExpression(raw)) continue;
    if (field.subType === FIELD_SUBTYPE_BOOLEAN) {
      if (typeof raw === "boolean") out[field.name] = raw;
      else if (raw === "true" || raw === "1") out[field.name] = true;
      else if (raw === "false" || raw === "0") out[field.name] = false;
    } else if (NUMERIC_FIELD_SUBTYPES.has(field.subType) && field.subType !== "decimal") {
      const n = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isNaN(n)) out[field.name] = n;
    } else {
      out[field.name] = raw;
    }
  }
  return out;
}

/** Extract `validator.presentIff` and `validator.requiredWhen` rules declared/inherited on `entity`. */
export function extractDependentFieldRules(entity: MetaObject): DependentFieldRuleSpec[] {
  const byName = new Map(flatSurfaceFields(entity).map((f) => [f.name, f] as const));
  const out: DependentFieldRuleSpec[] = [];
  for (const v of entity.validators()) {
    if (v.subType !== VALIDATOR_SUBTYPE_PRESENT_IFF && v.subType !== VALIDATOR_SUBTYPE_REQUIRED_WHEN) continue;
    const fieldName = v.attr(VALIDATOR_ATTR_FIELD);
    const whenName = v.attr(VALIDATOR_ATTR_WHEN);
    if (typeof fieldName !== "string" || typeof whenName !== "string") continue;
    const targetField = byName.get(fieldName);
    const whenField = byName.get(whenName);
    if (!targetField || !whenField || whenField.resolvedIsArray()) continue;
    const rawEquals = v.attr(VALIDATOR_ATTR_EQUALS);
    const { lit, numeric } = crossFieldLiteral(rawEquals, whenField);
    const equals = whenField.subType === FIELD_SUBTYPE_BOOLEAN
      ? lit === "true"
      : numeric
        ? Number(lit)
        : String(rawEquals);
    out.push({
      kind: v.subType === VALIDATOR_SUBTYPE_PRESENT_IFF ? "presentIff" : "requiredWhen",
      field: fieldName,
      when: whenName,
      equals,
      numeric,
    });
  }
  return out;
}

/** Extract reference picker metadata for single-field `identity.reference` fields on `entity`. */
export function extractReferencePickers(entity: MetaObject, root: MetaRoot): Map<string, ReferencePickerSpec> {
  const out = new Map<string, ReferencePickerSpec>();
  for (const ref of entity.referenceIdentities()) {
    if (ref.fields.length !== 1) continue;
    const fieldName = ref.fields[0]!;
    const target = refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES);
    if (!isMetaObject(target) || !servesReadApi(target)) continue;
    const fkField = entity.findField(fieldName);
    if (fkField === undefined) continue;
    const pkField = getPkFields(target)[0] ?? "id";
    const numericKey = NUMERIC_FIELD_SUBTYPES.has(fkField.subType) && fkField.subType !== "decimal";
    const choiceFields: string[] = [];
    for (const item of groupViews(target, GROUP_NAME_CHOICE)) {
      if (item.field !== undefined && !choiceFields.includes(item.field.name)) {
        choiceFields.push(item.field.name);
      }
    }
    if (choiceFields.length === 0) choiceFields.push(pkField);
    const rawTitle = target.attr("title");
    const targetLabel = typeof rawTitle === "string" && rawTitle.length > 0 ? rawTitle : humanize(target.name);
    out.set(fieldName, {
      fieldName,
      target,
      targetPath: restPath(target),
      pkField,
      numericKey,
      choiceFields,
      targetLabel,
      maxLimit: apiPaginationOf(root)?.maxLimit,
    });
  }
  return out;
}

/** Collect view-level validator checks for all editable entries in `entries`. */
export function collectWholeViewValidatorChecks(entries: readonly WholeFormFieldEntry[]): WholeFormViewCheck[] {
  const inputFieldNames = new Set(entries.filter((e) => e.mode === "input").map((e) => e.field.name));
  const checks: WholeFormViewCheck[] = [];
  const seenViews = new Set<string>();
  for (const entry of entries) {
    if (!inputFieldNames.has(entry.field.name)) continue;
    const view = entry.view;
    if (view === undefined) continue;
    const validators = view.validators();
    if (validators.length === 0) continue;
    const viewKey = `${entry.field.name}:${view.fqn()}:${view.name}`;
    if (seenViews.has(viewKey)) continue;
    seenViews.add(viewKey);

    const field = entry.field;
    const isJsonbBag = field.attr(FIELD_ATTR_DB_COLUMN_TYPE) === DB_COLUMN_TYPE_JSONB;
    const isArray = field.resolvedIsArray();
    const isText = !isArray && field.subType === FIELD_SUBTYPE_STRING && !isJsonbBag;
    const isNumber = !isArray && NUMERIC_FIELD_SUBTYPES.has(field.subType);
    const hasExplicitZeroMin = validators.some(
      (v) => v.subType === VALIDATOR_SUBTYPE_LENGTH && v.attr(VALIDATOR_ATTR_MIN) === 0,
    );

    for (const v of validators) {
      if (v.subType === VALIDATOR_SUBTYPE_REQUIRED) {
        checks.push({
          kind: "required",
          fieldName: field.name,
          nonEmptyString: isText && !hasExplicitZeroMin,
          message: `${labelForEntry(field, view)} is required`,
        });
      } else if (v.subType === VALIDATOR_SUBTYPE_LENGTH && isText) {
        const min = v.attr(VALIDATOR_ATTR_MIN);
        const max = v.attr(VALIDATOR_ATTR_MAX);
        if (typeof min === "number" && min > 0) {
          checks.push({ kind: "minLength", fieldName: field.name, value: min, message: `Must be at least ${min} characters` });
        }
        if (typeof max === "number") {
          checks.push({ kind: "maxLength", fieldName: field.name, value: max, message: `Must be ${max} characters or fewer` });
        }
      } else if (v.subType === VALIDATOR_SUBTYPE_REGEX && isText) {
        const pattern = v.attr(VALIDATOR_ATTR_PATTERN);
        if (typeof pattern === "string") {
          checks.push({ kind: "regex", fieldName: field.name, pattern: `^(?:${pattern})$`, message: "Invalid format" });
        }
      } else if (v.subType === VALIDATOR_SUBTYPE_NUMERIC && isNumber) {
        const min = v.attr(VALIDATOR_ATTR_MIN);
        const max = v.attr(VALIDATOR_ATTR_MAX);
        if (typeof min === "number") {
          checks.push({ kind: "numMin", fieldName: field.name, value: min, message: `Must be at least ${min}` });
        }
        if (typeof max === "number") {
          checks.push({ kind: "numMax", fieldName: field.name, value: max, message: `Must be at most ${max}` });
        }
      } else if (v.subType === VALIDATOR_SUBTYPE_ARRAY && isArray) {
        const min = v.attr(VALIDATOR_ATTR_MIN);
        const max = v.attr(VALIDATOR_ATTR_MAX);
        if (typeof min === "number") {
          checks.push({ kind: "arrMin", fieldName: field.name, value: min, message: `Must have at least ${min} items` });
        }
        if (typeof max === "number") {
          checks.push({ kind: "arrMax", fieldName: field.name, value: max, message: `Must have at most ${max} items` });
        }
      }
    }
  }
  return checks;
}

/**
 * A lifecycle's state: the service moves it by a state change and refuses it on the generic write,
 * so a form reads it. A create starts in the initial state, unless the project lets it start in any.
 * A model without view groups draws no actions that could move it, so its forms are unchanged.
 */
export function isMovedByActions(field: MetaField, mode: "create" | "update", entity: MetaObject): boolean {
  if (!lifecyclesOf(entity).some((l) => l.field.name === field.name)) return false;
  const root = entity.root();
  if (!isMetaRoot(root) || !modelHasAnyGroup(root)) return false;
  return mode === "update" || rulesSettingsOfModel(entity).lifecycleCreate === "initial";
}

function entryCanInput(
  field: MetaField,
  mode: "create" | "update",
  entity: MetaObject,
  tenantOwner: string | undefined,
  discField: string | undefined,
): boolean {
  if (isCredentialField(field)) return false;
  if (field.name === tenantOwner) return false;
  if (discField !== undefined && field.name === discField) return false;
  if (isAutoManagedField(field)) return false;
  if (isMovedByActions(field, mode, entity)) return false;
  return takesInput(field, mode, entity);
}

function blankableFromEntries(entries: readonly WholeFormFieldEntry[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.mode !== "input" || seen.has(e.field.name)) continue;
    seen.add(e.field.name);
    const f = e.field;
    if (f.attr(FIELD_ATTR_REQUIRED) === true) continue;
    if (f.subType === FIELD_SUBTYPE_OBJECT || f.resolvedIsArray()) continue;
    const kind = e.view?.subType ?? null;
    if (kind === VIEW_SUBTYPE_CHECKBOX || kind === VIEW_SUBTYPE_IMAGE) continue;
    out.push(f.name);
  }
  return out;
}

/** A joined section draws these as the record page does and never sends them. */
export function isJoinedDisplayOnly(field: MetaField, view: MetaView | undefined): boolean {
  return field.subType === FIELD_SUBTYPE_OBJECT
    || field.resolvedIsArray()
    || viewKindForEntry(field, view) === VIEW_SUBTYPE_IMAGE;
}

function buildJoinedSectionSpec(
  entity: MetaObject,
  text: string,
  rel: MetaData,
  target: MetaObject,
  targetGroup: MetaData,
): JoinedSectionSpec {
  const targetPkFields = getPkFields(target);
  if (targetPkFields.length > 1) {
    throw new CodegenError(
      `${entity.name}: "update" group entry "${text}" is a joined record section over "${target.name}", ` +
        `whose primary key has several parts (${targetPkFields.join(", ")}), which a generated form cannot ` +
        `edit by one id. Remove "${text}" from "${entity.name}.update", or give "${target.name}" a single key.`,
    );
  }
  const fkField = resolveFkFieldForRelationship(entity, rel, target);
  if (fkField === undefined) {
    throw new CodegenError(
      `${entity.name}: update group entry "${text}" references to-one relationship "${rel.name}" -> "${target.name}", ` +
        `but "${entity.name}" has no matching identity.reference foreign key to "${target.name}".`,
    );
  }
  const tenantOwner = tenantOwnerFieldOf(target);
  const editable = !isAppendOnlyObject(target);
  const entries: WholeFormFieldEntry[] = [];
  const seenInputFields = new Set<string>();
  for (const item of groupViews(target, targetGroup.name)) {
    if (item.kind !== "field" || item.field === undefined) continue;
    const field = item.field;
    if (isCredentialField(field) || field.name === tenantOwner) continue;
    const canInput = editable && !isJoinedDisplayOnly(field, item.view)
      && entryCanInput(field, "update", target, tenantOwner, undefined);
    if (!canInput) {
      entries.push({
        key: item.text,
        field,
        view: item.view,
        mode: "readOnly",
        duplicateOfInput: false,
        fromGroup: true,
        groupName: "update",
      });
    } else if (!seenInputFields.has(field.name)) {
      seenInputFields.add(field.name);
      entries.push({
        key: item.text,
        field,
        view: item.view,
        mode: "input",
        duplicateOfInput: false,
        fromGroup: true,
        groupName: "update",
      });
    } else {
      entries.push({
        key: item.text,
        field,
        view: item.view,
        mode: "readOnly",
        duplicateOfInput: true,
        fromGroup: true,
        groupName: "update",
      });
    }
  }
  const choiceFields: string[] = [];
  for (const item of groupViews(target, GROUP_NAME_CHOICE)) {
    if (item.field !== undefined && !choiceFields.includes(item.field.name)) {
      choiceFields.push(item.field.name);
    }
  }
  const targetPkField = targetPkFields[0] ?? "id";
  if (choiceFields.length === 0) choiceFields.push(targetPkField);
  const rawTitle = targetGroup.attr("title");
  const title = typeof rawTitle === "string" && rawTitle.length > 0
    ? rawTitle
    : humanize(targetGroup.name);
  const editableFields = [...new Set(entries.filter((e) => e.mode === "input").map((e) => e.field.name))];
  return {
    key: text,
    relationshipName: rel.name,
    fkField,
    target,
    targetGroup,
    targetPath: restPath(target),
    targetPkField,
    targetChoiceFields: choiceFields,
    targetLockField: findLockField(target),
    targetUpdatePermission: crudPermission(target, "update"),
    title,
    editable,
    entries,
    dependentRules: extractDependentFieldRules(target),
    viewChecks: collectWholeViewValidatorChecks(entries),
    editableFields,
    blankFields: blankableFromEntries(entries),
  };
}

/**
 * Resolve the structured layout of `entity`'s `create` or `update` form, preserving
 * section boundaries (`group` entries) and joined to-one sections (`relationship.group`
 * in `update`) in exact declaration order, and refusing forbidden entries by name.
 */
export function resolveWholeFormLayout(
  entity: MetaObject,
  mode: "create" | "update",
  discField: string | undefined,
  defaultVisibleFields: readonly MetaField[],
): readonly FormLayoutNode[] {
  const groupName = mode === "create" ? GROUP_NAME_CREATE : GROUP_NAME_UPDATE;
  const written = findEffectiveGroup(entity, groupName);
  const tenantOwner = tenantOwnerFieldOf(entity);

  if (written === undefined) {
    const out: FormLayoutNode[] = [];
    for (const f of defaultVisibleFields) {
      const canInput = entryCanInput(f, mode, entity, tenantOwner, discField);
      if (mode === "create" && !canInput) continue;
      out.push({
        kind: "field",
        entry: {
          key: f.name,
          field: f,
          view: viewForContext(f, VIEW_CONTEXT_FORM, entity),
          mode: canInput ? "input" : "readOnly",
          duplicateOfInput: false,
          fromGroup: false,
          groupName: mode,
        },
      });
    }
    return out;
  }

  const fieldMap = new Map<string, MetaField>(flatSurfaceFields(entity).map((f) => [f.name, f] as const));
  const seenInputFields = new Set<string>();

  const walk = (group: MetaData, visiting: Set<MetaData>): FormLayoutNode[] => {
    const nodes: FormLayoutNode[] = [];
    for (const text of readGroupViewList(group)) {
      const fieldHit = resolveFieldToken(fieldMap, text);
      if (fieldHit !== undefined) {
        const { field, view } = fieldHit;
        if (isCredentialField(field) || field.name === tenantOwner) continue;
        if (discField !== undefined && field.name === discField) continue;
        const canInput = entryCanInput(field, mode, entity, tenantOwner, discField);
        if (mode === "create" && !canInput) continue;
        if (!canInput) {
          nodes.push({
            kind: "field",
            entry: {
              key: text,
              field,
              view,
              mode: "readOnly",
              duplicateOfInput: false,
              fromGroup: true,
              groupName: mode,
            },
          });
        } else if (!seenInputFields.has(field.name)) {
          seenInputFields.add(field.name);
          nodes.push({
            kind: "field",
            entry: {
              key: text,
              field,
              view,
              mode: "input",
              duplicateOfInput: false,
              fromGroup: true,
              groupName: mode,
            },
          });
        } else {
          nodes.push({
            kind: "field",
            entry: {
              key: text,
              field,
              view,
              mode: "readOnly",
              duplicateOfInput: true,
              fromGroup: true,
              groupName: mode,
            },
          });
        }
        continue;
      }

      const subGroup = findEffectiveGroup(entity, text);
      if (subGroup !== undefined) {
        if (visiting.has(subGroup)) continue;
        visiting.add(subGroup);
        const items = walk(subGroup, visiting);
        visiting.delete(subGroup);
        if (mode === "create" && items.length === 0) continue;
        const rawTitle = subGroup.attr("title");
        const title = typeof rawTitle === "string" && rawTitle.length > 0
          ? rawTitle
          : humanize(subGroup.name);
        nodes.push({ kind: "section", key: subGroup.name, title, items });
        continue;
      }

      const dotIdx = text.indexOf(".");
      if (dotIdx === -1) {
        const rel = findEffectiveRelationship(entity, text);
        if (rel !== undefined) {
          const card = rel.attr(RELATIONSHIP_ATTR_CARDINALITY);
          if (card === CARDINALITY_MANY) {
            throw new CodegenError(
              `${entity.name}: "${groupName}" group entry "${text}" is a to-many relationship, ` +
                `which cannot be edited inside a generated ${groupName} form yet. Remove "${text}" ` +
                `from "${entity.name}.${groupName}" (edit child rows from the record's related list instead).`,
            );
          }
          continue;
        }
      } else {
        const relName = text.slice(0, dotIdx);
        const targetGroupName = text.slice(dotIdx + 1);
        const rel = findEffectiveRelationship(entity, relName);
        if (rel !== undefined) {
          const card = rel.attr(RELATIONSHIP_ATTR_CARDINALITY);
          if (card === CARDINALITY_MANY) {
            throw new CodegenError(
              `${entity.name}: "${groupName}" group entry "${text}" is a to-many relationship, ` +
                `which cannot be edited inside a generated ${groupName} form yet. Remove "${text}" ` +
                `from "${entity.name}.${groupName}" (edit child rows from the record's related list instead).`,
            );
          }
          if (card === CARDINALITY_ONE) {
            if (mode === "create") {
              throw new CodegenError(
                `${entity.name}: "create" group entry "${text}" is a joined record section (` +
                  `relationship "${relName}" with group "${targetGroupName}"), which is refused in a ` +
                  `create form because no joined record exists yet. Move "${text}" to "${entity.name}.update", ` +
                  `or declare an operation.command whose input object spans both objects.`,
              );
            }
            const target = refTarget(rel, RELATIONSHIP_ATTR_OBJECT_REF);
            if (!isMetaObject(target)) continue;
            const targetGroup = findEffectiveGroup(target, targetGroupName);
            if (targetGroup === undefined) continue;
            nodes.push({
              kind: "joinedSection",
              spec: buildJoinedSectionSpec(entity, text, rel, target, targetGroup),
            });
            continue;
          }
        }
      }
      // Action or place entries are not drawn inside forms (handled by record / lifecycle-page).
    }
    return nodes;
  };

  return walk(written, new Set<MetaData>([written]));
}

/** Flatten all main-entity field entries out of a layout tree (excluding joined-section entries). */
export function flattenLayoutFields(nodes: readonly FormLayoutNode[]): WholeFormFieldEntry[] {
  const out: WholeFormFieldEntry[] = [];
  const visit = (list: readonly FormLayoutNode[]): void => {
    for (const node of list) {
      if (node.kind === "field") out.push(node.entry);
      else if (node.kind === "section") visit(node.items);
    }
  };
  visit(nodes);
  return out;
}

/** Collect all section keys (group sections and joined sections) in order. */
export function collectLayoutSectionKeys(nodes: readonly FormLayoutNode[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (list: readonly FormLayoutNode[]): void => {
    for (const node of list) {
      if (node.kind === "section") {
        if (!seen.has(node.key)) {
          seen.add(node.key);
          out.push(node.key);
        }
        visit(node.items);
      } else if (node.kind === "joinedSection") {
        if (!seen.has(node.spec.key)) {
          seen.add(node.spec.key);
          out.push(node.spec.key);
        }
      }
    }
  };
  visit(nodes);
  return out;
}

/** Collect all joined section specs in order. */
export function collectJoinedSections(nodes: readonly FormLayoutNode[]): JoinedSectionSpec[] {
  const out: JoinedSectionSpec[] = [];
  const seen = new Set<string>();
  const visit = (list: readonly FormLayoutNode[]): void => {
    for (const node of list) {
      if (node.kind === "joinedSection") {
        if (!seen.has(node.spec.key)) {
          seen.add(node.spec.key);
          out.push(node.spec);
        }
      } else if (node.kind === "section") {
        visit(node.items);
      }
    }
  };
  visit(nodes);
  return out;
}
