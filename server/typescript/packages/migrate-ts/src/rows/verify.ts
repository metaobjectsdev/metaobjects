// Compares a database with the rows files, for `meta verify --db`. It only reads.

import {
  FIELD_ATTR_VALUES,
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_TIMESTAMP,
  isAppendOnly,
  storedEnumValue,
  type MetaField,
} from "@metaobjectsdev/metadata";
import { intValueMapOf } from "../expected-schema.js";
import { quoteIdent } from "../unique-duplicate-sql.js";
import { show } from "./encode.js";
import { deleteAdvice, type LineValue } from "./lines.js";
import { renderIsSame } from "./literal.js";
import { sqlTable } from "./model.js";
import {
  displayKey, isKeyValue, keyId, partRecord,
  type GivenColumn, type KeyValue, type PlannedEntity, type RowsPlan,
} from "./plan.js";
import { keyColumnValues, referenceValue, whereAnyKey, whereKey } from "./script.js";
import type { RecordValue } from "./types.js";

const PROBES = 50;
const PROBE_BYTES = 80_000;
const LISTED_ROWS = 20;

export interface RowsVerifyResult {
  /** A missing row, a different value, a deleted row that is still there. Any of them fails. */
  failures: string[];
  /** What matches, and what is there and in no file. */
  lines: string[];
}

export type RowsQuery = (sql: string) => Promise<readonly Record<string, unknown>[]>;

export interface VerifyRowsArgs {
  plan: RowsPlan;
  query: RowsQuery;
  /** The longest statement the database takes, in bytes. */
  maxStatementBytes: number;
}

export async function verifyRows({ plan, query, maxStatementBytes }: VerifyRowsArgs): Promise<RowsVerifyResult> {
  const result: RowsVerifyResult = { failures: [], lines: [] };
  for (const e of plan.entities) {
    try {
      const failures = await compare(plan, e, query);
      result.failures.push(...failures);
      if (failures.length === 0) result.lines.push(matchLine(e));
      result.lines.push(...notChecked(e), ...await undeclared(plan, e, query, maxStatementBytes));
    } catch (err) {
      result.failures.push(`${e.name}: its rows cannot be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return result;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function matchLine(e: PlannedEntity): string {
  const parts: string[] = [];
  if (e.rows.length > 0) {
    parts.push(e.once
      ? `${plural(e.rows.length, "row is", "rows are")} there (loaded once, values not checked)`
      : plural(e.rows.length, "row matches", "rows match"));
  }
  if (e.deletes.length > 0) parts.push(plural(e.deletes.length, "deleted row is gone", "deleted rows are gone"));
  const old = e.rows.flatMap((r) => r.oldKeys.map(displayKey));
  if (old.length > 0) parts.push(`no row is still called ${old.join(" or ")}`);
  return `${e.name}: ${parts.join(", ")}${e.files.length > 1 ? ` (${e.files.length} files)` : ""}`;
}

interface Probe { sql: string; read(mask: string | null): string[] }

const nameOf = (g: GivenColumn): string => (g.kind === "value" ? g.column.path : g.reference.name);

function shownValue(g: GivenColumn): string {
  const record: RecordValue = g.kind === "value" ? g.value.record : g.target === null ? null : partRecord(g.target);
  if (record === null) return "empty";
  if (g.kind === "reference") return displayKey(g.target!);
  return typeof record === "string" ? JSON.stringify(record) : show(record);
}

async function compare(plan: RowsPlan, e: PlannedEntity, query: RowsQuery): Promise<string[]> {
  const { dialect } = plan.model;
  const table = sqlTable(e.entity.table);
  const probes: Probe[] = [];
  const exists = (key: KeyValue): string => `(SELECT '1' FROM ${table} WHERE ${whereKey(key, dialect)})`;
  for (const row of e.rows) {
    const name = `${e.name} ${displayKey(row.key)}`;
    const checked = e.once ? [] : [...row.given].filter(([column]) => !e.key.columns.includes(column));
    const tests = checked.map(([column, g]) => {
      const same = g.kind === "value" ? renderIsSame(quoteIdent(column), g.value.literal, dialect)
        : g.target === null ? `${quoteIdent(column)} IS NULL`
        : `${quoteIdent(column)} = ${referenceValue(g.reference, g.index, g.target, dialect)}`;
      return ` || CASE WHEN ${same} THEN '1' ELSE '0' END`;
    });
    probes.push({
      sql: `(SELECT '1'${tests.join("")} FROM ${table} WHERE ${whereKey(row.key, dialect)})`,
      read: (mask) => (mask === null
        ? [`${name}: the row is missing`]
        : [...new Set(checked.flatMap(([, g], i) => (mask[i + 1] === "1" ? [] : [`${name}: ${nameOf(g)} is not ${shownValue(g)}`])))]),
    });
    for (const old of row.oldKeys) {
      probes.push({
        sql: exists(old),
        read: (mask) => (mask === null ? [] : [`${e.name} ${displayKey(old)}: is now called ${displayKey(row.key)}, but the old row is still there`]),
      });
    }
  }
  for (const d of e.deletes) {
    probes.push({ sql: exists(d.key), read: (mask) => (mask === null ? [] : [`${e.name} ${displayKey(d.key)}: must be deleted, but is still there`]) });
  }

  const failures: string[] = [];
  const run = async (batch: readonly Probe[]): Promise<void> => {
    if (batch.length === 0) return;
    const [found] = await query(`SELECT ${batch.map((p, i) => `${p.sql} AS "r${i}"`).join(",\n")}`);
    batch.forEach((p, i) => {
      const mask = found?.[`r${i}`];
      failures.push(...p.read(mask === null || mask === undefined ? null : String(mask)));
    });
  };
  let batch: Probe[] = [];
  let size = 0;
  for (const probe of probes) {
    const bytes = Buffer.byteLength(probe.sql);
    if (batch.length === PROBES || (batch.length > 0 && size + bytes > PROBE_BYTES)) { await run(batch); batch = []; size = 0; }
    batch.push(probe);
    size += bytes;
  }
  await run(batch);
  return failures;
}

function notChecked(e: PlannedEntity): string[] {
  const lines: string[] = [];
  const only = e.key.parts.length === 1 ? e.key.parts[0]! : undefined;
  if (only?.kind === "field" && only.column.field.subType === FIELD_SUBTYPE_ENUM) {
    // ADR-0039: resolving, @values may be inherited.
    const members = (only.column.field.attr(FIELD_ATTR_VALUES) as unknown[] | undefined) ?? [];
    const held = new Set([...e.rows, ...e.deletes].map((r) => (r.key.values[0] as { record: RecordValue }).record));
    for (const m of members) if (!held.has(m as string)) lines.push(`${e.name}: the value ${String(m)} has no row`);
  }
  if (e.once || e.rows.length === 0) return lines;
  const referenceOf = new Map(e.entity.references.flatMap((r) => r.columns.map((c) => [c, r.name] as const)));
  const names = new Map<string, string>();
  for (const c of e.entity.columns.values()) {
    if (c.autoSet || e.key.columns.includes(c.column) || e.entity.generatedKeyFields.includes(c.path)) continue;
    names.set(c.column, referenceOf.get(c.column) ?? c.path);
  }
  const somewhere = new Set(e.rows.flatMap((r) => [...r.given.keys()]));
  const say = (who: string, name: string): string => `${who}: ${name} is not in the file, so it is not checked`;
  const nowhere = new Set([...names].filter(([column]) => !somewhere.has(column)).map(([, name]) => name));
  for (const name of nowhere) lines.push(say(e.name, name));
  for (const row of e.rows) {
    const left = new Set([...names].filter(([column]) => somewhere.has(column) && !row.given.has(column)).map(([, name]) => name));
    for (const name of left) lines.push(say(`${e.name} ${displayKey(row.key)}`, name));
  }
  return lines;
}

/** One value of a key as a query reads it, and as a rows file writes it. */
interface Leaf { sql: string; field: MetaField }

/** The leaves of a key like `shape`, read from the row `alias`. */
function leaves(shape: KeyValue, alias: string, depth: number): Leaf[] {
  return shape.key.parts.flatMap((part, i): Leaf[] => {
    if (part.kind === "field") return [{ sql: `${alias}.${quoteIdent(part.column.column)}`, field: part.column.field }];
    const target = shape.values[i] as KeyValue;
    const inner = `t${depth + 1}`;
    const on = part.reference.targetColumns
      .map((c, n) => `${inner}.${quoteIdent(c)} = ${alias}.${quoteIdent(part.reference.columns[n]!)}`).join(" AND ");
    return leaves(target, inner, depth + 1)
      .map((leaf) => ({ ...leaf, sql: `(SELECT ${leaf.sql} FROM ${sqlTable(target.entity.table)} ${inner} WHERE ${on})` }));
  });
}

function decode(field: MetaField, value: string): LineValue {
  switch (field.subType) {
    case FIELD_SUBTYPE_INT:
    case FIELD_SUBTYPE_LONG:
    case FIELD_SUBTYPE_CURRENCY: return Number.isSafeInteger(Number(value)) ? Number(value) : BigInt(value);
    case FIELD_SUBTYPE_DOUBLE:
    case FIELD_SUBTYPE_FLOAT: return Number(value);
    case FIELD_SUBTYPE_BOOLEAN: return value === "1" || value.startsWith("t");
    case FIELD_SUBTYPE_TIMESTAMP: return value.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
    case FIELD_SUBTYPE_ENUM: {
      const members = (field.attr(FIELD_ATTR_VALUES) as string[] | undefined) ?? [];
      const ints = intValueMapOf(field);
      return members.find((m) => (ints !== undefined ? String(ints[m]) : storedEnumValue(field, m)) === value) ?? value;
    }
    default: return value;
  }
}

/** The key as a `delete:` line gives it, from the leaves in order. */
function fromLeaves(shape: KeyValue, values: LineValue[]): Record<string, LineValue> {
  return Object.fromEntries(shape.key.parts.map((part, i) => {
    if (part.kind === "field") return [part.name, values.shift()!];
    const inner = fromLeaves(shape.values[i] as KeyValue, values);
    const names = Object.keys(inner);
    return [part.name, names.length === 1 ? inner[names[0]!]! : inner];
  }));
}

async function undeclared(plan: RowsPlan, e: PlannedEntity, query: RowsQuery, maxBytes: number): Promise<string[]> {
  const { dialect } = plan.model;
  const known = new Map([...e.rows, ...e.deletes].map((r) => [r.id, r.key]));
  for (const row of e.rows) for (const old of row.oldKeys) known.set(keyId(old), old);
  const keys = [...known.values()];
  const shape = keys[0]!;
  const columns = leaves(shape, "t0", 0);
  const composite = e.key.columns.length > 1 && dialect !== "postgres";
  // A long chain of ORs is too deep for SQLite; its row values take a list.
  const inFiles = composite
    ? `(${e.key.columns.map(quoteIdent).join(", ")}) IN (VALUES ${keys.map((k) => `(${keyColumnValues(k, dialect)})`).join(", ")})`
    : whereAnyKey(keys, dialect);
  const where = `NOT COALESCE(${inFiles}, FALSE)`;
  const table = sqlTable(e.entity.table);
  const sql = `SELECT ${columns.map((c, i) => `CAST(${c.sql} AS TEXT) AS "k${i}"`).join(", ")}, (SELECT COUNT(*) FROM ${table} WHERE ${where}) AS "total" FROM ${table} t0 WHERE ${where} ORDER BY 1 LIMIT ${LISTED_ROWS}`;
  if (Buffer.byteLength(sql) > maxBytes) {
    return [`${e.name}: the file is too long for one query, so rows that are in no file are not listed`];
  }
  const found = await query(sql);
  const lines: string[] = [];
  for (const row of found) {
    const values = columns.map((c, i) => {
      const v = row[`k${i}`];
      return v === null || v === undefined ? null : decode(c.field, String(v));
    });
    if (values.includes(null)) continue; // no `delete:` line can name it
    const shown = values.map(String).join(" ");
    const advice = isAppendOnly(e.entity.object)
      ? "Its table is append-only, so the row stays there."
      : deleteAdvice(fromLeaves(shape, [...values]), e.format);
    lines.push(`${e.name}: the row ${shown} is in the database and in no file.\n${advice}`);
  }
  const total = Number(found[0]?.total ?? 0);
  if (total > LISTED_ROWS) lines.push(`${e.name}: ${total - LISTED_ROWS} more rows are in the database and in no file`);
  return lines;
}
