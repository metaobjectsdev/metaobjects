/**
 * List-query parameter checks shared by every mount — the Drizzle mounts (Fastify and
 * Hono) and the ObjectManager Fastify mount. Deliberately free of drizzle-orm (an
 * OPTIONAL peer): the ObjectManager mount must not pull it in.
 */

import type { WireBody } from "@metaobjectsdev/metadata/json-names";
import { DEFAULT_PAGE_LIMIT, DEFAULT_MAX_PAGE_LIMIT } from "@metaobjectsdev/metadata";

export class FilterParseError extends Error {
  constructor(public readonly code: string, message: string, public readonly details?: Record<string, unknown>) {
    super(message);
    this.name = "FilterParseError";
  }
}

/** The page-size ceiling of a raw-SQL (column-less `.existing()`) view list, which has
 *  no allowlist to page through and returns at most this many rows. */
export const RAW_VIEW_MAX_LIMIT = 1000;

/** The most rows a report list answers, whether or not the caller sends a `limit`. A report
 *  with no `limit` returns every row up to this cap and is refused above it (never
 *  truncated); the same default in all five ports. */
export const REPORT_MAX_ROWS = 10_000;

/** The `expected` member of a `pagination.invalid_value` answer with no upper bound. */
export const PAGINATION_EXPECTED = "a non-negative integer (0 or more)";

/**
 * Read `?limit=` / `?offset=` as a non-negative integer, or refuse it. Before, a value
 * that was not a finite number (`?limit=abc`) was dropped — every row came back — and a
 * negative or fractional one reached SQL. `max` is the ceiling a mount clamps to, when it
 * has one: a bound above it is refused rather than silently lowered. Part of the REST
 * contract (docs/features/api-contract.md, "Error responses for a bad request or a failed
 * write"), pinned by `list-query/pagination-invalid-value` and `report/bad-page-bound`.
 */
export function parsePageBound(
  query: Record<string, unknown>,
  param: "limit" | "offset",
  max?: number,
): number | undefined {
  const raw = query[param];
  if (raw === undefined) return undefined;
  const s = typeof raw === "string" ? raw : String(raw);
  const n = /^\d+$/.test(s) ? Number(s) : Number.NaN;
  if (!Number.isSafeInteger(n) || (max !== undefined && n > max)) {
    const expected = max === undefined ? PAGINATION_EXPECTED : `an integer from 0 to ${max}`;
    throw new FilterParseError(
      "pagination.invalid_value",
      `?${param}= must be ${expected}, got "${s}".`,
      { param, value: s, expected },
    );
  }
  return n;
}

/** The page size of a list route (`api.pagination` in `.metaobjects/config.json`). */
export interface PageSize {
  /** The rows a list with no `limit` returns. */
  readonly defaultLimit: number;
  /** The largest `limit` a list accepts; a larger one is refused, never lowered. */
  readonly maxLimit: number;
}

/** The error code of a `limit` above the page-size maximum. */
export const ERROR_CODE_LIMIT_TOO_LARGE = "limit_too_large";

/** The user-facing explanation carried by every `limit_too_large` 400 across every list route. */
export function limitTooLargeMessage(maxLimit: number): string {
  return `At most ${maxLimit} rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.`;
}

/** Build the `FilterParseError` for a `limit` or result set above `maxLimit`. */
export function limitTooLargeError(maxLimit: number): FilterParseError {
  const message = limitTooLargeMessage(maxLimit);
  return new FilterParseError(ERROR_CODE_LIMIT_TOO_LARGE, message, { maxLimit, message });
}

/**
 * The `limit` a list route applies: the caller's, else the default page size, and a caller's
 * above the maximum is refused with `400 { "error": "limit_too_large", "maxLimit": N, "message": ... }`. Without
 * a page size a list with no `limit` answers {@link DEFAULT_PAGE_LIMIT} rows (50, as in every
 * port) and a caller's `limit` above {@link DEFAULT_MAX_PAGE_LIMIT} (1000) is refused the same way.
 */
export function pageLimit(limit: number | undefined, pageSize: PageSize | undefined): number {
  const defaultLimit = pageSize?.defaultLimit ?? DEFAULT_PAGE_LIMIT;
  const maxLimit = pageSize?.maxLimit ?? DEFAULT_MAX_PAGE_LIMIT;
  if (limit === undefined) return defaultLimit;
  if (limit > maxLimit) throw limitTooLargeError(maxLimit);
  return limit;
}

/**
 * The page a many-to-many list reads: with no `limit` it answers the whole related set up to
 * `maxLimit` (fetching `maxLimit + 1` rows so more than `maxLimit` is refused with `400 limit_too_large`
 * rather than truncated); an explicit `limit` pages it (0 is an empty page, above `maxLimit` is refused).
 */
export interface M2mPage {
  readonly limit: number;
  readonly offset: number;
  readonly maxLimit: number;
  /** True when the caller sent no `limit`, so more than `maxLimit` rows means refuse. */
  readonly unbounded: boolean;
}

/**
 * Read a many-to-many list's `?limit=` / `?offset=` using the shared {@link parsePageBound}
 * parser and {@link limitTooLargeError} refusal.
 */
export function parseM2mPage(query: Record<string, unknown>, pageSize?: PageSize): M2mPage {
  const maxLimit = pageSize?.maxLimit ?? DEFAULT_MAX_PAGE_LIMIT;
  const limit = parsePageBound(query, "limit");
  if (limit !== undefined && limit > maxLimit) throw limitTooLargeError(maxLimit);
  const offset = parsePageBound(query, "offset") ?? 0;
  return { limit: limit ?? maxLimit + 1, offset, maxLimit, unbounded: limit === undefined };
}

/** The `expected` member of an `invalid_sort` answer — the one spelling `?sort` takes. */
export const SORT_EXPECTED = "sort=<field>:asc|desc";

/** The `expected` member of an `invalid_sort` answer to a field sent twice. */
export const SORT_REPEATED_EXPECTED = "each field at most once";

/** The `expected` member of the answer to an `after` that is no marker of this list. */
export const AFTER_EXPECTED = "a marker from this list's `next`, sent with the same sort";

/** The `expected` member of the answer to `limit=0` beside `withNext` or `after`. */
export const MARKER_LIMIT_EXPECTED = "an integer of 1 or more when paging with withNext or after";

/** Whether `withCount` is set on a list: `1`. */
export function isTruthyFlag(v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v === "boolean") return v;
  return String(v) === "1";
}

/** Whether a paging opt-in (`withMore`, `withNext`) is set: `1` or `true`. */
export function isPagingFlag(v: unknown): boolean {
  return isTruthyFlag(typeof v === "string" && v.toLowerCase() === "true" ? true : v);
}

/** The refusal of `withNext` or `after` on a list whose rows nothing tells apart. */
export function noIdentityError(param: string): FilterParseError {
  return new FilterParseError(
    "pagination.no_identity",
    "The rows of this list have no identity, so it cannot be paged with withNext or after; page it with limit and offset.",
    { param },
  );
}

/** A page of a list, with the answers the request opted into. */
export interface ListReadPage<T = Record<string, unknown>> {
  readonly rows: T[];
  /** `withCount=1`: every row the filter matches. */
  readonly total?: number;
  /** `withMore=1`: whether a row follows this page. */
  readonly more?: boolean;
  /** `withNext=1` or `after`: the marker of the next page, null on the last one. */
  readonly next?: string | null;
  /** The export format asked for (`?format=`): the transport renders the rows in it. */
  readonly format?: "csv" | "json" | "xml";
}

/**
 * The JSON body of a page: the bare array, or, when the request opted into anything, an object
 * holding `rows` and one key per answer asked for.
 */
export function listBody(page: ListReadPage<unknown>, rows: readonly WireBody[]): unknown {
  if (page.total === undefined && page.more === undefined && page.next === undefined) return rows;
  return {
    rows,
    ...(page.total === undefined ? {} : { total: page.total }),
    ...(page.more === undefined ? {} : { more: page.more }),
    ...(page.next === undefined ? {} : { next: page.next }),
  };
}

/** The page a report list reads: `limit` is how many rows to FETCH, which is one past the
 *  cap when the caller sent none, so the caller can tell exactly the cap apart from more than it. */
export interface ReportPage {
  readonly limit: number;
  readonly offset: number;
  /** True when the caller sent no `limit`, so more than `maxRows` rows means refuse. */
  readonly unbounded: boolean;
}

/** A report answered more rows than `maxRows` allows. The wire answer is
 *  `400 { "error": "report_too_large", "maxRows": N }`. */
export class ReportTooLargeError extends Error {
  constructor(public readonly maxRows: number) {
    super(`A report answers at most ${maxRows} rows; narrow it with a filter or page it with ?limit=.`);
    this.name = "ReportTooLargeError";
  }
}

/**
 * Read a report list's `?limit=` / `?offset=`. A limit is an integer of at least 1 (a
 * report with `limit=0` is a bad bound, not an empty answer) and an offset is a
 * non-negative integer; anything else is `pagination.invalid_value`. A limit above
 * `maxRows` throws {@link ReportTooLargeError}.
 */
export function parseReportPage(query: Record<string, unknown>, maxRows: number): ReportPage {
  const badLimit = (value: string) =>
    new FilterParseError(
      "pagination.invalid_value",
      `?limit= must be an integer from 1 to ${maxRows}, got "${value}".`,
      { param: "limit", value, expected: `an integer from 1 to ${maxRows}` },
    );
  let limit: number | undefined;
  try {
    limit = parsePageBound(query, "limit");
  } catch (e) {
    if (e instanceof FilterParseError) throw badLimit(String(query.limit));
    throw e;
  }
  if (limit === 0) throw badLimit("0");
  if (limit !== undefined && limit > maxRows) throw new ReportTooLargeError(maxRows);
  const offset = parsePageBound(query, "offset") ?? 0;
  return { limit: limit ?? maxRows + 1, offset, unbounded: limit === undefined };
}
