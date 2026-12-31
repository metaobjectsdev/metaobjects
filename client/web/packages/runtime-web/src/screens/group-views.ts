// Browser-safe `groupViews(model, object, name)` and shared metadata helpers over `MetaModelRead`.
// Mirrors `@metaobjectsdev/metadata`'s `groupViews` (§3.3 defaults + explicit `group.views`
// expansion) using only `@metaobjectsdev/metadata/constants` so every web bundle stays node-free.

import {
  ACTION_ATTR_CONFIRM, API_SUBTYPE_OPERATIONAL, BUILT_IN_GROUP_ACTIONS, CHILD_REF_SEPARATOR, DOC_ATTR_TITLE,
  FIELD_ATTR_AUTO_SET, FIELD_ATTR_CURRENCY, FIELD_ATTR_CURRENCY_DEFAULT, FIELD_ATTR_DB_COLUMN_TYPE,
  FIELD_ATTR_DB_DEFAULT, FIELD_ATTR_DEFAULT,
  FIELD_ATTR_FILTERABLE, FIELD_ATTR_FORM_EXCLUDE, FIELD_ATTR_INT_VALUE_MAP, FIELD_ATTR_MUTABILITY,
  FIELD_ATTR_REQUIRED, FIELD_ATTR_SECRET, FIELD_ATTR_SORTABLE,
  FIELD_SUBTYPE_CURRENCY, FIELD_SUBTYPE_ENUM, FIELD_SUBTYPE_STRING, FIELD_SUBTYPE_URI,
  GENERATION_ASSIGNED, GROUP_ATTR_VIEWS, GROUP_NAME_CHOICE, GROUP_NAME_CREATE,
  GROUP_NAME_LIST, GROUP_NAME_UPDATE, GROUP_NAME_VIEW, GROUP_SUBTYPE_VIEWS,
  IDENTITY_ATTR_FIELDS, IDENTITY_ATTR_GENERATION, IDENTITY_REFERENCE_ATTR_REFERENCES,
  IDENTITY_SUBTYPE_PRIMARY, IDENTITY_SUBTYPE_REFERENCE,
  LAYOUT_DATA_GRID_ATTR_COLUMNS, LAYOUT_SUBTYPE_DATA_GRID,
  MUTABILITY_READ_ONLY, MUTABILITY_WRITE_ONCE,
  OBJECT_ATTR_COLLECTION_NAME, OBJECT_REPORT_ATTR_DIMENSIONS, OBJECT_REPORT_ATTR_MEASURES,
  OBJECT_SUBTYPE_ENTITY, OBJECT_SUBTYPE_PROJECTION, OBJECT_SUBTYPE_REPORT, OBJECT_SUBTYPE_VALUE,
  OPERATION_ATTR_INPUT_REF, OPERATION_ATTR_OBJECT_REF, OPERATION_ATTR_OUTPUT_REF,
  OPERATION_ATTR_TRANSITIONS, OPERATION_SUBTYPE_COMMAND,
  PACKAGE_SEPARATOR, PLACE_ATTR_OPENS, RELATIONSHIP_ATTR_OBJECT_REF, REPORT_DIMENSION_GRAIN_SEPARATOR,
  TRANSITION_ATTR_CONDITION, TRANSITION_ATTR_FROM, TRANSITION_ATTR_PERMISSION,
  TRANSITION_ATTR_PUBLIC, TRANSITION_ATTR_TO,
  VALIDATOR_SUBTYPE_REQUIRED,
  VIEW_CURRENCY_ATTR_LOCALE, VIEW_CURRENCY_ATTR_LOCALE_DEFAULT,
  VIEW_SUBTYPE_CURRENCY, VIEW_SUBTYPE_HIDDEN, VIEW_SUBTYPE_PASSWORD, VIEW_SUBTYPE_TEXT,
  databaseDefaultSpelling, defaultViewForSubType, effectiveJsonNameOf, isCurrentTimestampExpression,
} from "@metaobjectsdev/metadata/constants";
import type {
  MetaFieldRead, MetaModelRead, MetaNodeRead, MetaOperationRead, MetaRead, MetaViewRead,
} from "../meta-read.js";
import { collectionSegmentFor } from "./place.js";
import type { ChoiceEntrySpec, ReferenceTargetSpec } from "./references.js";
import { objectAddressOf } from "./surface-rules.js";
import { humanizeWord } from "./words.js";

export type RuntimeGroupEntryKind = "field" | "relationship" | "relationshipGroup" | "action" | "unresolved";
export type RuntimeGroupActionKind = "builtin" | "transition" | "command";

export interface RuntimeGroupViewEntry {
  readonly text: string;
  readonly kind: RuntimeGroupEntryKind;
  readonly field?: MetaFieldRead | undefined;
  readonly view?: MetaViewRead | undefined;
  readonly relationship?: MetaNodeRead | undefined;
  readonly target?: MetaRead | undefined;
  readonly targetGroup?: MetaNodeRead | undefined;
  readonly action?: MetaNodeRead | MetaOperationRead | undefined;
  readonly actionKind?: RuntimeGroupActionKind | undefined;
  readonly section?: MetaNodeRead | undefined;
}

const BUILTIN_ACTION_SET = new Set<string>(BUILT_IN_GROUP_ACTIONS);
const TRANSITION_COMPARE_ATTRS = [
  TRANSITION_ATTR_FROM, TRANSITION_ATTR_TO, TRANSITION_ATTR_CONDITION,
  TRANSITION_ATTR_PERMISSION, TRANSITION_ATTR_PUBLIC, PLACE_ATTR_OPENS, ACTION_ATTR_CONFIRM,
] as const;

export function strList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((x): x is string => typeof x === "string" && x.length > 0);
  return typeof value === "string" && value.length > 0 ? [value] : [];
}

/** Effective JSON wire name of `field` (`@jsonName` when set, else `field.name`). */
export function wireNameOf(field: MetaFieldRead): string {
  return effectiveJsonNameOf(field);
}

/** `wordName` for a spec keyed by `field`'s JSON name, when they differ: word keys use the field name. */
export function wordNameOf(field: MetaFieldRead): { readonly wordName?: string } {
  return effectiveJsonNameOf(field) === field.name ? {} : { wordName: field.name };
}

/** `wordNames` (JSON name -> field name) for the fields of `object` whose JSON name differs. */
export function wordNamesOf(object: MetaRead): { readonly wordNames?: Readonly<Record<string, string>> } {
  const names = object.fields()
    .filter((f) => effectiveJsonNameOf(f) !== f.name)
    .map((f) => [effectiveJsonNameOf(f), f.name] as const);
  return names.length === 0 ? {} : { wordNames: Object.fromEntries(names) };
}

/** Effective JSON wire name of model field `modelName` on `object` (falls back to `modelName`). */
export function wireFieldName(object: MetaRead, modelName: string): string {
  const f = object.fields().find((x) => x.name === modelName);
  return f !== undefined ? effectiveJsonNameOf(f) : modelName;
}

export function isCredentialField(field: MetaFieldRead): boolean {
  return field.attr(FIELD_ATTR_SECRET) === true || field.views().some((v) => v.subType === VIEW_SUBTYPE_PASSWORD);
}

export function pkFieldsOf(object: MetaRead): string[] {
  const out: string[] = [];
  for (const id of object.identities?.() ?? []) {
    if (id.subType === IDENTITY_SUBTYPE_PRIMARY) {
      for (const f of strList(id.attr(IDENTITY_ATTR_FIELDS))) if (!out.includes(f)) out.push(f);
    }
  }
  return out;
}

export function generatedPkFieldsOf(object: MetaRead): Set<string> {
  const out = new Set<string>();
  for (const id of object.identities?.() ?? []) {
    const gen = id.subType === IDENTITY_SUBTYPE_PRIMARY ? id.attr(IDENTITY_ATTR_GENERATION) : undefined;
    if (typeof gen === "string" && gen !== "" && gen !== GENERATION_ASSIGNED) {
      for (const f of strList(id.attr(IDENTITY_ATTR_FIELDS))) out.add(f);
    }
  }
  return out;
}

export function takesInput(field: MetaFieldRead, mode: "create" | "update", object: MetaRead): boolean {
  if (object.subType === OBJECT_SUBTYPE_PROJECTION || object.subType === OBJECT_SUBTYPE_REPORT) return false;
  if ((field.origins?.().length ?? 0) > 0) return false;
  const autoSet = field.attr(FIELD_ATTR_AUTO_SET);
  if (typeof autoSet === "string" && autoSet !== "") return false;
  const mut = field.attr(FIELD_ATTR_MUTABILITY);
  if (mut === MUTABILITY_READ_ONLY || (mode === "update" && mut === MUTABILITY_WRITE_ONCE)) return false;
  if (pkFieldsOf(object).includes(field.name)) {
    if (generatedPkFieldsOf(object).has(field.name)) return false;
    if (mode === "update") return false;
  }
  return true;
}

function isDbAutoDefault(field: MetaFieldRead): boolean {
  const db = field.attr(FIELD_ATTR_DB_DEFAULT);
  const expr = typeof db === "string"
    ? db
    : field.subType === FIELD_SUBTYPE_ENUM ? undefined : databaseDefaultSpelling(field.attr(FIELD_ATTR_DEFAULT));
  return isCurrentTimestampExpression(expr);
}

function isSettableInDefaultGroup(field: MetaFieldRead, mode: "create" | "update", generatedPks: Set<string>): boolean {
  if (field.attr(FIELD_ATTR_FORM_EXCLUDE) === true || isCredentialField(field)) return false;
  const mut = field.attr(FIELD_ATTR_MUTABILITY);
  if (mut === MUTABILITY_READ_ONLY || (mode === "update" && mut === MUTABILITY_WRITE_ONCE)) return false;
  const autoSet = field.attr(FIELD_ATTR_AUTO_SET);
  if (typeof autoSet === "string" && autoSet !== "") return false;
  if ((field.origins?.().length ?? 0) > 0) return false;
  return !generatedPks.has(field.name) && !isDbAutoDefault(field);
}

export function resolveObjectRef(model: MetaModelRead, ref: unknown, fromPkg?: string): MetaRead | undefined {
  if (typeof ref !== "string" || ref === "") return undefined;
  const sep = ref.lastIndexOf(PACKAGE_SEPARATOR);
  const tail = sep < 0 ? ref : ref.slice(sep + PACKAGE_SEPARATOR.length);
  const dot = tail.indexOf(CHILD_REF_SEPARATOR);
  const name = dot < 0 ? tail : tail.slice(0, dot);
  const all = model.objects();
  const inPackage = (pkg: string): MetaRead | undefined =>
    all.find((o) => o.name === name && (o.package ?? model.package ?? "") === pkg);
  if (sep >= 0) return inPackage(ref.slice(0, sep));
  return (fromPkg !== undefined ? inPackage(fromPkg) : undefined) ?? inPackage("");
}

/** The value-object fields that borrow each entity's whole primary key, every key field exactly once. */
function borrowedKeys(model: MetaModelRead, value: MetaRead): Map<MetaRead, MetaFieldRead[]> {
  const found = new Map<MetaRead, { readonly member: string; readonly field: MetaFieldRead }[]>();
  for (const field of value.fields()) {
    const dot = field.extends?.lastIndexOf(CHILD_REF_SEPARATOR) ?? -1;
    if (dot < 0) continue;
    const owner = resolveObjectRef(model, field.extends, value.package ?? model.package);
    const member = field.extends!.slice(dot + 1);
    if (owner?.subType !== OBJECT_SUBTYPE_ENTITY || !pkFieldsOf(owner).includes(member)) continue;
    found.set(owner, [...(found.get(owner) ?? []), { member, field }]);
  }
  const whole = new Map<MetaRead, MetaFieldRead[]>();
  for (const [owner, borrowed] of found) {
    if (pkFieldsOf(owner).every((key) => borrowed.filter((b) => b.member === key).length === 1)) {
      whole.set(owner, borrowed.map((b) => b.field));
    }
  }
  return whole;
}

/** The entity an `@outputRef` names: itself, or the one base entity of a projection. */
function outputEntityOf(model: MetaModelRead, ref: unknown, fromPkg: string | undefined): MetaRead | undefined {
  const output = resolveObjectRef(model, ref, fromPkg);
  if (output?.subType === OBJECT_SUBTYPE_ENTITY) return output;
  return output?.subType === OBJECT_SUBTYPE_PROJECTION ? projectionBaseOf(model, output) : undefined;
}

export function projectionBaseOf(model: MetaModelRead, output: MetaRead): MetaRead | undefined {
  const entityNamedBy = (ext: string | undefined): MetaRead | undefined => {
    const owner = ext?.includes(CHILD_REF_SEPARATOR)
      ? resolveObjectRef(model, ext, output.package ?? model.package)
      : undefined;
    return owner?.subType === OBJECT_SUBTYPE_ENTITY ? owner : undefined;
  };
  for (const id of output.identities?.() ?? []) {
    const owner = entityNamedBy(id.extends);
    if (owner !== undefined) return owner;
  }
  const owners = new Set(output.fields().flatMap((f) => entityNamedBy(f.extends) ?? []));
  return owners.size === 1 ? [...owners][0] : undefined;
}

/** Resolve the target entity of an `operation.command` (`@objectRef`, else the borrowed `@inputRef` key, else `@outputRef`). */
export function commandTargetOf(
  model: MetaModelRead, op: MetaOperationRead, apiPkg?: string,
): { readonly target: MetaRead; readonly keyField?: string | undefined } | undefined {
  const pkg = op.package ?? apiPkg ?? model.package;
  const input = resolveObjectRef(model, op.attr(OPERATION_ATTR_INPUT_REF), pkg);
  const borrowed = input?.subType === OBJECT_SUBTYPE_VALUE ? borrowedKeys(model, input) : new Map<MetaRead, MetaFieldRead[]>();
  const derived = borrowed.size === 1 ? [...borrowed.keys()][0] : undefined;
  const declared = op.attr(OPERATION_ATTR_OBJECT_REF);
  let target: MetaRead | undefined;
  if (typeof declared === "string" && declared !== "") {
    const named = resolveObjectRef(model, declared, pkg);
    target = named?.subType === OBJECT_SUBTYPE_ENTITY ? named : undefined;
  } else {
    target = derived ?? outputEntityOf(model, op.attr(OPERATION_ATTR_OUTPUT_REF), pkg);
  }
  if (target === undefined) return undefined;
  const keys = target === derived ? borrowed.get(target)! : [];
  return { target, ...(keys.length === 1 && !keys[0]!.isArray ? { keyField: keys[0]!.name } : {}) };
}

/** Whether a command addresses one row: its input borrows one entity's whole key, with no array field. */
export function commandIsKeyed(model: MetaModelRead, op: MetaOperationRead, apiPkg?: string): boolean {
  const input = resolveObjectRef(model, op.attr(OPERATION_ATTR_INPUT_REF), op.package ?? apiPkg ?? model.package);
  const borrowed = input?.subType === OBJECT_SUBTYPE_VALUE ? [...borrowedKeys(model, input).values()] : [];
  return borrowed.length === 1 && !borrowed[0]!.some((f) => f.isArray);
}

export function restPathFor(object: MetaRead, model?: MetaModelRead): string {
  if (model !== undefined) return objectAddressOf(model, object);
  const custom = object.attr(OBJECT_ATTR_COLLECTION_NAME);
  const seg = typeof custom === "string" && custom.length > 0 ? custom : collectionSegmentFor(object.name);
  return seg.startsWith("/") ? seg : `/${seg}`;
}

export function crudPermissionFor(model: MetaModelRead, object: MetaRead, verb: string): string {
  const pkg = object.package ?? model.package;
  return pkg ? `${pkg}.${object.name}.${verb}` : `${object.name}.${verb}`;
}

export function isFilterableField(field: MetaFieldRead): boolean {
  return field.attr(FIELD_ATTR_FILTERABLE) === true && !isCredentialField(field);
}

export function isSortableField(field: MetaFieldRead): boolean {
  if (isCredentialField(field)) return false;
  const s = field.attr(FIELD_ATTR_SORTABLE);
  return s === true || (s !== false && isFilterableField(field));
}

export function isTextSortField(field: MetaFieldRead): boolean {
  if (field.isArray) return false;
  if (field.subType === FIELD_SUBTYPE_STRING) {
    const col = field.attr(FIELD_ATTR_DB_COLUMN_TYPE);
    return col !== "uuid" && col !== "jsonb";
  }
  if (field.subType === FIELD_SUBTYPE_URI) return true;
  return field.subType === FIELD_SUBTYPE_ENUM && field.attr(FIELD_ATTR_INT_VALUE_MAP) === undefined;
}

export function entryViewKind(field: MetaFieldRead, view: MetaViewRead | undefined): string {
  return view !== undefined ? view.subType : defaultViewForSubType(field.subType);
}

export function entryCurrency(field: MetaFieldRead, view: MetaViewRead | undefined): { readonly currency: string; readonly locale: string } | undefined {
  if (field.subType !== FIELD_SUBTYPE_CURRENCY && view?.subType !== VIEW_SUBTYPE_CURRENCY) return undefined;
  const code = field.attr(FIELD_ATTR_CURRENCY);
  const loc = view?.attr(VIEW_CURRENCY_ATTR_LOCALE);
  return {
    currency: typeof code === "string" && code.length > 0 ? code : FIELD_ATTR_CURRENCY_DEFAULT,
    locale: typeof loc === "string" && loc.length > 0 ? loc : VIEW_CURRENCY_ATTR_LOCALE_DEFAULT,
  };
}

export function entryLabel(field: MetaFieldRead, view: MetaViewRead | undefined, refTarget?: { readonly entity: string; readonly title?: string | undefined }): string {
  const vt = view?.attr(DOC_ATTR_TITLE);
  if (typeof vt === "string" && vt.length > 0) return vt;
  const ft = field.attr(DOC_ATTR_TITLE);
  if (typeof ft === "string" && ft.length > 0) return ft;
  if (refTarget !== undefined) {
    const lf = field.name.toLowerCase();
    const lt = refTarget.entity.toLowerCase();
    if (lf === `${lt}id` || lf === lt) return refTarget.title ?? humanizeWord(refTarget.entity);
    if (field.name.endsWith("Id") && field.name.length > 2) return humanizeWord(field.name.slice(0, -2));
  }
  return humanizeWord(field.name);
}

export function hasItemRouteFor(object: MetaRead): boolean {
  if (object.isAbstract || object.subType === OBJECT_SUBTYPE_REPORT || (object.sources?.().length ?? 0) === 0) return false;
  const pk = pkFieldsOf(object);
  return pk.length === 1 && object.fields().some((f) => f.name === pk[0]);
}

export function choiceEntriesFor(model: MetaModelRead, object: MetaRead): ChoiceEntrySpec[] {
  const out: ChoiceEntrySpec[] = [];
  for (const e of groupViews(model, object, GROUP_NAME_CHOICE)) {
    if (e.kind !== "field" || e.field === undefined || isCredentialField(e.field)) continue;
    const view = entryViewKind(e.field, e.view);
    if (view === VIEW_SUBTYPE_HIDDEN) continue;
    const currency = entryCurrency(e.field, e.view);
    out.push({ key: e.text, field: effectiveJsonNameOf(e.field), view, ...(currency !== undefined ? { currency } : {}) });
  }
  if (out.length === 0) {
    const pkModel = pkFieldsOf(object)[0] ?? object.fields()[0]?.name ?? "id";
    const pk = wireFieldName(object, pkModel);
    out.push({ key: pk, field: pk, view: VIEW_SUBTYPE_TEXT });
  }
  return out;
}

export function referenceTargetFor(
  model: MetaModelRead, object: MetaRead, field: MetaFieldRead, maxLimit?: number,
): (ReferenceTargetSpec & { readonly target: MetaRead }) | undefined {
  for (const id of object.identities?.() ?? []) {
    if (id.subType !== IDENTITY_SUBTYPE_REFERENCE) continue;
    const fields = strList(id.attr(IDENTITY_ATTR_FIELDS));
    if (fields.length !== 1 || fields[0] !== field.name) continue;
    const target = resolveObjectRef(model, id.attr(IDENTITY_REFERENCE_ATTR_REFERENCES), object.package ?? model.package);
    if (target === undefined || !hasItemRouteFor(target)) continue;
    return {
      entity: target.name, target, path: restPathFor(target, model), pkField: wireFieldName(target, pkFieldsOf(target)[0] ?? "id"),
      choice: choiceEntriesFor(model, target), ...(maxLimit !== undefined ? { maxLimit } : {}),
    };
  }
  return undefined;
}

export function findGroup(object: MetaRead, name: string): MetaNodeRead | undefined {
  return object.groups?.().find((g) => g.subType === GROUP_SUBTYPE_VIEWS && g.name === name);
}

/** The `group.views` a member name nests; on an entity "create"/"update" name the built-in action instead. */
export function findSectionGroup(object: MetaRead, name: string): MetaNodeRead | undefined {
  const isActionName = object.subType === OBJECT_SUBTYPE_ENTITY && (name === GROUP_NAME_CREATE || name === GROUP_NAME_UPDATE);
  return isActionName ? undefined : findGroup(object, name);
}

function isRequired(field: MetaFieldRead): boolean {
  return field.attr(FIELD_ATTR_REQUIRED) === true || (field.validators?.().some((v) => v.subType === VALIDATOR_SUBTYPE_REQUIRED) ?? false);
}

export function lineageOf(model: MetaModelRead, object: MetaRead): MetaRead[] {
  const out: MetaRead[] = [];
  for (let o: MetaRead | undefined = object; o !== undefined && !out.includes(o);) {
    out.push(o);
    o = resolveObjectRef(model, o.extends, o.package ?? model.package);
  }
  return out;
}

export function sameTransition(a: MetaNodeRead, b: MetaNodeRead): boolean {
  return TRANSITION_COMPARE_ATTRS.every((k) => JSON.stringify(a.attr(k)) === JSON.stringify(b.attr(k)));
}

/** A field's lifecycle transitions: not those inherited unchanged through `extends` of a field outside `lineage`. */
export function lifecycleTransitionsOf(
  model: MetaModelRead, object: MetaRead, field: MetaFieldRead, lineage: readonly MetaRead[],
): MetaNodeRead[] {
  const transitions = field.transitions?.() ?? [];
  let ref = field.extends;
  let pkg = object.package ?? model.package;
  while (ref?.includes(CHILD_REF_SEPARATOR)) {
    const owner = resolveObjectRef(model, ref, pkg);
    const member = ref.slice(ref.lastIndexOf(CHILD_REF_SEPARATOR) + 1);
    const inherited = owner?.fields().find((f) => f.name === member);
    if (owner === undefined || inherited === undefined) break;
    if (!lineage.includes(owner)) {
      const borrowed = new Map((inherited.transitions?.() ?? []).map((t) => [t.name, t] as const));
      return transitions.filter((t) => {
        const sup = borrowed.get(t.name);
        return sup === undefined || !sameTransition(t, sup);
      });
    }
    ref = inherited.extends;
    pkg = owner.package ?? model.package;
  }
  return transitions;
}

function entityActionsOf(model: MetaModelRead, object: MetaRead): {
  readonly transitions: ReadonlyMap<string, MetaNodeRead>;
  readonly commands: ReadonlyMap<string, MetaOperationRead>;
} {
  const lineage = lineageOf(model, object);
  const commands = new Map<string, MetaOperationRead>();
  const claimed = new Set<string>();
  for (const api of model.apis?.() ?? []) {
    if (api.subType !== API_SUBTYPE_OPERATIONAL) continue;
    for (const op of api.operations()) {
      if (op.subType !== OPERATION_SUBTYPE_COMMAND) continue;
      const target = commandTargetOf(model, op, api.package)?.target;
      if (target === undefined || !lineage.includes(target)) continue;
      if (!commands.has(op.name)) commands.set(op.name, op);
      if (strList(op.attr(OPERATION_ATTR_TRANSITIONS)).includes(op.name)) claimed.add(op.name);
    }
  }
  const transitions = new Map<string, MetaNodeRead>();
  for (const f of object.fields()) {
    for (const t of lifecycleTransitionsOf(model, object, f, lineage)) {
      if (!claimed.has(t.name)) transitions.set(t.name, t);
    }
  }
  return { transitions, commands };
}

function reportFieldNames(object: MetaRead): Set<string> {
  if (object.subType !== OBJECT_SUBTYPE_REPORT) return new Set();
  const dimensions = strList(object.attr(OBJECT_REPORT_ATTR_DIMENSIONS)).map((item) => {
    const [name = "", grain = ""] = item.split(REPORT_DIMENSION_GRAIN_SEPARATOR);
    return name + grain.charAt(0).toUpperCase() + grain.slice(1);
  });
  const measures = strList(object.attr(OBJECT_REPORT_ATTR_MEASURES))
    .map((item) => item.slice(item.lastIndexOf(CHILD_REF_SEPARATOR) + 1));
  return new Set([...dimensions, ...measures]);
}

/** Browser-safe `groupViews(model, object, name)` matching `@metaobjectsdev/metadata`. */
export function groupViews(model: MetaModelRead, object: MetaRead, name: string): readonly RuntimeGroupViewEntry[] {
  const fields = object.fields();
  const byField = new Map(fields.map((f) => [f.name, f] as const));
  const fieldEntry = (text: string, field: MetaFieldRead, view: MetaViewRead | undefined, section?: MetaNodeRead): RuntimeGroupViewEntry => ({
    text, kind: "field", field, ...(view !== undefined ? { view } : {}), ...(section !== undefined ? { section } : {}),
  });

  const reportFields = reportFieldNames(object);
  const fieldRef = (text: string, section?: MetaNodeRead): RuntimeGroupViewEntry | undefined => {
    const dot = text.indexOf(CHILD_REF_SEPARATOR);
    if (dot < 0) {
      const f = byField.get(text);
      if (f !== undefined) return fieldEntry(text, f, f.views()[0], section);
      return reportFields.has(text) ? { text, kind: "field", ...(section ? { section } : {}) } : undefined;
    }
    const f = byField.get(text.slice(0, dot));
    const v = f?.views().find((x) => x.name === text.slice(dot + 1));
    return f !== undefined && v !== undefined ? fieldEntry(text, f, v, section) : undefined;
  };

  const written = findGroup(object, name);
  if (written !== undefined) {
    const rels = new Map((object.relationships?.() ?? []).map((r) => [r.name, r] as const));
    const isEntity = object.subType === OBJECT_SUBTYPE_ENTITY;
    const actions = isEntity ? entityActionsOf(model, object) : undefined;
    const out: RuntimeGroupViewEntry[] = [];
    const visiting = new Set<string>([written.name]);

    const walk = (group: MetaNodeRead, section?: MetaNodeRead): void => {
      for (const text of strList(group.attr(GROUP_ATTR_VIEWS))) {
        const fromField = fieldRef(text, section);
        if (fromField !== undefined) { out.push(fromField); continue; }
        const dot = text.indexOf(CHILD_REF_SEPARATOR);
        if (dot < 0) {
          const rel = rels.get(text);
          if (rel !== undefined) {
            const target = resolveObjectRef(model, rel.attr(RELATIONSHIP_ATTR_OBJECT_REF), object.package ?? model.package);
            out.push({ text, kind: "relationship", relationship: rel, ...(target ? { target } : {}), ...(section ? { section } : {}) });
            continue;
          }
          const sub = findSectionGroup(object, text);
          if (sub !== undefined) {
            if (!visiting.has(sub.name)) { visiting.add(sub.name); walk(sub, sub); visiting.delete(sub.name); }
            continue;
          }
          if (isEntity && BUILTIN_ACTION_SET.has(text)) {
            out.push({ text, kind: "action", actionKind: "builtin", ...(section ? { section } : {}) });
            continue;
          }
          const tr = actions?.transitions.get(text);
          if (tr !== undefined) { out.push({ text, kind: "action", action: tr, actionKind: "transition", ...(section ? { section } : {}) }); continue; }
          const cmd = actions?.commands.get(text);
          if (cmd !== undefined) { out.push({ text, kind: "action", action: cmd, actionKind: "command", ...(section ? { section } : {}) }); continue; }
        } else {
          const rel = rels.get(text.slice(0, dot));
          if (rel !== undefined) {
            const target = resolveObjectRef(model, rel.attr(RELATIONSHIP_ATTR_OBJECT_REF), object.package ?? model.package);
            const tg = target === undefined ? undefined : findGroup(target, text.slice(dot + 1));
            if (target !== undefined && tg !== undefined) {
              out.push({ text, kind: "relationshipGroup", relationship: rel, target, targetGroup: tg, ...(section ? { section } : {}) });
              continue;
            }
          }
        }
        out.push({ text, kind: "unresolved", ...(section ? { section } : {}) });
      }
    };
    walk(written);
    return out;
  }

  if (name === GROUP_NAME_LIST) {
    const grids = object.layouts().filter((l) => l.subType === LAYOUT_SUBTYPE_DATA_GRID);
    const ordered = [...grids.filter((g) => g.name === GROUP_NAME_LIST), ...grids.filter((g) => g.name !== GROUP_NAME_LIST)];
    const cols = ordered.map((g) => strList(g.attr(LAYOUT_DATA_GRID_ATTR_COLUMNS))).find((c) => c.length > 0);
    if (cols !== undefined) {
      return cols.map((col) => fieldRef(col) ?? { text: col, kind: "unresolved" });
    }
    return fields.map((f) => fieldEntry(f.name, f, f.views()[0]));
  }
  if (name === GROUP_NAME_VIEW) return fields.map((f) => fieldEntry(f.name, f, f.views()[0]));
  if (name === GROUP_NAME_CREATE || name === GROUP_NAME_UPDATE) {
    const generatedPks = generatedPkFieldsOf(object);
    return fields.filter((f) => isSettableInDefaultGroup(f, name, generatedPks)).map((f) => fieldEntry(f.name, f, f.views()[0]));
  }
  if (name === GROUP_NAME_CHOICE) {
    const isText = (f: MetaFieldRead): boolean => f.subType === FIELD_SUBTYPE_STRING && !f.isArray && !isCredentialField(f);
    const pick = fields.find((f) => isText(f) && isRequired(f)) ?? fields.find(isText);
    if (pick !== undefined) return [fieldEntry(pick.name, pick, pick.views()[0])];
    return pkFieldsOf(object).flatMap((pk) => {
      const f = byField.get(pk);
      return f !== undefined ? [fieldEntry(f.name, f, f.views()[0])] : [];
    });
  }
  return [];
}
