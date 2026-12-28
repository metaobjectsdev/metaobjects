// Single browser-safe authority for the four screen-surface rules derived from `/_meta`:
//   1. Object HTTP address (TPH subtype = `<base collection>/<discriminator segment>`)
//   2. Append-only propagation (direct/inherited, TPH family, and shared primary RDB table)
//   3. Served CRUD verbs (polymorphic discriminator base = list + get only; append-only = no update/delete)
//   4. Canonical place names (bare name unless two drawn objects or top-level places collide)
//
// Every runtime descriptor (`list-descriptor`, `form-descriptor`, `record-descriptor`,
// `places-descriptor`) asks this module so none of the four rules can drift across surfaces.

import {
  CHILD_REF_SEPARATOR, GROUP_NAME_CREATE, GROUP_NAME_LIST, GROUP_NAME_UPDATE, GROUP_NAME_VIEW,
  OBJECT_ATTR_APPEND_ONLY, OBJECT_ATTR_COLLECTION_NAME, OBJECT_ATTR_DISCRIMINATOR,
  OBJECT_ATTR_DISCRIMINATOR_VALUE, OBJECT_SUBTYPE_ENTITY, OBJECT_SUBTYPE_PROJECTION,
  OBJECT_SUBTYPE_REPORT, PACKAGE_SEPARATOR, SOURCE_ATTR_KIND, SOURCE_ATTR_RESOURCE,
  SOURCE_ATTR_ROLE, SOURCE_ATTR_SCHEMA, SOURCE_ATTR_TABLE, SOURCE_KIND_TABLE,
  SOURCE_ROLE_PRIMARY, SOURCE_SUBTYPE_RDB, STANDARD_GROUP_NAMES,
} from "@metaobjectsdev/metadata/constants";
import type { MetaModelRead, MetaNodeRead, MetaPlaceRead, MetaRead } from "../meta-read.js";
import { findGroup, hasItemRouteFor, lineageOf, resolveObjectRef, sameTransition } from "./group-views.js";
import { collectionSegmentFor } from "./place.js";

export type SurfaceCrudVerb = "list" | "get" | "create" | "update" | "delete";

export interface ResolvedOpensTarget {
  readonly place: string;
  readonly needsKey: boolean;
  readonly target: MetaRead | undefined;
}

function toSnakeCase(s: string): string {
  return s.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

function pluralizeTableNameLegacy(s: string): string {
  if (/(s|x|z|ch|sh)$/i.test(s)) return `${s}es`;
  if (/[^aeiou]y$/i.test(s)) return `${s.slice(0, -1)}ies`;
  return `${s}s`;
}

function ownCollectionPath(object: MetaRead): string {
  const custom = object.attr(OBJECT_ATTR_COLLECTION_NAME);
  const seg = typeof custom === "string" && custom.length > 0 ? custom : collectionSegmentFor(object.name);
  return seg.startsWith("/") ? seg : `/${seg}`;
}

/** Nearest-to-root ancestor in `object`'s lineage declaring `@discriminator` (the TPH storage base). */
export function tphBaseOf(model: MetaModelRead, object: MetaRead): MetaRead | undefined {
  const lineage = lineageOf(model, object);
  for (let i = lineage.length - 1; i >= 0; i--) {
    const disc = lineage[i]!.attr(OBJECT_ATTR_DISCRIMINATOR);
    if (typeof disc === "string" && disc !== "") return lineage[i]!;
  }
  return undefined;
}

/** True when `object` is a TPH discriminator base that has at least one concrete subtype in `model`. */
export function isPolymorphicBase(model: MetaModelRead, object: MetaRead): boolean {
  if (tphBaseOf(model, object) !== object) return false;
  return model.objects().some((o) => !o.isAbstract && o !== object && tphBaseOf(model, o) === object);
}

/** Rule 1: The HTTP collection path serving `object` (TPH subtypes mount at `<base>/<segment>`). */
export function objectAddressOf(model: MetaModelRead, object: MetaRead): string {
  const base = tphBaseOf(model, object);
  const discVal = object.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE);
  if (base !== undefined && base !== object && typeof discVal === "string" && discVal !== "") {
    return `${ownCollectionPath(base)}/${discVal.toLowerCase()}`;
  }
  return ownCollectionPath(object);
}

function primaryTableKeyOf(object: MetaRead): string | undefined {
  const source = object.sources?.().find((s) =>
    s.subType === SOURCE_SUBTYPE_RDB
    && (s.attr(SOURCE_ATTR_ROLE) ?? SOURCE_ROLE_PRIMARY) === SOURCE_ROLE_PRIMARY
    && (s.attr(SOURCE_ATTR_KIND) ?? SOURCE_KIND_TABLE) === SOURCE_KIND_TABLE);
  if (source === undefined) return undefined;
  const rawTable = source.attr(SOURCE_ATTR_TABLE);
  const table = typeof rawTable === "string" && rawTable !== ""
    ? rawTable
    : source.name !== ""
      ? toSnakeCase(source.name)
      : pluralizeTableNameLegacy(toSnakeCase(object.name));
  const resource = source.attr(SOURCE_ATTR_RESOURCE);
  const schema = source.attr(SOURCE_ATTR_SCHEMA);
  return `${typeof resource === "string" ? resource : ""}\0${typeof schema === "string" ? schema : ""}\0${table}`;
}

/** Rule 2: True when `object` is append-only directly, via TPH family, or via a shared primary RDB table. */
export function isAppendOnlyObject(model: MetaModelRead, object: MetaRead): boolean {
  if (object.subType !== OBJECT_SUBTYPE_ENTITY) return false;
  if (object.attr(OBJECT_ATTR_APPEND_ONLY) === true) return true;
  const base = tphBaseOf(model, object);
  const table = !object.isAbstract ? primaryTableKeyOf(object) : undefined;
  return model.objects().some((o) => {
    if (o.subType !== OBJECT_SUBTYPE_ENTITY || o.attr(OBJECT_ATTR_APPEND_ONLY) !== true) return false;
    if (base !== undefined && tphBaseOf(model, o) === base) return true;
    return table !== undefined && !o.isAbstract && primaryTableKeyOf(o) === table;
  });
}

/** Rule 3: The derived CRUD verbs served for `object` (matches server `service-walk` `shapeOf`). */
export function objectVerbsOf(model: MetaModelRead, object: MetaRead): ReadonlySet<SurfaceCrudVerb> {
  if (object.isAbstract || (object.sources?.().length ?? 0) === 0) return new Set();
  const keyed = hasItemRouteFor(object);
  if (object.subType === OBJECT_SUBTYPE_REPORT) return new Set(["list"]);
  if (object.subType === OBJECT_SUBTYPE_PROJECTION) return new Set(keyed ? ["list", "get"] : ["list"]);
  if (object.subType !== OBJECT_SUBTYPE_ENTITY) return new Set();
  if (isPolymorphicBase(model, object)) return new Set(keyed ? ["list", "get"] : ["list"]);
  const verbs = new Set<SurfaceCrudVerb>(["list", "create"]);
  if (keyed) {
    verbs.add("get");
    if (!isAppendOnlyObject(model, object)) { verbs.add("update"); verbs.add("delete"); }
  }
  return verbs;
}

/** True when `object` is a concrete sourced entity or projection with derived places. */
export function isDrawnObject(object: MetaRead): boolean {
  return !object.isAbstract
    && (object.subType === OBJECT_SUBTYPE_ENTITY || object.subType === OBJECT_SUBTYPE_PROJECTION)
    && (object.sources?.().length ?? 0) > 0;
}

/** Rule 4a: Canonical object qualifier — bare name unless two drawn objects share that short name. */
export function objectQualifierOf(model: MetaModelRead, object: MetaRead): string {
  const collisions = model.objects().filter((o) => isDrawnObject(o) && o.name === object.name).length;
  if (collisions > 1) {
    const pkg = object.package ?? model.package;
    return pkg ? `${pkg}${PACKAGE_SEPARATOR}${object.name}` : object.name;
  }
  return object.name;
}

/** Rule 4b: Canonical derived place name (`<qualifier>.<group>`) for a drawn object, else undefined. */
export function derivedPlaceNameFor(model: MetaModelRead, object: MetaRead, group: string): string | undefined {
  return isDrawnObject(object) ? `${objectQualifierOf(model, object)}.${group}` : undefined;
}

/** Rule 4c: Canonical name for a top-level written `place.page` (qualified on cross-package collision). */
export function writtenPlaceNameFor(model: MetaModelRead, place: MetaPlaceRead): string {
  const namesakes = (model.places?.() ?? []).filter((p) => p.name === place.name);
  if (namesakes.length > 1 && namesakes.includes(place)) {
    const pkg = place.package ?? model.package;
    return pkg ? `${pkg}${PACKAGE_SEPARATOR}${place.name}` : place.name;
  }
  return place.name;
}

function memberOf(ref: string): string {
  return ref.slice(ref.lastIndexOf(CHILD_REF_SEPARATOR) + 1);
}

/** Derived screen kind (`list` / `view` / `create` / `update`) of `groupName` on `object`, or undefined. */
export function screenKindOf(model: MetaModelRead, object: MetaRead, groupName: string): string | undefined {
  if (!isDrawnObject(object)) return undefined;
  const kinds = object.subType === OBJECT_SUBTYPE_ENTITY
    ? [GROUP_NAME_LIST, GROUP_NAME_VIEW, GROUP_NAME_CREATE, GROUP_NAME_UPDATE] : [GROUP_NAME_LIST, GROUP_NAME_VIEW];
  if (kinds.includes(groupName)) return groupName;
  if ((STANDARD_GROUP_NAMES as readonly string[]).includes(groupName)) return undefined;
  let owner: MetaRead | undefined = object;
  let group: MetaNodeRead | undefined = findGroup(object, groupName);
  const seen = new Set<MetaNodeRead>();
  while (owner !== undefined && group?.extends !== undefined && !seen.has(group)) {
    seen.add(group);
    const ref: string = group.extends;
    const member = memberOf(ref);
    if (kinds.includes(member)) return member;
    if (ref.includes(CHILD_REF_SEPARATOR)) owner = resolveObjectRef(model, ref, owner.package ?? model.package);
    group = owner !== undefined ? findGroup(owner, member) : undefined;
  }
  return undefined;
}

export function resolveWrittenPlace(model: MetaModelRead, raw: string, fromPkg: string | undefined): MetaPlaceRead | undefined {
  const sep = raw.lastIndexOf(PACKAGE_SEPARATOR);
  const name = sep < 0 ? raw : raw.slice(sep + PACKAGE_SEPARATOR.length);
  const top = model.places?.() ?? [];
  const pkgOf = (p: MetaPlaceRead) => p.package ?? model.package ?? "";
  const stepsOf = (p: MetaPlaceRead): readonly MetaPlaceRead[] => p.places().flatMap((s) => [s, ...stepsOf(s)]);
  const topIn = (pkg: string) => top.find((p) => p.name === name && pkgOf(p) === pkg);
  const stepIn = (pkg: string) => top.filter((p) => pkgOf(p) === pkg).flatMap(stepsOf).find((s) => s.name === name);
  if (sep >= 0) return topIn(raw.slice(0, sep));
  const own = fromPkg ?? "";
  return topIn(own) ?? topIn("") ?? stepIn(own) ?? stepIn("");
}

/** Package of the entity in `lineage` that declared `transition` (nearest-to-root matching ancestor). */
export function transitionDeclaringPackageOf(
  model: MetaModelRead, object: MetaRead, fieldName: string, transition: MetaNodeRead, lineage: readonly MetaRead[],
): string | undefined {
  for (let i = lineage.length - 1; i >= 0; i--) {
    const ancestor = lineage[i]!;
    const hit = ancestor.fields().find((f) => f.name === fieldName)?.transitions?.().find((t) => t.name === transition.name);
    if (hit !== undefined && sameTransition(hit, transition)) return ancestor.package ?? model.package ?? "";
  }
  return object.package ?? model.package ?? "";
}

/** Rule 4d: Resolve an `@opens` ref to its canonical place name, key requirement, and target object. */
export function canonicalOpensTarget(
  model: MetaModelRead, owner: MetaRead, raw: string, allowShortForm: boolean, fromPkg?: string,
): ResolvedOpensTarget {
  const pkg = fromPkg ?? owner.package ?? model.package;
  if (allowShortForm && !raw.includes(CHILD_REF_SEPARATOR) && !raw.includes(PACKAGE_SEPARATOR)) {
    const kind = screenKindOf(model, owner, raw);
    if (kind !== undefined) {
      const needsKey = kind === GROUP_NAME_VIEW || kind === GROUP_NAME_UPDATE;
      return { place: derivedPlaceNameFor(model, owner, raw)!, needsKey, target: needsKey ? owner : undefined };
    }
  }
  const sep = raw.lastIndexOf(PACKAGE_SEPARATOR);
  const dot = raw.indexOf(CHILD_REF_SEPARATOR, sep < 0 ? 0 : sep + PACKAGE_SEPARATOR.length);
  if (dot >= 0) {
    const target = resolveObjectRef(model, raw.slice(0, dot), pkg);
    const group = raw.slice(dot + 1);
    const kind = target !== undefined ? screenKindOf(model, target, group) : undefined;
    if (target !== undefined && kind !== undefined) {
      const needsKey = kind === GROUP_NAME_VIEW || kind === GROUP_NAME_UPDATE;
      return { place: derivedPlaceNameFor(model, target, group)!, needsKey, target: needsKey ? target : undefined };
    }
  }
  const written = resolveWrittenPlace(model, raw, pkg);
  return { place: written !== undefined ? writtenPlaceNameFor(model, written) : raw, needsKey: true, target: undefined };
}
