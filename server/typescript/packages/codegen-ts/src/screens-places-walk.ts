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
  GROUP_NAME_LIST,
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
import { restPath } from "./templates/entity-ui-descriptor.js";
import { drawsWholeForms, modelHasAnyGroup } from "./templates/record-groups.js";
import { isTphSubtype, tphDiscriminatorBase } from "./tph.js";

/** One field shown on a generated default list or record screen. */
export interface ScreensFieldInfo {
  readonly name: string;
  readonly label: string;
  readonly subType: string;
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
  readonly actions: readonly { readonly name: string; readonly errors: readonly string[] }[];
}

/** One place enriched with address, permission, default title, and outgoing arrows. */
export interface ScreensPlaceInfo {
  readonly name: string;
  readonly kind: ScreenPlaceKind;
  readonly title: string | null;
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
  readonly defaultTitle: string;
  readonly wordKey: string;
  readonly hasSteps: boolean;
  /** Ordered child entries from this place's declared `@opens` (empty for derived places and leaf pages). */
  readonly children: readonly ScreensMenuNode[];
}

/** One application front (`app.client @shell`) and its ordered menu tree. */
export interface ScreensFrameInfo {
  /** The frame place name (value of `app.client @shell`). */
  readonly framePlace: string;
  readonly clientNames: readonly string[];
  readonly title: string;
  readonly items: readonly ScreensMenuNode[];
}

/** The complete screens-places model derived from a loaded `MetaRoot`. */
export interface ScreensPlacesModel {
  readonly places: readonly ScreensPlaceInfo[];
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

function mapDrawnObjects(root: MetaRoot): Map<string, MetaObject> {
  const drawn = root
    .ownChildren()
    .filter((c): c is MetaObject => c.type === TYPE_OBJECT && isMetaObject(c) && isDrawnObject(c));
  const counts = new Map<string, number>();
  for (const obj of drawn) counts.set(obj.name, (counts.get(obj.name) ?? 0) + 1);
  const byQualifier = new Map<string, MetaObject>();
  for (const obj of drawn) {
    const qualifier = (counts.get(obj.name) ?? 0) > 1 ? obj.resolutionKey() : obj.name;
    byQualifier.set(qualifier, obj);
  }
  return byQualifier;
}

function mapWrittenPlaceNodes(root: MetaData): Map<string, MetaData> {
  const topPlaces = root.ownChildren().filter(isPlacePage);
  const topCounts = new Map<string, number>();
  for (const p of topPlaces) topCounts.set(p.name, (topCounts.get(p.name) ?? 0) + 1);

  const byName = new Map<string, MetaData>();
  function visit(node: MetaData, isTop: boolean): void {
    const name = isTop && (topCounts.get(node.name) ?? 0) > 1 ? node.resolutionKey() : node.name;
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
  const seen = new Set<string>();
  const out: ScreensFieldInfo[] = [];
  for (const entry of entries) {
    const f = entry.field;
    if (f === undefined || isCredentialField(f) || seen.has(f.name)) continue;
    seen.add(f.name);
    out.push({ name: f.name, label: fieldLabel(f), subType: f.subType });
  }
  if (out.length > 0) return out;
  for (const f of flatSurfaceFields(obj)) {
    if (isCredentialField(f) || seen.has(f.name)) continue;
    seen.add(f.name);
    out.push({ name: f.name, label: fieldLabel(f), subType: f.subType });
  }
  return out;
}

function defaultGridOf(obj: MetaObject): string | undefined {
  const grids = (obj.layouts() as MetaLayout[]).filter((l) => l.subType === LAYOUT_SUBTYPE_DATA_GRID);
  const picked = grids.find((l) => (l.name || "default") === "default") ?? grids[0];
  return picked === undefined ? undefined : picked.name || "default";
}

function buildObjectInfo(qualifier: string, obj: MetaObject, root: MetaRoot): ScreensObjectInfo {
  const projection = isProjection(obj);
  const appendOnly = isAppendOnlyObject(obj);
  const pk = pkInfoOf(obj);
  const pkField = pk?.fieldName ?? DEFAULT_ID_FIELD;
  const pkType = subTypeToTsType(pk?.fieldSubType ?? "long");
  const basePath = restPath(obj);
  const seg = basePath.startsWith("/") ? basePath.slice(1) : basePath;
  const singleCollectionSegment = seg.includes("/") ? undefined : seg;
  const gridName = defaultGridOf(obj);

  const surfaceFields = flatSurfaceFields(obj).filter((f) => !isCredentialField(f));
  const enumFields: { readonly name: string; readonly values: readonly string[] }[] = [];
  for (const f of surfaceFields) {
    if (f.subType !== FIELD_SUBTYPE_ENUM) continue;
    const vals = enumValues(f);
    if (vals !== undefined && vals.length > 0) enumFields.push({ name: f.name, values: vals });
  }

  const actionsMap = new Map<string, Set<string>>();
  if (!projection) {
    actionsMap.set("create", new Set());
    if (!appendOnly) {
      actionsMap.set("update", new Set(["stale_write"]));
      actionsMap.set("delete", new Set());
    }
    for (const tr of entityTransitions(obj)) {
      if (!actionsMap.has(tr.name)) actionsMap.set(tr.name, new Set());
    }
    const lineage = entityLineage(obj);
    for (const op of modelOperations(root)) {
      if (op.subType !== OPERATION_SUBTYPE_COMMAND) continue;
      const target = operationTarget(op);
      if (target === undefined || !lineage.includes(target)) continue;
      const errs = actionsMap.get(op.name) ?? new Set<string>();
      for (const code of stringArrayAttr(op, OPERATION_ATTR_ERRORS)) errs.add(code);
      actionsMap.set(op.name, errs);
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
    actions: [...actionsMap.entries()].map(([name, errs]) => ({
      name,
      errors: [...errs].sort(),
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
  if (place.kind === "list") return crudPermission(obj, "list");
  if (place.kind === "view") return crudPermission(obj, "get");
  if (place.kind === "create") return crudPermission(obj, "create");
  return crudPermission(obj, "update");
}

/**
 * Resolve one declared `@opens` entry string of `ownerName` to the canonical `ScreenPlace.name`
 * among `writtenTargets` (which came directly from `screenMap(root).arrows`).
 */
function matchDeclaredOpen(rawTarget: string, writtenTargets: readonly string[]): string | undefined {
  if (writtenTargets.includes(rawTarget)) return rawTarget;
  // Qualified ref `pkg::Name` matching bare `Name`, or bare matching qualified `pkg::Name`.
  const bare = rawTarget.includes("::") ? rawTarget.split("::").pop()! : rawTarget;
  const byBare = writtenTargets.find((t) => t === bare || t.endsWith(`::${bare}`));
  return byBare;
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

  const objectInfosByQualifier = new Map<string, ScreensObjectInfo>();
  for (const [qual, obj] of objectsByQualifier) {
    objectInfosByQualifier.set(qual, buildObjectInfo(qual, obj, root));
  }

  // Outgoing arrows from `screenMap(root)`, grouped by source place.
  const outgoingAll = new Map<string, string[]>();
  const outgoingWritten = new Map<string, string[]>();
  const incomingTargets = new Set<string>();
  for (const arrow of map.arrows) {
    incomingTargets.add(arrow.to);
    const list = outgoingAll.get(arrow.from) ?? [];
    if (!list.includes(arrow.to)) list.push(arrow.to);
    outgoingAll.set(arrow.from, list);
    if (arrow.kind === "written") {
      const wlist = outgoingWritten.get(arrow.from) ?? [];
      if (!wlist.includes(arrow.to)) wlist.push(arrow.to);
      outgoingWritten.set(arrow.from, wlist);
    }
  }

  // Step parents (places that own nested step children).
  const stepParents = new Set<string>();
  for (const p of map.places) {
    if (p.parent !== null) stepParents.add(p.parent);
  }

  // App clients (`app.client @shell`) -> frames.
  const clients = collectAppClients(root);
  const framePlaceSet = new Set<string>();
  const clientsByFrame = new Map<string, string[]>();
  const clientFrames: Record<string, string> = {};
  for (const c of clients) {
    const matched = placeByName.has(c.shell)
      ? c.shell
      : map.places.find((p) => p.kind === "page" && p.name.endsWith(`::${c.shell}`))?.name;
    if (matched === undefined) continue;
    framePlaceSet.add(matched);
    clientFrames[c.clientName] = matched;
    const list = clientsByFrame.get(matched) ?? [];
    list.push(c.clientName);
    clientsByFrame.set(matched, list);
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
      if (addressable) {
        defaultPath = `/p/${encodeURIComponent(p.name)}`;
      }
      if (!isFrame) {
        reachableDerivedPlaces = reachableDerivedOf(p.name);
      }
    }

    const info: ScreensPlaceInfo = {
      name: p.name,
      kind: p.kind,
      title: p.title,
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
    const declared = stringArrayAttr(node, PLACE_ATTR_OPENS);
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const raw of declared) {
      const resolved = matchDeclaredOpen(raw, writtenTargets);
      if (resolved !== undefined && !seen.has(resolved)) {
        seen.add(resolved);
        ordered.push(resolved);
      }
    }
    for (const fallback of writtenTargets) {
      if (!seen.has(fallback)) {
        seen.add(fallback);
        ordered.push(fallback);
      }
    }
    return ordered;
  }

  function buildMenuTree(placeName: string, trail: ReadonlySet<string>): ScreensMenuNode[] {
    const children: ScreensMenuNode[] = [];
    for (const targetName of orderedOpensOf(placeName)) {
      if (trail.has(targetName)) continue;
      const info = placeInfoByName.get(targetName);
      if (info === undefined || info.kind === "step") continue;
      const nextTrail = new Set(trail);
      nextTrail.add(targetName);
      // Only a written top-level page without steps can act as a menu section opening sub-entries.
      const subItems =
        info.kind === "page" && !info.hasSteps ? buildMenuTree(targetName, nextTrail) : [];
      children.push({
        place: info.name,
        defaultTitle: info.defaultTitle,
        wordKey: info.wordKey,
        hasSteps: info.hasSteps,
        children: subItems,
      });
    }
    return children;
  }

  const frames: ScreensFrameInfo[] = [];
  for (const [framePlace, clientNames] of clientsByFrame) {
    const info = placeInfoByName.get(framePlace)!;
    frames.push({
      framePlace,
      clientNames,
      title: info.defaultTitle,
      items: buildMenuTree(framePlace, new Set([framePlace])),
    });
  }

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

  // Word keys union: all place titles + derived group slots + field/enum/action slots.
  const wordKeySet = new Set<string>();
  for (const p of places) {
    wordKeySet.add(p.wordKey);
    if (p.object !== null && p.group !== null) {
      wordKeySet.add(`${p.object}.${p.group}.title`);
      wordKeySet.add(`${p.object}.${p.group}.description`);
      wordKeySet.add(`${p.object}.${p.group}.empty`);
    }
  }
  const objects = [...objectInfosByQualifier.values()].sort((a, b) =>
    a.qualifier < b.qualifier ? -1 : a.qualifier > b.qualifier ? 1 : 0,
  );
  for (const objInfo of objects) {
    for (const fieldName of objInfo.fieldNames) {
      wordKeySet.add(`${objInfo.qualifier}.${fieldName}.label`);
      wordKeySet.add(`${objInfo.qualifier}.${fieldName}.hint`);
      wordKeySet.add(`${objInfo.qualifier}.${fieldName}.placeholder`);
    }
    for (const ef of objInfo.enumFields) {
      for (const val of ef.values) {
        wordKeySet.add(`${objInfo.qualifier}.${ef.name}.${val}`);
      }
    }
    for (const act of objInfo.actions) {
      wordKeySet.add(`${objInfo.qualifier}.${act.name}.label`);
      wordKeySet.add(`${objInfo.qualifier}.${act.name}.confirm`);
      wordKeySet.add(`${objInfo.qualifier}.${act.name}.done`);
      wordKeySet.add(`${objInfo.qualifier}.${act.name}.pending`);
      for (const err of act.errors) {
        wordKeySet.add(`${objInfo.qualifier}.${act.name}.${err}`);
      }
    }
  }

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
    wordKeys: [...wordKeySet].sort(),
  };
}
