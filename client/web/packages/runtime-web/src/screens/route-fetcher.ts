// A fetcher over an application's own routes.
//
// A screen asks for a list as `/places?filter[city][eq]=Paris&sort=name:asc&limit=25&withCount=1`.
// An API that has other route names or other parameters needs that request in parts, and answers in
// a shape of its own. `readListRequest` gives the parts, `flatListParams` writes them as plain
// parameters, and `routeFetcher` finds the route. Whatever no route takes is refused: a filter that
// was dropped without a word would show rows the person had filtered out.

import qs from "qs";
import type { EntityFetcher } from "../fetcher.js";
import { decodeRecordKey, type RecordKey } from "./place.js";

/** One condition of a list request. */
export interface ListRequestFilter {
  readonly field: string;
  /** `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in`, `like` or `isNull`. */
  readonly op: string;
  readonly value: string;
  /** The value as a person typed it: a `like` pattern without its wildcards. */
  readonly text: string;
  /** The values of `in`. */
  readonly values: readonly string[];
}

/** One key of a list request's order. */
export interface ListRequestSort {
  readonly field: string;
  readonly order: "asc" | "desc";
}

/** A list request in parts. */
export interface ListRequest {
  /** The path without its query. */
  readonly path: string;
  /** The conditions that must all hold. */
  readonly filters: readonly ListRequestFilter[];
  /** Groups of alternatives: in each group, one of the lists of conditions must hold. */
  readonly anyOf: readonly (readonly (readonly ListRequestFilter[])[])[];
  readonly search?: string | undefined;
  readonly sort: readonly ListRequestSort[];
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
  /** The cursor to read after. */
  readonly after?: string | undefined;
  /** The list shows a total. */
  readonly withCount: boolean;
  /** The list asks whether a further page exists. */
  readonly withMore: boolean;
  /** The list pages by cursor. */
  readonly withNext: boolean;
  /** The list is asked for as a file. */
  readonly format?: string | undefined;
}

/** What a list route answers: the rows alone, or the rows with what the pager needs. */
export type ListRouteAnswer =
  | readonly object[]
  | {
      readonly rows: readonly object[];
      readonly total?: number | null | undefined;
      readonly more?: boolean | undefined;
      /** The cursor of the next page; `null` on the last one. */
      readonly next?: string | null | undefined;
    };

/** A request that is no read. */
export interface WriteRequest {
  readonly method: string;
  /** The decoded path segments after the route's own path. */
  readonly rest: readonly string[];
  /** The JSON body, read. */
  readonly body: unknown;
}

/** What the application does for one path. A request with no function here is refused. */
export interface FetchRoute {
  list?(request: ListRequest, init: RequestInit | undefined): Promise<ListRouteAnswer>;
  /** `null` or `undefined` says the record does not exist. */
  record?(key: RecordKey, init: RequestInit | undefined): Promise<object | null | undefined>;
  /** `GET /places/7/tags`: the rows a record reaches through a many-to-many relation. */
  related?(key: RecordKey, name: string, request: ListRequest, init: RequestInit | undefined): Promise<ListRouteAnswer>;
  /** Every request that is not a `GET`: a save, a delete, an action. */
  write?(request: WriteRequest, init: RequestInit | undefined): Promise<unknown>;
}

export interface RouteFetcherOptions {
  /** One entry per path a screen reads, as the generated files write it (`"/places"`). */
  readonly routes: Readonly<Record<string, FetchRoute>>;
  /** Taken off the front of each request's path first, such as `"/api"`. */
  readonly prefix?: string | undefined;
  /** Gets every request no route is declared for. Without it such a request is refused. */
  readonly otherwise?: EntityFetcher | undefined;
}

/** An error a screen reads the answer's status from. */
export class RouteError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "RouteError";
    this.status = status;
    this.code = code;
  }
}

const LIKE = "like";
/** Longer than any request a list writes: the parser must not drop the tail of one without a word. */
const PARSE_LIMITS = { depth: 32, parameterLimit: 10_000, arrayLimit: 10_000 } as const;

/** `%50\%%` as the person typed it: `50%`. */
function likeText(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    const next = pattern[i + 1];
    if (ch === "\\" && (next === "%" || next === "_" || next === "\\")) {
      out += next;
      i += 1;
    } else if (ch !== "%" || (i !== 0 && i !== pattern.length - 1)) {
      out += ch;
    }
  }
  return out;
}

function listed(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value;
  // The query parser writes `a[0]=x` as an array, and as an object when the numbers have gaps.
  return typeof value === "object" && value !== null ? Object.values(value) : [value];
}

function condition(field: string, op: string, raw: unknown): ListRequestFilter {
  const values = op === "in" ? listed(raw).flatMap((v) => String(v).split(",")) : [];
  const value = op === "in" ? values.join(",") : String(raw);
  return { field, op, value, text: op === LIKE ? likeText(value) : value, values };
}

interface Conditions {
  readonly filters: ListRequestFilter[];
  readonly anyOf: (readonly (readonly ListRequestFilter[])[])[];
}

/** Alternatives that hold alternatives of their own have no flat form. */
function alternative(tree: unknown): readonly ListRequestFilter[] {
  const inner: Conditions = { filters: [], anyOf: [] };
  collect(tree, inner);
  if (inner.anyOf.length > 0) {
    throw new RouteError(400, "filter.too_deep", "This list request nests one choice of conditions inside another.");
  }
  return inner.filters;
}

function collectField(field: string, given: unknown, into: Conditions): void {
  if (typeof given !== "object" || given === null) {
    into.filters.push(condition(field, "eq", given));
    return;
  }
  // The query parser gives repeated bare values (`filter[a]=1&filter[a]=2`) as an array.
  if (Array.isArray(given)) {
    into.filters.push(condition(field, "in", given));
    return;
  }
  for (const [op, value] of Object.entries(given)) {
    if (op === "and") for (const part of listed(value)) collectField(field, part, into);
    else if (op === "or") into.anyOf.push(listed(value).map((part) => alternative({ [field]: part })));
    else into.filters.push(condition(field, op, value));
  }
}

function collect(tree: unknown, into: Conditions): void {
  if (typeof tree !== "object" || tree === null) return;
  for (const [key, value] of Object.entries(tree)) {
    // A field may have the name of a combinator; only a combinator holds a list.
    const combines = Array.isArray(value) || (typeof value === "object" && value !== null && "0" in value);
    if (key === "and" && combines) for (const part of listed(value)) collect(part, into);
    else if (key === "or" && combines) into.anyOf.push(listed(value).map(alternative));
    else collectField(key, value, into);
  }
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  const n = typeof value === "string" && value !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : undefined;
}

function flagOf(value: unknown): boolean {
  return value === "1" || value === "true";
}

/** Read a list's request into its parts. The inverse of `buildFilterQs`. */
export function readListRequest(url: string): ListRequest {
  const mark = url.indexOf("?");
  const path = mark === -1 ? url : url.slice(0, mark);
  const query = mark === -1 ? {} : qs.parse(url.slice(mark + 1), PARSE_LIMITS);
  const conditions: Conditions = { filters: [], anyOf: [] };
  collect(query.filter, conditions);
  const sort = (textOf(query.sort) ?? "")
    .split(",")
    .filter((key) => key !== "")
    .map((key): ListRequestSort => {
      const colon = key.lastIndexOf(":");
      if (colon === -1) return { field: key, order: "asc" };
      return { field: key.slice(0, colon), order: key.slice(colon + 1) === "desc" ? "desc" : "asc" };
    });
  const search = textOf(query.search)?.trim();
  return {
    path,
    ...conditions,
    search: search === "" ? undefined : search,
    sort,
    limit: numberOf(query.limit),
    offset: numberOf(query.offset),
    after: textOf(query.after),
    withCount: flagOf(query.withCount),
    withMore: flagOf(query.withMore),
    withNext: flagOf(query.withNext),
    format: textOf(query.format),
  };
}

export interface FlatListParamsOptions {
  /** What the route calls a part; a part left out keeps its name, and `false` refuses it. */
  readonly names?: {
    readonly limit?: string | undefined;
    readonly offset?: string | false | undefined;
    readonly after?: string | false | undefined;
    readonly search?: string | false | undefined;
    readonly sort?: string | false | undefined;
  } | undefined;
  /** The most rows the route gives at once. A larger request is cut to it. */
  readonly maxLimit?: number | undefined;
  /** How the route writes an order; `name:asc,id:desc` when left out. `undefined` refuses it. */
  readonly sort?: ((keys: readonly ListRequestSort[]) => string | undefined) | undefined;
  /**
   * The parameter a condition is sent as. `undefined` refuses the condition. Left out, "is" goes
   * as `field=value` and every other condition is refused.
   */
  readonly filter?: ((part: ListRequestFilter) => readonly [name: string, value: string] | undefined) | undefined;
}

function refuse(code: string, what: string): never {
  throw new RouteError(400, code, `This list cannot be ${what}.`);
}

/** A list request as the plain parameters of the application's own route. */
export function flatListParams(request: ListRequest, options: FlatListParamsOptions = {}): Record<string, string> {
  const { names = {}, maxLimit } = options;
  const out: Record<string, string> = {};
  const put = (name: string, value: string, what: string): void => {
    // Two conditions under one name would leave the first one out.
    if (out[name] !== undefined && out[name] !== value) refuse("filter.not_supported", what);
    out[name] = value;
  };
  const limit = request.limit ?? maxLimit;
  if (limit !== undefined) out[names.limit ?? "limit"] = String(Math.min(limit, maxLimit ?? limit));
  if (request.offset !== undefined && request.offset > 0) {
    if (names.offset === false) refuse("paging.not_supported", "opened at that page");
    out[names.offset ?? "offset"] = String(request.offset);
  }
  if (request.after !== undefined) {
    if (names.after === false) refuse("paging.not_supported", "opened at that page");
    out[names.after ?? "after"] = request.after;
  }
  if (request.sort.length > 0) {
    const text = options.sort !== undefined
      ? options.sort(request.sort)
      : request.sort.map((k) => `${k.field}:${k.order}`).join(",");
    if (names.sort === false || text === undefined) refuse("sort.not_supported", `sorted by ${request.sort[0]!.field}`);
    out[names.sort ?? "sort"] = text;
  }
  if (request.search !== undefined) {
    if (names.search === false) refuse("search.not_supported", "searched");
    put(names.search ?? "search", request.search, "searched and filtered like this");
  }
  if (request.anyOf.length > 0) refuse("filter.not_supported", "filtered by a choice of conditions");
  const filter = options.filter ?? ((part) => (part.op === "eq" ? [part.field, part.value] as const : undefined));
  for (const part of request.filters) {
    const param = filter(part);
    if (param === undefined) refuse("filter.not_supported", `filtered by ${part.field} like this`);
    put(param[0], param[1], `filtered by ${part.field} like this`);
  }
  return out;
}

function answerOf(answer: ListRouteAnswer): object {
  if (Array.isArray(answer)) return answer;
  const { rows, total, more, next } = answer as Exclude<ListRouteAnswer, readonly object[]>;
  return {
    rows,
    ...(typeof total === "number" ? { total } : {}),
    ...(more !== undefined ? { more } : {}),
    // Left out, a pager by cursor could not tell the last page from an answer without cursors.
    next: next === undefined || next === "" ? null : next,
  };
}

function bodyOf(init: RequestInit | undefined): unknown {
  const body = init?.body;
  if (typeof body !== "string") return body ?? undefined;
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

const trimmed = (path: string): string => path.replace(/\/+$/, "");

/**
 * A fetcher for `defineScreens` over the application's own routes: it finds the route of a
 * request, hands it the request in parts, and gives its answer back in the shape a list reads.
 */
export function routeFetcher(options: RouteFetcherOptions): EntityFetcher {
  const { routes, otherwise } = options;
  const prefix = trimmed(options.prefix ?? "");
  // The longest path first: `/places/open` is a list of its own beside `/places`.
  const known = Object.entries(routes)
    .map(([path, route]) => ({ path: trimmed(path), route }))
    .sort((a, b) => b.path.length - a.path.length);

  const answer = async (url: string, init: RequestInit | undefined): Promise<unknown> => {
    const request = readListRequest(url);
    const inner = prefix !== "" && request.path.startsWith(`${prefix}/`) ? request.path.slice(prefix.length) : request.path;
    const path = trimmed(inner);
    const method = (init?.method ?? "GET").toUpperCase();
    const found = known.find((r) => path === r.path || path.startsWith(`${r.path}/`));
    const asked = `${method} ${request.path}`;
    if (found === undefined) {
      if (otherwise !== undefined) return otherwise<unknown>(url, init);
      throw new Error(`No route is declared for ${asked}.`);
    }
    const { route } = found;
    const rest = path.slice(found.path.length).split("/").filter((s) => s !== "");
    if (method !== "GET") {
      if (route.write !== undefined) {
        return route.write({ method, rest: rest.map((s) => decodeURIComponent(s)), body: bodyOf(init) }, init);
      }
      if (otherwise !== undefined) return otherwise<unknown>(url, init);
      throw new RouteError(405, "method_not_allowed", `No write is declared for ${asked}.`);
    }
    if (rest.length === 0 && route.list !== undefined) return answerOf(await route.list({ ...request, path }, init));
    if (rest.length === 1 && route.record !== undefined) {
      const row = await route.record(decodeRecordKey(rest[0]!), init);
      if (row === null || row === undefined) throw new RouteError(404, "not_found", "This record does not exist.");
      return row;
    }
    if (rest.length === 2 && route.related !== undefined) {
      return answerOf(await route.related(decodeRecordKey(rest[0]!), decodeURIComponent(rest[1]!), { ...request, path }, init));
    }
    if (otherwise !== undefined) return otherwise<unknown>(url, init);
    throw new Error(`No route is declared for ${asked}.`);
  };
  return <T>(path: string, init?: RequestInit) => answer(path, init) as Promise<T>;
}
