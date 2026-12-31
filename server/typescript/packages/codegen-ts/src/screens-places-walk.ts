// Engine walk for screens places, addresses, menus, permissions, and word keys.
//
// Reuses `screenMap(root)` from `@metaobjectsdev/metadata` — never re-derives the place list
// or arrows a second time. Decides WHAT places, menus, addresses, permissions, and word keys
// the model carries; the template modules decide how to emit them.
//
// Engine, not emit (ADR-0034 Amendment 8): an ejected copy of `screens-routes` keeps calling
// `screensPlacesModelOf(root)` from `@metaobjectsdev/codegen-ts/engine`.

import {
  API_GUARD_REQUIRED,
  APP_ATTR_SHELL,
  APP_SUBTYPE_CLIENT,
  DOC_ATTR_TITLE,
  FIELD_SUBTYPE_ENUM,
  GROUP_NAME_CHOICE,
  GROUP_NAME_CREATE,
  GROUP_NAME_LIST,
  GROUP_NAME_UPDATE,
  GROUP_NAME_VIEW,
  LAYOUT_SUBTYPE_DATA_GRID,
  OPERATION_ATTR_ERRORS,
  OPERATION_SUBTYPE_COMMAND,
  PLACE_ATTR_OPENS,
  PLACE_SUBTYPE_PAGE,
  TYPE_APP,
  TYPE_OBJECT,
  TYPE_PLACE,
  apiGuardOf,
  crudPermission,
  entityLineage,
  entityTransitions,
  groupViews,
  isDrawnObject,
  isMetaObject,
  modelOperations,
  operationTarget,
  screenMap,
  type DocsView,
  type MetaData,
  type MetaField,
  type MetaLayout,
  type MetaObject,
  type MetaRoot,
  type ScreenArrow,
  type ScreenPlace,
  type ScreenPlaceKind,
} from "@metaobjectsdev/metadata";
import {
  SCREEN_MAP_LARGE_THRESHOLD,
  defaultScreenMapScope,
  filterScreenMapScope,
  renderScreenMapSvg,
  type ExplorerScreenPlace,
  type ExplorerScreensData,
  type ScreenMapScopeEntry,
  type ScreenMapSvgArrow,
  type ScreenMapSvgOptions,
  type ScreenMapSvgPlace,
} from "@metaobjectsdev/docs-site";
import { scanProjectScreensBindings, type ScreensPagesInspection } from "./view-context.js";
import {
  hasGeneratedForm,
  hasItemRoute,
  isCredentialField,
} from "./api-surface.js";
import { isAppendOnlyObject } from "./append-only.js";
import { effectivePackage } from "./docs-paths.js";
import { enumValues } from "./enum-meta.js";
import { flatSurfaceFields } from "./flattened.js";
import { hookListNameSegment, pluralize } from "./naming.js";
import { DEFAULT_ID_FIELD, pkInfoOf, subTypeToTsType } from "./pk-resolver.js";
import { isProjection } from "./projection/projection-detector.js";
import { rulesNamesOf } from "./rules-walk.js";
import { serviceModelOf } from "./service-walk.js";
import { barrelModuleSpecifier } from "./import-path.js";
import type { RenderContext } from "./render-context.js";
import { restPath } from "./templates/entity-ui-descriptor.js";
import { drawsWholeForms, modelHasAnyGroup } from "./templates/record-groups.js";
import { isTphSubtype, tphDiscriminatorBase } from "./tph.js";
import { key, type TsWriter } from "./writer/ts-writer.js";

/** One field shown on a generated default list or record screen. */
export interface ScreensFieldInfo {
  readonly name: string;
  readonly label: string;
}

/** Per-object metadata used by the generated routes for derived screens. */
export interface ScreensObjectInfo {
  /** Qualifier used in derived place names (`"Order"` or `"pkg::Order"` when disambiguated). */
  readonly qualifier: string;
  readonly name: string;
  readonly pkg: string | undefined;
  readonly isProjection: boolean;
  readonly isAppendOnly: boolean;
  readonly isTphSubtype: boolean;
  readonly tphBaseName: string | undefined;
  readonly hasForm: boolean;
  readonly hasDataGrid: boolean;
  readonly defaultGridName: string | undefined;
  /** True when the grid generator writes a whole `<Entity>List` for this object. */
  readonly hasListPart: boolean;
  readonly hasItemRoute: boolean;
  readonly pkField: string;
  readonly pkType: "number" | "string" | "boolean";
  readonly listHookName: string;
  readonly detailHookName: string;
  /** Route base path without API prefix (e.g. `"/work_orders"`, `"/vehicles/car"`). */
  readonly restPath: string;
  /** Single-segment collection override for `webOpen` (`"work_orders"`), or undefined for multi-segment TPH paths. */
  readonly singleCollectionSegment: string | undefined;
  /** CRUD delete permission for writable non-append-only entities, else null. */
  readonly deletePermission: string | null;
  readonly listFields: readonly ScreensFieldInfo[];
  readonly viewFields: readonly ScreensFieldInfo[];
  readonly fieldNames: readonly string[];
  readonly enumFields: readonly { readonly name: string; readonly values: readonly string[] }[];
  readonly groups: readonly { readonly name: string; readonly isSection: boolean }[];
  readonly actions: readonly { readonly name: string; readonly keyed: boolean; readonly errors: readonly string[] }[];
}

/** One place enriched with address, permission, default title, and outgoing arrows. */
export interface ScreensPlaceInfo {
  readonly name: string;
  readonly kind: ScreenPlaceKind;
  readonly parent: string | null;
  readonly object: string | null;
  readonly group: string | null;
  /** True when named as `@shell` by an `app.client`. */
  readonly isFrame: boolean;
  /** True when this place has nested step children (`kind === "step"`). */
  readonly hasSteps: boolean;
  /** True when this place has a URL address and may be bound in `screens.pages`. Steps have no address. */
  readonly addressable: boolean;
  /** Derived default path (e.g. `"/work_orders"`, `"/work_orders/:key"`, `"/p/today"`), or null when not addressable. */
  readonly defaultPath: string | null;
  /** True when the default path must be registered as an explicit `webOpen` path (multi-segment TPH path). */
  readonly needsExplicitWebOpenPath: boolean;
  /** Direct CRUD permission for derived places, else null. */
  readonly permission: string | null;
  /** True when a model setting forbids opening this place (e.g. `update` on an append-only entity). */
  readonly alwaysDenied: boolean;
  /** For written places, derived places reachable through its `@opens` (and nested steps), for `canOpen`. */
  readonly reachableDerivedPlaces: readonly string[];
  /** Default display title (written `@title` or humanized name; derived object name, plural for list). */
  readonly defaultTitle: string;
  /** Word key for this place's title (`"<place>.title"` / `"<Object>.<group>.title"`). */
  readonly wordKey: string;
  /** All outgoing targets from `screenMap(root).arrows`, in canonical order. */
  readonly opens: readonly string[];
}

/** One node in a frame's ordered menu tree. */
export interface ScreensMenuNode {
  readonly place: string;
  readonly wordKey: string;
  readonly hasSteps: boolean;
  /** Ordered child entries from this place's declared `@opens` (empty for derived places and leaf pages). */
  readonly children: readonly ScreensMenuNode[];
}

/** One application front (`app.client @shell`) and its ordered menu tree. */
export interface ScreensFrameInfo {
  /** The frame place name (value of `app.client @shell`). */
  readonly framePlace: string;
  readonly items: readonly ScreensMenuNode[];
}

/** The complete screens-places model derived from a loaded `MetaRoot`. */
export interface ScreensPlacesModel {
  readonly places: readonly ScreensPlaceInfo[];
  /** Every directed move from `screenMap(root)` (free and written), in canonical order. */
  readonly arrows: readonly ScreenArrow[];
  readonly objects: readonly ScreensObjectInfo[];
  readonly frames: readonly ScreensFrameInfo[];
  readonly clientFrames: Readonly<Record<string, string>>;
  readonly guarded: boolean;
  readonly permissions: readonly string[];
  readonly wordKeys: readonly string[];
  /** True when the model has a `group.views`: the generated list and record read their own rows. */
  readonly hasGroups: boolean;
  /** True when the generated forms load and save by themselves. */
  readonly hasWholeForms: boolean;
}

const ALREADY_PLURAL_EXCLUDED = new Set(["s", "u", "i", "a"]);

function humanizeWord(name: string): string {
  const spaced = name
    .replace(/[_-]+/g, " ")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim();
  if (!spaced) return "";
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function pluralizeDisplay(phrase: string): string {
  if (!phrase) return phrase;
  const parts = phrase.split(" ");
  const last = parts[parts.length - 1]!;
  if (
    /s$/i.test(last) &&
    last.length >= 2 &&
    !ALREADY_PLURAL_EXCLUDED.has(last[last.length - 2]!.toLowerCase())
  ) {
    return phrase;
  }
  parts[parts.length - 1] = pluralize(last);
  return parts.join(" ");
}

function stringAttr(node: MetaData | undefined, name: string): string | undefined {
  if (node === undefined) return undefined;
  const v = node.attr(name);
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function stringArrayAttr(node: MetaData, name: string): string[] {
  const v = node.attr(name);
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string" && x.length > 0);
}

function collectAppClients(root: MetaData): Array<{ clientName: string; shell: string }> {
  const out: Array<{ clientName: string; shell: string }> = [];
  function visit(node: MetaData): void {
    if (node.type === TYPE_APP && node.subType === APP_SUBTYPE_CLIENT) {
      const shell = stringAttr(node, APP_ATTR_SHELL);
      if (shell !== undefined) out.push({ clientName: node.name, shell });
    }
    for (const child of node.ownChildren()) visit(child);
  }
  visit(root);
  return out;
}

/** Append `value` to the list under `key`, once. */
function addTo(lists: Map<string, string[]>, key: string, value: string): void {
  const list = lists.get(key) ?? [];
  if (!list.includes(value)) list.push(value);
  lists.set(key, list);
}

function isPlacePage(node: MetaData): boolean {
  return node.type === TYPE_PLACE && node.subType === PLACE_SUBTYPE_PAGE;
}

/**
 * True iff the loaded model declares at least one written `place.page` or at least one
 * `app.client @shell` frame. Without either, `screens-routes` emits nothing so existing
 * projects generate byte-for-byte what they did before.
 */
export function hasScreensPlaces(root: MetaData): boolean {
  const map = screenMap(root);
  if (map.places.some((p) => p.kind === "page" || p.kind === "step")) return true;
  return collectAppClients(root).length > 0;
}

/** The names two or more of `nodes` share, which only a package tells apart. */
function sharedNames(nodes: readonly MetaData[]): Set<string> {
  const names = nodes.map((n) => n.name);
  return new Set(names.filter((name, i) => names.indexOf(name) !== i));
}

export function mapDrawnObjects(root: MetaRoot): Map<string, MetaObject> {
  const drawn = root
    .ownChildren()
    .filter((c): c is MetaObject => c.type === TYPE_OBJECT && isMetaObject(c) && isDrawnObject(c));
  const shared = sharedNames(drawn);
  return new Map(drawn.map((obj) => [shared.has(obj.name) ? obj.resolutionKey() : obj.name, obj]));
}

export function mapWrittenPlaceNodes(root: MetaData): Map<string, MetaData> {
  const topPlaces = root.ownChildren().filter(isPlacePage);
  const shared = sharedNames(topPlaces);

  const byName = new Map<string, MetaData>();
  function visit(node: MetaData, isTop: boolean): void {
    const name = isTop && shared.has(node.name) ? node.resolutionKey() : node.name;
    if (!byName.has(name)) byName.set(name, node);
    for (const child of node.ownChildren()) {
      if (isPlacePage(child)) visit(child, false);
    }
  }
  for (const p of topPlaces) visit(p, true);
  return byName;
}

function fieldLabel(field: MetaField): string {
  return stringAttr(field, DOC_ATTR_TITLE) ?? humanizeWord(field.name);
}

function surfaceFieldsForGroup(obj: MetaObject, groupName: "list" | "view"): ScreensFieldInfo[] {
  const entries = groupViews(obj, groupName);
  const infosOf = (fields: readonly (MetaField | undefined)[]): ScreensFieldInfo[] => {
    const byName = new Map<string, ScreensFieldInfo>();
    for (const f of fields) {
      if (f === undefined || isCredentialField(f) || byName.has(f.name)) continue;
      byName.set(f.name, { name: f.effectiveJsonName, label: fieldLabel(f) });
    }
    return [...byName.values()];
  };
  const drawn = infosOf(entries.map((entry) => entry.field));
  return drawn.length > 0 ? drawn : infosOf(flatSurfaceFields(obj));
}

function defaultGridOf(obj: MetaObject): string | undefined {
  const grids = (obj.layouts() as MetaLayout[]).filter((l) => l.subType === LAYOUT_SUBTYPE_DATA_GRID);
  const picked = grids.find((l) => (l.name || "default") === "default") ?? grids[0];
  return picked === undefined ? undefined : picked.name || "default";
}

function sectionGroupNamesOf(obj: MetaObject): Set<string> {
  const sections = new Set<string>();
  for (const name of [GROUP_NAME_VIEW, GROUP_NAME_CREATE, GROUP_NAME_UPDATE]) {
    if (obj.group(name) === undefined) continue;
    for (const entry of groupViews(obj, name)) {
      if (entry.section !== undefined) sections.add(entry.section.name);
    }
  }
  return sections;
}

function buildObjectInfo(
  qualifier: string,
  obj: MetaObject,
  root: MetaRoot,
  keyedCommands: ReadonlyMap<MetaData, ReadonlySet<string>>,
): ScreensObjectInfo {
  const projection = isProjection(obj);
  const appendOnly = isAppendOnlyObject(obj);
  const pk = pkInfoOf(obj);
  const pkModelField = pk?.fieldName ?? DEFAULT_ID_FIELD;
  const pkField = flatSurfaceFields(obj).find((f) => f.name === pkModelField)?.effectiveJsonName ?? pkModelField;
  const pkType = subTypeToTsType(pk?.fieldSubType ?? "long");
  const basePath = restPath(obj);
  const seg = basePath.startsWith("/") ? basePath.slice(1) : basePath;
  const singleCollectionSegment = seg.includes("/") ? undefined : seg;
  const gridName = defaultGridOf(obj);

  const surfaceFields = flatSurfaceFields(obj).filter((f) => !isCredentialField(f));
  const enumFields = surfaceFields
    .filter((f) => f.subType === FIELD_SUBTYPE_ENUM)
    .map((f) => ({ name: f.name, values: enumValues(f) ?? [] }))
    .filter((f) => f.values.length > 0);

  const sectionNames = sectionGroupNamesOf(obj);
  const groups = obj
    .groups()
    .map((g) => g.name)
    .filter((name) => name !== GROUP_NAME_CHOICE)
    .map((name) => ({
      name,
      isSection: name === GROUP_NAME_VIEW || name === GROUP_NAME_UPDATE || sectionNames.has(name),
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const actionsMap = new Map<string, { keyed: boolean; errors: Set<string> }>();
  if (!projection) {
    actionsMap.set("create", { keyed: false, errors: new Set() });
    if (!appendOnly) {
      actionsMap.set("update", { keyed: true, errors: new Set(["stale_write"]) });
      actionsMap.set("delete", { keyed: true, errors: new Set() });
    }
    for (const tr of entityTransitions(obj)) {
      if (!actionsMap.has(tr.name)) actionsMap.set(tr.name, { keyed: true, errors: new Set() });
    }
    const lineage = entityLineage(obj);
    const objKeyed = keyedCommands.get(obj);
    for (const op of modelOperations(root)) {
      if (op.subType !== OPERATION_SUBTYPE_COMMAND) continue;
      const target = operationTarget(op);
      if (target === undefined || !lineage.includes(target)) continue;
      const isKeyed = objKeyed?.has(op.name) === true || keyedCommands.get(target)?.has(op.name) === true;
      const entry = actionsMap.get(op.name) ?? { keyed: isKeyed, errors: new Set<string>() };
      entry.keyed = entry.keyed || isKeyed;
      for (const code of stringArrayAttr(op, OPERATION_ATTR_ERRORS)) entry.errors.add(code);
      actionsMap.set(op.name, entry);
    }
  }

  return {
    qualifier,
    name: obj.name,
    pkg: effectivePackage(obj),
    isProjection: projection,
    isAppendOnly: appendOnly,
    isTphSubtype: isTphSubtype(obj),
    tphBaseName: isTphSubtype(obj) ? tphDiscriminatorBase(obj)?.name : undefined,
    hasForm: hasGeneratedForm(obj),
    hasDataGrid: gridName !== undefined,
    defaultGridName: gridName,
    hasListPart: !isTphSubtype(obj) && modelHasAnyGroup(root)
      && (gridName !== undefined || obj.group(GROUP_NAME_LIST) !== undefined),
    hasItemRoute: hasItemRoute(obj),
    pkField,
    pkType,
    listHookName: `use${hookListNameSegment(obj)}`,
    detailHookName: `use${obj.name}`,
    restPath: basePath,
    singleCollectionSegment,
    deletePermission: !projection && !appendOnly ? crudPermission(obj, "delete") : null,
    listFields: surfaceFieldsForGroup(obj, "list"),
    viewFields: surfaceFieldsForGroup(obj, "view"),
    fieldNames: surfaceFields.map((f) => f.name),
    enumFields,
    groups,
    actions: [...actionsMap.entries()].map(([name, entry]) => ({
      name,
      keyed: entry.keyed,
      errors: [...entry.errors].sort(),
    })),
  };
}

function derivedPlaceDefaultTitle(place: ScreenPlace, obj: MetaObject): string {
  if (place.title !== null && place.title.length > 0) return place.title;
  const objLabel = stringAttr(obj, DOC_ATTR_TITLE) ?? humanizeWord(obj.name);
  switch (place.group) {
    case "list":
      return pluralizeDisplay(objLabel);
    case "view":
      return objLabel;
    case "create":
      return `New ${objLabel}`;
    case "update":
      return `Edit ${objLabel}`;
    default:
      return humanizeWord(place.group ?? place.name);
  }
}

function derivedPlaceDefaultPath(place: ScreenPlace, objInfo: ScreensObjectInfo): string {
  const base = objInfo.restPath;
  if (place.group === "list") return base;
  if (place.group === "create") return `${base}/new`;
  if (place.group === "view") return `${base}/:key`;
  if (place.group === "update") return `${base}/:key/edit`;
  const groupSeg = `~${encodeURIComponent(place.group ?? "")}`;
  if (place.kind === "view" || place.kind === "update") return `${base}/:key/${groupSeg}`;
  return `${base}/${groupSeg}`;
}

function derivedPlacePermission(place: ScreenPlace, obj: MetaObject): string {
  const { kind } = place;
  return crudPermission(obj, kind === "view" ? "get" : kind === "list" || kind === "create" ? kind : "update");
}

/**
 * Resolve one declared `@opens` entry string of `ownerName` to the canonical `ScreenPlace.name`
 * among `writtenTargets` (which came directly from `screenMap(root).arrows`).
 */
function matchDeclaredOpen(rawTarget: string, writtenTargets: readonly string[]): string | undefined {
  if (writtenTargets.includes(rawTarget)) return rawTarget;
  // Qualified ref `pkg::Name` matching bare `Name`, or bare matching qualified `pkg::Name`.
  const bare = rawTarget.includes("::") ? rawTarget.split("::").pop()! : rawTarget;
  return writtenTargets.find((t) => t === bare || t.endsWith(`::${bare}`));
}

/**
 * Build the complete screens-places model from a loaded `MetaRoot`.
 * Reuses `screenMap(root)` for every place and every arrow.
 */
export function screensPlacesModelOf(root: MetaRoot): ScreensPlacesModel {
  const map = screenMap(root);
  const objectsByQualifier = mapDrawnObjects(root);
  const writtenNodesByName = mapWrittenPlaceNodes(root);
  const placeByName = new Map<string, ScreenPlace>(map.places.map((p) => [p.name, p]));

  const keyedCommands = new Map<MetaObject, Set<string>>();
  for (const pkg of serviceModelOf(root)) {
    for (const op of pkg.operations) {
      if (op.kind !== "command" || !op.keyed || op.target === undefined) continue;
      let set = keyedCommands.get(op.target.obj);
      if (set === undefined) {
        set = new Set();
        keyedCommands.set(op.target.obj, set);
      }
      set.add(op.name);
    }
  }

  const objectInfosByQualifier = new Map(
    [...objectsByQualifier].map(([qual, obj]) => [qual, buildObjectInfo(qual, obj, root, keyedCommands)]),
  );

  // Outgoing arrows from `screenMap(root)`, grouped by source place.
  const outgoingAll = new Map<string, string[]>();
  const outgoingWritten = new Map<string, string[]>();
  const incomingTargets = new Set<string>();
  for (const arrow of map.arrows) {
    incomingTargets.add(arrow.to);
    addTo(outgoingAll, arrow.from, arrow.to);
    if (arrow.kind === "written") addTo(outgoingWritten, arrow.from, arrow.to);
  }

  // Step parents (places that own nested step children).
  const stepParents = new Set(map.places.map((p) => p.parent));

  // App clients (`app.client @shell`) -> frames.
  const clients = collectAppClients(root);
  const framePlaceSet = new Set<string>();
  const clientFrames: Record<string, string> = {};
  for (const c of clients) {
    const matched = placeByName.has(c.shell)
      ? c.shell
      : map.places.find((p) => p.kind === "page" && p.name.endsWith(`::${c.shell}`))?.name;
    if (matched === undefined) continue;
    framePlaceSet.add(matched);
    clientFrames[c.clientName] = matched;
  }

  // Helper: compute derived places reachable from a written place through its `@opens` and steps.
  function reachableDerivedOf(start: string): string[] {
    const found = new Set<string>();
    const visited = new Set<string>([start]);
    const queue: string[] = [start];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const next of outgoingAll.get(cur) ?? []) {
        const target = placeByName.get(next);
        if (target === undefined) continue;
        if (target.object !== null) {
          found.add(target.name);
        } else if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    return [...found].sort();
  }

  // Build enriched places.
  const places: ScreensPlaceInfo[] = [];
  const placeInfoByName = new Map<string, ScreensPlaceInfo>();
  for (const p of map.places) {
    const isFrame = framePlaceSet.has(p.name);
    const hasSteps = stepParents.has(p.name);
    const isStep = p.kind === "step";
    const addressable = !isStep && (!isFrame || incomingTargets.has(p.name));

    let defaultPath: string | null = null;
    let needsExplicitWebOpenPath = false;
    let permission: string | null = null;
    let alwaysDenied = false;
    let defaultTitle: string;
    let reachableDerivedPlaces: readonly string[] = [];

    if (p.object !== null) {
      const obj = objectsByQualifier.get(p.object)!;
      const objInfo = objectInfosByQualifier.get(p.object)!;
      defaultPath = derivedPlaceDefaultPath(p, objInfo);
      needsExplicitWebOpenPath = objInfo.singleCollectionSegment === undefined;
      permission = derivedPlacePermission(p, obj);
      alwaysDenied = p.kind === "update" && objInfo.isAppendOnly;
      defaultTitle = derivedPlaceDefaultTitle(p, obj);
    } else {
      defaultTitle = p.title ?? humanizeWord(p.name);
      if (addressable) defaultPath = `/p/${encodeURIComponent(p.name)}`;
      if (!isFrame) reachableDerivedPlaces = reachableDerivedOf(p.name);
    }

    const info: ScreensPlaceInfo = {
      name: p.name,
      kind: p.kind,
      parent: p.parent,
      object: p.object,
      group: p.group,
      isFrame,
      hasSteps,
      addressable,
      defaultPath,
      needsExplicitWebOpenPath,
      permission,
      alwaysDenied,
      reachableDerivedPlaces,
      defaultTitle,
      wordKey: `${p.name}.title`,
      opens: outgoingAll.get(p.name) ?? [],
    };
    places.push(info);
    placeInfoByName.set(p.name, info);
  }

  // Ordered `@opens` children for a written place (reads declared array order, verified against `screenMap` arrows).
  function orderedOpensOf(placeName: string): string[] {
    const writtenTargets = outgoingWritten.get(placeName) ?? [];
    const node = writtenNodesByName.get(placeName);
    if (node === undefined) return writtenTargets;
    const declared = stringArrayAttr(node, PLACE_ATTR_OPENS)
      .map((raw) => matchDeclaredOpen(raw, writtenTargets))
      .filter((name) => name !== undefined);
    return [...new Set([...declared, ...writtenTargets])];
  }

  function buildMenuTree(placeName: string, trail: ReadonlySet<string>): ScreensMenuNode[] {
    const children: ScreensMenuNode[] = [];
    for (const targetName of orderedOpensOf(placeName)) {
      if (trail.has(targetName)) continue;
      const info = placeInfoByName.get(targetName);
      if (info === undefined || info.kind === "step") continue;
      // Only a written top-level page without steps can act as a menu section opening sub-entries.
      const isSection = info.kind === "page" && !info.hasSteps;
      children.push({
        place: info.name,
        wordKey: info.wordKey,
        hasSteps: info.hasSteps,
        children: isSection ? buildMenuTree(targetName, new Set([...trail, targetName])) : [],
      });
    }
    return children;
  }

  const frames = [...framePlaceSet].map((framePlace) => ({
    framePlace,
    items: buildMenuTree(framePlace, new Set([framePlace])),
  }));

  // Permissions union: all derived CRUD permissions (incl. delete) + rules permissions (transitions & operations).
  const permSet = new Set<string>();
  for (const p of places) {
    if (p.permission !== null) permSet.add(p.permission);
  }
  for (const objInfo of objectInfosByQualifier.values()) {
    if (objInfo.deletePermission !== null) permSet.add(objInfo.deletePermission);
  }
  for (const pkg of rulesNamesOf(root)) {
    for (const perm of pkg.permissions) permSet.add(perm);
  }

  const objects = [...objectInfosByQualifier.values()].sort((a, b) =>
    a.qualifier < b.qualifier ? -1 : a.qualifier > b.qualifier ? 1 : 0,
  );
  const wordKeys = screenWordKeysOf(places, objects);

  return {
    hasGroups: modelHasAnyGroup(root),
    hasWholeForms: drawsWholeForms(root.objects()),
    places,
    arrows: map.arrows,
    objects,
    frames,
    clientFrames,
    guarded: apiGuardOf(root) === API_GUARD_REQUIRED,
    permissions: [...permSet].sort(),
    wordKeys,
  };
}

/**
 * Compute all place names reachable from `startPlaces` by following `arrows` (free and written).
 */
export function reachablePlacesFrom(
  startPlaces: readonly string[],
  arrows: readonly ScreenArrow[],
): Set<string> {
  const outgoing = new Map<string, string[]>();
  for (const a of arrows) {
    const list = outgoing.get(a.from);
    if (list === undefined) outgoing.set(a.from, [a.to]);
    else list.push(a.to);
  }
  const visited = new Set<string>(startPlaces);
  const queue = [...startPlaces];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const next of outgoing.get(cur) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

/**
 * Place names reachable from any `app.client @shell` frame along `model.arrows`.
 * Returns all place names when the model declares no frames.
 */
export function reachablePlaceNames(
  model: Pick<ScreensPlacesModel, "places" | "frames" | "arrows">,
): Set<string> {
  if (model.frames.length === 0) {
    return new Set(model.places.map((p) => p.name));
  }
  return reachablePlacesFrom(
    model.frames.map((f) => f.framePlace),
    model.arrows,
  );
}

/**
 * Written places that act as menu sections under a frame (open child menu entries and own no steps).
 */
export function menuSectionPlaceNames(model: Pick<ScreensPlacesModel, "frames">): Set<string> {
  const sections = new Set<string>();
  const walk = (nodes: readonly ScreensMenuNode[]): void => {
    for (const node of nodes) {
      if (node.children.length > 0 && !node.hasSteps) sections.add(node.place);
      walk(node.children);
    }
  };
  for (const f of model.frames) walk(f.items);
  return sections;
}

/** Human-readable access summary for a place on the Screens page and in `agent/screens.md`. */
export function screenAccessDescription(place: ScreensPlaceInfo, guarded: boolean): string {
  if (place.alwaysDenied) return "none (append-only)";
  if (place.permission !== null) {
    return guarded ? place.permission : `${place.permission} (open unless guarded)`;
  }
  if (place.isFrame) return "shell frame";
  if (place.reachableDerivedPlaces.length > 0) {
    return `anyone who can open ${place.reachableDerivedPlaces.join(", ")}`;
  }
  return "anyone";
}

export {
  SCREEN_MAP_LARGE_THRESHOLD,
  defaultScreenMapScope,
  filterScreenMapScope,
  renderScreenMapSvg,
  type ExplorerScreenPlace,
  type ExplorerScreensData,
  type ScreenMapScopeEntry,
  type ScreenMapSvgArrow,
  type ScreenMapSvgOptions,
  type ScreenMapSvgPlace,
};

export interface BuildScreensDocDataOpts {
  /** Optional DocsView so places can carry the DocsView node id for linking to model pages. */
  readonly view?: DocsView | undefined;
  /** Optional project root to scan authored `defineScreens({ pages })` bindings. */
  readonly projectRoot?: string | undefined;
  /** Pre-scanned `defineScreens({ pages })` bindings; overrides scanning `projectRoot`. */
  readonly bindings?: ScreensPagesInspection | undefined;
}

/**
 * Build the canonical `ExplorerScreensData` shared by `screenMapFile()`, `docsSiteFile()`'s
 * Screens page, and `agentDocsFile()`'s `agent/screens.md`.
 *
 * Reuses `screensPlacesModelOf(root)` (which reuses `screenMap(root)`) so places, arrows,
 * addresses, permissions and reachability are computed once.
 */
export function buildScreensDocData(
  root: MetaRoot,
  opts: BuildScreensDocDataOpts = {},
): ExplorerScreensData {
  const model = screensPlacesModelOf(root);
  const reachable = reachablePlaceNames(model);
  const inspected =
    opts.bindings ??
    (opts.projectRoot !== undefined ? scanProjectScreensBindings(opts.projectRoot) : undefined);

  // Map DocsView node ids for objects (by qualifier) and written places (by name).
  const objectNodeIdByQual = new Map<string, string>();
  const placeNodeIdByName = new Map<string, string>();
  if (opts.view !== undefined) {
    const drawn = mapDrawnObjects(root);
    for (const [qual, obj] of drawn) {
      const key = obj.resolutionKey();
      const match = opts.view.nodes.find((n) => n.type === TYPE_OBJECT && n.id === key);
      if (match !== undefined) objectNodeIdByQual.set(qual, match.id);
    }
    const written = mapWrittenPlaceNodes(root);
    for (const [name, node] of written) {
      const key = node.resolutionKey();
      const match = opts.view.nodes.find(
        (n) => n.type === TYPE_PLACE && (n.id === key || n.id.startsWith(`${key}[`)),
      );
      if (match !== undefined) placeNodeIdByName.set(name, match.id);
    }
  }

  const arrowsInByPlace = new Map<string, { readonly from: string; readonly kind: ScreenArrow["kind"] }[]>();
  const arrowsOutByPlace = new Map<string, { readonly to: string; readonly kind: ScreenArrow["kind"] }[]>();
  for (const a of model.arrows) {
    const outList = arrowsOutByPlace.get(a.from) ?? [];
    outList.push({ to: a.to, kind: a.kind });
    arrowsOutByPlace.set(a.from, outList);

    const inList = arrowsInByPlace.get(a.to) ?? [];
    inList.push({ from: a.from, kind: a.kind });
    arrowsInByPlace.set(a.to, inList);
  }

  const parentByPlace = new Map(model.places.map((p) => [p.name, p.parent]));
  const topPageNameOf = (name: string): string => {
    let cur = name;
    const seen = new Set<string>([cur]);
    while (true) {
      const parent = parentByPlace.get(cur) ?? null;
      if (parent === null || seen.has(parent)) return cur;
      seen.add(parent);
      cur = parent;
    }
  };

  const places: ExplorerScreenPlace[] = model.places.map((p) => {
    const binding = inspected?.bindings.get(p.name);
    const address = binding?.path ?? p.defaultPath;
    const component = binding?.component ?? null;
    const nodeId =
      p.object !== null
        ? (objectNodeIdByQual.get(p.object) ?? null)
        : (placeNodeIdByName.get(p.name) ?? placeNodeIdByName.get(topPageNameOf(p.name)) ?? null);
    return {
      name: p.name,
      label: p.defaultTitle,
      kind: p.kind,
      isFrame: p.isFrame,
      parent: p.parent,
      object: p.object,
      group: p.group,
      reachable: reachable.has(p.name),
      address,
      component,
      nodeId,
      whoMayOpen: screenAccessDescription(p, model.guarded),
      arrowsIn: arrowsInByPlace.get(p.name) ?? [],
      arrowsOut: arrowsOutByPlace.get(p.name) ?? [],
    };
  });

  const placeByName = new Map(places.map((p) => [p.name, p]));
  const frames: ScreenMapScopeEntry[] = model.frames.map((f) => {
    const reached = reachablePlacesFrom([f.framePlace], model.arrows);
    const framePlaces = places.filter((p) => reached.has(p.name)).map((p) => p.name);
    const label = placeByName.get(f.framePlace)?.label ?? f.framePlace;
    return {
      id: `frame:${f.framePlace}`,
      kind: "frame",
      name: f.framePlace,
      label,
      places: framePlaces,
    };
  });

  const objects: ScreenMapScopeEntry[] = model.objects.map((o) => {
    const objPlaces = places.filter((p) => p.object === o.qualifier).map((p) => p.name);
    return {
      id: `object:${o.qualifier}`,
      kind: "object",
      name: o.qualifier,
      label: o.qualifier,
      places: objPlaces,
    };
  });

  return {
    places,
    arrows: model.arrows,
    frames,
    objects,
    largeThreshold: SCREEN_MAP_LARGE_THRESHOLD,
  };
}

/** Word keys for a set of places and drawn objects, sorted canonically. */
export function screenWordKeysOf(
  places: readonly ScreensPlaceInfo[],
  objects: readonly ScreensObjectInfo[],
): readonly string[] {
  const objectSet = new Set(objects.map((o) => o.qualifier));
  const wordKeySet = new Set<string>();
  for (const p of places) {
    if (p.object !== null && !objectSet.has(p.object)) continue;
    wordKeySet.add(p.wordKey);
    if (p.object !== null && p.group !== null) {
      wordKeySet.add(`${p.object}.${p.group}.title`);
      wordKeySet.add(`${p.object}.${p.group}.description`);
      wordKeySet.add(`${p.object}.${p.group}.empty`);
    }
  }
  for (const objInfo of objects) {
    const add = (name: string, slots: readonly string[]): void => {
      for (const slot of slots) wordKeySet.add(`${objInfo.qualifier}.${name}.${slot}`);
    };
    for (const g of objInfo.groups) add(g.name, ["title", "description", "empty"]);
    for (const name of objInfo.fieldNames) add(name, ["label", "hint", "placeholder"]);
    for (const ef of objInfo.enumFields) add(ef.name, ef.values);
    for (const act of objInfo.actions) add(act.name, ["label", "confirm", "done", "pending", ...act.errors]);
  }
  return [...wordKeySet].sort();
}

export interface ScreenWordRecordRules {
  readonly keyedLabels: readonly { readonly key: string; readonly qualifier: string }[];
  readonly recordless: readonly string[];
}

export function screenWordRecordRulesOf(objects: readonly ScreensObjectInfo[]): ScreenWordRecordRules {
  const keyedLabels: Array<{ key: string; qualifier: string }> = [];
  const recordless = new Set<string>();
  for (const obj of objects) {
    for (const act of obj.actions) {
      if (act.keyed) {
        keyedLabels.push({ key: `${obj.qualifier}.${act.name}.label`, qualifier: obj.qualifier });
      } else if (act.name !== "create") {
        for (const slot of ["confirm", "done", "pending", ...act.errors]) recordless.add(`${obj.qualifier}.${act.name}.${slot}`);
      }
    }
    for (const ef of obj.enumFields) {
      for (const val of ef.values) recordless.add(`${obj.qualifier}.${ef.name}.${val}`);
    }
    for (const g of obj.groups) {
      if (!g.isSection && g.name !== GROUP_NAME_LIST && g.name !== GROUP_NAME_CREATE) {
        recordless.add(`${obj.qualifier}.${g.name}.title`);
        recordless.add(`${obj.qualifier}.${g.name}.description`);
      }
    }
  }
  keyedLabels.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { keyedLabels, recordless: [...recordless].sort() };
}

/** Emit `export interface ScreenWordRecords` for `objects`, importing their entity row types. */
export function writeScreenWordRecords(
  w: TsWriter,
  objects: readonly ScreensObjectInfo[],
  ctx: RenderContext,
): void {
  const types = new Map<string, string>();
  for (const obj of objects) {
    const spec = barrelModuleSpecifier(ctx.selfTarget, ctx.entityModuleTarget, obj.pkg, obj.name, ctx.extStyle);
    const alias = obj.qualifier.replace(/[^A-Za-z0-9_$]/g, "_");
    types.set(obj.qualifier, alias === obj.name ? w.useType(obj.name, spec) : w.useType(obj.name, spec, alias));
  }
  const rules = screenWordRecordRulesOf(objects);
  w.blank();
  w.doc("Model record types for record-valued `words` entries; recordless keys map to `never`.");
  w.block("export type ScreenWordRecords = {", () => {
    for (const obj of objects) w.line(`readonly ${key(obj.qualifier)}: ${types.get(obj.qualifier)!};`);
    for (const item of rules.keyedLabels) w.line(`readonly ${key(item.key)}: ${types.get(item.qualifier)!};`);
    for (const plainKey of rules.recordless) w.line(`readonly ${key(plainKey)}: never;`);
  }, "};");
}
