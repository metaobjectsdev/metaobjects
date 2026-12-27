import type {
  PersistenceDriver, SelectSpec, CountSpec, InsertSpec, InsertManySpec, ExactColumn,
  UpdateSpec, UpdateManySpec, DeleteSpec, DeleteManySpec, WhereClause, Row, CompareOp, Operand,
} from "../persistence-driver.js";
import { readMarkerAsText, toMarkerValue, type MarkerKind } from "../drizzle-fastify/list-marker.js";
import { ConstraintViolationError } from "../errors.js";
import { parseDurationLiteral } from "../duration-wire.js";

export interface InMemoryDriverOptions {
  /** Initial table data: { tableName: Row[] }, in the stored form the driver writes (a
   *  `field.duration` is a bigint microsecond count; a wire-form string such as `"PT1H"` is
   *  compared with a stored value as a span, but two seeded strings compare as text). */
  seed?: Record<string, Row[]>;
  /** Per-table PK field names (used to detect collisions + auto-increment). Default: ["id"]. */
  pkFields?: Record<string, string[]>;
  /** Auto-increment counter starting value per table. Default: 1 + max existing PK. */
  startCounters?: Record<string, number>;
}

interface State {
  // Outer key: table name. Inner key: pk values joined by REF_PK_SEPARATOR (",").
  tables: Map<string, Map<string, Row>>;
  pkFields: Map<string, string[]>;
  counters: Map<string, number>;
}

export function inMemoryDriver(opts: InMemoryDriverOptions = {}): PersistenceDriver {
  const state = createState(opts);
  return makeDriver(state);
}

function createState(opts: InMemoryDriverOptions): State {
  const tables = new Map<string, Map<string, Row>>();
  const pkFields = new Map<string, string[]>();
  const counters = new Map<string, number>();

  for (const [tableName, rows] of Object.entries(opts.seed ?? {})) {
    const pk = opts.pkFields?.[tableName] ?? ["id"];
    pkFields.set(tableName, pk);
    const map = new Map<string, Row>();
    let maxNumericPk = 0;
    for (const row of rows) {
      const key = pkKey(row, pk);
      map.set(key, structuredClone(row));
      const v = row[pk[0]!];
      if (typeof v === "number" && v > maxNumericPk) maxNumericPk = v;
    }
    tables.set(tableName, map);
    counters.set(tableName, opts.startCounters?.[tableName] ?? maxNumericPk + 1);
  }

  return { tables, pkFields, counters };
}

function makeDriver(state: State): PersistenceDriver {
  const ensureTable = (table: string): Map<string, Row> => {
    let t = state.tables.get(table);
    if (!t) {
      t = new Map();
      state.tables.set(table, t);
      state.pkFields.set(table, ["id"]);
      state.counters.set(table, 1);
    }
    return t;
  };

  const ensurePk = (table: string): string[] => {
    let pk = state.pkFields.get(table);
    if (!pk) {
      pk = ["id"];
      state.pkFields.set(table, pk);
    }
    return pk;
  };

  return {
    dialect: "memory",

    async selectOne(spec) {
      const rows = await this.selectMany({ ...spec, limit: 1 });
      return rows[0] ?? null;
    },

    async selectMany(spec) {
      const t = state.tables.get(spec.table);
      if (!t) return [];
      let rows = [...t.values()].filter((r) => matchesWhere(r, spec.where));
      if (spec.orderBy) {
        for (const ob of [...spec.orderBy].reverse()) {
          rows.sort((a, b) => compareForSort(a[ob.column], b[ob.column], ob.textCase) * (ob.direction === "asc" ? 1 : -1));
        }
      }
      if (spec.offset) rows = rows.slice(spec.offset);
      if (spec.limit !== undefined) rows = rows.slice(0, spec.limit);
      return rows.map((r) => projectColumns(r, spec.columns, spec.exact));
    },

    async count(spec) {
      const t = state.tables.get(spec.table);
      if (!t) return 0;
      return [...t.values()].filter((r) => matchesWhere(r, spec.where)).length;
    },

    async insert(spec) {
      const t = ensureTable(spec.table);
      const pk = ensurePk(spec.table);
      const row = { ...spec.values };
      for (const f of pk) {
        if (row[f] === undefined || row[f] === null) {
          if (pk.length !== 1) {
            throw new ConstraintViolationError(
              `Composite PK requires all values; missing ${f}`, { kind: "not_null", table: spec.table, field: f },
            );
          }
          const next = state.counters.get(spec.table) ?? 1;
          row[f] = next;
          state.counters.set(spec.table, next + 1);
        }
      }
      const key = pkKey(row, pk);
      if (t.has(key)) {
        throw new ConstraintViolationError(
          `Unique violation on ${spec.table} PK ${key}`, { kind: "unique", table: spec.table, field: pk[0]! },
        );
      }
      t.set(key, structuredClone(row));
      return projectColumns(row, spec.returning);
    },

    async insertMany(spec) {
      const out: Row[] = [];
      for (const values of spec.rows) {
        out.push(await this.insert({ table: spec.table, values, returning: spec.returning }));
      }
      return out;
    },

    async update(spec) {
      const t = state.tables.get(spec.table);
      if (!t) return null;
      const matches = [...t.entries()].filter(([, r]) => matchesWhere(r, spec.where));
      if (matches.length === 0) return null;
      const [key, row] = matches[0]!;
      const updated = { ...row, ...spec.values };
      t.set(key, structuredClone(updated));
      return projectColumns(updated, spec.returning);
    },

    async updateMany(spec) {
      const t = state.tables.get(spec.table);
      if (!t) return 0;
      let n = 0;
      for (const [key, row] of t.entries()) {
        if (!matchesWhere(row, spec.where)) continue;
        t.set(key, structuredClone({ ...row, ...spec.values }));
        n++;
      }
      return n;
    },

    async delete(spec) {
      return this.deleteMany(spec);
    },

    async deleteMany(spec) {
      const t = state.tables.get(spec.table);
      if (!t) return 0;
      const keysToDelete = [...t.entries()].filter(([, r]) => matchesWhere(r, spec.where)).map(([k]) => k);
      for (const k of keysToDelete) t.delete(k);
      return keysToDelete.length;
    },

    async transaction(fn) {
      const snapshot = snapshotState(state);
      try {
        return await fn(this);
      } catch (err) {
        restoreState(state, snapshot);
        throw err;
      }
    },
  };
}

function projectColumns(row: Row, columns: string[], exact?: readonly ExactColumn[]): Row {
  const out: Row = columns.length === 0 ? { ...row } : {};
  if (columns.length > 0) {
    for (const c of columns) {
      if (c in row) out[c] = row[c];
    }
  }
  if (exact) {
    for (const ex of exact) {
      const v = row[ex.column];
      if (v === null || v === undefined) {
        out[ex.alias] = null;
      } else {
        out[ex.alias] = readMarkerAsText(ex.kind, "memory") ? String(v) : toMarkerValue(v);
      }
    }
  }
  return out;
}

function pkKey(row: Row, pkFields: string[]): string {
  return pkFields.map((f) => String(row[f])).join(",");
}

function matchesWhere(row: Row, where?: WhereClause): boolean {
  if (!where) return true;
  return truth(row, where) === true;
}

/**
 * SQL's three-valued truth of `where` on `row`: null is unknown. A comparison with a NULL operand
 * is unknown, NOT keeps unknown unknown, AND is false if any part is false, OR true if any is
 * true, and only a true row matches — so a negated guard condition never matches a NULL row, as
 * on a real engine. The column-and-value kinds keep their historical two-valued answers.
 */
function truth(row: Row, where: WhereClause): boolean | null {
  switch (where.kind) {
    case "eq":
      return sameValue(row[where.column], where.value);
    case "ne":
      return !sameValue(row[where.column], where.value);
    case "gt":
      return compareValues(row[where.column], where.value) > 0;
    case "gte":
      return compareValues(row[where.column], where.value) >= 0;
    case "lt":
      return compareValues(row[where.column], where.value) < 0;
    case "lte":
      return compareValues(row[where.column], where.value) <= 0;
    case "in":
      return where.values.some((v) => sameValue(row[where.column], v));
    case "like":
      return likeMatch(row[where.column], where.pattern, true);
    case "ilike": {
      // ASCII case folding, as SQLite's LIKE does; `?search=` keeps its own unescaped matching.
      const v = row[where.column];
      return typeof v === "string" && likeMatch(foldAscii(v), foldAscii(where.pattern), false);
    }
    case "isNull": {
      const isNull = row[where.column] === null || row[where.column] === undefined;
      return where.not ? !isNull : isNull;
    }
    case "and": {
      const parts = where.clauses.map((c) => truth(row, c));
      return parts.includes(false) ? false : parts.includes(null) ? null : true;
    }
    case "or": {
      const parts = where.clauses.map((c) => truth(row, c));
      return parts.includes(true) ? true : parts.includes(null) ? null : false;
    }
    case "not": {
      const t = truth(row, where.clause);
      return t === null ? null : !t;
    }
    case "compare": {
      const a = operandValue(row, where.left);
      const b = operandValue(row, where.right);
      if (a === null || b === null) return null;
      const textCase = ("column" in where.left ? where.left.textCase : "value" in where.left ? where.left.textCase : undefined)
        ?? ("column" in where.right ? where.right.textCase : "value" in where.right ? where.right.textCase : undefined);
      const exactKind = ("value" in where.left ? where.left.exact : undefined)
        ?? ("value" in where.right ? where.right.exact : undefined);
      if (textCase !== undefined) {
        const c = compareTextCase(String(a), String(b), textCase);
        return where.op === "eq" ? c === 0 : where.op === "ne" ? c !== 0 : where.op === "gt" ? c > 0 : where.op === "gte" ? c >= 0 : where.op === "lt" ? c < 0 : c <= 0;
      }
      if (where.op === "eq") return exactKind === "decimal" ? compareDecimalText(String(a), String(b)) === 0 : sameValue(a, b);
      if (where.op === "ne") return exactKind === "decimal" ? compareDecimalText(String(a), String(b)) !== 0 : !sameValue(a, b);
      const c = exactKind === "decimal" ? compareDecimalText(String(a), String(b)) : compareValues(a, b);
      return where.op === "gt" ? c > 0 : where.op === "gte" ? c >= 0 : where.op === "lt" ? c < 0 : c <= 0;
    }
    case "nullTest": {
      const isNull = operandValue(row, where.operand) === null;
      return where.not ? !isNull : isNull;
    }
    default: {
      const exhaustive: never = where;
      throw new Error(`Unhandled WhereClause kind: ${JSON.stringify(exhaustive)}`);
    }
  }
}

/** An operand's value on `row`; NULL (and an absent column) is null. */
function operandValue(row: Row, o: Operand): unknown {
  if ("column" in o) return row[o.column] ?? null;
  if ("value" in o) return coerceExactMemoryValue(o.value, o.exact);
  for (const x of o.coalesce) {
    const v = operandValue(row, x);
    if (v !== null) return v;
  }
  return null;
}

function coerceExactMemoryValue(v: unknown, exact: MarkerKind | undefined): unknown {
  if (exact === undefined || v === null || typeof v !== "string") return v;
  switch (exact) {
    case "boolean": return v === "true" || v === "1";
    case "smallint":
    case "integer":
    case "float": return Number(v);
    case "bigint": return /^-?\d+$/.test(v) ? BigInt(v) : Number(v);
    default: return v;
  }
}

/** Exact signed comparison of two canonical decimal strings (no double rounding). */
function compareDecimalText(a: string, b: string): number {
  const pa = parseDecimalParts(a);
  const pb = parseDecimalParts(b);
  if (pa.neg !== pb.neg) return pa.neg ? -1 : 1;
  const sign = pa.neg ? -1 : 1;
  if (pa.int.length !== pb.int.length) return (pa.int.length < pb.int.length ? -1 : 1) * sign;
  if (pa.int !== pb.int) return (pa.int < pb.int ? -1 : 1) * sign;
  const len = Math.max(pa.frac.length, pb.frac.length);
  const fa = pa.frac.padEnd(len, "0");
  const fb = pb.frac.padEnd(len, "0");
  return fa === fb ? 0 : (fa < fb ? -1 : 1) * sign;
}

function parseDecimalParts(s: string): { neg: boolean; int: string; frac: string } {
  const neg = s.startsWith("-");
  const body = neg ? s.slice(1) : s;
  const [rawInt = "0", rawFrac = ""] = body.split(".");
  const int = rawInt.replace(/^0+(?=\d)/, "");
  const frac = rawFrac.replace(/0+$/, "");
  const zero = int === "0" && frac === "";
  return { neg: zero ? false : neg, int, frac };
}

function compareTextCase(a: string, b: string, textCase: "insensitive" | "sensitive"): number {
  const x = textCase === "insensitive" ? foldAscii(a) : a;
  const y = textCase === "insensitive" ? foldAscii(b) : b;
  return x < y ? -1 : x > y ? 1 : 0;
}

// Sort order: nulls are larger than any value, as in the SQL drivers (ASC last, DESC first).
function compareForSort(a: unknown, b: unknown, textCase?: "insensitive" | "sensitive"): number {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull || bNull) return aNull === bNull ? 0 : aNull ? 1 : -1;
  if (textCase !== undefined) return compareTextCase(String(a), String(b), textCase);
  return compareValues(a, b);
}

/**
 * A duration is written as a bigint microsecond count, but a row seeded through
 * `InMemoryDriverOptions.seed` may hold it in its wire form (`"PT1H"`). When one side is a bigint
 * and the other a duration string, compare the string's microseconds.
 */
function asComparable(a: unknown, b: unknown): [unknown, unknown] {
  if (typeof a === "bigint" && typeof b === "string") return [a, parseDurationLiteral(b) ?? b];
  if (typeof b === "bigint" && typeof a === "string") return [parseDurationLiteral(a) ?? a, b];
  return [a, b];
}

function sameValue(a: unknown, b: unknown): boolean {
  const [x, y] = asComparable(a, b);
  if (typeof x === "bigint" && typeof y === "number" && Number.isInteger(y)) return x === BigInt(y);
  if (typeof y === "bigint" && typeof x === "number" && Number.isInteger(x)) return BigInt(x) === y;
  return x === y;
}

function compareValues(left: unknown, right: unknown): number {
  const [a, b] = asComparable(left, right);
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  // A duration is held as a bigint microsecond count; compare it as a number, never as text.
  if ((typeof a === "bigint" || typeof a === "number") && (typeof b === "bigint" || typeof b === "number")) {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  return String(a).localeCompare(String(b));
}

function foldAscii(s: string): string {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

// SQL LIKE: % → .*, _ → ., case-sensitive. When `escape` is true (the `like` operator),
// a backslash escapes `%`, `_`, or `\`; any other backslash (including trailing) is literal.
function likeMatch(value: unknown, pattern: string, escape = true): boolean {
  if (typeof value !== "string") return false;
  let body = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (escape && ch === "\\") {
      const next = pattern[i + 1];
      if (next === "%" || next === "_" || next === "\\") {
        body += next === "\\" ? "\\\\" : next;
        i += 1;
        continue;
      }
      body += "\\\\";
      continue;
    }
    if (ch === "%") body += ".*";
    else if (ch === "_") body += ".";
    else body += ch.replace(/[.+*?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + body + "$", "s").test(value);
}

function snapshotState(state: State): State {
  return {
    tables: new Map([...state.tables.entries()].map(([t, m]) => [t, new Map([...m.entries()].map(([k, r]) => [k, structuredClone(r)]))])),
    pkFields: new Map(state.pkFields),
    counters: new Map(state.counters),
  };
}

function restoreState(state: State, snapshot: State): void {
  state.tables.clear();
  for (const [t, m] of snapshot.tables.entries()) state.tables.set(t, m);
  state.pkFields.clear();
  for (const [k, v] of snapshot.pkFields.entries()) state.pkFields.set(k, v);
  state.counters.clear();
  for (const [k, v] of snapshot.counters.entries()) state.counters.set(k, v);
}
