// Tenant scoping (ADR-0072): the one place the generated service gets a tenant from the signed-in
// actor and turns it into the conditions its reads and writes carry.
//
// A generated operation file says WHICH rows an object's tenant sees and may change (its owner
// field, and whether built-in rows exist beside the tenant's own). This module is HOW: every
// condition is built here, so a generated file never writes one by hand, and a missing tenant is a
// refusal and never a query without the term.

import { and, eq, isNull, or, type SQL } from "drizzle-orm";
import { tableKeyFor, type ColumnMap } from "../column-map.js";
import { constraintFailure } from "../constraint-errors.js";
import { coerceIdForColumn } from "../drizzle-fastify/util.js";
import { refuse } from "./index.js";
import {
  FORBIDDEN, handlerContext, UNAUTHENTICATED, type HookContext, type WriteEvent,
} from "./rules.js";

// biome-ignore lint/suspicious/noExplicitAny: the adopter's Drizzle table or transaction
type Drizzle = any;

/** A tenant id: the type of the tenant entity's key. */
export type TenantKey = string | number;

/**
 * Who `actor` acts for: the app's one place that says so. Answering nothing refuses the request
 * with 403. The id comes from the signed-in actor and never from the request.
 */
export type TenantOf<A, T extends TenantKey = TenantKey> = (actor: A) => T | null | undefined | Promise<T | null | undefined>;

/**
 * The tenant `actor` acts for: `401 unauthenticated` with no actor, `403 forbidden` when `tenantOf`
 * answers nothing. It never answers "no tenant", so no query runs without the term.
 */
export async function requireTenant<A, T extends TenantKey>(tenantOf: TenantOf<A, T>, actor: A | undefined): Promise<T> {
  if (actor === undefined || actor === null) refuse({ error: UNAUTHENTICATED }, 401);
  const tenant = await optionalTenant(tenantOf, actor);
  if (tenant === undefined) refuse({ error: FORBIDDEN }, 403);
  return tenant;
}

/**
 * The tenant `actor` acts for, or undefined: for a declared operation on no tenant's rows, such as
 * the one that creates a tenant. Nothing the tenant scopes is read with its answer.
 */
export async function optionalTenant<A, T extends TenantKey>(tenantOf: TenantOf<A, T>, actor: A | undefined): Promise<T | undefined> {
  if (actor === undefined || actor === null) return undefined;
  const tenant = await tenantOf(actor);
  // Fail closed on anything that is no key: an empty string or NaN would compare with real rows.
  const isKey = (typeof tenant === "string" && tenant !== "") || (typeof tenant === "number" && !Number.isNaN(tenant));
  return isKey ? tenant : undefined;
}

/** `tenant` as `table`'s owner column stores it. An id that is no value of the column names no tenant: 403. */
function ownerValue(table: Drizzle, field: string, tenant: TenantKey): TenantKey {
  const column = table[field];
  // A missing column would compare with nothing and drop the term: a defect in the generated code.
  if (column === undefined) throw new Error(`tenant scope: the table has no column for the owner field "${field}"`);
  if (tenant === undefined || tenant === null) throw new Error("tenant scope: no tenant");
  const value = coerceIdForColumn(column, String(tenant));
  if (value === undefined) refuse({ error: FORBIDDEN }, 403);
  return value;
}

/** The rows `tenant` owns: the owner `field` holds it. Every read and write of an owned object carries this. */
export function tenantScope(table: Drizzle, field: string, tenant: TenantKey): SQL {
  return eq(table[field], ownerValue(table, field, tenant));
}

/**
 * The rows `tenant` sees of an object that holds built-in rows beside each tenant's own: its own
 * and the built-in ones, which have no owner. One bracketed term, so a caller's `or` cannot widen
 * it. A write never carries this: it carries `tenantScope`.
 */
export function tenantOrBuiltInScope(table: Drizzle, field: string, tenant: TenantKey): SQL {
  return or(tenantScope(table, field, tenant), isNull(table[field]))!;
}

/** `values` with the owner `field` set to `tenant`, whatever a body, a default or a hook put there. */
export function stampTenant(values: Record<string, unknown>, table: Drizzle, field: string, tenant: TenantKey, columnMap?: ColumnMap): void {
  values[field] = ownerValue(table, tableKeyFor(field, columnMap), tenant);
}

/** Refuse a change to a built-in row (one with no owner): every tenant reads it and none changes it. */
export function refuseBuiltIn(row: Readonly<Record<string, unknown>>, field: string): void {
  if (row[field] === null || row[field] === undefined) refuse({ error: FORBIDDEN }, 403);
}

/** One reference a write may set, and the rows it may name. */
export interface TenantReference {
  /** The referenced table. */
  readonly table: Drizzle;
  /** The referencing field and the referenced field it holds, per member of the reference. */
  readonly fields: readonly (readonly [field: string, target: string])[];
  /** The rows of `table` this tenant may refer to. */
  readonly scope: SQL;
}

/**
 * Refuse a write whose reference names a row its tenant may not refer to, with one keyed read. The
 * answer is the one a reference to no row at all gets from the database's own constraint, so it
 * tells nobody that another tenant's row exists.
 *
 * `values` is what the write sets; `current` the row it changes, which completes a reference of
 * several fields when the write sets one of them. A reference the write leaves alone, or sets to
 * null, is not read.
 */
export async function checkReference(
  tx: Drizzle,
  values: Readonly<Record<string, unknown>>,
  ref: TenantReference,
  current: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  if (!ref.fields.some(([field]) => values[field] !== undefined)) return;
  const pairs = ref.fields.map(([field, target]) => [values[field] === undefined ? current[field] : values[field], target] as const);
  if (pairs.some(([value]) => value === null || value === undefined)) return;
  const conds = pairs.map(([value, target]) => eq(ref.table[target], value));
  const found = await tx.select({ found: ref.table[ref.fields[0]![1]] }).from(ref.table).where(and(...conds, ref.scope)).limit(1);
  if (found.length > 0) return;
  const failure = constraintFailure("foreign_key");
  refuse({ ...failure.body }, failure.status);
}

/** What a hand-written hook, body or event handler receives beside its arguments: the tenant too. */
export interface TenantContext<T> {
  /** The tenant the operation runs for. Pass it to the generated finders; put it in any SQL of your own. */
  readonly tenant: T;
}

/** The context of a hook, a body or an event handler running on `tx` for `actor`, acting for `tenant`. */
export function tenantContext<A, Tx, T>(tx: Tx, actor: A | undefined, tenant: T): ReturnType<typeof handlerContext<A, Tx>> & TenantContext<T> {
  return { ...handlerContext(tx, actor), tenant };
}

/** The write-event hook of a package with tenants: its context carries the tenant of the write. */
export interface TenantWriteEvents<A, Tx, T> {
  onWrite(event: WriteEvent<A>, ctx: HookContext<A, Tx> & TenantContext<T | undefined>): void | Promise<void>;
}

/** Tell `events` (when the app supplied any) about `event`, on the write's transaction. */
export async function emitTenantWrite<A, Tx, T>(
  events: TenantWriteEvents<A, Tx, T> | undefined,
  event: WriteEvent<A>,
  tx: Tx,
  tenant: T | undefined,
): Promise<void> {
  if (events !== undefined) await events.onWrite(event, tenantContext(tx, event.actor, tenant));
}
