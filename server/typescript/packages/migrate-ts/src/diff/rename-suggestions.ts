// Which drop-column + add-column pairs in a change list could be a column the author
// RENAMED. A leaf module (it imports no diff hub and no error class) so the rename
// heuristic, the blocked-change error and the CLI's hint text can all read it without an
// import cycle.
//
// Why it exists: a rename the heuristic did not pair (the names are too far apart, e.g.
// `title` → `summary`) reaches the author as a BLOCKED drop plus an add in the same table.
// The permission that unblocks the drop — `allow.dropColumn` / `--allow drop-column` —
// "fixes" that by deleting the column and every value in it. The declared rename keeps the
// data. Every hint on this shape names the rename first, with the real names, so the
// data-losing option is never the only one on the page.

import type { Change, ColumnDescriptor, TableDescriptor } from "../types.js";
import { sqlTypeEquals } from "../sql-type.js";
import { columnDefaultsEqual } from "../column-default.js";
import { DEFAULT_DB_SCHEMA_POSTGRES } from "@metaobjectsdev/metadata";

/** A drop-column + add-column pair in one table that could be a rename. */
export interface ColumnRenameSuggestion {
  /** The table both columns belong to (its target database name — the new name when the table is renamed too). */
  table: string;
  schema?: string;
  /** The column being dropped (live database name). */
  from: string;
  /** The column being added (target database name). */
  to: string;
  /**
   * Set when the two sides also differ in shape. A declared rename of such a pair is
   * refused (one migration cannot rename and reshape a column), so the hint has to say
   * to rename first with the old shape declared.
   */
  shapeChange?: string;
}

/** A drop-table + create-table pair in one schema that could be a rename. */
export interface TableRenameSuggestion {
  schema?: string;
  /** The table being dropped (live database name). */
  from: string;
  /** The table being created (target database name). */
  to: string;
  /**
   * Drop+add column pairs between the dropped table and the created table, keyed by the
   * new table name (`to`) — what `--rename-column` expects when both change in one run.
   */
  columnRenames: ColumnRenameSuggestion[];
}

/** The first aspect other than the name in which a renamed column's two sides differ. */
export function shapeDifference(live: ColumnDescriptor | undefined, declared: ColumnDescriptor): string | undefined {
  if (live === undefined) return undefined;
  if (!sqlTypeEquals(live.sqlType, declared.sqlType)) {
    return `type (${live.sqlType.kind} → ${declared.sqlType.kind})`;
  }
  if (live.nullable !== declared.nullable) {
    return `nullability (${live.nullable ? "NULL" : "NOT NULL"} → ${declared.nullable ? "NULL" : "NOT NULL"})`;
  }
  if (!columnDefaultsEqual(live.default, declared.default)) return "default";
  if (live.identity !== declared.identity) {
    return `identity (${live.identity ?? "none"} → ${declared.identity ?? "none"})`;
  }
  return undefined;
}

/**
 * Pair each drop-column with at most one add-column in the same (schema, table), preferring
 * an add of the same shape. An add is never offered to two drops. Order follows `changes`.
 */
export function suggestColumnRenames(changes: readonly Change[]): ColumnRenameSuggestion[] {
  const keyOf = (table: string, schema: string | undefined): string =>
    `${schema ?? DEFAULT_DB_SCHEMA_POSTGRES}.${table}`;
  const addsByTable = new Map<string, Extract<Change, { kind: "add-column" }>[]>();
  for (const c of changes) {
    if (c.kind !== "add-column") continue;
    const k = keyOf(c.table, c.schema);
    const arr = addsByTable.get(k) ?? [];
    arr.push(c);
    addsByTable.set(k, arr);
  }

  const out: ColumnRenameSuggestion[] = [];
  for (const c of changes) {
    if (c.kind !== "drop-column") continue;
    const adds = addsByTable.get(keyOf(c.table, c.schema));
    if (adds === undefined || adds.length === 0) continue;
    const pick = adds.find((a) => shapeDifference(c.restore, a.column) === undefined) ?? adds[0]!;
    adds.splice(adds.indexOf(pick), 1);
    const shapeChange = shapeDifference(c.restore, pick.column);
    out.push({
      table: pick.table,
      ...(c.schema !== undefined ? { schema: c.schema } : {}),
      from: c.column,
      to: pick.column.name,
      ...(shapeChange !== undefined ? { shapeChange } : {}),
    });
  }
  return out;
}

/**
 * Pair columns present only in `fromCols` with columns present only in `toTable.columns`,
 * preferring pairs of the same shape. Uses exact column name membership and shape equality
 * (no spelling similarity). Each pair is keyed by `toTable.name` — the target database
 * table name that `--rename-column` requires when the table is renamed in the same run.
 */
export function pairTableColumnRenames(
  fromCols: readonly ColumnDescriptor[],
  toTable: TableDescriptor,
  schema?: string,
): ColumnRenameSuggestion[] {
  const newNames = new Set(toTable.columns.map((c) => c.name));
  const oldNames = new Set(fromCols.map((c) => c.name));
  const droppedCols = fromCols.filter((c) => !newNames.has(c.name));
  const remainingAdds = toTable.columns.filter((c) => !oldNames.has(c.name));
  const out: ColumnRenameSuggestion[] = [];
  for (const d of droppedCols) {
    if (remainingAdds.length === 0) break;
    const pick = remainingAdds.find((a) => shapeDifference(d, a) === undefined) ?? remainingAdds[0]!;
    remainingAdds.splice(remainingAdds.indexOf(pick), 1);
    const shapeChange = shapeDifference(d, pick);
    out.push({
      table: toTable.name,
      ...(schema !== undefined ? { schema } : {}),
      from: d.name,
      to: pick.name,
      ...(shapeChange !== undefined ? { shapeChange } : {}),
    });
  }
  return out;
}

function exactColumnOverlap(
  a: readonly ColumnDescriptor[],
  b: readonly ColumnDescriptor[],
): { shapeMatches: number; nameMatches: number } {
  const bByName = new Map(b.map((c) => [c.name, c]));
  let shapeMatches = 0;
  let nameMatches = 0;
  for (const col of a) {
    const other = bByName.get(col.name);
    if (other !== undefined) {
      nameMatches++;
      if (shapeDifference(col, other) === undefined) shapeMatches++;
    }
  }
  return { shapeMatches, nameMatches };
}

/**
 * Pair each drop-table with at most one create-table in the same schema, preferring the
 * create-table with the highest exact column overlap (by column name and shape, never by
 * spelling similarity). A create-table is never offered to two drops. Order follows `changes`.
 */
export function suggestTableRenames(changes: readonly Change[]): TableRenameSuggestion[] {
  const schemaOf = (s: string | undefined): string => s ?? DEFAULT_DB_SCHEMA_POSTGRES;
  const createsBySchema = new Map<string, Extract<Change, { kind: "create-table" }>[]>();
  for (const c of changes) {
    if (c.kind !== "create-table") continue;
    const k = schemaOf(c.schema ?? c.table.schema);
    const arr = createsBySchema.get(k) ?? [];
    arr.push(c);
    createsBySchema.set(k, arr);
  }

  const out: TableRenameSuggestion[] = [];
  for (const c of changes) {
    if (c.kind !== "drop-table") continue;
    const creates = createsBySchema.get(schemaOf(c.schema));
    if (creates === undefined || creates.length === 0) continue;
    let pick = creates[0]!;
    if (c.restore !== undefined && creates.length > 1) {
      let best = exactColumnOverlap(c.restore.columns, pick.table.columns);
      for (let i = 1; i < creates.length; i++) {
        const cand = creates[i]!;
        const score = exactColumnOverlap(c.restore.columns, cand.table.columns);
        if (
          score.shapeMatches > best.shapeMatches
          || (score.shapeMatches === best.shapeMatches && score.nameMatches > best.nameMatches)
        ) {
          best = score;
          pick = cand;
        }
      }
    }
    creates.splice(creates.indexOf(pick), 1);
    const schema = c.schema ?? pick.schema ?? pick.table.schema;
    const columnRenames = c.restore !== undefined
      ? pairTableColumnRenames(c.restore.columns, pick.table, schema)
      : [];
    out.push({
      ...(schema !== undefined ? { schema } : {}),
      from: c.table,
      to: pick.table.name,
      columnRenames,
    });
  }
  return out;
}
