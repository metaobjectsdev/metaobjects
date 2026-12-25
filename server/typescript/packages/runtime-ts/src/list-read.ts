// list-read.ts — how a REST list reads a Drizzle table or view, for every mount: the writable and
// the read-only one, on Fastify and on Hono, and the generated service. The filter, search, sort
// and page of the REST contract, the answers a request opts into (`withCount`, `withMore`,
// `withNext`), a report's row cap and an export's. One reader, so no two mounts can answer the
// same request differently.
//
// A refusal is thrown: `FilterParseError` (the query), `ReportTooLargeError` (more rows than a
// report answers) and `ReportExportError` (an export the spec refuses).

import { and, asc, count, desc, isNull, or, sql, type SQL } from "drizzle-orm";
import type { SqlDialect } from "./sql-dialect.js";
import type { FilterAllowlist, SortAllowlist } from "./drizzle-fastify/filter-allowlist.js";
import {
  FilterParseError, nullsAsLargest, pageLimit, parseFilterParams, parseReportPage, ReportTooLargeError, type PageSize,
} from "./drizzle-fastify/filter-parser.js";
import type { ListSort } from "./drizzle-fastify/list-query.js";
import { decodeMarker, encodeMarker, isMarkerText, markerKindOf, withIdentity, type MarkerKind, type MarkerValue } from "./drizzle-fastify/list-marker.js";
import {
  assertExportWithinCap, assertExportAlone, parseExportPage, readExportFormat, type ExportFormat, type ReportExportSpec,
} from "./drizzle-fastify/report-export.js";
import { isTruthyFlag } from "./drizzle-fastify/list-params.js";
import { columnsOf } from "./drizzle-fastify/util.js";

// biome-ignore lint/suspicious/noExplicitAny: dynamic dispatch over user-supplied tables and driver handles
type Any = any;

/** How a list reads its source. */
export interface ListReadSpec {
  /** Absent (either one), the list reads only its page: `?filter`, `?search` and `?sort` are ignored. */
  readonly filterAllowlist?: FilterAllowlist | undefined;
  readonly sortAllowlist?: SortAllowlist | undefined;
  readonly dialect: SqlDialect;
  /**
   * The fields that name one row, in declared order. They end every sort, so two rows never tie and
   * a page never overlaps the next. Empty (a report, a keyless projection) the sort stands alone
   * and the list cannot be paged by marker.
   */
  readonly identity: readonly string[];
  /** The page size (`api.pagination`). A report has a cap instead. */
  readonly pagination?: PageSize | undefined;
  /** A condition every row meets besides the query's filter (a discriminator, a tenant). */
  readonly scope?: SQL | undefined;
  /** Set for a report: it answers every row up to this many and refuses above it. */
  readonly reportMaxRows?: number | undefined;
  /** The export writers (`report-export` wired): `?format=` answers the rows in that shape. */
  readonly export?: ReportExportSpec | undefined;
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
  readonly format?: ExportFormat;
}

/**
 * The JSON body of a page: the bare array, or, when the request opted into anything, an object
 * holding `rows` and one key per answer asked for.
 */
export function listBody(page: ListReadPage<unknown>, rows: readonly unknown[]): unknown {
  if (page.total === undefined && page.more === undefined && page.next === undefined) return rows;
  return {
    rows,
    ...(page.total === undefined ? {} : { total: page.total }),
    ...(page.more === undefined ? {} : { more: page.more }),
    ...(page.next === undefined ? {} : { next: page.next }),
  };
}

/** The identity fields of `src` a list ends its sort with: those the source has a column for, or none. */
export function identityOf(src: Any, fields: readonly string[]): readonly string[] {
  return fields.every((f) => src[f] !== undefined) ? fields : [];
}

/** Read a page of `src`, a table or a view with declared columns. */
export async function readListPage(db: Any, src: Any, request: Record<string, unknown>, spec: ListReadSpec): Promise<ListReadPage> {
  const { dialect } = spec;
  // The selector is checked before anything else, as the contract orders it, and then dropped: a
  // field named `format` must not read it as a filter.
  const format = spec.export === undefined ? undefined : readExportFormat(request, spec.export);
  const { format: _format, ...rest } = request;
  const query = spec.export === undefined ? request : rest;
  if (format !== undefined) assertExportAlone(query, format);

  const capped = format !== undefined && spec.export !== undefined
    ? parseExportPage(query, spec.export.maxRows)
    : spec.reportMaxRows !== undefined ? parseReportPage(query, spec.reportMaxRows) : undefined;
  const searchable = spec.filterAllowlist !== undefined && spec.sortAllowlist !== undefined;
  const parsed = parseFilterParams({
    query: searchable ? query : pageOnly(query),
    table: src,
    allowlist: (searchable ? spec.filterAllowlist : undefined) ?? {},
    sortAllowlist: (searchable ? spec.sortAllowlist : undefined) ?? {},
    dialect,
    ...(searchable ? {} : { bareFields: false }),
  });
  const limit = capped?.limit ?? pageLimit(parsed.limit, spec.pagination);
  const offset = capped?.offset ?? parsed.offset;

  const byMarker = parsed.withNext === true || parsed.after !== undefined;
  if (byMarker && spec.identity.length === 0) {
    throw noIdentityError(parsed.after === undefined ? "withNext" : "after");
  }
  const keys = withIdentity(parsed.sort, spec.identity);
  const columns = byMarker ? keys.map((k) => keyColumn(src, k, spec.identity, dialect)) : [];
  const start = parsed.after === undefined
    ? undefined
    : behind(columns, decodeMarker(parsed.after, keys, (i, v) => acceptsValue(columns[i] as KeyColumn, v, dialect)), dialect);

  const matching = conjunction([parsed.where, parsed.searchWhere, spec.scope]);
  // The marker's values are read by the statement that reads the rows, as exact text: a row's own
  // JS values may have lost a timestamp's microseconds or a bigint's last digits.
  let q = byMarker
    ? db.select({ row: columnsOf(src), ...Object.fromEntries(columns.map((c, i) => [`k${i}`, c.read])) }).from(src).$dynamic()
    : db.select().from(src).$dynamic();
  const where = conjunction([matching, start]);
  if (where) q = q.where(where);
  // The named keys carry the null order of the contract; the identity is never null.
  const order = [
    ...(parsed.orderBy ?? []),
    ...keys.slice(parsed.sort.length).map((k) => (k.order === "asc" ? asc(src[k.field]) : desc(src[k.field]))),
  ];
  if (order.length > 0) q = q.orderBy(...order);
  // One row past the page says whether another follows.
  const probe = parsed.withMore === true || byMarker;
  q = q.limit(probe ? limit + 1 : limit);
  if (offset !== undefined) q = q.offset(offset);

  const fetched = (await q) as Record<string, unknown>[];
  if (format !== undefined && spec.export !== undefined && capped !== undefined) assertExportWithinCap(fetched.length, capped, spec.export.maxRows);
  else if (capped?.unbounded && spec.reportMaxRows !== undefined && fetched.length > spec.reportMaxRows) throw new ReportTooLargeError(spec.reportMaxRows);

  const page = fetched.slice(0, limit);
  const more = fetched.length > limit;
  const last = page.at(-1);
  let total: number | undefined;
  if (isTruthyFlag(query["withCount"])) {
    let cq = db.select({ c: count() }).from(src).$dynamic();
    if (matching) cq = cq.where(matching);
    total = Number(((await cq)[0] as { c: number } | undefined)?.c ?? 0);
  }
  return {
    rows: byMarker ? page.map((r) => r["row"] as Record<string, unknown>) : page,
    ...(total === undefined ? {} : { total }),
    ...(parsed.withMore ? { more } : {}),
    ...(byMarker ? { next: more && last !== undefined ? encodeMarker(keys, columns.map((_, i) => markerValue(last[`k${i}`]))) : null } : {}),
    ...(format === undefined ? {} : { format }),
  };
}

/** The refusal of `withNext` or `after` on a list whose rows nothing tells apart. */
export function noIdentityError(param: string): FilterParseError {
  return new FilterParseError(
    "pagination.no_identity",
    "The rows of this list have no identity, so it cannot be paged with withNext or after; page it with limit and offset.",
    { param },
  );
}

const PAGE_PARAMS = ["limit", "offset", "withMore", "withNext", "after"] as const;
const pageOnly = (query: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(PAGE_PARAMS.filter((p) => p in query).map((p) => [p, query[p]]));

function conjunction(parts: readonly (SQL | undefined)[]): SQL | undefined {
  return and(...parts.filter((c): c is SQL => c !== undefined));
}

// ── Paging by marker ─────────────────────────────────────────────────────────

/** One key of the order a marker names a place in. */
interface KeyColumn {
  readonly column: SQL;
  readonly order: ListSort["order"];
  readonly kind: MarkerKind;
  readonly sqlType: string;
  /** Whether a row may hold null here. A column that does not say is taken to. */
  readonly nullable: boolean;
  /** The column's exact value, as the marker carries it. */
  readonly read: SQL;
}

function keyColumn(src: Any, key: ListSort, identity: readonly string[], dialect: SqlDialect): KeyColumn {
  const col = src[key.field] as { getSQLType?: () => string; notNull?: boolean };
  const sqlType = col.getSQLType?.().toLowerCase() ?? "";
  const kind = markerKindOf(sqlType);
  return {
    column: sql`${col}`,
    order: key.order,
    kind,
    sqlType,
    nullable: col.notNull !== true && !identity.includes(key.field),
    read: readAsText(kind, dialect) ? (dialect === "postgres" ? sql`${col}::text` : dialect === "mysql" ? sql`CAST(${col} AS CHAR)` : sql`CAST(${col} AS TEXT)`) : sql`${col}`,
  };
}

const INTEGERS: ReadonlySet<MarkerKind> = new Set(["smallint", "integer", "bigint"]);

/** Whether a value is carried as the engine's own text of it, rather than as the driver answers it. */
function readAsText(kind: MarkerKind, dialect: SqlDialect): boolean {
  if (dialect === "postgres") return true;
  // SQLite holds a decimal as a double and a date as text, so both are exact as they are.
  if (dialect === "sqlite") return INTEGERS.has(kind);
  return kind !== "text" && kind !== "float";
}

const markerValue = (v: unknown): MarkerValue => (v === null || v === undefined ? null : typeof v === "number" ? v : String(v));

function acceptsValue(key: KeyColumn, value: string | number, dialect: SqlDialect): boolean {
  if (typeof value === "number") return !readAsText(key.kind, dialect) && Number.isFinite(value);
  // SQLite compares a column with text of any spelling, so only its integers are read back.
  if (dialect === "sqlite" && !INTEGERS.has(key.kind)) return true;
  return isMarkerText(key.kind, value);
}

/** Bind a marker's value so the engine compares it as the column's own type, exactly. */
function bound(key: KeyColumn, value: string | number, dialect: SqlDialect): SQL {
  if (key.kind === "boolean" && dialect !== "sqlite") {
    const on = value === "true" || value === "1";
    return sql`${dialect === "mysql" ? Number(on) : on}`;
  }
  if (INTEGERS.has(key.kind)) {
    if (dialect === "sqlite") return sql`CAST(${value} AS INTEGER)`;
    if (dialect === "mysql") return sql`CAST(${value} AS SIGNED)`;
  }
  if (dialect === "mysql") {
    // MySQL compares a DECIMAL with text as doubles, and a FLOAT with a double unequal.
    if (key.kind === "decimal") return sql`CAST(${value} AS DECIMAL(65,30))`;
    if (key.sqlType.startsWith("float")) return sql`CAST(${value} AS FLOAT)`;
  }
  return sql`${value}`;
}

/**
 * The rows that come after the row `values` names: past it on the first key, or level with it there
 * and past it on the next, and so on. Null counts as larger than any value, as the order has it. A
 * leading bound on the first key repeats what the alternatives imply, because an engine can start
 * an index scan at a bound but not at an OR.
 */
function behind(keys: readonly KeyColumn[], values: readonly MarkerValue[], dialect: SqlDialect): SQL {
  let after: SQL | undefined;
  for (let i = keys.length - 1; i >= 0; i--) {
    const key = keys[i] as KeyColumn;
    const value = values[i] ?? null;
    const past = value === null
      ? (key.order === "desc" ? sql`${key.column} IS NOT NULL` : undefined)
      : key.order === "desc"
        ? sql`${key.column} < ${bound(key, value, dialect)}`
        : key.nullable
          ? sql`(${key.column} > ${bound(key, value, dialect)} OR ${key.column} IS NULL)`
          : sql`${key.column} > ${bound(key, value, dialect)}`;
    const level = value === null ? isNull(key.column) : sql`${key.column} = ${bound(key, value, dialect)}`;
    const deeper = after === undefined ? undefined : and(level, after);
    after = past !== undefined && deeper !== undefined ? or(past, deeper) : (past ?? deeper);
  }
  const first = keys[0] as KeyColumn;
  const value = values[0] ?? null;
  const from = value === null
    ? (first.order === "asc" ? isNull(first.column) : undefined)
    : first.order === "desc"
      ? sql`${first.column} <= ${bound(first, value, dialect)}`
      : first.nullable ? undefined : sql`${first.column} >= ${bound(first, value, dialect)}`;
  return conjunction([from, after ?? sql`1 = 0`]) as SQL;
}
