// Drizzle driver for ObjectManager.
//
// Lets a consumer that already has Drizzle wired up (schema, connection, types)
// also expose the same database via ObjectManager — no second connection, no
// separate ORM. The driver is dynamic: it resolves table names from the user's
// schema object at construction time and dispatches per-request.
//
// Why exists: runtime-ts ships with Kysely + in-memory drivers, but most TS
// apps use Drizzle. Shipping a Drizzle driver lets ObjectManager layer on top
// of an existing Drizzle setup instead of forcing a parallel ORM stack.
//
// Java analog: ObjectConnection backed by a JDBC DataSource.

import {
  and as drzAnd,
  or as drzOr,
  eq as drzEq,
  ne as drzNe,
  gt as drzGt,
  gte as drzGte,
  lt as drzLt,
  lte as drzLte,
  like as drzLike,
  inArray as drzInArray,
  isNull as drzIsNull,
  isNotNull as drzIsNotNull,
  not as drzNot,
  asc as drzAsc,
  desc as drzDesc,
  count as drzCount,
  getTableName,
  getTableColumns,
  sql,
  type SQL,
} from "drizzle-orm";
import { extractRowCount } from "../drizzle-fastify/util.js";
import type { TextSortCaseValue } from "@metaobjectsdev/metadata";
import { sortKeyExpr } from "../drizzle-fastify/filter-parser.js";
import { likePatternToGlob } from "../drizzle-fastify/list-query.js";
import { isIntegerMarkerKind, readMarkerAsText, type MarkerKind } from "../drizzle-fastify/list-marker.js";
import type {
  PersistenceDriver,
  SelectSpec,
  ExactColumn,
  CountSpec,
  InsertSpec,
  InsertManySpec,
  UpdateSpec,
  UpdateManySpec,
  DeleteSpec,
  DeleteManySpec,
  WhereClause, PrimitiveValue, CompareOp, Operand,
  Row,
} from "../persistence-driver.js";
import { ConstraintViolationError } from "../errors.js";
import { insertedKey, mysqlConstraintKind } from "./mysql-support.js";

// ---------------------------------------------------------------------------
// Public surface
// ---------------------------------------------------------------------------

/**
 * Minimal Drizzle DB shape we need. We don't import a concrete backend type
 * (PgDatabase / BaseSQLiteDatabase / ...) so the driver works for any of them.
 * The runtime calls match Drizzle's universal builder API.
 */
// biome-ignore lint/suspicious/noExplicitAny: dynamic table dispatch
type AnyDrizzleDB = any;
// biome-ignore lint/suspicious/noExplicitAny: dynamic table dispatch
type AnyTable = any;
// biome-ignore lint/suspicious/noExplicitAny: dynamic table dispatch
type AnyColumn = any;

export interface DrizzleDriverOptions {
  /** A Drizzle database instance — `drizzle(...)` from any backend module. */
  db: AnyDrizzleDB;
  /**
   * The user's schema namespace, typically `import * as schema from "./schema"`.
   * The driver resolves table-name strings via `getTableName(table)` so the
   * JS variable name doesn't have to match the SQL table name.
   */
  schema: Record<string, unknown>;
  /** `mysql`: a `drizzle-orm/mysql2` instance. */
  dialect: "sqlite" | "postgres" | "mysql";
}

export interface DrizzleDriverPublic extends PersistenceDriver {
  /** The underlying Drizzle instance — escape hatch for hand-written queries. */
  readonly db: AnyDrizzleDB;
}

export function drizzleDriver(opts: DrizzleDriverOptions): DrizzleDriverPublic {
  const tables = indexTables(opts.schema);
  return makeDrizzleDriver(opts.db, tables, opts.dialect);
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

/** Qualified SQL table name (`schema.table`, or `table` with no schema) → Drizzle table const. */
type TableIndex = Map<string, AnyTable>;

/** The key a relation is indexed and looked up under: its @schema (when it has one) and name. */
function tableKey(name: string, schema: string | undefined): string {
  return schema === undefined ? name : `${schema}.${name}`;
}

// Drizzle keeps a pgSchema(...)/mysqlSchema(...) table's schema under this symbol.
const DRIZZLE_SCHEMA = Symbol.for("drizzle:Schema");

function indexTables(schema: Record<string, unknown>): TableIndex {
  const index: TableIndex = new Map();
  for (const value of Object.values(schema)) {
    if (!isDrizzleTable(value)) continue;
    const tableName = getTableName(value as AnyTable);
    if (typeof tableName !== "string") continue;
    const tableSchema = (value as Record<symbol, unknown>)[DRIZZLE_SCHEMA];
    index.set(tableKey(tableName, typeof tableSchema === "string" ? tableSchema : undefined), value as AnyTable);
  }
  return index;
}

function isDrizzleTable(v: unknown): boolean {
  // Drizzle tables expose a non-enumerable Symbol-keyed metadata block.
  // We don't depend on the exact symbol; `getTableName` will throw for non-tables,
  // so we let `try { getTableName(v) }` discriminate.
  if (v === null || typeof v !== "object") return false;
  try {
    return typeof getTableName(v as AnyTable) === "string";
  } catch {
    return false;
  }
}

function makeDrizzleDriver(
  db: AnyDrizzleDB,
  tables: TableIndex,
  dialect: "sqlite" | "postgres" | "mysql",
): DrizzleDriverPublic {
  // A relation's @schema selects the table on an engine that has schemas; SQLite has none.
  function requireTable(name: string, schema?: string): AnyTable {
    const key = tableKey(name, dialect === "sqlite" ? undefined : schema);
    const t = tables.get(key);
    if (!t) {
      throw new Error(
        `drizzleDriver: no table named '${key}' in the provided schema (known: ${[...tables.keys()].sort().join(", ") || "<none>"})`,
      );
    }
    return t;
  }

  /** Build a `dbColumnName → DrizzleColumn` map for a table. */
  function columnMap(table: AnyTable): Map<string, AnyColumn> {
    const m = new Map<string, AnyColumn>();
    const cols = getTableColumns(table) as Record<string, AnyColumn>;
    for (const col of Object.values(cols)) {
      // `col.name` is the SQL column name; the JS key is the JS field name.
      const dbName = (col as { name: string }).name;
      if (typeof dbName === "string") m.set(dbName, col);
    }
    return m;
  }

  /** Build a `jsFieldName → DrizzleColumn` map (used when constructing input rows). */
  function jsColumnMap(table: AnyTable): Map<string, AnyColumn> {
    const m = new Map<string, AnyColumn>();
    const cols = getTableColumns(table) as Record<string, AnyColumn>;
    for (const [jsKey, col] of Object.entries(cols)) {
      m.set(jsKey, col);
    }
    return m;
  }

  /**
   * Convert spec.values (keyed by DB column names) into the JS-keyed object
   * Drizzle's `.values()`/`.set()` expects. Skips columns not present on the
   * table.
   */
  function toJsValues(table: AnyTable, dbKeyed: Row): Row {
    const dbToJs = new Map<string, string>();
    const cols = getTableColumns(table) as Record<string, AnyColumn>;
    for (const [jsKey, col] of Object.entries(cols)) {
      dbToJs.set((col as { name: string }).name, jsKey);
    }
    const out: Row = {};
    for (const [dbKey, val] of Object.entries(dbKeyed)) {
      const jsKey = dbToJs.get(dbKey);
      if (jsKey) out[jsKey] = val;
    }
    return out;
  }

  /**
   * Result rows from `db.select({alias: column})` are already keyed by the
   * alias we passed. Since `buildSelectMap` uses DB names as aliases, the
   * row is already in the DB-keyed shape that ObjectManager expects — no
   * translation needed.
   */
  function toDbKeyedRow(_table: AnyTable, row: Row | undefined): Row {
    return row ?? {};
  }

  function applyWhere(qb: AnyTable, where: WhereClause | undefined, table: AnyTable): unknown {
    if (!where) return undefined;
    return buildExpression(where, columnMap(table), dialect);
  }

  function applyOrder(qb: AnyDrizzleDB, orderBy: SelectSpec["orderBy"], table: AnyTable): AnyDrizzleDB {
    // Nulls sort as larger than any value on every engine (ASC last, DESC first), which is
    // Postgres's default. MySQL has no NULLS clause, so it orders on `col IS NULL` first.
    if (!orderBy) return qb;
    const cols = columnMap(table);
    const exprs = orderBy.flatMap((ob): SQL[] => {
      const c = cols.get(ob.column);
      if (!c) return [];
      const key = sortKeyExpr(c, ob.textCase, dialect);
      const dir = ob.direction === "desc" ? drzDesc : drzAsc;
      if (dialect === "mysql") return [dir(sql`(${c} IS NULL)`), dir(key)];
      return [ob.direction === "desc" ? sql`${key} DESC NULLS FIRST` : sql`${key} ASC NULLS LAST`];
    });
    return exprs.length > 0 ? qb.orderBy(...exprs) : qb;
  }

  function pickJsCols(table: AnyTable, dbColumnNames: string[]): AnyColumn[] {
    const map = columnMap(table);
    const out: AnyColumn[] = [];
    for (const dbName of dbColumnNames) {
      const c = map.get(dbName);
      if (c) out.push(c);
    }
    return out;
  }

  // MySQL has no RETURNING: insert, then read the row back by its key.
  async function insertAndReadBack(table: AnyTable, tableName: string, values: Row, returning: string[], key: string[] | undefined): Promise<Row> {
    const result = await db.insert(table).values(toJsValues(table, values));
    const header = (Array.isArray(result) ? result[0] : result) as { insertId?: number | bigint } | undefined;
    const keyValues = key !== undefined && key.length > 0 ? insertedKey(key, values, header?.insertId) : undefined;
    if (keyValues === undefined) {
      throw new Error(`drizzleDriver.insert: cannot read back the row inserted into '${tableName}' (no primary-key value)`);
    }
    const where: WhereClause = {
      kind: "and",
      clauses: Object.entries(keyValues).map(([column, value]) => ({ kind: "eq" as const, column, value: value as PrimitiveValue })),
    };
    const selectArg = buildSelectMap(table, returning);
    const rows = (await db.select(selectArg).from(table).where(applyWhere(table, where, table)).limit(1)) as Row[];
    if (!rows[0]) throw new Error(`drizzleDriver.insert: no row found after insert into '${tableName}'`);
    return toDbKeyedRow(table, jsKeyedFromSelect(rows[0], selectArg));
  }

  return {
    db,
    dialect,

    async selectOne(spec: SelectSpec): Promise<Row | null> {
      const table = requireTable(spec.table, spec.schema);
      const selectArg = buildSelectMap(table, spec.columns, spec.exact, dialect);
      let q = db.select(selectArg).from(table);
      const w = applyWhere(table, spec.where, table);
      if (w !== undefined) q = q.where(w);
      q = applyOrder(q, spec.orderBy, table);
      q = q.limit(1);
      const rows = await q;
      const first = (rows as Row[])[0];
      return first ? toDbKeyedRow(table, jsKeyedFromSelect(first, selectArg)) : null;
    },

    async selectMany(spec: SelectSpec): Promise<Row[]> {
      const table = requireTable(spec.table, spec.schema);
      const selectArg = buildSelectMap(table, spec.columns, spec.exact, dialect);
      let q = db.select(selectArg).from(table);
      const w = applyWhere(table, spec.where, table);
      if (w !== undefined) q = q.where(w);
      q = applyOrder(q, spec.orderBy, table);
      if (spec.limit !== undefined) q = q.limit(spec.limit);
      // SQLite and MySQL have no OFFSET without a LIMIT (the bare clause is a syntax
      // error), so an offset alone gets a limit no result can reach.
      else if (spec.offset !== undefined) q = q.limit(Number.MAX_SAFE_INTEGER);
      if (spec.offset !== undefined) q = q.offset(spec.offset);
      const rows = (await q) as Row[];
      return rows.map((r) => toDbKeyedRow(table, jsKeyedFromSelect(r, selectArg)));
    },

    async count(spec: CountSpec): Promise<number> {
      const table = requireTable(spec.table, spec.schema);
      let q = db.select({ c: drzCount() }).from(table);
      const w = applyWhere(table, spec.where, table);
      if (w !== undefined) q = q.where(w);
      const rows = (await q) as Array<{ c: number | string | bigint }>;
      const v = rows[0]?.c;
      return typeof v === "number" ? v : Number(v ?? 0);
    },

    async insert(spec: InsertSpec): Promise<Row> {
      const table = requireTable(spec.table, spec.schema);
      try {
        if (dialect === "mysql") return await insertAndReadBack(table, spec.table, spec.values, spec.returning, spec.key);
        const result = await db
          .insert(table)
          .values(toJsValues(table, spec.values))
          .returning(buildSelectMap(table, spec.returning));
        const first = (result as Row[])[0];
        if (!first) {
          throw new Error(`drizzleDriver.insert: no row returned for '${spec.table}'`);
        }
        return toDbKeyedRow(table, jsKeyedFromSelect(first, buildSelectMap(table, spec.returning)));
      } catch (err) {
        throw mapDriverError(err, spec.table, dialect);
      }
    },

    async insertMany(spec: InsertManySpec): Promise<Row[]> {
      const table = requireTable(spec.table, spec.schema);
      try {
        if (dialect === "mysql") {
          const out: Row[] = [];
          for (const row of spec.rows) out.push(await insertAndReadBack(table, spec.table, row, spec.returning, spec.key));
          return out;
        }
        const values = spec.rows.map((r) => toJsValues(table, r));
        const rows = (await db
          .insert(table)
          .values(values)
          .returning(buildSelectMap(table, spec.returning))) as Row[];
        return rows.map((r) =>
          toDbKeyedRow(table, jsKeyedFromSelect(r, buildSelectMap(table, spec.returning))),
        );
      } catch (err) {
        throw mapDriverError(err, spec.table, dialect);
      }
    },

    async update(spec: UpdateSpec): Promise<Row | null> {
      const table = requireTable(spec.table, spec.schema);
      try {
        let q = db.update(table).set(toJsValues(table, spec.values));
        const w = applyWhere(table, spec.where, table);
        if (w !== undefined) q = q.where(w);
        if (dialect === "mysql") {
          const changed = extractRowCount(await q);
          if (spec.key !== undefined && changed === 0) return null;
          const selectArg = buildSelectMap(table, spec.returning);
          let s = db.select(selectArg).from(table);
          const readBack = spec.key === undefined ? w : applyWhere(table, spec.key, table);
          if (readBack !== undefined) s = s.where(readBack);
          const found = ((await s.limit(1)) as Row[])[0];
          return found ? toDbKeyedRow(table, jsKeyedFromSelect(found, selectArg)) : null;
        }
        const rows = (await q.returning(buildSelectMap(table, spec.returning))) as Row[];
        const first = rows[0];
        return first
          ? toDbKeyedRow(table, jsKeyedFromSelect(first, buildSelectMap(table, spec.returning)))
          : null;
      } catch (err) {
        throw mapDriverError(err, spec.table, dialect);
      }
    },

    async updateMany(spec: UpdateManySpec): Promise<number> {
      const table = requireTable(spec.table, spec.schema);
      try {
        let q = db.update(table).set(toJsValues(table, spec.values));
        const w = applyWhere(table, spec.where, table);
        if (w !== undefined) q = q.where(w);
        const result = await q;
        return extractRowCount(result);
      } catch (err) {
        throw mapDriverError(err, spec.table, dialect);
      }
    },

    async delete(spec: DeleteSpec): Promise<number> {
      const table = requireTable(spec.table, spec.schema);
      try {
        let q = db.delete(table);
        const w = applyWhere(table, spec.where, table);
        if (w !== undefined) q = q.where(w);
        const result = await q;
        return extractRowCount(result);
      } catch (err) {
        throw mapDriverError(err, spec.table, dialect);
      }
    },

    async deleteMany(spec: DeleteManySpec): Promise<number> {
      const table = requireTable(spec.table, spec.schema);
      try {
        let q = db.delete(table);
        const w = applyWhere(table, spec.where, table);
        if (w !== undefined) q = q.where(w);
        const result = await q;
        return extractRowCount(result);
      } catch (err) {
        throw mapDriverError(err, spec.table, dialect);
      }
    },

    async transaction<T>(fn: (txDriver: PersistenceDriver) => Promise<T>): Promise<T> {
      return await db.transaction(async (tx: AnyDrizzleDB) => {
        const txDriver = makeDrizzleDriver(tx, tables, dialect);
        return await fn(txDriver);
      });
    },
  };
}

/**
 * Build the `select` arg for Drizzle by mapping DB column names back to
 * the table's JS columns. Drizzle expects a `Record<aliasKey, column>`;
 * we use the DB column name as the alias key so result rows are easy to
 * normalize back to a DB-keyed shape.
 */
function buildSelectMap(
  table: AnyTable,
  dbColumnNames: string[],
  exact?: readonly ExactColumn[],
  dialect?: "sqlite" | "postgres" | "mysql",
): Record<string, AnyColumn> {
  const allCols = getTableColumns(table) as Record<string, AnyColumn>;
  const dbToCol = new Map<string, AnyColumn>();
  for (const col of Object.values(allCols)) {
    const name = (col as { name: string }).name;
    if (typeof name === "string") dbToCol.set(name, col);
  }
  const out: Record<string, AnyColumn> = {};
  for (const dbName of dbColumnNames) {
    const c = dbToCol.get(dbName);
    if (c) out[dbName] = c;
  }
  if (exact && dialect) {
    for (const ex of exact) {
      const c = dbToCol.get(ex.column);
      if (!c) continue;
      if (ex.textCase === "insensitive") {
        out[ex.alias] = dialect === "postgres" ? sql`LOWER(${c})::text` : dialect === "mysql" ? sql`CAST(LOWER(${c}) AS CHAR)` : sql`LOWER(${c})`;
      } else if (dialect === "mysql" && ex.kind === "float") out[ex.alias] = sql`CAST(${c} AS DOUBLE)`;
      else if (!readMarkerAsText(ex.kind, dialect)) out[ex.alias] = c;
      else out[ex.alias] = dialect === "postgres" ? sql`${c}::text` : dialect === "mysql" ? sql`CAST(${c} AS CHAR)` : sql`CAST(${c} AS TEXT)`;
    }
  }
  return out;
}

/**
 * Result rows from Drizzle are already keyed by whatever alias we passed in.
 * Since we used DB names as aliases in buildSelectMap, the result row is
 * already DB-keyed — we just pass it through to keep the function symmetric.
 */
function jsKeyedFromSelect(row: Row, _selectMap: Record<string, AnyColumn>): Row {
  return row;
}


const DRIZZLE_COMPARE = { eq: "=", ne: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" } as const satisfies Record<CompareOp, string>;

function drizzleValue(value: unknown, exact: MarkerKind | undefined, dialect: "sqlite" | "postgres" | "mysql", textCase?: TextSortCaseValue): SQL {
  if (textCase !== undefined && value !== null) {
    if (dialect === "postgres") {
      return textCase === "insensitive"
        ? sql`LOWER(CAST(${value} AS TEXT)) COLLATE "C"`
        : sql`CAST(${value} AS TEXT) COLLATE "C"`;
    }
    if (dialect === "mysql") {
      return textCase === "insensitive"
        ? sql`LOWER(${value}) COLLATE utf8mb4_bin`
        : sql`${value} COLLATE utf8mb4_bin`;
    }
    return textCase === "insensitive"
      ? sql`LOWER(${value}) COLLATE BINARY`
      : sql`${value} COLLATE BINARY`;
  }
  if (exact === undefined || value === null) return sql`${value}`;
  if (exact === "boolean" && dialect !== "sqlite") {
    const on = value === "true" || value === "1" || value === true;
    return sql`${dialect === "mysql" ? Number(on) : on}`;
  }
  if (isIntegerMarkerKind(exact)) {
    if (dialect === "sqlite") return sql`CAST(${value} AS INTEGER)`;
    if (dialect === "mysql") return sql`CAST(${value} AS SIGNED)`;
  }
  if (dialect === "mysql") {
    if (exact === "decimal") return sql`CAST(${value} AS DECIMAL(65,30))`;
    if (exact === "float") return sql`CAST(${value} AS DOUBLE)`;
  }
  return sql`${value}`;
}

function drizzleOperand(o: Operand, cols: Map<string, AnyColumn>, dialect: "sqlite" | "postgres" | "mysql"): SQL | AnyColumn {
  if ("column" in o) {
    const c = cols.get(o.column);
    return o.textCase !== undefined ? sortKeyExpr(c, o.textCase, dialect) : c;
  }
  if ("value" in o) return drizzleValue(o.value, o.exact, dialect, o.textCase);
  return sql`COALESCE(${sql.join(o.coalesce.map((x) => sql`${drizzleOperand(x, cols, dialect)}`), sql`, `)})`;
}

function buildExpression(w: WhereClause, cols: Map<string, AnyColumn>, dialect: "sqlite" | "postgres" | "mysql"): unknown {
  switch (w.kind) {
    case "eq": {
      const c = cols.get(w.column);
      return w.value === null ? drzIsNull(c) : drzEq(c, w.value);
    }
    case "ne": {
      const c = cols.get(w.column);
      return w.value === null ? drzIsNotNull(c) : drzNe(c, w.value);
    }
    case "gt": return drzGt(cols.get(w.column), w.value);
    case "gte": return drzGte(cols.get(w.column), w.value);
    case "lt": return drzLt(cols.get(w.column), w.value);
    case "lte": return drzLte(cols.get(w.column), w.value);
    // `like` is case-SENSITIVE SQL LIKE on every engine (ADR-0049): SQLite's LIKE folds ASCII
    // case, so it is GLOB over the translated pattern; MySQL's follows the column's collation,
    // so the pattern carries a binary one.
    case "like": {
      const c = cols.get(w.column);
      if (dialect === "sqlite") return sql`${c} GLOB ${likePatternToGlob(w.pattern)}`;
      if (dialect === "mysql") return sql`${c} LIKE ${w.pattern} COLLATE utf8mb4_bin`;
      return drzLike(c, w.pattern);
    }
    // Case-insensitive: Postgres ILIKE, SQLite's native LIKE, MySQL with both sides folded.
    case "ilike": {
      const c = cols.get(w.column);
      if (dialect === "postgres") return sql`${c} ILIKE ${w.pattern}`;
      if (dialect === "mysql") return sql`LOWER(${c}) LIKE LOWER(${w.pattern})`;
      return drzLike(c, w.pattern);
    }
    case "in": return drzInArray(cols.get(w.column), w.values);
    case "isNull": return w.not ? drzIsNotNull(cols.get(w.column)) : drzIsNull(cols.get(w.column));
    case "and": {
      // drzAnd is typed as accepting SQLWrapper; our recursive return is
      // structurally compatible but typed as unknown. Cast at the boundary.
      const parts = w.clauses.map((c) => buildExpression(c, cols, dialect)) as SQL[];
      return drzAnd(...parts);
    }
    case "or": {
      const parts = w.clauses.map((c) => buildExpression(c, cols, dialect)) as SQL[];
      return drzOr(...parts);
    }
    case "not": return drzNot(buildExpression(w.clause, cols, dialect) as SQL);
    case "compare":
      return sql`${drizzleOperand(w.left, cols, dialect)} ${sql.raw(DRIZZLE_COMPARE[w.op])} ${drizzleOperand(w.right, cols, dialect)}`;
    case "nullTest": return sql`${drizzleOperand(w.operand, cols, dialect)} ${sql.raw(w.not ? "IS NOT NULL" : "IS NULL")}`;
    default: {
      const exhaustive: never = w;
      throw new Error(`Unhandled WhereClause kind: ${JSON.stringify(exhaustive)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Error normalization — same shape as kysely-driver so callers see one error
// type regardless of which driver they wired up.
// ---------------------------------------------------------------------------

function mapDriverError(err: unknown, table: string, dialect: "sqlite" | "postgres" | "mysql"): unknown {
  if (!(err instanceof Error)) return err;
  const msg = err.message;
  const code = (err as { code?: string }).code;

  if (dialect === "mysql") {
    const kind = mysqlConstraintKind(err);
    return kind === null ? err : new ConstraintViolationError(msg, { kind, table, cause: err });
  }

  if (dialect === "sqlite") {
    const kind = sqliteConstraintKind(code, msg);
    if (kind !== null) {
      const field = extractSqliteField(kind, msg);
      return new ConstraintViolationError(msg, {
        kind, table, ...(field !== undefined ? { field } : {}), cause: err,
      });
    }
    return err;
  }

  // pg-style SQLSTATE codes.
  if (code === "23505") return new ConstraintViolationError(msg, { kind: "unique", table, cause: err });
  if (code === "23503") return new ConstraintViolationError(msg, { kind: "foreign_key", table, cause: err });
  if (code === "23502") return new ConstraintViolationError(msg, { kind: "not_null", table, cause: err });
  if (code === "23514") return new ConstraintViolationError(msg, { kind: "check", table, cause: err });

  return err;
}

function sqliteConstraintKind(
  code: string | undefined,
  msg: string,
): "unique" | "foreign_key" | "not_null" | "check" | null {
  if (code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT_PRIMARYKEY") return "unique";
  if (code === "SQLITE_CONSTRAINT_FOREIGNKEY") return "foreign_key";
  if (code === "SQLITE_CONSTRAINT_NOTNULL") return "not_null";
  if (code === "SQLITE_CONSTRAINT_CHECK") return "check";
  if (code === "SQLITE_CONSTRAINT" || code === undefined) {
    if (msg.includes("UNIQUE constraint failed")) return "unique";
    if (msg.includes("FOREIGN KEY constraint failed")) return "foreign_key";
    if (msg.includes("NOT NULL constraint failed")) return "not_null";
    if (msg.includes("CHECK constraint failed")) return "check";
  }
  return null;
}

function extractSqliteField(kind: "unique" | "foreign_key" | "not_null" | "check", msg: string): string | undefined {
  const pattern = kind === "unique" ? /UNIQUE constraint failed: ([^\s,]+)/
    : kind === "not_null" ? /NOT NULL constraint failed: ([^\s,]+)/
    : null;
  if (!pattern) return undefined;
  const m = msg.match(pattern);
  return m ? m[1]?.split(".")[1] : undefined;
}
