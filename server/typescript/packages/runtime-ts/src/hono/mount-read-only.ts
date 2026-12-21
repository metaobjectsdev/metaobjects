// Hono read-only mount — projection (view-backed) entities. GET list +
// GET :id only. POST/PATCH/PUT/DELETE return 405. Mirrors the drizzle-fastify
// equivalent so the cross-port API contract holds for projection endpoints.

import { quoteIdent, type SqlDialect } from "../sql-dialect.js";
import type { Context, Hono } from "hono";
import { sql, eq, and, count } from "drizzle-orm";
import { parseListQueryString } from "../drizzle-fastify/list-query.js";
import { parseFilterParams, parsePageBound, pageLimit, parseReportPage, RAW_VIEW_MAX_LIMIT, REPORT_MAX_ROWS, ReportTooLargeError, FilterParseError, type PageSize } from "../drizzle-fastify/filter-parser.js";
import {
  ReportExportError, assertExportWithinCap, exportContentDisposition, exportWithCountError, isExportCountFlag,
  parseExportPage, readExportFormat, renderExport, EXPORT_CONTENT_TYPES, type ReportExportSpec,
} from "../drizzle-fastify/report-export.js";
import type {
  FilterAllowlist,
  SortAllowlist,
} from "../drizzle-fastify/filter-allowlist.js";
import { isTruthyFlag, coerceIdForColumn, rawIdLiteral, contractErrorCode, viewBaseConfig } from "../drizzle-fastify/util.js";
import { timestampWire } from "../timestamp-wire.js";
import { withWire, type WireOptions } from "../wire-format.js";
// An unexpected error on a mounted route answers `500 { error: "internal" }`.
import { guardRoute } from "./route-guard.js";
import { evaluateRouteGuard, requireVerbPermission, type RoutePolicy } from "../route-guard-policy.js";

/** Per-verb permission guard for Hono read-only mounts (ADR-0066 Amendment 1). */
export interface HonoReadOnlyGuard<P extends string = string, A = unknown> {
  readonly policy: RoutePolicy<P, A>;
  readonly getActor: (c: Context) => A | undefined | Promise<A | undefined>;
  readonly permissions: { readonly list: P; readonly get?: P };
}

// biome-ignore lint/suspicious/noExplicitAny: dynamic dispatch over user-supplied views
type AnyView = any;
// biome-ignore lint/suspicious/noExplicitAny: generic Hono app
type AnyHono = Hono<any, any, any>;

export interface MountReadOnlyOptions extends WireOptions {
  readonly app: AnyHono;
  readonly path: string;
  // biome-ignore lint/suspicious/noExplicitAny: dynamic Drizzle client
  readonly db: any;
  readonly view: AnyView;
  readonly filterAllowlist: FilterAllowlist;
  readonly sortAllowlist: SortAllowlist;
  readonly dialect: SqlDialect;
  /**
   * The column `GET /:id` addresses a row by: the KEY of that column in the Drizzle view
   * (the field name), not its physical name. Defaults to "id". For a view declared with
   * no columns (the raw-SQL path) it is the physical column name instead, because there
   * is no key to look up.
   *
   * A view that declares columns and has none under this key has no row to address, so
   * `GET /:id` answers `404 not_found` for every id.
   */
  readonly idColumn?: string;
  /**
   * False for an object with no single-column primary identity: an `object.report`, or
   * a keyless projection. Mounts the list route and the collection POST refusal only,
   * and no `/:id` route of any verb. Default true, which is today's behaviour.
   */
  readonly itemRoutes?: boolean;
  /** The noun in the 405 message, which is free prose. Default "projection". */
  readonly resource?: "projection" | "report";
  /**
   * A report list's row cap (`resource: "report"` only; ignored otherwise). With no `limit`
   * the route answers every row up to this many and refuses above it with
   * `400 { "error": "report_too_large", "maxRows": N }`; an explicit `limit` above it is
   * refused the same way. Default 10000, the same in every port.
   */
  readonly reportMaxRows?: number;
  /**
   * The list page size of a projection (`api.pagination` in `.metaobjects/config.json`; ignored
   * for a report, which has `reportMaxRows`, and for a raw view, which pages to at most 1000).
   * A list with no `limit` returns `defaultLimit` rows; a `limit` above `maxLimit` answers
   * `400 { "error": "limit_too_large", "maxLimit": N }`. Absent, a list with no `limit` returns
   * 50 rows (`DEFAULT_PAGE_LIMIT`) and a `limit` above 1000 (`DEFAULT_MAX_PAGE_LIMIT`) is refused.
   */
  readonly pagination?: PageSize;
  /** Report export, as on the Fastify mount: `?format=csv|json|xml`, capped by `export.maxRows`. */
  readonly export?: ReportExportSpec;
  /**
   * Per-verb permission guard (`api.guard: required`, ADR-0066 Amendment 1). Checked on GET list
   * and (when mounted) GET :id only; write verbs still answer 405 `method_not_allowed` before any
   * permission check.
   */
  // biome-ignore lint/suspicious/noExplicitAny: accepts any narrowed RoutePolicy<P, A> from generated routes
  readonly guard?: HonoReadOnlyGuard<any, any>;
}

function resolveViewName(view: AnyView): string | undefined {
  const cfg = viewBaseConfig(view);
  if (cfg) {
    if (typeof cfg["name"] === "string") return cfg["name"] as string;
  }
  const v = view as Record<string, unknown>;
  return (
    (typeof v["__tableName"] === "string" ? v["__tableName"] as string : undefined) ??
    (typeof v["_name"] === "string" ? v["_name"] as string : undefined)
  );
}

function isEmptyColumnView(view: AnyView): boolean {
  const cfg = viewBaseConfig(view);
  if (cfg) {
    const fields = cfg["selectedFields"] as Record<string, unknown> | undefined;
    return fields !== undefined && Object.keys(fields).length === 0;
  }
  return false;
}

function snakeToCamel(s: string): string {
  return s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
}

function camelizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    out[snakeToCamel(k)] = v;
  }
  return out;
}

/**
 * Execute a raw SQL read and return its rows, on EITHER dialect.
 *
 * There is no shared method: drizzle's `BaseSQLiteDatabase` has `.all()` and no
 * `.execute()`; `PgDatabase` has `.execute()` and no `.all()` at all (verified
 * against drizzle-orm's own `sqlite-core/db.d.ts` and `pg-core/db.d.ts`). So this
 * must DISPATCH — unlike the #286 sites, where the query builder is thenable on
 * both dialects and simply awaiting it was enough.
 *
 * That difference is exactly why the #286 sweep missed these. It hunted `.all()`
 * on a query BUILDER; these are `.all()` on the top-level `db` HANDLE — the libsql
 * raw-exec API, which node-postgres does not implement. BOTH read-only mounts
 * carried three each, so the Fastify adapter was broken here too despite being the
 * correct reference for the builder shape. Reported by an adopting project's code
 * review of the 0.21.4 upgrade.
 *
 * Reachable whenever `useRawSql` is true — an opaque `@sql` view body (the ADR-0043
 * escape hatch), where the view declares no columns for the query builder to select.
 *
 * The two Postgres drivers disagree on the result shape (node-postgres returns a
 * QueryResult with `.rows`, postgres-js returns the array itself), so both are
 * handled rather than betting on one.
 */
// biome-ignore lint/suspicious/noExplicitAny: driver handle is consumer-provided
async function rawRows(db: any, dialect: string | undefined, query: unknown): Promise<Record<string, unknown>[]> {
  if (dialect === "postgres") {
    const res: unknown = await db.execute(query);
    if (Array.isArray(res)) return res as Record<string, unknown>[];
    return (res as { rows?: Record<string, unknown>[] } | null)?.rows ?? [];
  }
  if (dialect === "mysql") {
    // mysql2 answers `[rows, fields]`.
    const [rows] = (await db.execute(query)) as [Record<string, unknown>[], unknown];
    return rows;
  }
  return (await db.all(query)) as Record<string, unknown>[];
}

export function mountReadOnlyCrudRoutes(opts: MountReadOnlyOptions): void {
  const { app, path, db, view, filterAllowlist, sortAllowlist, dialect } = opts;
  const idCol = opts.idColumn ?? "id";
  const itemRoutes = opts.itemRoutes !== false;
  // A report answers every row up to a cap and refuses above it; every other mount pages as asked.
  const isReport = opts.resource === "report";
  const reportMaxRows = opts.reportMaxRows ?? REPORT_MAX_ROWS;
  const exportSpec = isReport ? opts.export : undefined;

  const viewName = resolveViewName(view);
  const useRawSql = isEmptyColumnView(view) && !!viewName;
  // The raw-SQL branch has no declared columns, so nothing names a timestamp there.
  const timestamps = timestampWire(view);
  const toWire = withWire(timestamps, opts);

  // ── List ──────────────────────────────────────────────────────────────────
  const listPerm = opts.guard ? requireVerbPermission(opts.guard.permissions, "list") : undefined;
  app.get(path, guardRoute(async (c) => {
    if (opts.guard && listPerm !== undefined) {
      const denied = await evaluateRouteGuard(opts.guard.policy, listPerm, await opts.guard.getActor(c));
      if (denied !== undefined) return c.json(denied.body, denied.status);
    }
    try {
      if (useRawSql) {
        const url = c.req.url;
        const qIdx = url.indexOf("?");
        const queryString = qIdx >= 0 ? url.slice(qIdx + 1) : "";
        const parsed = parseListQueryString(queryString);
        // A bound that is not an integer in range is a 400, not silently clamped.
        const reportPage = isReport ? parseReportPage(parsed, reportMaxRows) : undefined;
        const limitVal = reportPage?.limit ?? parsePageBound(parsed, "limit", RAW_VIEW_MAX_LIMIT) ?? RAW_VIEW_MAX_LIMIT;
        const offsetVal = reportPage?.offset ?? parsePageBound(parsed, "offset") ?? 0;
        const withCount = isTruthyFlag(parsed["withCount"]);
        // biome-ignore lint/suspicious/noExplicitAny: dynamic raw result
        const rows = (await rawRows(db, dialect, sql.raw(`SELECT * FROM ${quoteIdent(dialect, viewName)} LIMIT ${limitVal} OFFSET ${offsetVal}`))) as any[];
        if (reportPage?.unbounded && rows.length > reportMaxRows) throw new ReportTooLargeError(reportMaxRows);
        const camelRows = rows.map((r: Record<string, unknown>) => camelizeRow(r));
        if (!withCount) return c.json(camelRows);
        // biome-ignore lint/suspicious/noExplicitAny: dynamic raw result
        const countRows = (await rawRows(db, dialect, sql.raw(`SELECT COUNT(*) AS c FROM ${quoteIdent(dialect, viewName)}`))) as any[];
        const total: number = Number(countRows[0]?.c ?? 0);
        return c.json({ rows: camelRows, total });
      }

      const url = c.req.url;
      const qIdx = url.indexOf("?");
      const queryString = qIdx >= 0 ? url.slice(qIdx + 1) : "";
      const parsed = parseListQueryString(queryString);
      const withCount = isTruthyFlag(parsed["withCount"]);
      const format = exportSpec ? readExportFormat(parsed, exportSpec) : undefined;
      if (format !== undefined && format !== "json" && isExportCountFlag(parsed["withCount"])) throw exportWithCountError();
      const reportPage = exportSpec && format !== undefined
        ? parseExportPage(parsed, exportSpec.maxRows)
        : isReport ? parseReportPage(parsed, reportMaxRows) : undefined;
      const result = parseFilterParams({
        query: parsed,
        table: view,
        allowlist: filterAllowlist,
        sortAllowlist,
        dialect,
      });
      const combinedWhere = result.where && result.searchWhere
        ? and(result.where, result.searchWhere)
        : (result.where ?? result.searchWhere);
      let q = db.select().from(view);
      if (combinedWhere) q = q.where(combinedWhere);
      if (result.orderBy) q = q.orderBy(...result.orderBy);
      // A report fetches one row past the cap when no limit was sent, to tell exactly the
      // cap apart from more than the cap before any body is written.
      const limit = reportPage?.limit ?? pageLimit(result.limit, opts.pagination);
      const offset = reportPage?.offset ?? result.offset;
      if (limit !== undefined) q = q.limit(limit);
      if (offset !== undefined) q = q.offset(offset);
      // Await the query directly rather than calling `.all()`: the drizzle-orm
      // node-postgres builder is thenable but has no `.all()` (a libsql /
      // better-sqlite3-only API). Awaiting works on BOTH dialects — this is what
      // makes the Hono helpers genuinely Postgres-capable, matching the Fastify
      // adapter, which carried this fix while Hono did not (#286).
      const fetched = await q as unknown[];
      if (exportSpec && format !== undefined && reportPage) {
        assertExportWithinCap(fetched.length, reportPage, exportSpec.maxRows);
      } else if (reportPage?.unbounded && fetched.length > reportMaxRows) {
        throw new ReportTooLargeError(reportMaxRows);
      }
      const rows = fetched.map(toWire);

      let total: number | undefined;
      if (withCount) {
        let cq = db.select({ c: count() }).from(view);
        if (combinedWhere) cq = cq.where(combinedWhere);
        const countRow = (await cq)[0] as { c: number } | undefined;
        total = countRow?.c ?? 0;
      }
      if (exportSpec && format !== undefined) {
        return c.body(renderExport(exportSpec, format, rows as Record<string, unknown>[], total), 200, {
          "content-type": EXPORT_CONTENT_TYPES[format],
          "content-disposition": exportContentDisposition(path, format),
        });
      }
      return c.json(total === undefined ? rows : { rows, total });
    } catch (err) {
      if (err instanceof ReportTooLargeError) {
        return c.json({ error: "report_too_large", maxRows: err.maxRows }, 400);
      }
      if (err instanceof ReportExportError) {
        return c.json(err.body, 400);
      }
      if (err instanceof FilterParseError) {
        // Wire code + the details (so the cross-port-required `field` is present),
        // matching the Fastify projection mount.
        return c.json({ error: contractErrorCode(err.code), message: err.message, ...(err.details ?? {}) }, 400);
      }
      throw err;
    }
  }));

  // A keyless object (`itemRoutes: false`) has nothing to address by id: no `/:id` route
  // of any verb, so the framework's own 404 answers.
  if (itemRoutes) {
    // ── Get by ID ─────────────────────────────────────────────────────────────
    const getPerm = opts.guard ? requireVerbPermission(opts.guard.permissions, "get") : undefined;
    app.get(`${path}/:id`, guardRoute(async (c) => {
      if (opts.guard && getPerm !== undefined) {
        const denied = await evaluateRouteGuard(opts.guard.policy, getPerm, await opts.guard.getActor(c));
        if (denied !== undefined) return c.json(denied.body, denied.status);
      }
      const id = c.req.param("id") ?? "";
      if (useRawSql) {
        const idLiteral = rawIdLiteral(id);
        if (idLiteral === undefined) return c.json({ error: "invalid_id" }, 400);
        // biome-ignore lint/suspicious/noExplicitAny: dynamic raw result
        const rows = (await rawRows(db, dialect, sql.raw(`SELECT * FROM ${quoteIdent(dialect, viewName)} WHERE ${quoteIdent(dialect, idCol)} = ${idLiteral} LIMIT 1`))) as any[];
        const row = rows[0] ? camelizeRow(rows[0]) : undefined;
        return row ? c.json(row) : c.json({ error: "not_found" }, 404);
      }
      // biome-ignore lint/suspicious/noExplicitAny: Drizzle view column ref
      const colRef = (view as any)[idCol];
      // No column under `idColumn`: there is nothing to compare the id against, and a query
      // with no WHERE would answer with the view's first row. No row is addressable.
      if (colRef === undefined) {
        return c.json({ error: "not_found" }, 404);
      }
      // Compare against the PK's real type — a uuid/text key must NOT go through Number().
      const idValue = coerceIdForColumn(colRef, id);
      if (idValue === undefined) {
        return c.json({ error: "invalid_id" }, 400);
      }
      // `.get()` is likewise libsql/better-sqlite3-only; `.limit(1)` + await + [0]
      // is the portable single-row read (#286).
      const rows = await db
        .select()
        .from(view)
        .where(eq(colRef, idValue))
        .limit(1);
      const row = (rows as unknown[])[0];
      return row ? c.json(toWire(row)) : c.json({ error: "not_found" }, 404);
    }));
  }

  // ── Mutations explicitly rejected (405) ───────────────────────────────────
  const resource = opts.resource ?? "projection";
  const reject = (c: { req: { method: string }; json: (body: unknown, status: number) => unknown }) =>
    c.json(
      { error: "method_not_allowed", message: `${c.req.method} is not supported on a ${resource} (read-only).` },
      405,
    );
  // biome-ignore lint/suspicious/noExplicitAny: cross-version Hono typing
  app.post(path, reject as any);
  if (itemRoutes) {
    // biome-ignore lint/suspicious/noExplicitAny: cross-version Hono typing
    app.patch(`${path}/:id`, reject as any);
    // PUT too — the writable mount serves it, so a projection must reject it rather
    // than 404, which would deny a resource that answers GET on the same path.
    // biome-ignore lint/suspicious/noExplicitAny: cross-version Hono typing
    app.put(`${path}/:id`, reject as any);
    // biome-ignore lint/suspicious/noExplicitAny: cross-version Hono typing
    app.delete(`${path}/:id`, reject as any);
  }
}
