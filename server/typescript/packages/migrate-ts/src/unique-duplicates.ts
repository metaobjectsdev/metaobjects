// Read-only pre-check for existing duplicate keys before creating a unique index.
//
// Runs against a live Postgres or SQLite database before migration SQL is written or
// applied, for every unique `add-index` targeting an existing table. Never prints the
// duplicated key values themselves (they may be personal data in a build log): reports
// the index, table, filter, duplicated key count, primary keys of up to 5 offending rows,
// and the exact SELECT the author can run to inspect them all.

import { sql, type Kysely } from "kysely";
import { DEFAULT_DB_SCHEMA_POSTGRES } from "@metaobjectsdev/metadata";
import { renameExprIdentifiers } from "./check-expr-compare.js";
import { qualifiedDbName } from "./qualified-name.js";
import { schemaSpread } from "./schema-spread.js";
import type { Change, SchemaSnapshot, TableDescriptor } from "./types.js";

/** Maximum number of offending-row primary keys reported per unique index. */
export const UNIQUE_DUPLICATE_SAMPLE_LIMIT = 5;

export interface UniqueIndexDuplicateViolation {
  table: string;
  schema?: string;
  index: string;
  where?: string;
  /** Number of distinct duplicated keys (groups with COUNT(*) > 1). */
  duplicateKeyCount: number;
  /** Primary keys of up to 5 offending rows (never the duplicated values themselves). */
  samplePrimaryKeys: string[];
  /** Exact read-only SELECT the author can run to inspect all offending rows. */
  inspectSql: string;
}

function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

function formatTableRef(table: string, schema: string | undefined, dialect: "postgres" | "sqlite"): string {
  if (dialect === "postgres" && schema !== undefined && schema !== DEFAULT_DB_SCHEMA_POSTGRES) {
    return `${quoteIdent(schema)}.${quoteIdent(table)}`;
  }
  return quoteIdent(table);
}

/**
 * Split a comma-separated index `@expr` key list at depth 0 (outside parens and quotes),
 * stripping any trailing ASC/DESC/NULLS ordering modifier from each key item so each item
 * is a valid SQL value expression for `PARTITION BY`, `GROUP BY`, and `IS NOT NULL`.
 */
export function splitIndexKeyExpressions(expr: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  const n = expr.length;
  while (i < n) {
    const ch = expr[i]!;
    if (ch === "'" || ch === '"') {
      i++;
      while (i < n) {
        if (expr[i] === ch) {
          if (expr[i + 1] === ch) { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    else if (ch === "," && depth === 0) {
      const piece = stripKeyOrdering(expr.slice(start, i));
      if (piece.length > 0) items.push(piece);
      start = i + 1;
    }
    i++;
  }
  const tail = stripKeyOrdering(expr.slice(start));
  if (tail.length > 0) items.push(tail);
  return items;
}

function stripKeyOrdering(item: string): string {
  return item
    .trim()
    .replace(/\s+(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?$/i, "")
    .replace(/\s+NULLS\s+(?:FIRST|LAST)$/i, "")
    .trim();
}

function keyExpressionsOf(
  columns: readonly string[],
  expr: string | undefined,
  resolveColumn?: (col: string) => string,
): string[] {
  if (expr !== undefined) return splitIndexKeyExpressions(expr);
  return columns.map((c) => quoteIdent(resolveColumn ? resolveColumn(c) : c));
}

function duplicateFilterWhereSql(keyExprs: readonly string[], where: string | undefined): string {
  const parts: string[] = [];
  if (where !== undefined) parts.push(`(${where})`);
  // Postgres (default NULLS DISTINCT) and SQLite both treat NULL key parts as distinct,
  // so only rows where every key expression is non-null can conflict.
  for (const k of keyExprs) parts.push(`(${k}) IS NOT NULL`);
  return parts.join(" AND ");
}

/**
 * Exact read-only SELECT returning every offending row for a unique index (columns or `@expr`,
 * with optional partial-index `where`). Works identically on Postgres and SQLite.
 */
export function uniqueIndexDuplicateSelectSql(
  tableRef: string,
  columns: readonly string[],
  expr: string | undefined,
  where: string | undefined,
): string {
  const keys = keyExpressionsOf(columns, expr);
  const whereSql = duplicateFilterWhereSql(keys, where);
  return (
    `SELECT * FROM (` +
    `SELECT *, COUNT(*) OVER (PARTITION BY ${keys.join(", ")}) AS _dup_count ` +
    `FROM ${tableRef} WHERE ${whereSql}` +
    `) AS _dups WHERE _dup_count > 1;`
  );
}

function isMissingColumnError(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  if (code === "42703") return true; // Postgres undefined_column
  const msg = err instanceof Error ? err.message : String(err);
  return /no such column|column .* does not exist/i.test(msg);
}

/**
 * Inspect a live Postgres or SQLite database for existing rows that would violate any
 * unique `add-index` in `changes` targeting an existing table. Read-only.
 */
export async function findUniqueIndexDuplicates(
  db: Kysely<Record<string, unknown>>,
  dialect: "postgres" | "sqlite",
  changes: readonly Change[],
  actual: SchemaSnapshot,
): Promise<UniqueIndexDuplicateViolation[]> {
  const renamedTables = new Map<string, string>();
  const renamedColumns = new Map<string, Map<string, string>>();
  const addedColumns = new Map<string, Set<string>>();

  for (const c of changes) {
    if (c.kind === "rename-table") {
      renamedTables.set(qualifiedDbName({ name: c.to, schema: c.schema }), c.from);
    } else if (c.kind === "rename-column") {
      const id = qualifiedDbName({ name: c.table, schema: c.schema });
      let m = renamedColumns.get(id);
      if (m === undefined) { m = new Map(); renamedColumns.set(id, m); }
      m.set(c.to, c.from);
    } else if (c.kind === "add-column") {
      const id = qualifiedDbName({ name: c.table, schema: c.schema });
      let s = addedColumns.get(id);
      if (s === undefined) { s = new Set(); addedColumns.set(id, s); }
      s.add(c.column.name);
    }
  }

  const actualById = new Map<string, TableDescriptor>(
    actual.tables.map((t) => [qualifiedDbName(t), t] as const),
  );
  const violations: UniqueIndexDuplicateViolation[] = [];

  for (const c of changes) {
    if (c.kind !== "add-index" || !c.index.unique || c.carriedByRename === true) continue;
    const targetId = qualifiedDbName({ name: c.table, schema: c.schema });
    const liveTableName = renamedTables.get(targetId) ?? c.table;
    const liveTable = actualById.get(qualifiedDbName({ name: liveTableName, schema: c.schema }));
    if (liveTable === undefined) continue; // brand-new table — no existing rows

    const colRenames = renamedColumns.get(targetId);
    const liveColNames = new Set(liveTable.columns.map((col) => col.name));
    const tableAddedCols = addedColumns.get(targetId);

    const resolveLiveCol = (col: string): string => colRenames?.get(col) ?? col;
    if (c.index.expr === undefined) {
      if (c.index.columns.length === 0) continue;
      if (c.index.columns.some((col) => !liveColNames.has(resolveLiveCol(col)))) continue;
    }

    const liveExpr = c.index.expr !== undefined && colRenames !== undefined
      ? renameExprIdentifiers(c.index.expr, colRenames)
      : c.index.expr;
    const liveWhere = c.index.where !== undefined && colRenames !== undefined
      ? renameExprIdentifiers(c.index.where, colRenames)
      : c.index.where;

    const keys = keyExpressionsOf(c.index.columns, liveExpr, resolveLiveCol);
    if (keys.length === 0) continue;

    const tableRef = formatTableRef(liveTableName, c.schema, dialect);
    const whereSql = duplicateFilterWhereSql(keys, liveWhere);
    const groupBy = keys.join(", ");

    let duplicateKeyCount = 0;
    try {
      const countRes = await sql.raw<{ duplicate_keys: string | number }>(
        `SELECT COUNT(*) AS duplicate_keys FROM (` +
        `SELECT 1 FROM ${tableRef} WHERE ${whereSql} GROUP BY ${groupBy} HAVING COUNT(*) > 1` +
        `) AS _dups`,
      ).execute(db);
      duplicateKeyCount = Number(countRes.rows[0]?.duplicate_keys ?? 0);
    } catch (err) {
      // An @expr or @where referencing a column newly added in this same migration cannot be
      // queried on the pre-migration table; skip cleanly rather than failing with column-not-found.
      if (tableAddedCols !== undefined && tableAddedCols.size > 0 && isMissingColumnError(err)) continue;
      throw err;
    }

    if (duplicateKeyCount === 0) continue;

    const samplePrimaryKeys = await sampleOffendingPrimaryKeys(
      db, dialect, tableRef, liveTable.primaryKey, groupBy, whereSql,
    );
    const liveColumns = c.index.columns.map(resolveLiveCol);
    const inspectSql = uniqueIndexDuplicateSelectSql(tableRef, liveColumns, liveExpr, liveWhere);

    violations.push({
      table: liveTableName,
      ...schemaSpread(c.schema),
      index: c.index.name,
      ...(liveWhere !== undefined ? { where: liveWhere } : {}),
      duplicateKeyCount,
      samplePrimaryKeys,
      inspectSql,
    });
  }

  return violations;
}

async function sampleOffendingPrimaryKeys(
  db: Kysely<Record<string, unknown>>,
  dialect: "postgres" | "sqlite",
  tableRef: string,
  primaryKey: readonly string[],
  partitionBy: string,
  whereSql: string,
): Promise<string[]> {
  if (primaryKey.length > 0) {
    const innerSelect = primaryKey.map((col, i) => `${quoteIdent(col)} AS _pk_${i}`).join(", ");
    const outerCols = primaryKey.map((_, i) => `_pk_${i}`).join(", ");
    const res = await sql.raw<Record<string, unknown>>(
      `SELECT ${outerCols} FROM (` +
      `SELECT ${innerSelect}, COUNT(*) OVER (PARTITION BY ${partitionBy}) AS _dup_count ` +
      `FROM ${tableRef} WHERE ${whereSql}` +
      `) AS _offending WHERE _dup_count > 1 ORDER BY ${outerCols} LIMIT ${UNIQUE_DUPLICATE_SAMPLE_LIMIT}`,
    ).execute(db);
    return res.rows.map((row) =>
      primaryKey.length === 1
        ? `${primaryKey[0]}=${String(row._pk_0)}`
        : `(${primaryKey.map((col, i) => `${col}=${String(row[`_pk_${i}`])}`).join(", ")})`,
    );
  }

  // Fallback for a table without a declared primary key.
  const fallbackExpr = dialect === "postgres" ? "ctid::text AS _pk_0" : "rowid AS _pk_0";
  const fallbackLabel = dialect === "postgres" ? "ctid" : "rowid";
  try {
    const res = await sql.raw<Record<string, unknown>>(
      `SELECT _pk_0 FROM (` +
      `SELECT ${fallbackExpr}, COUNT(*) OVER (PARTITION BY ${partitionBy}) AS _dup_count ` +
      `FROM ${tableRef} WHERE ${whereSql}` +
      `) AS _offending WHERE _dup_count > 1 ORDER BY _pk_0 LIMIT ${UNIQUE_DUPLICATE_SAMPLE_LIMIT}`,
    ).execute(db);
    return res.rows.map((row) => `${fallbackLabel}=${String(row._pk_0)}`);
  } catch {
    return [];
  }
}

/**
 * Format duplicate-key violations for CLI output. Never prints duplicated values — only the
 * index, table, filter, duplicated key count, sample primary keys, and the exact SELECT.
 */
export function formatUniqueDuplicateError(violations: readonly UniqueIndexDuplicateViolation[]): string {
  return violations
    .map((v) => {
      const qualified = v.schema !== undefined && v.schema !== DEFAULT_DB_SCHEMA_POSTGRES
        ? `${v.schema}.${v.table}`
        : v.table;
      const filter = v.where !== undefined ? ` (WHERE ${v.where})` : "";
      const pks = v.samplePrimaryKeys.length > 0
        ? `; offending row(s): ${v.samplePrimaryKeys.join(", ")}`
        : "";
      return (
        `cannot create unique index "${v.index}" on "${qualified}"${filter}: ` +
        `found ${v.duplicateKeyCount} duplicated key(s)${pks}.\n` +
        `  Run to inspect all offending rows:\n` +
        `    ${v.inspectSql}`
      );
    })
    .join("\n");
}
