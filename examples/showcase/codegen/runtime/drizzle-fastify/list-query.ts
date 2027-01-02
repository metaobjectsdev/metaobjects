/**
 * The list query a REST list route reads, parsed into a port-neutral form BEFORE any query
 * library sees it: a filter tree, a search, a sort, a page. Every refusal of the REST standard
 * is raised here (`docs/features/api-contract.md`, "List handling"), so the Drizzle mounts and
 * the ObjectManager mount refuse a request identically and differ only in how they run the
 * tree. Deliberately free of drizzle-orm (an OPTIONAL peer), like `list-params.ts`.
 *
 * `fixtures/list-query-conformance/` pins this function's answers — a query string and a
 * field list in, a tree or a named error out — for every port.
 */

import qs from "qs";
import {
  FIELD_SUBTYPE_DECIMAL,
  FIELD_SUBTYPE_DURATION,
  FIELD_SUBTYPE_TIMESTAMP,
  TEXT_SORT_CASE_INSENSITIVE,
  TEXT_SORT_CASE_SENSITIVE,
  type TextSortCaseValue,
} from "@metaobjectsdev/metadata";
import type { FilterAllowlist, FilterFieldRule, FilterOp, SortAllowlist } from "./filter-allowlist.js";
import { sortOrderSpec } from "./filter-allowlist.js";
import { AFTER_EXPECTED, FilterParseError, isPagingFlag, MARKER_LIMIT_EXPECTED, parsePageBound, SORT_EXPECTED, SORT_REPEATED_EXPECTED } from "./list-params.js";
import {
  ANY_TEMPORAL_EXPECTED, FORMAT_EXPECTED, PLUS_OFFSET_HINT,
  looksLikeUnencodedPlusOffset, matchesAnyTemporal, matchesFormat, utcIsoIfZoned, utcIsoInstant,
} from "./filter-value-format.js";
import { canonicalDecimal } from "../decimal-wire.js";
import { isJsonNameOf, jsonNameIn, modelNameIn, type JsonNames } from "@metaobjectsdev/metadata/json-names";
import { DURATION_MICROS_MAX, DURATION_MICROS_MIN, parseDurationLiteral } from "../duration-wire.js";
import type { SqlDialect } from "../sql-dialect.js";

/** A scalar operand after its checks: a number or boolean as that type, everything else text. */
export type FilterScalar = string | number | boolean;

/** One comparison. `in` carries a list; `isNull` a boolean; every other op one scalar. */
export interface FilterLeaf {
  readonly field: string;
  readonly op: FilterOp;
  readonly value: FilterScalar | readonly FilterScalar[];
}

/** A filter tree: a comparison, or an AND / OR of subtrees (never empty). */
export type FilterNode = FilterLeaf | { readonly and: readonly FilterNode[] } | { readonly or: readonly FilterNode[] };

export interface ListSearch {
  /** The term as sent; matched case-insensitively as a substring. */
  readonly term: string;
  /** The `@filterable` text fields it is matched against (OR), in allowlist order. */
  readonly fields: readonly string[];
}

export interface ListSort {
  readonly field: string;
  readonly order: "asc" | "desc";
  /** Optional text case mode (`"insensitive"` or `"sensitive"`), only when sent and declared. */
  readonly textCase?: TextSortCaseValue;
}

const ASCII_UPPER = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];

/**
 * The SQL text before and after a text sort operand. `insensitive` folds A to Z only (PostgreSQL
 * LOWER under the C collation, SQLite LOWER, nested REPLACE on MySQL), so every database orders
 * alike; both modes then compare in binary order.
 */
export function textSortSql(textCase: TextSortCaseValue, dialect: SqlDialect | undefined): readonly [string, string] {
  const fold = textCase === TEXT_SORT_CASE_INSENSITIVE;
  if (dialect === "postgres") return fold ? ["LOWER(", ' COLLATE "C")'] : ["", ' COLLATE "C"'];
  if (dialect === "mysql") {
    if (!fold) return ["", " COLLATE utf8mb4_bin"];
    const replacements = ASCII_UPPER.map((c) => `, '${c}', '${c.toLowerCase()}')`).join("");
    return ["REPLACE(".repeat(ASCII_UPPER.length), `${replacements} COLLATE utf8mb4_bin`];
  }
  return fold ? ["LOWER(", ") COLLATE BINARY"] : ["", " COLLATE BINARY"];
}

export interface ListQuery {
  readonly filter?: FilterNode;
  readonly search?: ListSearch;
  /** The first sort key, and `thenBy` the further ones, in the order they were sent. */
  readonly sort?: ListSort;
  readonly thenBy?: readonly ListSort[];
  readonly limit?: number;
  readonly offset?: number;
  /** `withMore=1`: say whether another row follows the page. */
  readonly withMore?: true;
  /** `withNext=1`: answer the marker of the next page. */
  readonly withNext?: true;
  /** `after=<marker>`: the page behind the row a marker names, still as sent. */
  readonly after?: string;
}

export interface ParseListQueryOpts {
  /** The bracketed query, as `parseListQueryString` returns it. */
  readonly query: Record<string, unknown>;
  /** The fields a caller may filter and sort by, by field name. */
  readonly allowlist: FilterAllowlist;
  readonly sortAllowlist: SortAllowlist;
  /** The names table of the type read, when a field of it has a name of its own in JSON: the words
   *  of the query are JSON names, and the parsed query carries field names. */
  readonly jsonNames?: JsonNames | undefined;
  /**
   * Is `name` a field of the entity (a column of the table or view the list reads)? A bare
   * `?name=` naming one that is not filterable is refused as `filter.bare_field`; absent, only
   * a bare FILTERABLE field is refused.
   */
  readonly isField?: (name: string) => boolean;
  /** A field on the allowlist the read source has no column for (an allowlist out of step
   *  with its table) is `invalid_filter_field`. Absent, every allowlisted field has one. */
  readonly hasColumn?: (name: string) => boolean;
  /** The enum members of a field whose rule carries none (an allowlist generated before
   *  `enumValues` existed: the Drizzle column's own members). */
  readonly enumValuesOf?: (name: string) => readonly string[] | undefined;
  /** Database dialect, when known: MySQL `TIME` cannot hold a UTC offset, so a `field.time`
   *  filter refuses an offset on MySQL (matching generated write checks). */
  readonly dialect?: SqlDialect | undefined;
  readonly maxNesting?: number;
  readonly maxInListSize?: number;
}

/** The deepest `or` / `and` nesting a filter may use; one level deeper is `filter.nesting_too_deep`. */
export const DEFAULT_MAX_NESTING = 5;
/** The most elements an `in` list may carry; one more is `filter.in_too_large`. */
export const DEFAULT_MAX_IN_LIST = 100;
/** The most keys `?sort` may carry; one more is `sort.too_many_keys`. */
export const MAX_SORT_KEYS = 3;

/**
 * Parse a raw query string (no leading `?`) into the bracketed tree the list routes read.
 *
 * qs's defaults would cut the tree short: past 5 brackets it keeps the rest of a key as one
 * literal string (`filter[or][0][or][0][or][0][a][eq]` became a field named `[0][a][eq]`, an
 * `invalid_filter_field` naming a field nobody sent), so the nesting cap could never be reached
 * and a three-level filter was refused for the wrong reason. The depth here admits one level
 * past the cap — two brackets per level plus the field and the op — so a too-deep filter is
 * answered as one, and an index above 20 stays an index rather than becoming an object key.
 */
export function parseListQueryString(raw: string, maxNesting: number = DEFAULT_MAX_NESTING): Record<string, unknown> {
  return qs.parse(raw, { depth: 2 * (maxNesting + 1) + 3, arrayLimit: DEFAULT_MAX_IN_LIST }) as Record<string, unknown>;
}

/** The query string of a request URL (`/x?a=1` → `a=1`; no `?` → ""). */
export function rawQueryOf(url: string | undefined): string {
  if (url === undefined) return "";
  const i = url.indexOf("?");
  return i === -1 ? "" : url.slice(i + 1);
}

/** Top-level list-query parameters this parser (or the mount around it) reads. A
 *  filterable field that happens to share one of these names is addressed only through
 *  `filter[<name>]`, so the bare-field check below never claims them. */
export const RESERVED_LIST_PARAMS: ReadonlySet<string> = new Set([
  "filter", "sort", "limit", "offset", "search", "withCount", "withMore", "withNext", "after",
]);

/**
 * Parse and check a list query. The checks run in a fixed order, which is part of the
 * contract when a request carries more than one fault: bare field parameters, `limit`,
 * `offset`, the filter (depth-first, in the order its keys were sent), `sort`, `search`,
 * `after`.
 */
export function parseListQuery(opts: ParseListQueryOpts): ListQuery {
  const names = opts.jsonNames;
  return names === undefined ? parseWords(opts) : inFieldNames(names, parseWords(inJsonNames(names, opts)));
}

/** The options with every name a caller may send as its JSON name, so a refusal names the words
 *  the caller knows. */
function inJsonNames(names: JsonNames, opts: ParseListQueryOpts): ParseListQueryOpts {
  const renamed = <T>(rules: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(Object.entries(rules).map(([field, rule]) => [jsonNameIn(names, field), rule]));
  const { isField, hasColumn, enumValuesOf } = opts;
  const ofField = <T>(read: (field: string) => T, none: T) => (word: string): T => {
    const field = modelNameIn(names, word);
    return field === undefined ? none : read(field);
  };
  return {
    ...opts,
    allowlist: renamed(opts.allowlist),
    sortAllowlist: renamed(opts.sortAllowlist),
    // A field only a subtype declares is a field of the list too, under that subtype's name for it.
    ...(isField === undefined ? {} : { isField: (word: string) => ofField(isField, isJsonNameOf(names, word))(word) }),
    ...(hasColumn === undefined ? {} : { hasColumn: ofField(hasColumn, false) }),
    ...(enumValuesOf === undefined ? {} : { enumValuesOf: ofField(enumValuesOf, undefined) }),
  };
}

/** A query parsed in JSON names, in field names. */
function inFieldNames(names: JsonNames, query: ListQuery): ListQuery {
  const field = (word: string): string => modelNameIn(names, word) ?? word;
  const node = (n: FilterNode): FilterNode =>
    "and" in n ? { and: n.and.map(node) } : "or" in n ? { or: n.or.map(node) } : { ...n, field: field(n.field) };
  const { filter, search, sort, thenBy, ...page } = query;
  return {
    ...page,
    ...(filter === undefined ? {} : { filter: node(filter) }),
    ...(search === undefined ? {} : { search: { ...search, fields: search.fields.map(field) } }),
    ...(sort === undefined ? {} : { sort: { ...sort, field: field(sort.field) } }),
    ...(thenBy === undefined ? {} : { thenBy: thenBy.map((key) => ({ ...key, field: field(key.field) })) }),
  };
}

function parseWords(opts: ParseListQueryOpts): ListQuery {
  rejectBareFieldParams(opts.query, opts.allowlist, opts.isField);
  const out: { -readonly [K in keyof ListQuery]: ListQuery[K] } = {};

  const limit = parsePageBound(opts.query, "limit");
  if (limit !== undefined) out.limit = limit;
  const offset = parsePageBound(opts.query, "offset");
  if (offset !== undefined) out.offset = offset;

  if (opts.query.filter && typeof opts.query.filter === "object") {
    const filter = parseNode(opts.query.filter as Record<string, unknown>, opts, 0);
    if (filter) out.filter = filter;
  }

  if (typeof opts.query.sort === "string") {
    const [first, ...rest] = parseSort(opts.query.sort, opts.sortAllowlist);
    if (first !== undefined) out.sort = first;
    if (rest.length > 0) out.thenBy = rest;
  }

  if (typeof opts.query.search === "string" && opts.query.search !== "") {
    const fields = searchFields(opts.allowlist);
    if (fields.length > 0) out.search = { term: opts.query.search, fields };
  }

  if (isPagingFlag(opts.query.withMore)) out.withMore = true;
  if (isPagingFlag(opts.query.withNext)) out.withNext = true;
  const after = opts.query.after;
  if (out.withNext || after !== undefined) {
    // A page of no rows has no last row for the next page to start behind.
    if (limit === 0) {
      throw new FilterParseError(
        "pagination.invalid_value",
        `?limit= must be ${MARKER_LIMIT_EXPECTED}, got "0".`,
        { param: "limit", value: "0", expected: MARKER_LIMIT_EXPECTED },
      );
    }
  }
  if (after !== undefined) {
    if (offset !== undefined) {
      throw new FilterParseError("pagination.after_with_offset", "?after= names where the page starts, so it cannot be combined with ?offset=.");
    }
    if (typeof after !== "string" || after === "") throw brokenMarkerError(after);
    out.after = after;
  }
  return out;
}

/** The refusal of an `after` that is no marker of this list under this sort. */
export function brokenMarkerError(after: unknown): FilterParseError {
  const value = typeof after === "string" ? after : "<value>";
  return new FilterParseError("pagination.invalid_value", `?after= must be ${AFTER_EXPECTED}.`, { param: "after", value, expected: AFTER_EXPECTED });
}

/**
 * The fields `?search` matches: `@filterable` text fields. A rule with a `format` (uuid, …)
 * is a typed column that is a string on the wire, not text — a case-insensitive LIKE on a
 * Postgres uuid column is "operator does not exist" (a 500).
 */
export function searchFields(allowlist: FilterAllowlist): string[] {
  return Object.entries(allowlist)
    // A search term is a `like` pattern, so only a field whose band has `like` takes part: a
    // typed column spelled as a string (uuid, a `format`) and an int-backed enum (an integer
    // column, no `like` in its band) would make Postgres answer "operator does not exist".
    .filter(([, rule]) => rule.subType === "string" && rule.format === undefined && rule.ops.includes("like"))
    .map(([field]) => field);
}

/**
 * `?priority=low` on a list whose allowlist has `priority` is almost always a caller who
 * meant `?filter[priority][eq]=low` — and silently ignoring it returns EVERY row, which
 * reads as "the filter matched everything". Refuse it, naming the syntax that works.
 *
 * A bare name that is a field of the entity but NOT on the filter allowlist is refused
 * too — the caller plainly meant that field — saying it is not filterable and listing
 * the fields that are. Any other unknown parameter — a cache-buster, a tracking tag, a
 * param some proxy appends — is left alone.
 */
function rejectBareFieldParams(
  query: Record<string, unknown>,
  allowlist: FilterAllowlist,
  isField: ((name: string) => boolean) | undefined,
): void {
  for (const [key, value] of Object.entries(query)) {
    if (RESERVED_LIST_PARAMS.has(key)) continue;
    if (Object.hasOwn(allowlist, key)) {
      const shown = typeof value === "string" ? value : "<value>";
      throw new FilterParseError(
        "filter.bare_field",
        `"${key}" is a filterable field, but a bare ?${key}= parameter is not a filter. Use filter[${key}][eq]=${shown}.`,
        { field: key, expected: `filter[${key}][eq]=${shown}` },
      );
    }
    if (isField?.(key) === true) {
      const allowed = Object.keys(allowlist);
      throw new FilterParseError(
        "filter.bare_field",
        `"${key}" is a field of this entity, but it is not @filterable, so it cannot be filtered on` +
          (allowed.length > 0 ? ` (filterable: ${allowed.join(", ")}).` : " (no field is filterable)."),
        { field: key, filterable: false, expected: `a filterable field — "${key}" is not @filterable`, allowed },
      );
    }
  }
}

function parseNode(node: Record<string, unknown>, opts: ParseListQueryOpts, depth: number): FilterNode | undefined {
  const maxNesting = opts.maxNesting ?? DEFAULT_MAX_NESTING;
  if (depth > maxNesting) {
    throw new FilterParseError("filter.nesting_too_deep", `Filter nesting depth exceeds limit (${maxNesting}).`, { limit: maxNesting });
  }
  const parts: FilterNode[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === "or" || key === "and") {
      const subs = ensureArray(value, key)
        .map((sub) => parseNode(asNode(sub, key), opts, depth + 1))
        .filter((s): s is FilterNode => s !== undefined);
      if (subs.length === 0) continue;
      // One branch is that branch: `or` of one condition is the condition.
      parts.push(subs.length === 1 ? (subs[0] as FilterNode) : key === "or" ? { or: subs } : { and: subs });
      continue;
    }
    const rule = Object.hasOwn(opts.allowlist, key) ? opts.allowlist[key] : undefined;
    if (!rule) {
      throw new FilterParseError("filter.unknown_field", `Unknown filter field "${key}".`, { field: key, allowed: Object.keys(opts.allowlist) });
    }
    if (opts.hasColumn !== undefined && !opts.hasColumn(key)) {
      throw new FilterParseError("filter.unknown_field", `Table has no column for field "${key}".`, { field: key });
    }
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      for (const [op, operand] of Object.entries(value)) parts.push(leaf(key, rule, op, operand, opts));
    } else {
      // A bare value is `eq` sugar.
      parts.push(leaf(key, rule, "eq", value, opts));
    }
  }
  if (parts.length === 0) return undefined;
  return parts.length === 1 ? parts[0] : { and: parts };
}

/** A combinator's branch must itself be a filter object; a scalar there (`filter[or][0]=x`)
 *  names no field. */
function asNode(sub: unknown, key: string): Record<string, unknown> {
  if (sub !== null && typeof sub === "object" && !Array.isArray(sub)) return sub as Record<string, unknown>;
  throw new FilterParseError("filter.invalid_value", `Each "${key}" branch must be a filter object.`, { field: key });
}

function ensureArray(v: unknown, key: string): unknown[] {
  if (Array.isArray(v)) return v;
  // qs gives `{ "0": …, "1": … }` for sparse or very large indexes; integer keys iterate
  // in ascending order, so the branches keep their numeric order.
  if (v && typeof v === "object") return Object.values(v);
  // `field` (not `key`) because this is the cross-port `invalid_filter_value` envelope,
  // which REQUIRES `field` naming the offending filter key — here the connector.
  throw new FilterParseError("filter.invalid_value", `Expected array for "${key}".`, { field: key });
}

function leaf(field: string, rule: FilterFieldRule, op: string, operand: unknown, opts: ParseListQueryOpts): FilterLeaf {
  if (!rule.ops.includes(op as FilterOp)) {
    throw new FilterParseError("filter.unsupported_op", `Op "${op}" not supported for field "${field}".`, { field, op, allowed: rule.ops });
  }
  const filterOp = op as FilterOp;
  switch (filterOp) {
    case "in": {
      const maxInList = opts.maxInListSize ?? DEFAULT_MAX_IN_LIST;
      const list = String(operand).split(",").map((v) => operandOf(v.trim(), rule, field, op, opts));
      if (list.length > maxInList) {
        throw new FilterParseError("filter.in_too_large", `In-list size ${list.length} exceeds limit ${maxInList}.`, { field, limit: maxInList });
      }
      return { field, op: filterOp, value: list };
    }
    case "like": {
      const s = String(operand);
      // Index 0 cannot be escaped, so a leading `%` here is always an unescaped leading wildcard;
      // an escaped leading `\%` starts with `\` and passes through.
      if (s.startsWith("%") && !rule.leadingWildcard) {
        throw new FilterParseError("filter.leading_wildcard_disallowed", `Leading wildcard not allowed for field "${field}".`, { field });
      }
      // `like` is case-SENSITIVE SQL LIKE (ADR-0049): the parse keeps the pattern, escapes included.
      return { field, op: filterOp, value: s };
    }
    case "isNull":
      // The operand is "is the value null?" — a boolean whatever the field's type.
      return { field, op: filterOp, value: asBoolean(operand, field, op) };
    default:
      return { field, op: filterOp, value: operandOf(operand, rule, field, op, opts) };
  }
}

/** `expected` for a non-whole bound on an integer-valued field (`integer: true`). */
const INTEGER_EXPECTED = "integer (a whole number)";
const DURATION_IN_RANGE = "duration within the 64-bit microsecond range";

function invalidValue(field: string, op: string, s: string, expected: string, extra: Record<string, unknown> = {}): FilterParseError {
  const hint = typeof extra["hint"] === "string" ? ` Hint: ${extra["hint"]}.` : "";
  return new FilterParseError(
    "filter.invalid_value",
    `Field "${field}" op "${op}" requires ${expected}, got "${s}".${hint}`,
    { field, op, expected, ...extra },
  );
}

/**
 * Check a comparison operand against the field's rule and give it its neutral form: a
 * number or boolean as that type; a decimal as its canonical text (never through a double,
 * ADR-0019 Amendment 1); an instant timestamp in the stored UTC spelling (a zoneless or
 * date-only bound read as UTC), any other timestamp with only a zoned bound rewritten to
 * UTC; everything else as sent. Refusing a malformed operand here is what keeps SQLite from
 * comparing it as text (a silent `[]`) and Postgres from failing the cast (a 500).
 */
function operandOf(value: unknown, rule: FilterFieldRule, field: string, op: string, opts: ParseListQueryOpts): FilterScalar {
  const s = typeof value === "string" ? value : String(value);
  const members = rule.enumValues ?? opts.enumValuesOf?.(field);
  if (members !== undefined && !members.includes(s)) {
    throw invalidValue(field, op, s, `one of: ${members.join(", ")}`, { allowed: [...members] });
  }
  if (rule.format !== undefined) {
    if (!matchesFormat(rule.format, s, opts.dialect)) {
      // `filter[dueAt][lt]=2026-10-06T00:00:00+00:00` sent unencoded arrives with a space
      // where the `+` was; the answer names the fix.
      const hint = rule.format === FIELD_SUBTYPE_TIMESTAMP && looksLikeUnencodedPlusOffset(s) ? { hint: PLUS_OFFSET_HINT } : {};
      throw invalidValue(field, op, s, FORMAT_EXPECTED[rule.format], hint);
    }
  } else if (rule.subType === "datetime" && !matchesAnyTemporal(s, opts.dialect)) {
    throw invalidValue(field, op, s, ANY_TEMPORAL_EXPECTED);
  }
  if (rule.format === FIELD_SUBTYPE_DECIMAL) return canonicalDecimal(s) as string;
  if (rule.format === FIELD_SUBTYPE_DURATION) {
    // A well-formed span past 64 bits of microseconds is no stored value on any database.
    const micros = parseDurationLiteral(s) as bigint;
    if (micros > DURATION_MICROS_MAX || micros < DURATION_MICROS_MIN) throw invalidValue(field, op, s, DURATION_IN_RANGE);
    return s;
  }
  if (rule.format === FIELD_SUBTYPE_TIMESTAMP) return rule.instant === true ? utcIsoInstant(s) : utcIsoIfZoned(s);
  switch (rule.subType) {
    case "boolean":
      return asBoolean(s, field, op);
    case "number": {
      // `Number("")` and `Number(" ")` are 0 — an empty bound is not the number zero.
      const n = s.trim() === "" ? Number.NaN : Number(s);
      if (!Number.isFinite(n)) {
        throw new FilterParseError("filter.invalid_value", `Field "${field}" op "${op}" requires number, got "${s}".`, { field, op, expected: "number" });
      }
      // field.int / field.long / field.currency: a fractional bound is not a value of the field.
      if (rule.integer === true && !Number.isInteger(n)) throw invalidValue(field, op, s, INTEGER_EXPECTED);
      return n;
    }
    default:
      return s;
  }
}

function asBoolean(value: unknown, field: string, op: string): boolean {
  const s = typeof value === "string" ? value : String(value);
  if (s === "true" || s === "1") return true;
  if (s === "false" || s === "0") return false;
  throw new FilterParseError("filter.invalid_value", `Field "${field}" op "${op}" requires boolean, got "${s}".`, { field, op, expected: "boolean" });
}

/** `a:asc,b:desc`: at most {@link MAX_SORT_KEYS} keys, no field twice, each read by {@link parseSortKey}. */
function parseSort(spec: string, sortAllowlist: SortAllowlist): ListSort[] {
  const specs = spec.split(",");
  if (specs.length > MAX_SORT_KEYS) {
    throw new FilterParseError("sort.too_many_keys", `A list sorts on at most ${MAX_SORT_KEYS} fields.`, { limit: MAX_SORT_KEYS });
  }
  const keys: ListSort[] = [];
  for (const one of specs) {
    const key = parseSortKey(one, sortAllowlist);
    if (keys.some((k) => k.field === key.field)) {
      throw new FilterParseError(
        "sort.repeated_field",
        `Sort field "${key.field}" is given twice.`,
        { field: key.field, expected: SORT_REPEATED_EXPECTED, allowed: Object.keys(sortAllowlist) },
      );
    }
    keys.push(key);
  }
  return keys;
}

function parseSortKey(spec: string, sortAllowlist: SortAllowlist): ListSort {
  const parts = spec.split(":");
  const field = parts[0] ?? "";
  if (!Object.hasOwn(sortAllowlist, field)) {
    throw new FilterParseError(
      "sort.unknown_field",
      `Unknown sort field "${field}". The syntax is ${SORT_EXPECTED}.`,
      { field, expected: SORT_EXPECTED, allowed: Object.keys(sortAllowlist) },
    );
  }
  if (parts.length > 3) {
    throw new FilterParseError(
      "sort.invalid_order",
      `Invalid sort key "${spec}". The syntax is ${SORT_EXPECTED}.`,
      { field, expected: SORT_EXPECTED, allowed: Object.keys(sortAllowlist) },
    );
  }
  // `?sort=field` with no `:order` takes the field's DECLARED `@sortableDefaultOrder`.
  // Applying it when `?sort` is absent entirely would give every endpoint an ordering it
  // does not have: the declaration says which way a column runs, not which column to sort by.
  const orderRaw = sortOrderSpec(sortAllowlist, field, parts.length === 1 ? undefined : parts[1]);
  const order = orderRaw.toLowerCase();
  if (order !== "asc" && order !== "desc") {
    throw new FilterParseError(
      "sort.invalid_order",
      `Sort order must be asc|desc, got "${orderRaw}". The syntax is ${SORT_EXPECTED}.`,
      { field, expected: SORT_EXPECTED, allowed: Object.keys(sortAllowlist) },
    );
  }
  if (parts.length === 3) {
    const caseRaw = parts[2] ?? "";
    const allowedCases = sortAllowlist[field]?.textSortCases;
    if (
      (caseRaw !== TEXT_SORT_CASE_INSENSITIVE && caseRaw !== TEXT_SORT_CASE_SENSITIVE) ||
      allowedCases === undefined ||
      !allowedCases.includes(caseRaw)
    ) {
      throw new FilterParseError(
        "sort.invalid_order",
        `Sort text case "${caseRaw}" is not allowed for field "${field}". The syntax is ${SORT_EXPECTED}.`,
        { field, expected: SORT_EXPECTED, allowed: Object.keys(sortAllowlist) },
      );
    }
    return { field, order, textCase: caseRaw };
  }
  return { field, order };
}

/**
 * Prepare a contract `like` pattern for SQL `LIKE ... ESCAPE '\'`.
 *
 * In the contract, a backslash escapes only `%`, `_`, or `\`; a backslash before any other
 * character or at the end of the pattern is a plain backslash. SQL engines treat `\` before a
 * plain character as escaping it (dropping the `\`) and Postgres rejects a trailing `\`, so
 * every non-escaping backslash is doubled to `\\` before binding.
 */
export function normalizeLikePattern(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === "\\") {
      const next = pattern[i + 1];
      if (next === "%" || next === "_" || next === "\\") {
        out += "\\" + next;
        i += 1;
      } else {
        out += "\\\\";
      }
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Translate a SQL LIKE pattern into an equivalent SQLite GLOB pattern:
 * `\%` → `%`, `\_` → `_`, `\\` → `\`, any other `\` stays a plain `\`; unescaped `%` → `*`
 * and `_` → `?`; GLOB's own metacharacters (`*`, `?`, `[`) are wrapped in single-character
 * classes so they match literally. `]` is only special inside a class, so it passes through.
 * GLOB is case-sensitive, which is why the sqlite `like` branch uses it (ADR-0049) — SQLite's
 * native LIKE folds ASCII case by default.
 */
export function likePatternToGlob(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === "\\") {
      const next = pattern[i + 1];
      if (next === "%" || next === "_" || next === "\\") {
        out += next;
        i += 1;
      } else {
        out += "\\";
      }
    } else if (ch === "%") out += "*";
    else if (ch === "_") out += "?";
    else if (ch === "*") out += "[*]";
    else if (ch === "?") out += "[?]";
    else if (ch === "[") out += "[[]";
    else out += ch;
  }
  return out;
}
