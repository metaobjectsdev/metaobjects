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
  FIELD_ATTR_DB_COLUMN_TYPE,
  FIELD_ATTR_DEFAULT,
  FIELD_ATTR_OBJECT_REF,
  FIELD_ATTR_PRECISION,
  FIELD_ATTR_SCALE,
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
  VALIDATOR_ATTR_EQUALS,
  VALIDATOR_ATTR_FIELD,
  VALIDATOR_ATTR_FIELDS,
  VALIDATOR_ATTR_LEFT,
  VALIDATOR_ATTR_OP,
  VALIDATOR_ATTR_RIGHT,
  VALIDATOR_ATTR_WHEN,
  VALIDATOR_SUBTYPE_AT_LEAST_ONE,
  VALIDATOR_SUBTYPE_COMPARISON,
  VALIDATOR_SUBTYPE_EXACTLY_ONE,
  VALIDATOR_SUBTYPE_PRESENT_IFF,
  VALIDATOR_SUBTYPE_REQUIRED_WHEN,
  apiGuardOf,
  apiPaginationOf,
  crudPermission,
  isMetaObject,
  refTarget,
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
import { fieldBounds } from "./templates/zod-validators.js";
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

const INTEGER_SUBTYPES: ReadonlySet<string> = new Set([
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_CURRENCY,
]);

/** Printable ASCII candidates searched in order when picking a sample character for a regex `[...]` class. */
const PRINTABLE_ASCII_ORDER: string = (() => {
  const seen = new Set<number>();
  const chars: string[] = [];
  const pushRange = (lo: number, hi: number) => {
    for (let c = lo; c <= hi; c++) {
      if (!seen.has(c)) {
        seen.add(c);
        chars.push(String.fromCharCode(c));
      }
    }
  };
  pushRange(97, 122); // a-z
  pushRange(65, 90);  // A-Z
  pushRange(48, 57);  // 0-9
  for (const ch of ["-", "_", ".", "/", ":", " "]) {
    const code = ch.charCodeAt(0);
    if (!seen.has(code)) {
      seen.add(code);
      chars.push(ch);
    }
  }
  pushRange(32, 126);
  return chars.join("");
})();

type RegexNode =
  | { readonly kind: "alt"; readonly branches: readonly RegexNode[] }
  | { readonly kind: "seq"; readonly items: readonly RegexNode[] }
  | { readonly kind: "quant"; readonly node: RegexNode; readonly min: number; readonly max: number }
  | { readonly kind: "lit"; readonly value: string };

function pickCharForClass(rawClass: string): string | undefined {
  let re: RegExp;
  try {
    re = new RegExp(`^${rawClass}$`);
  } catch {
    return undefined;
  }
  for (const ch of PRINTABLE_ASCII_ORDER) {
    if (re.test(ch)) return ch;
  }
  return undefined;
}

/**
 * Parse a subset of JS regular expressions (literals, escapes, character classes, groups,
 * alternation, quantifiers, start/end anchors) into a small AST. Returns `undefined` for
 * lookarounds, backreferences, Unicode property escapes, or malformed syntax.
 */
function parseSimpleRegex(pattern: string): RegexNode | undefined {
  let pos = 0;
  let depth = 0;

  function parseAlt(): RegexNode | undefined {
    const branches: RegexNode[] = [];
    const first = parseSeq();
    if (first === undefined) return undefined;
    branches.push(first);
    while (pos < pattern.length && pattern[pos] === "|") {
      pos++;
      const next = parseSeq();
      if (next === undefined) return undefined;
      branches.push(next);
    }
    return branches.length === 1 ? branches[0] : { kind: "alt", branches };
  }

  function parseSeq(): RegexNode | undefined {
    const items: RegexNode[] = [];
    while (pos < pattern.length) {
      const ch = pattern[pos]!;
      if (ch === "|" || ch === ")") break;
      const atom = parseAtom();
      if (atom === undefined) return undefined;
      const quant = parseQuant(atom);
      if (quant === undefined) return undefined;
      items.push(quant);
    }
    return { kind: "seq", items };
  }

  function parseAtom(): RegexNode | undefined {
    const ch = pattern[pos]!;
    if (ch === "^" || ch === "$") {
      pos++;
      return { kind: "lit", value: "" };
    }
    if (ch === ".") {
      pos++;
      return { kind: "lit", value: "a" };
    }
    if (ch === "(") {
      if (++depth > 32) return undefined;
      pos++;
      if (pattern[pos] === "?") {
        const next = pattern[pos + 1];
        if (next === ":") {
          pos += 2;
        } else if (next === "<" && pattern[pos + 2] !== "=" && pattern[pos + 2] !== "!") {
          const close = pattern.indexOf(">", pos + 2);
          if (close < 0) return undefined;
          pos = close + 1;
        } else {
          // Lookahead, lookbehind, or inline flags — cannot constructively synthesize.
          return undefined;
        }
      }
      const inner = parseAlt();
      if (inner === undefined || pattern[pos] !== ")") return undefined;
      pos++;
      depth--;
      return inner;
    }
    if (ch === "[") {
      const start = pos;
      pos++;
      if (pattern[pos] === "^") pos++;
      if (pattern[pos] === "]") pos++;
      while (pos < pattern.length && pattern[pos] !== "]") {
        if (pattern[pos] === "\\") pos++;
        pos++;
      }
      if (pos >= pattern.length) return undefined;
      pos++;
      const picked = pickCharForClass(pattern.slice(start, pos));
      if (picked === undefined) return undefined;
      return { kind: "lit", value: picked };
    }
    if (ch === "\\") {
      pos++;
      if (pos >= pattern.length) return undefined;
      const esc = pattern[pos++]!;
      if (esc >= "1" && esc <= "9") return undefined; // backreference
      if (esc === "k" || esc === "p" || esc === "P") return undefined;
      if (esc === "d") return { kind: "lit", value: "0" };
      if (esc === "D" || esc === "w" || esc === "S") return { kind: "lit", value: "a" };
      if (esc === "W") return { kind: "lit", value: "-" };
      if (esc === "s") return { kind: "lit", value: " " };
      if (esc === "b" || esc === "B") return { kind: "lit", value: "" };
      if (esc === "t") return { kind: "lit", value: "\t" };
      if (esc === "n") return { kind: "lit", value: "\n" };
      if (esc === "r") return { kind: "lit", value: "\r" };
      if (esc === "x") {
        const hex = pattern.slice(pos, pos + 2);
        if (!/^[0-9A-Fa-f]{2}$/.test(hex)) return undefined;
        pos += 2;
        return { kind: "lit", value: String.fromCharCode(Number.parseInt(hex, 16)) };
      }
      if (esc === "u") {
        const hex = pattern.slice(pos, pos + 4);
        if (!/^[0-9A-Fa-f]{4}$/.test(hex)) return undefined;
        pos += 4;
        return { kind: "lit", value: String.fromCharCode(Number.parseInt(hex, 16)) };
      }
      return { kind: "lit", value: esc };
    }
    if (ch === "*" || ch === "+" || ch === "?" || ch === ")") return undefined;
    pos++;
    return { kind: "lit", value: ch };
  }

  function parseQuant(atom: RegexNode): RegexNode | undefined {
    const ch = pattern[pos];
    let min: number | undefined;
    let max: number | undefined;
    if (ch === "?") {
      pos++;
      min = 0;
      max = 1;
    } else if (ch === "*") {
      pos++;
      min = 0;
      max = Number.POSITIVE_INFINITY;
    } else if (ch === "+") {
      pos++;
      min = 1;
      max = Number.POSITIVE_INFINITY;
    } else if (ch === "{") {
      const m = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(pos));
      if (m !== null) {
        pos += m[0].length;
        min = Number.parseInt(m[1]!, 10);
        max = m[2] === undefined ? min : m[2] === "" ? Number.POSITIVE_INFINITY : Number.parseInt(m[2], 10);
        if (max < min) return undefined;
      }
    }
    if (min === undefined || max === undefined) return atom;
    if (pattern[pos] === "?") pos++; // non-greedy modifier
    return { kind: "quant", node: atom, min, max };
  }

  const root = parseAlt();
  if (root === undefined || pos !== pattern.length) return undefined;
  return root;
}

function minMatchOf(node: RegexNode, cap: number): string | undefined {
  switch (node.kind) {
    case "lit":
      return node.value;
    case "alt":
      for (const b of node.branches) {
        const s = minMatchOf(b, cap);
        if (s !== undefined) return s;
      }
      return undefined;
    case "seq": {
      let out = "";
      for (const item of node.items) {
        const s = minMatchOf(item, cap - out.length);
        if (s === undefined) return undefined;
        out += s;
        if (out.length > cap) return undefined;
      }
      return out;
    }
    case "quant": {
      if (node.min === 0) return "";
      const unit = minMatchOf(node.node, cap);
      if (unit === undefined) return undefined;
      if (unit.length * node.min > cap) return undefined;
      return unit.repeat(node.min);
    }
  }
}

/** Synthesize a deterministic string matching `rawPattern` (full match) within `[minLen, maxLen]`, or `undefined`. */
function sampleStringForPattern(rawPattern: string, minLen?: number, maxLen?: number): string | undefined {
  let fullRe: RegExp;
  try {
    fullRe = new RegExp(`^(?:${rawPattern})$`);
  } catch {
    return undefined;
  }
  const fits = (s: string): boolean =>
    (minLen === undefined || s.length >= minLen) &&
    (maxLen === undefined || s.length <= maxLen) &&
    fullRe.test(s);

  const cap = Math.max(maxLen ?? 0, minLen ?? 0, 256);
  const ast = parseSimpleRegex(rawPattern);
  if (ast === undefined) return undefined;

  const tryNode = (node: RegexNode): string | undefined => {
    if (node.kind === "alt") {
      for (const branch of node.branches) {
        const found = tryNode(branch);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    const items = node.kind === "seq" ? node.items : [node];
    const parts: Array<{ unit: string; count: number; max: number }> = [];
    let total = 0;
    for (const item of items) {
      if (item.kind === "quant") {
        const unit = minMatchOf(item.node, cap);
        if (unit === undefined) return undefined;
        if (unit.length * item.min > cap) return undefined;
        parts.push({ unit, count: item.min, max: item.max });
        total += unit.length * item.min;
      } else {
        const s = minMatchOf(item, cap);
        if (s === undefined) return undefined;
        parts.push({ unit: s, count: 1, max: 1 });
        total += s.length;
      }
      if (total > cap) return undefined;
    }
    const need = minLen ?? 0;
    const upper = maxLen ?? cap;
    while (total < need) {
      const expandable = parts.find((p) => p.count < p.max && p.unit.length > 0 && total + p.unit.length <= upper);
      if (expandable === undefined) break;
      expandable.count++;
      total += expandable.unit.length;
    }
    const candidate = parts.map((p) => p.unit.repeat(p.count)).join("");
    return fits(candidate) ? candidate : undefined;
  };

  return tryNode(ast);
}

interface SampleSynthesisResult {
  readonly value: unknown;
  readonly unsatisfiableReason?: string;
}

function sampleStringForField(field: MetaField): SampleSynthesisResult {
  if (field.attr(FIELD_ATTR_DB_COLUMN_TYPE) === DB_COLUMN_TYPE_JSONB) {
    return { value: "a" };
  }
  const b = fieldBounds(field);
  const { minLen, maxLen, pattern } = b;
  if (minLen !== undefined && maxLen !== undefined && minLen > maxLen) {
    return {
      value: "a",
      unsatisfiableReason: `field "${field.name}" has minLength ${minLen} > maxLength ${maxLen}`,
    };
  }
  const matchesBounds = (s: string): boolean => {
    if (minLen !== undefined && s.length < minLen) return false;
    if (maxLen !== undefined && s.length > maxLen) return false;
    if (pattern !== undefined) {
      try {
        if (!new RegExp(pattern).test(s)) return false;
      } catch {
        return false;
      }
    }
    return true;
  };

  const fmt = field.attr(FIELD_ATTR_STRING_FORMAT);
  if (fmt === STRING_FORMAT_EMAIL) {
    const candidates = ["a@example.com", "a@b.co"];
    if (minLen !== undefined && minLen > 13 && minLen - 12 <= 64) {
      candidates.push(`${"a".repeat(minLen - 12)}@example.com`);
    }
    for (const c of candidates) {
      if (matchesBounds(c)) return { value: c };
    }
    return {
      value: "a@example.com",
      unsatisfiableReason: `field "${field.name}" email format constraints could not be satisfied`,
    };
  }
  if (fmt === STRING_FORMAT_HOSTNAME) {
    const candidates = ["example.com", "a.co"];
    if (minLen !== undefined && minLen > 11 && minLen - 4 <= 63) {
      candidates.push(`${"a".repeat(minLen - 4)}.com`);
    }
    for (const c of candidates) {
      if (matchesBounds(c)) return { value: c };
    }
    return {
      value: "example.com",
      unsatisfiableReason: `field "${field.name}" hostname format constraints could not be satisfied`,
    };
  }

  const plain = maxLen === 0 ? "" : "a".repeat(Math.max(1, minLen ?? 1));
  if (pattern === undefined) {
    return { value: plain };
  }
  if (matchesBounds(plain)) return { value: plain };
  // `fieldBounds` wraps raw pattern in `^(?:...)$`.
  const rawPattern = pattern.startsWith("^(?:") && pattern.endsWith(")$") ? pattern.slice(4, -2) : pattern;
  const matched = sampleStringForPattern(rawPattern, minLen, maxLen);
  if (matched !== undefined) return { value: matched };
  return {
    value: plain,
    unsatisfiableReason: `field "${field.name}" pattern ${JSON.stringify(rawPattern)} could not be satisfied`,
  };
}

function sampleNumberForField(field: MetaField): SampleSynthesisResult {
  const { numMin, numMax } = fieldBounds(field);
  if (numMin !== undefined && numMax !== undefined && numMin > numMax) {
    return {
      value: 1,
      unsatisfiableReason: `field "${field.name}" has min ${numMin} > max ${numMax}`,
    };
  }
  if ((numMin === undefined || 1 >= numMin) && (numMax === undefined || 1 <= numMax)) {
    return { value: 1 };
  }
  if (INTEGER_SUBTYPES.has(field.subType)) {
    const lo = numMin !== undefined ? Math.ceil(numMin) : undefined;
    const hi = numMax !== undefined ? Math.floor(numMax) : undefined;
    if (lo !== undefined && hi !== undefined && lo > hi) {
      return {
        value: 1,
        unsatisfiableReason: `field "${field.name}" has no integer in [${numMin}, ${numMax}]`,
      };
    }
    return { value: lo ?? hi ?? 1 };
  }
  return { value: numMin ?? numMax ?? 1 };
}

function sampleDecimalForField(field: MetaField): SampleSynthesisResult {
  const rawP = field.attr(FIELD_ATTR_PRECISION);
  const rawS = field.attr(FIELD_ATTR_SCALE);
  const precision = typeof rawP === "number" ? rawP : undefined;
  const scale = typeof rawS === "number" ? rawS : undefined;
  if (precision !== undefined && scale !== undefined && scale > precision) {
    return {
      value: "1.00",
      unsatisfiableReason: `field "${field.name}" has scale ${scale} > precision ${precision}`,
    };
  }
  const defaultFits =
    (scale === undefined || scale >= 2) &&
    (precision === undefined || (precision >= 3 && (scale === undefined || precision - scale >= 1)));
  if (defaultFits) return { value: "1.00" };
  if (scale === 0) return { value: precision === 0 ? "0" : "1" };
  if (scale !== undefined && scale > 0) {
    const intDigits = precision !== undefined ? precision - scale : 1;
    if (intDigits >= 1) return { value: `1.${"0".repeat(scale)}` };
    return { value: `0.${"0".repeat(scale - 1)}1` };
  }
  return { value: "1" };
}

function synthesizeScalarForField(field: MetaField, seenObjects: ReadonlySet<string>): SampleSynthesisResult {
  switch (field.subType) {
    case FIELD_SUBTYPE_STRING:
      return sampleStringForField(field);
    case FIELD_SUBTYPE_URI:
      return { value: "https://example.com" };
    case FIELD_SUBTYPE_INET:
      return { value: "127.0.0.1" };
    case FIELD_SUBTYPE_INT:
    case FIELD_SUBTYPE_LONG:
    case FIELD_SUBTYPE_DOUBLE:
    case FIELD_SUBTYPE_FLOAT:
    case FIELD_SUBTYPE_CURRENCY:
      return sampleNumberForField(field);
    case FIELD_SUBTYPE_DECIMAL:
      return sampleDecimalForField(field);
    case FIELD_SUBTYPE_BOOLEAN:
      return { value: true };
    case FIELD_SUBTYPE_ENUM: {
      const vals = enumValues(field);
      if (vals !== undefined && vals.length === 0) {
        return { value: "a", unsatisfiableReason: `enum field "${field.name}" declares no values` };
      }
      return { value: vals?.[0] ?? "a" };
    }
    case FIELD_SUBTYPE_DATE:
      return { value: "2025-01-01" };
    case FIELD_SUBTYPE_TIME:
      return { value: "12:00:00" };
    case FIELD_SUBTYPE_TIMESTAMP:
      return { value: "2025-01-01T00:00:00Z" };
    case FIELD_SUBTYPE_UUID:
      return { value: "00000000-0000-0000-0000-000000000000" };
    case FIELD_SUBTYPE_DURATION:
      return { value: "PT1S" };
    case FIELD_SUBTYPE_OBJECT: {
      const target = refTarget(field, FIELD_ATTR_OBJECT_REF);
      if (target !== undefined && isMetaObject(target)) {
        const key = target.resolutionKey();
        if (seenObjects.has(key)) {
          return { value: {}, unsatisfiableReason: `field "${field.name}" has recursive object reference "${target.name}"` };
        }
        const nested = synthesizeSamplePayload(target, undefined, new Set([...seenObjects, key]));
        return nested.unsatisfiableReason === undefined
          ? { value: nested.payload }
          : { value: nested.payload, unsatisfiableReason: nested.unsatisfiableReason };
      }
      return { value: {} };
    }
    case FIELD_SUBTYPE_MAP:
      return { value: {} };
    default:
      return { value: "a" };
  }
}

function synthesizeFieldValue(field: MetaField, seenObjects: ReadonlySet<string>): SampleSynthesisResult {
  const isArray = field.resolvedIsArray() && field.subType !== FIELD_SUBTYPE_MAP;
  if (!isArray) return synthesizeScalarForField(field, seenObjects);
  const { arrMin, arrMax } = fieldBounds(field);
  if (arrMin !== undefined && arrMax !== undefined && arrMin > arrMax) {
    return {
      value: [],
      unsatisfiableReason: `field "${field.name}" has array min ${arrMin} > max ${arrMax}`,
    };
  }
  if (arrMax === 0) return { value: [] };
  const count = Math.max(1, arrMin ?? 1);
  const elem = synthesizeScalarForField(field, seenObjects);
  const value = Array.from({ length: count }, () => elem.value);
  return elem.unsatisfiableReason === undefined
    ? { value }
    : { value, unsatisfiableReason: elem.unsatisfiableReason };
}

function validatorFieldNames(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === "string");
  return typeof raw === "string" ? [raw] : [];
}

function compareValuesSatisfies(left: unknown, right: unknown, op: string): boolean {
  let diff: number;
  if (typeof left === "number" && typeof right === "number") {
    diff = left - right;
  } else {
    const ls = String(left);
    const rs = String(right);
    diff = ls < rs ? -1 : ls > rs ? 1 : 0;
  }
  switch (op) {
    case "lt":
      return diff < 0;
    case "lte":
      return diff <= 0;
    case "gt":
      return diff > 0;
    case "gte":
      return diff >= 0;
    case "eq":
      return diff === 0;
    case "ne":
      return diff !== 0;
    default:
      return false;
  }
}

interface SamplePayloadResult {
  readonly payload: Record<string, unknown>;
  readonly unsatisfiableReason?: string;
}

function synthesizeSamplePayload(
  input: MetaObject,
  excludeKeyField?: string,
  seenObjects: ReadonlySet<string> = new Set([input.resolutionKey()]),
): SamplePayloadResult {
  const out: Record<string, unknown> = {};
  let unsatisfiableReason: string | undefined;
  const noteUnsatisfiable = (reason: string) => {
    if (unsatisfiableReason === undefined) unsatisfiableReason = reason;
  };
  const fieldsByName = new Map<string, MetaField>();
  for (const f of input.fields()) {
    fieldsByName.set(f.name, f);
    if (f.name === excludeKeyField) continue;
    const hasDefault = f.attr(FIELD_ATTR_DEFAULT) !== undefined;
    if (!fieldBounds(f).isRequired || hasDefault) continue;
    const synth = synthesizeFieldValue(f, seenObjects);
    out[f.name] = synth.value;
    if (synth.unsatisfiableReason !== undefined) noteUnsatisfiable(synth.unsatisfiableReason);
  }

  const isPresent = (name: string): boolean => Object.hasOwn(out, name) || name === excludeKeyField;
  const addField = (name: string): boolean => {
    if (isPresent(name)) return true;
    const f = fieldsByName.get(name);
    if (f === undefined) return false;
    const synth = synthesizeFieldValue(f, seenObjects);
    out[f.name] = synth.value;
    if (synth.unsatisfiableReason !== undefined) {
      noteUnsatisfiable(synth.unsatisfiableReason);
      return false;
    }
    return true;
  };

  // Object-level cross-field validators on `input` (mirrors zod-validators.ts).
  for (const v of input.validators()) {
    switch (v.subType) {
      case VALIDATOR_SUBTYPE_AT_LEAST_ONE: {
        const names = validatorFieldNames(v.attr(VALIDATOR_ATTR_FIELDS));
        if (names.length === 0 || names.some(isPresent)) break;
        const pick = names.find((n) => n !== excludeKeyField && fieldsByName.has(n));
        if (pick === undefined || !addField(pick)) {
          noteUnsatisfiable(`validator.atLeastOne on [${names.join(", ")}] could not be satisfied`);
        }
        break;
      }
      case VALIDATOR_SUBTYPE_EXACTLY_ONE: {
        const names = validatorFieldNames(v.attr(VALIDATOR_ATTR_FIELDS));
        if (names.length === 0) break;
        const count = names.filter(isPresent).length;
        if (count === 0) {
          const pick = names.find((n) => n !== excludeKeyField && fieldsByName.has(n));
          if (pick === undefined || !addField(pick)) {
            noteUnsatisfiable(`validator.exactlyOne on [${names.join(", ")}] could not be satisfied`);
          }
        } else if (count > 1) {
          noteUnsatisfiable(`validator.exactlyOne on [${names.join(", ")}] has ${count} required fields`);
        }
        break;
      }
      case VALIDATOR_SUBTYPE_REQUIRED_WHEN:
      case VALIDATOR_SUBTYPE_PRESENT_IFF: {
        const target = v.attr(VALIDATOR_ATTR_FIELD);
        const when = v.attr(VALIDATOR_ATTR_WHEN);
        const equals = v.attr(VALIDATOR_ATTR_EQUALS);
        if (typeof target !== "string" || typeof when !== "string") break;
        if (when === excludeKeyField) {
          if (v.subType === VALIDATOR_SUBTYPE_PRESENT_IFF || !isPresent(target)) {
            noteUnsatisfiable(`validator.${v.subType} on "${target}" depends on runtime key "${when}"`);
          }
          break;
        }
        const open = Object.hasOwn(out, when) && String(out[when]) === String(equals);
        const hasTarget = isPresent(target);
        if (open && !hasTarget) {
          if (!addField(target)) {
            noteUnsatisfiable(`validator.${v.subType} on "${target}" could not be satisfied`);
          }
        } else if (v.subType === VALIDATOR_SUBTYPE_PRESENT_IFF && !open && hasTarget) {
          noteUnsatisfiable(`validator.presentIff on "${target}" conflicts with "${when}"`);
        }
        break;
      }
      case VALIDATOR_SUBTYPE_COMPARISON: {
        const left = v.attr(VALIDATOR_ATTR_LEFT);
        const right = v.attr(VALIDATOR_ATTR_RIGHT);
        const op = v.attr(VALIDATOR_ATTR_OP);
        if (typeof left !== "string" || typeof right !== "string" || typeof op !== "string") break;
        if (isPresent(left) && isPresent(right)) {
          if (left === excludeKeyField || right === excludeKeyField) {
            noteUnsatisfiable(`validator.comparison (${left} ${op} ${right}) depends on runtime key`);
          } else if (!compareValuesSatisfies(out[left], out[right], op)) {
            noteUnsatisfiable(`validator.comparison (${left} ${op} ${right}) could not be satisfied`);
          }
        }
        break;
      }
      default:
        break;
    }
  }

  return unsatisfiableReason === undefined ? { payload: out } : { payload: out, unsatisfiableReason };
}

/** Synthesize a minimal valid sample payload for an operation's `@inputRef` value object. */
export function samplePayloadForInput(
  input: MetaObject,
  excludeKeyField?: string,
): Record<string, unknown> {
  return synthesizeSamplePayload(input, excludeKeyField).payload;
}

interface SampleQueryResult {
  readonly query: Record<string, string> | undefined;
  readonly unsatisfiableReason?: string;
}

function synthesizeSampleQuery(
  input: MetaObject,
  excludeKeyField?: string,
): SampleQueryResult {
  const synth = synthesizeSamplePayload(input, excludeKeyField);
  let unsatisfiableReason = synth.unsatisfiableReason;
  const entries = Object.entries(synth.payload);
  if (entries.length === 0) {
    return unsatisfiableReason === undefined ? { query: undefined } : { query: undefined, unsatisfiableReason };
  }
  const out: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (Array.isArray(v)) {
      if (v.length === 1) {
        const item = v[0];
        out[k] = typeof item === "object" && item !== null ? JSON.stringify(item) : String(item);
      } else {
        out[k] = JSON.stringify(v);
        if (unsatisfiableReason === undefined) {
          unsatisfiableReason = `query field "${k}" requires an array of length ${v.length}`;
        }
      }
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
