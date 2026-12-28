// Runtime places, arrows, menus, and permissions descriptor builder over `MetaModelRead`.
// Mirrors `screenMap(root)` and `screensPlacesModelOf(root)` for browser-side navigation.

import {
  APP_ATTR_SHELL, APP_SUBTYPE_CLIENT, CARDINALITY_ONE, DOC_ATTR_TITLE, ENTITY_SCREEN_GROUP_NAMES,
  GROUP_NAME_CREATE, GROUP_NAME_LIST, GROUP_NAME_UPDATE, GROUP_NAME_VIEW,
  GROUP_SUBTYPE_VIEWS, IDENTITY_ATTR_FIELDS, IDENTITY_REFERENCE_ATTR_REFERENCES,
  IDENTITY_SUBTYPE_REFERENCE, OBJECT_SUBTYPE_ENTITY, OBJECT_SUBTYPE_PROJECTION,
  OPERATION_SUBTYPE_COMMAND, ORIGIN_PASSTHROUGH_ATTR_FROM, ORIGIN_PASSTHROUGH_ATTR_VIA, ORIGIN_SUBTYPE_PASSTHROUGH,
  PLACE_ATTR_OPENS, PROJECTION_SCREEN_GROUP_NAMES, RELATIONSHIP_ATTR_CARDINALITY,
  RELATIONSHIP_ATTR_OBJECT_REF, STANDARD_GROUP_NAMES, VIEW_SUBTYPE_HOTLINK,
} from "@metaobjectsdev/metadata/constants";
import type { MetaFieldRead, MetaModelRead, MetaPlaceRead, MetaRead } from "../meta-read.js";
import {
  commandIsKeyed, commandTargetOf, crudPermissionFor, findGroup, groupViews, lifecycleTransitionsOf, lineageOf, pkFieldsOf,
  resolveObjectRef, strList,
} from "./group-views.js";
import { buildActionsDescriptor } from "./list-descriptor.js";
import {
  canonicalOpensTarget, derivedPlaceNameFor, isAppendOnlyObject, isDrawnObject,
  objectAddressOf, objectVerbsOf, resolveWrittenPlace, screenKindOf, transitionDeclaringPackageOf, writtenPlaceNameFor,
} from "./surface-rules.js";
import { pluralizeWord } from "./place.js";
import { humanizeWord } from "./words.js";

export type RuntimePlaceKind = "page" | "step" | "list" | "view" | "create" | "update";

export interface RuntimePlaceDescriptor {
  readonly name: string; readonly kind: RuntimePlaceKind; readonly title: string;
  readonly parent: string | null; readonly object: string | null; readonly group: string | null;
  readonly isFrame: boolean; readonly hasSteps: boolean; readonly addressable: boolean;
  readonly defaultPath: string | null; readonly permission: string | null;
  readonly alwaysDenied: boolean; readonly wordKey: string; readonly opens: readonly string[];
}

export interface RuntimeScreenArrow {
  readonly from: string; readonly to: string; readonly kind: "free" | "written";
}

export interface RuntimeMenuNode {
  readonly place: string; readonly wordKey: string; readonly hasSteps: boolean;
  readonly children: readonly RuntimeMenuNode[];
}

export interface RuntimeFrameDescriptor {
  readonly framePlace: string; readonly items: readonly RuntimeMenuNode[];
}

export interface PlacesScreenDescriptor {
  readonly places: readonly RuntimePlaceDescriptor[];
  readonly arrows: readonly RuntimeScreenArrow[];
  readonly frames: readonly RuntimeFrameDescriptor[];
  readonly clientFrames: Readonly<Record<string, string>>;
  readonly permissions: readonly string[];
}

const VERB_BY_GROUP: Record<string, string> = { list: "list", view: "get", create: "create", update: "update" };
const STANDARD_SET = new Set<string>(STANDARD_GROUP_NAMES);

function defaultPathFor(model: MetaModelRead, object: MetaRead, group: string, kind: RuntimePlaceKind): string {
  const base = objectAddressOf(model, object);
  if (group === GROUP_NAME_LIST) return base;
  if (group === GROUP_NAME_CREATE) return `${base}/new`;
  if (group === GROUP_NAME_UPDATE) return `${base}/:key/edit`;
  if (group === GROUP_NAME_VIEW) return `${base}/:key`;
  const segment = `~${encodeURIComponent(group)}`;
  return kind === GROUP_NAME_VIEW || kind === GROUP_NAME_UPDATE ? `${base}/:key/${segment}` : `${base}/${segment}`;
}

function derivedHotlinkTargetOf(model: MetaModelRead, obj: MetaRead, field: MetaFieldRead): MetaRead | undefined {
  if (pkFieldsOf(obj).includes(field.name)) return obj;
  const fromPkg = obj.package ?? model.package;
  for (const id of obj.identities?.() ?? []) {
    if (id.subType !== IDENTITY_SUBTYPE_REFERENCE) continue;
    if (!strList(id.attr(IDENTITY_ATTR_FIELDS)).includes(field.name)) continue;
    const target = resolveObjectRef(model, id.attr(IDENTITY_REFERENCE_ATTR_REFERENCES), fromPkg);
    if (target !== undefined && isDrawnObject(target)) return target;
  }
  for (const o of field.origins?.() ?? []) {
    if (o.subType !== ORIGIN_SUBTYPE_PASSTHROUGH) continue;
    const target = resolveObjectRef(model, o.attr(ORIGIN_PASSTHROUGH_ATTR_FROM), fromPkg);
    if (target === undefined || !isDrawnObject(target)) continue;
    if (typeof o.attr(ORIGIN_PASSTHROUGH_ATTR_VIA) === "string") return target;
    let base: MetaRead | undefined;
    if (obj.subType === OBJECT_SUBTYPE_PROJECTION) {
      for (const f of obj.fields()) {
        for (const fo of f.origins?.() ?? []) {
          if (fo.subType === ORIGIN_SUBTYPE_PASSTHROUGH && fo.attr(ORIGIN_PASSTHROUGH_ATTR_VIA) === undefined) {
            base = resolveObjectRef(model, fo.attr(ORIGIN_PASSTHROUGH_ATTR_FROM), fromPkg);
            break;
          }
        }
        if (base !== undefined) break;
      }
    }
    if (target !== obj && target !== base) return target;
  }
  return undefined;
}

function pluralizeDisplay(phrase: string): string {
  if (!phrase) return phrase;
  const parts = phrase.split(" ");
  parts[parts.length - 1] = pluralizeWord(parts[parts.length - 1]!);
  return parts.join(" ");
}

function derivedPlaceDefaultTitle(obj: MetaRead, group: string, groupNode: { attr(name: string): unknown } | undefined): string {
  const gTitle = groupNode?.attr(DOC_ATTR_TITLE);
  if (typeof gTitle === "string" && gTitle.length > 0) return gTitle;
  const rawObjTitle = obj.attr(DOC_ATTR_TITLE);
  const objLabel = typeof rawObjTitle === "string" && rawObjTitle.length > 0 ? rawObjTitle : humanizeWord(obj.name);
  if (group === GROUP_NAME_LIST) return pluralizeDisplay(objLabel);
  if (group === GROUP_NAME_VIEW) return objLabel;
  if (group === GROUP_NAME_CREATE) return `New ${objLabel}`;
  if (group === GROUP_NAME_UPDATE) return `Edit ${objLabel}`;
  return humanizeWord(group);
}

/** Build the runtime places, arrows, frames/menus, and permissions descriptor from `MetaModelRead`. */
export function buildPlacesDescriptor(model: MetaModelRead): PlacesScreenDescriptor {
  const clientFrames: Record<string, string> = {};
  const frameSet = new Set<string>();
  for (const app of model.apps?.() ?? []) {
    if (app.subType !== APP_SUBTYPE_CLIENT) continue;
    const rawShell = app.attr(APP_ATTR_SHELL);
    if (typeof rawShell === "string" && rawShell.length > 0) {
      const resolved = resolveWrittenPlace(model, rawShell, app.package ?? model.package);
      const canonical = resolved !== undefined ? writtenPlaceNameFor(model, resolved) : rawShell;
      clientFrames[app.name] = canonical;
      frameSet.add(canonical);
    }
  }

  const arrowKey = new Set<string>();
  const arrows: RuntimeScreenArrow[] = [];
  const opensByPlace = new Map<string, string[]>();
  const addArrow = (from: string, to: string, kind: "free" | "written") => {
    if (from === to) return;
    const k = `${from}\0${to}\0${kind}`;
    if (arrowKey.has(k)) return;
    arrowKey.add(k);
    arrows.push({ from, to, kind });
    const list = opensByPlace.get(from) ?? [];
    if (!list.includes(to)) list.push(to);
    opensByPlace.set(from, list);
  };

  const permissions = new Set<string>();
  const places: RuntimePlaceDescriptor[] = [];
  const placeByName = new Map<string, RuntimePlaceDescriptor>();
  const writtenByName = new Map<string, MetaPlaceRead>();

  const visitPlace = (p: MetaPlaceRead, parent: string | null, pkg: string | undefined) => {
    const isStep = parent !== null;
    const placeName = isStep ? p.name : writtenPlaceNameFor(model, p);
    writtenByName.set(placeName, p);
    const steps = p.places();
    const rawTitle = p.attr(DOC_ATTR_TITLE);
    const title = typeof rawTitle === "string" && rawTitle.length > 0 ? rawTitle : humanizeWord(placeName);
    const ownerStub: MetaRead = { name: p.name, subType: "page", package: pkg, attr: p.attr, fields: () => [], layouts: () => [] };
    for (const target of strList(p.attr(PLACE_ATTR_OPENS))) {
      addArrow(placeName, canonicalOpensTarget(model, ownerStub, target, false).place, "written");
    }
    const desc: RuntimePlaceDescriptor = {
      name: placeName, kind: isStep ? "step" : "page", title, parent, object: null, group: null,
      isFrame: !isStep && frameSet.has(placeName), hasSteps: steps.length > 0, addressable: !isStep,
      defaultPath: isStep ? null : `/p/${encodeURIComponent(placeName)}`, permission: null, alwaysDenied: false,
      wordKey: `${placeName}.title`, opens: [],
    };
    places.push(desc);
    placeByName.set(desc.name, desc);
    if (steps[0] !== undefined) addArrow(placeName, steps[0].name, "free");
    for (const step of steps) visitPlace(step, placeName, pkg);
  };
  for (const p of model.places?.() ?? []) visitPlace(p, null, p.package);

  for (const obj of model.objects()) {
    if (!isDrawnObject(obj)) continue;
    const isEntity = obj.subType === OBJECT_SUBTYPE_ENTITY;
    const baseGroups: readonly RuntimePlaceKind[] = isEntity
      ? ENTITY_SCREEN_GROUP_NAMES : PROJECTION_SCREEN_GROUP_NAMES;
    const verbs = objectVerbsOf(model, obj);
    const appendOnly = isAppendOnlyObject(model, obj);
    const extraGroups: Array<{ group: string; kind: RuntimePlaceKind }> = [];
    for (const g of obj.groups?.() ?? []) {
      if (g.subType !== GROUP_SUBTYPE_VIEWS || STANDARD_SET.has(g.name)) continue;
      const sk = screenKindOf(model, obj, g.name);
      if (sk !== undefined) extraGroups.push({ group: g.name, kind: sk as RuntimePlaceKind });
    }

    const derivedSpecs: Array<{ group: string; kind: RuntimePlaceKind }> = [
      ...baseGroups.map((k) => ({ group: k, kind: k })),
      ...extraGroups,
    ];
    const listName = derivedPlaceNameFor(model, obj, GROUP_NAME_LIST)!;
    const viewName = derivedPlaceNameFor(model, obj, GROUP_NAME_VIEW)!;
    const createName = derivedPlaceNameFor(model, obj, GROUP_NAME_CREATE)!;
    const updateName = derivedPlaceNameFor(model, obj, GROUP_NAME_UPDATE)!;
    const qualifier = listName.slice(0, -(GROUP_NAME_LIST.length + 1));
    const listedActions = new Map<string, Set<string>>();
    const ownNames = new Set<string>([
      ...obj.fields().map((f) => f.name),
      ...(obj.groups?.() ?? []).map((g) => g.name),
      ...(obj.relationships?.() ?? []).map((r) => r.name),
    ]);

    for (const { group, kind } of derivedSpecs) {
      const name = derivedPlaceNameFor(model, obj, group)!;
      const verb = VERB_BY_GROUP[kind]!;
      const perm = crudPermissionFor(model, obj, verb);
      permissions.add(perm);
      const explicitGroup = findGroup(obj, group);
      const desc: RuntimePlaceDescriptor = {
        name, kind, title: derivedPlaceDefaultTitle(obj, group, explicitGroup), parent: null, object: qualifier, group,
        isFrame: false, hasSteps: false, addressable: true, defaultPath: defaultPathFor(model, obj, group, kind),
        permission: perm, alwaysDenied: (kind === GROUP_NAME_UPDATE && (appendOnly || !verbs.has("update"))) || (kind === GROUP_NAME_CREATE && !verbs.has("create")),
        wordKey: `${name}.title`, opens: [],
      };
      places.push(desc);
      placeByName.set(desc.name, desc);

      if (kind === GROUP_NAME_LIST) {
        addArrow(name, viewName, "free");
        if (isEntity) addArrow(name, createName, "free");
      } else if (kind === GROUP_NAME_VIEW && isEntity) {
        addArrow(name, updateName, "free");
        addArrow(name, listName, "free");
      } else if ((kind === GROUP_NAME_CREATE || kind === GROUP_NAME_UPDATE) && isEntity) {
        addArrow(name, viewName, "free");
      }

      const drawsLinks = kind === GROUP_NAME_LIST || kind === GROUP_NAME_VIEW;
      const actionsHere = new Set<string>();
      listedActions.set(name, actionsHere);
      const hasExplicitGroup = findGroup(obj, group) !== undefined;
      for (const entry of groupViews(model, obj, group)) {
        if (drawsLinks && entry.view?.subType === VIEW_SUBTYPE_HOTLINK) {
          const explicitOpens = entry.view.attr(PLACE_ATTR_OPENS);
          if (typeof explicitOpens === "string" && explicitOpens.length > 0) {
            addArrow(name, canonicalOpensTarget(model, obj, explicitOpens, true).place, "written");
          } else if (entry.field !== undefined) {
            const derived = derivedHotlinkTargetOf(model, obj, entry.field);
            const targetView = derived !== undefined ? derivedPlaceNameFor(model, derived, GROUP_NAME_VIEW) : undefined;
            if (targetView !== undefined) addArrow(name, targetView, "free");
          }
        }
        if (entry.kind === "action") {
          actionsHere.add(entry.text);
        } else if (entry.relationship !== undefined) {
          const target = resolveObjectRef(model, entry.relationship.attr(RELATIONSHIP_ATTR_OBJECT_REF), obj.package ?? model.package);
          if (target !== undefined && isDrawnObject(target)) {
            const tView = derivedPlaceNameFor(model, target, GROUP_NAME_VIEW)!;
            const tList = derivedPlaceNameFor(model, target, GROUP_NAME_LIST)!;
            if (entry.relationship.attr(RELATIONSHIP_ATTR_CARDINALITY) !== CARDINALITY_ONE) {
              addArrow(name, tView, "free");
              addArrow(name, tList, "free");
            } else if (kind !== GROUP_NAME_CREATE && kind !== GROUP_NAME_UPDATE) {
              addArrow(name, tView, "free");
            }
          }
        } else if (hasExplicitGroup && entry.kind === "unresolved" && !entry.text.includes(".") && !ownNames.has(entry.text)) {
          const written = resolveWrittenPlace(model, entry.text, obj.package ?? model.package);
          if (written !== undefined) addArrow(name, writtenPlaceNameFor(model, written), "written");
        }
      }
    }

    if (isEntity) {
      for (const act of buildActionsDescriptor(model, obj)) {
        if (act.permission) permissions.add(act.permission);
      }
      const drawOpens = (raw: unknown, fromPkg: string | undefined, defaultKind: RuntimePlaceKind, action: string) => {
        if (typeof raw !== "string" || raw === "") return;
        const to = canonicalOpensTarget(model, obj, raw, false, fromPkg).place;
        for (const { group, kind } of derivedSpecs) {
          const dpName = derivedPlaceNameFor(model, obj, group)!;
          if (kind === defaultKind || listedActions.get(dpName)?.has(action)) addArrow(dpName, to, "written");
        }
      };
      const lineage = lineageOf(model, obj);
      for (const field of obj.fields()) {
        for (const tr of lifecycleTransitionsOf(model, obj, field, lineage)) {
          drawOpens(tr.attr(PLACE_ATTR_OPENS), transitionDeclaringPackageOf(model, obj, field.name, tr, lineage), GROUP_NAME_VIEW, tr.name);
        }
      }
      for (const api of model.apis?.() ?? []) {
        for (const op of api.operations()) {
          if (op.subType !== OPERATION_SUBTYPE_COMMAND) continue;
          const hit = commandTargetOf(model, op, api.package);
          if (hit === undefined || !lineage.includes(hit.target)) continue;
          drawOpens(op.attr(PLACE_ATTR_OPENS), op.package ?? api.package ?? model.package ?? "", commandIsKeyed(model, op, api.package) ? GROUP_NAME_VIEW : GROUP_NAME_LIST, op.name);
        }
      }
    }
  }

  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const incoming = new Set(arrows.map((a) => a.to));
  const finalizedPlaces = places
    .map((p) => ({
      ...p, opens: opensByPlace.get(p.name) ?? [],
      ...(p.isFrame && !incoming.has(p.name) ? { addressable: false, defaultPath: null } : {}),
    }))
    .sort((a, b) => cmp(a.name, b.name));
  const sortedArrows = [...arrows].sort((a, b) => cmp(a.from, b.from) || cmp(a.to, b.to) || cmp(a.kind, b.kind));
  const finalByName = new Map(finalizedPlaces.map((p) => [p.name, p] as const));

  const buildMenu = (name: string, trail: Set<string>): RuntimeMenuNode[] => {
    const place = writtenByName.get(name);
    if (place === undefined) return [];
    const ownerStub: MetaRead = { name: place.name, subType: "page", package: place.package, attr: place.attr, fields: () => [], layouts: () => [] };
    const items: RuntimeMenuNode[] = [];
    for (const rawTarget of strList(place.attr(PLACE_ATTR_OPENS))) {
      const target = canonicalOpensTarget(model, ownerStub, rawTarget, false).place;
      const info = finalByName.get(target);
      if (info === undefined || info.kind === "step" || trail.has(target)) continue;
      const next = new Set(trail); next.add(target);
      items.push({ place: target, wordKey: info.wordKey, hasSteps: info.hasSteps, children: info.kind === "page" && !info.hasSteps ? buildMenu(target, next) : [] });
    }
    return items;
  };

  const frames: RuntimeFrameDescriptor[] = [...frameSet].map((framePlace) => ({
    framePlace, items: buildMenu(framePlace, new Set([framePlace])),
  }));

  return { places: finalizedPlaces, arrows: sortedArrows, frames, clientFrames, permissions: [...permissions].sort() };
}
