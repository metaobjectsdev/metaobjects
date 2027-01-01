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
import type { FilterAllowlist, SortAllowlist, TextSortCaseValue } from "./drizzle-fastify/filter-allowlist.js";
import {
  FilterParseError, listBody, noIdentityError, nullsAsLargest, pageLimit, parseFilterParams, parseReportPage,
  ReportTooLargeError, sortKeyExpr, type ListReadPage, type PageSize,
} from "./drizzle-fastify/filter-parser.js";
export { listBody, noIdentityError, type ListReadPage };
import type { ListSort } from "./drizzle-fastify/list-query.js";
import {
  acceptsMarkerValue, decodeMarker, encodeMarker, isIntegerMarkerKind, keysetCondition, markerKindOf,
  readMarkerAsText, toMarkerValue, withIdentity, type MarkerKind, type MarkerValue,
} from "./drizzle-fastify/list-marker.js";
import {
  assertExportWithinCap, assertExportAlone, parseExportPage, readExportFormat, type ExportFormat, type ReportExportSpec,
} from "./drizzle-fastify/report-export.js";
import type { JsonNames } from "@metaobjectsdev/metadata/json-names";
import { isTruthyFlag } from "./drizzle-fastify/list-params.js";
import { columnsOf } from "./drizzle-fastify/util.js";
import { jsonRequestOf } from "./json-request.js";
import { tableKeyFor, type ColumnMap } from "./column-map.js";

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
  /** Logical-field -> Drizzle-table-property mapping for colliding TPH subtype columns. */
  readonly columnMap?: ColumnMap | undefined;
  /** The names table of the type read, for the words of the query (`ParseListQueryOpts.jsonNames`).
   *  A query a service was handed carries its own (`jsonQuery`). */
  readonly jsonNames?: JsonNames | undefined;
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
    ? parseExportPage(query, spec.export.maxRows, spec.reportMaxRows === undefined)
    : spec.reportMaxRows !== undefined ? parseReportPage(query, spec.reportMaxRows) : undefined;
  const jsonNames = spec.jsonNames ?? jsonRequestOf(request)?.names;
  const searchable = spec.filterAllowlist !== undefined && spec.sortAllowlist !== undefined;
  const parsed = parseFilterParams({
    query: searchable ? query : pageOnly(query),
    table: src,
    allowlist: (searchable ? spec.filterAllowlist : undefined) ?? {},
    sortAllowlist: (searchable ? spec.sortAllowlist : undefined) ?? {},
    dialect,
    ...(searchable ? {} : { bareFields: false }),
    ...(spec.columnMap === undefined ? {} : { columnMap: spec.columnMap }),
    ...(jsonNames === undefined ? {} : { jsonNames }),
  });
  const limit = capped?.limit ?? pageLimit(parsed.limit, spec.pagination);
  const offset = capped?.offset ?? parsed.offset;

  const byMarker = parsed.withNext === true || parsed.after !== undefined;
  if (byMarker && spec.identity.length === 0) {
    throw noIdentityError(parsed.after === undefined ? "withNext" : "after");
  }
  const keys = withIdentity(parsed.sort, spec.identity);
  const columns = byMarker ? keys.map((k) => keyColumn(src, k, spec.identity, dialect, spec.columnMap)) : [];
  const start = parsed.after === undefined
    ? undefined
    : behind(columns, decodeMarker(parsed.after, keys, (i, v) => {
        const col = columns[i] as KeyColumn;
        return acceptsMarkerValue(col.kind, col.nullable, v, dialect);
      }), dialect);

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
    ...keys.slice(parsed.sort.length).map((k) => {
      const col = src[tableKeyFor(k.field, spec.columnMap)];
      return k.order === "asc" ? asc(col) : desc(col);
    }),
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
    ...(byMarker ? { next: more && last !== undefined ? encodeMarker(keys, columns.map((_, i) => toMarkerValue(last[`k${i}`]))) : null } : {}),
    ...(format === undefined ? {} : { format }),
  };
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
  readonly rawColumn: SQL;
  readonly order: ListSort["order"];
  readonly textCase?: TextSortCaseValue;
  readonly kind: MarkerKind;
  readonly sqlType: string;
  /** Whether a row may hold null here. A column that does not say is taken to. */
  readonly nullable: boolean;
  /** The column's exact value, as the marker carries it. */
  readonly read: SQL;
}

function keyColumn(src: Any, key: ListSort, identity: readonly string[], dialect: SqlDialect, columnMap?: ColumnMap): KeyColumn {
  const col = src[tableKeyFor(key.field, columnMap)] as { getSQLType?: () => string; notNull?: boolean };
  const sqlType = col.getSQLType?.().toLowerCase() ?? "";
  const kind = markerKindOf(sqlType);
  const rawColumn = sql`${col}`;
  return {
    column: key.textCase !== undefined ? (sortKeyExpr(rawColumn, key.textCase, dialect) as SQL) : rawColumn,
    rawColumn,
    order: key.order,
    ...(key.textCase !== undefined ? { textCase: key.textCase } : {}),
    kind,
    sqlType,
    nullable: col.notNull !== true && !identity.includes(key.field),
    read: readColumnExpr(col, kind, dialect),
  };
}

function readColumnExpr(col: unknown, kind: MarkerKind, dialect: SqlDialect): SQL {
  // MySQL FLOAT read directly drops digits; widening to DOUBLE keeps the stored float exact.
  if (dialect === "mysql" && kind === "float") return sql`CAST(${col} AS DOUBLE)`;
  if (!readMarkerAsText(kind, dialect)) return sql`${col}`;
  return dialect === "postgres" ? sql`${col}::text` : dialect === "mysql" ? sql`CAST(${col} AS CHAR)` : sql`CAST(${col} AS TEXT)`;
}

/** Bind a marker's value so the engine compares it as the column's own type, exactly. */
function bound(key: KeyColumn, value: string | number, dialect: SqlDialect): SQL {
  if (key.textCase !== undefined) {
    return sortKeyExpr(dialect === "postgres" ? sql`CAST(${value} AS TEXT)` : sql`${value}`, key.textCase, dialect) as SQL;
  }
  if (key.kind === "boolean" && dialect !== "sqlite") {
    const on = value === "true" || value === "1";
    return sql`${dialect === "mysql" ? Number(on) : on}`;
  }
  if (isIntegerMarkerKind(key.kind)) {
    if (dialect === "sqlite") return sql`CAST(${value} AS INTEGER)`;
    if (dialect === "mysql") return sql`CAST(${value} AS SIGNED)`;
  }
  if (dialect === "mysql") {
    // MySQL compares a DECIMAL with text as doubles, and CAST AS FLOAT loses digits.
    if (key.kind === "decimal") return sql`CAST(${value} AS DECIMAL(65,30))`;
    if (key.kind === "float") return sql`CAST(${value} AS DOUBLE)`;
  }
  return sql`${value}`;
}

const SQL_OP = { gt: ">", gte: ">=", lt: "<", lte: "<=", eq: "=" } as const;

function behind(keys: readonly KeyColumn[], values: readonly MarkerValue[], dialect: SqlDialect): SQL {
  return keysetCondition<SQL>(keys, values, {
    compare: (i, op, value) => {
      const key = keys[i] as KeyColumn;
      return sql`${key.column} ${sql.raw(SQL_OP[op])} ${bound(key, value, dialect)}`;
    },
    isNull: (i, notNull) => {
      const key = keys[i] as KeyColumn;
      return notNull ? sql`${key.rawColumn} IS NOT NULL` : isNull(key.rawColumn);
    },
    and: (parts) => and(...parts) as SQL,
    or: (parts) => or(...parts) as SQL,
    never: () => sql`1 = 0`,
  });
}
