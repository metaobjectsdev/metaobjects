// Cross-port security-test plan (PR 8 / ADR-0066 Amendment 1).
//
// Engine, not emit: `securityTests()` renders these records in TypeScript, and every other port's
// `security-tests` generator derives the exact same route and case list, gated by
// `fixtures/security-tests-conformance/`.
//
// None of the derived cases require seed data:
//   1. `unauthenticated`  — no actor -> 401
//   2. `forbidden`        — actor holding no permissions -> 403
//   3. `granted`          — actor holding exactly the route's permission -> status not in (401, 403)
//   4. `limit_too_large`  — paginated list with `limit = maxLimit + 1` -> 400 `limit_too_large`
//   5. `route_inventory`  — every route the framework serves is in `routes` or the harness allowlist
//
// Under `tenancy` (ADR-0072) one more, per object whose rows belong to a tenant. It needs a real row
// of another tenant, which the harness names:
//   6. `cross_tenant`     — another tenant's row, by id, with the route's permission -> 404
//
// Under `api.rowCheck` (ADR-0073) one more, per route that acts on one record. It needs a row the
// project's policy refuses, which the harness names:
//   7. `refused_row`      — a row the policy refuses, with the route's permission -> 403

import {
  API_GUARD_REQUIRED,
  DEFAULT_MAX_PAGE_LIMIT,
  FIELD_ATTR_REQUIRED,
  FIELD_ATTR_STRING_FORMAT,
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_DECIMAL,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_DURATION,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_INET,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_MAP,
  FIELD_SUBTYPE_OBJECT,
  FIELD_SUBTYPE_STRING,
  FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP,
  FIELD_SUBTYPE_URI,
  FIELD_SUBTYPE_UUID,
  STRING_FORMAT_EMAIL,
  STRING_FORMAT_HOSTNAME,
  apiGuardOf,
  apiPaginationOf,
  crudPermission,
  isMetaObject,
  type MetaField,
  type MetaObject,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import { compareCodeUnits } from "./code-unit-order.js";
import { hasItemRoute, itemRouteField, servedPath, servesReadApi } from "./api-surface.js";
import { enumValues } from "./enum-meta.js";
import { isProjection } from "./projection/projection-detector.js";
import { buildRelationMap, type RelationMap } from "./relation-resolver.js";
import { CRUD_VERBS, type CrudVerb, type ExposeOption, intersectExpose, resolveExpose, TPH_POLYMORPHIC_VERBS } from "./routes-expose.js";
import { serviceModelOf, type ServiceEntity, type ServiceOperation } from "./service-walk.js";
import { refusedVerb } from "./append-only.js";
import { rowCheckOn, tenantScopedClassOf } from "./service-tenancy.js";
import { generatableObjects, isReport } from "./source-detect.js";
import { pkInfoOf } from "./pk-resolver.js";
import { tphPlan } from "./templates/tph-discriminator.js";
import { isTphSubtype } from "./tph.js";

export type SecurityHttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export type SecurityTestCaseKind =
  | "unauthenticated"
  | "forbidden"
  | "granted"
  | "limit_too_large"
  | "cross_tenant"
  | "refused_row"
  | "route_inventory";

export const SECURITY_TEST_SURFACES = ["all", "routes", "routes-hono", "service"] as const;
export type SecurityTestSurface = (typeof SECURITY_TEST_SURFACES)[number];

export function assertSecurityTestSurface(surface: unknown): asserts surface is SecurityTestSurface | "auto" {
  if (surface === "auto" || (typeof surface === "string" && (SECURITY_TEST_SURFACES as readonly string[]).includes(surface))) {
    return;
  }
  throw new Error(
    `unknown security-tests surface ${JSON.stringify(surface)}: expected "auto", ${SECURITY_TEST_SURFACES.map((s) => `"${s}"`).join(", ")}.`,
  );
}

/** One generated HTTP route in the security test plan. */
export interface SecurityTestRouteEntry {
  readonly method: SecurityHttpMethod;
  /** Canonical path with `{param}` placeholders and `apiPrefix` applied. */
  readonly path: string;
  /**
   * Permission name the route asks the policy about, or `null` when the route asks none
   * (`@public` operation/transition, read-only 405 refusal, or derived CRUD under `api.guard: open`).
   */
  readonly permission: string | null;
  /** True for paginated list endpoints subject to `maxLimit` (`400 limit_too_large`). */
  readonly paginated: boolean;
  /** True for explicit 405 refusal routes mounted on read-only projections and reports. */
  readonly readOnlyRefusal?: true;
  /** True on the one item route per object that must hide another tenant's row (ADR-0072). */
  readonly crossTenant?: true;
  /** True on a route that asks the policy again with the stored row (ADR-0073). */
  readonly rowChecked?: true;
  /** The path parameter that carries the row's key, when it is not `id`. */
  readonly keyParam?: string;
  /** Owning entity/object name for `harness.sampleId(entity, param)` lookups (renderer hint). */
  readonly entityName?: string;
  /** Default sample values for `{param}` path segments (renderer hint). */
  readonly sampleParams?: Readonly<Record<string, string>>;
  /** Minimal valid JSON body for write/command routes (renderer hint). */
  readonly sampleBody?: Readonly<Record<string, unknown>>;
  /** Minimal valid query string parameters for GET/DELETE operations with `@inputRef` (renderer hint). */
  readonly sampleQuery?: Readonly<Record<string, string>>;
}

/** One test case derived from the model. */
export interface SecurityTestCase {
  /** Uppercase HTTP verb, or `null` for the suite-level `route_inventory` case. */
  readonly method: SecurityHttpMethod | null;
  /** Canonical `{param}` path with `apiPrefix` applied, or `null` for `route_inventory`. */
  readonly path: string | null;
  readonly case: SecurityTestCaseKind;
  /**
   * Permission the test passes to `harness.as([permission])` (`granted`, and `limit_too_large`,
   * `cross_tenant` and `refused_row` when the route is guarded); `null` otherwise.
   */
  readonly permission: string | null;
  /** Present only on `limit_too_large`: `maxLimit + 1`. */
  readonly limit?: number;
}

/** Full security test plan for one model. */
export interface SecurityTestPlan {
  readonly guarded: boolean;
  readonly maxLimit: number;
  readonly routes: readonly SecurityTestRouteEntry[];
  readonly cases: readonly SecurityTestCase[];
}

/** Pure cross-port conformance shape (strips TypeScript renderer hints). */
export interface SecurityTestConformancePlan {
  readonly guarded: boolean;
  readonly maxLimit: number;
  readonly routes: ReadonlyArray<{
    readonly method: SecurityHttpMethod;
    readonly path: string;
    readonly permission: string | null;
    readonly paginated: boolean;
    readonly readOnlyRefusal?: true;
  }>;
  readonly cases: readonly SecurityTestCase[];
}

export interface SecurityTestPlanOpts {
  /** API mount prefix (e.g. `"/api"`). Default `""`. */
  readonly apiPrefix?: string;
  /** Narrow mounted CRUD verbs (same option as `routesFile` / `openApiFile`). */
  readonly expose?: ExposeOption;
  /** Narrow which objects are covered. */
  readonly filter?: (obj: MetaObject) => boolean;
  /** Additional object predicate from a sibling routes generator in the same run. */
  readonly mounted?: (obj: MetaObject) => boolean;
  /** Which route surface to enumerate. Default `"all"` (canonical cross-port model surface). */
  readonly surface?: SecurityTestSurface;
  /** Pre-computed relation map (computed from `root` if omitted). */
  readonly relationMap?: RelationMap;
}

const METHOD_RANK: Readonly<Record<SecurityHttpMethod, number>> = {
  GET: 0,
  POST: 1,
  PATCH: 2,
  PUT: 3,
  DELETE: 4,
};

function normalizePrefix(prefix: string | undefined): string {
  if (!prefix) return "";
  const trimmed = prefix.replace(/\/+$/, "");
  if (trimmed === "" || trimmed === "/") return "";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function withPrefix(prefix: string, path: string): string {
  const clean = path.startsWith("/") ? path : `/${path}`;
  return `${prefix}${clean}`;
}

/** Convert `:param` (Fastify/Hono) to `{param}` (canonical OpenAPI / cross-port form). */
function canonicalPath(path: string): string {
  return path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, "{$1}");
}

function sampleIdForSubtype(subType: string | undefined, nonDestructive = false): string {
  if (subType === FIELD_SUBTYPE_UUID) return "00000000-0000-0000-0000-000000000000";
  if (subType === FIELD_SUBTYPE_STRING) return nonDestructive ? "nonexistent" : "sample";
  return nonDestructive ? "999999" : "1";
}

function keySubtypeOf(obj: MetaObject | undefined, fieldName?: string): string | undefined {
  if (obj === undefined) return undefined;
  const targetName = fieldName ?? (isProjection(obj) ? itemRouteField(obj) : pkInfoOf(obj)?.fieldName);
  if (targetName === undefined) return undefined;
  return obj.fields().find((f) => f.name === targetName)?.subType;
}

function sampleScalarForField(field: MetaField): unknown {
  switch (field.subType) {
    case FIELD_SUBTYPE_STRING: {
      const fmt = field.attr(FIELD_ATTR_STRING_FORMAT);
      if (fmt === STRING_FORMAT_EMAIL) return "a@example.com";
      if (fmt === STRING_FORMAT_HOSTNAME) return "example.com";
      return "a";
    }
    case FIELD_SUBTYPE_URI:
      return "https://example.com";
    case FIELD_SUBTYPE_INET:
      return "127.0.0.1";
    case FIELD_SUBTYPE_INT:
    case FIELD_SUBTYPE_LONG:
    case FIELD_SUBTYPE_DOUBLE:
    case FIELD_SUBTYPE_FLOAT:
    case FIELD_SUBTYPE_CURRENCY:
      return 1;
    case FIELD_SUBTYPE_DECIMAL:
      return "1.00";
    case FIELD_SUBTYPE_BOOLEAN:
      return true;
    case FIELD_SUBTYPE_ENUM: {
      const vals = enumValues(field);
      return vals?.[0] ?? "a";
    }
    case FIELD_SUBTYPE_DATE:
      return "2025-01-01";
    case FIELD_SUBTYPE_TIME:
      return "12:00:00";
    case FIELD_SUBTYPE_TIMESTAMP:
      return "2025-01-01T00:00:00Z";
    case FIELD_SUBTYPE_UUID:
      return "00000000-0000-0000-0000-000000000000";
    case FIELD_SUBTYPE_DURATION:
      return "PT1S";
    case FIELD_SUBTYPE_OBJECT:
    case FIELD_SUBTYPE_MAP:
      return {};
    default:
      return "a";
  }
}

/** Synthesize a minimal valid sample payload for an operation's `@inputRef` value object. */
export function samplePayloadForInput(
  input: MetaObject,
  excludeKeyField?: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of input.fields()) {
    if (f.name === excludeKeyField) continue;
    if (f.attr(FIELD_ATTR_REQUIRED) !== true) continue;
    const scalar = sampleScalarForField(f);
    out[f.name] = f.resolvedIsArray() && f.subType !== FIELD_SUBTYPE_MAP ? [scalar] : scalar;
  }
  return out;
}

function sampleQueryForInput(
  input: MetaObject,
  excludeKeyField?: string,
): Record<string, string> | undefined {
  const payload = samplePayloadForInput(input, excludeKeyField);
  const entries = Object.entries(payload);
  if (entries.length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of entries) {
    out[k] = typeof v === "object" && v !== null ? JSON.stringify(v) : String(v);
  }
  return out;
}

function verbsOf(
  fixed: readonly CrudVerb[],
  obj: MetaObject,
  expose: ExposeOption | undefined,
): ReadonlySet<CrudVerb> {
  return new Set<CrudVerb>(intersectExpose([...fixed], resolveExpose(obj, expose)));
}

function addM2mRoutes(
  out: SecurityTestRouteEntry[],
  source: MetaObject,
  basePath: string,
  relationMap: RelationMap,
  guarded: boolean,
): void {
  const sampleId = sampleIdForSubtype(keySubtypeOf(source));
  for (const entry of relationMap.get(source.name) ?? []) {
    if (entry.junctionEntity === undefined) continue;
    out.push({
      method: "GET",
      path: `${basePath}/{id}/${entry.name}`,
      permission: guarded ? crudPermission(entry.target, "list") : null,
      paginated: false,
      entityName: source.name,
      sampleParams: { id: sampleId },
    });
  }
}

/** The verbs and shape {@link addCrudRoutesForObject} mounts, after the object and its path. */
type CrudRouteShape = [verbs: ReadonlySet<CrudVerb>, guarded: boolean, readOnly: boolean, report: boolean, keyed: boolean];

function addCrudRoutesForObject(
  out: SecurityTestRouteEntry[],
  root: MetaRoot,
  obj: MetaObject,
  basePath: string,
  verbs: ReadonlySet<CrudVerb>,
  guarded: boolean,
  readOnly: boolean,
  report: boolean,
  keyed: boolean,
): void {
  const sampleId = sampleIdForSubtype(keySubtypeOf(obj));
  const itemPath = `${basePath}/{id}`;
  // Under `tenancy` a shared object's writes and the tenant's own create answer 405 (ADR-0072), as an
  // `appendOnly` object's update and delete do (ADR-0074).
  const refused = (v: CrudVerb): boolean => refusedVerb(obj, root, v);
  const perm = (v: CrudVerb): string | null => (guarded && !refused(v) ? crudPermission(obj, v) : null);
  const refusal = (v: CrudVerb) => (refused(v) ? { readOnlyRefusal: true as const } : {});

  if (readOnly) {
    out.push({
      method: "GET",
      path: basePath,
      permission: perm("list"),
      paginated: !report,
      entityName: obj.name,
    });
    out.push({
      method: "POST",
      path: basePath,
      permission: null,
      paginated: false,
      readOnlyRefusal: true,
      entityName: obj.name,
    });
    if (keyed) {
      out.push({
        method: "GET",
        path: itemPath,
        permission: perm("get"),
        paginated: false,
        entityName: obj.name,
        sampleParams: { id: sampleId },
      });
      for (const m of ["PATCH", "PUT", "DELETE"] as const) {
        out.push({
          method: m,
          path: itemPath,
          permission: null,
          paginated: false,
          readOnlyRefusal: true,
          entityName: obj.name,
          sampleParams: { id: sampleId },
        });
      }
    }
    return;
  }

  if (verbs.has("list")) {
    out.push({
      method: "GET",
      path: basePath,
      permission: perm("list"),
      paginated: true,
      entityName: obj.name,
    });
  }
  if (verbs.has("create")) {
    out.push({
      method: "POST",
      path: basePath,
      permission: perm("create"),
      paginated: false,
      ...refusal("create"),
      entityName: obj.name,
      sampleBody: {},
    });
  }
  if (verbs.has("get")) {
    out.push({
      method: "GET",
      path: itemPath,
      permission: perm("get"),
      paginated: false,
      entityName: obj.name,
      sampleParams: { id: sampleId },
    });
  }
  if (verbs.has("update")) {
    for (const m of ["PATCH", "PUT"] as const) {
      out.push({
        method: m,
        path: itemPath,
        permission: perm("update"),
        paginated: false,
        ...refusal("update"),
        entityName: obj.name,
        sampleParams: { id: sampleId },
        sampleBody: {},
      });
    }
  }
  if (verbs.has("delete")) {
    out.push({
      method: "DELETE",
      path: itemPath,
      permission: perm("delete"),
      paginated: false,
      ...refusal("delete"),
      entityName: obj.name,
      // Use a non-colliding sample id so DELETE does not destroy seeded row `1` before keyed operations run.
      sampleParams: { id: sampleIdForSubtype(keySubtypeOf(obj), true) },
    });
  }
}

/** A lifecycle's derived commands; on a shared object each is a write, so it answers 405 (ADR-0072). */
function addTransitionRoutes(out: SecurityTestRouteEntry[], e: ServiceEntity, basePath: string, sampleId: string, rowCheck: boolean): void {
  const route = (name: string) => ({
    method: "POST" as const,
    path: `${basePath}/{id}/${name}`,
    paginated: false,
    entityName: e.obj.name,
    sampleParams: { id: sampleId },
    sampleBody: {},
  });
  for (const c of e.commands) {
    const permission = c.permission ?? null;
    out.push({ ...route(c.transition.name), permission, ...(rowCheck && permission !== null && { rowChecked: true }) });
  }
  for (const name of e.refusedTransitions) out.push({ ...route(name), permission: null, readOnlyRefusal: true });
}

/** Mark the first served item route of each object whose rows belong to a tenant (ADR-0072). */
function markCrossTenant(routes: SecurityTestRouteEntry[], itemPaths: ReadonlySet<string>): SecurityTestRouteEntry[] {
  const marked = new Set<string>();
  return routes.map((r) => {
    if (r.readOnlyRefusal === true || !itemPaths.has(r.path) || marked.has(r.path)) return r;
    marked.add(r.path);
    return { ...r, crossTenant: true };
  });
}

function addDeclaredOperationRoute(
  out: SecurityTestRouteEntry[],
  op: ServiceOperation,
  prefix: string,
  rowCheck: boolean,
): void {
  const path = canonicalPath(withPrefix(prefix, op.path));
  const fromQuery = op.method === "GET" || op.method === "DELETE";
  const targetObj = op.target?.obj;
  const params: Record<string, string> = {};
  for (const [, name] of path.matchAll(/\{([^}]+)\}/g)) {
    if (name !== undefined) {
      params[name] = sampleIdForSubtype(keySubtypeOf(targetObj, name));
    }
  }
  const sampleBody =
    !fromQuery
      ? (op.input !== undefined ? samplePayloadForInput(op.input, op.inputKeyField) : {})
      : undefined;
  const sampleQuery =
    fromQuery && op.input !== undefined
      ? sampleQueryForInput(op.input, op.inputKeyField)
      : undefined;

  out.push({
    method: op.method,
    path,
    permission: op.permission ?? null,
    paginated: false,
    ...(targetObj !== undefined && { entityName: targetObj.name }),
    ...(Object.keys(params).length > 0 && { sampleParams: params }),
    ...(sampleBody !== undefined && { sampleBody }),
    ...(sampleQuery !== undefined && { sampleQuery }),
    ...(rowCheck && op.keyed && op.permission !== undefined && { rowChecked: true as const, keyParam: op.target!.keyField }),
  });
}

function compareRoutes(a: SecurityTestRouteEntry, b: SecurityTestRouteEntry): number {
  const p = compareCodeUnits(a.path, b.path);
  if (p !== 0) return p;
  return METHOD_RANK[a.method] - METHOD_RANK[b.method];
}

function deduplicateAndSort(entries: readonly SecurityTestRouteEntry[]): SecurityTestRouteEntry[] {
  const seen = new Map<string, SecurityTestRouteEntry>();
  for (const e of entries) {
    const key = `${e.method} ${e.path}`;
    if (!seen.has(key)) seen.set(key, e);
  }
  return [...seen.values()].sort(compareRoutes);
}

/**
 * Derive the complete, deterministic security test plan for `root`.
 *
 * Cross-port contract (`fixtures/security-tests-conformance/`): with default `surface: "all"`,
 * every port derives the exact same `routes` and `cases` list from the model and config.
 */
export function securityTestPlan(root: MetaRoot, opts: SecurityTestPlanOpts = {}): SecurityTestPlan {
  const surface = opts.surface ?? "all";
  assertSecurityTestSurface(surface);
  const prefix = normalizePrefix(opts.apiPrefix);
  const guarded = apiGuardOf(root) === API_GUARD_REQUIRED;
  const maxLimit = apiPaginationOf(root)?.maxLimit ?? DEFAULT_MAX_PAGE_LIMIT;
  const relationMap = opts.relationMap ?? buildRelationMap(root);
  const matchesObj = (o: MetaObject): boolean =>
    (opts.filter === undefined || opts.filter(o)) && (opts.mounted === undefined || opts.mounted(o));

  const rawRoutes: SecurityTestRouteEntry[] = [];
  const tenantItemPaths = new Set<string>();
  const rowCheck = rowCheckOn(root);
  const itemPaths = new Set<string>();
  const addCrud = (obj: MetaObject, basePath: string, ...rest: CrudRouteShape): void => {
    if (tenantScopedClassOf(obj, root) !== undefined) tenantItemPaths.add(`${basePath}/{id}`);
    if (rowCheck) itemPaths.add(`${basePath}/{id}`);
    addCrudRoutesForObject(rawRoutes, root, obj, basePath, ...rest);
  };

  if (surface === "service") {
    for (const pkg of serviceModelOf(root, { matches: matchesObj })) {
      for (const e of pkg.entities) {
        const basePath = withPrefix(prefix, e.path);
        const readOnly = e.kind !== "entity";
        const report = e.kind === "report";
        const keyed = e.verbs.includes("get");
        const verbs = readOnly ? new Set<CrudVerb>(e.verbs) : verbsOf([...e.verbs, ...e.refusedVerbs], e.obj, opts.expose);
        addCrud(e.obj, basePath, verbs, guarded, readOnly, report, keyed);
        const sampleId = sampleIdForSubtype(keySubtypeOf(e.obj, e.keyField));
        for (const r of e.relations) {
          rawRoutes.push({
            method: "GET",
            path: `${basePath}/{id}/${r.name}`,
            permission: guarded ? r.permission : null,
            paginated: false,
            entityName: e.obj.name,
            sampleParams: { id: sampleId },
          });
        }
        addTransitionRoutes(rawRoutes, e, basePath, sampleId, rowCheck);
      }
      for (const op of pkg.operations) {
        addDeclaredOperationRoute(rawRoutes, op, prefix, rowCheck);
      }
    }
  } else {
    // "all", "routes", or "routes-hono"
    const objects = generatableObjects(root.children().filter(isMetaObject), root)
      .filter((o) => servesReadApi(o) && !isTphSubtype(o) && matchesObj(o));

    for (const obj of objects) {
      const basePath = servedPath(obj, prefix);
      const report = isReport(obj);
      if (isProjection(obj)) {
        addCrud(
          obj,
          basePath,
          new Set<CrudVerb>(hasItemRoute(obj) ? ["list", "get"] : ["list"]),
          guarded,
          true,
          report,
          hasItemRoute(obj),
        );
        continue;
      }

      if (surface === "routes-hono") {
        // Flat Hono (`routesFileHono`) mounts full CRUD on non-subtype entities and skips TPH subtypes & M:N.
        addCrud(
          obj,
          basePath,
          verbsOf(CRUD_VERBS, obj, opts.expose),
          guarded,
          false,
          false,
          true,
        );
        continue;
      }

      const plan = tphPlan(obj, root);
      const baseVerbs = verbsOf(plan === null ? CRUD_VERBS : TPH_POLYMORPHIC_VERBS, obj, opts.expose);
      addCrud(obj, basePath, baseVerbs, guarded, false, false, true);
      addM2mRoutes(rawRoutes, obj, basePath, relationMap, guarded);

      if (plan !== null) {
        for (const { entity, routeSegment } of plan.subtypes) {
          const subPath = `${basePath}/${routeSegment}`;
          addCrud(
            entity,
            subPath,
            verbsOf(CRUD_VERBS, obj, opts.expose),
            guarded,
            false,
            false,
            true,
          );
          addM2mRoutes(rawRoutes, entity, subPath, relationMap, guarded);
        }
      }
    }

    if (surface === "all") {
      // Include derived transition commands and declared operations from the service walk.
      for (const pkg of serviceModelOf(root, { matches: matchesObj })) {
        for (const e of pkg.entities) {
          const basePath = withPrefix(prefix, e.path);
          const sampleId = sampleIdForSubtype(keySubtypeOf(e.obj, e.keyField));
          addTransitionRoutes(rawRoutes, e, basePath, sampleId, rowCheck);
        }
        for (const op of pkg.operations) {
          addDeclaredOperationRoute(rawRoutes, op, prefix, rowCheck);
        }
      }
    }
  }

  const routes = markCrossTenant(deduplicateAndSort(rawRoutes), tenantItemPaths)
    .map((r) => (r.permission !== null && itemPaths.has(r.path) ? { ...r, rowChecked: true as const } : r));
  const cases: SecurityTestCase[] = [];
  for (const r of routes) {
    if (r.permission !== null) {
      cases.push(
        { method: r.method, path: r.path, case: "unauthenticated", permission: null },
        { method: r.method, path: r.path, case: "forbidden", permission: null },
        { method: r.method, path: r.path, case: "granted", permission: r.permission },
      );
    }
    if (r.crossTenant === true) {
      cases.push({ method: r.method, path: r.path, case: "cross_tenant", permission: r.permission });
    }
    if (r.rowChecked === true) {
      cases.push({ method: r.method, path: r.path, case: "refused_row", permission: r.permission });
    }
    if (r.paginated) {
      cases.push({
        method: r.method,
        path: r.path,
        case: "limit_too_large",
        permission: r.permission,
        limit: maxLimit + 1,
      });
    }
  }
  if (routes.length > 0) {
    cases.push({ method: null, path: null, case: "route_inventory", permission: null });
  }

  return { guarded, maxLimit, routes, cases };
}

/** Strip TypeScript-specific renderer hints to produce the cross-port conformance JSON shape. */
export function toSecurityTestConformancePlan(plan: SecurityTestPlan): SecurityTestConformancePlan {
  return {
    guarded: plan.guarded,
    maxLimit: plan.maxLimit,
    routes: plan.routes.map((r) => ({
      method: r.method,
      path: r.path,
      permission: r.permission,
      paginated: r.paginated,
      ...(r.readOnlyRefusal === true && { readOnlyRefusal: true }),
    })),
    cases: plan.cases,
  };
}
