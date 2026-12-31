// Hono read-only mount — projection (view-backed) entities. GET list +
// GET :id only. POST/PATCH/PUT/DELETE return 405. Mirrors the drizzle-fastify
// equivalent so the cross-port API contract holds for projection endpoints.

import type { SqlDialect } from "../sql-dialect.js";
import type { Context, Hono } from "hono";
import { parseListQueryString, rawQueryOf } from "../drizzle-fastify/list-query.js";
import { REPORT_MAX_ROWS, ReportTooLargeError, FilterParseError, type PageSize } from "../drizzle-fastify/filter-parser.js";
import { ReportExportError, type ReportExportSpec } from "../drizzle-fastify/report-export.js";
import type { FilterAllowlist, SortAllowlist } from "../drizzle-fastify/filter-allowlist.js";
import { assertSingleKeyItemRoute, contractErrorCode } from "../drizzle-fastify/util.js";
import { listBody } from "../list-read.js";
import { InvalidIdError, rawViewName, readOnlyGet, readOnlyList, type ReadOnlySpec } from "../read-only-read.js";
import { exportResponse } from "./send-export.js";
import { timestampWire } from "../timestamp-wire.js";
import { withWire, type WireOptions } from "../wire-format.js";
// An unexpected error on a mounted route answers `500 { error: "internal" }`.
import { guardRoute } from "./route-guard.js";
import { evaluateRouteGuard, requireVerbPermission, type RoutePolicy } from "../route-guard-policy.js";
import { timed } from "../timers.js";
import { fromTableRow, type ColumnMap } from "../column-map.js";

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
  /**
   * Every column of a composite key, as `idColumn` names one: they end a list's sort, so a page
   * never overlaps the next. Default `[idColumn]`, or none when `itemRoutes` is false.
   */
  readonly keyColumns?: readonly string[];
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
  /** Export, as on the Fastify mount: `?format=`, capped by `export.maxRows`. */
  readonly export?: ReportExportSpec;
  /**
   * Per-verb permission guard (`api.guard: required`, ADR-0066 Amendment 1). Checked on GET list
   * and (when mounted) GET :id only; write verbs still answer 405 `method_not_allowed` before any
   * permission check.
   */
  // biome-ignore lint/suspicious/noExplicitAny: accepts any narrowed RoutePolicy<P, A> from generated routes
  readonly guard?: HonoReadOnlyGuard<any, any>;
  /** Full model name (`pkg::Entity`) when `timers.generate` is true; absent disables timing. */
  readonly timerName?: string;
  /** Wire-key -> Drizzle-view-property mapping (`@jsonName` overrides, ADR-0079). */
  readonly columnMap?: ColumnMap;
}

export function mountReadOnlyCrudRoutes(opts: MountReadOnlyOptions): void {
  const { app, path, db, view, filterAllowlist, sortAllowlist, dialect } = opts;
  const idCol = opts.idColumn ?? "id";
  const itemRoutes = opts.itemRoutes !== false;
  if (itemRoutes) assertSingleKeyItemRoute(path, opts.keyColumns);

  // The raw-SQL branch (a view with no declared columns) has nothing that names a timestamp.
  const ts = timestampWire(view);
  const baseWire = opts.columnMap === undefined ? ts : (row: unknown) => fromTableRow(ts(row), opts.columnMap);
  const rawWire = opts.columnMap === undefined ? (row: unknown) => row : (row: unknown) => fromTableRow(row, opts.columnMap);
  const toWire = rawViewName(view) !== undefined ? rawWire : withWire(baseWire, opts);
  const spec: ReadOnlySpec = {
    filterAllowlist,
    sortAllowlist,
    dialect,
    idColumn: idCol,
    keyColumns: opts.keyColumns ?? (itemRoutes ? [idCol] : []),
    // A report answers every row up to a cap and refuses above it; every other mount pages as asked.
    report: opts.resource === "report",
    reportMaxRows: opts.reportMaxRows ?? REPORT_MAX_ROWS,
    ...(opts.pagination === undefined ? {} : { pagination: opts.pagination }),
    ...(opts.export === undefined ? {} : { export: opts.export }),
    ...(opts.columnMap === undefined ? {} : { columnMap: opts.columnMap }),
  };

  // ── List ──────────────────────────────────────────────────────────────────
  const listPerm = opts.guard ? requireVerbPermission(opts.guard.permissions, "list") : undefined;
  const listHandler = async (c: Context) => {
    if (opts.guard && listPerm !== undefined) {
      const denied = await evaluateRouteGuard(opts.guard.policy, listPerm, await opts.guard.getActor(c));
      if (denied !== undefined) return c.json(denied.body, denied.status);
    }
    try {
      const page = await readOnlyList(db, view, parseListQueryString(rawQueryOf(c.req.url)), spec);
      const rows = page.rows.map(toWire);
      if (opts.export !== undefined && page.format !== undefined) return exportResponse(c, opts.export, page.format, rows, page.total, path, page.more);
      // biome-ignore lint/suspicious/noExplicitAny: Hono types a JSON body it can infer
      return c.json(listBody(page, rows) as any);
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
  };
  app.get(
    path,
    guardRoute(opts.timerName === undefined ? listHandler : (c) => timed(opts.timerName!, "list", () => listHandler(c))),
  );

  // A keyless object (`itemRoutes: false`) has nothing to address by id: no `/:id` route
  // of any verb, so the framework's own 404 answers.
  if (itemRoutes) {
    // ── Get by ID ─────────────────────────────────────────────────────────────
    const getPerm = opts.guard ? requireVerbPermission(opts.guard.permissions, "get") : undefined;
    const getHandler = async (c: Context) => {
      if (opts.guard && getPerm !== undefined) {
        const denied = await evaluateRouteGuard(opts.guard.policy, getPerm, await opts.guard.getActor(c));
        if (denied !== undefined) return c.json(denied.body, denied.status);
      }
      try {
        const row = await readOnlyGet(db, view, c.req.param("id") ?? "", spec);
        return row ? c.json(toWire(row)) : c.json({ error: "not_found" }, 404);
      } catch (err) {
        if (err instanceof InvalidIdError) return c.json({ error: "invalid_id" }, 400);
        throw err;
      }
    };
    app.get(
      `${path}/:id`,
      guardRoute(opts.timerName === undefined ? getHandler : (c) => timed(opts.timerName!, "get", () => getHandler(c))),
    );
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
