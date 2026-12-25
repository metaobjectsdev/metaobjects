// What the project's `tenancy` setting (ADR-0072) asks of each object a generator writes data
// access for: which field holds the tenant, whether built-in rows stand beside each tenant's own,
// and which references a write has to check. The classification itself is the metamodel's
// (`classifyTenancy`), so every generator reads one answer; an object nobody classified stops the
// generator there.

import {
  API_GUARD_REQUIRED,
  API_ROW_CHECK_ON,
  apiGuardOf,
  apiRowCheckOf,
  classifyTenancy,
  IDENTITY_ATTR_FIELDS,
  IDENTITY_REFERENCE_ATTR_REFERENCES,
  isMetaObject,
  refTarget,
  tenancyOf,
  tenantEntityOf,
  TENANT_CLASS_OWNED,
  TENANT_CLASS_SHARED,
  TENANT_CLASS_SHARED_DEFAULTS,
  TENANT_CLASS_TENANT,
  type MetaObject,
  type MetaRoot,
  type TenantClassification,
  type TenantScopedClass,
} from "@metaobjectsdev/metadata";
import { itemRouteField } from "./api-surface.js";
import { CodegenError } from "./errors.js";
import { flatKeyOfPath } from "./flattened.js";
import { isProjection } from "./projection/projection-detector.js";
import type { CrudVerb } from "./routes-expose.js";
import { tphStorageObject } from "./tph.js";

/** A reference a write to the object may set, and the rows it may name. */
export interface TenantReferenceModel {
  /** The object whose table holds the referenced row (a single-table subtype's base). */
  readonly target: MetaObject;
  /** The referencing field and the referenced one, per member of the reference. */
  readonly fields: readonly (readonly [field: string, target: string])[];
  readonly scope: TenantScopedClass;
}

/** The tenant class of an object whose rows carry a tenant, and the references its writes check. */
export interface TenantModel extends TenantScopedClass {
  readonly references: readonly TenantReferenceModel[];
}

/** `obj`'s classification when its rows carry a tenant; undefined for a shared object, or with no `tenancy`. */
export function tenantScopedClassOf(obj: MetaObject, root: MetaRoot): TenantScopedClass | undefined {
  const c: TenantClassification | undefined = classifyTenancy(obj, root);
  return c === undefined || c.kind === TENANT_CLASS_SHARED ? undefined : c;
}

/** True for an object listed as shared: every tenant reads it and no derived route writes it. */
export function isSharedObject(obj: MetaObject, root: MetaRoot): boolean {
  return classifyTenancy(obj, root)?.kind === TENANT_CLASS_SHARED;
}

/** {@link tenantScopedClassOf}, with the references a write to `obj` checks. */
export function tenantModelOf(obj: MetaObject, root: MetaRoot): TenantModel | undefined {
  const scoped = tenantScopedClassOf(obj, root);
  return scoped === undefined ? undefined : { ...scoped, references: referencesOf(obj, scoped, root) };
}

function referencesOf(obj: MetaObject, scoped: TenantScopedClass, root: MetaRoot): TenantReferenceModel[] {
  const out: TenantReferenceModel[] = [];
  // Resolving (ADR-0039): a reference inherited through `extends` is written like the object's own.
  for (const ref of obj.referenceIdentities()) {
    const target = refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES);
    if (!isMetaObject(target)) continue;
    // The owner is stamped from the actor and is in no input, so nothing the caller sends sets it.
    if (ref.fields.length === 1 && ref.fields[0] === scoped.ownerField) continue;
    const scope = tenantScopedClassOf(target, root);
    if (scope === undefined) continue;
    const key = target.primaryIdentity()?.attr(IDENTITY_ATTR_FIELDS);
    const keyFields = Array.isArray(key) ? key.map(String) : typeof key === "string" ? [key] : [];
    const targets = ref.targetFields.length > 0 ? ref.targetFields : keyFields;
    if (targets.length !== ref.fields.length || targets.length === 0) {
      throw new CodegenError(
        `'${obj.resolutionKey()}': reference '${ref.name}' has ${ref.fields.length} field(s) and its target '${target.resolutionKey()}' a key of ${targets.length}, ` +
          "so a write cannot check that the referenced row is the same tenant's.",
      );
    }
    out.push({ target: tphStorageObject(target), fields: ref.fields.map((f, i) => [flatKeyOfPath(obj, f), targets[i]!] as const), scope });
  }
  return out;
}

/** True when a read of the object answers built-in rows beside the tenant's own. */
export function readsBuiltIns(c: TenantScopedClass): boolean {
  return c.kind === TENANT_CLASS_SHARED_DEFAULTS;
}

/** True when a create stamps the tenant on the row (a tenant is created by a declared operation). */
export function stampsTenant(c: TenantScopedClass): boolean {
  return c.kind === TENANT_CLASS_OWNED || c.kind === TENANT_CLASS_SHARED_DEFAULTS;
}

/**
 * True when `tenancy` takes the derived operation `verb` away from `obj`, so its route answers 405:
 * every write on a shared object, and the create on the tenant entity.
 */
export function refusedByTenancy(obj: MetaObject, root: MetaRoot, verb: CrudVerb): boolean {
  if (verb === "list" || verb === "get") return false;
  const c = classifyTenancy(obj, root);
  if (c === undefined) return false;
  if (c.kind === TENANT_CLASS_SHARED) return true;
  return verb === "create" && !stampsTenant(c);
}

/** True when an operation on one record asks the policy again with the row (`api.rowCheck: on`, ADR-0073). */
export function rowCheckOn(root: MetaRoot): boolean {
  return apiGuardOf(root) === API_GUARD_REQUIRED && apiRowCheckOf(root) === API_ROW_CHECK_ON;
}

/** True for the tenant entity itself. */
export function isTenantEntity(c: TenantScopedClass): boolean {
  return c.kind === TENANT_CLASS_TENANT;
}

/** The tenant entity and its key field, when the project sets `tenancy`. */
export function tenantOfModel(root: MetaRoot): ReturnType<typeof tenantEntityOf> {
  return tenancyOf(root) === undefined ? undefined : tenantEntityOf(root);
}

/**
 * {@link refuseTenantScoped} for a flat route generator, which also refuses a shared object with a
 * table: every verb of the flat mount writes, and a shared object's write verbs answer 405. With
 * `api.rowCheck: on` (ADR-0073) it refuses every object with a route for one record: the flat
 * routes' policy takes a permission and an actor, so it cannot be asked about the row.
 */
export function refuseFlatRoutes(generator: string, obj: MetaObject, root: MetaRoot, service: string): void {
  if (rowCheckOn(root) && itemRouteField(obj) !== undefined) {
    throw new CodegenError(
      `${generator}: "api.rowCheck": "on" (.metaobjects/config.json) asks the policy again with the loaded row, and this generator's routes for '${obj.resolutionKey()}' have a policy that takes no row, so it would answer from the actor alone. Use ${service}, or leave the object out with this generator's \`filter\`.`,
    );
  }
  refuseTenantScoped(generator, obj, root, `Use ${service}, or leave the object out with this generator's \`filter\`.`);
  if (isSharedObject(obj, root) && !isProjection(obj)) {
    throw new CodegenError(
      `${generator}: '${obj.resolutionKey()}' is listed in tenancy.shared (.metaobjects/config.json), so its write verbs answer 405, and this generator would mount them. Use ${service}, or leave the object out with this generator's \`filter\`.`,
    );
  }
}

/**
 * Refuse, for a generator that writes data access with no place for the tenant: `obj`'s rows carry
 * one, so its output would read and write every tenant's. Names what to use instead.
 */
export function refuseTenantScoped(generator: string, obj: MetaObject, root: MetaRoot, instead: string): void {
  if (tenantScopedClassOf(obj, root) === undefined) return;
  throw new CodegenError(
    `${generator}: '${obj.resolutionKey()}' belongs to a tenant (tenancy in .metaobjects/config.json), and this generator's output does not scope its queries. ${instead}`,
  );
}
