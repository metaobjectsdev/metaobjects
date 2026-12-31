// What a generated list offers beyond its rows, read from the model: the operations it can run,
// the places it opens, and the key each link carries. Nothing here is declared for the list alone;
// it is all derived from the API's operations, the groups and the references.

import { CodegenError } from "../errors.js";
import {
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP,
  GROUP_NAME_CREATE,
  GROUP_NAME_VIEW,
  VIEW_SUBTYPE_HOTLINK,
  crudPermission,
  derivedPlaceName,
  hotlinkPlaceTarget,
  isMetaObject,
  type GroupViewEntry,
  type MetaField,
  type MetaObject,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import type { RenderContext } from "../render-context.js";
import {
  carriesKeyOf,
  groupActionsOf,
  isApiGuarded,
  keyCarriersIn,
  keyFieldsOf,
  screenActionsOf,
  serviceEntityOf,
  takesKey,
  writeScreenAction,
  type HasInputForm,
  type ScreenActionEntry,
} from "../screen-actions.js";
import { arr, json, type Props, type TsWriter } from "../writer/ts-writer.js";
import type { FilterAllowlistRule } from "./filter-allowlist.js";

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
  const base = { field: field.effectiveJsonName, ops: rule.ops };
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

/** Where a column's hotlink goes; undefined when the field's value is itself the address. */
export function columnLinkOf(entity: MetaObject, entry: GroupViewEntry, root: MetaRoot): ColumnLink | undefined {
  const { field, view } = entry;
  if (field === undefined || view === undefined || view.subType !== VIEW_SUBTYPE_HOTLINK) return undefined;
  const target = hotlinkPlaceTarget(root, entity, field, view);
  if (target === undefined) return undefined;
  if (!takesKey(target)) return { place: target.place };
  // A page written by hand has no object to match against: the link carries what it shows.
  const object = target.object;
  if (object === undefined || !isMetaObject(object)) return { place: target.place, key: field.effectiveJsonName };
  if (object !== entity && carriesKeyOf(entity, field, object)) return { place: target.place, key: field.effectiveJsonName };
  const key = keyCarriersIn(entity, object);
  if (key === undefined || key.length === 0) {
    throw new CodegenError(
      `link "${entry.text}" in a list of ${entity.name} opens ${target.place}, but the rows of ${entity.name} do not have ` +
        `exactly one field that says which ${object.name}. Give ${entity.name} one field that refers to ${object.name}, ` +
        `or put the link on that field.`,
    );
  }
  return { place: target.place, key: key.length === 1 ? key[0]! : key };
}

/** Everything a list of one object offers, and what the model asks for that it cannot. */
export interface ListSurface {
  keyFields: string[];
  actions: ScreenActionEntry[];
  create?: { place: string; permission: string };
  view?: { place: string; permission: string };
  guarded: boolean;
  groupActions: Record<string, string[]>;
  warnings: string[];
}

/** What the lists of `entity` offer, over `groups` (every group a list can draw). */
export function listSurfaceOf(
  entity: MetaObject,
  root: MetaRoot,
  groups: readonly string[],
  hasInputForm: HasInputForm,
): ListSurface {
  const service = serviceEntityOf(entity, root);
  const warnings: string[] = [];
  const actions = screenActionsOf(entity, root, hasInputForm, warnings);
  const surface: ListSurface = { keyFields: keyFieldsOf(entity), actions, guarded: isApiGuarded(root), groupActions: {}, warnings };
  const createPlace = derivedPlaceName(root, entity, GROUP_NAME_CREATE);
  const viewPlace = derivedPlaceName(root, entity, GROUP_NAME_VIEW);
  if (createPlace !== undefined && service?.verbs.includes("create") === true) {
    surface.create = { place: createPlace, permission: crudPermission(entity, "create") };
  }
  if (viewPlace !== undefined && service?.verbs.includes("get") === true) {
    surface.view = { place: viewPlace, permission: crudPermission(entity, "get") };
  }
  for (const group of groups) {
    const { named, pages } = groupActionsOf(entity, root, group, warnings);
    actions.push(...pages.filter((page) => !actions.some((a) => a.name === page.name)));
    if (named !== undefined) surface.groupActions[group] = named;
  }
  return surface;
}

/** The surface as members of the generated `ListSpec`, importing the forms it names. */
export function setListSurface(w: TsWriter, spec: Props, surface: ListSurface, entity: MetaObject, ctx: RenderContext): Props {
  spec.set("keyFields", json(surface.keyFields));
  if (surface.guarded) spec.set("guarded", "true");
  if (surface.create !== undefined) spec.set("create", json(surface.create));
  if (surface.view !== undefined) spec.set("view", json(surface.view));
  if (surface.actions.length > 0) {
    spec.set("actions", arr(surface.actions.map((action) => writeScreenAction(w, action, entity, ctx))));
  }
  if (Object.keys(surface.groupActions).length > 0) spec.set("groupActions", json(surface.groupActions));
  return spec;
}

