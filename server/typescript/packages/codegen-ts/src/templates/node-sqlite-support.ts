// node-sqlite-support.ts: the one module the generated `<Entity>.sqlite.ts` files share. It turns
// a declared value into what a SQLite column holds and back, builds the INSERT and UPDATE of a
// write, and compiles a list function's filter, sort and page. It is generated, so a project that
// uses it installs nothing: its only import is the `DatabaseSync` type.
//
// Every table and column name in the SQL comes from a table the generator wrote from the
// metadata. A name a caller sends is only ever a key looked up in that table, and every value is a
// bound parameter.
//
// The list rules are the ones the generated routes apply (runtime-ts `drizzle-fastify/`): the
// operators each field allows, the enum members, the nesting and IN limits, no leading wildcard,
// NULLs last ascending. Keep the two in step.

import { GENERATED_EDIT_NOTE, GENERATED_HEADER } from "../constants.js";
import { TsWriter } from "../writer/ts-writer.js";
import { UTC_TIMESTAMP_HELPER, writeUtcTimestampHelper } from "./date-time-regex.js";
import { writeIsoText, writeParseIso, writeUnits } from "./duration-wire-helper.js";

/** The support module's base name; every `<Entity>.sqlite.ts` imports it by a relative path. */
export const NODE_SQLITE_SUPPORT_MODULE = "node-sqlite-support";

/** `documents`: some table has a JSON column whose stored members have JSON names (`@jsonName`). */
export function renderNodeSqliteSupport(opts: { readonly documents?: boolean } = {}): string {
  const documents = opts.documents === true;
  const w = new TsWriter();
  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    "// What the generated *.sqlite.ts files share: values to and from SQLite, writes, and list queries.",
  );
  w.useType("DatabaseSync", "node:sqlite");
  writeTypes(w, documents);
  w.blank();
  writeUtcTimestampHelper(w);
  w.blank();
  writeUnits(w);
  w.blank();
  writeParseIso(w);
  w.blank();
  writeIsoText(w);
  writeCodecs(w, documents);
  if (documents) writeDocuments(w);
  writeStatements(w);
  writeListQuery(w);
  return w.toString();
}

function writeTypes(w: TsWriter, documents: boolean): void {
  w.blank();
  w.text(`
    /** How a column holds its declared value. */
    export type SqliteKind =
      | "text" | "integer" | "number" | "boolean" | "json" | "timestamp" | "decimal" | "duration" | "enum" | "enumArray";

  `);
  w.blank();
  w.block("export interface SqliteColumn {", () => {
    w.text(`
      /** The column's name in the database. */
      readonly name: string;
      readonly kind: SqliteKind;
      /** Refuse null on a write. */
      readonly notNull?: true;
      /** For a mapped enum: what the column stores for each member. */
      readonly stored?: Readonly<Record<string, string | number>>;
      /** Filled in on a write, whatever the caller sent. */
      readonly auto?: "uuid" | "increment" | "onCreate" | "onUpdate";
    `);
    if (!documents) return;
    w.line("/** For a JSON column whose stored members have other names than the fields. */");
    w.line("readonly document?: SqliteDocument;");
  });
  w.blank();
  if (documents) {
    w.text(`
    /** The JSON names of a stored document's fields, and of the documents in it. */
    export interface SqliteJsonNames {
      readonly fields: Readonly<Record<string, string>>;
      readonly nested?: Readonly<Record<string, SqliteDocument>>;
    }

    /** What a JSON column holds: one document or an array of them, or a map of them. */
    export interface SqliteDocument {
      readonly names: () => SqliteJsonNames;
      readonly map?: true;
    }
    `);
    w.blank();
  }
  w.text(`
    /** The columns of a table or view, by field name. */
    export type SqliteColumns = Readonly<Record<string, SqliteColumn>>;

    export interface SqliteTable {
      readonly name: string;
      readonly columns: SqliteColumns;
      /** The fields a create writes, and those of them it must be given. */
      readonly create: readonly string[];
      readonly required: readonly string[];
      /** The fields an update may change. */
      readonly update: readonly string[];
    }

    export interface SqliteListRules {
      readonly columns: SqliteColumns;
      /** The operators each filterable field takes, and its members when it is an enum. */
      readonly filter: Readonly<Record<string, { readonly ops: readonly string[]; readonly members?: readonly string[] }>>;
      /** The sortable fields, with the order used when a sort names none. */
      readonly sort: Readonly<Record<string, "asc" | "desc">>;
      /** The primary key's fields, which order rows whose sort values are equal. Empty for rows with no key. */
      readonly key: readonly string[];
      /** The largest limit a caller may ask for, or undefined for no upper limit. */
      readonly maxLimit?: number | undefined;
    }

    export type SqliteValue = string | number | bigint | null;
    export type SqliteRow = Record<string, unknown>;
    export type SqliteRowKey = SqliteValue | Readonly<Record<string, SqliteValue>>;
    export interface SqliteListOptions<K = SqliteRowKey> { readonly onBadRow?: ((key: K, error: unknown) => void) | undefined; }
    export interface SqliteUpsertOptions { readonly conflictWhere?: string | undefined; readonly updateWhere?: SqliteQuery | undefined; }

    /** A SQL fragment and the values bound to its placeholders. */
    export interface SqliteQuery {
      readonly sql: string;
      readonly params: readonly SqliteValue[];
    }

    const MAX_FILTER_DEPTH = 5;
    const MAX_IN_VALUES = 100;
    const INT64_MAX = BigInt("9223372036854775807");
    const DECIMAL = /^[-+]?(\\d+\\.?\\d*|\\.\\d+)(e[-+]?\\d+)?$/i;
  `);
}

/** The stored form of a JSON column's documents: JSON names in the database, field names in the code. */
function writeDocuments(w: TsWriter): void {
  w.blank();
  w.text(`
    function readDocument(column: SqliteColumn, value: unknown): unknown {
      const stored = JSON.parse(String(value)) as unknown;
      return column.document === undefined ? stored : renamed(column.document, stored, true);
    }

    function renamed(document: SqliteDocument, value: unknown, read: boolean): unknown {
      const each = (item: unknown): unknown => {
        if (Array.isArray(item)) return item.map(each);
        if (item === null || typeof item !== "object") return item;
        const names = document.names();
        const row = item as Record<string, unknown>;
        const out: Record<string, unknown> = {};
        for (const [field, json] of Object.entries(names.fields)) {
          const member = own(row, read ? json : field);
          if (member === undefined) continue;
          const nested = own(names.nested ?? {}, field);
          out[read ? field : json] = nested === undefined ? member : renamed(nested, member, read);
        }
        return out;
      };
      if (document.map !== true || value === null || typeof value !== "object" || Array.isArray(value)) return each(value);
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, each(item)]));
    }
  `);
}

function writeCodecs(w: TsWriter, documents: boolean): void {
  const stored = documents ? "column.document === undefined ? value : renamed(column.document, value, false)" : "value";
  const read = documents ? "readDocument(column, value)" : "JSON.parse(String(value)) as unknown";
  w.blank();
  w.text(`
    function own<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
      return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
    }

    function quoted(name: string): string {
      return '"' + name.replace(/"/g, '""') + '"';
    }

    function refuse(field: string, expected: string): never {
      throw new TypeError(field + ": expected " + expected);
    }

    function storedMember(column: SqliteColumn, field: string, member: unknown): string | number {
      const stored = typeof member === "string" ? own(column.stored ?? {}, member) : undefined;
      return stored ?? refuse(field, "one of " + Object.keys(column.stored ?? {}).join(", "));
    }

    function memberOf(column: SqliteColumn, field: string, value: unknown): string {
      const text = String(value);
      const entry = Object.entries(column.stored ?? {}).find(([, stored]) => String(stored) === text);
      if (entry === undefined) {
        throw new RangeError(field + ": the database holds " + text + ", which is no declared member");
      }
      return entry[0];
    }

    /** A declared value as its column stores it. */
    export function toSqlite(column: SqliteColumn, field: string, value: unknown): SqliteValue {
      if (value === null) {
        return column.notNull === true ? refuse(field, "a value, not null") : null;
      }
      switch (column.kind) {
        case "text":
          return typeof value === "string" ? value : refuse(field, "a string");
        case "timestamp":
          return typeof value === "string" ? ${UTC_TIMESTAMP_HELPER}(value) : refuse(field, "an ISO timestamp string");
        case "integer":
          return typeof value === "number" && Number.isSafeInteger(value) ? BigInt(value) : refuse(field, "a safe integer");
        case "number":
          return typeof value === "number" && Number.isFinite(value) ? value : refuse(field, "a finite number");
        case "boolean":
          return typeof value === "boolean" ? (value ? 1 : 0) : refuse(field, "a boolean");
        case "decimal": {
          const text = typeof value === "number" ? String(value) : value;
          if (typeof text !== "string" || !DECIMAL.test(text)) {
            return refuse(field, "a decimal number");
          }
          return text;
        }
        case "duration": {
          const micros = typeof value === "string" ? parseIso(value) : undefined;
          if (micros === undefined || micros > INT64_MAX || micros < -INT64_MAX) {
            return refuse(field, "an ISO-8601 duration");
          }
          return micros;
        }
        case "enum":
          return storedMember(column, field, value);
        case "enumArray":
          return Array.isArray(value)
            ? JSON.stringify(value.map((member) => (member === null ? null : storedMember(column, field, member))))
            : refuse(field, "an array");
        case "json":
          return JSON.stringify(${stored});
      }
    }

    function toNumber(field: string, value: unknown): number {
      const n = Number(value);
      if (typeof value === "bigint" && !Number.isSafeInteger(n)) {
        throw new RangeError(field + ": " + String(value) + " does not fit a JavaScript number exactly");
      }
      return n;
    }

    /** A NUMERIC column's value as decimal text: 15 significant digits, never an exponent. */
    function decimalText(value: unknown): string {
      if (typeof value !== "number") {
        return String(value);
      }
      const text = String(Number(value.toPrecision(15)));
      const [mantissa = "", exponent] = text.split("e");
      if (exponent === undefined) {
        return text;
      }
      const sign = mantissa.startsWith("-") ? "-" : "";
      const [whole = "", fraction = ""] = mantissa.replace("-", "").split(".");
      const digits = whole + fraction;
      const point = whole.length + Number(exponent);
      if (point <= 0) {
        return sign + "0." + "0".repeat(-point) + digits;
      }
      return sign + digits.padEnd(point, "0");
    }

    /** A column's value as the declared type has it. */
    export function fromSqlite(column: SqliteColumn, field: string, value: unknown): unknown {
      if (value === null || value === undefined) {
        return null;
      }
      switch (column.kind) {
        case "integer":
        case "number":
          return toNumber(field, value);
        case "boolean":
          return Number(value) === 1;
        case "decimal":
          return decimalText(value);
        case "duration":
          return isoText(BigInt(value as bigint));
        case "enum":
          return memberOf(column, field, value);
        case "enumArray":
          return (JSON.parse(String(value)) as unknown[]).map((v) => (v === null ? null : memberOf(column, field, v)));
        case "json":
          return ${read};
        default:
          return typeof value === "bigint" ? String(value) : value;
      }
    }

    /** A database row as the declared type: field names for column names, declared values for stored ones. */
    export function decodeRow<T>(columns: SqliteColumns, row: SqliteRow): T {
      const out: Record<string, unknown> = {};
      for (const [field, column] of Object.entries(columns)) {
        out[field] = fromSqlite(column, field, row[column.name]);
      }
      return out as T;
    }

    function readKeyValue(columns: SqliteColumns, field: string, row: SqliteRow): SqliteValue {
      const column = own(columns, field);
      const raw = column === undefined ? undefined : row[column.name];
      if (column === undefined || raw === null || raw === undefined) return null;
      try {
        const decoded = fromSqlite(column, field, raw);
        if (typeof decoded === "string" || typeof decoded === "number" || typeof decoded === "bigint") return decoded;
      } catch {
        // Key column itself failed to decode; report its raw stored value.
      }
      return typeof raw === "string" || typeof raw === "number" || typeof raw === "bigint" ? raw : String(raw);
    }

    function rowKey(rules: SqliteListRules, row: SqliteRow): SqliteRowKey {
      if (rules.key.length === 0) return null;
      if (rules.key.length === 1) return readKeyValue(rules.columns, rules.key[0]!, row);
      return Object.fromEntries(rules.key.map((field) => [field, readKeyValue(rules.columns, field, row)]));
    }

    /** Decode every row; with \`onBadRow\`, skip a row that fails to decode and report its key and error. */
    export function decodeRows<T, K = SqliteRowKey>(
      rules: SqliteListRules, rows: readonly SqliteRow[], decode: (row: SqliteRow) => T, onBadRow?: (key: K, error: unknown) => void,
    ): T[] {
      if (onBadRow === undefined) return rows.map(decode);
      if (typeof onBadRow !== "function") refuse("onBadRow", "a function");
      const out: T[] = [];
      for (const row of rows) {
        try { out.push(decode(row)); } catch (error) { onBadRow(rowKey(rules, row) as K, error); }
      }
      return out;
    }
  `);
}

function writeStatements(w: TsWriter): void {
  w.blank();
  w.text(`
    /** Every row of a query. Integers are read as bigint, so none is rounded before it is checked. */
    export function selectAll(db: DatabaseSync, query: SqliteQuery): SqliteRow[] {
      const statement = db.prepare(query.sql);
      statement.setReadBigInts(true);
      return statement.all(...query.params) as SqliteRow[];
    }

    /** The first row of a query, or undefined. */
    export function selectOne(db: DatabaseSync, query: SqliteQuery): SqliteRow | undefined {
      return selectAll(db, query)[0];
    }

    function returning(columns: SqliteColumns): string {
      return " RETURNING " + Object.values(columns).map((c) => quoted(c.name)).join(", ");
    }

    function columnOf(table: SqliteTable, field: string): SqliteColumn {
      return own(table.columns, field) ?? refuse(field, "a column of " + table.name);
    }

    function buildInsert(
      table: SqliteTable, input: Record<string, unknown>, now: string, preserve: boolean, preserveKey: boolean, upsert: boolean,
    ): { readonly names: string[]; readonly params: SqliteValue[] } {
      const names: string[] = [];
      const params: SqliteValue[] = [];
      for (const field of table.create) {
        const column = columnOf(table, field);
        let value = input[field];
        if (column.auto === "uuid" || column.auto === "increment") {
          if (!preserveKey && value !== undefined) refuse(field, "no value (generated on create; use the import insert to keep one)");
          if (value === undefined) { if (column.auto === "increment") continue; value = crypto.randomUUID(); }
        } else if (column.auto === "onUpdate" && upsert) {
          value = column.notNull === true ? now : null;
        } else if (column.auto !== undefined && (!preserve || value === undefined || value === null)) {
          value = now;
        }
        if (value === undefined) { if (table.required.includes(field)) refuse(field, "a value"); continue; }
        names.push(quoted(column.name));
        params.push(toSqlite(column, field, value));
      }
      return { names, params };
    }

    /** Insert the declared fields of \`data\` and return the stored row; \`preserve\` keeps timestamps and \`preserveKey\` keeps generated ids. */
    export function insertRow(db: DatabaseSync, table: SqliteTable, data: object, preserve = false, preserveKey = false): SqliteRow {
      const { names, params } = buildInsert(table, data as Record<string, unknown>, new Date().toISOString(), preserve, preserveKey, false);
      const values = names.length === 0 ? " DEFAULT VALUES" : " (" + names.join(", ") + ") VALUES (" + names.map(() => "?").join(", ") + ")";
      return selectOne(db, { sql: "INSERT INTO " + quoted(table.name) + values + returning(table.columns), params })!;
    }

    /** Insert \`data\` or update the row matching \`conflictFields\` via ON CONFLICT; \`onCreate\` runs on insert and \`onUpdate\` on update. */
    export function upsertRow(
      db: DatabaseSync, table: SqliteTable, data: object, conflictFields: readonly string[], opts?: SqliteUpsertOptions,
    ): SqliteRow {
      const input = data as Record<string, unknown>;
      for (const field of conflictFields) {
        columnOf(table, field);
        if (input[field] === undefined || input[field] === null) refuse(field, "a value");
      }
      const now = new Date().toISOString();
      const { names, params: insertParams } = buildInsert(table, input, now, false, false, true);
      const conflictSet = new Set(conflictFields);
      const sets: string[] = [];
      const updateParams: SqliteValue[] = [];
      for (const field of table.update) {
        if (conflictSet.has(field)) continue;
        const column = columnOf(table, field);
        const value = column.auto === "onUpdate" ? now : input[field];
        if (value === undefined) continue;
        sets.push(quoted(column.name) + " = ?");
        updateParams.push(column.auto === "onUpdate" ? now : toSqlite(column, field, value));
      }
      if (sets.length === 0) { const first = quoted(columnOf(table, conflictFields[0]!).name); sets.push(first + " = excluded." + first); }
      const values = " (" + names.join(", ") + ") VALUES (" + names.map(() => "?").join(", ") + ")";
      const conflictCols = conflictFields.map((f) => quoted(columnOf(table, f).name)).join(", ");
      const target = " ON CONFLICT (" + conflictCols + ")" + (opts?.conflictWhere === undefined ? "" : " WHERE " + opts.conflictWhere);
      const updateWhere = opts?.updateWhere;
      const updateClause = " DO UPDATE SET " + sets.join(", ") + (updateWhere === undefined ? "" : " WHERE " + updateWhere.sql);
      const row = selectOne(db, {
        sql: "INSERT INTO " + quoted(table.name) + values + target + updateClause + returning(table.columns),
        params: [...insertParams, ...updateParams, ...(updateWhere?.params ?? [])],
      });
      if (row === undefined) throw new RangeError(table.name + ": conflict on " + conflictFields.join(", ") + " matched a row outside this scope");
      return row;
    }

    /**
     * Set the declared fields of \`patch\` on the row \`where\` names. Undefined when no row matched,
     * and \`"unchanged"\` when the patch sets nothing.
     */
    export function updateRow(
      db: DatabaseSync,
      table: SqliteTable,
      patch: object,
      where: SqliteQuery,
    ): SqliteRow | "unchanged" | undefined {
      const input = patch as Record<string, unknown>;
      const sets: string[] = [];
      const params: SqliteValue[] = [];
      for (const field of table.update) {
        const column = columnOf(table, field);
        const value = column.auto === undefined ? input[field] : new Date().toISOString();
        if (value === undefined) {
          continue;
        }
        sets.push(quoted(column.name) + " = ?");
        params.push(toSqlite(column, field, value));
      }
      if (sets.length === 0) {
        return "unchanged";
      }
      return selectOne(db, {
        sql: "UPDATE " + quoted(table.name) + " SET " + sets.join(", ") + " WHERE " + where.sql + returning(table.columns),
        params: [...params, ...where.params],
      });
    }

    /** Delete what \`where\` names; true when a row was there. */
    export function deleteRow(db: DatabaseSync, table: SqliteTable, where: SqliteQuery): boolean {
      return Number(db.prepare("DELETE FROM " + quoted(table.name) + " WHERE " + where.sql).run(...where.params).changes) > 0;
    }

    /** \`column = ?\` for a field, or \`column IN (?, ...)\` for several values of it. */
    export function whereField(columns: SqliteColumns, field: string, ...values: readonly unknown[]): SqliteQuery {
      const column = own(columns, field) ?? refuse(field, "a declared field");
      return {
        sql: quoted(column.name) + (values.length === 1 ? " = ?" : " IN (" + values.map(() => "?").join(", ") + ")"),
        params: values.map((value) => toSqlite(column, field, value)),
      };
    }

    /** Both conditions at once. */
    export function whereBoth(a: SqliteQuery, b: SqliteQuery): SqliteQuery {
      return { sql: a.sql + " AND " + b.sql, params: [...a.params, ...b.params] };
    }
  `);
}

function writeListQuery(w: TsWriter): void {
  w.blank();
  w.text(`
    const COMPARISONS: Readonly<Record<string, string>> = { eq: "=", ne: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };

    /** A LIKE pattern as GLOB, which is case-sensitive on every SQLite connection. */
    function globOf(field: string, pattern: unknown): string {
      if (typeof pattern !== "string") {
        return refuse(field, "a pattern string");
      }
      if (pattern.startsWith("%")) {
        return refuse(field, "a pattern that does not start with %");
      }
      let out = "";
      for (let i = 0; i < pattern.length; i += 1) {
        const ch = pattern[i]!;
        if (ch === "\\\\") {
          const next = pattern[i + 1];
          if (next === "%" || next === "_" || next === "\\\\") {
            out += next;
            i += 1;
          } else {
            out += "\\\\";
          }
        } else if (ch === "%") {
          out += "*";
        } else if (ch === "_") {
          out += "?";
        } else if (ch === "*" || ch === "?" || ch === "[") {
          out += "[" + ch + "]";
        } else {
          out += ch;
        }
      }
      return out;
    }

    function operand(rules: SqliteListRules, field: string, column: SqliteColumn, value: unknown): SqliteValue {
      const members = own(rules.filter, field)?.members;
      if (members !== undefined && !(typeof value === "string" && members.includes(value))) {
        return refuse(field, "one of " + members.join(", "));
      }
      if (value === null || value === undefined) {
        return refuse(field, "a value (use isNull to match null)");
      }
      const bound = toSqlite(column, field, value);
      return column.kind === "decimal" ? Number(bound) : bound;
    }

    function fieldCondition(rules: SqliteListRules, field: string, test: unknown, params: SqliteValue[]): string[] {
      const rule = own(rules.filter, field);
      const column = own(rules.columns, field);
      if (rule === undefined || column === undefined) {
        throw new RangeError(field + ": not a filterable field");
      }
      const name = quoted(column.name);
      const tests = typeof test === "object" && test !== null && !Array.isArray(test) ? test : { eq: test };
      const out: string[] = [];
      for (const [op, value] of Object.entries(tests) as [string, unknown][]) {
        if (value === undefined) {
          continue;
        }
        if (!rule.ops.includes(op)) {
          throw new RangeError(field + ": the operator " + op + " is not one of " + rule.ops.join(", "));
        }
        const comparison = own(COMPARISONS, op);
        if (comparison !== undefined) {
          params.push(operand(rules, field, column, value));
          out.push(name + " " + comparison + " ?");
        } else if (op === "in") {
          if (!Array.isArray(value) || value.length > MAX_IN_VALUES) {
            return refuse(field, "an array of at most " + MAX_IN_VALUES + " values");
          }
          params.push(...value.map((v: unknown) => operand(rules, field, column, v)));
          out.push(name + " IN (" + value.map(() => "?").join(", ") + ")");
        } else if (op === "like") {
          params.push(globOf(field, value));
          out.push(name + " GLOB ?");
        } else if (op === "isNull") {
          if (typeof value !== "boolean") {
            return refuse(field, "true or false for isNull");
          }
          out.push(name + (value ? " IS NULL" : " IS NOT NULL"));
        } else {
          throw new RangeError(field + ": unknown operator " + op);
        }
      }
      return out;
    }

    function conditions(rules: SqliteListRules, filter: object, depth: number, params: SqliteValue[]): string[] {
      if (depth > MAX_FILTER_DEPTH) {
        throw new RangeError("filter: nested more than " + MAX_FILTER_DEPTH + " levels deep");
      }
      const out: string[] = [];
      for (const [key, value] of Object.entries(filter) as [string, unknown][]) {
        if (value === undefined || (depth === 0 && (key === "limit" || key === "offset" || key === "sort" || key === "onBadRow"))) {
          continue;
        }
        if (key !== "or" && key !== "and") {
          out.push(...fieldCondition(rules, key, value, params));
          continue;
        }
        if (!Array.isArray(value)) {
          return refuse(key, "an array of filters");
        }
        const branches: string[] = [];
        for (const branch of value as unknown[]) {
          if (typeof branch !== "object" || branch === null || Array.isArray(branch)) {
            return refuse(key, "an array of filters");
          }
          const parts = conditions(rules, branch, depth + 1, params);
          if (parts.length > 0) {
            branches.push("(" + parts.join(" AND ") + ")");
          }
        }
        if (branches.length > 0) {
          out.push("(" + branches.join(key === "or" ? " OR " : " AND ") + ")");
        }
      }
      return out;
    }

    function orderBy(rules: SqliteListRules, sort: unknown): string {
      const specs: string[] =
        sort === undefined
          ? []
          : typeof sort === "string"
            ? sort.split(",")
            : Array.isArray(sort) && sort.every((s) => typeof s === "string")
              ? sort
              : refuse("sort", "field:asc or field:desc");
      if (specs.length > 3) {
        throw new RangeError("sort: at most 3 keys are allowed");
      }
      const clauses: string[] = [];
      const seen = new Set<string>();
      for (const spec of specs) {
        const [field = "", order, ...rest] = spec.split(":");
        const fallback = own(rules.sort, field);
        const column = own(rules.columns, field);
        if (fallback === undefined || column === undefined) {
          throw new RangeError("sort: " + field + " is not a sortable field");
        }
        if (seen.has(field)) {
          throw new RangeError("sort: " + field + " is given twice");
        }
        const direction = (order ?? fallback).toLowerCase();
        if (rest.length > 0 || (direction !== "asc" && direction !== "desc")) {
          return refuse("sort", "field:asc or field:desc");
        }
        seen.add(field);
        clauses.push(quoted(column.name) + (direction === "asc" ? " ASC NULLS LAST" : " DESC NULLS FIRST"));
      }
      // Rows with equal sort values follow the primary key, so a page boundary never repeats or skips one.
      for (const k of rules.key) {
        if (!seen.has(k)) {
          clauses.push(quoted((own(rules.columns, k) ?? refuse(k, "a declared field")).name) + " ASC");
        }
      }
      return clauses.length === 0 ? "" : " ORDER BY " + clauses.join(", ");
    }

    function pageBound(name: string, value: unknown, max: number): bigint | undefined {
      if (value === undefined) {
        return undefined;
      }
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max) {
        return refuse(name, "a whole number from 0 to " + max);
      }
      return BigInt(value);
    }

    /** \`select\` with the filter, sort and page of \`opts\`, checked against \`rules\`; \`scope\` always applies. */
    export function listQuery(rules: SqliteListRules, select: string, opts: object = {}, scope?: SqliteQuery): SqliteQuery {
      const page = opts as { readonly limit?: unknown; readonly offset?: unknown; readonly sort?: unknown };
      const params: SqliteValue[] = [...(scope?.params ?? [])];
      const where = [...(scope === undefined ? [] : [scope.sql]), ...conditions(rules, opts, 0, params)];
      let sql = select + (where.length === 0 ? "" : " WHERE " + where.join(" AND ")) + orderBy(rules, page.sort);
      const limit = pageBound("limit", page.limit, rules.maxLimit ?? Number.MAX_SAFE_INTEGER);
      const offset = pageBound("offset", page.offset, Number.MAX_SAFE_INTEGER);
      if (limit !== undefined || offset !== undefined) {
        sql += " LIMIT ?";
        params.push(limit ?? BigInt(-1));
      }
      if (offset !== undefined) {
        sql += " OFFSET ?";
        params.push(offset);
      }
      return { sql, params };
    }

    /** Count rows of \`from\` matching the filter of \`opts\`, checked against \`rules\`; \`scope\` always applies. */
    export function countRows(db: DatabaseSync, rules: SqliteListRules, from: string, opts: object = {}, scope?: SqliteQuery): number {
      const params: SqliteValue[] = [...(scope?.params ?? [])];
      const where = [...(scope === undefined ? [] : [scope.sql]), ...conditions(rules, opts, 0, params)];
      const sql = "SELECT COUNT(*) AS n FROM " + quoted(from) + (where.length === 0 ? "" : " WHERE " + where.join(" AND "));
      return Number(selectOne(db, { sql, params })!["n"]);
    }
  `);
}
