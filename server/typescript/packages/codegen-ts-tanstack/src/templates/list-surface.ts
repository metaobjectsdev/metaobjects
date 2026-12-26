// What a generated list offers beyond its rows, read from the model: the operations it can run,
// the places it opens, and the key each link carries. Nothing here is declared for the list alone;
// it is all derived from the API's operations, the groups and the references.

import {
  ACTION_ATTR_CONFIRM,
  API_GUARD_REQUIRED,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP,
  GROUP_NAME_CREATE,
  GROUP_NAME_UPDATE,
  GROUP_NAME_VIEW,
  IDENTITY_REFERENCE_ATTR_REFERENCES,
  ORIGIN_PASSTHROUGH_ATTR_FROM,
  ORIGIN_SUBTYPE_PASSTHROUGH,
  TYPE_API,
  TYPE_OPERATION,
  TYPE_ORIGIN,
  VIEW_SUBTYPE_HOTLINK,
  actionPlaceTarget,
  apiGuardOf,
  crudPermission,
  derivedPlaceName,
  groupViews,
  hotlinkPlaceTarget,
  isMetaObject,
  refTarget,
  resolveGroupPlaceEntry,
  groupPlaceName,
  type GroupViewEntry,
  type MetaData,
  type MetaField,
  type MetaObject,
  type MetaRoot,
  type PlaceTarget,
} from "@metaobjectsdev/metadata";
import {
  arr,
  crossEntitySpecifier,
  effectivePackage,
  flatKeyOfPath,
  flatSurfaceFields,
  json,
  props,
  serviceModelOf,
  str,
  type Props,
  type RenderContext,
  type ServiceEntity,
  type ServiceOperation,
  type TsWriter,
} from "@metaobjectsdev/codegen-ts/engine";
import type { FilterAllowlistRule } from "@metaobjectsdev/codegen-ts/templates/filter-allowlist";

type ColumnFilterKind = "text" | "number" | "currency" | "date" | "datetime" | "instant" | "time" | "boolean" | "choice";

/** What a column's filter offers, as the grid reads it (`UiColumnFilterSpec`). */
export interface ColumnFilter {
  field: string;
  kind: ColumnFilterKind;
  ops: readonly string[];
  options?: { value: string; label: string }[];
  currency?: string;
  locale?: string;
}

/** Where a column's link goes; no `key` for a place that takes none. */
export interface ColumnLink {
  place: string;
  key?: string | string[];
}

const NUMBER_FILTER = "number";

/** The filter of one column: the operators the server's allowlist answers for its field. */
export function columnFilterOf(
  field: MetaField,
  rule: FilterAllowlistRule,
  currency: { currency: string; locale: string } | undefined,
): ColumnFilter {
  const base = { field: field.name, ops: rule.ops };
  if (field.subType === FIELD_SUBTYPE_ENUM && rule.enumValues !== undefined) {
    return { ...base, kind: "choice", options: rule.enumValues.map((v) => ({ value: v, label: v })) };
  }
  if (field.subType === FIELD_SUBTYPE_CURRENCY && currency !== undefined) {
    return { ...base, kind: "currency", ...currency };
  }
  if (field.subType === FIELD_SUBTYPE_DATE) return { ...base, kind: "date" };
  if (field.subType === FIELD_SUBTYPE_TIME) return { ...base, kind: "time" };
  if (field.subType === FIELD_SUBTYPE_TIMESTAMP) return { ...base, kind: rule.instant === true ? "instant" : "datetime" };
  if (rule.subType === "boolean") return { ...base, kind: "boolean" };
  return { ...base, kind: rule.subType === NUMBER_FILTER ? "number" : "text" };
}

function keyFieldsOf(obj: MetaObject): string[] {
  return (obj.primaryIdentity()?.fields ?? []).map((f) => flatKeyOfPath(obj, f));
}

/** `field` and every field it extends, nearest first. */
function lineageOf(field: MetaField): MetaData[] {
  const out: MetaData[] = [];
  for (let f: MetaData | undefined = field; f !== undefined; f = f.superResolved) out.push(f);
  return out;
}

/** True when a row's `field` holds the key of one `target`. */
function carriesKeyOf(obj: MetaObject, field: MetaField, target: MetaObject): boolean {
  const pk = target.primaryIdentity()?.fields ?? [];
  if (pk.length !== 1) return false;
  const isTargetKey = (f: MetaData | undefined): boolean =>
    f !== undefined && f.name === pk[0] && (f.parent === target || target.fields().some((own) => own === f));

  const lineage = lineageOf(field);
  // It extends the target's key.
  if (lineage.some((f) => f !== field && isTargetKey(f))) return true;
  // It reads the target's key through a relationship.
  for (const origin of field.children()) {
    if (origin.type !== TYPE_ORIGIN || origin.subType !== ORIGIN_SUBTYPE_PASSTHROUGH) continue;
    if (isTargetKey(refTarget(origin, ORIGIN_PASSTHROUGH_ATTR_FROM))) return true;
  }
  // It, or the entity field a projection borrows it from, is a reference to the target.
  return lineage.some((f) => {
    const owner = f === field ? obj : f.parent;
    if (owner === undefined || !isMetaObject(owner)) return false;
    return owner.referenceIdentities().some((ref) =>
      ref.fields.length === 1
      && flatKeyOfPath(owner, ref.fields[0]!) === f.name
      && refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES) === target);
  });
}

function takesKey(target: PlaceTarget): boolean {
  return target.screenKind === undefined || target.screenKind === GROUP_NAME_VIEW || target.screenKind === GROUP_NAME_UPDATE;
}

/**
 * Which fields of a row of `obj` are the key of `target`'s object: its own key, or the one field
 * that refers to it. Undefined when no field, or more than one, could be meant.
 */
function keyCarriersIn(obj: MetaObject, target: MetaObject): string[] | undefined {
  if (obj === target) return keyFieldsOf(obj);
  const carriers = flatSurfaceFields(obj).filter((f) => carriesKeyOf(obj, f, target));
  return carriers.length === 1 ? [carriers[0]!.name] : undefined;
}

/** Where a column's hotlink goes; undefined when the field's value is itself the address. */
export function columnLinkOf(entity: MetaObject, entry: GroupViewEntry, root: MetaRoot): ColumnLink | undefined {
  const { field, view } = entry;
  if (field === undefined || view === undefined || view.subType !== VIEW_SUBTYPE_HOTLINK) return undefined;
  const target = hotlinkPlaceTarget(root, entity, field, view);
  if (target === undefined) return undefined;
  if (!takesKey(target)) return { place: target.place };
  // A page written by hand has no object to match against: the link carries what it shows.
  const object = target.object;
  if (object === undefined || !isMetaObject(object)) return { place: target.place, key: field.name };
  if (object !== entity && carriesKeyOf(entity, field, object)) return { place: target.place, key: field.name };
  const key = keyCarriersIn(entity, object);
  if (key === undefined || key.length === 0) {
    throw new Error(
      `link "${entry.text}" in a list of ${entity.name} opens ${target.place}, but the rows of ${entity.name} do not have ` +
        `exactly one field that says which ${object.name}. Give ${entity.name} one field that refers to ${object.name}, ` +
        `or put the link on that field.`,
    );
  }
  return { place: target.place, key: key.length === 1 ? key[0]! : key };
}

interface ListOpens {
  place: string;
  from?: "result" | "row";
  key?: string[];
}

interface ListAction {
  name: string;
  word: string;
  title?: string;
  on: "row" | "list" | "selection";
  method?: string;
  path?: string;
  keyField?: string;
  keysField?: string;
  permission?: string;
  confirm?: true;
  danger?: true;
  when?: { field: string; in: string[] };
  /** The input whose generated form asks for what the command needs. */
  form?: MetaObject;
  place?: string;
  opens?: ListOpens;
  showResult?: true;
}

/** Everything a list of one object offers, and what the model asks for that it cannot. */
export interface ListSurface {
  keyFields: string[];
  actions: ListAction[];
  create?: { place: string; permission?: string };
  view?: { place: string; permission?: string };
  groupActions: Record<string, string[]>;
  warnings: string[];
}

/** Whether this run generates the form of a command's input beside the list. */
export type HasInputForm = (input: MetaObject) => boolean;

function titleOf(node: MetaData): { title?: string } {
  const title = node.attr("title");
  return typeof title === "string" && title !== "" ? { title } : {};
}

const PATH_KEY = /:[A-Za-z_]\w*/;

/** The input field that takes the keys of the selected rows: `ids`, `<key>s` or `<entity><Key>s`. */
function keysFieldOf(input: MetaObject, entity: MetaObject): MetaField | undefined {
  const key = entity.fields().find((f) => f.name === entity.primaryIdentity()?.fields[0]);
  if (key === undefined || entity.primaryIdentity()?.fields.length !== 1) return undefined;
  const lcEntity = entity.name.charAt(0).toLowerCase() + entity.name.slice(1);
  const names = new Set(["ids", `${key.name}s`, `${lcEntity}${key.name.charAt(0).toUpperCase()}${key.name.slice(1)}s`]);
  return input.fields().find((f) => f.resolvedIsArray() && f.subType === key.subType && names.has(f.name));
}

function operationNodes(root: MetaRoot): Map<string, MetaData> {
  const out = new Map<string, MetaData>();
  for (const api of root.childrenOfType(TYPE_API)) {
    for (const op of api.childrenOfType(TYPE_OPERATION)) {
      const key = `${effectivePackage(api)}\0${op.name}`;
      if (!out.has(key)) out.set(key, op);
    }
  }
  return out;
}

function opensOf(op: ServiceOperation, entity: MetaObject, node: MetaData, root: MetaRoot): ListOpens | undefined {
  const target = actionPlaceTarget(root, node);
  if (target === undefined) return undefined;
  if (!takesKey(target)) return { place: target.place };
  const row = op.keyed ? entity : undefined;
  const object = target.object;
  if (object === undefined || !isMetaObject(object)) {
    return row === undefined ? { place: target.place } : { place: target.place, from: "row", key: keyFieldsOf(row) };
  }
  const answer = op.many ? undefined : op.output;
  for (const [from, source] of [["result", answer], ["row", row]] as const) {
    const key = source === undefined ? undefined : keyCarriersIn(source, object);
    if (key !== undefined && key.length > 0) return { place: target.place, from, key };
  }
  throw new Error(
    `command ${op.name} opens ${target.place}, but neither its answer nor the ${entity.name} it acts on has exactly one ` +
      `field that says which ${object.name}. Let it answer ${object.name}, or open a place that needs no key.`,
  );
}

function commandAction(
  op: ServiceOperation,
  node: MetaData,
  entity: MetaObject,
  root: MetaRoot,
  hasInputForm: HasInputForm,
  warnings: string[],
): ListAction | undefined {
  const keys = !op.keyed && op.input !== undefined ? keysFieldOf(op.input, entity) : undefined;
  const asked = (op.input?.fields() ?? []).filter((f) => f.name !== op.inputKeyField && f !== keys);
  if (op.keyed && op.inputKeyField !== undefined && op.input?.fields().find((f) => f.name === op.inputKeyField)?.resolvedIsArray() === true) {
    warnings.push(
      `command ${op.name} takes a list of ${entity.name} keys in "${op.inputKeyField}", but that field extends the key, so the API ` +
        `routes it as a command on one ${entity.name} and no list offers it. Declare the field without \`extends\` and name ` +
        `${entity.name} in the operation's @objectRef.`,
    );
    return undefined;
  }
  if (asked.length > 0 && !hasInputForm(op.input!)) {
    warnings.push(
      `no list offers command ${op.name}: it asks for ${op.input!.name}, and this run generates no form for it. ` +
        `Add formFile() to the generators, writing to the same target.`,
    );
    return undefined;
  }
  const fields = new Set(op.transitions.map((t) => t.field));
  const from = [...new Set(op.transitions.flatMap((t) => [...t.from]))];
  const opens = opensOf(op, entity, node, root);
  return {
    name: op.name,
    word: `${entity.name}.${op.name}`,
    ...titleOf(node),
    on: op.keyed ? "row" : keys !== undefined ? "selection" : "list",
    method: op.method,
    path: op.keyed ? op.path.replace(PATH_KEY, ":key") : op.path,
    ...(op.keyed && op.inputKeyField !== undefined ? { keyField: op.inputKeyField } : {}),
    ...(keys !== undefined ? { keysField: keys.name } : {}),
    ...(op.permission !== undefined ? { permission: op.permission } : {}),
    ...(node.attr(ACTION_ATTR_CONFIRM) === true ? { confirm: true as const } : {}),
    ...(fields.size === 1 && from.length > 0 ? { when: { field: [...fields][0]!, in: from } } : {}),
    ...(asked.length > 0 ? { form: op.input! } : {}),
    ...(opens !== undefined ? { opens } : {}),
    ...(op.output !== undefined && op.output !== entity && opens === undefined ? { showResult: true as const } : {}),
  };
}

/** What the lists of `entity` offer, over `groups` (every group a list can draw). */
export function listSurfaceOf(
  entity: MetaObject,
  root: MetaRoot,
  groups: readonly string[],
  hasInputForm: HasInputForm,
): ListSurface {
  const packages = serviceModelOf(root);
  const service: ServiceEntity | undefined = packages.flatMap((p) => [...p.entities]).find((e) => e.obj === entity);
  const verbs = new Set(service?.verbs ?? []);
  const guarded = apiGuardOf(root) === API_GUARD_REQUIRED;
  const permissionOf = (verb: "get" | "create" | "update" | "delete"): { permission?: string } =>
    guarded ? { permission: crudPermission(entity, verb) } : {};
  const placeOf = (group: string): string | undefined => derivedPlaceName(root, entity, group);

  const surface: ListSurface = { keyFields: keyFieldsOf(entity), actions: [], groupActions: {}, warnings: [] };
  const createPlace = placeOf(GROUP_NAME_CREATE);
  const viewPlace = placeOf(GROUP_NAME_VIEW);
  const updatePlace = placeOf(GROUP_NAME_UPDATE);
  if (createPlace !== undefined && verbs.has("create")) surface.create = { place: createPlace, ...permissionOf("create") };
  if (viewPlace !== undefined && verbs.has("get")) surface.view = { place: viewPlace, ...permissionOf("get") };

  if (updatePlace !== undefined && verbs.has("update")) {
    surface.actions.push({ name: "update", word: `${entity.name}.update`, on: "row", place: updatePlace, ...permissionOf("update") });
  }
  const nodes = operationNodes(root);
  for (const pkg of packages) {
    for (const op of pkg.operations) {
      if (op.kind !== "command" || op.target?.obj !== entity) continue;
      const node = nodes.get(`${pkg.package}\0${op.name}`);
      if (node === undefined) continue;
      const action = commandAction(op, node, entity, root, hasInputForm, surface.warnings);
      if (action !== undefined) surface.actions.push(action);
    }
  }
  if (verbs.has("delete")) {
    surface.actions.push({
      name: "delete",
      word: `${entity.name}.delete`,
      on: "row",
      method: "DELETE",
      path: `${service!.path}/:key`,
      confirm: true,
      danger: true,
      ...permissionOf("delete"),
    });
  }

  for (const group of groups) {
    if (entity.group(group) === undefined) continue;
    const named: string[] = [];
    let namesAny = false;
    for (const entry of groupViews(entity, group)) {
      if (entry.kind === "action") {
        namesAny = true;
        if (entry.actionKind === "transition") {
          surface.warnings.push(
            `group "${group}" of ${entity.name} names the state change "${entry.text}", which a list does not draw yet. ` +
              `Name a command that makes it.`,
          );
        } else {
          named.push(entry.text);
        }
        continue;
      }
      const place = entry.kind === "unresolved" ? resolveGroupPlaceEntry(root, entity, entry.text) : undefined;
      const placeName = place === undefined ? undefined : groupPlaceName(root, entity, entry.text);
      if (place === undefined || placeName === undefined) continue;
      namesAny = true;
      named.push(entry.text);
      if (!surface.actions.some((a) => a.name === entry.text)) {
        surface.actions.push({ name: entry.text, word: entry.text, ...titleOf(place), on: "list", place: placeName });
      }
    }
    if (namesAny) surface.groupActions[group] = named;
  }
  return surface;
}

/** The surface as members of the generated `ListSpec`, importing the forms it names. */
export function setListSurface(w: TsWriter, spec: Props, surface: ListSurface, entity: MetaObject, ctx: RenderContext): Props {
  spec.set("keyFields", json(surface.keyFields));
  if (surface.create !== undefined) spec.set("create", json(surface.create));
  if (surface.view !== undefined) spec.set("view", json(surface.view));
  if (surface.actions.length > 0) {
    spec.set("actions", arr(surface.actions.map(({ form, ...rest }) => {
      const action = props();
      for (const [key, value] of Object.entries(rest)) action.set(key, typeof value === "string" ? str(value) : json(value));
      if (form !== undefined) {
        const name = ctx.valueObjectEmittedName(form);
        action.set("form", w.use(
          `${name}Form`,
          crossEntitySpecifier(ctx.outputLayout, effectivePackage(entity), effectivePackage(form), `${name}.form`, ctx.extStyle),
        ));
      }
      return action;
    })));
  }
  if (Object.keys(surface.groupActions).length > 0) spec.set("groupActions", json(surface.groupActions));
  return spec;
}

