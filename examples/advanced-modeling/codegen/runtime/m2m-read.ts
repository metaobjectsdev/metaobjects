// m2m-read.ts — how a many-to-many traversal (FR-018) is read: `GET <source>/{id}/<relation>`
// answers the target rows the junction links the source row to. Framework-neutral: the Fastify
// mount (`mountM2mRoute`) and the generated service (ADR-0067 layer 4) both call it.

import { and, asc, eq, exists, or, sql, type SQL } from "drizzle-orm";
import { coerceIdForColumn } from "./drizzle-fastify/util.js";
import { limitTooLargeError, parseM2mPage, type M2mPage, type PageSize } from "./drizzle-fastify/list-params.js";
import { InvalidIdError } from "./read-only-read.js";
import { fromTableRow, type ColumnMap } from "./column-map.js";

// biome-ignore lint/suspicious/noExplicitAny: dynamic Drizzle tables and driver handles
type Any = any;

/** One column pair of a key: the junction's column and the target's (physical names). */
export interface M2mKeyColumns {
  readonly junction: string;
  readonly target: string;
}

/** One traversal: the junction, the target, and how they join. */
export interface M2mSpec {
  /** The junction Drizzle table const. */
  readonly junctionTable: Any;
  /** The target Drizzle table const. */
  readonly targetTable: Any;
  /** The source Drizzle table const (required when `sourceKey` or symmetric composite `targetKey` is set). */
  readonly sourceTable?: Any;
  /** Source entity primary-key column (physical name). Default "id". */
  readonly sourcePkColumn?: string;
  /** Junction FK column holding the SOURCE key (physical name). */
  readonly sourceColumn: string;
  /** Junction FK column holding the TARGET key (physical name). */
  readonly targetColumn: string;
  /** Target key column (physical name). Default "id". */
  readonly targetPkColumn?: string;
  /** Every column pair of a composite target key, in place of `targetColumn`/`targetPkColumn`. */
  readonly targetKey?: readonly M2mKeyColumns[];
  /** The same for the source side, which a symmetric read joins to the target too. */
  readonly sourceKey?: readonly M2mKeyColumns[];
  /** Undirected self-join: union both junction FK columns on read. */
  readonly symmetric: boolean;
  /** The target is a TPH subtype: keep only target rows whose discriminator `column` is `value`. */
  readonly targetDiscriminator?: { readonly column: string; readonly value: string };
  /**
   * The source is a TPH subtype: an id whose row in `table` is not of discriminator `value` names
   * no row of this subtype, so it has no relations (an empty list, not an error).
   */
  readonly sourceDiscriminator?: { readonly table: Any; readonly pkColumn: string; readonly column: string; readonly value: string };
  /** Project `api.pagination` setting (`maxLimit` governs the M:N ceiling; default 1000). */
  readonly pagination?: PageSize;
  /** Logical-field -> Drizzle-table-property mapping for colliding TPH target columns. */
  readonly columnMap?: ColumnMap;
}

/** Conditions the rows of one traversal meet besides the join: the tenant the caller acts for. */
export interface M2mScopes {
  /** On the source's row when looked up for a composite source key. */
  readonly source?: SQL | undefined;
  /** On the junction's rows, so an id whose links are another tenant's has no relations. */
  readonly junction?: SQL | undefined;
  /** On the target rows. */
  readonly target?: SQL | undefined;
}

/**
 * The target rows the junction links source `id` to, ordered stably by the target primary key
 * ascending: empty when there are none, or when `id` names no row of the source subtype.
 * Asks the database for at most `maxLimit + 1` rows (when `limit` is omitted) or the requested
 * page (`limit`/`offset`) — never loads the whole set. Refuses with `limit_too_large` when an
 * unbounded read finds more than `maxLimit` rows, or when an explicit `limit` exceeds `maxLimit`.
 * Throws `InvalidIdError` for an id that is no key of the junction's source column.
 */
export async function m2mRelated(
  db: Any,
  spec: M2mSpec,
  id: string | number,
  scopes: M2mScopes = {},
  page?: M2mPage | Record<string, unknown>,
): Promise<Record<string, unknown>[]> {
  const targetPk = spec.targetPkColumn ?? "id";
  const srcCol = columnRef(spec.junctionTable, spec.sourceColumn);
  const tgtCol = columnRef(spec.junctionTable, spec.targetColumn);
  const targetPkCol = columnRef(spec.targetTable, targetPk);

  const resolvedPage: M2mPage = page !== undefined && isM2mPage(page)
    ? page
    : parseM2mPage((page ?? {}) as Record<string, unknown>, spec.pagination);

  const idFor = (column: Any): unknown => {
    const value = coerceIdForColumn(column, String(id));
    if (value === undefined) throw new InvalidIdError();
    return value;
  };
  const sourceId = spec.sourceKey === undefined ? idFor(srcCol) : undefined;
  const mirrorId = spec.symmetric && spec.targetKey === undefined ? idFor(tgtCol) : undefined;

  // When a junction reference on the source side has more than one column, look up the single
  // source row by its PK so every column of the source reference is matched (never just the first).
  const needsSourceRow = spec.sourceKey !== undefined || (spec.symmetric && spec.targetKey !== undefined);
  let sourceRow: Record<string, unknown> | undefined;
  if (needsSourceRow) {
    if (spec.sourceTable === undefined) {
      throw new Error("m2m traversal: composite source key requires sourceTable");
    }
    const srcPk = columnRef(spec.sourceTable, spec.sourcePkColumn ?? "id");
    const ownId = coerceIdForColumn(srcPk, String(id));
    if (ownId === undefined) throw new InvalidIdError();
    const rows = (await db
      .select()
      .from(spec.sourceTable)
      .where(within(eq(srcPk, ownId), scopes.source))
      .limit(1)) as Record<string, unknown>[];
    sourceRow = rows[0];
    if (sourceRow === undefined) return [];
    if (spec.sourceDiscriminator !== undefined) {
      const discVal = rowValueForColumn(spec.sourceTable, sourceRow, spec.sourceDiscriminator.column);
      if (String(discVal) !== spec.sourceDiscriminator.value) return [];
    }
  } else if (spec.sourceDiscriminator !== undefined) {
    // Stage 0: a TPH subtype source must be a row of THIS subtype, or it has no relations here.
    const srcDisc = spec.sourceDiscriminator;
    const srcPk = columnRef(srcDisc.table, srcDisc.pkColumn);
    const ownId = coerceIdForColumn(srcPk, String(id));
    if (ownId === undefined) throw new InvalidIdError();
    const owner = await db.select({ d: columnRef(srcDisc.table, srcDisc.column) }).from(srcDisc.table).where(eq(srcPk, ownId)).limit(1);
    if (owner.length === 0 || String(owner[0]?.d) !== srcDisc.value) return [];
  }

  if (resolvedPage.limit === 0) return [];

  // Single bounded query: EXISTS over the junction so duplicate junction rows and symmetric
  // self-joins return each target row at most once (without SELECT DISTINCT on target columns,
  // which fails on Postgres json columns), ordered stably by target PK and capped at LIMIT.
  // A composite key matches on every one of its columns: the first alone names other rows too.
  const joins = (key: readonly M2mKeyColumns[] | undefined, junctionCol: Any): SQL[] =>
    key === undefined
      ? [eq(junctionCol, targetPkCol)]
      : key.map((k) => eq(columnRef(spec.junctionTable, k.junction), columnRef(spec.targetTable, k.target)));
  const sourcePredicates = (key: readonly M2mKeyColumns[] | undefined, junctionCol: Any, own: unknown): SQL[] | null => {
    if (key === undefined) return [eq(junctionCol, own)];
    const preds: SQL[] = [];
    for (const k of key) {
      const val = rowValueForColumn(spec.sourceTable, sourceRow!, k.target);
      if (val === null || val === undefined) return null;
      preds.push(eq(columnRef(spec.junctionTable, k.junction), val));
    }
    return preds;
  };
  let joinMatch: SQL | undefined;
  if (spec.symmetric) {
    const branches: SQL[] = [];
    const fwd = sourcePredicates(spec.sourceKey, srcCol, sourceId);
    if (fwd !== null) branches.push(and(...fwd, ...joins(spec.targetKey, tgtCol))!);
    const rev = sourcePredicates(spec.targetKey, tgtCol, mirrorId);
    if (rev !== null) branches.push(and(...rev, ...joins(spec.sourceKey, srcCol))!);
    if (branches.length === 0) return [];
    joinMatch = branches.length === 1 ? branches[0] : or(...branches);
  } else {
    const fwd = sourcePredicates(spec.sourceKey, srcCol, sourceId);
    if (fwd === null) return [];
    joinMatch = and(...fwd, ...joins(spec.targetKey, tgtCol));
  }
  const hasLink = exists(
    db.select({ _: sql`1` }).from(spec.junctionTable).where(within(joinMatch, scopes.junction)),
  );
  const disc = spec.targetDiscriminator;
  const targetWhere = within(
    disc ? and(hasLink, eq(columnRef(spec.targetTable, disc.column), disc.value)) : hasLink,
    scopes.target,
  );
  const order = spec.targetKey === undefined
    ? [asc(targetPkCol)]
    : spec.targetKey.map((k) => asc(columnRef(spec.targetTable, k.target)));
  let q = db
    .select()
    .from(spec.targetTable)
    .where(targetWhere)
    .orderBy(...order)
    .limit(resolvedPage.limit);
  if (resolvedPage.offset > 0) q = q.offset(resolvedPage.offset);
  const rows = (await q) as Record<string, unknown>[];
  if (resolvedPage.unbounded && rows.length > resolvedPage.maxLimit) {
    throw limitTooLargeError(resolvedPage.maxLimit);
  }
  return spec.columnMap === undefined ? rows : rows.map((r) => fromTableRow(r, spec.columnMap));
}

function isM2mPage(v: M2mPage | Record<string, unknown>): v is M2mPage {
  return typeof (v as M2mPage).unbounded === "boolean"
    && typeof (v as M2mPage).maxLimit === "number"
    && typeof (v as M2mPage).limit === "number"
    && typeof (v as M2mPage).offset === "number";
}

/** `cond` within `scope`, when there is one. */
function within(cond: SQL | undefined, scope: SQL | undefined): SQL | undefined {
  return scope === undefined ? cond : and(cond, scope);
}

/**
 * Resolve a physical column name to its Drizzle column object. Drizzle exposes
 * columns on the table object keyed by the TS property name, but the underlying
 * `.name` is the physical column. The descriptor carries physical names (what
 * the junction/target SQL uses), so match on `.name` and fall back to the key.
 */
// biome-ignore lint/suspicious/noExplicitAny: returns a Drizzle column ref for the loose query builder
function columnRef(table: Any, physicalName: string): Any {
  for (const key of Object.keys(table)) {
    const col = table[key];
    if (col && typeof col === "object" && col.name === physicalName) return col;
  }
  // Fall back to the property-name lookup (covers tables whose TS key == column).
  const direct = table[physicalName];
  if (direct !== undefined) return direct;
  throw new Error(`m2m traversal: column '${physicalName}' not found on table`);
}

/** Read a row's value for `physicalName`, mapping Drizzle's physical `.name` back to its JS key. */
function rowValueForColumn(table: Any, row: Record<string, unknown>, physicalName: string): unknown {
  for (const key of Object.keys(table)) {
    const col = table[key];
    if (col && typeof col === "object" && col.name === physicalName) return row[key];
  }
  return row[physicalName];
}
