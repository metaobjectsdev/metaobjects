// Runtime list & actions screen descriptor builder over `MetaModelRead`.
// Produces the same `ListSpec`, column metadata, and `ScreenActionSpec` shapes that
// `codegen-ts-tanstack` emits, so `EntityListView` / `EntityGrid` cannot tell the source.

import {
  ACTION_ATTR_CONFIRM, API_SUBTYPE_OPERATIONAL, BINDING_ATTR_METHOD, BINDING_ATTR_PATH, BINDING_SUBTYPE_REST,
  CHILD_REF_SEPARATOR, DEFAULT_MAX_PAGE_LIMIT, DOC_ATTR_TITLE, FIELD_ATTR_DB_COLUMN_TYPE, FIELD_ATTR_LOCAL_TIME,
  FIELD_ATTR_VALUES, FIELD_SUBTYPE_BOOLEAN, FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DATE, FIELD_SUBTYPE_DECIMAL, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_ENUM, FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_STRING, FIELD_SUBTYPE_TIME, FIELD_SUBTYPE_TIMESTAMP,
  FIELD_SUBTYPE_URI, GROUP_NAME_CREATE, GROUP_NAME_LIST, GROUP_NAME_UPDATE, GROUP_NAME_VIEW, GROUP_SUBTYPE_VIEWS,
  LAYOUT_DATA_GRID_ATTR_FILTER, LAYOUT_DATA_GRID_ATTR_FILTERABLE, LAYOUT_DATA_GRID_ATTR_PAGE_SIZE,
  LAYOUT_DATA_GRID_ATTR_TEXT_SORT_CASE, LAYOUT_SUBTYPE_DATA_GRID, OBJECT_SUBTYPE_ENTITY, OBJECT_SUBTYPE_PROJECTION,
  OPERATION_ATTR_INPUT_REF, ORIGIN_PASSTHROUGH_ATTR_FROM, ORIGIN_PASSTHROUGH_ATTR_VIA,
  ORIGIN_SUBTYPE_PASSTHROUGH, OPERATION_ATTR_MANY, OPERATION_ATTR_OUTPUT_REF, PACKAGE_SEPARATOR,
  OPERATION_ATTR_PERMISSION, OPERATION_ATTR_PUBLIC, OPERATION_ATTR_TRANSITIONS, OPERATION_SUBTYPE_COMMAND,
  PLACE_ATTR_OPENS, TEXT_SORT_CASE_INSENSITIVE, TEXT_SORT_CASE_SENSITIVE, TRANSITION_ATTR_FROM,
  TRANSITION_ATTR_PERMISSION, TRANSITION_ATTR_PUBLIC, VIEW_SUBTYPE_HIDDEN, VIEW_SUBTYPE_HOTLINK,
  effectiveJsonNameOf, opsForField, FILTER_COMPOSE_AND, FILTER_COMPOSE_OR,
} from "@metaobjectsdev/metadata/constants";
import { resolveRuntimeGridDefaultSort } from "../grid-from-metadata.js";
import type { MetaFieldRead, MetaModelRead, MetaNodeRead, MetaOperationRead, MetaRead } from "../meta-read.js";
import type { UiColumnFilterKind, UiColumnFilterSpec } from "../ui-catalog.js";
import type { ActionOpensSpec, ScreenActionSpec } from "./actions.js";
import {
  commandTargetOf, crudPermissionFor, entryCurrency, entryLabel, entryViewKind, groupViews,
  isCredentialField, isFilterableField, isSortableField, isTextSortField, lifecycleTransitionsOf, lineageOf,
  pkFieldsOf, projectionBaseOf, referenceTargetFor, resolveObjectRef, strList, wireFieldName, wordNamesOf,
  type RuntimeGroupViewEntry,
} from "./group-views.js";
import type { ReferenceTargetSpec } from "./references.js";
import {
  canonicalOpensTarget, derivedPlaceNameFor, isDrawnObject, objectAddressOf, objectVerbsOf, resolveWrittenPlace,
  transitionDeclaringPackageOf, writtenPlaceNameFor,
} from "./surface-rules.js";

const PATH_KEY_RE = /:[A-Za-z_]\w*/;
const NUMERIC_FILTER_SUBTYPES = new Set<string>([
  FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT, FIELD_SUBTYPE_DECIMAL, FIELD_SUBTYPE_CURRENCY,
]);

export interface ListColumnLinkDescriptor { readonly place: string; readonly key?: string | readonly string[] | undefined }
export interface ListColumnDescriptor {
  readonly id: string; readonly accessorKey: string; readonly header: string; readonly view: string; readonly sortable: boolean;
  readonly currency?: string | undefined; readonly locale?: string | undefined; readonly reference?: ReferenceTargetSpec | undefined;
  readonly link?: ListColumnLinkDescriptor | undefined; readonly filter?: UiColumnFilterSpec | undefined;
}
export interface RuntimeActionDescriptor<Form = unknown> extends ScreenActionSpec<Form> { readonly inputObject?: string | undefined }
export interface BuildListDescriptorOptions { readonly maxLimit?: number | undefined; readonly guarded?: boolean | undefined }
export interface ListScreenDescriptor<Form = unknown> {
  readonly object: string; readonly path: string; readonly keyFields: readonly string[]; readonly pageSize: number;
  readonly maxLimit?: number | undefined; readonly filterable: boolean;
  readonly presetFilter?: Readonly<Record<string, unknown>> | undefined;
  readonly defaultSort?: { readonly field: string; readonly order: "asc" | "desc" } | undefined;
  readonly textSort?: { readonly case: "insensitive" | "sensitive"; readonly fields: readonly string[] } | undefined;
  readonly actions: readonly RuntimeActionDescriptor<Form>[];
  readonly create?: { readonly place: string; readonly permission?: string | undefined } | undefined;
  readonly view?: { readonly place: string; readonly permission?: string | undefined } | undefined;
  readonly groupActions?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly guarded?: boolean | undefined;
  /** JSON name -> field name, where they differ: what a column's or a filter's word keys are built from. */
  readonly wordNames?: Readonly<Record<string, string>> | undefined;
  readonly groups: Readonly<Record<string, readonly ListColumnDescriptor[]>>;
}

function titleAttr(node: MetaNodeRead): { readonly title?: string } {
  const t = node.attr(DOC_ATTR_TITLE);
  return typeof t === "string" && t.length > 0 ? { title: t } : {};
}

function isSearchField(field: MetaFieldRead): boolean {
  if (field.isArray) return false;
  if (field.subType === FIELD_SUBTYPE_STRING) {
    const col = field.attr(FIELD_ATTR_DB_COLUMN_TYPE);
    return col !== "uuid" && col !== "jsonb";
  }
  return field.subType === FIELD_SUBTYPE_URI;
}

function columnFilterFor(field: MetaFieldRead, currency?: { readonly currency: string; readonly locale: string }): UiColumnFilterSpec {
  const ops = opsForField(field);
  const wire = effectiveJsonNameOf(field);
  if (field.subType === FIELD_SUBTYPE_ENUM) {
    return { field: wire, kind: "choice", ops, options: strList(field.attr(FIELD_ATTR_VALUES)).map((v) => ({ value: v, label: v })) };
  }
  if (field.subType === FIELD_SUBTYPE_CURRENCY && currency !== undefined) {
    return { field: wire, kind: "currency", ops, currency: currency.currency, locale: currency.locale };
  }
  let kind: UiColumnFilterKind = NUMERIC_FILTER_SUBTYPES.has(field.subType) ? "number" : "text";
  if (field.subType === FIELD_SUBTYPE_DATE) kind = "date";
  else if (field.subType === FIELD_SUBTYPE_TIME) kind = "time";
  else if (field.subType === FIELD_SUBTYPE_TIMESTAMP) kind = field.attr(FIELD_ATTR_LOCAL_TIME) === true ? "datetime" : "instant";
  else if (field.subType === FIELD_SUBTYPE_BOOLEAN) kind = "boolean";
  return { field: wire, kind, ops };
}

function memberOf(ref: string): string {
  return ref.slice(ref.lastIndexOf(CHILD_REF_SEPARATOR) + 1);
}

function carriesKeyOf(model: MetaModelRead, object: MetaRead, field: MetaFieldRead, target: MetaRead): boolean {
  const pk = pkFieldsOf(target);
  if (pk.length !== 1) return false;
  const targets = lineageOf(model, target);
  let owner = object;
  let current: MetaFieldRead | undefined = field;
  const seen = new Set<MetaFieldRead>();
  while (current !== undefined && !seen.has(current)) {
    seen.add(current);
    const pkg = owner.package ?? model.package;
    const namesTargetKey = (ref: unknown): boolean => {
      const named = resolveObjectRef(model, ref, pkg);
      return named !== undefined && targets.includes(named) && memberOf(ref as string) === pk[0];
    };
    if (referenceTargetFor(model, owner, current)?.target === target) return true;
    if (current.origins?.().some((o) => o.subType === ORIGIN_SUBTYPE_PASSTHROUGH && namesTargetKey(o.attr(ORIGIN_PASSTHROUGH_ATTR_FROM)))) return true;
    const ext: string | undefined = current.extends;
    if (ext === undefined || !ext.includes(CHILD_REF_SEPARATOR)) return false;
    if (namesTargetKey(ext)) return true;
    const next = resolveObjectRef(model, ext, pkg);
    if (next === undefined) return false;
    owner = next;
    current = next.fields().find((f) => f.name === memberOf(ext));
  }
  return false;
}

function keyCarriersIn(model: MetaModelRead, src: MetaRead, target: MetaRead): string[] | undefined {
  if (src === target) return pkFieldsOf(src).map((k) => wireFieldName(src, k));
  const carriers = src.fields().filter((f) => carriesKeyOf(model, src, f, target));
  return carriers.length === 1 ? [effectiveJsonNameOf(carriers[0]!)] : undefined;
}

function resolvePlaceOpens(
  model: MetaModelRead, owner: MetaRead, raw: unknown, row: MetaRead | undefined,
  answer?: MetaRead | undefined, fromPkg?: string,
): ActionOpensSpec | undefined {
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  const { place, needsKey, target } = canonicalOpensTarget(model, owner, raw, false, fromPkg);
  if (!needsKey) return { place };
  if (target === undefined) {
    const rk = row !== undefined ? pkFieldsOf(row).map((k) => wireFieldName(row, k)) : [];
    return rk.length > 0 ? { place, from: "row", key: rk } : { place };
  }
  for (const [from, src] of [["result", answer], ["row", row]] as const) {
    const key = src !== undefined ? keyCarriersIn(model, src, target) : undefined;
    if (key !== undefined && key.length > 0) return { place, from, key };
  }
  return { place };
}

function derivedHotlinkTarget(model: MetaModelRead, object: MetaRead, field: MetaFieldRead, referenced: MetaRead | undefined): MetaRead | undefined {
  if (pkFieldsOf(object).includes(field.name)) return isDrawnObject(object) ? object : undefined;
  if (referenced !== undefined) return referenced;
  for (const origin of field.origins?.() ?? []) {
    if (origin.subType !== ORIGIN_SUBTYPE_PASSTHROUGH) continue;
    const target = resolveObjectRef(model, origin.attr(ORIGIN_PASSTHROUGH_ATTR_FROM), object.package ?? model.package);
    if (target === undefined || !isDrawnObject(target)) continue;
    if (origin.attr(ORIGIN_PASSTHROUGH_ATTR_VIA) !== undefined) return target;
    const base = object.subType === OBJECT_SUBTYPE_PROJECTION ? projectionBaseOf(model, object) : undefined;
    if (target !== object && target !== base) return target;
  }
  return undefined;
}

function columnLinkFor(
  model: MetaModelRead, object: MetaRead, entry: RuntimeGroupViewEntry, referenced: MetaRead | undefined,
): ListColumnLinkDescriptor | undefined {
  const { field, view } = entry;
  if (field === undefined || view?.subType !== VIEW_SUBTYPE_HOTLINK) return undefined;
  const raw = view.attr(PLACE_ATTR_OPENS);
  let opens: ReturnType<typeof canonicalOpensTarget>;
  if (typeof raw === "string" && raw.length > 0) opens = canonicalOpensTarget(model, object, raw, true);
  else {
    const target = derivedHotlinkTarget(model, object, field, referenced);
    const place = target !== undefined ? derivedPlaceNameFor(model, target, GROUP_NAME_VIEW) : undefined;
    if (target === undefined || place === undefined) return undefined;
    opens = { place, needsKey: true, target };
  }
  const { place, needsKey, target } = opens;
  if (!needsKey) return { place };
  if (target === undefined || (target !== object && carriesKeyOf(model, object, field, target))) return { place, key: effectiveJsonNameOf(field) };
  const key = keyCarriersIn(model, object, target);
  if (key === undefined || key.length === 0) return undefined;
  return { place, key: key.length === 1 ? key[0]! : key };
}

function keysFieldOf(input: MetaRead, entity: MetaRead): MetaFieldRead | undefined {
  const pk = pkFieldsOf(entity);
  const pkField = pk.length === 1 ? entity.fields().find((f) => f.name === pk[0]) : undefined;
  if (pkField === undefined) return undefined;
  const lc = entity.name.charAt(0).toLowerCase() + entity.name.slice(1);
  const names = new Set(["ids", `${pkField.name}s`, `${lc}${pkField.name.charAt(0).toUpperCase()}${pkField.name.slice(1)}s`]);
  return input.fields().find((f) => f.isArray && (
    f.extends?.endsWith(`${CHILD_REF_SEPARATOR}${pkField.name}`) || (f.subType === pkField.subType && names.has(f.name))
  ));
}

function moneyOf(answer: MetaRead): Record<string, { readonly currency: string; readonly locale: string }> | undefined {
  const entries = answer.fields().flatMap((f) => { const m = entryCurrency(f, f.views()[0]); return m ? [[effectiveJsonNameOf(f), m] as const] : []; });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function resolvePerm(model: MetaModelRead, object: MetaRead, node: MetaNodeRead, pubAttr: string, permAttr: string, name: string): string | undefined {
  if (node.attr(pubAttr) === true) return undefined;
  const custom = node.attr(permAttr);
  return typeof custom === "string" ? custom : crudPermissionFor(model, object, name);
}

/** Build every action offered on `object` (edit, lifecycle transitions, operational commands, delete). */
export function buildActionsDescriptor(model: MetaModelRead, object: MetaRead): readonly RuntimeActionDescriptor[] {
  if (object.subType !== OBJECT_SUBTYPE_ENTITY || object.isAbstract || (object.sources?.().length ?? 0) === 0) return [];
  const basePath = objectAddressOf(model, object);
  const verbs = objectVerbsOf(model, object);
  const canUpdate = verbs.has("update");
  const canDelete = verbs.has("delete");
  const lineage = lineageOf(model, object);
  const actions: RuntimeActionDescriptor[] = [];
  const updatePlace = derivedPlaceNameFor(model, object, GROUP_NAME_UPDATE);
  if (canUpdate && updatePlace !== undefined) {
    actions.push({ name: "update", word: `${object.name}.update`, title: "Edit", on: "row", place: updatePlace, permission: crudPermissionFor(model, object, "update") });
  }
  const transitionMap = new Map<string, { modelField: string; field: string; from: string[]; node: MetaNodeRead }>();
  for (const field of object.fields()) {
    for (const tr of lifecycleTransitionsOf(model, object, field, lineage)) {
      transitionMap.set(tr.name, { modelField: field.name, field: effectiveJsonNameOf(field), from: strList(tr.attr(TRANSITION_ATTR_FROM)), node: tr });
    }
  }
  const claimed = new Set<string>();
  const seenCmd = new Set<string>();
  const ops: { apiPkg?: string | undefined; op: MetaOperationRead; keyField?: string | undefined }[] = [];
  for (const api of model.apis?.() ?? []) {
    if (api.subType !== API_SUBTYPE_OPERATIONAL) continue;
    for (const op of api.operations()) {
      if (op.subType !== OPERATION_SUBTYPE_COMMAND) continue;
      const hit = commandTargetOf(model, op, api.package);
      const dedupeKey = `${api.package ?? model.package ?? ""}\0${op.name}`;
      if (hit === undefined || !lineage.includes(hit.target) || seenCmd.has(dedupeKey)) continue;
      seenCmd.add(dedupeKey);
      for (const t of strList(op.attr(OPERATION_ATTR_TRANSITIONS))) claimed.add(t);
      if (hit.target === object) ops.push({ apiPkg: api.package, op, keyField: hit.keyField });
    }
  }
  for (const [name, { modelField, field, from, node }] of transitionMap) {
    if (!canUpdate || claimed.has(name)) continue;
    const perm = resolvePerm(model, object, node, TRANSITION_ATTR_PUBLIC, TRANSITION_ATTR_PERMISSION, name);
    const declPkg = transitionDeclaringPackageOf(model, object, modelField, node, lineage);
    const opens = resolvePlaceOpens(model, object, node.attr(PLACE_ATTR_OPENS), object, object, declPkg);
    actions.push({
      name, word: `${object.name}.${name}`, ...titleAttr(node), on: "row", method: "POST", path: `${basePath}/:key/${name}`,
      ...(perm !== undefined ? { permission: perm } : {}), ...(node.attr(ACTION_ATTR_CONFIRM) === true ? { confirm: true } : {}),
      when: { field, in: from }, ...(opens !== undefined ? { opens } : {}),
    });
  }
  for (const { apiPkg, op, keyField } of ops) {
    const pkg = op.package ?? apiPkg ?? model.package ?? "";
    const input = resolveObjectRef(model, op.attr(OPERATION_ATTR_INPUT_REF), pkg);
    const output = resolveObjectRef(model, op.attr(OPERATION_ATTR_OUTPUT_REF), pkg);
    const isKeyed = keyField !== undefined;
    const keysField = !isKeyed && input !== undefined ? keysFieldOf(input, object)?.name : undefined;
    const asked = (input?.fields() ?? []).filter((f) => f.name !== keyField && f.name !== keysField);
    const rest = op.bindings().find((b) => b.subType === BINDING_SUBTYPE_REST);
    const method = typeof rest?.attr(BINDING_ATTR_METHOD) === "string" ? (rest.attr(BINDING_ATTR_METHOD) as string) : "POST";
    const rawPath = typeof rest?.attr(BINDING_ATTR_PATH) === "string"
      ? (rest.attr(BINDING_ATTR_PATH) as string).replace(/\{([^}]*)\}/g, ":$1") : `${basePath}${isKeyed ? "/:key" : ""}/${op.name}`;
    const perm = resolvePerm(model, object, op, OPERATION_ATTR_PUBLIC, OPERATION_ATTR_PERMISSION, op.name);
    const trs = strList(op.attr(OPERATION_ATTR_TRANSITIONS)).map((t) => transitionMap.get(t)).filter((x) => x !== undefined);
    const trFields = new Set(trs.map((t) => t.field));
    const trFrom = [...new Set(trs.flatMap((t) => t.from))];
    const opens = resolvePlaceOpens(
      model, object, op.attr(PLACE_ATTR_OPENS), isKeyed ? object : undefined,
      op.attr(OPERATION_ATTR_MANY) === true ? undefined : output, pkg,
    );
    const showResult = output !== undefined && output !== object && opens === undefined;
    const money = showResult ? moneyOf(output) : undefined;
    const keyFieldWire = keyField !== undefined && input !== undefined ? wireFieldName(input, keyField) : keyField;
    const keysFieldWire = keysField !== undefined && input !== undefined ? wireFieldName(input, keysField) : keysField;
    actions.push({
      name: op.name, word: `${object.name}.${op.name}`, ...titleAttr(op),
      on: isKeyed ? "row" : keysField !== undefined ? "selection" : "list",
      method, path: isKeyed ? rawPath.replace(PATH_KEY_RE, ":key") : rawPath,
      ...(isKeyed ? { keyField: keyFieldWire } : {}), ...(keysFieldWire !== undefined ? { keysField: keysFieldWire } : {}),
      ...(perm !== undefined ? { permission: perm } : {}), ...(op.attr(ACTION_ATTR_CONFIRM) === true ? { confirm: true } : {}),
      ...(trFields.size === 1 && trFrom.length > 0 ? { when: { field: [...trFields][0]!, in: trFrom } } : {}),
      ...(asked.length > 0 && input !== undefined ? { inputObject: input.name } : {}),
      ...(opens !== undefined ? { opens } : {}), ...(showResult ? { showResult: true } : {}), ...(money !== undefined ? { money } : {}),
    });
  }
  if (canDelete) {
    actions.push({ name: "delete", word: `${object.name}.delete`, on: "row", method: "DELETE", path: `${basePath}/:key`, confirm: true, danger: true, permission: crudPermissionFor(model, object, "delete") });
  }
  return actions;
}

function isFilterObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A declared `@filter` preset keyed by JSON name, at every depth of its `and` / `or` composition. */
function wireFilter(object: MetaRead, filter: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(filter).map(([key, clause]) =>
    (key === FILTER_COMPOSE_AND || key === FILTER_COMPOSE_OR) && Array.isArray(clause)
      ? [key, clause.map((branch) => (isFilterObject(branch) ? wireFilter(object, branch) : branch))]
      : [wireFieldName(object, key), clause]));
}

/** Build the runtime list descriptor for `objectOrName`, matching generated `<Entity>.columns.ts`. */
export function buildListDescriptor(
  model: MetaModelRead, objectOrName: string | MetaRead, opts: BuildListDescriptorOptions = {},
): ListScreenDescriptor {
  const object = typeof objectOrName !== "string" ? objectOrName
    : objectOrName.includes(PACKAGE_SEPARATOR) ? resolveObjectRef(model, objectOrName, model.package)
    : model.object(objectOrName);
  if (object === undefined) throw new Error(`Model declares no object "${String(objectOrName)}".`);
  const maxLimit = opts.maxLimit ?? DEFAULT_MAX_PAGE_LIMIT;
  const layout = object.layouts().find((l) => l.subType === LAYOUT_SUBTYPE_DATA_GRID);
  const layoutFilterable = layout === undefined
    ? object.fields().some(isFilterableField) : layout.attr(LAYOUT_DATA_GRID_ATTR_FILTERABLE) === true;
  const extraGroups = (object.groups?.() ?? [])
    .filter((g) => g.subType === GROUP_SUBTYPE_VIEWS && g.name !== GROUP_NAME_LIST && g.name !== GROUP_NAME_CREATE && g.name !== GROUP_NAME_UPDATE)
    .map((g) => g.name);
  const actions = [...buildActionsDescriptor(model, object)];
  const groupActions: Record<string, readonly string[]> = {};
  const groups: Record<string, readonly ListColumnDescriptor[]> = {};

  for (const groupName of new Set([GROUP_NAME_LIST, ...extraGroups])) {
    const cols: ListColumnDescriptor[] = [];
    const seenFilter = new Set<string>();
    const namedActions: string[] = [];
    let namesAnyAction = false;
    for (const entry of groupViews(model, object, groupName)) {
      if (entry.kind === "action") {
        namesAnyAction = true;
        if (entry.actionKind !== "transition" || actions.some((a) => a.name === entry.text)) namedActions.push(entry.text);
        continue;
      }
      if (entry.kind === "unresolved") {
        const place = entry.text.includes(CHILD_REF_SEPARATOR)
          ? undefined : resolveWrittenPlace(model, entry.text, object.package ?? model.package);
        if (place !== undefined) {
          namesAnyAction = true; namedActions.push(entry.text);
          if (!actions.some((a) => a.name === entry.text)) {
            actions.push({ name: entry.text, word: entry.text, ...titleAttr(place), on: "list", place: writtenPlaceNameFor(model, place) });
          }
        }
        continue;
      }
      if (entry.kind !== "field" || entry.field === undefined || isCredentialField(entry.field)) continue;
      const field = entry.field;
      const view = entryViewKind(field, entry.view);
      if (view === VIEW_SUBTYPE_HIDDEN) continue;
      const ref = referenceTargetFor(model, object, field, opts.maxLimit);
      const currency = entryCurrency(field, entry.view);
      const link = columnLinkFor(model, object, entry, ref?.target);
      const refTitle = ref?.target.attr(DOC_ATTR_TITLE);
      const header = entryLabel(field, entry.view, ref !== undefined
        ? { entity: ref.entity, title: typeof refTitle === "string" && refTitle.length > 0 ? refTitle : undefined } : undefined);
      const filter = layoutFilterable && isFilterableField(field) && !seenFilter.has(field.name)
        ? (seenFilter.add(field.name), columnFilterFor(field, currency)) : undefined;
      cols.push({
        id: entry.text, accessorKey: effectiveJsonNameOf(field), header, view, sortable: isSortableField(field),
        ...(currency !== undefined ? { currency: currency.currency, locale: currency.locale } : {}),
        ...(ref !== undefined ? { reference: { entity: ref.entity, path: ref.path, pkField: ref.pkField, choice: ref.choice, ...(ref.maxLimit !== undefined ? { maxLimit: ref.maxLimit } : {}) } } : {}),
        ...(link !== undefined ? { link } : {}), ...(filter !== undefined ? { filter } : {}),
      });
    }
    groups[groupName] = cols;
    if (namesAnyAction) groupActions[groupName] = namedActions;
  }

  const rawPage = layout?.attr(LAYOUT_DATA_GRID_ATTR_PAGE_SIZE);
  const defaultSort = resolveRuntimeGridDefaultSort(object, layout);
  const rawCase = layout?.attr(LAYOUT_DATA_GRID_ATTR_TEXT_SORT_CASE);
  const textSort = rawCase === TEXT_SORT_CASE_INSENSITIVE || rawCase === TEXT_SORT_CASE_SENSITIVE
    ? { case: rawCase as "insensitive" | "sensitive", fields: object.fields().filter((f) => isSortableField(f) && isTextSortField(f)).map((f) => effectiveJsonNameOf(f)) } : undefined;
  const rawPreset = layout?.attr(LAYOUT_DATA_GRID_ATTR_FILTER);
  const presetFilter = isFilterObject(rawPreset) ? wireFilter(object, rawPreset) : undefined;
  const verbs = objectVerbsOf(model, object);
  const createPlace = derivedPlaceNameFor(model, object, GROUP_NAME_CREATE);
  const viewPlace = derivedPlaceNameFor(model, object, GROUP_NAME_VIEW);

  return {
    object: object.name, path: objectAddressOf(model, object), keyFields: pkFieldsOf(object).map((k) => wireFieldName(object, k)),
    pageSize: Math.min(typeof rawPage === "number" ? rawPage : 25, maxLimit),
    ...(opts.maxLimit !== undefined ? { maxLimit: opts.maxLimit } : {}),
    filterable: layoutFilterable && object.fields().some((f) => isFilterableField(f) && isSearchField(f)),
    ...(presetFilter !== undefined ? { presetFilter } : {}),
    ...(defaultSort !== undefined ? { defaultSort } : {}),
    ...(textSort !== undefined ? { textSort } : {}),
    actions,
    ...(verbs.has("create") && createPlace !== undefined ? { create: { place: createPlace, permission: crudPermissionFor(model, object, "create") } } : {}),
    ...(verbs.has("get") && viewPlace !== undefined ? { view: { place: viewPlace, permission: crudPermissionFor(model, object, "get") } } : {}),
    ...(Object.keys(groupActions).length > 0 ? { groupActions } : {}),
    ...(opts.guarded === true ? { guarded: true } : {}),
    ...wordNamesOf(object),
    groups,
  };
}
