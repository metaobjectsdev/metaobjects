// The mechanics a generated service shell calls (ADR-0067 layer 4, `meta gen` generator `service`).
//
// A generated operation file decides WHAT runs: which schema validates the input, which fields a
// body may name, which row it loads and writes. This module is HOW, store by store: one transaction
// (or a savepoint inside the caller's), the row lock, the dialect's read-back after a write, the
// list query, and the conversion of a refusal or a constraint failure into a result the transport
// maps to the wire. It imports drizzle-orm and nothing from a web framework, so a job, a queue
// consumer or a test calls a service exactly as a route does.
//
// The semantics are the ones `mountCrudRoutes` (../drizzle-fastify) has always answered with, so a
// service behind the thin transport passes the same shared API tests the flat routes pass.

import { and, eq, sql, type SQL } from "drizzle-orm";
import type { ZodTypeAny, z } from "zod";
import { classifyConstraintError, logAndRedact, RedactedDatabaseError } from "../constraint-errors.js";
import { validationErrorBody } from "../route-errors.js";
import { ERROR_CODE_UNKNOWN_FIELDS, stripDeniedColumns, unknownBodyKeys } from "../wire-format.js";
import { supportsReturning, type SqlDialect } from "../sql-dialect.js";
import { coerceIdForColumn, contractErrorCode, extractRowCount, firstRow } from "../drizzle-fastify/util.js";
import { FilterParseError, type PageSize } from "../drizzle-fastify/list-params.js";
import type { FilterAllowlist, SortAllowlist } from "../drizzle-fastify/filter-allowlist.js";
import { ReportTooLargeError } from "../drizzle-fastify/list-params.js";
import { ReportExportError, type ReportExportSpec } from "../drizzle-fastify/report-export.js";
import { InvalidIdError, readOnlyGet as readViewGet, readOnlyList as readViewPage, type ReadOnlySpec } from "../read-only-read.js";
import { identityOf, readListPage, type ListReadPage } from "../list-read.js";
import { fromTableRow, tableKeyFor, toTableRow, type ColumnMap } from "../column-map.js";
import { defaultTimers, timerElapsed, timerNow, type TimerLabel } from "../timers.js";

export type { TimerLabel } from "../timers.js";

export type { SqlDialect } from "../sql-dialect.js";
export type { PageSize } from "../drizzle-fastify/list-params.js";
export type { FilterAllowlist, SortAllowlist } from "../drizzle-fastify/filter-allowlist.js";
export type { ColumnMap, SubtypeColumnMap, PolymorphicColumnMap } from "../column-map.js";
export { fromTableRow } from "../column-map.js";
// The wire mappers a generated service index builds its `<entity>ToWire` from: no framework in them.
export { timestampWire, timestampWireMapped } from "../timestamp-wire.js";
export { withWire } from "../wire-format.js";
// The business-rules mechanics: permission point, state check, guarded update, hook contexts.
export * from "./rules.js";
// Tenant scoping: the tenant of the actor, and the condition every read and write carries.
export * from "./tenant.js";

// biome-ignore lint/suspicious/noExplicitAny: the adopter's Drizzle database, table or transaction
type Drizzle = any;

/** An error body: a short code, and whatever detail the contract gives that code. */
export interface ServiceErrorBody {
  readonly error: string;
  readonly [detail: string]: unknown;
}

/**
 * What an operation answers. A failure carries the HTTP status the REST contract gives its code
 * (docs/features/api-contract.md), so every transport maps it the same way; a caller that is not
 * HTTP reads `error.error`.
 */
export type OpResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly status: number; readonly error: ServiceErrorBody };

/** The status of a refusal the shell raises with no status of its own: a business refusal (ADR-0067 §4). */
export const REFUSAL_STATUS = 409;

/** Thrown inside an operation to refuse it. The transaction it was thrown in rolls back. */
export class Refusal extends Error {
  constructor(
    readonly body: ServiceErrorBody,
    readonly status: number = REFUSAL_STATUS,
  ) {
    super(body.error);
    this.name = "Refusal";
  }
}

/** Refuse the operation with `body`, answered with `status`. */
export function refuse(body: ServiceErrorBody, status: number = REFUSAL_STATUS): never {
  throw new Refusal(body, status);
}

/** The refusal of a row that is not there. */
export function notFound(): never {
  refuse({ error: "not_found" }, 404);
}

/** The options every operation takes. `A` is the app's actor type (ADR-0067 §7). */
export interface OpOptions<A = unknown> {
  /**
   * Who the operation runs for. The shell never looks inside it: it passes it to the policy and to
   * the hooks, bodies and event hook. A `@public` operation and the derived CRUD verbs run without one.
   */
  readonly actor?: A | undefined;
  /**
   * A transaction the caller opened, for a job that runs several operations atomically. A write
   * runs in a savepoint inside it, so a refusal undoes this operation's writes and leaves the
   * caller's transaction open; a read runs on it.
   */
  readonly tx?: unknown;
}

/**
 * Run a write operation in one transaction: a new one on `db`, or a savepoint inside `tx`. A
 * refusal rolls the transaction back and is answered as a failed result, as is a write the
 * database refused on a constraint. Any other failure is logged and rethrown redacted, with no
 * SQL in it.
 */
async function withServiceTimer<T>(
  timer: TimerLabel | undefined,
  run: () => Promise<OpResult<T>>,
): Promise<OpResult<T>> {
  if (timer === undefined) return run();
  const start = timerNow();
  try {
    const res = await run();
    defaultTimers.record(timer.name, timer.op, timerElapsed(start), !res.ok && res.status >= 500);
    return res;
  } catch (err) {
    defaultTimers.record(timer.name, timer.op, timerElapsed(start), true);
    throw err;
  }
}

export async function inWriteTransaction<T>(
  db: unknown,
  tx: unknown,
  fn: (tx: Drizzle) => Promise<T>,
  timer?: TimerLabel,
): Promise<OpResult<T>> {
  return withServiceTimer<T>(timer, async (): Promise<OpResult<T>> => {
    const scope: Drizzle = tx ?? db;
    try {
      const value = isSyncSqlite(scope)
        ? await syncSqliteTransaction(scope, tx !== undefined, fn)
        : await scope.transaction(fn);
      return { ok: true, value };
    } catch (e) {
      return failure(e);
    }
  });
}

/** Run a read operation on `tx` when the caller passed one, else on `db`. A query opens no write transaction. */
export async function inReadScope<T>(
  db: unknown,
  tx: unknown,
  fn: (db: Drizzle) => Promise<T>,
  timer?: TimerLabel,
): Promise<OpResult<T>> {
  return withServiceTimer<T>(timer, async (): Promise<OpResult<T>> => {
    try {
      // On a sync SQLite handle a read with no transaction of its own waits for the one in flight:
      // the connection is shared, so reading mid-transaction would see writes that may roll back.
      const value = tx === undefined && isSyncSqlite(db) ? await serialized(db, () => fn(db)) : await fn(tx ?? db);
      return { ok: true, value };
    } catch (e) {
      return failure(e);
    }
  });
}

/**
 * Run a write with no transaction, for a store that cannot hold one across application code
 * (Cloudflare D1; the service generator's `interactiveTransactions: false`). Each statement commits
 * on its own; a refusal or a constraint failure is answered as `inWriteTransaction` answers it.
 */
export async function withoutTransaction<T>(
  db: unknown,
  tx: unknown,
  fn: (db: Drizzle) => Promise<T>,
  timer?: TimerLabel,
): Promise<OpResult<T>> {
  return withServiceTimer<T>(timer, async (): Promise<OpResult<T>> => {
    try {
      return { ok: true, value: await fn(tx ?? db) };
    } catch (e) {
      return failure(e);
    }
  });
}

/**
 * Run `fn` in one write transaction on `db` and return what it returned, for a job that runs
 * several operations atomically: pass the handle `fn` receives as each operation's `opts.tx`, and
 * each runs in a savepoint inside it. On a driver with interactive transactions this is
 * `db.transaction(fn)`. On a sync SQLite driver, whose own `transaction()` cannot await, it is the
 * same transaction the service opens for one operation. A throw rolls it all back and is rethrown.
 */
export async function withWriteTransaction<T>(db: unknown, fn: (tx: Drizzle) => Promise<T>): Promise<T> {
  const handle: Drizzle = db;
  return isSyncSqlite(handle) ? syncSqliteTransaction(handle, false, fn) : handle.transaction(fn);
}

/**
 * A sync SQLite handle (`bun:sqlite`, `better-sqlite3`): Drizzle's `resultKind` is "sync". Its
 * `transaction()` runs its callback synchronously and commits when the callback returns, so an
 * async callback would commit at its first `await` and a later refusal would roll nothing back.
 */
function isSyncSqlite(handle: Drizzle): boolean {
  return handle !== null && typeof handle === "object" && handle.resultKind === "sync" && typeof handle.run === "function";
}

/** The transaction in flight on each sync SQLite handle, which the next one waits for. */
const inFlight = new WeakMap<object, Promise<unknown>>();

/**
 * Run `fn` once every earlier `serialized` call on `handle` has settled. SQLite has one writer,
 * and a sync driver one connection, so a transaction that awaits must not interleave with another
 * operation on the same connection.
 */
async function serialized<T>(handle: Drizzle, fn: () => Promise<T>): Promise<T> {
  const before = inFlight.get(handle) ?? Promise.resolve();
  const run = before.then(fn, fn);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  inFlight.set(handle, settled);
  try {
    return await run;
  } finally {
    if (inFlight.get(handle) === settled) inFlight.delete(handle);
  }
}

let savepoints = 0;

/**
 * One transaction on a sync SQLite handle, driven with statements: `BEGIN IMMEDIATE` (it takes
 * the write lock at once, so two writers cannot both read and then collide on commit), `COMMIT`,
 * `ROLLBACK` on a throw. Inside a caller's transaction (`nested`) it is a savepoint instead, and
 * takes no turn of its own: the caller holds it.
 */
async function syncSqliteTransaction<T>(handle: Drizzle, nested: boolean, fn: (tx: Drizzle) => Promise<T>): Promise<T> {
  if (nested) {
    const name = `mo_sp_${++savepoints}`;
    handle.run(sql.raw(`SAVEPOINT ${name}`));
    try {
      const value = await fn(handle);
      handle.run(sql.raw(`RELEASE SAVEPOINT ${name}`));
      return value;
    } catch (e) {
      handle.run(sql.raw(`ROLLBACK TO SAVEPOINT ${name}`));
      handle.run(sql.raw(`RELEASE SAVEPOINT ${name}`));
      throw e;
    }
  }
  return serialized(handle, async () => {
    handle.run(sql.raw("BEGIN IMMEDIATE"));
    try {
      const value = await fn(handle);
      handle.run(sql.raw("COMMIT"));
      return value;
    } catch (e) {
      handle.run(sql.raw("ROLLBACK"));
      throw e;
    }
  });
}

function failure(e: unknown): OpResult<never> {
  if (e instanceof Refusal) return { ok: false, status: e.status, error: e.body };
  if (e instanceof InvalidIdError) return { ok: false, status: 400, error: { error: "invalid_id" } };
  if (e instanceof ReportTooLargeError) return { ok: false, status: 400, error: { error: "report_too_large", maxRows: e.maxRows } };
  if (e instanceof ReportExportError) return { ok: false, status: e.status, error: e.body };
  if (e instanceof FilterParseError) {
    return { ok: false, status: 400, error: { error: contractErrorCode(e.code), ...(e.details ?? {}) } };
  }
  const f = classifyConstraintError(e);
  if (f !== undefined) return { ok: false, status: f.status, error: f.body };
  logAndRedact(e);
  throw new RedactedDatabaseError();
}

/** What a write body may name. */
export interface WriteBodyRules {
  /** Every key a body may carry; another is refused with `unknown_fields`. Absent, unknown keys are dropped. */
  readonly knownFields?: readonly string[];
  /** Keys a body may carry that no write takes (a credential, a `@formExclude` field): dropped. */
  readonly writeDeniedColumns?: readonly string[];
}

/**
 * Validate a write body against its create or update schema: the keys first (`unknown_fields`),
 * then the schema, which stamps what it declares (`@autoSet`) and lists every issue
 * (`validation`).
 */
export function validateBody<S extends ZodTypeAny>(schema: S, body: unknown, rules: WriteBodyRules): z.output<S> {
  const unknown = unknownBodyKeys(body, rules.knownFields);
  if (unknown.length > 0) refuse({ error: ERROR_CODE_UNKNOWN_FIELDS, fields: unknown }, 400);
  const parsed = schema.safeParse(stripDeniedColumns(body, rules.writeDeniedColumns));
  if (!parsed.success) refuse(validationErrorBody(parsed.error.issues) as unknown as ServiceErrorBody, 400);
  return parsed.data;
}

/**
 * The condition that addresses the row of `table` whose `keyField` is `id`, compared as the column
 * stores it, or a refusal (`invalid_id`) when `id` is not the canonical spelling of a key: a
 * numeric-looking id on a text key stays text, and `0x1` is no numeric key.
 *
 * Built here rather than in the generated file, so the condition and the queries that take it
 * come from one drizzle-orm: a generated file never hands this module a `SQL` of its own copy.
 */
export function keyCondition(table: Drizzle, keyField: string, id: string | number): SQL {
  const column = table[keyField];
  const key = coerceIdForColumn(column, String(id));
  if (key === undefined) refuse({ error: "invalid_id" }, 400);
  return eq(column, key);
}

/**
 * The keys a request's key list names, each once and in one order, so two requests that share
 * rows lock them in the same order and neither waits on the other. An absent list names none.
 */
export function distinctKeys<K extends string | number>(keys: readonly K[] | null | undefined): K[] {
  return [...new Set(keys ?? [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Does this dialect lock a row read for update? SQLite has no row lock: its writer lock is the whole database. */
function locksRows(dialect: SqlDialect): boolean {
  return dialect === "postgres" || dialect === "mysql";
}

/** Read one row by `cond`, locked for the rest of the transaction where the dialect has a row lock. */
export async function loadForWrite(
  tx: Drizzle,
  table: Drizzle,
  cond: SQL,
  dialect: SqlDialect,
  columnMap?: ColumnMap,
): Promise<Record<string, unknown> | undefined> {
  let q = tx.select().from(table).where(cond).limit(1).$dynamic();
  if (locksRows(dialect)) q = q.for("update");
  const rows = (await q) as Record<string, unknown>[];
  return rows[0] === undefined ? undefined : fromTableRow(rows[0], columnMap);
}

/** Read one row by `cond`, or undefined. */
export async function readOne(
  db: Drizzle,
  src: Drizzle,
  cond: SQL,
  columnMap?: ColumnMap,
): Promise<Record<string, unknown> | undefined> {
  const row = (await firstRow(db, src, cond)) as Record<string, unknown> | undefined;
  return row === undefined ? undefined : fromTableRow(row, columnMap);
}

/**
 * Insert `values` and read the written row back. MySQL has no RETURNING, so there the row is read
 * back by its key: the one the body assigned, else the one the database generated.
 */
export async function insertRow(
  tx: Drizzle,
  table: Drizzle,
  values: Record<string, unknown>,
  dialect: SqlDialect,
  keyField = "id",
  columnMap?: ColumnMap,
): Promise<Record<string, unknown>> {
  const tableValues = toTableRow(values, columnMap);
  if (supportsReturning(dialect)) {
    const row = ((await tx.insert(table).values(tableValues).returning()) as Record<string, unknown>[])[0]!;
    return fromTableRow(row, columnMap);
  }
  const [inserted] = (await tx.insert(table).values(tableValues).$returningId()) as Array<Record<string, unknown> | undefined>;
  const keyColumn = tableKeyFor(keyField, columnMap);
  const key = values[keyField] ?? inserted?.[keyColumn];
  return (await readOne(tx, table, eq(table[keyColumn], key), columnMap)) as Record<string, unknown>;
}

/** Update the row `cond` names with `data` and read it back. */
export async function updateRow(
  tx: Drizzle,
  table: Drizzle,
  data: Record<string, unknown>,
  cond: SQL,
  dialect: SqlDialect,
  columnMap?: ColumnMap,
): Promise<Record<string, unknown> | undefined> {
  const tableData = toTableRow(data, columnMap);
  if (supportsReturning(dialect)) {
    const row = ((await tx.update(table).set(tableData).where(cond).returning()) as Record<string, unknown>[])[0];
    return row === undefined ? undefined : fromTableRow(row, columnMap);
  }
  await tx.update(table).set(tableData).where(cond);
  return readOne(tx, table, cond, columnMap);
}

/** Delete the rows `cond` names, and say how many went. */
export async function deleteRows(tx: Drizzle, table: Drizzle, cond: SQL): Promise<number> {
  return extractRowCount(await tx.delete(table).where(cond));
}

/** How a list reads its source. */
export interface ListSpec {
  readonly filterAllowlist: FilterAllowlist;
  readonly sortAllowlist: SortAllowlist;
  readonly dialect: SqlDialect;
  /** The project's page size (`api.pagination`); absent, a list with no `limit` answers 50 rows. */
  readonly pagination?: PageSize;
  /** The key field that ends every sort, so a page is stable. Default `id`. */
  readonly keyField?: string;
  /** The list's CSV writer (`report-export` wired): `?format=` answers the rows as a file. */
  readonly export?: ReportExportSpec;
  /**
   * A condition every row of the list meets besides the query's filter: a single-table subtype's
   * discriminator (`scopeCondition`), so its list answers its own rows only, and a tenant's own rows
   * (`tenantScope`). It stands beside the query's filter, so a caller's `or` never widens it.
   */
  readonly scope?: SQL;
  /** Logical-field -> Drizzle-table-property mapping for colliding TPH subtype columns. */
  readonly columnMap?: ColumnMap;
}

/**
 * A page of a list, and what the query opted into: `total` (`withCount`), `more` (`withMore`),
 * `next` (`withNext`, `after`), and `format` when it asked for an export.
 */
export type ListPage<T> = ListReadPage<T>;

/**
 * The list query, as the bracketed tree a query string parses to
 * (`{ filter: { name: { like: "A%" } }, sort: "name:asc", limit: "10" }`). A job passes the same
 * tree a route parses from its URL.
 */
export type ListQueryInput = Record<string, unknown>;

/**
 * Read a page of `src`: the filter, search, sort and page of `query`, checked against the
 * allowlists; the key ends every sort. A refused query is answered as the
 * REST contract answers it (`invalid_filter_field`, `invalid_sort`, `limit_too_large`, ...).
 */
export async function listRows(db: Drizzle, src: Drizzle, query: ListQueryInput, spec: ListSpec): Promise<ListPage<Record<string, unknown>>> {
  const page = await readListPage(db, src, query, {
    filterAllowlist: spec.filterAllowlist,
    sortAllowlist: spec.sortAllowlist,
    dialect: spec.dialect,
    identity: identityOf(src, [spec.keyField ?? "id"]),
    pagination: spec.pagination,
    scope: spec.scope,
    export: spec.export,
    ...(spec.columnMap === undefined ? {} : { columnMap: spec.columnMap }),
  });
  return spec.columnMap === undefined
    ? page
    : { ...page, rows: page.rows.map((r) => fromTableRow(r, spec.columnMap)) };
}

/**
 * `cond`, and each of `scopes` that is there: a single-table subtype's row is addressed within its
 * own rows, and a tenant's within the rows it owns.
 */
export function scoped(cond: SQL, ...scopes: readonly (SQL | undefined)[]): SQL {
  const present = scopes.filter((s): s is SQL => s !== undefined);
  return present.length === 0 ? cond : and(cond, ...present)!;
}

/** The condition a single-table subtype's rows meet: its discriminator `field` holds `value`. */
export function scopeCondition(table: Drizzle, field: string, value: string): SQL {
  return eq(table[field], value);
}

/**
 * The row a write to a write-through entity's table just wrote, read back through its replica
 * view by key, so the answer carries the view's derived columns. Answers the written row when the
 * view has none (it never 500s a write that succeeded). `scope` is a condition the view's row meets
 * too: the tenant the write ran for.
 */
export async function readThroughView(
  db: Drizzle,
  view: Drizzle,
  keyField: string,
  written: Record<string, unknown>,
  scope?: SQL,
  columnMap?: ColumnMap,
): Promise<Record<string, unknown>> {
  const cond = scoped(eq(view[tableKeyFor(keyField, columnMap)], written[keyField]), scope);
  return (await readOne(db, view, cond, columnMap)) ?? written;
}

/** One row of a read-only object, under its JSON names as `readOne` answers a table's. */
export async function readOnlyGet(
  db: Drizzle,
  view: Drizzle,
  id: string | number,
  spec: Pick<ReadOnlySpec, "dialect" | "idColumn" | "scope" | "columnMap">,
): Promise<Record<string, unknown> | undefined> {
  const row = await readViewGet(db, view, id, spec);
  return row === undefined || spec.columnMap === undefined ? row : fromTableRow(row, spec.columnMap);
}

/** A page of a read-only object, its rows under their JSON names as `listRows` answers a table's. */
export async function readOnlyList(db: Drizzle, view: Drizzle, query: ListQueryInput, spec: ReadOnlySpec): Promise<ListPage<Record<string, unknown>>> {
  const page = await readViewPage(db, view, query, spec);
  return spec.columnMap === undefined ? page : { ...page, rows: page.rows.map((r) => fromTableRow(r, spec.columnMap)) };
}

// How a read-only object (a projection, a served report) and a many-to-many traversal are read: the
// same functions the flat routes call, so the service answers what they answer.
export { type ReadOnlyPage, type ReadOnlySpec } from "../read-only-read.js";
export { m2mRelated, type M2mScopes, type M2mSpec } from "../m2m-read.js";
export { parseM2mPage, type M2mPage } from "../drizzle-fastify/list-params.js";
export type { ReportExportSpec } from "../drizzle-fastify/report-export.js";
