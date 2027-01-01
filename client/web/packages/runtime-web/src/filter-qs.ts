import qs from "qs";
import { jsonNameIn, type JsonNames } from "@metaobjectsdev/metadata/json-names";

/** One sort key (`"field"` or `"field:asc|desc"`) or up to three keys in order. */
export type ListSortParam<S extends string = string> = S | readonly S[];

/** Top-level query parameters a REST list route accepts beside its filter fields. */
export interface ListPageParams<S extends string = string> {
  limit?: number;
  offset?: number;
  sort?: ListSortParam<S>;
  search?: string;
  withCount?: boolean | 1;
  withMore?: boolean | 1;
  withNext?: boolean | 1;
  after?: string;
  format?: "csv" | "json" | "xml";
}

/** Combined list response envelope when any subset of `withCount`, `withMore`, `withNext`/`after` is requested. */
export interface ListPageResponse<T> {
  rows: T[];
  total?: number;
  more?: boolean;
  next?: string | null;
}

function isTruthyListFlag(v: unknown): boolean {
  return v === true || v === 1 || v === "1" || v === "true";
}

/**
 * The list options a filter map carries beside its fields, each with the form that marks a value
 * as the option when the caller does not name its filter fields.
 */
const LIST_OPTIONS = new Map<string, (value: unknown) => boolean>([
  ["withCount", (v) => v === true || v === false || v === 1 || v === 0 || v === "1" || v === "true" || v === "0" || v === "false"],
  ["withMore", (v) => v === true],
  ["withNext", (v) => v === true],
  ["after", (v) => typeof v === "string"],
  ["search", (v) => typeof v === "string"],
  ["format", (v) => v === "csv" || v === "json"],
]);
/** The options sent as `=1`. */
const LIST_FLAGS: ReadonlySet<string> = new Set(["withCount", "withMore", "withNext"]);

/** The keys of a screen's filter map to read as declared filter fields. */
export function screenFieldNames(filter: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(filter);
}

/**
 * Combine list filter maps so every condition holds. When two maps share a key
 * (including `and` / `or` or the same field), wrap them in `{ and: [a, b] }` so
 * neither replaces the other.
 */
export function combineFilters(
  ...parts: readonly (Readonly<Record<string, unknown>> | undefined)[]
): Record<string, unknown> {
  let out: Record<string, unknown> = {};
  for (const raw of parts) {
    if (!raw) continue;
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (value !== undefined) next[key] = value;
    }
    const keys = Object.keys(next);
    if (keys.length === 0) continue;
    if (Object.keys(out).length === 0) {
      out = next;
    } else if (keys.some((k) => out[k] !== undefined)) {
      out = { and: [out, next] };
    } else {
      out = { ...out, ...next };
    }
  }
  return out;
}

/**
 * Build a bracketed qs URL fragment from a filter object.
 *
 * Output shape (qs's bracketed style), shown DECODED:
 *   ?filter[email][like]=%@x.com&filter[subscribed]=true&sort=createdAt:desc,id:desc&limit=25&withCount=1&search=term
 *
 * On the wire the brackets are percent-encoded (`filter%5Bemail%5D%5Blike%5D=…`). RFC 3986
 * admits no raw `[`/`]` in a query, and Tomcat — every Spring Boot app's default server —
 * answers a raw one with its own HTML 400, so the generated Java and Kotlin controllers could
 * not serve a single filtered request while this sent them raw. Every server-side parser
 * decodes before it reads the brackets, so the encoded form means the same thing everywhere.
 *
 * Top-level `limit`, `offset`, `sort`, `withCount`, `withMore`, `withNext`, `after`, `search`
 * and `format` are emitted at the top level (not under `filter`). All other keys go inside
 * `filter`. The `or` / `and` keys (if present) move inside `filter` so they nest correctly
 * for the server's parser.
 *
 * `fieldNames` names the entity's declared filter fields; generated clients pass it. A named key is
 * a field, even when it has the name of a list option (`limit`, `offset` and `sort` excepted).
 * Without it, `withMore` and `withNext` are options only when `true`, `format` only when `"csv"`
 * or `"json"`, and `after` only when a string.
 *
 * `sort` accepts either a single wire string (`"a:asc,b:desc"`) or an array of sort keys
 * (`["a:asc", "b:desc"]`), joined with commas.
 *
 * `withCount`, `withMore`, and `withNext` options accept `1` or `true` and are sent as `=1`;
 * `false`, `0` and `undefined` emit nothing.
 *
 * Every name given here is a field's name in the model. `names` is the names table of the type; with
 * it the query says each field's JSON name (`@jsonName`).
 */
export function buildFilterQs(filter: Record<string, unknown>, fieldNames?: readonly string[], names?: JsonNames): string {
  const { limit, offset, sort, or, and, ...fields } = filter as any;
  const top: Record<string, unknown> = {};
  if (limit !== undefined) top.limit = limit;
  if (offset !== undefined) top.offset = offset;
  if (Array.isArray(sort)) {
    if (sort.length > 0) top.sort = sortInJson(names, sort.join(","));
  } else if (sort !== undefined) {
    top.sort = sortInJson(names, sort);
  }
  const filterObj: Record<string, unknown> = { ...fields };
  for (const [key, hasOptionForm] of LIST_OPTIONS) {
    const value = filterObj[key];
    if (fieldNames === undefined ? !hasOptionForm(value) : fieldNames.includes(key)) continue;
    delete filterObj[key];
    if (LIST_FLAGS.has(key)) {
      if (isTruthyListFlag(value)) top[key] = 1;
    } else if (value !== undefined) {
      top[key] = value;
    }
  }
  if (or !== undefined) filterObj.or = or;
  if (and !== undefined) filterObj.and = and;
  return qs.stringify({ ...top, filter: names === undefined ? filterObj : conditionsInJson(names, filterObj) });
}

/** `"createdAt:desc,id"`, each key by its JSON name. */
function sortInJson(names: JsonNames | undefined, sort: unknown): unknown {
  if (names === undefined || typeof sort !== "string") return sort;
  return sort.split(",").map((key) => {
    const [field = "", ...order] = key.split(":");
    return [jsonNameIn(names, field.trim()), ...order].join(":");
  }).join(",");
}

/** Filter conditions by JSON name, inside `or` and `and` too. */
function conditionsInJson(names: JsonNames, conditions: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(conditions).map(([key, value]) =>
    key === "or" || key === "and"
      ? [key, Array.isArray(value) ? value.map((part) => conditionsInJson(names, part as Record<string, unknown>)) : value]
      : [jsonNameIn(names, key), value],
  ));
}
