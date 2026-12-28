// The script for a checked plan: renames, then rows, then deletes. Every statement leaves a
// second run nothing to change, and every statement that could lose somebody's data comes after
// a check that stops the whole transaction.

import type { Dialect } from "../types.js";
import { quoteIdent } from "../unique-duplicate-sql.js";
import { quoteText, renderLiteral } from "./literal.js";
import { sameTable, sqlTable, type RowsReference, type RowsTable } from "./model.js";
import {
  displayKey, isKeyValue, rowTargets,
  type GivenColumn, type KeyValue, type PlannedDelete, type PlannedEntity, type PlannedRow, type RowsPlan,
} from "./plan.js";

/** D1 takes a statement of at most 100 KB; every engine reads one of this size. */
const STATEMENT_BYTES = 80_000;
/** D1 stops at an expression 100 deep, and a chain of ORs is as deep as it is long. */
const COMPOSITE_KEYS = 50;
const DELETE_LINE = 100;

/** The value a key gives one of its columns. */
function keyColumnValue(key: KeyValue, column: string, dialect: Dialect): string {
  for (const [i, part] of key.key.parts.entries()) {
    const value = key.values[i]!;
    if (part.kind === "field") {
      if (part.column.column === column && !isKeyValue(value)) return renderLiteral(value.literal, dialect);
    } else {
      const at = part.reference.columns.indexOf(column);
      if (at >= 0 && isKeyValue(value)) return referenceValue(part.reference, at, value, dialect);
    }
  }
  throw new Error(`rows: no part of ${key.key.name} gives ${column}`);
}

/** Column `index` of a reference to the row `target`: known from its key, or looked up. */
export function referenceValue(ref: RowsReference, index: number, target: KeyValue, dialect: Dialect): string {
  const column = ref.targetColumns[index]!;
  return target.key.columns.includes(column)
    ? keyColumnValue(target, column, dialect)
    : `(SELECT ${quoteIdent(column)} FROM ${sqlTable(target.entity.table)} WHERE ${whereKey(target, dialect)})`;
}

/** The condition that finds the one row `key` names. */
export function whereKey(key: KeyValue, dialect: Dialect): string {
  return key.key.columns.map((c) => `${quoteIdent(c)} = ${keyColumnValue(key, c, dialect)}`).join(" AND ");
}

/** The key's column values, in key order, for a list of row values. */
export function keyColumnValues(key: KeyValue, dialect: Dialect): string {
  return key.key.columns.map((c) => keyColumnValue(key, c, dialect)).join(", ");
}

/** The condition that finds any of the rows, for keys of one entity. */
export function whereAnyKey(keys: readonly KeyValue[], dialect: Dialect): string {
  const first = keys[0]!;
  if (keys.length === 1) return whereKey(first, dialect);
  const columns = first.key.columns;
  return columns.length === 1
    ? `${quoteIdent(columns[0]!)} IN (${keys.map((k) => keyColumnValue(k, columns[0]!, dialect)).join(", ")})`
    : keys.map((k) => `(${whereKey(k, dialect)})`).join(" OR ");
}

export function givenValue(given: GivenColumn, dialect: Dialect): string {
  if (given.kind === "value") return renderLiteral(given.value.literal, dialect);
  return given.target === null ? "NULL" : referenceValue(given.reference, given.index, given.target, dialect);
}

/**
 * Stops the script, and with it the transaction, when `condition` holds.
 *
 * SQLite has no statement for this outside a trigger. `json_extract` with a path that is no path
 * raises an error that carries the path, and it is reached only when the WHERE holds: tried on
 * SQLite 3.37 and 3.54 and on D1's local runtime, where it also undoes the statements before it.
 */
function stopWhen(condition: string, message: string, dialect: Dialect): string {
  if (dialect !== "postgres") return `SELECT json_extract('{}', ${quoteText(message, dialect)}) WHERE ${condition};`;
  const body = ` BEGIN\n  IF ${condition} THEN\n    RAISE EXCEPTION ${quoteText(message.replace(/%/g, "%%"), dialect)};\n  END IF;\nEND `;
  let tag = "$$";
  for (let n = 1; body.includes(tag); n++) tag = `$rows${n}$`;
  return `DO ${tag}${body}${tag};`;
}

const tableName = (t: RowsTable): string => (t.schema === undefined ? t.name : `${t.schema}.${t.name}`);

function usesRow(ref: RowsReference, key: KeyValue, dialect: Dialect, except: readonly KeyValue[]): string {
  const columns = ref.columns.map(quoteIdent).join(", ");
  const left = ref.columns.length === 1 ? columns : `(${columns})`;
  // NULL in another row's key must not hide that row from the check.
  const others = except.length === 0 ? "" : ` AND NOT COALESCE(${whereAnyKey(except, dialect)}, FALSE)`;
  return `EXISTS (SELECT 1 FROM ${sqlTable(ref.table)} WHERE ${left} IN\n      (SELECT ${ref.targetColumns.map(quoteIdent).join(", ")} FROM ${sqlTable(key.entity.table)} WHERE ${whereKey(key, dialect)})${others})`;
}

function stillUses(ref: RowsReference, key: KeyValue): string {
  return `${tableName(ref.table)} still uses ${tableName(key.entity.table)} ${displayKey(key)}`;
}

function renames(plan: RowsPlan, e: PlannedEntity): string[] {
  const { dialect } = plan.model;
  const out: string[] = [];
  const table = sqlTable(e.entity.table);
  for (const row of e.rows) for (const old of row.oldKeys) {
    const changed = e.key.parts.flatMap((p) => (p.kind === "field" ? [p.column.column] : []))
      .filter((c) => keyColumnValue(old, c, dialect) !== keyColumnValue(row.key, c, dialect));
    out.push(stopWhen(
      `EXISTS (SELECT 1 FROM ${table} WHERE ${whereKey(old, dialect)})\n     AND EXISTS (SELECT 1 FROM ${table} WHERE ${whereKey(row.key, dialect)})`,
      `${tableName(e.entity.table)} has both ${displayKey(old)} and ${displayKey(row.key)}`,
      dialect,
    ));
    // A reference that holds the key itself, and not a generated id, moves with it or is left behind.
    const holders = plan.model.referencesTo(e.entity.table).filter((r) => r.targetColumns.some((c) => changed.includes(c)));
    const behind = (r: RowsReference): string => {
      const values = r.targetColumns.map((c) =>
        e.key.columns.includes(c) ? keyColumnValue(old, c, dialect)
        : `(SELECT ${quoteIdent(c)} FROM ${table} WHERE ${whereKey(r.followsUpdate ? row.key : old, dialect)})`);
      const where = r.columns.map((c, i) => `${quoteIdent(c)} = ${values[i]}`).join(" AND ");
      return stopWhen(`EXISTS (SELECT 1 FROM ${sqlTable(r.table)} WHERE ${where})`, stillUses(r, old), dialect);
    };
    out.push(...holders.filter((r) => !r.followsUpdate).map(behind));
    const set = changed.map((c) => `${quoteIdent(c)} = ${keyColumnValue(row.key, c, dialect)}`).join(", ");
    out.push(`UPDATE ${table} SET ${set} WHERE ${whereKey(old, dialect)};`);
    out.push(...holders.filter((r) => r.followsUpdate).map(behind));
  }
  return out;
}

/** A row a file points at and no script loads must be there, or the reference would be empty. */
function missingTargets(plan: RowsPlan, e: PlannedEntity, loading: ReadonlySet<string>): string[] {
  const { dialect } = plan.model;
  const planned = new Set(plan.entities.map((p) => p.entity.fqn));
  const out = new Map<string, string>();
  for (const row of e.rows) for (const { value, direct } of rowTargets(row)) {
    if (direct === undefined) continue;
    const { fqn, table } = value.entity;
    if (planned.has(fqn)) {
      if (loading.has(fqn)) continue;
      // The files hold it, so an earlier migration loaded it. The database refuses the insert when
      // it is gone all the same, unless the column takes NULL or no foreign key is there.
      const looksUp = direct.targetColumns.some((c) => !value.key.columns.includes(c));
      const takesNull = direct.columns.some((c) =>
        [...e.entity.columns.values()].find((x) => x.column === c)?.descriptor?.nullable !== false);
      if (looksUp ? !takesNull : direct.enforced) continue;
    }
    const where = whereKey(value, dialect);
    const id = JSON.stringify([fqn, where]);
    if (out.has(id)) continue;
    out.set(id, stopWhen(
      `NOT EXISTS (SELECT 1 FROM ${sqlTable(table)} WHERE ${where})`,
      `${e.name} ${displayKey(row.key)}: no ${tableName(table)} ${displayKey(value)}`,
      dialect,
    ));
  }
  return [...out.values()];
}

function insertStatement(e: PlannedEntity, columns: readonly string[], values: readonly string[]): string {
  const updated = e.once ? [] : columns.filter((c) => !e.key.columns.includes(c));
  const conflict = `ON CONFLICT (${e.key.columns.map(quoteIdent).join(", ")})`;
  const action = updated.length === 0
    ? `${conflict} DO NOTHING;`
    : `${conflict} DO UPDATE\n  SET ${updated.map((c) => `${quoteIdent(c)} = excluded.${quoteIdent(c)}`).join(",\n      ")};`;
  return `INSERT INTO ${sqlTable(e.entity.table)} (${columns.map(quoteIdent).join(", ")})\nVALUES ${values.join(",\n       ")}\n${action}`;
}

function inserts(plan: RowsPlan, e: PlannedEntity): string[] {
  const out: string[] = [];
  const groups = new Map<string, PlannedRow[]>();
  for (const row of [...e.rows].sort((a, b) => a.level - b.level)) {
    const id = JSON.stringify([row.level, ...row.given.keys()]);
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  for (const rows of groups.values()) {
    const columns = [...rows[0]!.given.keys()];
    let values: string[] = [];
    let size = 0;
    for (const row of rows) {
      const text = `(${[...row.given.values()].map((g) => givenValue(g, plan.model.dialect)).join(", ")})`;
      const bytes = Buffer.byteLength(text);
      if (values.length > 0 && size + bytes > STATEMENT_BYTES) {
        out.push(insertStatement(e, columns, values));
        values = [];
        size = 0;
      }
      values.push(text);
      size += bytes;
    }
    out.push(insertStatement(e, columns, values));
  }
  return out;
}

/** Keys in groups one statement can name. */
export function keyChunks<T extends { key: KeyValue }>(items: readonly T[], dialect: Dialect): T[][] {
  const out: T[][] = [];
  let chunk: T[] = [];
  let size = 0;
  for (const item of items) {
    const bytes = Buffer.byteLength(whereKey(item.key, dialect));
    const full = item.key.key.columns.length > 1 && chunk.length >= COMPOSITE_KEYS;
    if (chunk.length > 0 && (full || size + bytes > STATEMENT_BYTES)) { out.push(chunk); chunk = []; size = 0; }
    chunk.push(item);
    size += bytes;
  }
  if (chunk.length > 0) out.push(chunk);
  return out;
}

function deletes(plan: RowsPlan, e: PlannedEntity): string[] {
  if (e.deletes.length === 0) return [];
  const { dialect } = plan.model;
  const out: string[] = [];
  const table = sqlTable(e.entity.table);
  const doomed = e.deletes.map((d) => d.key);
  const references = plan.model.referencesTo(e.entity.table);
  const own = references.filter((r) => sameTable(r.table, e.entity.table));
  for (const key of doomed) for (const ref of references) {
    // Rows of the same list go together: a parent and its child may both be deleted.
    out.push(stopWhen(usesRow(ref, key, dialect, own.includes(ref) ? doomed : []), stillUses(ref, key), dialect));
  }
  const chunks: PlannedDelete[][] = keyChunks(e.deletes, dialect);
  const keysOf = (chunk: readonly PlannedDelete[]): string => whereAnyKey(chunk.map((d) => d.key), dialect);
  // The database may visit a parent before its child, and ON DELETE RESTRICT stops there.
  const byColumn = new Map([...e.entity.columns.values()].map((c) => [c.column, c]));
  const links = [...new Set(own.flatMap((r) => r.columns))]
    .filter((c) => byColumn.get(c)?.descriptor?.nullable === true && !e.key.columns.includes(c));
  if (doomed.length > 1 && links.length > 0) {
    for (const chunk of chunks) {
      out.push(`UPDATE ${table} SET ${links.map((c) => `${quoteIdent(c)} = NULL`).join(", ")} WHERE ${keysOf(chunk)};`);
    }
  }
  for (const chunk of chunks) {
    const where = keysOf(chunk);
    const line = `DELETE FROM ${table} WHERE ${where};`;
    out.push(line.length > DELETE_LINE && doomed.length === 1 ? `DELETE FROM ${table}\nWHERE ${where};` : line);
  }
  return out;
}

/** The statements for `loading`, the entities to write, in the one order that is safe. */
export function rowsStatements(plan: RowsPlan, loading: ReadonlySet<string> = new Set(plan.entities.map((e) => e.entity.fqn))): string[] {
  const entities = plan.entities.filter((e) => loading.has(e.entity.fqn));
  return [
    ...entities.flatMap((e) => renames(plan, e)),
    ...entities.flatMap((e) => [...missingTargets(plan, e, loading), ...inserts(plan, e)]),
    ...[...entities].reverse().flatMap((e) => deletes(plan, e)),
  ];
}
