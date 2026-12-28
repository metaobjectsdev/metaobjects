/**
 * Shared utilities for drizzle-fastify route helpers.
 */

import { FIELD_SUBTYPE_UUID } from "@metaobjectsdev/metadata";
import { matchesFormat } from "./filter-value-format.js";
import { isCanonicalDecimal } from "../canonical-key.js";

/**
 * Coerce a path-param id to number when numeric, else keep the string key.
 *
 * @deprecated UNSAFE for any context that has a column (or metadata) to inspect:
 * on a TEXT/string primary key a numeric-LOOKING id is silently converted
 * ('0123' → 123), and SQLite's comparison affinity then matches the OTHER row
 * ('123') — a wrong-row read/update/DELETE. Use `coerceIdForColumn` with the
 * PK column ref instead. This remains only as the fallback for raw-SQL views
 * with no declared columns (via `coerceIdForColumn`/`rawIdLiteral`).
 */
export function parseId(raw: string): number | string {
  // Only the canonical spelling of a number is one: `0x1` and `1e0` stay text, never row 1.
  return isCanonicalDecimal(raw) ? Number(raw) : raw;
}

/** Refuse mounting a single-id `/:id` item route for a multi-column primary key. */
export function assertSingleKeyItemRoute(path: string, keyColumns: readonly string[] | undefined): void {
  if (keyColumns !== undefined && keyColumns.length > 1) {
    throw new Error(
      `Item route ${path}/:id cannot be mounted for composite primary key (${keyColumns.join(", ")}): a single :id would match every row sharing ${keyColumns[0]}.`,
    );
  }
}

/**
 * Coerce a path-param id to what the PK column actually expects.
 *
 * A Drizzle column carries its own JS `dataType`, so a mount can read the PK's type
 * straight off the view rather than assuming it is numeric. Forcing every id through
 * `Number()` makes a uuid/text PK unfindable: `Number(<uuid>)` is NaN, and `eq(col, NaN)`
 * matches no row (libsql throws outright) — so a row that is plainly present in the list
 * response 404s on its own detail route.
 *
 * Returns `undefined` when the id is malformed for a numeric column or a Postgres uuid
 * column — the cases in which a bad id is actually knowable — so the caller can answer 400. With no column
 * to inspect (a raw-SQL view with no declared columns) it falls back to `parseId`.
 */
export function coerceIdForColumn(colRef: unknown, raw: string): number | string | undefined {
  const dataType = (colRef as { dataType?: string } | undefined)?.dataType;
  if (dataType === "number") {
    // Canonical decimal text only (see canonical-key.ts): `0x1` and `1e0` are not an id.
    return isCanonicalDecimal(raw) ? Number(raw) : undefined;
  }
  // A Postgres uuid column rejects a malformed literal at execution time
  // ("invalid input syntax for type uuid"), which surfaced as a 500. The id's shape
  // is knowable here, so a malformed one answers 400 like a malformed numeric id.
  if ((colRef as { columnType?: string }).columnType === "PgUUID" && !matchesFormat(FIELD_SUBTYPE_UUID, raw)) {
    return undefined;
  }
  if (dataType !== undefined) return raw; // string / uuid / bigint / … — compare as given
  return parseId(raw);
}

/**
 * SQL literal for an id on a raw-SQL view (no declared columns to inspect), or `undefined`
 * when the text reads as a number but is not the canonical spelling of one (`01`, `1e0`,
 * `0x1`). Numeric ids stay unquoted; anything else is emitted as a quote-escaped string
 * literal, so a uuid key is matched rather than coerced to NaN. SQLite applies column
 * affinity to a text literal compared with an integer column, so a quoted `'01'` or `'1e0'`
 * would name row 1 again: with no column type to say the key is a string, such text is no id.
 */
export function rawIdLiteral(raw: string): string | undefined {
  const v = parseId(raw);
  if (typeof v === "number") return String(v);
  if (raw.trim() !== "" && !Number.isNaN(Number(raw))) return undefined;
  return `'${raw.replace(/'/g, "''")}'`;
}

// Accepts "1" or boolean true (the qs serialization of withCount: 1 from buildFilterQs).
export { isPagingFlag, isTruthyFlag } from "./list-params.js";

// Cross-port REST contract error envelope (FR-008/009). The internal
// FilterParseError carries fine-grained dotted codes (filter.unknown_field,
// sort.unknown_field, ...); the HTTP wire contract that every port's generated
// API must emit uses the coarser invalid_filter_field / invalid_filter_op /
// invalid_filter_value / invalid_sort envelope. Map at the HTTP boundary so the
// internal codes stay stable while the response conforms cross-port.
export function contractErrorCode(internal: string): string {
  switch (internal) {
    case "filter.unknown_field":
      return "invalid_filter_field";
    case "filter.unsupported_op":
      return "invalid_filter_op";
    case "filter.invalid_value":
      return "invalid_filter_value";
    case "sort.unknown_field":
    case "sort.invalid_order":
    case "sort.repeated_field":
      return "invalid_sort";
    default:
      // Implementation-specific guards (nesting depth, in-list size, leading
      // wildcard) are not part of the cross-port contract surface; pass through.
      return internal;
  }
}

/**
 * Drizzle v0.45 stores view config under this well-known Symbol. Accessing
 * `view._` on a proxy-wrapped view (empty-column `.existing()`) throws because
 * the proxy tries to spread `subquery._.selectedFields` which is undefined; the
 * symbol read bypasses the proxy. The proxy handler can still throw on
 * unexpected shapes, so the read is guarded. One reader for the private shape —
 * the two read-only mounts and the timestamp-wire column lookup share it.
 */
const VIEW_BASE_CONFIG = Symbol.for("drizzle:ViewBaseConfig");

export function viewBaseConfig(view: unknown): Record<string, unknown> | undefined {
  try {
    const cfg = (view as Record<symbol, unknown>)[VIEW_BASE_CONFIG];
    if (cfg && typeof cfg === "object") return cfg as Record<string, unknown>;
  } catch {
    // ignore — proxy handler may throw on unexpected shapes
  }
  return undefined;
}

const DRIZZLE_COLUMNS = Symbol.for("drizzle:Columns");

/** The Drizzle column objects of a table or view, keyed by the JS property a row uses. */
// biome-ignore lint/suspicious/noExplicitAny: a table or view of the adopter's schema
export function columnsOf(source: any): Record<string, unknown> {
  if (source === undefined || source === null) return {};
  try {
    const cols = source[DRIZZLE_COLUMNS];
    if (cols && typeof cols === "object") return cols as Record<string, unknown>;
  } catch {
    // A view is a proxy whose handler may throw on an unexpected key — try the view shape.
  }
  const fields = viewBaseConfig(source)?.["selectedFields"];
  if (fields && typeof fields === "object") return fields as Record<string, unknown>;
  return {};
}

/**
 * The portable one-row read: `.limit(1)` + await + first element. Awaiting is
 * what makes this work on both dialects — the node-postgres query builder is
 * thenable but has no `.get()` (that is a libsql/better-sqlite3-only API, #286).
 * The caller builds the WHERE (including any TPH discriminator), so the
 * condition stays with the mount that owns it.
 */
export async function firstRow(db: unknown, src: unknown, cond: unknown): Promise<unknown> {
  // biome-ignore lint/suspicious/noExplicitAny: dynamic dispatch over the user's Drizzle client
  const rows: unknown = await (db as any).select().from(src).where(cond).limit(1);
  return (rows as unknown[])[0];
}

/**
 * Rows a DELETE/UPDATE affected, across the driver result shapes: libsql `rowsAffected`,
 * node-postgres `rowCount`, bun:sqlite / better-sqlite3 `changes`, Cloudflare D1's
 * `{ meta: { changes } }`, and mysql2's `[ResultSetHeader, fields]` tuple. The one place
 * this is decided — the routes and the drizzle driver both call it.
 */
export function extractRowCount(result: unknown): number {
  if (typeof result === "number") return result;
  // mysql2: `[ResultSetHeader, fields]`, the count on the header.
  if (Array.isArray(result) && typeof (result[0] as { affectedRows?: unknown } | undefined)?.affectedRows === "number") {
    return (result[0] as { affectedRows: number }).affectedRows;
  }
  if (Array.isArray(result)) return result.length;
  if (result && typeof result === "object") {
    const obj = result as { rowsAffected?: number | bigint; rowCount?: number; changes?: number };
    if (typeof obj.rowsAffected === "number") return obj.rowsAffected;
    if (typeof obj.rowsAffected === "bigint") return Number(obj.rowsAffected);
    if (typeof obj.rowCount === "number") return obj.rowCount;
    // bun:sqlite / better-sqlite3 run() result shape.
    if (typeof obj.changes === "number") return obj.changes;
    // Cloudflare D1 (drizzle-orm/d1): `{ success, meta: { changes, … }, results }`. Missing
    // it read every D1 delete as 0 rows, and the generated DELETE answered 404 after
    // deleting the row.
    const meta = (result as { meta?: { changes?: unknown } }).meta;
    if (meta !== undefined && typeof meta.changes === "number") return meta.changes;
  }
  return 0;
}
