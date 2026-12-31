// REFERENCE HELPER, not core (ADR-0034 Amendment 3, 2026-09-24 ruling). Only generated
// route files call this; eject the route generator and you own that call, and can mount
// routes by hand instead. The wire contract it answers with is what MetaObjects gates
// (api-contract-conformance), not this adapter.
//
// Drizzle-direct Hono adapter — Hono parallel of the drizzle-fastify mount
// helpers. Aimed at Workers / Bun / Node consumers running Hono on top of
// a Drizzle instance.
//
// Wire-format-identical to the Fastify flavor:
//
//   GET    {path}      list with ?filter / ?sort / ?limit / ?offset / ?withCount=1
//   GET    {path}/:id  findById, 404 if missing
//   POST   {path}      create, 400 on Zod validation error, 201 on success
//   PATCH  {path}/:id  update, 400 / 404 envelopes
//   PUT    {path}/:id  update — the same handler (restrict with updateMethod)
//   DELETE {path}/:id  delete, 204 on success, 404 if missing
//
// Filter / sort / withCount semantics are shared with drizzle-fastify via
// parseFilterParams and parseHonoFilterParams (qs.parse on the raw URL),
// so the two flavors emit byte-identical wire responses for the cross-port
// API-contract corpus.

import type { Hono, Context } from "hono";
import { classifyConstraintError, RedactedDatabaseError, logAndRedact } from "../constraint-errors.js";
import type { ZodTypeAny } from "zod";
import { validationErrorBody } from "../route-errors.js";
import { eq, and } from "drizzle-orm";
import { identityOf, listBody, readListPage } from "../list-read.js";
import { ReportExportError, type ReportExportSpec } from "../drizzle-fastify/report-export.js";
import { exportResponse } from "./send-export.js";
import { parseListQueryString } from "../drizzle-fastify/list-query.js";
import { contractErrorCode } from "../drizzle-fastify/util.js";
import { FilterParseError, type PageSize } from "../drizzle-fastify/filter-parser.js";
import type {
  FilterAllowlist,
  SortAllowlist,
} from "../drizzle-fastify/filter-allowlist.js";
export type {
  FilterAllowlist,
  SortAllowlist,
} from "../drizzle-fastify/filter-allowlist.js";
import { assertSingleKeyItemRoute, coerceIdForColumn, firstRow, extractRowCount } from "../drizzle-fastify/util.js";
import { supportsReturning, type SqlDialect } from "../sql-dialect.js";
import { timestampWire } from "../timestamp-wire.js";
import { ERROR_CODE_UNKNOWN_FIELDS, stripDeniedColumns, unknownBodyKeys, withWire, type WireOptions } from "../wire-format.js";
// Every handler below is wrapped in guardRoute (an unexpected error answers
// `500 { error: "internal" }`, logged server-side) and reads its body through
// readJsonBody (a malformed body answers `400 { error: "invalid_json" }`).
import { guardRoute, readJsonBody } from "./route-guard.js";
import { timed } from "../timers.js";
import { evaluateRouteGuard, requireVerbPermission, type RoutePolicy } from "../route-guard-policy.js";
export type { RoutePolicy } from "../route-guard-policy.js";
import { fromTableRow, toTableRow, type ColumnMap } from "../column-map.js";
export type { ColumnMap, SubtypeColumnMap, PolymorphicColumnMap } from "../column-map.js";
// Back-compat re-export — the unsafe local copy was consolidated onto the one
// shared (deprecated) helper so the three adapters can't silently diverge.
export { parseId } from "../drizzle-fastify/util.js";
export { pageLimit, ERROR_CODE_LIMIT_TOO_LARGE, type PageSize } from "../drizzle-fastify/list-params.js";
export { ERROR_CODE_UNKNOWN_FIELDS, unknownBodyKeys } from "../wire-format.js";
export { timestampWire, canonicalTimestamp } from "../timestamp-wire.js";
export { decimalWire, withDecimals, decimalToNative, canonicalDecimal, parseDecimalInput, parseDecimalOperand } from "../decimal-wire.js";
export { withWire, nullMembersWire } from "../wire-format.js";
export type { WireOptions, ValueObjectShape, NullMembersMode } from "../wire-format.js";

// ---------------------------------------------------------------------------
// Loose types — we don't bind to a specific Drizzle backend so the helper
// works across libsql / better-sqlite3 / D1 / pg / etc.
// ---------------------------------------------------------------------------

// biome-ignore lint/suspicious/noExplicitAny: dynamic dispatch over user's Drizzle instance
type AnyDrizzle = any;
// biome-ignore lint/suspicious/noExplicitAny: dynamic dispatch over user's Drizzle table
type AnyTable = any;
// biome-ignore lint/suspicious/noExplicitAny: generic Hono app — bindings/variables are the consumer's
type AnyHono = Hono<any, any, any>;

export type CrudVerb = "list" | "get" | "create" | "update" | "delete";

/** Per-verb permission guard for Hono flat CRUD mounts (ADR-0066 Amendment 1). */
export interface HonoCrudGuard<P extends string = string, A = unknown> {
  readonly policy: RoutePolicy<P, A>;
  readonly getActor: (c: Context) => A | undefined | Promise<A | undefined>;
  readonly permissions: Partial<Record<CrudVerb, P>>;
}

export interface CrudRoutesOptions extends WireOptions {
  /** Hono app instance. Bindings type is the consumer's — kept generic here. */
  app: AnyHono;
  /** REST resource path, e.g. "/subscribers". */
  path: string;
  /** User's Drizzle instance. */
  db: AnyDrizzle;
  /** Drizzle table const. Must expose an `id` column. WRITES always target this. */
  table: AnyTable;
  /**
   * Replica read view for a write-through entity (#214). When set, every READ —
   * list, get-by-id, and the row echoed back from create/update — comes from here
   * instead of `table`, so derived `origin.*` columns are actually present.
   *
   * Without it the Hono adapter silently returned rows missing every derived field
   * the generated type and Zod schema promise, and a filter or sort on such a field
   * — both of which the generated allowlists ALLOW — hit a column that does not
   * exist on the table, producing a 500. Fastify had this from the start; the Hono
   * adapter simply never got it, the same way it never got the `.all()`/`.get()`
   * fix (#286).
   */
  readView?: AnyTable;
  /**
   * The primary-key field the item routes address (`/<path>/:id`), as the table's column
   * property. Default `"id"`. The generated routes pass it when the key field has another
   * name (a natural key such as `code`, or `rank`).
   */
  idColumn?: string;
  /**
   * Every field of a composite primary key, as the table's column properties: they end a list's
   * sort, so a page never overlaps the next. Default `[idColumn]`.
   */
  keyColumns?: readonly string[];
  /** The list's CSV writer (the `report-export` generator): `?format=` answers the rows as a file. */
  export?: ReportExportSpec;
  /** Zod schema for create payloads (typically `<Entity>InsertSchema`). */
  insertSchema: ZodTypeAny;
  /** Zod schema for update payloads (typically `<Entity>UpdateSchema`). */
  updateSchema: ZodTypeAny;
  /**
   * Fields the API never writes (`@formExclude`, or a credential `view.password`). A key
   * named here is stripped from a create or update body before validation, so the value never
   * reaches the table; it is ignored, not rejected. The generated route passes them; the
   * schemas stay whole for the application's own writes.
   */
  writeDeniedColumns?: readonly string[];
  /**
   * Every key a create or update body may carry: the entity's declared fields (for a
   * single-table hierarchy, those of the base and every subtype). When set, a body with any
   * other key answers `400 { "error": "unknown_fields", "fields": [...] }` before validation
   * (`api.unknownFields: reject`, the default the generated routes emit). Absent, undeclared
   * keys are dropped silently (`drop`). A known key the client may not set is dropped either way.
   */
  knownFields?: readonly string[];
  /** Limit which verbs are mounted. Defaults to all five. */
  expose?: readonly CrudVerb[];
  /**
   * Restrict the update verb to ONE HTTP method. Absent (the default) mounts
   * the update handler on both PATCH and PUT, as the cross-port REST contract
   * requires.
   */
  updateMethod?: "patch" | "put";
  filterAllowlist?: FilterAllowlist;
  sortAllowlist?:   SortAllowlist;
  /** Dialect — required if filterAllowlist or sortAllowlist is set (for dialect-specific `like` lowering: SQLite lowers to GLOB to stay case-sensitive; ADR-0049). */
  dialect?: SqlDialect;
  /**
   * Wire-key -> Drizzle-table-property mapping (TPH colliding columns or `@jsonName` overrides, ADR-0077).
   */
  columnMap?: ColumnMap;
  /**
   * The list page size (`api.pagination` in `.metaobjects/config.json`): a list with no `limit`
   * returns `defaultLimit` rows, and a `limit` above `maxLimit` answers
   * `400 { "error": "limit_too_large", "maxLimit": N }`. Absent, a list with no `limit` returns 50 rows (`DEFAULT_PAGE_LIMIT`) and a `limit` above 1000 (`DEFAULT_MAX_PAGE_LIMIT`) is refused with `400 limit_too_large`.
   */
  pagination?: PageSize;
  /**
   * Per-verb permission guard (`api.guard: required`, ADR-0066 Amendment 1). When set, every
   * mounted verb resolves the actor via `getActor(c)` and asks `policy.allows(perm, actor)`
   * before touching the store — answering 401 `unauthenticated` with no actor or 403 `forbidden`
   * when refused.
   */
  // biome-ignore lint/suspicious/noExplicitAny: accepts any narrowed RoutePolicy<P, A> from generated routes
  guard?: HonoCrudGuard<any, any>;
  /** Full model name (`pkg::Entity`) when `timers.generate` is true; absent disables timing. */
  timerName?: string;
}

const ALL_VERBS: readonly CrudVerb[] = ["list", "get", "create", "update", "delete"];

/** The key column the item routes address (`idColumn`, default `id`). */
function pkOf(opts: { idColumn?: string }): string {
  return opts.idColumn ?? "id";
}

export function mountCrudRoutes(opts: CrudRoutesOptions): void {
  const verbs = new Set<CrudVerb>(opts.expose ?? ALL_VERBS);
  if (verbs.has("list"))   mountListRoute(opts);
  if (verbs.has("get"))    mountGetRoute(opts);
  if (verbs.has("create")) mountCreateRoute(opts);
  if (verbs.has("update")) mountUpdateRoute(opts);
  if (verbs.has("delete")) mountDeleteRoute(opts);
}

type VerbOptions = Omit<CrudRoutesOptions, "expose">;

// ---------------------------------------------------------------------------
// Hono-flavored query parse — analogue of the Fastify mounts' parseListQueryString(req.raw.url ...).
//
// Hono exposes the raw URL via c.req.url; we strip the prefix and feed the
// raw query string to qs so the bracketed filter notation (filter[a][eq]=...)
// is recognised. The plain c.req.query() helper drops bracket structure, so
// it can't replace this.
// ---------------------------------------------------------------------------

export function parseHonoFilterParams(c: Context): Record<string, unknown> {
  const url = c.req.url;
  const qIdx = url.indexOf("?");
  const queryString = qIdx >= 0 ? url.slice(qIdx + 1) : "";
  return parseListQueryString(queryString);
}

/** READ source: the replica view when the entity is write-through, else the table.
 *  Mirrors the Fastify adapter's `readSource()` — for a vanilla entity (no
 *  `readView`) this is `opts.table`, so behaviour is unchanged. */
function readSource(opts: VerbOptions): AnyTable {
  return opts.readView ?? opts.table;
}

/**
 * Wire mapper for rows READ through `readSource` — canonicalized against
 * exactly that source, since a view may shadow a table column with a
 * non-timestamp of the same name.
 */
function readWire(opts: VerbOptions): (row: unknown) => unknown {
  const ts = timestampWire(readSource(opts));
  const base = opts.columnMap === undefined ? ts : (row: unknown) => fromTableRow(ts(row), opts.columnMap);
  return withWire(base, opts);
}

/**
 * Wire mapper for a WRITE ECHO: `reReadThroughView` answers with the replica
 * view's row but falls back to the table row, so the echo is canonicalized
 * against the union of both sources.
 */
function echoWire(opts: VerbOptions): (row: unknown) => unknown {
  const ts = timestampWire(opts.table, opts.readView);
  const base = opts.columnMap === undefined ? ts : (row: unknown) => fromTableRow(ts(row), opts.columnMap);
  return withWire(base, opts);
}

/** All key columns for row-level lookups (`keyColumns`, else `[pkOf(opts)]`). */
function keyColsOf(opts: { idColumn?: string; keyColumns?: readonly string[] }): readonly string[] {
  return opts.keyColumns !== undefined && opts.keyColumns.length > 0 ? opts.keyColumns : [pkOf(opts)];
}

/** Predicate matching every key column in `cols` from `primary` (falling back to `fallback`). */
function rowKeyCond(
  source: AnyTable,
  cols: readonly string[],
  primary: Record<string, unknown>,
  fallback?: Record<string, unknown>,
) {
  const preds = [];
  for (const col of cols) {
    const val = primary[col] ?? fallback?.[col];
    if (val === undefined) return undefined;
    preds.push(eq(source[col], val));
  }
  return preds.length === 1 ? preds[0] : and(...preds);
}

/** Re-read a just-written row through the replica view so the response carries the
 *  derived columns. Writes always target the TABLE; only the echo changes. With no
 *  `readView`, returns the write row unchanged. */
async function reReadThroughView(
  opts: VerbOptions,
  writeRow: unknown,
): Promise<unknown> {
  if (opts.readView === undefined || writeRow == null) return writeRow;
  const cond = rowKeyCond(opts.readView, keyColsOf(opts), writeRow as Record<string, unknown>);
  if (cond === undefined) return writeRow;
  const rows = await opts.db
    .select()
    .from(opts.readView)
    .where(cond)
    .limit(1);
  return (rows as unknown[])[0] ?? writeRow;
}

function timedHonoHandler(
  timerName: string | undefined,
  op: string,
  fn: (c: Context) => Promise<Response>,
): (c: Context) => Promise<Response> {
  if (timerName === undefined) return fn;
  return (c) => timed(timerName, op, () => fn(c));
}

export function mountListRoute(opts: VerbOptions): void {
  const toWire = readWire(opts);
  const perm = opts.guard ? requireVerbPermission(opts.guard.permissions, "list") : undefined;
  opts.app.get(opts.path, guardRoute(timedHonoHandler(opts.timerName, "list", async (c) => {
    if (opts.guard && perm !== undefined) {
      const denied = await evaluateRouteGuard(opts.guard.policy, perm, await opts.guard.getActor(c));
      if (denied !== undefined) return c.json(denied.body, denied.status);
    }
    try {
      const src = readSource(opts);
      const page = await readListPage(opts.db, src, parseHonoFilterParams(c), {
        filterAllowlist: opts.filterAllowlist,
        sortAllowlist: opts.sortAllowlist,
        dialect: opts.dialect ?? "sqlite",
        identity: identityOf(src, opts.keyColumns ?? [pkOf(opts)]),
        pagination: opts.pagination,
        export: opts.export,
        ...(opts.columnMap === undefined ? {} : { columnMap: opts.columnMap }),
      });
      const rows = page.rows.map(toWire);
      if (opts.export !== undefined && page.format !== undefined) return exportResponse(c, opts.export, page.format, rows, page.total, opts.path, page.more);
      // biome-ignore lint/suspicious/noExplicitAny: Hono types a JSON body it can infer
      return c.json(listBody(page, rows) as any);
    } catch (err) {
      if (err instanceof FilterParseError) {
        // Map to the cross-port wire code, exactly as the Fastify mount does. Emitting
        // the INTERNAL dotted code here made the two flavors answer differently for the
        // same metadata (`filter.unknown_field` vs `invalid_filter_field`), contradicting
        // this package's own "byte-identical on the wire" contract.
        return c.json({ error: contractErrorCode(err.code), ...(err.details ?? {}) }, 400);
      }
      if (err instanceof ReportExportError) return c.json(err.body, 400);
      throw err;
    }
  })));
}

export function mountGetRoute(opts: VerbOptions): void {
  assertSingleKeyItemRoute(opts.path, opts.keyColumns);
  const toWire = readWire(opts);
  const perm = opts.guard ? requireVerbPermission(opts.guard.permissions, "get") : undefined;
  opts.app.get(`${opts.path}/:id`, guardRoute(timedHonoHandler(opts.timerName, "get", async (c) => {
    if (opts.guard && perm !== undefined) {
      const denied = await evaluateRouteGuard(opts.guard.policy, perm, await opts.guard.getActor(c));
      if (denied !== undefined) return c.json(denied.body, denied.status);
    }
    const id = c.req.param("id") ?? "";
    // Compare against the PK's real type — a numeric-LOOKING id on a TEXT pk
    // must stay a string ('0123' ≠ '123'), or affinity matches the WRONG row.
    const getSrc = readSource(opts);
    const idValue = coerceIdForColumn(getSrc[pkOf(opts)], id);
    if (idValue === undefined) return c.json({ error: "invalid_id" }, 400);
    const row = await firstRow(opts.db, getSrc, eq(getSrc[pkOf(opts)], idValue));
    return row ? c.json(toWire(row)) : c.json({ error: "not_found" }, 404);
  })));
}

export function mountCreateRoute(opts: VerbOptions): void {
  const toWire = echoWire(opts);
  const perm = opts.guard ? requireVerbPermission(opts.guard.permissions, "create") : undefined;
  opts.app.post(opts.path, guardRoute(timedHonoHandler(opts.timerName, "create", async (c) => {
    if (opts.guard && perm !== undefined) {
      const denied = await evaluateRouteGuard(opts.guard.policy, perm, await opts.guard.getActor(c));
      if (denied !== undefined) return c.json(denied.body, denied.status);
    }
    const read = await readJsonBody(c);
    if (!read.ok) return read.response;
    const unknown = unknownBodyKeys(read.body, opts.knownFields);
    if (unknown.length > 0) return c.json({ error: ERROR_CODE_UNKNOWN_FIELDS, fields: unknown }, 400);
    const parsed = opts.insertSchema.safeParse(stripDeniedColumns(read.body, opts.writeDeniedColumns));
    if (!parsed.success) {
      return c.json(validationErrorBody(parsed.error.issues), 400);
    }
    const values = toTableRow(parsed.data as Record<string, unknown>, opts.columnMap);
    // Same redaction contract as the Fastify mount: a constraint the DB enforces must not
    // come back as a 500 carrying the SQL and its bound parameters. Both mounts are
    // required to emit byte-identical responses (docs/features/api-contract.md).
    let row: unknown;
    try {
      if (supportsReturning(opts.dialect)) {
        row = ((await opts.db.insert(opts.table).values(values).returning()) as unknown[])[0];
      } else {
        // MySQL has no RETURNING — the Fastify mount's rule; see drizzle-fastify/index.ts.
        const [inserted] = (await opts.db.insert(opts.table).values(values).$returningId()) as
          Array<Record<string, unknown> | undefined>;
        const cond = rowKeyCond(opts.table, keyColsOf(opts), values, inserted);
        row = cond === undefined ? undefined : await firstRow(opts.db, opts.table, cond);
      }
    } catch (err) {
      const f = classifyConstraintError(err);
      if (f === undefined) { logAndRedact(err); throw new RedactedDatabaseError(); }
      return c.json(f.body, f.status as 400 | 409);
    }
    // Echo the row through the replica view so derived columns are present (#214).
    return c.json(toWire(await reReadThroughView(opts, row)), 201);
  })));
}

export function mountUpdateRoute(opts: VerbOptions): void {
  assertSingleKeyItemRoute(opts.path, opts.keyColumns);
  const toWire = echoWire(opts);
  const perm = opts.guard ? requireVerbPermission(opts.guard.permissions, "update") : undefined;
  const handler = guardRoute(timedHonoHandler(opts.timerName, "update", async (c: Context) => {
    if (opts.guard && perm !== undefined) {
      const denied = await evaluateRouteGuard(opts.guard.policy, perm, await opts.guard.getActor(c));
      if (denied !== undefined) return c.json(denied.body, denied.status);
    }
    const id = c.req.param("id") ?? "";
    const read = await readJsonBody(c);
    if (!read.ok) return read.response;
    const unknown = unknownBodyKeys(read.body, opts.knownFields);
    if (unknown.length > 0) return c.json({ error: ERROR_CODE_UNKNOWN_FIELDS, fields: unknown }, 400);
    const parsed = opts.updateSchema.safeParse(stripDeniedColumns(read.body, opts.writeDeniedColumns));
    if (!parsed.success) {
      return c.json(validationErrorBody(parsed.error.issues), 400);
    }
    // An empty patch is a no-op update, answered as a read — the Fastify mount's
    // rule; its block in drizzle-fastify/index.ts carries the full rationale.
    if (Object.keys(parsed.data as Record<string, unknown>).length === 0) {
      const src = readSource(opts);
      const noopId = coerceIdForColumn(src[pkOf(opts)], id);
      if (noopId === undefined) return c.json({ error: "invalid_id" }, 400);
      const row = await firstRow(opts.db, src, eq(src[pkOf(opts)], noopId));
      return row ? c.json(toWire(row)) : c.json({ error: "not_found" }, 404);
    }
    // Compare against the PK's real type (see mountGetRoute) — a numeric-
    // LOOKING id on a TEXT pk would otherwise UPDATE the wrong row.
    const idValue = coerceIdForColumn(opts.table[pkOf(opts)], id);
    if (idValue === undefined) return c.json({ error: "invalid_id" }, 400);
    const tableData = toTableRow(parsed.data as Record<string, unknown>, opts.columnMap);
    let row: unknown;
    try {
      if (supportsReturning(opts.dialect)) {
        row = ((await opts.db.update(opts.table).set(tableData).where(eq(opts.table[pkOf(opts)], idValue)).returning()) as unknown[])[0];
      } else {
        await opts.db.update(opts.table).set(tableData).where(eq(opts.table[pkOf(opts)], idValue));
        row = await firstRow(opts.db, opts.table, eq(opts.table[pkOf(opts)], idValue));
      }
    } catch (err) {
      const f = classifyConstraintError(err);
      if (f === undefined) { logAndRedact(err); throw new RedactedDatabaseError(); }
      return c.json(f.body, f.status as 400 | 409);
    }
    return row ? c.json(toWire(await reReadThroughView(opts, row))) : c.json({ error: "not_found" }, 404);
  }));
  const path = `${opts.path}/:id`;
  // Cross-port REST contract (FR-008): the update verb is reachable via BOTH PATCH
  // and PUT, each routed to the same handler — as the drizzle-fastify flavor and
  // every other port's controller do. `updateMethod` stays an explicit single-verb
  // override for a consumer that wants to restrict the surface.
  if (opts.updateMethod === "put") {
    opts.app.put(path, handler);
  } else if (opts.updateMethod === "patch") {
    opts.app.patch(path, handler);
  } else {
    opts.app.patch(path, handler);
    opts.app.put(path, handler);
  }
}

export function mountDeleteRoute(opts: VerbOptions): void {
  assertSingleKeyItemRoute(opts.path, opts.keyColumns);
  const perm = opts.guard ? requireVerbPermission(opts.guard.permissions, "delete") : undefined;
  opts.app.delete(`${opts.path}/:id`, guardRoute(timedHonoHandler(opts.timerName, "delete", async (c) => {
    if (opts.guard && perm !== undefined) {
      const denied = await evaluateRouteGuard(opts.guard.policy, perm, await opts.guard.getActor(c));
      if (denied !== undefined) return c.json(denied.body, denied.status);
    }
    const id = c.req.param("id") ?? "";
    // Compare against the PK's real type (see mountGetRoute) — a numeric-
    // LOOKING id on a TEXT pk would otherwise DELETE the wrong row (data loss).
    const idValue = coerceIdForColumn(opts.table[pkOf(opts)], id);
    if (idValue === undefined) return c.json({ error: "invalid_id" }, 400);
    // A child row still referencing this one makes DELETE a 409, not a 500.
    let result: unknown;
    try {
      result = await opts.db.delete(opts.table).where(eq(opts.table[pkOf(opts)], idValue));
    } catch (err) {
      const f = classifyConstraintError(err);
      if (f === undefined) { logAndRedact(err); throw new RedactedDatabaseError(); }
      return c.json(f.body, f.status as 400 | 409);
    }
    const affected = extractRowCount(result);
    if (affected > 0) {
      // 204 No Content — body must be empty.
      return c.body(null, 204);
    }
    return c.json({ error: "not_found" }, 404);
  })));
}

export { mountReadOnlyCrudRoutes, type HonoReadOnlyGuard, type MountReadOnlyOptions } from "./mount-read-only.js";
export { EXPORT_FORMATS, type ExportFormat, type ReportExportSpec } from "../drizzle-fastify/report-export.js";

// ---------------------------------------------------------------------------
// Metadata endpoint
// ---------------------------------------------------------------------------

import type { MetaData } from "@metaobjectsdev/metadata";
import {
  META_ROUTE_PATH, META_CONTENT_TYPE, metaJson,
  META_DOCS_ROUTE_PATH, metaDocsJson, metaDocsEtag, metaDocsHeaders, etagMatches, type MetaDocsOptions,
} from "../meta-endpoint.js";
import {
  TIMERS_ROUTE_PATH, createTimersGuard, evaluateTimersRequest,
  type TimersKeyOptions, type TimersQueryOptions,
} from "../timers-endpoint.js";
import { TIMERS_PAGE_ROUTE_PATH, timersPageResponse } from "../timers-page.js";
import { rawQueryOf } from "../drizzle-fastify/list-query.js";

export interface HonoMetaRouteOptions {
  app: AnyHono;
  root: MetaData;
  prefix?: string;
}

/**
 * Mount `GET {prefix}/_meta` on Hono. Same contract and same opt-in caveat as
 * the Fastify twin; guard the mount path with middleware before calling this:
 *
 *     app.use(`/api${META_ROUTE_PATH}`, requireAuth);
 *     mountMetaRouteHono({ app, root, prefix: "/api" });
 */
export function mountMetaRouteHono(opts: HonoMetaRouteOptions): void {
  const path = `${opts.prefix ?? ""}${META_ROUTE_PATH}`;
  opts.app.get(path, guardRoute((c) =>
    c.body(metaJson(opts.root), 200, { "content-type": META_CONTENT_TYPE }),
  ));
}

export interface HonoMetaDocsRouteOptions extends MetaDocsOptions {
  app: AnyHono;
  root: MetaData;
  prefix?: string;
  /** Sent as `Access-Control-Allow-Origin`; see the Fastify twin. Omit for same-origin only. */
  allowOrigin?: string;
}

/**
 * Mount `GET {prefix}/_meta/docs` on Hono: the loaded model's docs view, which the model
 * explorer app reads and follows. Same contract, caching, ETag and opt-in caveat as the
 * Fastify twin; guard the path with middleware before calling this:
 *
 *     app.use(`/api${META_DOCS_ROUTE_PATH}`, requireAuth);
 *     mountMetaDocsRouteHono({ app, root, prefix: "/api" });
 */
export function mountMetaDocsRouteHono(opts: HonoMetaDocsRouteOptions): void {
  const path = `${opts.prefix ?? ""}${META_DOCS_ROUTE_PATH}`;
  let cached: { body: string; etag: string } | undefined;
  opts.app.get(path, guardRoute((c) => {
    if (cached === undefined) {
      const body = metaDocsJson(opts.root, opts);
      cached = { body, etag: metaDocsEtag(body) };
    }
    const headers = metaDocsHeaders(cached.etag, opts.allowOrigin);
    if (etagMatches(c.req.header("if-none-match"), cached.etag)) return c.body(null, 304, headers);
    return c.body(cached.body, 200, headers);
  }));
}

export interface HonoTimersRouteOptions extends TimersKeyOptions, TimersQueryOptions {
  app: AnyHono;
  /** Mounted under this prefix; defaults to "" (the bare `/timers`). */
  prefix?: string;
}

/**
 * Mount `GET {prefix}/timers` on Hono for the `timers` library (`metaobjects::timers`).
 *
 * When the secret named by `keyEnv` is unset or empty, nothing is registered so the address does
 * not exist. When set, callers present `Authorization: Bearer <key>`; a missing or wrong key is
 * compared in constant time and answered through `c.notFound()`, byte-for-byte identical to any
 * unknown address. Answers compact text by default, or JSON when `Accept` requests it.
 */
export function mountTimersRouteHono(opts: HonoTimersRouteOptions): void {
  const guard = createTimersGuard(opts);
  if (!guard.enabled) return;
  opts.app.get(`${opts.prefix ?? ""}${TIMERS_ROUTE_PATH}`, guardRoute(async (c) => {
    const out = await evaluateTimersRequest(guard, c.req.header("authorization"), rawQueryOf(c.req.url), c.req.header("accept"), opts);
    if (out.kind === "not_found") return c.notFound();
    if (out.kind === "bad_request") return c.json(out.body, 400, { "cache-control": "no-store" });
    return c.body(out.body, 200, { "content-type": out.contentType, "cache-control": "no-store" });
  }));
}

export interface HonoTimersPageRouteOptions extends TimersKeyOptions {
  app: AnyHono;
  /** Mounted under this prefix; defaults to "" (the bare `/timers/page`). */
  prefix?: string;
}

/**
 * Mount `GET {prefix}/timers/page` on Hono beside `GET {prefix}/timers`.
 *
 * Off unless called, and unregistered when the secret named by `keyEnv` is unset or empty. The HTML
 * document carries no entity names, numbers, or application title; the user enters the key in the page,
 * which keeps it in memory only and calls `GET {prefix}/timers` with `Authorization: Bearer <key>`.
 */
export function mountTimersPageRouteHono(opts: HonoTimersPageRouteOptions): void {
  const guard = createTimersGuard(opts);
  if (!guard.enabled) return;
  opts.app.get(`${opts.prefix ?? ""}${TIMERS_PAGE_ROUTE_PATH}`, guardRoute(async (c) => {
    const page = await timersPageResponse();
    return c.body(page.body, 200, page.headers);
  }));
}
