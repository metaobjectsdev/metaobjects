// Runtime places, arrows, menus, and permissions descriptor builder over `MetaModelRead`.
// Mirrors `screenMap(root)` and `screensPlacesModelOf(root)` for browser-side navigation.

import {
  APP_ATTR_SHELL, APP_SUBTYPE_CLIENT, DOC_ATTR_TITLE, ENTITY_SCREEN_GROUP_NAMES,
  GROUP_NAME_CREATE, GROUP_NAME_LIST, GROUP_NAME_UPDATE, GROUP_NAME_VIEW,
  GROUP_SUBTYPE_VIEWS, OBJECT_SUBTYPE_ENTITY, PLACE_ATTR_OPENS, PROJECTION_SCREEN_GROUP_NAMES,
  STANDARD_GROUP_NAMES,
} from "@metaobjectsdev/metadata/constants";
import type { MetaModelRead, MetaPlaceRead, MetaRead } from "../meta-read.js";
import { crudPermissionFor, strList } from "./group-views.js";
import { buildListDescriptor } from "./list-descriptor.js";
import {
  canonicalOpensTarget, derivedPlaceNameFor, isAppendOnlyObject, isDrawnObject,
  objectAddressOf, objectVerbsOf, screenKindOf, writtenPlaceNameFor,
} from "./surface-rules.js";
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
  return kind === GROUP_NAME_LIST ? `${base}/${group}` : `${base}/:key/${group}`;
}

/** Build the runtime places, arrows, frames/menus, and permissions descriptor from `MetaModelRead`. */
export function buildPlacesDescriptor(model: MetaModelRead): PlacesScreenDescriptor {
  const clientFrames: Record<string, string> = {};
  const frameSet = new Set<string>();
  for (const app of model.apps?.() ?? []) {
    if (app.subType !== APP_SUBTYPE_CLIENT) continue;
    const shell = app.attr(APP_ATTR_SHELL);
    if (typeof shell === "string" && shell.length > 0) { clientFrames[app.name] = shell; frameSet.add(shell); }
  }

  const arrowKey = new Set<string>();
  const arrows: RuntimeScreenArrow[] = [];
  const opensByPlace = new Map<string, string[]>();
  const addArrow = (from: string, to: string, kind: "free" | "written") => {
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

  const visitPlace = (p: MetaPlaceRead, parent: string | null) => {
    const isStep = parent !== null;
    const placeName = isStep ? p.name : writtenPlaceNameFor(model, p);
    writtenByName.set(placeName, p);
    const steps = p.places();
    const rawTitle = p.attr(DOC_ATTR_TITLE);
    const title = typeof rawTitle === "string" && rawTitle.length > 0 ? rawTitle : humanizeWord(p.name);
    const ownerStub: MetaRead = { name: p.name, subType: "page", package: p.package, attr: p.attr, fields: () => [], layouts: () => [] };
    for (const target of strList(p.attr(PLACE_ATTR_OPENS))) {
      addArrow(placeName, canonicalOpensTarget(model, ownerStub, target, false).place, "written");
    }
    const desc: RuntimePlaceDescriptor = {
      name: placeName, kind: isStep ? "step" : "page", title, parent, object: null, group: null,
      isFrame: !isStep && frameSet.has(placeName), hasSteps: steps.length > 0, addressable: !isStep,
      defaultPath: isStep ? null : `/p/${placeName}`, permission: null, alwaysDenied: false,
      wordKey: `${placeName}.title`, opens: [],
    };
    places.push(desc);
    placeByName.set(desc.name, desc);
    for (const step of steps) { addArrow(placeName, step.name, "free"); visitPlace(step, placeName); }
  };
  for (const p of model.places?.() ?? []) visitPlace(p, null);

  for (const obj of model.objects()) {
    if (!isDrawnObject(obj)) continue;
    const baseGroups: readonly RuntimePlaceKind[] = obj.subType === OBJECT_SUBTYPE_ENTITY
      ? ENTITY_SCREEN_GROUP_NAMES : PROJECTION_SCREEN_GROUP_NAMES;
    const verbs = objectVerbsOf(model, obj);
    const appendOnly = isAppendOnlyObject(model, obj);
    const listDesc = buildListDescriptor(model, obj);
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
    for (const { group, kind } of derivedSpecs) {
      const name = derivedPlaceNameFor(model, obj, group)!;
      const verb = VERB_BY_GROUP[kind]!;
      const perm = crudPermissionFor(model, obj, verb);
      permissions.add(perm);
      const rawTitle = obj.attr(DOC_ATTR_TITLE);
      const baseTitle = typeof rawTitle === "string" && rawTitle.length > 0 ? rawTitle : humanizeWord(obj.name);
      const desc: RuntimePlaceDescriptor = {
        name, kind, title: baseTitle, parent: null, object: obj.name, group,
        isFrame: false, hasSteps: false, addressable: true, defaultPath: defaultPathFor(model, obj, group, kind),
        permission: perm, alwaysDenied: (kind === GROUP_NAME_UPDATE && (appendOnly || !verbs.has("update"))) || (kind === GROUP_NAME_CREATE && !verbs.has("create")),
        wordKey: `${name}.title`, opens: [],
      };
      places.push(desc);
      placeByName.set(desc.name, desc);
    }

    const listName = derivedPlaceNameFor(model, obj, GROUP_NAME_LIST)!;
    const viewName = derivedPlaceNameFor(model, obj, GROUP_NAME_VIEW)!;
    const createName = derivedPlaceNameFor(model, obj, GROUP_NAME_CREATE)!;
    const updateName = derivedPlaceNameFor(model, obj, GROUP_NAME_UPDATE)!;
    if (verbs.has("create") && placeByName.has(createName)) { addArrow(listName, createName, "free"); addArrow(createName, listName, "free"); }
    if (verbs.has("get") && placeByName.has(viewName)) { addArrow(listName, viewName, "free"); addArrow(viewName, listName, "free"); }
    if (verbs.has("update") && placeByName.has(updateName)) {
      addArrow(listName, updateName, "free");
      if (placeByName.has(viewName)) { addArrow(viewName, updateName, "free"); addArrow(updateName, viewName, "free"); }
    }
    for (const [groupName, cols] of Object.entries(listDesc.groups)) {
      const from = derivedPlaceNameFor(model, obj, groupName);
      if (from === undefined || !placeByName.has(from)) continue;
      for (const col of cols) if (col.link?.place) addArrow(from, col.link.place, "written");
    }
    for (const act of listDesc.actions) {
      if (act.permission) permissions.add(act.permission);
      if (act.opens?.place) addArrow(listName, act.opens.place, "written");
      if (act.place) addArrow(listName, act.place, "written");
    }
  }

  const finalizedPlaces = places.map((p) => ({ ...p, opens: opensByPlace.get(p.name) ?? [] }));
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
      items.push({ place: target, wordKey: info.wordKey, hasSteps: info.hasSteps, children: info.kind === "page" ? buildMenu(target, next) : [] });
    }
    return items;
  };

  const frames: RuntimeFrameDescriptor[] = [...frameSet].map((framePlace) => ({
    framePlace, items: buildMenu(framePlace, new Set([framePlace])),
  }));

  return { places: finalizedPlaces, arrows, frames, clientFrames, permissions: [...permissions].sort() };
}
