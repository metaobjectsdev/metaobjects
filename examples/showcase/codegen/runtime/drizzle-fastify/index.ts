// REFERENCE HELPER, not core (ADR-0034 Amendment 3, 2026-09-24 ruling). Only generated
// route files call this; eject the route generator and you own that call, and can mount
// routes by hand instead. The wire contract it answers with is what MetaObjects gates
// (api-contract-conformance), not this adapter.
//
// Drizzle-direct Fastify adapter — replaces the ObjectManager-flavored
// mountCrudRoutes for consumers that already use Drizzle directly.
//
// Why: most TS apps stay on Drizzle for SQL queries. Routing CRUD through
// ObjectManager + a Drizzle driver was indirection for no real win — generated
// routes can just call Drizzle directly and stay self-evident as Drizzle code.
//
// What this gives you: one helper, same surface as before, but the runtime
// dependency is Drizzle + Zod, not ObjectManager.
//
//   GET    {path}      list with ?limit / ?offset
//   GET    {path}/:id  findById, 404 if missing
//   POST   {path}      create, 400 on Zod validation error
//   PATCH  {path}/:id  update, 400 on validation, 404 if missing
//   DELETE {path}/:id  delete, 204 on success, 404 if missing

import type { FastifyInstance, FastifyRequest, RouteShorthandOptions } from "fastify";
import { classifyConstraintError, RedactedDatabaseError, logAndRedact } from "../constraint-errors.js";
import type { ZodTypeAny } from "zod";
import { eq, and } from "drizzle-orm";
import { toJson } from "@metaobjectsdev/metadata/json-names";
import { parseListQueryString, rawQueryOf } from "./list-query.js";
import { identityOf, listBody, readListPage } from "../list-read.js";
import { ReportExportError, type ReportExportSpec } from "./report-export.js";
import { sendExport } from "./send-export.js";
import type { FilterAllowlist, SortAllowlist } from "./filter-allowlist.js";
export type { FilterAllowlist, SortAllowlist } from "./filter-allowlist.js";
import { FilterParseError, type PageSize } from "./filter-parser.js";
import { assertSingleKeyItemRoute, contractErrorCode, coerceIdForColumn, firstRow, extractRowCount } from "./util.js";
import { timestampWire } from "../timestamp-wire.js";
import { ERROR_CODE_UNKNOWN_FIELDS, readWriteBody, withWire, type WireOptions } from "../wire-format.js";
import { supportsReturning, type SqlDialect } from "../sql-dialect.js";
import { withContractErrorHandler } from "./route-error-handler.js";
import { timed } from "../timers.js";
import { validationErrorBody } from "../route-errors.js";
import { evaluateRouteGuard, requireVerbPermission, type RoutePolicy } from "../route-guard-policy.js";
export type { RoutePolicy } from "../route-guard-policy.js";
import { fromTableRow, toTableRow, type ColumnMap } from "../column-map.js";
export type { ColumnMap, SubtypeColumnMap, PolymorphicColumnMap } from "../column-map.js";
export { isTruthyFlag, contractErrorCode, parseId, coerceIdForColumn } from "./util.js";
export { pageLimit, ERROR_CODE_LIMIT_TOO_LARGE, type PageSize } from "./list-params.js";
export {
  parseListQuery, parseListQueryString, rawQueryOf, FilterParseError,
  type FilterNode, type ListQuery, type ParseListQueryOpts,
} from "./filter-parser.js";
export { ERROR_CODE_UNKNOWN_FIELDS, unknownBodyKeys } from "../wire-format.js";
export { timestampWire, canonicalTimestamp } from "../timestamp-wire.js";
export { decimalWire, withDecimals, decimalToNative, canonicalDecimal, parseDecimalInput, parseDecimalOperand } from "../decimal-wire.js";
export { withWire, nullMembersWire } from "../wire-format.js";
export type { WireOptions, ValueObjectShape, NullMembersMode } from "../wire-format.js";

// ---------------------------------------------------------------------------
// Loose types — we don't bind to a specific Drizzle backend so the helper
// works across libsql / better-sqlite3 / pg / etc.
// ---------------------------------------------------------------------------

// biome-ignore lint/suspicious/noExplicitAny: dynamic dispatch over user's Drizzle instance
type AnyDrizzle = any;
// biome-ignore lint/suspicious/noExplicitAny: dynamic dispatch over user's Drizzle table
type AnyTable = any;

export type CrudVerb = "list" | "get" | "create" | "update" | "delete";

/** Per-verb permission guard for Fastify flat CRUD mounts (ADR-0066 Amendment 1). */
export interface FastifyCrudGuard<P extends string = string, A = unknown> {
  readonly policy: RoutePolicy<P, A>;
  readonly getActor: (request: FastifyRequest) => A | undefined | Promise<A | undefined>;
  readonly permissions: Partial<Record<CrudVerb, P>>;
}

export interface CrudRoutesOptions extends WireOptions {
  fastify: FastifyInstance;
  /** REST resource path, e.g. "/subscribers". */
  path: string;
  /** User's Drizzle instance. */
  db: AnyDrizzle;
  /** Drizzle table const, carrying the key column (`idColumn`, default `id`). */
  table: AnyTable;
  /**
   * #214 write-through entity — the Drizzle VIEW const to READ through (a
   * `@role:replica @kind:view` replica carrying derived `origin.passthrough`
   * columns the base table excludes, per #213). When set, list/get and the
   * post-write re-read on create/update SELECT from this view (read-your-writes
   * returns the derived fields), while every WRITE still targets `table`. The
   * view must expose the same key column. Absent → ordinary single-table CRUD.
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
   * Fastify route-level hooks applied to every mounted verb (preHandler,
   * onRequest, schema validation, etc.). Most common use is auth:
   *   routeOptions: { preHandler: requireAuthHook }
   */
  routeOptions?: RouteShorthandOptions;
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
   * FR-017 TPH — scope this route set to a single subtype of a single-table-
   * inheritance base. When set:
   *   - list/get filter to `eq(table[column], value)`;
   *   - a get/update/delete targeting a row of another subtype 404s;
   *   - create injects `{ [column]: value }` AFTER body validation (the body
   *     omits the discriminator — the URL already names the subtype);
   *   - update strips `column` from the patch (a row's subtype is immutable).
   * Absent → ordinary single-table CRUD, behaviour unchanged.
   */
  discriminator?: { column: string; value: string };
  /**
   * Logical-field -> Drizzle-table-property mapping for TPH hierarchies where sibling subtypes
   * map the same logical field to different physical columns.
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
   * mounted verb resolves the actor via `getActor(request)` and asks `policy.allows(perm, actor)`
   * before touching the store — answering 401 `unauthenticated` with no actor or 403 `forbidden`
   * when refused.
   */
  // biome-ignore lint/suspicious/noExplicitAny: accepts any narrowed RoutePolicy<P, A> from generated routes
  guard?: FastifyCrudGuard<any, any>;
  /** Full model name (`pkg::Entity`) when `timers.generate` is true; absent disables timing. */
  timerName?: string;
}

const ALL_VERBS: readonly CrudVerb[] = ["list", "get", "create", "update", "delete"];

/** The key column the item routes address (`idColumn`, default `id`). */
function pkOf(opts: { idColumn?: string }): string {
  return opts.idColumn ?? "id";
}

/** The TPH discriminator predicate for this route set, or undefined when the
 *  routes are not subtype-scoped. */
function discriminatorCond(opts: VerbOptions) {
  const d = opts.discriminator;
  return d ? eq(opts.table[d.column], d.value) : undefined;
}

/** #214 — the source READS select from: the replica view when this is a
 *  write-through entity, else the base table. Writes always target `opts.table`.
 *  For a vanilla/TPH entity (no `readView`) this is `opts.table`, so behaviour is
 *  byte-identical. */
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

/** #214 — after a write to the base table, re-read the row THROUGH the replica
 *  view by full PK so the response carries derived (origin.passthrough) columns. When
 *  there is no `readView`, return the write row unchanged (current behaviour). */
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
  // Fall back to the write row if the view somehow has no matching row (should
  // not happen for a just-written PK, but never 500 on a successful write).
  return (rows as unknown[])[0] ?? writeRow;
}

export function mountCrudRoutes(opts: CrudRoutesOptions): void {
  const verbs = new Set<CrudVerb>(opts.expose ?? ALL_VERBS);
  if (verbs.has("list")) mountListRoute(opts);
  if (verbs.has("get")) mountGetRoute(opts);
  if (verbs.has("create")) mountCreateRoute(opts);
  if (verbs.has("update")) mountUpdateRoute(opts);
  if (verbs.has("delete")) mountDeleteRoute(opts);
}

type VerbOptions = Omit<CrudRoutesOptions, "expose">;

/** The adopter's route options plus the route-scoped contract error handler (an
 *  unexpected error answers `500 { error: "internal" }`, a malformed JSON body
 *  `400 { error: "invalid_json" }`) — see route-error-handler.ts. */
function routeOpts(opts: VerbOptions): RouteShorthandOptions {
  return withContractErrorHandler(opts.routeOptions);
}

function timedHandler<Req, Reply, Res>(
  timerName: string | undefined,
  op: string,
  fn: (req: Req, reply: Reply) => Promise<Res>,
): (req: Req, reply: Reply) => Promise<Res> {
  if (timerName === undefined) return fn;
  return (req, reply) => timed(timerName, op, () => fn(req, reply));
}

export function mountListRoute(opts: VerbOptions): void {
  const toWire = readWire(opts);
  const perm = opts.guard ? requireVerbPermission(opts.guard.permissions, "list") : undefined;
  opts.fastify.get(opts.path, routeOpts(opts), timedHandler(opts.timerName, "list", async (req, reply) => {
    if (opts.guard && perm !== undefined) {
      const denied = await evaluateRouteGuard(opts.guard.policy, perm, await opts.guard.getActor(req));
      if (denied !== undefined) return reply.code(denied.status).send(denied.body);
    }
    try {
      // #214 — a write-through entity reads through its replica view.
      const src = readSource(opts);
      const page = await readListPage(opts.db, src, parseListQueryString(rawQueryOf(req.raw.url)), {
        filterAllowlist: opts.filterAllowlist,
        sortAllowlist: opts.sortAllowlist,
        dialect: opts.dialect ?? "sqlite",
        identity: identityOf(src, opts.keyColumns ?? [pkOf(opts)]),
        pagination: opts.pagination,
        // FR-017 TPH: a subtype-scoped list answers its own rows only.
        scope: discriminatorCond(opts),
        export: opts.export,
        jsonNames: opts.jsonNames,
        ...(opts.columnMap === undefined ? {} : { columnMap: opts.columnMap }),
      });
      const rows = page.rows.map(toWire);
      if (opts.export !== undefined && page.format !== undefined) return sendExport(reply, opts.export, page.format, rows, page.total, opts.path, page.more, opts.jsonNames);
      return listBody(page, rows.map((row) => toJson(opts.jsonNames, row)));
    } catch (err) {
      if (err instanceof FilterParseError) {
        return reply.code(400).send({ error: contractErrorCode(err.code), ...(err.details ?? {}) });
      }
      if (err instanceof ReportExportError) return reply.code(err.status).send(err.body);
      throw err;
    }
  }));
}

export function mountGetRoute(opts: VerbOptions): void {
  assertSingleKeyItemRoute(opts.path, opts.keyColumns);
  const toWire = readWire(opts);
  const perm = opts.guard ? requireVerbPermission(opts.guard.permissions, "get") : undefined;
  opts.fastify.get(`${opts.path}/:id`, routeOpts(opts), timedHandler(opts.timerName, "get", async (req, reply) => {
    if (opts.guard && perm !== undefined) {
      const denied = await evaluateRouteGuard(opts.guard.policy, perm, await opts.guard.getActor(req));
      if (denied !== undefined) return reply.code(denied.status).send(denied.body);
    }
    const { id } = req.params as { id: string };
    const discCond = discriminatorCond(opts);
    // #214 — a write-through entity reads through its replica view.
    const src = readSource(opts);
    // Compare against the PK's real type — a numeric-LOOKING id on a TEXT pk
    // must stay a string ('0123' ≠ '123'), or affinity matches the WRONG row.
    const idValue = coerceIdForColumn(src[pkOf(opts)], id);
    if (idValue === undefined) {
      return reply.code(400).send({ error: "invalid_id" });
    }
    const idCond = eq(src[pkOf(opts)], idValue);
    const row = await firstRow(opts.db, src, discCond ? and(idCond, discCond) : idCond);
    return row ? toJson(opts.jsonNames, toWire(row)) : reply.code(404).send({ error: "not_found" });
  }));
}

export function mountCreateRoute(opts: VerbOptions): void {
  const toWire = echoWire(opts);
  const perm = opts.guard ? requireVerbPermission(opts.guard.permissions, "create") : undefined;
  opts.fastify.post(opts.path, routeOpts(opts), timedHandler(opts.timerName, "create", async (req, reply) => {
    if (opts.guard && perm !== undefined) {
      const denied = await evaluateRouteGuard(opts.guard.policy, perm, await opts.guard.getActor(req));
      if (denied !== undefined) return reply.code(denied.status).send(denied.body);
    }
    const { unknown, body } = readWriteBody(req.body, opts);
    if (unknown.length > 0) return reply.code(400).send({ error: ERROR_CODE_UNKNOWN_FIELDS, fields: unknown });
    const parsed = opts.insertSchema.safeParse(body);
    if (!parsed.success) {
      return reply.code(400).send(validationErrorBody(parsed.error.issues, opts.jsonNames));
    }
    // FR-017 TPH: the body omits the discriminator (the URL names the subtype);
    // inject it server-side so the row lands tagged with the right subtype.
    const values = toTableRow(
      (opts.discriminator
        ? { ...(parsed.data as Record<string, unknown>), [opts.discriminator.column]: opts.discriminator.value }
        : parsed.data) as Record<string, unknown>,
      opts.columnMap,
    );
    // A constraint the DB enforces (a foreign key from identity.reference, a unique
    // index) must not surface as a 500 echoing the SQL and its bound parameters.
    let row: unknown;
    try {
      if (supportsReturning(opts.dialect)) {
        row = ((await opts.db.insert(opts.table).values(values).returning()) as unknown[])[0];
      } else {
        // MySQL has no RETURNING: take every key column from the body (assigned key) or from
        // `$returningId()` (AUTO_INCREMENT / `$defaultFn`), then read the row back.
        const [inserted] = (await opts.db.insert(opts.table).values(values).$returningId()) as
          Array<Record<string, unknown> | undefined>;
        const cond = rowKeyCond(opts.table, keyColsOf(opts), values as Record<string, unknown>, inserted);
        row = cond === undefined ? undefined : await firstRow(opts.db, opts.table, cond);
      }
    } catch (e) {
      const f = classifyConstraintError(e);
      if (f === undefined) { logAndRedact(e); throw new RedactedDatabaseError(); }
      return reply.code(f.status).send(f.body);
    }
    // #214 — read-your-writes: re-read through the replica view so the response
    // carries derived (origin.passthrough) columns the base table excludes.
    return reply.code(201).send(toJson(opts.jsonNames, toWire(await reReadThroughView(opts, row))));
  }));
}

export function mountUpdateRoute(opts: VerbOptions): void {
  assertSingleKeyItemRoute(opts.path, opts.keyColumns);
  const toWire = echoWire(opts);
  const perm = opts.guard ? requireVerbPermission(opts.guard.permissions, "update") : undefined;
  const handler = async (
    req: FastifyRequest,
    reply: { code: (n: number) => { send: (b: unknown) => unknown } },
  ) => {
    if (opts.guard && perm !== undefined) {
      const denied = await evaluateRouteGuard(opts.guard.policy, perm, await opts.guard.getActor(req));
      if (denied !== undefined) return reply.code(denied.status).send(denied.body);
    }
    const { id } = req.params as { id: string };
    const { unknown, body } = readWriteBody(req.body, opts);
    if (unknown.length > 0) return reply.code(400).send({ error: ERROR_CODE_UNKNOWN_FIELDS, fields: unknown });
    const parsed = opts.updateSchema.safeParse(body);
    if (!parsed.success) {
      return reply.code(400).send(validationErrorBody(parsed.error.issues, opts.jsonNames));
    }
    const discCond = discriminatorCond(opts);
    // FR-017 TPH: a row's subtype is immutable — strip the discriminator from
    // the patch so a client can't flip a Bridge into a Coupon.
    let data = parsed.data as Record<string, unknown>;
    if (opts.discriminator) {
      const { [opts.discriminator.column]: _omit, ...rest } = data;
      data = rest;
    }
    // A patch that strips to NOTHING is a no-op update, not a failure, and it
    // must never reach the driver. Drizzle's `.set({})` throws `No values to
    // set`; that throw IS caught below, and `classifyConstraintError` rightly
    // declines it — an empty update is a programming error, not a constraint
    // violation — so it took the redact path and answered 500 `database error`.
    // The strip above is precisely what produces the empty object, so a body
    // naming only the discriminator (the one key a client is most likely to
    // send at a TPH subtype route) was a guaranteed 500. Answer as a READ does,
    // including the 404: a no-op patch must not become a hole through which one
    // subtype's route reports another subtype's row.
    if (Object.keys(data).length === 0) {
      const src = readSource(opts);
      const noopId = coerceIdForColumn(src[pkOf(opts)], id);
      if (noopId === undefined) {
        return reply.code(400).send({ error: "invalid_id" });
      }
      const noopCond = eq(src[pkOf(opts)], noopId);
      const row = await firstRow(opts.db, src, discCond ? and(noopCond, discCond) : noopCond);
      return row ? toJson(opts.jsonNames, toWire(row)) : reply.code(404).send({ error: "not_found" });
    }
    // Compare against the PK's real type (see mountGetRoute) — a numeric-
    // LOOKING id on a TEXT pk would otherwise UPDATE the wrong row.
    const idValue = coerceIdForColumn(opts.table[pkOf(opts)], id);
    if (idValue === undefined) {
      return reply.code(400).send({ error: "invalid_id" });
    }
    const idCond = eq(opts.table[pkOf(opts)], idValue);
    const cond = discCond ? and(idCond, discCond) : idCond;
    const tableData = toTableRow(data, opts.columnMap);
    let row: unknown;
    try {
      if (supportsReturning(opts.dialect)) {
        row = ((await opts.db.update(opts.table).set(tableData).where(cond).returning()) as unknown[])[0];
      } else {
        // MySQL has no RETURNING: update, then read the row back (absent → 404).
        await opts.db.update(opts.table).set(tableData).where(cond);
        row = await firstRow(opts.db, opts.table, cond);
      }
    } catch (e) {
      const f = classifyConstraintError(e);
      if (f === undefined) { logAndRedact(e); throw new RedactedDatabaseError(); }
      return reply.code(f.status).send(f.body);
    }
    if (row == null) return reply.code(404).send({ error: "not_found" });
    // #214 — re-read through the replica view so the response carries derived columns.
    return toJson(opts.jsonNames, toWire(await reReadThroughView(opts, row)));
  };
  const path = `${opts.path}/:id`;
  const ro = routeOpts(opts);
  // Cross-port REST contract (FR-008): the update verb is reachable via BOTH
  // PATCH and PUT, each routed to the same handler (the Java/Kotlin/C#/Python
  // controllers map both methods to the update path). Mount both by default so
  // the generated TS routes match. `updateMethod` remains an explicit
  // single-verb override for a consumer that wants to restrict the surface.
  // biome-ignore lint/suspicious/noExplicitAny: handler signature is generic
  const h = timedHandler(opts.timerName, "update", handler) as any;
  if (opts.updateMethod === "put") {
    opts.fastify.put(path, ro, h);
  } else if (opts.updateMethod === "patch") {
    opts.fastify.patch(path, ro, h);
  } else {
    opts.fastify.patch(path, ro, h);
    opts.fastify.put(path, ro, h);
  }
}

export function mountDeleteRoute(opts: VerbOptions): void {
  assertSingleKeyItemRoute(opts.path, opts.keyColumns);
  const perm = opts.guard ? requireVerbPermission(opts.guard.permissions, "delete") : undefined;
  opts.fastify.delete(`${opts.path}/:id`, routeOpts(opts), timedHandler(opts.timerName, "delete", async (req, reply) => {
    if (opts.guard && perm !== undefined) {
      const denied = await evaluateRouteGuard(opts.guard.policy, perm, await opts.guard.getActor(req));
      if (denied !== undefined) return reply.code(denied.status).send(denied.body);
    }
    const { id } = req.params as { id: string };
    const discCond = discriminatorCond(opts);
    // Compare against the PK's real type (see mountGetRoute) — a numeric-
    // LOOKING id on a TEXT pk would otherwise DELETE the wrong row (data loss).
    const idValue = coerceIdForColumn(opts.table[pkOf(opts)], id);
    if (idValue === undefined) {
      return reply.code(400).send({ error: "invalid_id" });
    }
    const idCond = eq(opts.table[pkOf(opts)], idValue);
    // A child row still referencing this one makes DELETE a 409, not a 500.
    let result: unknown;
    try {
      result = await opts.db
        .delete(opts.table)
        .where(discCond ? and(idCond, discCond) : idCond);
    } catch (e) {
      const f = classifyConstraintError(e);
      if (f === undefined) { logAndRedact(e); throw new RedactedDatabaseError(); }
      return reply.code(f.status).send(f.body);
    }
    // Both libsql and pg drivers expose a rows-affected counter, in different
    // shapes. Treat anything > 0 as "found and deleted."
    const affected = extractRowCount(result);
    return affected > 0
      ? reply.code(204).send()
      : reply.code(404).send({ error: "not_found" });
  }));
}

export { mountReadOnlyCrudRoutes, type FastifyReadOnlyGuard, type MountReadOnlyOptions } from "./mount-read-only.js";
export { EXPORT_FORMATS, type ExportFormat, type ReportExportSpec } from "./report-export.js";
export { mountM2mRoute, type FastifyM2mGuard, type M2mRouteOptions } from "./mount-m2m.js";
