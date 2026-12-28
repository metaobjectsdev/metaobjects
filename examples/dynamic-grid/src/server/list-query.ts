/**
 * One list request, read against the LOADED MODEL.
 *
 * The generated routes get a per-entity `<Entity>FilterAllowlist` and `<Entity>SortAllowlist`
 * baked in at `meta gen` time. This file derives the same two allowlists from the metadata
 * node on every request, with the same rules:
 *
 *   filterable   a field with `@filterable: true`
 *   operators    `opsForField(field)`, the one band every port shares
 *   sortable     `@sortable: true`, or `@filterable: true` unless `@sortable: false`
 *   page size    `api.pagination` from `.metaobjects/config.json`, carried on the loaded root
 *
 * Nothing here writes SQL. The result is an ObjectManager `Filter` and `QueryOpts`: field
 * names that were looked up in the model, operators from a closed set, and values that were
 * parsed to the field's own type. ObjectManager resolves the column names and the driver
 * binds the values. A request cannot name a column, only a field the model already declares
 * as filterable.
 */
import {
  DEFAULT_MAX_PAGE_LIMIT,
  DEFAULT_PAGE_LIMIT,
  FIELD_ATTR_DB_COLUMN_TYPE,
  FIELD_ATTR_FILTERABLE,
  FIELD_ATTR_INT_VALUE_MAP,
  FIELD_ATTR_SECRET,
  FIELD_ATTR_SORTABLE,
  FIELD_ATTR_SORTABLE_DEFAULT_ORDER,
  FIELD_ATTR_VALUES,
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_DECIMAL,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_STRING,
  FIELD_SUBTYPE_URI,
  FILTER_OP_EQ,
  FILTER_OP_GT,
  FILTER_OP_GTE,
  FILTER_OP_IN,
  FILTER_OP_IS_NULL,
  FILTER_OP_LIKE,
  FILTER_OP_LT,
  FILTER_OP_LTE,
  FILTER_OP_NE,
  LAYOUT_DATA_GRID_ATTR_TEXT_SORT_CASE,
  LAYOUT_SUBTYPE_DATA_GRID,
  opsForField,
  TEXT_SORT_CASE_INSENSITIVE,
  TEXT_SORT_CASE_SENSITIVE,
  VIEW_SUBTYPE_PASSWORD,
  type ApiPagination,
  type FilterOp,
  type MetaField,
  type MetaObject,
  type TextSortCaseValue,
} from "@metaobjectsdev/metadata";
import type { Filter, FilterValue, OrderBySpec, QueryOpts } from "@metaobjectsdev/runtime-ts";

/** The wire `error` codes of the list contract (docs/features/api-contract.md). */
export const ERROR_INVALID_FILTER_FIELD = "invalid_filter_field";
export const ERROR_INVALID_FILTER_OP = "invalid_filter_op";
export const ERROR_INVALID_FILTER_VALUE = "invalid_filter_value";
export const ERROR_INVALID_SORT = "invalid_sort";
export const ERROR_INVALID_PAGE_BOUND = "pagination.invalid_value";
export const ERROR_LIMIT_TOO_LARGE = "limit_too_large";
export const ERROR_LEADING_WILDCARD = "filter.leading_wildcard_disallowed";
export const ERROR_IN_TOO_LARGE = "filter.in_too_large";

const SORT_EXPECTED = "sort=<field>:asc|desc";
const PAGE_BOUND_EXPECTED = "a non-negative integer (0 or more)";
const SORT_ORDERS = ["asc", "desc"] as const;
type SortOrder = (typeof SORT_ORDERS)[number];

/** The longest `in` list a request may send; the generated routes use the same ceiling. */
const MAX_IN_LIST = 100;

/** A request the model does not allow. `details` is spread into the 400 body. */
export class ListQueryError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = "ListQueryError";
  }
}

/** What one list request asks for, in ObjectManager's terms. */
export interface ListQuery {
  readonly filter: Filter | undefined;
  readonly opts: QueryOpts;
  readonly withCount: boolean;
}

/**
 * How a filter value of each field subtype is read from the query string. A subtype that
 * is not here cannot be filtered by this mount, and `assertFilterableSubTypes` says so when
 * the model loads instead of the list quietly ignoring a `@filterable` the author wrote.
 */
type ValueReader = (raw: string, field: MetaField) => string | number | boolean | undefined;

const VALUE_READERS: Readonly<Record<string, ValueReader>> = {
  [FIELD_SUBTYPE_STRING]: (raw) => raw,
  [FIELD_SUBTYPE_INT]: readInteger,
  [FIELD_SUBTYPE_LONG]: readInteger,
  [FIELD_SUBTYPE_CURRENCY]: readInteger,
  [FIELD_SUBTYPE_DOUBLE]: readNumber,
  [FIELD_SUBTYPE_FLOAT]: readNumber,
  [FIELD_SUBTYPE_DECIMAL]: readDecimal,
  [FIELD_SUBTYPE_BOOLEAN]: readBoolean,
  [FIELD_SUBTYPE_DATE]: readDate,
  [FIELD_SUBTYPE_ENUM]: readEnumMember,
};

const EXPECTED_BY_SUBTYPE: Readonly<Record<string, string>> = {
  [FIELD_SUBTYPE_INT]: "a whole number",
  [FIELD_SUBTYPE_LONG]: "a whole number",
  [FIELD_SUBTYPE_CURRENCY]: "a whole number of minor units",
  [FIELD_SUBTYPE_DOUBLE]: "a number",
  [FIELD_SUBTYPE_FLOAT]: "a number",
  [FIELD_SUBTYPE_DECIMAL]: "a decimal number with no exponent",
  [FIELD_SUBTYPE_BOOLEAN]: "true or false",
  [FIELD_SUBTYPE_DATE]: "a date (YYYY-MM-DD)",
};

function readInteger(raw: string): number | undefined {
  const n = /^-?\d+$/.test(raw) ? Number(raw) : Number.NaN;
  return Number.isSafeInteger(n) ? n : undefined;
}

function readNumber(raw: string): number | undefined {
  const n = raw.trim() === "" ? Number.NaN : Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/** A decimal stays the digits the caller sent: it is bound as text, never through a double. */
function readDecimal(raw: string): string | undefined {
  return /^-?\d+(\.\d+)?$/.test(raw) ? raw : undefined;
}

function readBoolean(raw: string): boolean | undefined {
  return raw === "true" ? true : raw === "false" ? false : undefined;
}

export function readDate(raw: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return undefined;
  const parsed = new Date(`${raw}T00:00:00Z`);
  // `2026-02-31` parses (it rolls over to March); a real date prints back unchanged.
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === raw ? raw : undefined;
}

function readEnumMember(raw: string, field: MetaField): string | undefined {
  return enumMembers(field).includes(raw) ? raw : undefined;
}

/** The declared members of a `field.enum` (resolving read: the enum may be inherited). */
export function enumMembers(field: MetaField): readonly string[] {
  const values = field.attr(FIELD_ATTR_VALUES);
  return Array.isArray(values) ? values.map(String) : [];
}

/**
 * True for a credential: a field carrying `@secret: true` or declaring/inheriting
 * `view.password`. No route here reads or writes one, as no generated route does:
 * a CRUD route cannot hash it on the way in and must not show it on the way out.
 * The application writes it through its own code.
 */
export function isCredential(field: MetaField): boolean {
  return (
    field.attr(FIELD_ATTR_SECRET) === true ||
    field.views().some((view) => view.subType === VIEW_SUBTYPE_PASSWORD)
  );
}

/**
 * The fields a list may be filtered on: those the model marks `@filterable`, less any
 * credential. A filter on a value no response shows would still read it out, one `like`
 * prefix at a time.
 */
function filterableFields(entity: MetaObject): ReadonlyMap<string, MetaField> {
  const out = new Map<string, MetaField>();
  for (const field of entity.fields()) {
    if (field.attr(FIELD_ATTR_FILTERABLE) === true && !isCredential(field)) out.set(field.name, field);
  }
  return out;
}

/**
 * The fields a list may be sorted on: `@sortable`, which follows `@filterable` when unset.
 * Never a credential: the order of the rows would say how their secrets compare.
 */
function sortableFields(entity: MetaObject): ReadonlyMap<string, MetaField> {
  const out = new Map<string, MetaField>();
  for (const field of entity.fields()) {
    if (isCredential(field)) continue;
    const sortable = field.attr(FIELD_ATTR_SORTABLE);
    if (sortable === true || (sortable !== false && field.attr(FIELD_ATTR_FILTERABLE) === true)) {
      out.set(field.name, field);
    }
  }
  return out;
}

/**
 * Refuse a model this mount cannot serve faithfully: a `@filterable` field whose subtype
 * has no value reader here. Called once per load, so the author hears about it at startup.
 */
export function assertFilterableSubTypes(entity: MetaObject): void {
  for (const field of filterableFields(entity).values()) {
    if (VALUE_READERS[field.subType] === undefined) {
      throw new Error(
        `${entity.name}.${field.name} is @filterable, but this example reads no filter value for ` +
          `field.${field.subType} (it reads: ${Object.keys(VALUE_READERS).join(", ")}).`,
      );
    }
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readValue(field: MetaField, op: string, raw: unknown): string | number | boolean {
  const reader = VALUE_READERS[field.subType];
  const text = typeof raw === "string" ? raw : undefined;
  const value = reader === undefined || text === undefined ? undefined : reader(text, field);
  if (value === undefined) {
    const members = field.subType === FIELD_SUBTYPE_ENUM ? enumMembers(field) : undefined;
    const expected = members !== undefined ? `one of ${members.join(", ")}` : EXPECTED_BY_SUBTYPE[field.subType];
    throw new ListQueryError(
      ERROR_INVALID_FILTER_VALUE,
      `filter[${field.name}][${op}] is not a valid ${field.subType} value.`,
      { field: field.name, op, ...(expected !== undefined ? { expected } : {}), ...(members !== undefined ? { allowed: members } : {}) },
    );
  }
  return value;
}

/** One `filter[field][op]=value` as an ObjectManager clause on that field. */
function clause(field: MetaField, op: FilterOp, raw: unknown): FilterValue {
  switch (op) {
    case FILTER_OP_EQ: return { $eq: readValue(field, op, raw) };
    case FILTER_OP_NE: return { $ne: readValue(field, op, raw) };
    case FILTER_OP_GT: return { $gt: orderable(readValue(field, op, raw)) };
    case FILTER_OP_GTE: return { $gte: orderable(readValue(field, op, raw)) };
    case FILTER_OP_LT: return { $lt: orderable(readValue(field, op, raw)) };
    case FILTER_OP_LTE: return { $lte: orderable(readValue(field, op, raw)) };
    case FILTER_OP_IN: {
      const parts = typeof raw === "string" ? raw.split(",").map((p) => p.trim()) : [];
      if (parts.length > MAX_IN_LIST) {
        throw new ListQueryError(ERROR_IN_TOO_LARGE, `In-list size ${parts.length} exceeds limit ${MAX_IN_LIST}.`, {
          field: field.name, limit: MAX_IN_LIST,
        });
      }
      return { $in: parts.map((p) => orderable(readValue(field, op, p))) };
    }
    case FILTER_OP_LIKE: {
      const pattern = typeof raw === "string" ? raw : "";
      // An unanchored LIKE cannot use an index; the generated allowlist refuses it too.
      if (pattern.startsWith("%")) {
        throw new ListQueryError(ERROR_LEADING_WILDCARD, `Leading wildcard not allowed for field "${field.name}".`, {
          field: field.name,
        });
      }
      return { $like: pattern };
    }
    case FILTER_OP_IS_NULL: {
      const flag = typeof raw === "string" ? readBoolean(raw) : undefined;
      if (flag === undefined) {
        throw new ListQueryError(ERROR_INVALID_FILTER_VALUE, `filter[${field.name}][${op}] must be true or false.`, {
          field: field.name, op, expected: "true or false",
        });
      }
      return { $isNull: flag };
    }
    default:
      // The operator band can name an operator this mount does not lower (the two
      // null-safe comparisons); refuse it by name rather than ignore it.
      throw new ListQueryError(ERROR_INVALID_FILTER_OP, `Op "${op}" is not served by this mount.`, { field: field.name, op });
  }
}

/** Ordering operators and `in` take a string or a number; a boolean field never offers them. */
function orderable(value: string | number | boolean): string | number {
  if (typeof value === "boolean") throw new Error("a boolean value reached an ordering operator");
  return value;
}

const KEY_FILTER_OPS: readonly FilterOp[] = [FILTER_OP_EQ, FILTER_OP_IN];

function singlePrimaryKeyField(entity: MetaObject): MetaField | undefined {
  const pk = entity.primaryIdentity()?.fields ?? [];
  if (pk.length !== 1) return undefined;
  const field = entity.findField(pk[0]!);
  return field !== undefined && !isCredential(field) ? field : undefined;
}

function readSearch(entity: MetaObject, raw: unknown): Filter | undefined {
  if (typeof raw !== "string") return undefined;
  const term = raw.trim();
  if (term === "") return undefined;
  const searchable = [...filterableFields(entity).values()].filter(
    (f) => (f.subType === FIELD_SUBTYPE_STRING && f.attr(FIELD_ATTR_DB_COLUMN_TYPE) !== "jsonb") || f.subType === FIELD_SUBTYPE_ENUM,
  );
  if (searchable.length === 0) return undefined;
  const pattern = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
  const clauses: Filter[] = searchable.map((f) => ({ [f.name]: { $like: pattern } }));
  return clauses.length === 1 ? clauses[0] : { $or: clauses };
}

function readFilter(entity: MetaObject, raw: unknown): Filter | undefined {
  if (raw === undefined) return undefined;
  const allowed = filterableFields(entity);
  const pkField = singlePrimaryKeyField(entity);
  if (!isRecord(raw)) {
    throw new ListQueryError(ERROR_INVALID_FILTER_FIELD, "filter must be filter[<field>][<op>]=<value>.", {
      field: "", allowed: [...allowed.keys()],
    });
  }
  // One clause per (field, operator). ObjectManager reads only the first operator of a
  // clause object, so a range (`gte` and `lte` on one field) is two clauses under `$and`.
  const clauses: Filter[] = [];
  for (const [name, spec] of Object.entries(raw)) {
    const declaredField = allowed.get(name);
    const isKeyOnly = declaredField === undefined && pkField !== undefined && pkField.name === name;
    const field = declaredField ?? (isKeyOnly ? pkField : undefined);
    if (field === undefined) {
      throw new ListQueryError(ERROR_INVALID_FILTER_FIELD, `Unknown filter field "${name}".`, {
        field: name, allowed: [...allowed.keys()],
      });
    }
    const ops = isKeyOnly ? KEY_FILTER_OPS : opsForField(field);
    // A bare value is `eq`.
    const byOp = isRecord(spec) ? spec : { [FILTER_OP_EQ]: spec };
    for (const [opName, value] of Object.entries(byOp)) {
      const op = ops.find((o) => o === opName);
      if (op === undefined) {
        throw new ListQueryError(ERROR_INVALID_FILTER_OP, `Op "${opName}" not supported for field "${name}".`, {
          field: name, op: opName, allowed: ops,
        });
      }
      clauses.push({ [name]: clause(field, op, value) });
    }
  }
  if (clauses.length === 0) return undefined;
  return clauses.length === 1 ? clauses[0] : { $and: clauses };
}

function isSortOrder(value: string): value is SortOrder {
  return (SORT_ORDERS as readonly string[]).includes(value);
}

function isTextSortField(field: MetaField): boolean {
  if (field.resolvedIsArray()) return false;
  if (field.subType === FIELD_SUBTYPE_STRING) {
    const colType = field.attr(FIELD_ATTR_DB_COLUMN_TYPE);
    return colType !== "uuid" && colType !== "jsonb";
  }
  if (field.subType === FIELD_SUBTYPE_URI) return true;
  if (field.subType === FIELD_SUBTYPE_ENUM) {
    const intMap = field.attr(FIELD_ATTR_INT_VALUE_MAP);
    return intMap === undefined || intMap === null || typeof intMap !== "object";
  }
  return false;
}

function declaredTextSortCases(entity: MetaObject): ReadonlySet<TextSortCaseValue> {
  const out = new Set<TextSortCaseValue>();
  for (const layout of entity.layouts()) {
    if (layout.subType !== LAYOUT_SUBTYPE_DATA_GRID) continue;
    const v = layout.attr(LAYOUT_DATA_GRID_ATTR_TEXT_SORT_CASE);
    if (v === TEXT_SORT_CASE_INSENSITIVE || v === TEXT_SORT_CASE_SENSITIVE) out.add(v);
  }
  return out;
}

function readSort(entity: MetaObject, raw: unknown): OrderBySpec | undefined {
  if (raw === undefined) return undefined;
  const allowed = sortableFields(entity);
  const parts = typeof raw === "string" ? raw.split(":") : [];
  const name = parts[0] ?? "";
  const field = allowed.get(name);
  if (field === undefined || parts.length === 0 || parts.length > 3) {
    throw new ListQueryError(ERROR_INVALID_SORT, `"${String(raw)}" is not a sort this list accepts.`, {
      field: name, expected: SORT_EXPECTED, allowed: [...allowed.keys()],
    });
  }
  // Caller's order, else the field's declared default, else ascending.
  const suppliedOrder = parts.length >= 2 ? parts[1] : undefined;
  const order = (suppliedOrder ?? String(field.attr(FIELD_ATTR_SORTABLE_DEFAULT_ORDER) ?? "asc")).toLowerCase();
  if (!isSortOrder(order)) {
    throw new ListQueryError(ERROR_INVALID_SORT, `"${String(raw)}" is not a sort this list accepts.`, {
      field: name, expected: SORT_EXPECTED, allowed: [...allowed.keys()],
    });
  }
  if (parts.length === 3) {
    const mode = parts[2] ?? "";
    const declared = declaredTextSortCases(entity);
    if (
      (mode !== TEXT_SORT_CASE_INSENSITIVE && mode !== TEXT_SORT_CASE_SENSITIVE) ||
      !declared.has(mode) ||
      !isTextSortField(field)
    ) {
      throw new ListQueryError(ERROR_INVALID_SORT, `"${String(raw)}" is not a sort this list accepts.`, {
        field: name, expected: SORT_EXPECTED, allowed: [...allowed.keys()],
      });
    }
    return [name, order, mode];
  }
  return [name, order];
}

function readPageBound(query: Readonly<Record<string, unknown>>, param: "limit" | "offset"): number | undefined {
  const raw = query[param];
  if (raw === undefined) return undefined;
  const text = typeof raw === "string" ? raw : String(raw);
  const n = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(n)) {
    throw new ListQueryError(ERROR_INVALID_PAGE_BOUND, `?${param}= must be ${PAGE_BOUND_EXPECTED}, got "${text}".`, {
      param, value: text, expected: PAGE_BOUND_EXPECTED,
    });
  }
  return n;
}

/** The limit a list applies: the caller's, else the default (50 when unset); above the maximum (1000 when unset) is refused. */
function pageLimit(limit: number | undefined, pageSize: ApiPagination | undefined): number {
  const defaultLimit = pageSize?.defaultLimit ?? DEFAULT_PAGE_LIMIT;
  const maxLimit = pageSize?.maxLimit ?? DEFAULT_MAX_PAGE_LIMIT;
  if (limit === undefined) return defaultLimit;
  if (limit > maxLimit) {
    throw new ListQueryError(ERROR_LIMIT_TOO_LARGE, `?limit= must be at most ${maxLimit}, got ${limit}.`, {
      maxLimit,
    });
  }
  return limit;
}

/**
 * Read a parsed query string (`qs.parse`) as a list request on `entity`, or throw the
 * `ListQueryError` the route answers as a 400.
 */
export function readListQuery(
  entity: MetaObject,
  query: Readonly<Record<string, unknown>>,
  pageSize: ApiPagination | undefined,
): ListQuery {
  const opts: QueryOpts = {};
  const limit = pageLimit(readPageBound(query, "limit"), pageSize);
  const offset = readPageBound(query, "offset");
  if (limit !== undefined) opts.limit = limit;
  if (offset !== undefined) opts.offset = offset;
  // The caller's sort, then the key. Without the key, rows that tie on the sort field (or
  // every row, when there is no sort) come back in whatever order the database likes, and
  // a row can show on two pages while another shows on none.
  const sort = readSort(entity, query["sort"]);
  const orderBy: OrderBySpec[] = sort === undefined ? [] : [sort];
  for (const key of entity.primaryIdentity()?.fields ?? []) {
    if (key !== sort?.[0]) orderBy.push([key, "asc"]);
  }
  if (orderBy.length > 0) opts.orderBy = orderBy;
  const withCount = query["withCount"] === "1" || query["withCount"] === true;
  const baseFilter = readFilter(entity, query["filter"]);
  const searchFilter = readSearch(entity, query["search"]);
  const filter = baseFilter !== undefined && searchFilter !== undefined
    ? { $and: [baseFilter, searchFilter] }
    : (baseFilter ?? searchFilter);
  return { filter, opts, withCount };
}
