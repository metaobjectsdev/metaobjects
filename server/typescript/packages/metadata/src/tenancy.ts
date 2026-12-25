// Tenant scoping (ADR-0072): the `tenancy` setting in .metaobjects/config.json, carried on the
// loaded root beside the other project settings, and the ONE classification every generator that
// emits data access reads. The setting names the boundary entity; which column holds a row's
// tenant is derived from the `identity.reference` the model already declares.
//
// The refusals here are generator errors, never loader errors: a model is valid with or without
// the setting, and a project that sets no `tenancy` never reaches this module's checks.

import type { MetaData } from "./shared/meta-data.js";
import type { MetaRoot } from "./shared/meta-root.js";
import { isMetaObject } from "./shared/node-guards.js";
import type { MetaObject } from "./core/object/meta-object.js";
import type { MetaField } from "./core/field/meta-field.js";
import type { MetaReferenceIdentity } from "./core/identity/meta-identity.js";
import { IDENTITY_REFERENCE_ATTR_REFERENCES } from "./core/identity/identity-constants.js";
import {
  OBJECT_ATTR_DISCRIMINATOR,
  OBJECT_ATTR_DISCRIMINATOR_VALUE,
  OBJECT_SUBTYPE_PROJECTION,
  OBJECT_SUBTYPE_REPORT,
} from "./core/object/object-constants.js";
import { TYPE_ORIGIN } from "./shared/base-types.js";
import {
  ORIGIN_AGGREGATE_ATTR_OF,
  ORIGIN_FIRST_ATTR_OF,
  ORIGIN_PASSTHROUGH_ATTR_FROM,
  ORIGIN_SUBTYPE_AGGREGATE,
  ORIGIN_SUBTYPE_COMPUTED,
  ORIGIN_SUBTYPE_FIRST,
  ORIGIN_SUBTYPE_PASSTHROUGH,
} from "./persistence/origin/origin-constants.js";
import { extendedMember, projectionBaseEntity, resolveObjectOn } from "./core/transition/lifecycle.js";
import { refTarget } from "./naming-refs.js";
import { RELATIONSHIP_ATTR_THROUGH } from "./core/relationship/relationship-constants.js";
import { reportFrom } from "./core/reporting/report-accessors.js";
import { reportShape, reportSpineEntity } from "./core/reporting/report-shape.js";
import { CHILD_REF_SEPARATOR, PACKAGE_SEPARATOR } from "./shared/structural.js";

/** The `tenancy` block of `.metaobjects/config.json`, and its keys. */
export const CONFIG_KEY_TENANCY = "tenancy";
/** The entity that is the boundary between customers. */
export const TENANCY_KEY_TENANT = "tenant";
/** Objects every tenant reads and no tenant writes. */
export const TENANCY_KEY_SHARED = "shared";
/** Object → the field naming the owning tenant: which of several references does, or, on a
 *  junction, whose two references are its two ends, the plain field that carries it. */
export const TENANCY_KEY_OWNED_BY = "ownedBy";
/** Objects holding built-in rows every tenant reads beside one tenant's own rows. */
export const TENANCY_KEY_SHARED_DEFAULTS = "sharedDefaults";

/** `tenancy` as the project declares it; the names are fully qualified. */
export interface TenancySettings {
  readonly tenant: string;
  readonly shared: readonly string[];
  readonly ownedBy: Readonly<Record<string, string>>;
  readonly sharedDefaults: readonly string[];
}

/** The tenancy setting of the tree `node` belongs to, or undefined when the project sets none. */
export function tenancyOf(node: MetaData): TenancySettings | undefined {
  return (node.root() as { tenancy?: TenancySettings | undefined }).tenancy;
}

/** The boundary entity itself. */
export const TENANT_CLASS_TENANT = "tenant";
/** Every row belongs to one tenant. */
export const TENANT_CLASS_OWNED = "owned";
/** Read by every tenant, written by none of them. */
export const TENANT_CLASS_SHARED = "shared";
/** One tenant's rows beside built-in rows (null owner) every tenant reads. */
export const TENANT_CLASS_SHARED_DEFAULTS = "sharedDefaults";

export const TENANT_CLASSES = [
  TENANT_CLASS_TENANT,
  TENANT_CLASS_OWNED,
  TENANT_CLASS_SHARED,
  TENANT_CLASS_SHARED_DEFAULTS,
] as const;
export type TenantClass = (typeof TENANT_CLASSES)[number];

/** An object whose rows carry the tenant in `ownerField`. */
export interface TenantScopedClass {
  readonly kind: Exclude<TenantClass, typeof TENANT_CLASS_SHARED>;
  /** The field compared with the tenant. For the tenant entity, its primary key unless
   *  `ownedBy` names the self-reference of a nested group. */
  readonly ownerField: string;
}
export type TenantClassification = TenantScopedClass | { readonly kind: typeof TENANT_CLASS_SHARED };

/** A model the `tenancy` setting cannot be applied to: the generator stops and says why. */
export class TenancyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TenancyError";
  }
}

// ── the setting, bound to the model ──────────────────────────────────────────────────────────

interface BoundTenancy {
  readonly tenant: MetaObject;
  readonly tenantKey: string;
  readonly shared: ReadonlySet<MetaObject>;
  readonly sharedDefaults: ReadonlySet<MetaObject>;
  readonly ownedBy: ReadonlyMap<MetaObject, string>;
  /** Every object some relationship navigates `@through`. */
  readonly junctions: ReadonlySet<MetaObject>;
}

const BOUND = new WeakMap<TenancySettings, { root: MetaRoot; bound: BoundTenancy }>();

function named(root: MetaRoot, key: string, name: string): MetaObject {
  const obj = root.findObject(name);
  if (obj === undefined) {
    throw new TenancyError(
      `tenancy.${key} names '${name}', which is no object in the model. Use its full name, for example "acme::Organisation".`,
    );
  }
  return obj;
}

function bind(root: MetaRoot, settings: TenancySettings): BoundTenancy {
  const cached = BOUND.get(settings);
  if (cached !== undefined && cached.root === root) return cached.bound;
  const tenant = named(root, TENANCY_KEY_TENANT, settings.tenant);
  const key = tenant.primaryIdentity()?.fields ?? [];
  if (tenant.isAbstract || key.length !== 1) {
    throw new TenancyError(
      `tenancy.tenant names '${settings.tenant}', which ${tenant.isAbstract ? "is abstract" : "has no single-field primary key"}. ` +
        `The tenant must be a concrete entity with a one-field identity.primary.`,
    );
  }
  const shared = new Set(settings.shared.map((n) => named(root, TENANCY_KEY_SHARED, n)));
  const sharedDefaults = new Set(settings.sharedDefaults.map((n) => named(root, TENANCY_KEY_SHARED_DEFAULTS, n)));
  const ownedBy = new Map<MetaObject, string>();
  for (const [name, field] of Object.entries(settings.ownedBy)) {
    const obj = named(root, TENANCY_KEY_OWNED_BY, name);
    if (obj.subType !== OBJECT_SUBTYPE_REPORT && obj.findField(field) === undefined) {
      throw new TenancyError(`tenancy.ownedBy names the field '${field}' of '${name}', which declares no such field.`);
    }
    ownedBy.set(obj, field);
  }
  for (const obj of sharedDefaults) {
    if (shared.has(obj)) {
      throw new TenancyError(`'${obj.resolutionKey()}' is listed in both tenancy.shared and tenancy.sharedDefaults. Keep one.`);
    }
  }
  if (shared.has(tenant) || sharedDefaults.has(tenant)) {
    throw new TenancyError(`tenancy.tenant '${settings.tenant}' cannot also be listed as shared: it is the boundary.`);
  }
  const junctions = new Set<MetaObject>();
  for (const obj of root.objects()) {
    for (const rel of obj.relationships()) {
      const junction = refTarget(rel, RELATIONSHIP_ATTR_THROUGH);
      if (isMetaObject(junction)) junctions.add(junction);
    }
  }
  const bound = { tenant, tenantKey: key[0]!, shared, sharedDefaults, ownedBy, junctions };
  BOUND.set(settings, { root, bound });
  return bound;
}

/** The tenant entity of a project that sets `tenancy`. */
export function tenantEntityOf(root: MetaRoot): { readonly entity: MetaObject; readonly keyField: MetaField } | undefined {
  const settings = tenancyOf(root);
  if (settings === undefined) return undefined;
  const { tenant, tenantKey } = bind(root, settings);
  return { entity: tenant, keyField: tenant.findField(tenantKey)! };
}

// ── classification ───────────────────────────────────────────────────────────────────────────

/** The refusal of an object nobody classified, with the three ways out. */
function unclassified(obj: MetaObject, why: string): TenancyError {
  const name = obj.resolutionKey();
  return new TenancyError(
    `'${name}' is not classified for tenant scoping: ${why}. Add a required identity.reference to the tenant ` +
      `entity (or a field that carries it), or list '${name}' in tenancy.shared (every tenant reads it) or ` +
      `tenancy.sharedDefaults (built-in rows beside a tenant's own), or leave it out of this generator.`,
  );
}

/**
 * The hierarchy level whose table stores `obj`'s rows: every subtype of a single-table
 * hierarchy shares one table, so the whole hierarchy has one class.
 */
export function storageLevel(obj: MetaObject): MetaObject {
  // ADR-0039: own: @discriminator and @discriminatorValue identify a hierarchy LEVEL, so each
  // level's own attr is read on the way up.
  if (typeof obj.ownAttr(OBJECT_ATTR_DISCRIMINATOR) === "string") return obj;
  for (let c = obj.superResolved; c !== undefined; c = c.superResolved) {
    const field = c.ownAttr(OBJECT_ATTR_DISCRIMINATOR);
    if (typeof field === "string" && field !== "") return c as MetaObject;
  }
  return obj;
}

/** The fields of `obj` that hold a reference to the tenant entity's primary key, in order. */
function tenantReferences(obj: MetaObject, t: BoundTenancy): { field: MetaField | undefined; ref: MetaReferenceIdentity; why?: string }[] {
  const out: { field: MetaField | undefined; ref: MetaReferenceIdentity; why?: string }[] = [];
  for (const ref of obj.referenceIdentities()) {
    if (refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES) !== t.tenant) continue;
    const [name, ...more] = ref.fields;
    const targets = ref.targetFields;
    if (name === undefined || more.length > 0) {
      out.push({ field: undefined, ref, why: `its reference '${ref.name}' to the tenant spans several fields` });
    } else if (targets.length > 0 && (targets.length > 1 || targets[0] !== t.tenantKey)) {
      out.push({ field: undefined, ref, why: `its reference '${ref.name}' points at '${targets.join(",")}' and not at the tenant's primary key` });
    } else {
      out.push({ field: obj.findField(name), ref });
    }
  }
  return out;
}

/**
 * A junction declares exactly two references, its two ends, so it has no room for one to the
 * tenant. `ownedBy` names the plain field that carries the tenant instead, held to what a
 * reference would have guaranteed: one required value of the tenant key's own type.
 */
function junctionOwner(obj: MetaObject, chosen: string | undefined, t: BoundTenancy): MetaField | string {
  const name = obj.resolutionKey();
  if (chosen === undefined) {
    return (
      `it is a junction, whose two references are its two ends. Give it a required field that carries the tenant, ` +
      `of the type of the key of '${t.tenant.resolutionKey()}', and name it in tenancy.ownedBy, for example "${name}": "${t.tenant.name}Id"`
    );
  }
  const field = obj.findField(chosen)!;
  const key = t.tenant.findField(t.tenantKey)!;
  const why = !field.isRequired
    ? "is optional"
    : field.resolvedIsArray()
      ? "is an array"
      : field.subType !== key.subType
        ? `is a field.${field.subType} where the key of '${t.tenant.resolutionKey()}' is a field.${key.subType}`
        : undefined;
  if (why === undefined) return field;
  throw new TenancyError(
    `tenancy.ownedBy names the field '${chosen}' of the junction '${name}', which ${why}. ` +
      `It must be one required field.${key.subType} that carries the tenant.`,
  );
}

/** The one reference field that names a row's tenant, or why there is none. */
function owningReference(obj: MetaObject, t: BoundTenancy): MetaField | string {
  const refs = tenantReferences(obj, t);
  const chosen = t.ownedBy.get(obj);
  if (refs.length === 0 && t.junctions.has(obj)) return junctionOwner(obj, chosen, t);
  if (chosen !== undefined) {
    const hit = refs.find((r) => r.field?.name === chosen);
    return hit?.field ?? `tenancy.ownedBy names its field '${chosen}', which is no reference to '${t.tenant.resolutionKey()}'`;
  }
  if (refs.length === 0) return `it has no reference to '${t.tenant.resolutionKey()}'`;
  if (refs.length > 1) {
    return `it has ${refs.length} references to '${t.tenant.resolutionKey()}' and tenancy.ownedBy does not name the owning field`;
  }
  return refs[0]!.field ?? refs[0]!.why ?? `its reference '${refs[0]!.ref.name}' names no field`;
}

function classifyEntity(obj: MetaObject, t: BoundTenancy): TenantClassification {
  const isShared = t.shared.has(obj);
  const isDefaults = t.sharedDefaults.has(obj);
  const name = obj.resolutionKey();

  if (obj === t.tenant) {
    if (!t.ownedBy.has(obj)) return { kind: TENANT_CLASS_TENANT, ownerField: t.tenantKey };
    const owner = owningReference(obj, t);
    if (typeof owner === "string") throw new TenancyError(`The tenant entity '${name}' cannot be scoped: ${owner}.`);
    if (!owner.isRequired) {
      throw new TenancyError(
        `The tenant entity '${name}' names its tenant in '${owner.name}', which is optional. Make it required; a tenant row names itself.`,
      );
    }
    return { kind: TENANT_CLASS_TENANT, ownerField: owner.name };
  }

  const owner = owningReference(obj, t);
  if (isShared) {
    if (typeof owner !== "string" && owner.isRequired) {
      throw new TenancyError(
        `'${name}' is listed in tenancy.shared, but its required reference '${owner.name}' makes every row one tenant's. Remove it from the list.`,
      );
    }
    for (const ref of obj.referenceIdentities()) {
      const target = refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES);
      if (!isMetaObject(target) || t.shared.has(storageLevel(target))) continue;
      throw new TenancyError(
        `'${name}' is listed in tenancy.shared but references '${target.resolutionKey()}', which is not shared. ` +
          `A shared object may reference only shared objects.`,
      );
    }
    return { kind: TENANT_CLASS_SHARED };
  }
  if (isDefaults) {
    if (typeof owner === "string") {
      throw new TenancyError(`'${name}' is listed in tenancy.sharedDefaults, but ${owner}. It needs one optional reference to the tenant.`);
    }
    if (owner.isRequired) {
      throw new TenancyError(
        `'${name}' is listed in tenancy.sharedDefaults, but '${owner.name}' is required, so it can hold no built-in row. ` +
          `Make the field optional, or remove '${name}' from the list.`,
      );
    }
    return { kind: TENANT_CLASS_SHARED_DEFAULTS, ownerField: owner.name };
  }
  if (typeof owner === "string") throw unclassified(obj, owner);
  if (!owner.isRequired) {
    throw unclassified(obj, `its reference '${owner.name}' to '${t.tenant.resolutionKey()}' is optional, so a row may have no tenant`);
  }
  return { kind: TENANT_CLASS_OWNED, ownerField: owner.name };
}

// ── projections and reports ──────────────────────────────────────────────────────────────────

/** Where one projection field's value comes from. */
interface FieldSource {
  readonly field: MetaField;
  readonly owner: MetaObject;
  readonly member: string;
  /** True when the value is one stored column carried as it is. */
  readonly direct: boolean;
}

/** The object and member of a dotted `Entity.field` reference written on `node`. */
function dottedMember(node: MetaData, ref: unknown): { owner: MetaObject; member: string } | undefined {
  if (typeof ref !== "string") return undefined;
  const lastSep = ref.lastIndexOf(PACKAGE_SEPARATOR);
  const dot = ref.indexOf(CHILD_REF_SEPARATOR, lastSep === -1 ? 0 : lastSep + PACKAGE_SEPARATOR.length);
  if (dot === -1) return undefined;
  const owner = resolveObjectOn(node, ref);
  return isMetaObject(owner) ? { owner, member: ref.slice(dot + 1) } : undefined;
}

const ORIGIN_SOURCE_ATTR: Readonly<Record<string, string>> = {
  [ORIGIN_SUBTYPE_PASSTHROUGH]: ORIGIN_PASSTHROUGH_ATTR_FROM,
  [ORIGIN_SUBTYPE_AGGREGATE]: ORIGIN_AGGREGATE_ATTR_OF,
  [ORIGIN_SUBTYPE_FIRST]: ORIGIN_FIRST_ATTR_OF,
};

/** Each field's source, and the fields whose source the model does not say. */
function fieldSources(obj: MetaObject): { sources: FieldSource[]; opaque: MetaField[] } {
  const sources: FieldSource[] = [];
  const opaque: MetaField[] = [];
  for (const field of obj.fields()) {
    // ADR-0039: own: an origin never inherits (ADR-0029).
    const origin = field.ownChildren().find((c) => c.type === TYPE_ORIGIN);
    if (origin === undefined) {
      const ext = extendedMember(field);
      if (ext !== undefined && isMetaObject(ext.owner)) sources.push({ field, owner: ext.owner, member: ext.member, direct: true });
      continue;
    }
    // A computed value reads the base entity's own columns, so it adds no other object's rows.
    if (origin.subType === ORIGIN_SUBTYPE_COMPUTED) continue;
    const attr = ORIGIN_SOURCE_ATTR[origin.subType];
    // ADR-0039: own: an origin never inherits (ADR-0029).
    const read = attr === undefined ? undefined : dottedMember(origin, origin.ownAttr(attr));
    if (read === undefined) opaque.push(field);
    else sources.push({ field, ...read, direct: origin.subType === ORIGIN_SUBTYPE_PASSTHROUGH });
  }
  return { sources, opaque };
}

/** The class of an object a projection reads, or undefined when nobody classified it. */
function classOrNone(obj: MetaObject, t: BoundTenancy): TenantClassification | undefined {
  try {
    return classifyEntity(storageLevel(obj), t);
  } catch (e) {
    if (e instanceof TenancyError) return undefined;
    throw e;
  }
}

/**
 * A projection is classified by its own fields: it is owned when one of them carries the owner
 * field of an owned entity. Two cases are refused rather than guessed. Built-in rows (a null
 * owner) are readable only through the projection's own base entity, since a null from an outer
 * join means "no such row" and not "built in"; and a row that every tenant reads must not carry
 * another entity's tenant rows beside it.
 */
function classifyProjection(obj: MetaObject, t: BoundTenancy): TenantClassification {
  const base = projectionBaseEntity(obj);
  const { sources, opaque } = fieldSources(obj);
  const carriers = sources.filter((s) => {
    if (!s.direct) return false;
    const c = classOrNone(s.owner, t);
    if (c === undefined || c.kind === TENANT_CLASS_SHARED || s.member !== c.ownerField) return false;
    return c.kind !== TENANT_CLASS_SHARED_DEFAULTS || s.owner === base;
  });

  if (t.shared.has(obj)) {
    const carrier = carriers[0];
    if (carrier !== undefined) {
      throw new TenancyError(
        `'${obj.resolutionKey()}' is listed in tenancy.shared, but its field '${carrier.field.name}' carries the tenant of ` +
          `'${carrier.owner.resolutionKey()}'. Remove it from the list.`,
      );
    }
    return { kind: TENANT_CLASS_SHARED };
  }
  if (carriers.length === 0) {
    const why = obj.fields().length === 0 ? "it declares no fields" : "none of its fields carries the tenant of an owned entity";
    throw unclassified(obj, why);
  }

  const chosen = t.ownedBy.get(obj);
  const ofBase = carriers.filter((c) => c.owner === base);
  const candidates = chosen !== undefined ? carriers.filter((c) => c.field.name === chosen) : ofBase.length > 0 ? ofBase : carriers;
  if (candidates.length !== 1) {
    throw unclassified(
      obj,
      candidates.length === 0
        ? `tenancy.ownedBy names its field '${chosen ?? ""}', which carries no tenant`
        : `the fields ${candidates.map((c) => `'${c.field.name}'`).join(" and ")} each carry a tenant and tenancy.ownedBy does not name one`,
    );
  }
  const owner = candidates[0]!;
  const baseClass = base !== undefined && isMetaObject(base) ? classOrNone(base, t) : undefined;
  const isDefaults = classOrNone(owner.owner, t)?.kind === TENANT_CLASS_SHARED_DEFAULTS;
  // A base row no tenant owns is one row for everybody, so whatever is joined to it must come
  // from the owner's own entity.
  if (isDefaults || (baseClass?.kind === TENANT_CLASS_SHARED && owner.owner !== base)) {
    const foreign = sources.find((s) => {
      if (s.direct && storageLevel(s.owner) === storageLevel(owner.owner)) return false;
      return classOrNone(s.owner, t)?.kind !== TENANT_CLASS_SHARED;
    });
    const field = foreign?.field ?? opaque[0];
    if (field !== undefined) {
      throw unclassified(
        obj,
        `its rows are not one tenant's, and its field '${field.name}' reads ` +
          (foreign === undefined ? "a source the model does not name" : `rows of '${foreign.owner.resolutionKey()}' that are`),
      );
    }
  }
  if (isDefaults) return { kind: TENANT_CLASS_SHARED_DEFAULTS, ownerField: owner.field.name };
  return { kind: TENANT_CLASS_OWNED, ownerField: owner.field.name };
}

/** The entity whose rows are a report's rows: its `@spine` entity, else its `@from`. */
function reportRowEntity(report: MetaObject, root: MetaRoot): { rows: MetaObject; from: MetaObject } {
  const from = resolveObjectOn(report, reportFrom(report) ?? "");
  if (!isMetaObject(from)) throw new TenancyError(`report '${report.name}': its @from does not resolve.`);
  return { from, rows: reportSpineEntity(report, from, root) ?? from };
}

/**
 * The owner column a report's view must group by, or undefined for a report that needs none
 * (no `tenancy`, or a report listed as shared). `source` is the row entity's own field.
 */
export function reportTenantOwner(
  report: MetaObject,
  root: MetaRoot,
): { readonly rows: MetaObject; readonly source: MetaField } | undefined {
  const settings = tenancyOf(root);
  if (settings === undefined) return undefined;
  const t = bind(root, settings);
  const declared = root.findObject(report.resolutionKey()) ?? report;
  const { rows, from } = reportRowEntity(declared, root);
  const rowClass = classOrNone(rows, t);
  const fromClass = classOrNone(from, t);
  const ownedRows = rowClass?.kind === TENANT_CLASS_OWNED || rowClass?.kind === TENANT_CLASS_TENANT;
  if (t.shared.has(declared)) {
    if (ownedRows || (fromClass !== undefined && fromClass.kind !== TENANT_CLASS_SHARED)) {
      throw new TenancyError(
        `'${declared.resolutionKey()}' is listed in tenancy.shared, but it reports on rows of ` +
          `'${(ownedRows ? rows : from).resolutionKey()}', which belong to tenants. Remove it from the list.`,
      );
    }
    return undefined;
  }
  if (!ownedRows) {
    throw unclassified(
      declared,
      rowClass?.kind === TENANT_CLASS_SHARED_DEFAULTS
        ? `its rows come from '${rows.resolutionKey()}', which mixes built-in rows with a tenant's own`
        : `its rows come from '${rows.resolutionKey()}', which no tenant owns`,
    );
  }
  return { rows, source: rows.findField(rowClass.ownerField)! };
}

/**
 * The class of `obj` under the project's `tenancy` setting, or undefined when the project sets
 * none. Throws a {@link TenancyError} for an object nobody classified: a generator that emits
 * data access must stop there, never emit it unscoped.
 *
 * `root` is passed because a report's read model is detached from the tree.
 */
export function classifyTenancy(obj: MetaObject, root: MetaRoot): TenantClassification | undefined {
  const settings = tenancyOf(root);
  if (settings === undefined) return undefined;
  const t = bind(root, settings);
  if (obj.subType === OBJECT_SUBTYPE_REPORT) {
    if (reportTenantOwner(obj, root) === undefined) return { kind: TENANT_CLASS_SHARED };
    const column = reportShape(root.findObject(obj.resolutionKey()) ?? obj, root).fields.find((f) => f.tenantOwner !== undefined);
    if (column === undefined) throw new TenancyError(`report '${obj.name}' carries no tenant.`);
    return { kind: TENANT_CLASS_OWNED, ownerField: column.name };
  }
  if (obj.subType === OBJECT_SUBTYPE_PROJECTION) return classifyProjection(obj, t);

  const level = storageLevel(obj);
  // ADR-0039: own: a subtype declares its OWN @discriminatorValue.
  if (level !== obj && typeof obj.ownAttr(OBJECT_ATTR_DISCRIMINATOR_VALUE) === "string") {
    if (t.shared.has(obj) || t.sharedDefaults.has(obj) || t.ownedBy.has(obj)) {
      throw new TenancyError(
        `'${obj.resolutionKey()}' shares one table with '${level.resolutionKey()}', so it has the same tenant class. ` +
          `Name '${level.resolutionKey()}' in tenancy instead.`,
      );
    }
    if (t.shared.has(level)) classifyEntityAsShared(obj, t);
  }
  return classifyEntity(level, t);
}

/** A subtype of a shared hierarchy may not add a tenant reference of its own. */
function classifyEntityAsShared(subtype: MetaObject, t: BoundTenancy): void {
  for (const ref of subtype.referenceIdentities()) {
    const target = refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES);
    if (!isMetaObject(target) || t.shared.has(storageLevel(target))) continue;
    throw new TenancyError(
      `'${subtype.resolutionKey()}' shares the table of a shared object but references '${target.resolutionKey()}', which is not shared. ` +
        `A shared object may reference only shared objects.`,
    );
  }
}

/** {@link reportTenantOwner}, or undefined for a report nobody classified: its SHAPE is still
 *  read by output that is no data access (a view's DDL, a docs page). */
export function reportTenantOwnerOrNone(report: MetaObject, root: MetaRoot): ReturnType<typeof reportTenantOwner> {
  try {
    return reportTenantOwner(report, root);
  } catch (e) {
    if (e instanceof TenancyError) return undefined;
    throw e;
  }
}

/**
 * The field of `obj` the server fills with the tenant, so no input carries it. Undefined when the
 * project sets no `tenancy`, `obj` has no such field (a tenant is named by its own key, which the
 * key rules cover), or nobody classified it. For output that is no data access (an entity's
 * schemas, a contract, a form), which describes an object whether or not a route serves it.
 */
export function tenantOwnerFieldOf(obj: MetaObject, root: MetaRoot | undefined = rootOf(obj)): string | undefined {
  if (root === undefined || tenancyOf(root) === undefined) return undefined;
  try {
    const c = classifyTenancy(obj, root);
    if (c === undefined || c.kind === TENANT_CLASS_SHARED) return undefined;
    if (c.kind === TENANT_CLASS_TENANT && c.ownerField === tenantEntityOf(root)?.keyField.name) return undefined;
    return c.ownerField;
  } catch (e) {
    if (e instanceof TenancyError) return undefined;
    throw e;
  }
}

function rootOf(obj: MetaObject): MetaRoot | undefined {
  const root = obj.root();
  return "objects" in root ? (root as MetaRoot) : undefined;
}
