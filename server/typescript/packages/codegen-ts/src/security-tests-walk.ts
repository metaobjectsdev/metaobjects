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
  DB_COLUMN_TYPE_JSONB,
  DEFAULT_MAX_PAGE_LIMIT,
  FIELD_ATTR_DB_COLUMN_TYPE, hasStartingValue, FIELD_ATTR_OBJECT_REF, FIELD_ATTR_PRECISION, FIELD_ATTR_SCALE,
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
  VALIDATOR_ATTR_EQUALS, VALIDATOR_ATTR_FIELD, VALIDATOR_ATTR_FIELDS, VALIDATOR_ATTR_LEFT, VALIDATOR_ATTR_OP, VALIDATOR_ATTR_RIGHT, VALIDATOR_ATTR_WHEN,
  VALIDATOR_SUBTYPE_AT_LEAST_ONE, VALIDATOR_SUBTYPE_COMPARISON, VALIDATOR_SUBTYPE_EXACTLY_ONE, VALIDATOR_SUBTYPE_PRESENT_IFF, VALIDATOR_SUBTYPE_REQUIRED_WHEN,
  apiGuardOf,
  apiPaginationOf,
  crudPermission,
  isMetaObject,
  refTarget,
  type MetaField,
  type MetaObject,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import { libraryManifests, type LibraryManifest } from "@metaobjectsdev/metadata/library";
import { compareCodeUnits } from "./code-unit-order.js";
import { hasCompositeKey, hasItemRoute, itemRouteField, servedPath, servesReadApi } from "./api-surface.js";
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
import { compareKind, crossFieldLiteral, fieldBounds } from "./templates/zod-validators.js";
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
  /** True on a declared `operation.command` or `operation.query` (renderer hint). */
  readonly declaredOperation?: true;
  /** Declared operation name, when `declaredOperation` is true (renderer hint). */
  readonly operationName?: string;
  /**
   * When present on a row-checked operation, sample input synthesis could not satisfy the
   * operation's metadata validation rules, so the refused-row test is emitted as skipped
   * ("not covered") naming the operation and this reason instead of passing or failing with 400.
   */
  readonly rowCheckNotCoveredReason?: string;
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

/**
 * A declared operation owned by a library whose own runtime answers it (manifest `runtime`),
 * not mounted by the project's generated routes. Allowed in `route_inventory`, with no
 * generated 401/403 assertions, and named in plain words in the generated file.
 */
export interface SecurityTestLibraryRuntimeRoute {
  readonly method: SecurityHttpMethod;
  /** Canonical path with `{param}` placeholders and `apiPrefix` applied. */
  readonly path: string;
  /** Library name from its manifest (e.g. `"timers"`). */
  readonly library: string;
  /** Runtime package(s) declared in the library manifest for TypeScript. */
  readonly runtimePackages: readonly string[];
}

/** Full security test plan for one model. */
export interface SecurityTestPlan {
  readonly guarded: boolean;
  readonly maxLimit: number;
  readonly routes: readonly SecurityTestRouteEntry[];
  readonly cases: readonly SecurityTestCase[];
  /**
   * Operations declared by a library whose own runtime answers them (manifest `runtime`),
   * not mounted by generated routes. Omitted when empty.
   */
  readonly libraryRuntimeRoutes?: readonly SecurityTestLibraryRuntimeRoute[];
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
  /**
   * Opted-in library manifests from the run (`GenContext.libraries`). Absent: all shipped
   * manifests (`libraryManifests()`). Empty array: no library manifests apply.
   */
  readonly libraries?: readonly LibraryManifest[];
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

const INTEGER_SUBTYPES: ReadonlySet<string> = new Set([FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_CURRENCY]);

function sampleStringForField(field: MetaField, note: (reason: string) => void): string {
  if (field.attr(FIELD_ATTR_DB_COLUMN_TYPE) === DB_COLUMN_TYPE_JSONB) return "a";
  const { minLen, maxLen, pattern } = fieldBounds(field);
  if (minLen !== undefined && maxLen !== undefined && minLen > maxLen) {
    note(`field "${field.name}" has minLength ${minLen} > maxLength ${maxLen}`);
    return "a";
  }
  const fits = (s: string): boolean => {
    if ((minLen !== undefined && s.length < minLen) || (maxLen !== undefined && s.length > maxLen)) return false;
    if (pattern === undefined) return true;
    try { return new RegExp(pattern).test(s); } catch { return false; }
  };
  const fmt = field.attr(FIELD_ATTR_STRING_FORMAT);
  if (fmt === STRING_FORMAT_EMAIL || fmt === STRING_FORMAT_HOSTNAME) {
    const candidates = fmt === STRING_FORMAT_EMAIL
      ? ["a@example.com", "a@b.co", ...(minLen !== undefined && minLen > 13 && minLen - 12 <= 64 ? [`${"a".repeat(minLen - 12)}@example.com`] : [])]
      : ["example.com", "a.co", ...(minLen !== undefined && minLen > 11 && minLen - 4 <= 63 ? [`${"a".repeat(minLen - 4)}.com`] : [])];
    for (const c of candidates) if (fits(c)) return c;
    note(`field "${field.name}" ${fmt} format constraints could not be met`);
    return candidates[0]!;
  }
  const len = maxLen === 0 ? 0 : Math.max(1, minLen ?? 1);
  const plain = "a".repeat(len);
  if (pattern === undefined) return plain;
  for (const c of len === 0 ? [""] : [plain, "A".repeat(len), "0".repeat(len)]) if (fits(c)) return c;
  const raw = pattern.startsWith("^(?:") && pattern.endsWith(")$") ? pattern.slice(4, -2) : pattern;
  note(`field "${field.name}" pattern ${JSON.stringify(raw)} did not match a plain sample`);
  return plain;
}

function sampleNumberForField(field: MetaField, note: (reason: string) => void): number {
  const { numMin, numMax } = fieldBounds(field);
  if (numMin !== undefined && numMax !== undefined && numMin > numMax) {
    note(`field "${field.name}" has min ${numMin} > max ${numMax}`);
    return 1;
  }
  if ((numMin === undefined || 1 >= numMin) && (numMax === undefined || 1 <= numMax)) return 1;
  if (INTEGER_SUBTYPES.has(field.subType)) {
    const lo = numMin !== undefined ? Math.ceil(numMin) : undefined;
    const hi = numMax !== undefined ? Math.floor(numMax) : undefined;
    if (lo !== undefined && hi !== undefined && lo > hi) {
      note(`field "${field.name}" has no integer in [${numMin}, ${numMax}]`);
      return 1;
    }
    return lo ?? hi ?? 1;
  }
  return numMin ?? numMax ?? 1;
}

function sampleDecimalForField(field: MetaField, note: (reason: string) => void): string {
  const precision = typeof field.attr(FIELD_ATTR_PRECISION) === "number" ? (field.attr(FIELD_ATTR_PRECISION) as number) : undefined;
  const scale = typeof field.attr(FIELD_ATTR_SCALE) === "number" ? (field.attr(FIELD_ATTR_SCALE) as number) : undefined;
  if (precision !== undefined && scale !== undefined && scale > precision) {
    note(`field "${field.name}" has scale ${scale} > precision ${precision}`);
    return "1.00";
  }
  if ((scale === undefined || scale >= 2) && (precision === undefined || (precision >= 3 && (scale === undefined || precision - scale >= 1)))) return "1.00";
  if (scale === 0) return precision === 0 ? "0" : "1";
  if (scale !== undefined && scale > 0) return (precision !== undefined ? precision - scale : 1) >= 1 ? `1.${"0".repeat(scale)}` : `0.${"0".repeat(scale - 1)}1`;
  return "1";
}

function sampleScalarForField(field: MetaField, note: (reason: string) => void, seen: ReadonlySet<string>): unknown {
  switch (field.subType) {
    case FIELD_SUBTYPE_STRING:
      return sampleStringForField(field, note);
    case FIELD_SUBTYPE_URI:
      return "https://example.com";
    case FIELD_SUBTYPE_INET:
      return "127.0.0.1";
    case FIELD_SUBTYPE_INT:
    case FIELD_SUBTYPE_LONG:
    case FIELD_SUBTYPE_DOUBLE:
    case FIELD_SUBTYPE_FLOAT:
    case FIELD_SUBTYPE_CURRENCY:
      return sampleNumberForField(field, note);
    case FIELD_SUBTYPE_DECIMAL:
      return sampleDecimalForField(field, note);
    case FIELD_SUBTYPE_BOOLEAN:
      return true;
    case FIELD_SUBTYPE_ENUM: {
      const vals = enumValues(field);
      if (vals !== undefined && vals.length === 0) note(`enum field "${field.name}" declares no values`);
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
    case FIELD_SUBTYPE_OBJECT: {
      const target = refTarget(field, FIELD_ATTR_OBJECT_REF);
      if (target !== undefined && isMetaObject(target)) {
        const key = target.resolutionKey();
        if (seen.has(key)) { note(`field "${field.name}" has recursive object reference "${target.name}"`); return {}; }
        const nested = synthesizeSamplePayload(target, undefined, new Set([...seen, key]));
        if (nested.unsatisfiableReason !== undefined) note(nested.unsatisfiableReason);
        return nested.payload;
      }
      return {};
    }
    case FIELD_SUBTYPE_MAP:
      return {};
    default:
      return "a";
  }
}

function checkCrossFieldValidators(input: MetaObject, out: Readonly<Record<string, unknown>>, excludeKeyField?: string): string | undefined {
  const present = (name: string): boolean => Object.hasOwn(out, name) || name === excludeKeyField;
  const list = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : typeof raw === "string" ? [raw] : []);
  for (const v of input.validators()) {
    if (v.subType === VALIDATOR_SUBTYPE_AT_LEAST_ONE) {
      const names = list(v.attr(VALIDATOR_ATTR_FIELDS));
      if (names.length > 0 && !names.some(present)) return `validator.atLeastOne on [${names.join(", ")}] is not met by the plain sample`;
    } else if (v.subType === VALIDATOR_SUBTYPE_EXACTLY_ONE) {
      const names = list(v.attr(VALIDATOR_ATTR_FIELDS));
      if (names.length > 0 && names.filter(present).length !== 1) return `validator.exactlyOne on [${names.join(", ")}] is not met by the plain sample`;
    } else if (v.subType === VALIDATOR_SUBTYPE_REQUIRED_WHEN || v.subType === VALIDATOR_SUBTYPE_PRESENT_IFF) {
      const target = v.attr(VALIDATOR_ATTR_FIELD), when = v.attr(VALIDATOR_ATTR_WHEN), equals = v.attr(VALIDATOR_ATTR_EQUALS);
      if (typeof target !== "string" || typeof when !== "string") continue;
      if (when === excludeKeyField && (v.subType === VALIDATOR_SUBTYPE_PRESENT_IFF || !present(target))) return `validator.${v.subType} on "${target}" depends on runtime key "${when}"`;
      const whenField = input.fields().find((f) => f.name === when);
      let open = false;
      if (whenField !== undefined && Object.hasOwn(out, when)) {
        const { lit, numeric } = crossFieldLiteral(equals, whenField);
        open = numeric ? Number(out[when]) === Number(lit) : out[when] === JSON.parse(lit);
      }
      if ((open && !present(target)) || (v.subType === VALIDATOR_SUBTYPE_PRESENT_IFF && !open && present(target))) return `validator.${v.subType} on "${target}" is not met by the plain sample`;
    } else if (v.subType === VALIDATOR_SUBTYPE_COMPARISON) {
      const left = v.attr(VALIDATOR_ATTR_LEFT), right = v.attr(VALIDATOR_ATTR_RIGHT), op = v.attr(VALIDATOR_ATTR_OP);
      if (typeof left !== "string" || typeof right !== "string" || typeof op !== "string" || !present(left) || !present(right)) continue;
      const d = compareKind(input.fields().find((f) => f.name === left)) === "number" ? Number(out[left]) - Number(out[right]) : String(out[left]) < String(out[right]) ? -1 : String(out[left]) > String(out[right]) ? 1 : 0;
      const ok = op === "lt" ? d < 0 : op === "lte" ? d <= 0 : op === "gt" ? d > 0 : op === "gte" ? d >= 0 : op === "eq" ? d === 0 : op === "ne" ? d !== 0 : false;
      if (left === excludeKeyField || right === excludeKeyField || !ok) return `validator.comparison (${left} ${op} ${right}) is not met by the plain sample`;
    }
  }
  return undefined;
}

function synthesizeSamplePayload(
  input: MetaObject,
  excludeKeyField?: string,
  seen: ReadonlySet<string> = new Set([input.resolutionKey()]),
): { readonly payload: Record<string, unknown>; readonly unsatisfiableReason?: string } {
  const out: Record<string, unknown> = {};
  let unsatisfiableReason: string | undefined;
  const note = (reason: string) => { unsatisfiableReason ??= reason; };
  for (const f of input.fields()) {
    if (f.name === excludeKeyField) continue;
    const b = fieldBounds(f);
    if (!b.isRequired || hasStartingValue(f)) continue;
    if (f.resolvedIsArray() && f.subType !== FIELD_SUBTYPE_MAP) {
      if (b.arrMin !== undefined && b.arrMax !== undefined && b.arrMin > b.arrMax) { note(`field "${f.name}" has array min ${b.arrMin} > max ${b.arrMax}`); out[f.name] = []; continue; }
      if (b.arrMax === 0) { out[f.name] = []; continue; }
      const elem = sampleScalarForField(f, note, seen);
      out[f.name] = Array.from({ length: Math.max(1, b.arrMin ?? 1) }, () => elem);
    } else {
      out[f.name] = sampleScalarForField(f, note, seen);
    }
  }
  unsatisfiableReason ??= checkCrossFieldValidators(input, out, excludeKeyField);
  return unsatisfiableReason === undefined ? { payload: out } : { payload: out, unsatisfiableReason };
}

/** Synthesize a minimal valid sample payload for an operation's `@inputRef` value object. */
export function samplePayloadForInput(input: MetaObject, excludeKeyField?: string): Record<string, unknown> {
  return synthesizeSamplePayload(input, excludeKeyField).payload;
}

function synthesizeSampleQuery(
  input: MetaObject,
  excludeKeyField?: string,
): { readonly query: Record<string, string> | undefined; readonly unsatisfiableReason?: string } {
  const { payload, unsatisfiableReason: initialReason } = synthesizeSamplePayload(input, excludeKeyField);
  let unsatisfiableReason = initialReason;
  const entries = Object.entries(payload);
  if (entries.length === 0) return unsatisfiableReason === undefined ? { query: undefined } : { query: undefined, unsatisfiableReason };
  const out: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (Array.isArray(v)) {
      if (v.length === 1) out[k] = typeof v[0] === "object" && v[0] !== null ? JSON.stringify(v[0]) : String(v[0]);
      else { out[k] = JSON.stringify(v); unsatisfiableReason ??= `query field "${k}" requires an array of length ${v.length}`; }
    } else {
      out[k] = typeof v === "object" && v !== null ? JSON.stringify(v) : String(v);
    }
  }
  return unsatisfiableReason === undefined ? { query: out } : { query: out, unsatisfiableReason };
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
  const bodySynth =
    !fromQuery && op.input !== undefined
      ? synthesizeSamplePayload(op.input, op.inputKeyField)
      : undefined;
  const querySynth =
    fromQuery && op.input !== undefined
      ? synthesizeSampleQuery(op.input, op.inputKeyField)
      : undefined;
  const sampleBody = !fromQuery ? (bodySynth !== undefined ? bodySynth.payload : {}) : undefined;
  const sampleQuery = querySynth?.query;
  const unsatisfiableReason = bodySynth?.unsatisfiableReason ?? querySynth?.unsatisfiableReason;
  const isRowChecked = rowCheck && op.keyed && op.permission !== undefined;

  out.push({
    method: op.method,
    path,
    permission: op.permission ?? null,
    paginated: false,
    declaredOperation: true,
    operationName: op.name,
    ...(targetObj !== undefined && { entityName: targetObj.name }),
    ...(Object.keys(params).length > 0 && { sampleParams: params }),
    ...(sampleBody !== undefined && { sampleBody }),
    ...(sampleQuery !== undefined && { sampleQuery }),
    ...(isRowChecked && {
      rowChecked: true as const,
      keyParam: op.target!.keyField,
      ...(unsatisfiableReason !== undefined && { rowCheckNotCoveredReason: unsatisfiableReason }),
    }),
  });
}

function libraryRuntimeByPackage(
  libraries: readonly LibraryManifest[] | undefined,
): ReadonlyMap<string, { readonly library: string; readonly runtimePackages: readonly string[] }> {
  const manifests = libraries ?? Object.values(libraryManifests());
  const out = new Map<string, { readonly library: string; readonly runtimePackages: readonly string[] }>();
  for (const m of manifests) {
    const runtimePackages = m.runtime?.typescript;
    if (runtimePackages === undefined || runtimePackages.length === 0) continue;
    for (const pkg of m.packages ?? []) {
      out.set(pkg, { library: m.name, runtimePackages });
    }
  }
  return out;
}

function addLibraryRuntimeRoute(
  out: SecurityTestLibraryRuntimeRoute[],
  op: ServiceOperation,
  prefix: string,
  lib: { readonly library: string; readonly runtimePackages: readonly string[] },
): void {
  out.push({
    method: op.method,
    path: canonicalPath(withPrefix(prefix, op.path)),
    library: lib.library,
    runtimePackages: lib.runtimePackages,
  });
}

function compareRoutes(a: Pick<SecurityTestRouteEntry, "method" | "path">, b: Pick<SecurityTestRouteEntry, "method" | "path">): number {
  const p = compareCodeUnits(a.path, b.path);
  if (p !== 0) return p;
  return METHOD_RANK[a.method] - METHOD_RANK[b.method];
}

function deduplicateAndSort<T extends Pick<SecurityTestRouteEntry, "method" | "path">>(entries: readonly T[]): T[] {
  const seen = new Map<string, T>();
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
  const rawLibraryRuntimeRoutes: SecurityTestLibraryRuntimeRoute[] = [];
  const libRuntimeByPkg = libraryRuntimeByPackage(opts.libraries);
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
      const libRuntime = libRuntimeByPkg.get(pkg.package);
      for (const op of pkg.operations) {
        if (libRuntime !== undefined) {
          addLibraryRuntimeRoute(rawLibraryRuntimeRoutes, op, prefix, libRuntime);
        } else {
          addDeclaredOperationRoute(rawRoutes, op, prefix, rowCheck);
        }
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

      const item = !hasCompositeKey(obj);
      const writableVerbs = (fixed: readonly CrudVerb[]) => {
        const base = item ? fixed : fixed.filter((v) => v === "list" || v === "create");
        return verbsOf(base, obj, opts.expose);
      };
      if (surface === "routes-hono") {
        // Flat Hono (`routesFileHono`) mounts full CRUD on non-subtype entities and skips TPH subtypes & M:N.
        addCrud(obj, basePath, writableVerbs(CRUD_VERBS), guarded, false, false, item);
        continue;
      }

      const plan = tphPlan(obj, root);
      const baseVerbs = writableVerbs(plan === null ? CRUD_VERBS : TPH_POLYMORPHIC_VERBS);
      addCrud(obj, basePath, baseVerbs, guarded, false, false, item);
      if (item) addM2mRoutes(rawRoutes, obj, basePath, relationMap, guarded);

      if (plan !== null) {
        for (const { entity, routeSegment } of plan.subtypes) {
          const subPath = `${basePath}/${routeSegment}`;
          addCrud(entity, subPath, writableVerbs(CRUD_VERBS), guarded, false, false, item);
          if (item) addM2mRoutes(rawRoutes, entity, subPath, relationMap, guarded);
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
        const libRuntime = libRuntimeByPkg.get(pkg.package);
        for (const op of pkg.operations) {
          if (libRuntime !== undefined) {
            addLibraryRuntimeRoute(rawLibraryRuntimeRoutes, op, prefix, libRuntime);
          } else {
            addDeclaredOperationRoute(rawRoutes, op, prefix, rowCheck);
          }
        }
      }
    } else if (libRuntimeByPkg.size > 0) {
      // Flat routes surfaces never mount declared operations, but operations answered by a
      // library's own runtime are still allowed in route inventory and noted in the suite.
      for (const pkg of serviceModelOf(root, { matches: matchesObj })) {
        const libRuntime = libRuntimeByPkg.get(pkg.package);
        if (libRuntime === undefined) continue;
        for (const op of pkg.operations) {
          addLibraryRuntimeRoute(rawLibraryRuntimeRoutes, op, prefix, libRuntime);
        }
      }
    }
  }

  const routes = markCrossTenant(deduplicateAndSort(rawRoutes), tenantItemPaths)
    .map((r) => (r.permission !== null && itemPaths.has(r.path) ? { ...r, rowChecked: true as const } : r));
  const routeKeys = new Set(routes.map((r) => `${r.method} ${r.path}`));
  const libraryRuntimeRoutes = deduplicateAndSort(rawLibraryRuntimeRoutes)
    .filter((r) => !routeKeys.has(`${r.method} ${r.path}`));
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

  return {
    guarded,
    maxLimit,
    routes,
    cases,
    ...(libraryRuntimeRoutes.length > 0 && { libraryRuntimeRoutes }),
  };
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
