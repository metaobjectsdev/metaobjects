// Browser-safe `groupViews(model, object, name)` and shared metadata helpers over `MetaModelRead`.
// Mirrors `@metaobjectsdev/metadata`'s `groupViews` (§3.3 defaults + explicit `group.views`
// expansion) using only `@metaobjectsdev/metadata/constants` so every web bundle stays node-free.

import {
  BUILT_IN_GROUP_ACTIONS, CHILD_REF_SEPARATOR, DOC_ATTR_TITLE,
  FIELD_ATTR_AUTO_SET, FIELD_ATTR_CURRENCY, FIELD_ATTR_CURRENCY_DEFAULT, FIELD_ATTR_DB_COLUMN_TYPE,
  FIELD_ATTR_FILTERABLE, FIELD_ATTR_FORM_EXCLUDE, FIELD_ATTR_INT_VALUE_MAP, FIELD_ATTR_MUTABILITY,
  FIELD_ATTR_REQUIRED, FIELD_ATTR_SECRET, FIELD_ATTR_SORTABLE,
  FIELD_SUBTYPE_BOOLEAN, FIELD_SUBTYPE_CURRENCY, FIELD_SUBTYPE_DATE, FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_ENUM, FIELD_SUBTYPE_FLOAT, FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_STRING, FIELD_SUBTYPE_URI,
  GENERATION_ASSIGNED, GROUP_ATTR_VIEWS, GROUP_NAME_CHOICE, GROUP_NAME_CREATE,
  GROUP_NAME_LIST, GROUP_NAME_UPDATE, GROUP_NAME_VIEW, GROUP_SUBTYPE_VIEWS,
  IDENTITY_ATTR_FIELDS, IDENTITY_ATTR_GENERATION, IDENTITY_REFERENCE_ATTR_REFERENCES,
  IDENTITY_SUBTYPE_PRIMARY, IDENTITY_SUBTYPE_REFERENCE,
  LAYOUT_DATA_GRID_ATTR_COLUMNS, LAYOUT_SUBTYPE_DATA_GRID,
  MUTABILITY_READ_ONLY, MUTABILITY_WRITE_ONCE,
  OBJECT_ATTR_COLLECTION_NAME, OBJECT_SUBTYPE_ENTITY, OBJECT_SUBTYPE_PROJECTION, OBJECT_SUBTYPE_REPORT,
  OPERATION_ATTR_INPUT_REF, OPERATION_ATTR_OBJECT_REF, OPERATION_SUBTYPE_COMMAND,
  PACKAGE_SEPARATOR, RELATIONSHIP_ATTR_OBJECT_REF, VALIDATOR_SUBTYPE_REQUIRED,
  VIEW_CURRENCY_ATTR_LOCALE, VIEW_CURRENCY_ATTR_LOCALE_DEFAULT,
  VIEW_SUBTYPE_CHECKBOX, VIEW_SUBTYPE_CURRENCY, VIEW_SUBTYPE_DATE, VIEW_SUBTYPE_DROPDOWN,
  VIEW_SUBTYPE_HIDDEN, VIEW_SUBTYPE_NUMBER, VIEW_SUBTYPE_PASSWORD, VIEW_SUBTYPE_TEXT,
} from "@metaobjectsdev/metadata/constants";
import type {
  MetaFieldRead, MetaModelRead, MetaNodeRead, MetaOperationRead, MetaPlaceRead, MetaRead, MetaViewRead,
} from "../meta-read.js";
import { collectionSegmentFor } from "./place.js";
import type { ChoiceEntrySpec, ReferenceTargetSpec } from "./references.js";
import { humanizeWord } from "./words.js";

export type RuntimeGroupEntryKind = "field" | "relationship" | "relationshipGroup" | "action" | "place" | "unresolved";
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
  readonly place?: MetaPlaceRead | undefined;
  readonly section?: MetaNodeRead | undefined;
}

const CURRENT_TS_RE = /^(?:CURRENT_TIMESTAMP|NOW\(\)|CURRENT_DATE|SYSDATE|GETDATE\(\)|GETUTCDATE\(\))$/i;
const NUMBER_SUBTYPES = new Set<string>([FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT]);
const BUILTIN_ACTION_SET = new Set<string>(BUILT_IN_GROUP_ACTIONS);

export function strList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((x): x is string => typeof x === "string" && x.length > 0);
  return typeof value === "string" && value.length > 0 ? [value] : [];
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

function isSettableInDefaultGroup(field: MetaFieldRead, mode: "create" | "update", object: MetaRead): boolean {
  if (field.attr(FIELD_ATTR_FORM_EXCLUDE) === true || isCredentialField(field)) return false;
  const def = field.attr("default");
  if (typeof def === "string" && CURRENT_TS_RE.test(def.trim())) return false;
  return takesInput(field, mode, object);
}

export function resolveObjectRef(model: MetaModelRead, ref: unknown, fromPkg?: string): MetaRead | undefined {
  if (typeof ref !== "string" || ref === "") return undefined;
  const sep = ref.lastIndexOf(PACKAGE_SEPARATOR);
  const pkg = sep < 0 ? undefined : ref.slice(0, sep);
  const tail = sep < 0 ? ref : ref.slice(sep + PACKAGE_SEPARATOR.length);
  const dot = tail.indexOf(CHILD_REF_SEPARATOR);
  const name = dot < 0 ? tail : tail.slice(0, dot);
  const all = model.objects();
  if (pkg !== undefined) {
    return all.find((o) => o.name === name && (o.package ?? model.package) === pkg) ?? model.object(name);
  }
  if (fromPkg !== undefined) {
    const local = all.find((o) => o.name === name && (o.package ?? model.package) === fromPkg);
    if (local !== undefined) return local;
  }
  return model.object(name);
}

/** Resolve the target entity of an `operation.command` (explicit `@objectRef`, or via `@inputRef` PK `extends`). */
export function commandTargetOf(
  model: MetaModelRead, op: MetaOperationRead, apiPkg?: string,
): { readonly target: MetaRead; readonly keyField?: string | undefined } | undefined {
  const pkg = op.package ?? apiPkg ?? model.package;
  const explicit = resolveObjectRef(model, op.attr(OPERATION_ATTR_OBJECT_REF), pkg);
  const input = resolveObjectRef(model, op.attr(OPERATION_ATTR_INPUT_REF), pkg);
  if (input !== undefined) {
    for (const f of input.fields()) {
      const dot = !f.isArray && f.extends !== undefined ? f.extends.lastIndexOf(CHILD_REF_SEPARATOR) : -1;
      if (dot < 0) continue;
      const owner = resolveObjectRef(model, f.extends!.slice(0, dot), input.package ?? pkg);
      if (owner !== undefined && pkFieldsOf(owner).includes(f.extends!.slice(dot + 1)) && (explicit === undefined || explicit === owner)) {
        return { target: owner, keyField: f.name };
      }
    }
  }
  return explicit !== undefined ? { target: explicit } : undefined;
}

export function restPathFor(object: MetaRead): string {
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
  if (view !== undefined) return view.subType;
  if (field.subType === FIELD_SUBTYPE_ENUM) return VIEW_SUBTYPE_DROPDOWN;
  if (field.subType === FIELD_SUBTYPE_CURRENCY) return VIEW_SUBTYPE_CURRENCY;
  if (field.subType === FIELD_SUBTYPE_DATE) return VIEW_SUBTYPE_DATE;
  if (field.subType === FIELD_SUBTYPE_BOOLEAN) return VIEW_SUBTYPE_CHECKBOX;
  if (NUMBER_SUBTYPES.has(field.subType)) return VIEW_SUBTYPE_NUMBER;
  return VIEW_SUBTYPE_TEXT;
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
  return !object.isAbstract && (object.sources?.().length ?? 0) > 0 && pkFieldsOf(object).length > 0;
}

export function choiceEntriesFor(model: MetaModelRead, object: MetaRead): ChoiceEntrySpec[] {
  const out: ChoiceEntrySpec[] = [];
  for (const e of groupViews(model, object, GROUP_NAME_CHOICE)) {
    if (e.kind !== "field" || e.field === undefined || isCredentialField(e.field)) continue;
    const view = entryViewKind(e.field, e.view);
    if (view === VIEW_SUBTYPE_HIDDEN) continue;
    const currency = entryCurrency(e.field, e.view);
    out.push({ key: e.text, field: e.field.name, view, ...(currency !== undefined ? { currency } : {}) });
  }
  if (out.length === 0) {
    const pk = pkFieldsOf(object)[0] ?? object.fields()[0]?.name ?? "id";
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
      entity: target.name, target, path: restPathFor(target), pkField: pkFieldsOf(target)[0] ?? "id",
      choice: choiceEntriesFor(model, target), ...(maxLimit !== undefined ? { maxLimit } : {}),
    };
  }
  return undefined;
}

function findGroup(object: MetaRead, name: string): MetaNodeRead | undefined {
  return object.groups?.().find((g) => g.subType === GROUP_SUBTYPE_VIEWS && g.name === name);
}

function isRequired(field: MetaFieldRead): boolean {
  return field.attr(FIELD_ATTR_REQUIRED) === true || (field.validators?.().some((v) => v.subType === VALIDATOR_SUBTYPE_REQUIRED) ?? false);
}

/** Browser-safe `groupViews(model, object, name)` matching `@metaobjectsdev/metadata`. */
export function groupViews(model: MetaModelRead, object: MetaRead, name: string): readonly RuntimeGroupViewEntry[] {
  const fields = object.fields();
  const byField = new Map(fields.map((f) => [f.name, f] as const));
  const fieldEntry = (text: string, field: MetaFieldRead, view: MetaViewRead | undefined, section?: MetaNodeRead): RuntimeGroupViewEntry => ({
    text, kind: "field", field, ...(view !== undefined ? { view } : {}), ...(section !== undefined ? { section } : {}),
  });

  const written = findGroup(object, name);
  if (written !== undefined) {
    const rels = new Map((object.relationships?.() ?? []).map((r) => [r.name, r] as const));
    const transitions = new Map<string, MetaNodeRead>();
    for (const f of fields) for (const tr of f.transitions?.() ?? []) transitions.set(tr.name, tr);
    const commands = new Map<string, MetaOperationRead>();
    for (const api of model.apis?.() ?? []) {
      for (const op of api.operations()) {
        if (op.subType !== OPERATION_SUBTYPE_COMMAND) continue;
        if (commandTargetOf(model, op, api.package)?.target === object) commands.set(op.name, op);
      }
    }
    const places = new Map((model.places?.() ?? []).map((p) => [p.name, p] as const));
    const out: RuntimeGroupViewEntry[] = [];
    const visiting = new Set<string>([written.name]);

    const walk = (group: MetaNodeRead, section?: MetaNodeRead): void => {
      for (const text of strList(group.attr(GROUP_ATTR_VIEWS))) {
        const dot = text.indexOf(CHILD_REF_SEPARATOR);
        if (dot < 0) {
          const f = byField.get(text);
          if (f !== undefined) { out.push(fieldEntry(text, f, f.views()[0], section)); continue; }
          const sub = findGroup(object, text);
          if (sub !== undefined) {
            if (!visiting.has(sub.name)) { visiting.add(sub.name); walk(sub, sub); visiting.delete(sub.name); }
            continue;
          }
          const rel = rels.get(text);
          if (rel !== undefined) {
            const target = resolveObjectRef(model, rel.attr(RELATIONSHIP_ATTR_OBJECT_REF), object.package ?? model.package);
            out.push({ text, kind: "relationship", relationship: rel, ...(target ? { target } : {}), ...(section ? { section } : {}) });
            continue;
          }
          if (object.subType === OBJECT_SUBTYPE_ENTITY && BUILTIN_ACTION_SET.has(text)) {
            out.push({ text, kind: "action", actionKind: "builtin", ...(section ? { section } : {}) });
            continue;
          }
          const tr = transitions.get(text);
          if (tr !== undefined) { out.push({ text, kind: "action", action: tr, actionKind: "transition", ...(section ? { section } : {}) }); continue; }
          const cmd = commands.get(text);
          if (cmd !== undefined) { out.push({ text, kind: "action", action: cmd, actionKind: "command", ...(section ? { section } : {}) }); continue; }
          const place = places.get(text);
          if (place !== undefined) { out.push({ text, kind: "place", place, ...(section ? { section } : {}) }); continue; }
        } else {
          const head = text.slice(0, dot);
          const tail = text.slice(dot + 1);
          const f = byField.get(head);
          if (f !== undefined && !tail.includes(CHILD_REF_SEPARATOR)) {
            const v = f.views().find((x) => x.name === tail);
            if (v !== undefined) { out.push(fieldEntry(text, f, v, section)); continue; }
          }
          const rel = rels.get(head);
          if (rel !== undefined) {
            const target = resolveObjectRef(model, rel.attr(RELATIONSHIP_ATTR_OBJECT_REF), object.package ?? model.package);
            const tg = target === undefined ? undefined : findGroup(target, tail);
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
      return cols.map((col) => {
        const f = byField.get(col);
        return f !== undefined ? fieldEntry(col, f, f.views()[0]) : { text: col, kind: "unresolved" };
      });
    }
    return fields.map((f) => fieldEntry(f.name, f, f.views()[0]));
  }
  if (name === GROUP_NAME_VIEW) return fields.map((f) => fieldEntry(f.name, f, f.views()[0]));
  if (name === GROUP_NAME_CREATE || name === GROUP_NAME_UPDATE) {
    if (object.subType === OBJECT_SUBTYPE_PROJECTION || object.subType === OBJECT_SUBTYPE_REPORT) return [];
    return fields.filter((f) => isSettableInDefaultGroup(f, name, object)).map((f) => fieldEntry(f.name, f, f.views()[0]));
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
