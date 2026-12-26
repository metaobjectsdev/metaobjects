// Places, `@opens` resolution/validation (`ERR_PLACE_UNRESOLVED`), group `@views` place-entry
// resolution, and the screen map accessor (`screenMap(root)`) across the screens vocabulary.
//
// Kept in its own module so place-entry resolution stays isolated from other group-entry kinds.

import type { MetaData } from "../../shared/meta-data.js";
import type { MetaRoot } from "../../shared/meta-root.js";
import { ParseError } from "../../errors.js";
import {
  TYPE_API,
  TYPE_FIELD,
  TYPE_GROUP,
  TYPE_IDENTITY,
  TYPE_OBJECT,
  TYPE_OPERATION,
  TYPE_ORIGIN,
  TYPE_PLACE,
  TYPE_RELATIONSHIP,
  TYPE_SOURCE,
  TYPE_TRANSITION,
  TYPE_VIEW,
} from "../../shared/base-types.js";
import {
  OBJECT_SUBTYPE_ENTITY,
  OBJECT_SUBTYPE_PROJECTION,
  OBJECT_SUBTYPE_REPORT,
} from "../../core/object/object-constants.js";
import { OPERATION_SUBTYPE_COMMAND } from "../../core/api/api-constants.js";
import { TRANSITION_SUBTYPE_ACTION } from "../../core/transition/transition-constants.js";
import { VIEW_SUBTYPE_HOTLINK } from "../view/view-constants.js";
import {
  IDENTITY_ATTR_FIELDS,
  IDENTITY_REFERENCE_ATTR_REFERENCES,
  IDENTITY_SUBTYPE_REFERENCE,
} from "../../core/identity/identity-constants.js";
import {
  ORIGIN_PASSTHROUGH_ATTR_FROM,
  ORIGIN_PASSTHROUGH_ATTR_VIA,
  ORIGIN_SUBTYPE_PASSTHROUGH,
} from "../../persistence/origin/origin-constants.js";
import {
  RELATIONSHIP_ATTR_CARDINALITY,
  RELATIONSHIP_ATTR_OBJECT_REF,
  CARDINALITY_ONE,
} from "../../core/relationship/relationship-constants.js";
import {
  entityLineage,
  entityTransitions,
  operationIsKeyed,
  operationTarget,
  primaryKeyFields,
  projectionBaseEntity,
  resolveObjectOn,
} from "../../core/transition/lifecycle.js";
import {
  effectivePackageOf,
  ownerCandidateKeys,
  resolveObjectRef,
  splitChildTail,
  topLevelNodeOf,
} from "../../naming-refs.js";
import { PACKAGE_SEPARATOR } from "../../shared/structural.js";
import { isMetaObject, isMetaRoot } from "../../shared/node-guards.js";
import { reportShape } from "../../core/reporting/report-shape.js";
import { DOC_ATTR_TITLE } from "../../core/documentation/doc-constants.js";
import {
  ENTITY_SCREEN_GROUP_NAMES,
  GROUP_NAME_CREATE,
  GROUP_NAME_LIST,
  GROUP_NAME_UPDATE,
  GROUP_NAME_VIEW,
  GROUP_SUBTYPE_VIEWS,
  PLACE_ATTR_OPENS,
  PLACE_SUBTYPE_PAGE,
  PROJECTION_SCREEN_GROUP_NAMES,
  STANDARD_GROUP_NAMES,
} from "./screens-constants.js";
import { groupViews } from "./group-views.js";

/** The kind of a place on the screen map. */
export type ScreenPlaceKind = "page" | "step" | "list" | "view" | "create" | "update";

/** The kind of a derived screen group. */
type DerivedScreenKind = "list" | "view" | "create" | "update";

/** Whether an arrow is derived for free from the model or explicitly written. */
export type ScreenArrowKind = "free" | "written";

/** One place on the screen map. */
export interface ScreenPlace {
  /** Place name: written place name (`"today"`, `"importUpload"`) or derived (`"Order.list"`, `"Order.brief"`). */
  readonly name: string;
  /** Kind of place (`"page"`, `"step"`, `"list"`, `"view"`, `"create"`, `"update"`). */
  readonly kind: ScreenPlaceKind;
  /** Human label from `@title`, or `null` when absent. */
  readonly title: string | null;
  /** Parent written place name for a nested step, else `null`. */
  readonly parent: string | null;
  /** Owning object name for a derived place, else `null`. */
  readonly object: string | null;
  /** Group name for a derived place (`"list"`, `"view"`, `"create"`, `"update"`, or an extra screen group), else `null`. */
  readonly group: string | null;
}

/** One directed move between two places on the screen map. */
export interface ScreenArrow {
  /** Source place name. */
  readonly from: string;
  /** Target place name. */
  readonly to: string;
  /** `"free"` when derived from the model, `"written"` when authored via `@opens` or a group place entry. */
  readonly kind: ScreenArrowKind;
}

/** The complete screen map of a loaded model, in canonical fixed order. */
export interface ScreenMap {
  readonly places: readonly ScreenPlace[];
  readonly arrows: readonly ScreenArrow[];
}

const BUILTIN_OBJECT_ACTIONS = new Set<string>(["create", "update", "delete"]);
const STANDARD_GROUP_SET = new Set<string>(STANDARD_GROUP_NAMES);

function isViewsGroup(node: MetaData): boolean {
  return node.type === TYPE_GROUP && node.subType === GROUP_SUBTYPE_VIEWS;
}

function isPlacePage(node: MetaData): boolean {
  return node.type === TYPE_PLACE && node.subType === PLACE_SUBTYPE_PAGE;
}

function stringAttr(node: MetaData, attr: string): string | undefined {
  const v = node.attr(attr);
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function stringArrayAttr(node: MetaData, attr: string): string[] {
  const v = node.attr(attr);
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string");
}

/** Ordinal code-unit comparator (matches ASCII/Unicode lexicographic order across every port). */
function cmpOrdinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Whether `obj` is a drawn object: a concrete (non-abstract) `object.entity` or
 * `object.projection` that has at least one effective `source.*` (ADR-0039 resolving).
 */
export function isDrawnObject(obj: MetaData): boolean {
  if (obj.type !== TYPE_OBJECT) return false;
  if (obj.subType !== OBJECT_SUBTYPE_ENTITY && obj.subType !== OBJECT_SUBTYPE_PROJECTION) {
    return false;
  }
  if (obj.isAbstract) return false;
  return obj.children().some((c) => c.type === TYPE_SOURCE);
}

function allowedBaseScreenKinds(subType: string): readonly DerivedScreenKind[] {
  if (subType === OBJECT_SUBTYPE_ENTITY) return ENTITY_SCREEN_GROUP_NAMES;
  if (subType === OBJECT_SUBTYPE_PROJECTION) return PROJECTION_SCREEN_GROUP_NAMES;
  return [];
}

/**
 * If a non-reserved `group.views` extends (directly or transitively) one of the allowed
 * screen groups (`list`, `view`, `create`, `update`), return that screen kind; otherwise
 * `undefined` (meaning the group is a section, not a screen).
 */
function extraScreenGroupKind(
  group: MetaData,
  allowed: ReadonlySet<string>,
): DerivedScreenKind | undefined {
  if (STANDARD_GROUP_SET.has(group.name)) return undefined;
  const visited = new Set<MetaData>([group]);
  let cur: MetaData | undefined = group.superData;
  while (cur !== undefined && !visited.has(cur)) {
    visited.add(cur);
    if (cur.type !== TYPE_GROUP) return undefined;
    if (allowed.has(cur.name)) return cur.name as DerivedScreenKind;
    cur = cur.superData;
  }
  return undefined;
}

interface DerivedPlaceInfo {
  readonly groupName: string;
  readonly screenKind: DerivedScreenKind;
  readonly placeName: string;
  readonly groupNode: MetaData | undefined;
}

interface WrittenPlaceInfo {
  readonly node: MetaData;
  readonly name: string;
  readonly parentName: string | null;
  readonly topLevel: MetaData;
  readonly pkg: string;
}

interface PlaceIndex {
  readonly root: MetaData;
  readonly drawnObjects: readonly MetaData[];
  readonly objectQualifier: Map<MetaData, string>;
  readonly derivedByObject: Map<MetaData, readonly DerivedPlaceInfo[]>;
  readonly writtenPlaces: readonly WrittenPlaceInfo[];
  readonly writtenByNode: Map<MetaData, WrittenPlaceInfo>;
  readonly topLevelWrittenByKey: Map<string, WrittenPlaceInfo>;
  readonly commands: readonly MetaData[];
}

function buildPlaceIndex(root: MetaData): PlaceIndex {
  const topLevel = root.ownChildren();
  const objects = topLevel.filter((c) => c.type === TYPE_OBJECT);
  const drawnObjects = objects.filter(isDrawnObject);

  // Use bare object name unless two drawn objects across packages share a short name.
  const objNameCounts = new Map<string, number>();
  for (const obj of drawnObjects) {
    objNameCounts.set(obj.name, (objNameCounts.get(obj.name) ?? 0) + 1);
  }
  const objectQualifier = new Map<MetaData, string>();
  for (const obj of drawnObjects) {
    objectQualifier.set(
      obj,
      (objNameCounts.get(obj.name) ?? 0) > 1 ? obj.resolutionKey() : obj.name,
    );
  }

  const derivedByObject = new Map<MetaData, readonly DerivedPlaceInfo[]>();
  for (const obj of drawnObjects) {
    const qualifier = objectQualifier.get(obj)!;
    const baseKinds = allowedBaseScreenKinds(obj.subType);
    const allowedSet = new Set<string>(baseKinds);
    const effGroups = obj.children().filter(isViewsGroup);
    const groupByName = new Map<string, MetaData>(effGroups.map((g) => [g.name, g]));

    const list: DerivedPlaceInfo[] = [];
    for (const k of baseKinds) {
      list.push({
        groupName: k,
        screenKind: k,
        placeName: `${qualifier}.${k}`,
        groupNode: groupByName.get(k),
      });
    }
    for (const g of effGroups) {
      const extraKind = extraScreenGroupKind(g, allowedSet);
      if (extraKind !== undefined) {
        list.push({
          groupName: g.name,
          screenKind: extraKind,
          placeName: `${qualifier}.${g.name}`,
          groupNode: g,
        });
      }
    }
    derivedByObject.set(obj, list);
  }

  // Collect all written places (top-level and nested steps recursively).
  const topPlaces = topLevel.filter(isPlacePage);
  const topPlaceNameCounts = new Map<string, number>();
  for (const p of topPlaces) {
    topPlaceNameCounts.set(p.name, (topPlaceNameCounts.get(p.name) ?? 0) + 1);
  }

  const writtenPlaces: WrittenPlaceInfo[] = [];
  const writtenByNode = new Map<MetaData, WrittenPlaceInfo>();
  const topLevelWrittenByKey = new Map<string, WrittenPlaceInfo>();

  function collectPlace(
    node: MetaData,
    parentName: string | null,
    topNode: MetaData,
    pkg: string,
  ): void {
    const name =
      parentName === null && (topPlaceNameCounts.get(node.name) ?? 0) > 1
        ? node.resolutionKey()
        : node.name;
    const info: WrittenPlaceInfo = { node, name, parentName, topLevel: topNode, pkg };
    writtenPlaces.push(info);
    writtenByNode.set(node, info);
    if (parentName === null) {
      topLevelWrittenByKey.set(node.resolutionKey(), info);
    }
    for (const child of node.ownChildren()) {
      if (isPlacePage(child)) {
        collectPlace(child, name, topNode, pkg);
      }
    }
  }

  for (const p of topPlaces) {
    collectPlace(p, null, p, effectivePackageOf(p));
  }

  const commands: MetaData[] = [];
  for (const child of topLevel) {
    if (child.type !== TYPE_API) continue;
    for (const op of child.ownChildren()) {
      if (op.type === TYPE_OPERATION && op.subType === OPERATION_SUBTYPE_COMMAND) {
        commands.push(op);
      }
    }
  }

  return {
    root,
    drawnObjects,
    objectQualifier,
    derivedByObject,
    writtenPlaces,
    writtenByNode,
    topLevelWrittenByKey,
    commands,
  };
}

function resolveWrittenPlace(
  index: PlaceIndex,
  ref: string,
  referrerNode: MetaData,
): WrittenPlaceInfo | undefined {
  if (ref.length === 0) return undefined;
  const { tail } = splitChildTail(ref);
  if (tail.length > 0) return undefined;

  const referrerTop = topLevelNodeOf(referrerNode);
  const referrerPkg = effectivePackageOf(referrerTop);

  // Qualified or relative ref (`pkg::name`, `::name`, `..::name`): top-level lookup only.
  if (ref.includes(PACKAGE_SEPARATOR)) {
    let keys: readonly string[];
    try {
      keys = ownerCandidateKeys(ref, referrerPkg);
    } catch {
      return undefined;
    }
    for (const k of keys) {
      const hit = index.topLevelWrittenByKey.get(k);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }

  // Bare ref:
  // 1. If referrer is inside a top-level place, check steps of that same top-level place first.
  if (isPlacePage(referrerTop)) {
    const localStep = index.writtenPlaces.find(
      (p) => p.parentName !== null && p.topLevel === referrerTop && p.node.name === ref,
    );
    if (localStep !== undefined) return localStep;
  }

  // 2. Top-level places in own package, then root package.
  let keys: readonly string[];
  try {
    keys = ownerCandidateKeys(ref, referrerPkg);
  } catch {
    return undefined;
  }
  for (const k of keys) {
    const hit = index.topLevelWrittenByKey.get(k);
    if (hit !== undefined) return hit;
  }

  // 3. Nested steps in own package, then root package.
  if (referrerPkg !== "") {
    const samePkgStep = index.writtenPlaces.find(
      (p) => p.parentName !== null && p.pkg === referrerPkg && p.node.name === ref,
    );
    if (samePkgStep !== undefined) return samePkgStep;
  }
  return index.writtenPlaces.find(
    (p) => p.parentName !== null && p.pkg === "" && p.node.name === ref,
  );
}

type PlaceResolution =
  | {
      readonly status: "ok";
      readonly placeName: string;
      /** The object whose derived place this is; absent for a place written by hand. */
      readonly object?: MetaData;
      readonly screenKind?: DerivedScreenKind;
    }
  | { readonly status: "ok-abstract-template" }
  | { readonly status: "abstract"; readonly objectName: string }
  | { readonly status: "no-store"; readonly objectName: string }
  | { readonly status: "no-group"; readonly objectName: string; readonly groupName: string }
  | { readonly status: "missing" };

function resolveDerivedPlace(
  index: PlaceIndex,
  ref: string,
  referrerNode: MetaData,
): PlaceResolution {
  const { owner, tail } = splitChildTail(ref);
  if (!tail.startsWith(".")) return { status: "missing" };
  const groupName = tail.slice(1);
  if (groupName.length === 0 || groupName.includes(".")) return { status: "missing" };

  const referrerPkg = effectivePackageOf(topLevelNodeOf(referrerNode));
  const bound = resolveObjectRef(index.root, owner, referrerPkg);
  const obj = bound.node;
  if (obj === undefined) return { status: "missing" };
  if (obj.isAbstract) return { status: "abstract", objectName: obj.name };
  if (!isDrawnObject(obj)) return { status: "no-store", objectName: obj.name };

  const derived = index.derivedByObject.get(obj) ?? [];
  const hit = derived.find((d) => d.groupName === groupName);
  if (hit !== undefined) {
    return { status: "ok", placeName: hit.placeName, object: obj, screenKind: hit.screenKind };
  }
  return { status: "no-group", objectName: obj.name, groupName };
}

function shortFormMatchesAbstractObject(obj: MetaData, groupName: string): boolean {
  const baseKinds = allowedBaseScreenKinds(obj.subType);
  if (baseKinds.length === 0) return false;
  const allowedSet = new Set<string>(baseKinds);
  if (allowedSet.has(groupName)) return true;
  for (const child of obj.children()) {
    if (isViewsGroup(child) && child.name === groupName) {
      if (extraScreenGroupKind(child, allowedSet) !== undefined) return true;
    }
  }
  return false;
}

function resolveOpensTarget(
  index: PlaceIndex,
  ref: string,
  referrerNode: MetaData,
  shortFormOwner: MetaData | undefined,
): PlaceResolution {
  if (ref.length === 0) return { status: "missing" };
  const { tail } = splitChildTail(ref);
  if (tail.length > 0) {
    return resolveDerivedPlace(index, ref, referrerNode);
  }

  // On a link view (`view.hotlink`), short form (`view`, `list`, `create`, `update`, or an
  // extra screen group) means a place of the owning object.
  if (shortFormOwner !== undefined && !ref.includes(PACKAGE_SEPARATOR)) {
    if (isDrawnObject(shortFormOwner)) {
      const derived = index.derivedByObject.get(shortFormOwner) ?? [];
      const hit = derived.find((d) => d.groupName === ref);
      if (hit !== undefined) {
        return { status: "ok", placeName: hit.placeName, object: shortFormOwner, screenKind: hit.screenKind };
      }
    } else if (shortFormOwner.isAbstract && shortFormMatchesAbstractObject(shortFormOwner, ref)) {
      return { status: "ok-abstract-template" };
    }
  }

  const written = resolveWrittenPlace(index, ref, referrerNode);
  if (written !== undefined) return { status: "ok", placeName: written.name };
  return { status: "missing" };
}

function formatUnresolvedMessage(
  carrier: string,
  target: string,
  res: Exclude<PlaceResolution, { status: "ok" | "ok-abstract-template" }>,
): string {
  switch (res.status) {
    case "abstract":
      return `${carrier} opens "${target}", which does not resolve — "${res.objectName}" is abstract and has no places`;
    case "no-store":
      return `${carrier} opens "${target}", which does not resolve — "${res.objectName}" has no store and has no places`;
    case "no-group":
      return `${carrier} opens "${target}", which does not resolve — "${res.objectName}" has no place "${res.groupName}"`;
    case "missing":
      return `${carrier} opens "${target}", which does not resolve to any place`;
  }
}

/**
 * Whether `obj` already owns a field, relationship, group or action named `entry`.
 * Per section 3.1, an object's own names always win over a written place name.
 */
function objectHasOwnNamedMember(
  index: PlaceIndex,
  obj: MetaData,
  entry: string,
): boolean {
  if (obj.subType === OBJECT_SUBTYPE_REPORT && isMetaRoot(index.root) && isMetaObject(obj)) {
    try {
      const shape = reportShape(obj, index.root);
      if (shape.fields.some((f) => f.name === entry)) return true;
    } catch {
      // Malformed report is diagnosed by validateReporting.
    }
  }

  for (const child of obj.children()) {
    if (
      (child.type === TYPE_FIELD ||
        child.type === TYPE_RELATIONSHIP ||
        child.type === TYPE_GROUP) &&
      child.name === entry
    ) {
      return true;
    }
  }

  if (obj.subType === OBJECT_SUBTYPE_ENTITY) {
    if (BUILTIN_OBJECT_ACTIONS.has(entry)) return true;
    for (const tr of entityTransitions(obj)) {
      if (tr.name === entry) return true;
    }
    const lineage = entityLineage(obj);
    for (const op of index.commands) {
      if (op.name !== entry) continue;
      const target = operationTarget(op);
      if (target !== undefined && lineage.includes(target)) return true;
    }
  }

  return false;
}

/**
 * Dedicated resolver for a place name written as an entry of a group's `@views`.
 *
 * Looked up ONLY when the owning object has no field, relationship, group or action of that
 * name (so a place name never clashes with or shadows an object member). Kept in its own
 * function so it composes cleanly alongside other group-entry kinds.
 */
export function resolveGroupPlaceEntry(
  root: MetaData,
  obj: MetaData,
  entry: string,
): MetaData | undefined {
  return resolveGroupPlace(root, obj, entry)?.node;
}

/** The name `open` takes for the written place a group entry names, when it names one. */
export function groupPlaceName(root: MetaData, obj: MetaData, entry: string): string | undefined {
  return resolveGroupPlace(root, obj, entry)?.name;
}

function resolveGroupPlace(root: MetaData, obj: MetaData, entry: string): WrittenPlaceInfo | undefined {
  if (entry.length === 0 || entry.includes(".")) return undefined;
  const index = buildPlaceIndex(root);
  if (objectHasOwnNamedMember(index, obj, entry)) return undefined;
  return resolveWrittenPlace(index, entry, obj);
}

/**
 * Load-time validation for places and `@opens` (`ERR_PLACE_UNRESOLVED`):
 *   - `place.page` `@opens` (top-level and nested steps)
 *   - `view.hotlink` `@opens` (with short-form support for owning object's places)
 *   - `operation.command` `@opens`
 *   - `transition.action` `@opens`
 */
export function validatePlaces(root: MetaData): ParseError[] {
  const index = buildPlaceIndex(root);
  const errors: ParseError[] = [];
  const reportedViews = new Set<MetaData>();

  function checkHotlink(view: MetaData, owner: MetaData | undefined, carrier: string): void {
    if (reportedViews.has(view)) return;
    const target = view.attr(PLACE_ATTR_OPENS);
    if (typeof target !== "string") return;
    const res = resolveOpensTarget(index, target, view, owner);
    if (res.status !== "ok" && res.status !== "ok-abstract-template") {
      reportedViews.add(view);
      errors.push(
        new ParseError(formatUnresolvedMessage(carrier, target, res), {
          code: "ERR_PLACE_UNRESOLVED",
          source: view.source,
        }),
      );
    }
  }

  function checkPlace(place: MetaData): void {
    const carrier = `place "${place.name}"`;
    for (const target of stringArrayAttr(place, PLACE_ATTR_OPENS)) {
      const res = resolveOpensTarget(index, target, place, undefined);
      if (res.status !== "ok" && res.status !== "ok-abstract-template") {
        errors.push(
          new ParseError(formatUnresolvedMessage(carrier, target, res), {
            code: "ERR_PLACE_UNRESOLVED",
            source: place.source,
          }),
        );
      }
    }
    for (const child of place.ownChildren()) {
      if (isPlacePage(child)) checkPlace(child);
    }
  }

  // 1. Written places (top-level and nested steps).
  for (const child of root.ownChildren()) {
    if (isPlacePage(child)) checkPlace(child);
  }

  // 2. Objects' own fields -> view.hotlink @opens and transition.action @opens.
  for (const obj of root.ownChildren()) {
    if (obj.type !== TYPE_OBJECT) continue;
    for (const field of obj.ownChildren()) {
      if (field.type !== TYPE_FIELD) continue;
      for (const child of field.ownChildren()) {
        if (child.type === TYPE_VIEW && child.subType === VIEW_SUBTYPE_HOTLINK) {
          checkHotlink(child, obj, `view "${field.name}.${child.name}" on "${obj.name}"`);
        } else if (child.type === TYPE_TRANSITION && child.subType === TRANSITION_SUBTYPE_ACTION) {
          const target = child.attr(PLACE_ATTR_OPENS);
          if (typeof target === "string") {
            const res = resolveOpensTarget(index, target, child, undefined);
            if (res.status !== "ok" && res.status !== "ok-abstract-template") {
              errors.push(
                new ParseError(
                  formatUnresolvedMessage(
                    `transition "${child.name}" on "${obj.name}.${field.name}"`,
                    target,
                    res,
                  ),
                  { code: "ERR_PLACE_UNRESOLVED", source: child.source },
                ),
              );
            }
          }
        }
      }
    }
  }

  // 3. Top-level fields -> view.hotlink @opens.
  for (const field of root.ownChildren()) {
    if (field.type !== TYPE_FIELD) continue;
    for (const child of field.ownChildren()) {
      if (child.type === TYPE_VIEW && child.subType === VIEW_SUBTYPE_HOTLINK) {
        checkHotlink(child, undefined, `view "${field.name}.${child.name}"`);
      }
    }
  }

  // 4. APIs -> operation.command @opens.
  for (const api of root.ownChildren()) {
    if (api.type !== TYPE_API) continue;
    for (const op of api.ownChildren()) {
      if (op.type !== TYPE_OPERATION || op.subType !== OPERATION_SUBTYPE_COMMAND) continue;
      const target = op.attr(PLACE_ATTR_OPENS);
      if (typeof target === "string") {
        const res = resolveOpensTarget(index, target, op, undefined);
        if (res.status !== "ok" && res.status !== "ok-abstract-template") {
          errors.push(
            new ParseError(
              formatUnresolvedMessage(`operation "${op.name}" on "${api.name}"`, target, res),
              { code: "ERR_PLACE_UNRESOLVED", source: op.source },
            ),
          );
        }
      }
    }
  }

  // 5. Drawn objects' effective link views: an inherited short-form @opens must name a
  // place of each drawn object that inherits it.
  for (const obj of index.drawnObjects) {
    for (const field of obj.children()) {
      if (field.type !== TYPE_FIELD) continue;
      for (const child of field.children()) {
        if (child.type === TYPE_VIEW && child.subType === VIEW_SUBTYPE_HOTLINK) {
          checkHotlink(child, obj, `view "${field.name}.${child.name}" on "${obj.name}"`);
        }
      }
    }
  }

  return errors;
}

/**
 * Derive the object whose record place is the target of a `view.hotlink` without `@opens` (section 4.3):
 *   - object's key field -> this object's `view` place
 *   - reference field (`identity.reference`) -> referenced drawn object's `view` place
 *   - joined field (`origin.passthrough` with `@via`, or `@from` another entity) -> that drawn object's `view` place
 *   - anything else -> `undefined` (external URL; not an arrow of the map)
 */
function derivedHotlinkTarget(
  obj: MetaData,
  field: MetaData,
): MetaData | undefined {
  // 1. Key field -> this object's record.
  if (primaryKeyFields(obj).includes(field.name)) {
    return obj;
  }

  // 2. Reference to another object (`identity.reference`).
  for (const child of obj.children()) {
    if (child.type !== TYPE_IDENTITY || child.subType !== IDENTITY_SUBTYPE_REFERENCE) continue;
    const fields = stringArrayAttr(child, IDENTITY_ATTR_FIELDS);
    if (!fields.includes(field.name)) continue;
    const refStr = stringAttr(child, IDENTITY_REFERENCE_ATTR_REFERENCES);
    if (refStr === undefined) continue;
    const targetObj = resolveObjectOn(child, refStr);
    if (targetObj !== undefined && isDrawnObject(targetObj)) {
      return targetObj;
    }
  }

  // 3. Field read through a relationship (`origin.passthrough`).
  for (const child of field.children()) {
    if (child.type !== TYPE_ORIGIN || child.subType !== ORIGIN_SUBTYPE_PASSTHROUGH) continue;
    const fromRef = stringAttr(child, ORIGIN_PASSTHROUGH_ATTR_FROM);
    if (fromRef === undefined) continue;
    const targetObj = resolveObjectOn(child, fromRef);
    if (targetObj === undefined || !isDrawnObject(targetObj)) continue;
    const hasVia = stringAttr(child, ORIGIN_PASSTHROUGH_ATTR_VIA) !== undefined;
    if (hasVia) {
      return targetObj;
    }
    const baseOfProjection =
      obj.subType === OBJECT_SUBTYPE_PROJECTION ? projectionBaseEntity(obj) : undefined;
    if (targetObj !== obj && targetObj !== baseOfProjection) {
      return targetObj;
    }
  }

  return undefined;
}

/** Where a link, or an action's `@opens`, goes. */
export interface PlaceTarget {
  readonly place: string;
  /** The object whose place it is; absent for a page or step written by hand. */
  readonly object?: MetaData;
  /** Which of the object's screens it is: only `view` and `update` screens carry a key. */
  readonly screenKind?: "list" | "view" | "create" | "update";
}

/**
 * Where a `view.hotlink` on `field` of `obj` goes: its `@opens`, or the target its field
 * derives (section 4.3). `undefined` means the field's value is itself the address.
 */
export function hotlinkPlaceTarget(
  root: MetaData,
  obj: MetaData,
  field: MetaData,
  view: MetaData,
): PlaceTarget | undefined {
  const explicit = stringAttr(view, PLACE_ATTR_OPENS);
  if (explicit !== undefined) return toPlaceTarget(resolveOpensTarget(buildPlaceIndex(root), explicit, view, obj));
  const target = derivedHotlinkTarget(obj, field);
  if (target === undefined) return undefined;
  const placeName = viewPlaceName(buildPlaceIndex(root), target);
  return { place: placeName, object: target, screenKind: GROUP_NAME_VIEW };
}

/** Where the `@opens` of an operation or a transition goes; `undefined` when it names none. */
export function actionPlaceTarget(root: MetaData, action: MetaData): PlaceTarget | undefined {
  const opens = stringAttr(action, PLACE_ATTR_OPENS);
  if (opens === undefined) return undefined;
  return toPlaceTarget(resolveOpensTarget(buildPlaceIndex(root), opens, action, undefined));
}

/** The name of the derived place an object's group makes (`list`, `view`, ...), when it has one. */
export function derivedPlaceName(root: MetaData, obj: MetaData, groupName: string): string | undefined {
  return buildPlaceIndex(root).derivedByObject.get(obj)?.find((d) => d.groupName === groupName)?.placeName;
}

function toPlaceTarget(res: PlaceResolution): PlaceTarget | undefined {
  if (res.status !== "ok") return undefined;
  return {
    place: res.placeName,
    ...(res.object !== undefined ? { object: res.object } : {}),
    ...(res.screenKind !== undefined ? { screenKind: res.screenKind } : {}),
  };
}

function viewPlaceName(index: PlaceIndex, obj: MetaData): string {
  return `${index.objectQualifier.get(obj)!}.${GROUP_NAME_VIEW}`;
}

/**
 * Return the complete screen map (all places and all arrows, free and written) of `root`,
 * in one canonical fixed order:
 *   - `places` sorted by `name` (ordinal)
 *   - `arrows` deduplicated by `(from, to, kind)`, with no self-loops, sorted by `(from, to, kind)` (ordinal)
 */
export function screenMap(root: MetaData): ScreenMap {
  const index = buildPlaceIndex(root);
  const places: ScreenPlace[] = [];
  const arrowSet = new Map<string, ScreenArrow>();

  function addArrow(from: string, to: string, kind: ScreenArrowKind): void {
    if (from === to) return;
    const key = `${from}\0${to}\0${kind}`;
    if (!arrowSet.has(key)) {
      arrowSet.set(key, { from, to, kind });
    }
  }

  // 1. Written places (top-level pages and nested steps) + their free first-step & written @opens arrows.
  for (const wp of index.writtenPlaces) {
    places.push({
      name: wp.name,
      kind: wp.parentName === null ? "page" : "step",
      title: stringAttr(wp.node, DOC_ATTR_TITLE) ?? null,
      parent: wp.parentName,
      object: null,
      group: null,
    });

    // Free arrow (section 6.1 / 6.3): a page's first step.
    const firstStep = wp.node.ownChildren().find(isPlacePage);
    if (firstStep !== undefined) {
      const stepInfo = index.writtenByNode.get(firstStep);
      if (stepInfo !== undefined) {
        addArrow(wp.name, stepInfo.name, "free");
      }
    }

    // Written arrows (section 6.3): the place's @opens.
    for (const target of stringArrayAttr(wp.node, PLACE_ATTR_OPENS)) {
      const res = resolveOpensTarget(index, target, wp.node, undefined);
      if (res.status === "ok") {
        addArrow(wp.name, res.placeName, "written");
      }
    }
  }

  // 2. Derived places of drawn objects + free & written arrows.
  for (const obj of index.drawnObjects) {
    const qualifier = index.objectQualifier.get(obj)!;
    const derived = index.derivedByObject.get(obj) ?? [];
    const listPlace = `${qualifier}.${GROUP_NAME_LIST}`;
    const viewPlace = `${qualifier}.${GROUP_NAME_VIEW}`;
    const createPlace = `${qualifier}.${GROUP_NAME_CREATE}`;
    const updatePlace = `${qualifier}.${GROUP_NAME_UPDATE}`;
    const isEntity = obj.subType === OBJECT_SUBTYPE_ENTITY;

    const listedActions = new Map<string, Set<string>>();

    for (const dp of derived) {
      places.push({
        name: dp.placeName,
        kind: dp.screenKind,
        title: dp.groupNode !== undefined ? (stringAttr(dp.groupNode, DOC_ATTR_TITLE) ?? null) : null,
        parent: null,
        object: qualifier,
        group: dp.groupName,
      });

      // Standard free arrows (section 6.3 rows 1-5).
      if (dp.screenKind === GROUP_NAME_LIST) {
        addArrow(dp.placeName, viewPlace, "free");
        if (isEntity) addArrow(dp.placeName, createPlace, "free");
      } else if (dp.screenKind === GROUP_NAME_VIEW && isEntity) {
        addArrow(dp.placeName, updatePlace, "free");
        addArrow(dp.placeName, listPlace, "free");
      } else if (
        (dp.screenKind === GROUP_NAME_CREATE || dp.screenKind === GROUP_NAME_UPDATE) &&
        isEntity
      ) {
        addArrow(dp.placeName, viewPlace, "free");
      }

      // The group's entries with nested sections expanded in place:
      //   - link views inside list and record screens (section 4.3, section 6.3 rows 6 & 12,
      //     section 10: grid and record generators read link views; create/update forms take input)
      //   - relationship entries (row 7) and place button entries (row 14) of an explicit group
      const drawsLinks =
        dp.screenKind === GROUP_NAME_LIST || dp.screenKind === GROUP_NAME_VIEW;
      const actions = new Set<string>();
      listedActions.set(dp.placeName, actions);
      for (const entry of groupViews(obj, dp.groupName)) {
        const view = entry.view;
        if (drawsLinks && view !== undefined && view.subType === VIEW_SUBTYPE_HOTLINK) {
          const explicitOpens = stringAttr(view, PLACE_ATTR_OPENS);
          if (explicitOpens !== undefined) {
            const res = resolveOpensTarget(index, explicitOpens, view, obj);
            if (res.status === "ok") {
              addArrow(dp.placeName, res.placeName, "written");
            }
          } else if (entry.field !== undefined) {
            const derivedTarget = derivedHotlinkTarget(obj, entry.field);
            if (derivedTarget !== undefined) {
              addArrow(dp.placeName, viewPlaceName(index, derivedTarget), "free");
            }
          }
        }

        const rel = entry.relationship;
        if (entry.kind === "action") {
          actions.add(entry.text);
        } else if (rel !== undefined) {
          const targetRef = stringAttr(rel, RELATIONSHIP_ATTR_OBJECT_REF);
          if (targetRef === undefined) continue;
          const targetObj = resolveObjectOn(rel, targetRef);
          if (targetObj === undefined || !isDrawnObject(targetObj)) continue;
          const targetQual = index.objectQualifier.get(targetObj)!;
          const isOne = rel.attr(RELATIONSHIP_ATTR_CARDINALITY) === CARDINALITY_ONE;
          if (!isOne) {
            addArrow(dp.placeName, `${targetQual}.${GROUP_NAME_VIEW}`, "free");
            addArrow(dp.placeName, `${targetQual}.${GROUP_NAME_LIST}`, "free");
          } else if (
            dp.screenKind !== GROUP_NAME_CREATE &&
            dp.screenKind !== GROUP_NAME_UPDATE
          ) {
            addArrow(dp.placeName, `${targetQual}.${GROUP_NAME_VIEW}`, "free");
          }
        } else if (
          dp.groupNode !== undefined &&
          entry.kind === "unresolved" &&
          !entry.text.includes(".") &&
          !objectHasOwnNamedMember(index, obj, entry.text)
        ) {
          const written = resolveWrittenPlace(index, entry.text, obj);
          if (written !== undefined) {
            addArrow(dp.placeName, written.name, "written");
          }
        }
      }
    }

    // Action @opens arrows (section 6.3 row 13) on drawn entities.
    if (isEntity) {
      // Transitions on this entity (own and inherited via extends).
      for (const tr of entityTransitions(obj)) {
        const opens = stringAttr(tr, PLACE_ATTR_OPENS);
        if (opens === undefined) continue;
        const res = resolveOpensTarget(index, opens, tr, undefined);
        if (res.status !== "ok") continue;
        for (const dp of derived) {
          if (dp.screenKind === GROUP_NAME_VIEW || listedActions.get(dp.placeName)!.has(tr.name)) {
            addArrow(dp.placeName, res.placeName, "written");
          }
        }
      }

      // Commands targeting this entity (or any entity in its lineage).
      const lineage = entityLineage(obj);
      for (const op of index.commands) {
        const opens = stringAttr(op, PLACE_ATTR_OPENS);
        if (opens === undefined) continue;
        const target = operationTarget(op);
        if (target === undefined || !lineage.includes(target)) continue;
        const res = resolveOpensTarget(index, opens, op, undefined);
        if (res.status !== "ok") continue;
        const defaultKind: DerivedScreenKind = operationIsKeyed(op)
          ? GROUP_NAME_VIEW
          : GROUP_NAME_LIST;
        for (const dp of derived) {
          if (dp.screenKind === defaultKind || listedActions.get(dp.placeName)!.has(op.name)) {
            addArrow(dp.placeName, res.placeName, "written");
          }
        }
      }
    }
  }

  places.sort((a, b) => cmpOrdinal(a.name, b.name));
  const arrows = [...arrowSet.values()].sort(
    (a, b) =>
      cmpOrdinal(a.from, b.from) || cmpOrdinal(a.to, b.to) || cmpOrdinal(a.kind, b.kind),
  );

  return { places, arrows };
}
