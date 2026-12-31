// Runtime form screen descriptor & browser-safe validator builder over `MetaModelRead`.
// Produces the same `WholeFormConfig`, `EntityMeta`, layout sections, joined to-one sections,
// reference pickers, and `{ safeParse }` validator shapes that `codegen-ts-react` emits.

import type { FormMoneyFormat, FormProblemSlot } from "./form-messages.js";
import {
  API_SUBTYPE_OPERATIONAL, AUTO_SET_ON_UPDATE, BINDING_ATTR_METHOD, BINDING_SUBTYPE_REST,
  CARDINALITY_ONE, DB_COLUMN_TYPE_JSONB, DOC_ATTR_TITLE,
  FIELD_ATTR_AUTO_SET, FIELD_ATTR_DB_COLUMN_TYPE, FIELD_ATTR_DB_DEFAULT, FIELD_ATTR_DEFAULT,
  FIELD_ATTR_FORM_EXCLUDE, FIELD_ATTR_LENIENT, FIELD_ATTR_MAX_LENGTH, FIELD_ATTR_OBJECT_REF,
  FIELD_ATTR_REQUIRED, FIELD_ATTR_STRING_FORMAT, FIELD_ATTR_VALUES, FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_CURRENCY, FIELD_SUBTYPE_DECIMAL, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_FLOAT, FIELD_SUBTYPE_INET, FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_OBJECT, FIELD_SUBTYPE_STRING, FIELD_SUBTYPE_URI, FIELD_SUBTYPE_UUID,
  GROUP_ATTR_VIEWS, GROUP_NAME_CHOICE, GROUP_NAME_CREATE, GROUP_NAME_UPDATE,
  IDENTITY_ATTR_FIELDS, IDENTITY_ATTR_GENERATION, IDENTITY_REFERENCE_ATTR_REFERENCES,
  IDENTITY_SUBTYPE_PRIMARY, IDENTITY_SUBTYPE_REFERENCE, OBJECT_ATTR_DISCRIMINATOR,
  OBJECT_ATTR_DISCRIMINATOR_VALUE, OBJECT_SUBTYPE_ENTITY, OBJECT_SUBTYPE_VALUE,
  OPERATION_ATTR_INPUT_REF, OPERATION_SUBTYPE_COMMAND,
  PACKAGE_SEPARATOR, RELATIONSHIP_ATTR_CARDINALITY, RELATIONSHIP_ATTR_OBJECT_REF,
  RELATIONSHIP_ATTR_SOURCE_REF_FIELD, STRING_FORMAT_EMAIL, STRING_FORMAT_HOSTNAME,
  VALIDATOR_ATTR_EQUALS, VALIDATOR_ATTR_FIELD, VALIDATOR_ATTR_MAX, VALIDATOR_ATTR_MIN,
  VALIDATOR_ATTR_PATTERN, VALIDATOR_ATTR_WHEN, VALIDATOR_SUBTYPE_ARRAY, VALIDATOR_SUBTYPE_LENGTH,
  VALIDATOR_SUBTYPE_NUMERIC, VALIDATOR_SUBTYPE_PRESENT_IFF, VALIDATOR_SUBTYPE_REGEX,
  VALIDATOR_SUBTYPE_REQUIRED, VALIDATOR_SUBTYPE_REQUIRED_WHEN, VIEW_SUBTYPE_CHECKBOX,
  VIEW_SUBTYPE_IMAGE, databaseDefaultSpelling, effectiveJsonNameOf, isCurrentTimestampExpression,
} from "@metaobjectsdev/metadata/constants";
import type {
  MetaFieldRead, MetaModelRead, MetaNodeRead, MetaRead, MetaViewRead, RuntimeTenancySettings,
} from "../meta-read.js";
import { matchesDependentGate, type DependentFieldRule } from "./form-helpers.js";
import {
  crudPermissionFor, entryCurrency, entryLabel, entryViewKind, findGroup, findSectionGroup, groupViews,
  hasItemRouteFor, isCredentialField, lifecycleTransitionsOf, lineageOf, pkFieldsOf,
  resolveObjectRef, strList, takesInput, wireFieldName, wordNamesOf,
} from "./group-views.js";
import { objectAddressOf, objectVerbsOf, tphBaseOf } from "./surface-rules.js";
import { humanizeWord } from "./words.js";

const NUMERIC_SUBTYPES = new Set<string>([
  FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_FLOAT, FIELD_SUBTYPE_DECIMAL, FIELD_SUBTYPE_CURRENCY,
]);
const INT_SUBTYPES = new Set<string>([FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_CURRENCY]);
const EMAIL_REGEX = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
const HOSTNAME_REGEX = /^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const UUID_REGEX = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const IPV4_REGEX = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
const IPV6_REGEX = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|::(ffff(:0{1,4})?:)?((25[0-5]|(2[0-4]|1?[0-9])?[0-9])\.){3}(25[0-5]|(2[0-4]|1?[0-9])?[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1?[0-9])?[0-9])\.){3}(25[0-5]|(2[0-4]|1?[0-9])?[0-9]))$/;
const DECIMAL_STR_REGEX = /^-?\d+(?:\.\d+)?$/;

export interface RuntimeFormSchemaOptions {
  readonly model?: MetaModelRead | undefined;
  readonly ownerPackage?: string | undefined;
  readonly assignedPkFields?: ReadonlySet<string> | undefined;
}

export interface RuntimeFormIssue {
  readonly path: readonly (string | number)[];
  readonly message: string;
  /** Which rule failed, and its limit: what a plain message is made from. */
  readonly params?: { readonly rule: FormProblemSlot; readonly limit?: number; readonly options?: readonly string[] };
}
export interface RuntimeFormSchema {
  safeParse(data: unknown):
    | { readonly success: true; readonly data: unknown }
    | { readonly success: false; readonly error: { readonly issues: readonly RuntimeFormIssue[] } };
}

export interface RuntimeFormFieldEntry {
  readonly key: string; readonly field: MetaFieldRead; readonly view?: MetaViewRead | undefined;
  readonly viewKind: string; readonly label: string; readonly mode: "input" | "readOnly";
  readonly required: boolean; readonly duplicateOfInput: boolean;
  readonly currency?: { readonly currency: string; readonly locale: string } | undefined;
  readonly options?: readonly string[] | undefined;
}

export interface RuntimeJoinedSectionDescriptor {
  readonly key: string; readonly relationship: string; readonly fkField: string;
  readonly targetEntity: string; readonly targetPath: string; readonly targetPkField: string;
  readonly targetChoiceFields: readonly string[]; readonly targetLockField?: string | undefined;
  readonly targetUpdatePermission: string; readonly title: string; readonly editable: boolean;
  readonly entries: readonly RuntimeFormFieldEntry[]; readonly editableFields: readonly string[];
  readonly blankFields: readonly string[]; readonly fieldLabels: Readonly<Record<string, string>>;
  readonly wordNames?: Readonly<Record<string, string>> | undefined;
  readonly money?: Readonly<Record<string, FormMoneyFormat>> | undefined;
  readonly dependentRules: readonly DependentFieldRule[]; readonly updateSchema: RuntimeFormSchema;
}

export type RuntimeFormLayoutNode =
  | { readonly kind: "field"; readonly entry: RuntimeFormFieldEntry }
  | { readonly kind: "section"; readonly key: string; readonly title: string; readonly items: readonly RuntimeFormLayoutNode[] }
  | { readonly kind: "joinedSection"; readonly spec: RuntimeJoinedSectionDescriptor };

export interface RuntimeReferencePickerSpec {
  readonly fieldName: string; readonly targetEntity: string; readonly targetPath: string;
  readonly pkField: string; readonly numericKey: boolean; readonly choiceFields: readonly string[];
  readonly targetLabel: string; readonly maxLimit?: number | undefined;
}

export interface RuntimeEntityFieldMeta {
  readonly name: string; readonly subType: string; readonly label: string;
  readonly isArray: boolean; readonly view?: string | undefined;
}
export interface RuntimeEntityMeta { readonly name: string; readonly fields: readonly RuntimeEntityFieldMeta[] }

export interface RuntimeWholeFormConfig {
  readonly entityName: string; readonly entityPath?: string | undefined; readonly pkField?: string | undefined;
  readonly lockField?: string | undefined; readonly editable: boolean;
  readonly operationInput?: boolean | undefined; readonly operationUpdate?: boolean | undefined;
  readonly modelDefaults?: Readonly<Record<string, unknown>> | undefined;
  readonly dependentRules?: readonly DependentFieldRule[] | undefined;
  readonly createEditableFields: readonly string[]; readonly updateEditableFields: readonly string[];
  readonly createBlankFields: readonly string[]; readonly updateBlankFields: readonly string[];
  readonly fieldLabels?: Readonly<Record<string, string>> | undefined;
  readonly wordNames?: Readonly<Record<string, string>> | undefined;
  readonly money?: Readonly<Record<string, FormMoneyFormat>> | undefined;
  readonly joinedSections?: readonly RuntimeJoinedSectionDescriptor[] | undefined;
}

export interface BuildFormDescriptorOptions {
  readonly maxLimit?: number | undefined;
  readonly lifecycleCreate?: "initial" | "any" | undefined;
  readonly tenancy?: RuntimeTenancySettings | undefined;
}

export interface FormScreenDescriptor {
  readonly object: string; readonly isOperationInput: boolean;
  readonly config: RuntimeWholeFormConfig; readonly entityMeta: RuntimeEntityMeta;
  readonly createLayout: readonly RuntimeFormLayoutNode[]; readonly updateLayout: readonly RuntimeFormLayoutNode[];
  readonly pickers: Readonly<Record<string, RuntimeReferencePickerSpec>>;
  readonly createSchema: RuntimeFormSchema; readonly updateSchema: RuntimeFormSchema;
}

function isAutoManaged(field: MetaFieldRead): boolean {
  const db = field.attr(FIELD_ATTR_DB_DEFAULT);
  const expr = typeof db === "string" ? db : field.subType === FIELD_SUBTYPE_ENUM ? undefined : databaseDefaultSpelling(field.attr(FIELD_ATTR_DEFAULT));
  return isCurrentTimestampExpression(expr);
}

function tphPinnedFieldOf(model: MetaModelRead, object: MetaRead): string | undefined {
  const base = tphBaseOf(model, object);
  const val = object.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE);
  if (base === undefined || base === object || typeof val !== "string" || val === "") return undefined;
  const disc = base.attr(OBJECT_ATTR_DISCRIMINATOR);
  return typeof disc === "string" && disc !== "" ? disc : undefined;
}

function resolveFkForRel(model: MetaModelRead, object: MetaRead, rel: MetaNodeRead, target: MetaRead): string | undefined {
  const explicit = rel.attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD);
  if (typeof explicit === "string" && explicit.length > 0) return explicit;
  for (const id of object.identities?.() ?? []) {
    if (id.subType !== IDENTITY_SUBTYPE_REFERENCE) continue;
    const fields = strList(id.attr(IDENTITY_ATTR_FIELDS));
    if (fields.length === 1 && resolveObjectRef(model, id.attr(IDENTITY_REFERENCE_ATTR_REFERENCES), object.package ?? model.package) === target) {
      return fields[0];
    }
  }
  return undefined;
}

function extractDependentRules(object: MetaRead): DependentFieldRule[] {
  const byName = new Map(object.fields().map((f) => [f.name, f] as const));
  const out: DependentFieldRule[] = [];
  for (const v of object.validators?.() ?? []) {
    if (v.subType !== VALIDATOR_SUBTYPE_PRESENT_IFF && v.subType !== VALIDATOR_SUBTYPE_REQUIRED_WHEN) continue;
    const field = v.attr(VALIDATOR_ATTR_FIELD);
    const when = v.attr(VALIDATOR_ATTR_WHEN);
    if (typeof field !== "string" || typeof when !== "string") continue;
    const targetField = byName.get(field);
    const whenField = byName.get(when);
    if (targetField === undefined || whenField === undefined || whenField.isArray) continue;
    const raw = v.attr(VALIDATOR_ATTR_EQUALS);
    const isBoolean = whenField.subType === FIELD_SUBTYPE_BOOLEAN;
    const numeric = NUMERIC_SUBTYPES.has(whenField.subType) && /^-?\d+(\.\d+)?$/.test(String(raw));
    const equals = isBoolean ? ["true", "1", "TRUE"].includes(String(raw)) : numeric ? Number(raw) : String(raw);
    out.push({
      kind: v.subType === VALIDATOR_SUBTYPE_PRESENT_IFF ? "presentIff" : "requiredWhen",
      field: effectiveJsonNameOf(targetField),
      when: effectiveJsonNameOf(whenField),
      equals,
      numeric,
    });
  }
  return out;
}

function hasStartingValue(field: MetaFieldRead): boolean {
  return field.attr(FIELD_ATTR_DEFAULT) !== undefined
    || field.attr(FIELD_ATTR_DB_DEFAULT) !== undefined
    || field.attr(FIELD_ATTR_AUTO_SET) !== undefined;
}

function assignedPkFieldsOf(object: MetaRead): Set<string> {
  const out = new Set<string>();
  for (const id of object.identities?.() ?? []) {
    if (id.subType !== IDENTITY_SUBTYPE_PRIMARY) continue;
    const gen = id.attr(IDENTITY_ATTR_GENERATION);
    if (gen === undefined || gen === null || gen === "" || gen === "assigned") {
      for (const f of strList(id.attr(IDENTITY_ATTR_FIELDS))) out.add(f);
    }
  }
  return out;
}

function tenantOwnerFieldOf(
  model: MetaModelRead, object: MetaRead, tenancy: RuntimeTenancySettings | undefined,
): string | undefined {
  if (tenancy === undefined) return undefined;
  const named = (name: string) => resolveObjectRef(model, name, model.package) ?? model.object(name);
  const tenantObj = named(tenancy.tenant);
  if (tenantObj === undefined) return undefined;
  for (const name of tenancy.shared ?? []) {
    if (named(name) === object) return undefined;
  }
  const explicit = Object.entries(tenancy.ownedBy ?? {}).find(([name]) => named(name) === object)?.[1];
  if (typeof explicit === "string" && explicit.length > 0) {
    if (object === tenantObj && pkFieldsOf(tenantObj)[0] === explicit) return undefined;
    return explicit;
  }
  if (object === tenantObj) return undefined;
  const refs: string[] = [];
  for (const id of object.identities?.() ?? []) {
    if (id.subType !== IDENTITY_SUBTYPE_REFERENCE) continue;
    const fields = strList(id.attr(IDENTITY_ATTR_FIELDS));
    if (fields.length === 1 && resolveObjectRef(model, id.attr(IDENTITY_REFERENCE_ATTR_REFERENCES), object.package ?? model.package) === tenantObj) {
      refs.push(fields[0]!);
    }
  }
  return refs.length === 1 ? refs[0] : undefined;
}

function extractDefaults(object: MetaRead, discField?: string, tenantOwner?: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of object.fields()) {
    if (field.attr(FIELD_ATTR_FORM_EXCLUDE) === true || isCredentialField(field) || field.name === discField || field.name === tenantOwner || !takesInput(field, "create", object)) continue;
    const raw = field.attr(FIELD_ATTR_DEFAULT);
    if (raw === undefined || raw === null) continue;
    if (field.subType !== FIELD_SUBTYPE_ENUM && isCurrentTimestampExpression(databaseDefaultSpelling(raw))) continue;
    const wire = effectiveJsonNameOf(field);
    if (field.subType === FIELD_SUBTYPE_BOOLEAN) {
      if (typeof raw === "boolean") out[wire] = raw;
      else if (raw === "true" || raw === "1") out[wire] = true;
      else if (raw === "false" || raw === "0") out[wire] = false;
    } else if (NUMERIC_SUBTYPES.has(field.subType) && field.subType !== FIELD_SUBTYPE_DECIMAL) {
      const n = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isNaN(n)) out[wire] = n;
    } else out[wire] = raw;
  }
  return out;
}

function extractPickers(model: MetaModelRead, object: MetaRead, maxLimit?: number): Record<string, RuntimeReferencePickerSpec> {
  const out: Record<string, RuntimeReferencePickerSpec> = {};
  for (const id of object.identities?.() ?? []) {
    if (id.subType !== IDENTITY_SUBTYPE_REFERENCE) continue;
    const fields = strList(id.attr(IDENTITY_ATTR_FIELDS));
    if (fields.length !== 1) continue;
    const fkField = object.fields().find((f) => f.name === fields[0]);
    const target = resolveObjectRef(model, id.attr(IDENTITY_REFERENCE_ATTR_REFERENCES), object.package ?? model.package);
    if (fkField === undefined || target === undefined || !hasItemRouteFor(target) || !objectVerbsOf(model, target).has("list")) continue;
    const pkField = wireFieldName(target, pkFieldsOf(target)[0] ?? "id");
    const choiceFields = [...new Set(groupViews(model, target, GROUP_NAME_CHOICE).flatMap((e) => (e.field ? [effectiveJsonNameOf(e.field)] : [])))];
    if (choiceFields.length === 0) choiceFields.push(pkField);
    const t = target.attr(DOC_ATTR_TITLE);
    const fkWire = effectiveJsonNameOf(fkField);
    out[fkWire] = {
      fieldName: fkWire, targetEntity: target.name, targetPath: objectAddressOf(model, target), pkField,
      numericKey: NUMERIC_SUBTYPES.has(fkField.subType) && fkField.subType !== FIELD_SUBTYPE_DECIMAL,
      choiceFields, targetLabel: typeof t === "string" && t.length > 0 ? t : humanizeWord(target.name),
      ...(maxLimit !== undefined ? { maxLimit } : {}),
    };
  }
  return out;
}

function hasRequiredValidator(field: MetaFieldRead, view?: MetaViewRead): boolean {
  return field.attr(FIELD_ATTR_REQUIRED) === true
    || (field.validators?.().some((v) => v.subType === VALIDATOR_SUBTYPE_REQUIRED) ?? false)
    || (view?.validators?.().some((v) => v.subType === VALIDATOR_SUBTYPE_REQUIRED) ?? false);
}

function validateScalarValue(
  field: MetaFieldRead, val: unknown, path: readonly (string | number)[],
  validators: readonly MetaNodeRead[], opts: RuntimeFormSchemaOptions,
  issues: RuntimeFormIssue[], seenVo: Set<string>,
): void {
  const isJsonb = field.attr(FIELD_ATTR_DB_COLUMN_TYPE) === DB_COLUMN_TYPE_JSONB;
  if (field.subType === FIELD_SUBTYPE_STRING && isJsonb) return;

  if (field.subType === FIELD_SUBTYPE_BOOLEAN) {
    if (typeof val !== "boolean") issues.push({ path, message: "Must be a boolean", params: { rule: "notValid" } });
    return;
  }
  if (field.subType === FIELD_SUBTYPE_ENUM) {
    if (typeof val !== "string") { issues.push({ path, message: "Must be text", params: { rule: "notValid" } }); return; }
    const allowed = strList(field.attr(FIELD_ATTR_VALUES));
    if (allowed.length > 0 && !allowed.includes(val)) {
      issues.push({ path, message: `Must be one of: ${allowed.join(", ")}`, params: { rule: "notAChoice", options: allowed } });
    }
    return;
  }
  if (NUMERIC_SUBTYPES.has(field.subType)) {
    let num: number;
    if (field.subType === FIELD_SUBTYPE_DECIMAL) {
      if (typeof val === "number" && Number.isFinite(val)) num = val;
      else if (typeof val === "string" && DECIMAL_STR_REGEX.test(val.trim())) num = Number(val);
      else { issues.push({ path, message: "Must be a number", params: { rule: "notANumber" } }); return; }
    } else if (INT_SUBTYPES.has(field.subType)) {
      if (typeof val !== "number" || !Number.isFinite(val) || !Number.isInteger(val)) {
        issues.push({ path, message: "Must be an integer", params: { rule: "notAWholeNumber" } });
        return;
      }
      num = val;
    } else {
      if (typeof val !== "number" || !Number.isFinite(val)) {
        issues.push({ path, message: "Must be a number", params: { rule: "notANumber" } });
        return;
      }
      num = val;
    }
    for (const v of validators) {
      if (v.subType !== VALIDATOR_SUBTYPE_NUMERIC) continue;
      const min = v.attr(VALIDATOR_ATTR_MIN); const max = v.attr(VALIDATOR_ATTR_MAX);
      if (typeof min === "number" && num < min) issues.push({ path, message: `Must be at least ${min}`, params: { rule: "tooSmall", limit: min } });
      if (typeof max === "number" && num > max) issues.push({ path, message: `Must be at most ${max}`, params: { rule: "tooBig", limit: max } });
    }
    return;
  }
  if (field.subType === FIELD_SUBTYPE_OBJECT) {
    if (typeof val !== "object" || val === null || Array.isArray(val)) {
      issues.push({ path, message: "Must be an object", params: { rule: "notValid" } });
      return;
    }
    const vo = opts.model !== undefined
      ? resolveObjectRef(opts.model, field.attr(FIELD_ATTR_OBJECT_REF), opts.ownerPackage ?? opts.model.package)
      : undefined;
    if (vo === undefined) return;
    const voKey = `${vo.package ?? ""}${PACKAGE_SEPARATOR}${vo.name}`;
    if (seenVo.has(voKey)) return;
    seenVo.add(voKey);
    const objVal = val as Record<string, unknown>;
    for (const cf of vo.fields()) {
      const cWire = effectiveJsonNameOf(cf);
      const cv = objVal[cWire];
      const cValidators = cf.validators?.() ?? [];
      const allowEmpty = cValidators.some((v) => v.subType === VALIDATOR_SUBTYPE_LENGTH && v.attr(VALIDATOR_ATTR_MIN) === 0);
      const missing = cv === undefined || cv === null || (cv === "" && !allowEmpty);
      if (missing) {
        if (hasRequiredValidator(cf) && !(cv === undefined && hasStartingValue(cf))) {
          issues.push({ path: [...path, cWire], message: `${entryLabel(cf, cf.views()[0])} is required`, params: { rule: "required" } });
        }
        continue;
      }
      validateFieldValue(cf, cv, [...path, cWire], cValidators, { model: opts.model, ownerPackage: vo.package ?? opts.ownerPackage }, issues, seenVo);
    }
    seenVo.delete(voKey);
    return;
  }
  if (typeof val !== "string") {
    issues.push({ path, message: "Must be text", params: { rule: "notValid" } });
    return;
  }
  if (field.subType === FIELD_SUBTYPE_URI && field.attr(FIELD_ATTR_LENIENT) !== true) {
    try { new URL(val); } catch { issues.push({ path, message: "Invalid URL", params: { rule: "wrongFormat" } }); }
  } else if (field.subType === FIELD_SUBTYPE_INET && field.attr(FIELD_ATTR_LENIENT) !== true) {
    if (!IPV4_REGEX.test(val) && !IPV6_REGEX.test(val)) issues.push({ path, message: "Invalid IP address", params: { rule: "wrongFormat" } });
  } else if (field.subType === FIELD_SUBTYPE_UUID) {
    if (!UUID_REGEX.test(val)) issues.push({ path, message: "Invalid UUID", params: { rule: "wrongFormat" } });
  } else if (field.subType === FIELD_SUBTYPE_STRING) {
    const fmt = field.attr(FIELD_ATTR_STRING_FORMAT);
    if (fmt === STRING_FORMAT_EMAIL && !EMAIL_REGEX.test(val)) issues.push({ path, message: "Invalid email", params: { rule: "wrongFormat" } });
    else if (fmt === STRING_FORMAT_HOSTNAME && !HOSTNAME_REGEX.test(val)) issues.push({ path, message: "Invalid hostname", params: { rule: "wrongFormat" } });
    const rawMaxLen = field.attr(FIELD_ATTR_MAX_LENGTH);
    let maxLen = typeof rawMaxLen === "number" ? rawMaxLen : undefined;
    let minLen: number | undefined;
    for (const v of validators) {
      if (v.subType === VALIDATOR_SUBTYPE_LENGTH) {
        const min = v.attr(VALIDATOR_ATTR_MIN); const max = v.attr(VALIDATOR_ATTR_MAX);
        if (typeof min === "number") minLen = minLen === undefined ? min : Math.max(minLen, min);
        if (typeof max === "number") maxLen = maxLen === undefined ? max : Math.min(maxLen, max);
      } else if (v.subType === VALIDATOR_SUBTYPE_REGEX) {
        const pat = v.attr(VALIDATOR_ATTR_PATTERN);
        if (typeof pat === "string" && !new RegExp(`^(?:${pat})$`).test(val)) issues.push({ path, message: "Invalid format", params: { rule: "wrongFormat" } });
      }
    }
    if (minLen !== undefined && val.length < minLen) issues.push({ path, message: `Must be at least ${minLen} characters`, params: { rule: "tooShort", limit: minLen } });
    if (maxLen !== undefined && val.length > maxLen) issues.push({ path, message: `Must be ${maxLen} characters or fewer`, params: { rule: "tooLong", limit: maxLen } });
  }
}

function validateFieldValue(
  field: MetaFieldRead, val: unknown, path: readonly (string | number)[],
  validators: readonly MetaNodeRead[], opts: RuntimeFormSchemaOptions,
  issues: RuntimeFormIssue[], seenVo: Set<string>,
): void {
  if (field.isArray) {
    if (!Array.isArray(val)) { issues.push({ path, message: "Must be an array", params: { rule: "notValid" } }); return; }
    for (const v of validators) {
      if (v.subType !== VALIDATOR_SUBTYPE_ARRAY) continue;
      const min = v.attr(VALIDATOR_ATTR_MIN); const max = v.attr(VALIDATOR_ATTR_MAX);
      if (typeof min === "number" && val.length < min) issues.push({ path, message: `Must have at least ${min} items`, params: { rule: "tooFew", limit: min } });
      if (typeof max === "number" && val.length > max) issues.push({ path, message: `Must have at most ${max} items`, params: { rule: "tooMany", limit: max } });
    }
    for (let i = 0; i < val.length; i++) {
      validateScalarValue(field, val[i], [...path, i], [], opts, issues, seenVo);
    }
    return;
  }
  validateScalarValue(field, val, path, validators, opts, issues, seenVo);
}

/** Build a browser-safe `{ safeParse }` schema from field, view, and dependent validators. */
export function buildFormSchema(
  entries: readonly RuntimeFormFieldEntry[], mode: "create" | "update", rules: readonly DependentFieldRule[],
  opts: RuntimeFormSchemaOptions = {},
): RuntimeFormSchema {
  const inputEntries = entries.filter((e) => e.mode === "input" && !e.duplicateOfInput);
  return {
    safeParse(raw: unknown) {
      const data = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
      const issues: RuntimeFormIssue[] = [];
      for (const entry of inputEntries) {
        const { field, view, label } = entry;
        const wire = effectiveJsonNameOf(field);
        const val = data[wire];
        const own = rules.filter((r) => r.field === wire);
        const closed = own.some((r) => r.kind === "presentIff" && (mode === "create" || r.when in data) && !matchesDependentGate(r, data));
        if (closed) {
          if (val !== undefined && val !== null) issues.push({ path: [wire], message: `${label} must be empty` });
          continue;
        }
        const validators = [...(field.validators?.() ?? []), ...(view?.validators?.() ?? [])];
        const allowEmptyStr = validators.some((v) => v.subType === VALIDATOR_SUBTYPE_LENGTH && v.attr(VALIDATOR_ATTR_MIN) === 0);
        const missing = val === undefined || val === null || (val === "" && !allowEmptyStr);
        const depRequired = own.some((r) => matchesDependentGate(r, data));
        const insertPkReq = mode === "create" && (opts.assignedPkFields?.has(field.name) ?? false) && !hasStartingValue(field);
        const baseReq = hasRequiredValidator(field, view) && !(mode === "create" && val === undefined && hasStartingValue(field));
        const isReq = depRequired || insertPkReq || baseReq;
        if (missing) {
          if (isReq && (mode === "create" || wire in data)) {
            issues.push({ path: [wire], message: `${label} is required`, params: { rule: "required" } });
          }
          continue;
        }
        validateFieldValue(field, val, [wire], validators, opts, issues, new Set());
      }
      return issues.length === 0 ? { success: true, data } : { success: false, error: { issues } };
    },
  };
}

function flattenEntries(nodes: readonly RuntimeFormLayoutNode[]): RuntimeFormFieldEntry[] {
  const out: RuntimeFormFieldEntry[] = [];
  for (const n of nodes) {
    if (n.kind === "field") out.push(n.entry);
    else if (n.kind === "section") out.push(...flattenEntries(n.items));
  }
  return out;
}

function blankFieldsOf(entries: readonly RuntimeFormFieldEntry[]): string[] {
  const out: string[] = [];
  for (const e of entries) {
    const wire = effectiveJsonNameOf(e.field);
    if (e.mode !== "input" || out.includes(wire)) continue;
    if (e.field.attr(FIELD_ATTR_REQUIRED) === true || e.field.subType === FIELD_SUBTYPE_OBJECT || e.field.isArray) continue;
    if (e.viewKind === VIEW_SUBTYPE_CHECKBOX || e.viewKind === VIEW_SUBTYPE_IMAGE) continue;
    out.push(wire);
  }
  return out;
}

function lifecycleFieldSet(model: MetaModelRead, object: MetaRead): Set<string> {
  const lineage = lineageOf(model, object);
  return new Set(object.fields().filter((f) => lifecycleTransitionsOf(model, object, f, lineage).length > 0).map((f) => f.name));
}

/** How the limits of the money fields are written, by field path, into value objects. */
function moneyFormats(
  model: MetaModelRead, fields: readonly { readonly field: MetaFieldRead; readonly view?: MetaViewRead | undefined }[],
  ownerPackage: string | undefined, prefix = "", enclosing: ReadonlySet<MetaRead> = new Set(),
): Record<string, FormMoneyFormat> {
  const out: Record<string, FormMoneyFormat> = {};
  for (const { field, view } of fields) {
    const path = `${prefix}${effectiveJsonNameOf(field)}`;
    const currency = entryCurrency(field, view);
    if (currency !== undefined) out[path] = currency;
    if (field.subType !== FIELD_SUBTYPE_OBJECT) continue;
    const vo = resolveObjectRef(model, field.attr(FIELD_ATTR_OBJECT_REF), ownerPackage ?? model.package);
    if (vo === undefined || enclosing.has(vo)) continue;
    const inner = vo.fields().map((f) => ({ field: f, view: f.views()[0] }));
    Object.assign(out, moneyFormats(model, inner, vo.package ?? ownerPackage, `${path}.`, new Set(enclosing).add(vo)));
  }
  return out;
}

function isOperationUpdateInput(model: MetaModelRead, object: MetaRead): boolean {
  let found = false;
  for (const api of model.apis?.() ?? []) {
    if (api.subType !== API_SUBTYPE_OPERATIONAL) continue;
    for (const op of api.operations()) {
      if (op.subType !== OPERATION_SUBTYPE_COMMAND) continue;
      const pkg = op.package ?? api.package ?? model.package;
      if (resolveObjectRef(model, op.attr(OPERATION_ATTR_INPUT_REF), pkg) !== object) continue;
      found = true;
      const rest = op.bindings().find((b) => b.subType === BINDING_SUBTYPE_REST);
      const rawMethod = rest?.attr(BINDING_ATTR_METHOD);
      const method = typeof rawMethod === "string" ? rawMethod.toUpperCase() : "POST";
      if (method !== "PATCH" && method !== "PUT") return false;
    }
  }
  return found;
}

/** Build the runtime form descriptor for an entity or operation `@inputRef` value object. */
export function buildFormDescriptor(
  model: MetaModelRead, objectOrName: string | MetaRead, opts: BuildFormDescriptorOptions = {},
): FormScreenDescriptor {
  const object = typeof objectOrName === "string"
    ? (resolveObjectRef(model, objectOrName, model.package) ?? model.object(objectOrName))
    : objectOrName;
  if (object === undefined) throw new Error(`Model declares no object "${String(objectOrName)}".`);

  const isOpInput = object.subType === OBJECT_SUBTYPE_VALUE;
  const opUpdate = isOpInput && isOperationUpdateInput(model, object);
  const tenancy = opts.tenancy ?? model.tenancy;
  const tenantOwner = isOpInput ? undefined : tenantOwnerFieldOf(model, object, tenancy);
  const assignedPkFields = isOpInput ? new Set<string>() : assignedPkFieldsOf(object);
  const pickers = extractPickers(model, object, opts.maxLimit);
  const discField = tphPinnedFieldOf(model, object);
  const hasGroups = model.objects().some((o) => (o.groups?.().length ?? 0) > 0);
  const lifecycleFields = hasGroups ? lifecycleFieldSet(model, object) : new Set<string>();
  const lifecycleCreate = opts.lifecycleCreate ?? "initial";

  const canInput = (field: MetaFieldRead, mode: "create" | "update"): boolean => {
    if (isCredentialField(field) || isAutoManaged(field) || field.name === discField || field.name === tenantOwner) return false;
    if (lifecycleFields.has(field.name) && (mode === "update" || lifecycleCreate === "initial")) return false;
    return isOpInput ? true : takesInput(field, mode, object);
  };

  const makeEntry = (key: string, field: MetaFieldRead, view: MetaViewRead | undefined, mode: "create" | "update", seenInput: Set<string>): RuntimeFormFieldEntry => {
    const editable = canInput(field, mode);
    const duplicate = editable && seenInput.has(field.name);
    if (editable) seenInput.add(field.name);
    const picker = pickers[effectiveJsonNameOf(field)];
    const currency = entryCurrency(field, view);
    const options = field.subType === FIELD_SUBTYPE_ENUM ? strList(field.attr(FIELD_ATTR_VALUES)) : undefined;
    const req = (hasRequiredValidator(field, view) && !(mode === "create" && hasStartingValue(field)))
      || (mode === "create" && assignedPkFields.has(field.name) && !hasStartingValue(field));
    return {
      key, field, ...(view !== undefined ? { view } : {}), viewKind: entryViewKind(field, view),
      label: entryLabel(field, view, picker !== undefined ? { entity: picker.targetEntity, title: picker.targetLabel } : undefined),
      mode: editable && !duplicate ? "input" : "readOnly", required: req, duplicateOfInput: duplicate,
      ...(currency !== undefined ? { currency } : {}), ...(options !== undefined ? { options } : {}),
    };
  };

  const joinedSections: RuntimeJoinedSectionDescriptor[] = [];

  const buildLayout = (mode: "create" | "update"): RuntimeFormLayoutNode[] => {
    const seenInput = new Set<string>();
    const fieldNodes = (key: string, field: MetaFieldRead, view: MetaViewRead | undefined): RuntimeFormLayoutNode[] =>
      isCredentialField(field) || field.name === discField || field.name === tenantOwner || (mode === "create" && !canInput(field, mode))
        ? [] : [{ kind: "field", entry: makeEntry(key, field, view, mode, seenInput) }];
    const group = findGroup(object, mode);
    if (group === undefined) {
      return groupViews(model, object, mode)
        .flatMap((e) => (e.kind === "field" && e.field !== undefined ? fieldNodes(e.text, e.field, e.view) : []));
    }
    const fieldMap = new Map(object.fields().map((f) => [f.name, f] as const));
    const relMap = new Map((object.relationships?.() ?? []).map((r) => [r.name, r] as const));
    const visiting = new Set<string>([group.name]);
    const walk = (g: MetaNodeRead): RuntimeFormLayoutNode[] => {
      const items: RuntimeFormLayoutNode[] = [];
      for (const text of strList(g.attr(GROUP_ATTR_VIEWS))) {
        const dot = text.indexOf(".");
        if (dot < 0) {
          const f = fieldMap.get(text);
          if (f !== undefined) {
            items.push(...fieldNodes(text, f, f.views()[0]));
            continue;
          }
          const sub = findSectionGroup(object, text);
          if (sub !== undefined && !visiting.has(sub.name)) {
            visiting.add(sub.name);
            const rawT = sub.attr(DOC_ATTR_TITLE);
            const inner = walk(sub);
            if (mode === "update" || inner.length > 0) items.push({ kind: "section", key: sub.name, title: typeof rawT === "string" && rawT.length > 0 ? rawT : humanizeWord(sub.name), items: inner });
            visiting.delete(sub.name);
          }
        } else {
          const left = text.slice(0, dot); const right = text.slice(dot + 1);
          const f = fieldMap.get(left);
          const v = f?.views().find((x) => x.name === right);
          if (f !== undefined && v !== undefined) {
            items.push(...fieldNodes(text, f, v));
            continue;
          }
          const rel = relMap.get(left);
          if (mode === "update" && rel !== undefined && rel.attr(RELATIONSHIP_ATTR_CARDINALITY) === CARDINALITY_ONE) {
            const target = resolveObjectRef(model, rel.attr(RELATIONSHIP_ATTR_OBJECT_REF), object.package ?? model.package);
            const tg = target !== undefined ? findGroup(target, right) : undefined;
            const fkField = target !== undefined ? resolveFkForRel(model, object, rel, target) : undefined;
            if (target !== undefined && tg !== undefined && fkField !== undefined) {
              const targetSeen = new Set<string>();
              const targetEditable = target.subType === OBJECT_SUBTYPE_ENTITY && objectVerbsOf(model, target).has("update");
              const targetLifecycles = hasGroups ? lifecycleFieldSet(model, target) : new Set<string>();
              const targetDisc = tphPinnedFieldOf(model, target);
              const targetTenantOwner = tenantOwnerFieldOf(model, target, tenancy);
              const targetEntries: RuntimeFormFieldEntry[] = groupViews(model, target, tg.name)
                .filter((e) => e.kind === "field" && e.field !== undefined && !isCredentialField(e.field) && e.field.name !== targetDisc && e.field.name !== targetTenantOwner)
                .map((e) => {
                  const tf = e.field!;
                  const vk = entryViewKind(tf, e.view);
                  const displayOnly = tf.subType === FIELD_SUBTYPE_OBJECT || tf.isArray || vk === VIEW_SUBTYPE_IMAGE;
                  const canEdit = targetEditable && !displayOnly && !isAutoManaged(tf) && !targetLifecycles.has(tf.name) && takesInput(tf, "update", target);
                  const dup = canEdit && targetSeen.has(tf.name);
                  if (canEdit) targetSeen.add(tf.name);
                  const currency = entryCurrency(tf, e.view);
                  return {
                    key: e.text, field: tf, ...(e.view !== undefined ? { view: e.view } : {}), viewKind: vk,
                    label: entryLabel(tf, e.view), mode: canEdit && !dup ? "input" : "readOnly",
                    required: hasRequiredValidator(tf, e.view), duplicateOfInput: dup,
                    ...(currency !== undefined ? { currency } : {}),
                    ...(tf.subType === FIELD_SUBTYPE_ENUM ? { options: strList(tf.attr(FIELD_ATTR_VALUES)) } : {}),
                  };
                });
              const targetRules = extractDependentRules(target);
              const tTitle = tg.attr(DOC_ATTR_TITLE);
              const lockFieldObj = target.fields().find((x) => x.attr(FIELD_ATTR_AUTO_SET) === AUTO_SET_ON_UPDATE);
              const lock = lockFieldObj !== undefined ? effectiveJsonNameOf(lockFieldObj) : undefined;
              const choiceFields = [...new Set(groupViews(model, target, GROUP_NAME_CHOICE).flatMap((e) => (e.field ? [effectiveJsonNameOf(e.field)] : [])))];
              const pk = wireFieldName(target, pkFieldsOf(target)[0] ?? "id");
              const money = moneyFormats(model, targetEntries, target.package);
              const spec: RuntimeJoinedSectionDescriptor = {
                key: text, relationship: rel.name, fkField: wireFieldName(object, fkField), targetEntity: target.name, targetPath: objectAddressOf(model, target),
                targetPkField: pk, targetChoiceFields: choiceFields.length > 0 ? choiceFields : [pk],
                ...(lock !== undefined ? { targetLockField: lock } : {}),
                targetUpdatePermission: crudPermissionFor(model, target, "update"),
                title: typeof tTitle === "string" && tTitle.length > 0 ? tTitle : humanizeWord(tg.name),
                editable: targetEditable, entries: targetEntries,
                editableFields: [...targetSeen].map((name) => wireFieldName(target, name)), blankFields: blankFieldsOf(targetEntries),
                fieldLabels: Object.fromEntries(targetEntries.map((e) => [effectiveJsonNameOf(e.field), e.label])),
                ...wordNamesOf(target),
                ...(Object.keys(money).length > 0 ? { money } : {}),
                dependentRules: targetRules,
                updateSchema: buildFormSchema(targetEntries, "update", targetRules, { model, ownerPackage: target.package }),
              };
              joinedSections.push(spec);
              items.push({ kind: "joinedSection", spec });
            }
          }
        }
      }
      return items;
    };
    return walk(group);
  };

  const createLayout = buildLayout(GROUP_NAME_CREATE);
  const updateLayout = buildLayout(GROUP_NAME_UPDATE);
  const createEntries = flattenEntries(createLayout);
  const updateEntries = flattenEntries(updateLayout);
  const dependentRules = extractDependentRules(object);
  const modelDefaults = extractDefaults(object, discField, tenantOwner);
  const lockFieldObj = object.fields().find((f) => f.attr(FIELD_ATTR_AUTO_SET) === AUTO_SET_ON_UPDATE);
  const lockField = lockFieldObj !== undefined ? effectiveJsonNameOf(lockFieldObj) : undefined;
  const pkModel = pkFieldsOf(object)[0];
  const pkField = pkModel !== undefined ? wireFieldName(object, pkModel) : undefined;
  const fieldLabels: Record<string, string> = {};
  for (const e of [...createEntries, ...updateEntries]) {
    const wire = effectiveJsonNameOf(e.field);
    if (!(wire in fieldLabels)) fieldLabels[wire] = e.label;
  }

  const money = moneyFormats(model, [...createEntries, ...updateEntries], object.package);
  const schemaOpts: RuntimeFormSchemaOptions = { model, ownerPackage: object.package, assignedPkFields };
  return {
    object: object.name, isOperationInput: isOpInput,
    entityMeta: {
      name: object.name,
      fields: object.fields().map((f) => {
        const wire = effectiveJsonNameOf(f);
        return {
          name: wire, subType: f.subType, label: fieldLabels[wire] ?? entryLabel(f, f.views()[0]),
          isArray: f.isArray === true, view: entryViewKind(f, f.views()[0]),
        };
      }),
    },
    config: {
      entityName: object.name,
      ...(!isOpInput ? { entityPath: objectAddressOf(model, object) } : {}),
      ...(pkField !== undefined ? { pkField } : {}),
      ...(lockField !== undefined ? { lockField } : {}),
      editable: isOpInput || objectVerbsOf(model, object).has("update"),
      ...(isOpInput ? { operationInput: true } : {}),
      ...(opUpdate ? { operationUpdate: true } : {}),
      ...(Object.keys(modelDefaults).length > 0 ? { modelDefaults } : {}),
      ...(dependentRules.length > 0 ? { dependentRules } : {}),
      createEditableFields: [...new Set(createEntries.filter((e) => e.mode === "input").map((e) => effectiveJsonNameOf(e.field)))],
      updateEditableFields: [...new Set(updateEntries.filter((e) => e.mode === "input").map((e) => effectiveJsonNameOf(e.field)))],
      createBlankFields: blankFieldsOf(createEntries), updateBlankFields: blankFieldsOf(updateEntries),
      ...(Object.keys(fieldLabels).length > 0 ? { fieldLabels } : {}),
      ...wordNamesOf(object),
      ...(Object.keys(money).length > 0 ? { money } : {}),
      ...(joinedSections.length > 0 ? { joinedSections } : {}),
    },
    createLayout, updateLayout, pickers,
    createSchema: buildFormSchema(createEntries, "create", dependentRules, schemaOpts),
    updateSchema: buildFormSchema(updateEntries, "update", dependentRules, schemaOpts),
  };
}
