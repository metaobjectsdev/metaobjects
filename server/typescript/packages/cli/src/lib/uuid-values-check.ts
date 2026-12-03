// `meta verify --uuid-values` — a read-only scan of the values already stored in every
// `field.uuid` column.
//
// 1.3.0 made the generated create and update schemas refuse a `field.uuid` value that is
// not the 8-4-4-4-12 hex shape, on every dialect. Postgres stores a uuid in a native
// `uuid` column, which could never hold anything else; SQLite and D1 store it as text and
// accepted any string. A project whose rows carry ids such as `"mbr1"` still reads them
// after the upgrade, but no client can write those values again. This scan finds them
// BEFORE the upgrade: per column, how many stored values are not canonical and a few of
// them. It never writes.
//
// The columns come from the schema builder `meta migrate` and `verify --db` use, so a
// table and column are named exactly as the database names them; the fields come from the
// loaded metadata, so only a `field.uuid` is checked (a `field.string @dbColumnType: uuid`
// has no write check to fall foul of). A `field.uuid` member of a value object stored as JSON
// is read inside its column, because the write check validates the value object's members too.

import {
  FIELD_ATTR_OBJECT_REF,
  FIELD_ATTR_STORAGE,
  FIELD_SUBTYPE_OBJECT,
  FIELD_SUBTYPE_UUID,
  OBJECT_ATTR_DISCRIMINATOR,
  STORAGE_FLATTENED,
  TYPE_OBJECT,
  isMetaObject,
  physicalNamingOf,
  refTarget,
  resolveColumnName,
  resolveFlattenedColumnName,
  type MetaData,
} from "@metaobjectsdev/metadata";
import { buildExpectedSchemaWithProvenance, qualifiedDbName, type SchemaBuildSettings } from "@metaobjectsdev/migrate-ts";

/** The canonical shape the 1.3 write check accepts: 8-4-4-4-12 hex digits, either case. */
export const CANONICAL_UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

/** How many distinct offending values a finding quotes. */
export const UUID_SAMPLE_LIMIT = 5;

/** One step into a JSON-stored value object: the member's key, and whether it holds a list. */
export interface UuidJsonStep {
  key: string;
  isArray: boolean;
}

/** One physical column that holds a `field.uuid` (a key, a foreign key or any other uuid field). */
export interface UuidColumn {
  schema?: string;
  table: string;
  column: string;
  /**
   * The column's stored value is a list: of uuids (`field.uuid @isArray`, each element checked),
   * or of value objects when `members` is not empty.
   */
  isArray: boolean;
  /**
   * The path to a `field.uuid` member inside a value object stored as JSON in this column, outermost
   * first; empty when the column stores the uuid itself.
   */
  members: UuidJsonStep[];
  /** Every field stored at this place, as `Object.field` (a TPH table can fold several). */
  fields: string[];
}

/** What the scan found in one column. */
export interface UuidColumnResult {
  table: string;
  column: string;
  /** Where inside the column's JSON the uuid member is read, such as `$[*].memberId`. */
  jsonPath?: string;
  fields: string[];
  /** `native`: the database column type guarantees canonical values, so it was not read. */
  status: "scanned" | "native" | "missing";
  nonCanonical: number;
  samples: string[];
}

/** Runs one read-only query and returns its rows. */
export type RowQuery = (sql: string) => Promise<Record<string, unknown>[]>;

/** The SQL family the scan speaks: Postgres, or SQLite (which D1 is). */
export type UuidScanDialect = "postgres" | "sqlite";

/**
 * Every governed table column that stores a `field.uuid`. `inScope` is the `migrate.scope`
 * predicate `verify --db` honours, so the scan reads the tables `meta migrate` owns and no
 * others. The schema is built for the dialect the scan reads, because the build refuses some
 * models on Postgres only (a CHECK name over 63 bytes, two CHECKs sharing one name).
 */
export function uuidColumnsOf(
  root: MetaData,
  settings: SchemaBuildSettings,
  dialect: UuidScanDialect,
  inScope?: (fqn: string) => boolean,
): UuidColumn[] {
  const built = buildExpectedSchemaWithProvenance(root, { ...settings, dialect });
  const strategy = physicalNamingOf(root).columns;

  // The table each table-owning object writes, keyed by its resolution key.
  const tableOf = new Map<string, { schema?: string; table: string; columns: Set<string> }>();
  for (const t of built.snapshot.tables) {
    const owner = built.provenance.get(qualifiedDbName(t));
    if (owner === undefined) continue;
    if (inScope !== undefined && !inScope(owner)) continue;
    tableOf.set(owner, {
      ...(t.schema !== undefined ? { schema: t.schema } : {}),
      table: t.name,
      columns: new Set(t.columns.map((c) => c.name)),
    });
  }

  const found = new Map<string, UuidColumn>();
  const add = (
    target: { schema?: string; table: string; columns: Set<string> },
    column: string,
    isArray: boolean,
    label: string,
    members: UuidJsonStep[],
  ): void => {
    // A column the schema builder does not emit (a derived field, a name this walk got
    // wrong) is not read: only what `meta migrate` creates is scanned.
    if (!target.columns.has(column)) return;
    const key = `${target.schema ?? ""}\u0000${target.table}\u0000${column}\u0000${jsonPathOf(isArray, members) ?? ""}`;
    const existing = found.get(key);
    if (existing !== undefined) {
      if (!existing.fields.includes(label)) existing.fields.push(label);
      return;
    }
    found.set(key, {
      ...(target.schema !== undefined ? { schema: target.schema } : {}),
      table: target.table,
      column,
      isArray,
      members,
      fields: [label],
    });
  };

  // A value object stored as JSON: each `field.uuid` member, and the members of a nested value
  // object, which the JSON holds inline. `seen` stops a value object that contains itself.
  const addJsonMembers = (
    target: { schema?: string; table: string; columns: Set<string> },
    column: string,
    isArray: boolean,
    vo: MetaData,
    steps: UuidJsonStep[],
    label: string,
    seen: ReadonlySet<MetaData>,
  ): void => {
    if (!isMetaObject(vo)) return;
    for (const member of vo.fields()) {
      if (member.isDerived()) continue;
      const path = [...steps, { key: member.name, isArray: member.resolvedIsArray() }];
      const memberLabel = `${label}.${member.name}`;
      if (member.subType === FIELD_SUBTYPE_UUID) {
        add(target, column, isArray, memberLabel, path);
      } else if (member.subType === FIELD_SUBTYPE_OBJECT) {
        const inner = refTarget(member, FIELD_ATTR_OBJECT_REF);
        if (inner === undefined || seen.has(inner)) continue;
        addJsonMembers(target, column, isArray, inner, path, memberLabel, new Set([...seen, inner]));
      }
    }
  };

  // ADR-0039: effective children of the root and effective fields of each object, so a
  // field inherited through `extends` is found where its table stores it.
  for (const obj of root.children()) {
    if (obj.type !== TYPE_OBJECT || !isMetaObject(obj) || obj.isAbstract) continue;
    const target = tableOf.get(obj.resolutionKey()) ?? tableOf.get(tphBaseKey(obj) ?? "");
    if (target === undefined) continue;
    for (const field of obj.fields()) {
      if (field.isDerived()) continue;
      const label = `${obj.name}.${field.name}`;
      if (field.subType === FIELD_SUBTYPE_UUID) {
        add(target, resolveColumnName(field, strategy), field.resolvedIsArray(), label, []);
      } else if (field.subType === FIELD_SUBTYPE_OBJECT) {
        const vo = refTarget(field, FIELD_ATTR_OBJECT_REF);
        if (vo === undefined || !isMetaObject(vo)) continue;
        // ADR-0039: resolving — @storage may be inherited via extends.
        if (field.attr(FIELD_ATTR_STORAGE) === STORAGE_FLATTENED) {
          for (const member of vo.fields()) {
            if (member.subType !== FIELD_SUBTYPE_UUID) continue;
            add(target, resolveFlattenedColumnName(field, member, strategy), member.resolvedIsArray(), `${label}.${member.name}`, []);
          }
        } else {
          // Any other storage keeps the whole value object in one JSON column.
          addJsonMembers(target, resolveColumnName(field, strategy), field.resolvedIsArray(), vo, [], label, new Set([vo]));
        }
      }
    }
  }
  const sortKey = (c: UuidColumn): string => `${c.schema ?? ""}.${c.table}.${c.column}${jsonPathOf(c.isArray, c.members) ?? ""}`;
  return [...found.values()].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
}

/** A member path as a JSON path (`$[*].memberId`), or undefined for a column storing the uuid itself. */
function jsonPathOf(isArray: boolean, members: readonly UuidJsonStep[]): string | undefined {
  if (members.length === 0) return undefined;
  return `$${isArray ? "[*]" : ""}${members.map((m) => `.${m.key}${m.isArray ? "[*]" : ""}`).join("")}`;
}

/**
 * The walk from a column to the uuid values a member path names: each `each` opens a list,
 * each `key` reads a member. The last step's list, if any, is left to the caller, which also
 * reports a value that should be a list and is not.
 */
type JsonOp = { op: "each" } | { op: "key"; key: string };

function jsonOps(col: UuidColumn): { ops: JsonOp[]; leafIsArray: boolean } {
  const ops: JsonOp[] = col.isArray ? [{ op: "each" }] : [];
  col.members.forEach((m, i) => {
    ops.push({ op: "key", key: m.key });
    if (m.isArray && i < col.members.length - 1) ops.push({ op: "each" });
  });
  return { ops, leafIsArray: col.members.at(-1)?.isArray ?? false };
}

/** The resolution key of the TPH discriminator base whose table `obj`'s rows live in. */
function tphBaseKey(obj: MetaData): string | undefined {
  let a = obj.superResolved;
  while (a !== undefined) {
    // ADR-0039 category 3: a super-resolution walk reads each ancestor's OWN @discriminator.
    if (a.ownAttr(OBJECT_ATTR_DISCRIMINATOR) !== undefined) return a.resolutionKey();
    a = a.superResolved;
  }
  return undefined;
}

const ident = (name: string): string => `"${name.replaceAll(`"`, `""`)}"`;
const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`;

/** SQLite has no regular expressions by default; GLOB with one class per digit is exact. */
const SQLITE_UUID_GLOB = [8, 4, 4, 4, 12].map((n) => "[0-9a-fA-F]".repeat(n)).join("-");

/** Scan every column; reads only, and never more than a count and a few samples per column. */
export async function scanUuidColumns(
  columns: readonly UuidColumn[],
  dialect: UuidScanDialect,
  query: RowQuery,
): Promise<UuidColumnResult[]> {
  const results: UuidColumnResult[] = [];
  for (const col of columns) {
    results.push(dialect === "postgres" ? await scanPostgres(col, query) : await scanSqlite(col, query));
  }
  return results;
}

function resultBase(col: UuidColumn): Pick<UuidColumnResult, "table" | "column" | "jsonPath" | "fields"> {
  const jsonPath = jsonPathOf(col.isArray, col.members);
  return { table: col.table, column: col.column, ...(jsonPath !== undefined ? { jsonPath } : {}), fields: col.fields };
}

async function scanSqlite(col: UuidColumn, query: RowQuery): Promise<UuidColumnResult> {
  const table = ident(col.table);
  const column = `${table}.${ident(col.column)}`;
  const base = resultBase(col);
  const exists = await query(`SELECT 1 AS ok FROM pragma_table_info(${literal(col.table)}) WHERE name = ${literal(col.column)}`);
  if (exists.length === 0) return { ...base, status: "missing", nonCanonical: 0, samples: [] };

  const notCanonical = (v: string, type: string): string =>
    `(${type} <> 'text' OR ${v} NOT GLOB ${literal(SQLITE_UUID_GLOB)})`;
  let offenders: string;
  if (col.members.length > 0) {
    offenders = sqliteMemberOffenders(col, table, column, notCanonical);
  } else if (col.isArray) {
    // An array column holds JSON text: each element of a well-formed array (a JSON null
    // element included, which the write check refuses), and the whole stored value when it
    // is not a JSON array at all.
    offenders = [
      `SELECT COALESCE(CAST(j.value AS TEXT), 'null') AS v FROM ${table}, json_each(${column}) AS j ` +
        `WHERE json_valid(${column}) AND json_type(${column}) = 'array' AND ${notCanonical("j.value", "j.type")}`,
      `SELECT CAST(${column} AS TEXT) AS v FROM ${table} ` +
        `WHERE ${column} IS NOT NULL AND (NOT json_valid(${column}) OR json_type(${column}) <> 'array')`,
    ].join(" UNION ALL ");
  } else {
    offenders = `SELECT CAST(${column} AS TEXT) AS v FROM ${table} WHERE ${column} IS NOT NULL AND ${notCanonical(column, `typeof(${column})`)}`;
  }
  return { ...base, status: "scanned", ...(await countAndSample(offenders, query)) };
}

/**
 * The uuid member a path names inside a JSON-stored value object, on SQLite. A stored value
 * that is not valid JSON, or not shaped as the path expects on the way down, holds no member to
 * read; an absent or null member is not a value the write check sees as a uuid.
 */
function sqliteMemberOffenders(
  col: UuidColumn,
  table: string,
  column: string,
  notCanonical: (v: string, type: string) => string,
): string {
  const from = [table];
  let v = `(CASE WHEN json_valid(${column}) THEN ${column} END)`;
  let t = `json_type(${v})`;
  const each = (): void => {
    const alias = `j${from.length}`;
    from.push(`json_each(CASE WHEN ${t} = 'array' THEN ${v} ELSE '[]' END) AS ${alias}`);
    v = `${alias}.value`;
    t = `${alias}.type`;
  };
  const { ops, leafIsArray } = jsonOps(col);
  for (const step of ops) {
    if (step.op === "each") {
      each();
    } else {
      const obj = `(CASE WHEN ${t} = 'object' THEN ${v} END)`;
      const path = literal(`$.${JSON.stringify(step.key)}`);
      v = `json_extract(${obj}, ${path})`;
      t = `json_type(${obj}, ${path})`;
    }
  }
  if (!leafIsArray) {
    return `SELECT CAST(${v} AS TEXT) AS v FROM ${from.join(", ")} WHERE ${t} <> 'null' AND ${notCanonical(v, t)}`;
  }
  const notAList = `SELECT CAST(${v} AS TEXT) AS v FROM ${from.join(", ")} WHERE ${t} NOT IN ('array', 'null')`;
  each();
  return `SELECT COALESCE(CAST(${v} AS TEXT), 'null') AS v FROM ${from.join(", ")} WHERE ${notCanonical(v, t)} UNION ALL ${notAList}`;
}

async function scanPostgres(col: UuidColumn, query: RowQuery): Promise<UuidColumnResult> {
  const base = resultBase(col);
  const schema = col.schema !== undefined ? literal(col.schema) : "current_schema()";
  const typeRows = await query(
    `SELECT udt_name FROM information_schema.columns WHERE table_schema = ${schema} ` +
      `AND table_name = ${literal(col.table)} AND column_name = ${literal(col.column)}`,
  );
  if (typeRows.length === 0) return { ...base, status: "missing", nonCanonical: 0, samples: [] };
  const udt = String(typeRows[0]?.udt_name ?? "");
  // A native uuid (or uuid[]) column holds nothing else: the database already guarantees it.
  if (col.members.length === 0 && (udt === "uuid" || udt === "_uuid")) {
    return { ...base, status: "native", nonCanonical: 0, samples: [] };
  }

  const table = col.schema !== undefined ? `${ident(col.schema)}.${ident(col.table)}` : ident(col.table);
  const column = `t.${ident(col.column)}`;
  const pattern = literal(CANONICAL_UUID_PATTERN);
  let offenders: string;
  if (col.members.length > 0 || (col.isArray && (udt === "jsonb" || udt === "json"))) {
    offenders = postgresJsonOffenders(col, `${table} AS t`, `${column}::jsonb`, pattern);
  } else if (col.isArray && udt.startsWith("_")) {
    // A null element counts: the write check refuses it.
    offenders = `SELECT COALESCE(e.v::text, 'null') AS v FROM ${table} AS t, unnest(${column}) AS e(v) WHERE e.v IS NULL OR e.v::text !~ ${pattern}`;
  } else {
    offenders = `SELECT ${column}::text AS v FROM ${table} AS t WHERE ${column} IS NOT NULL AND ${column}::text !~ ${pattern}`;
  }
  return { ...base, status: "scanned", ...(await countAndSample(offenders, query)) };
}

/**
 * The uuid values a JSON column holds, on Postgres: a list column's elements, or the member a
 * path names inside a value object. A JSON null element of a uuid list counts (the write check
 * refuses it), and so does a stored value that should be a list and is not; an absent or null
 * member does not.
 */
function postgresJsonOffenders(col: UuidColumn, from: string, start: string, pattern: string): string {
  const joins: string[] = [];
  let v = start;
  const each = (): void => {
    const alias = `e${joins.length}`;
    joins.push(`CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(${v}) = 'array' THEN ${v} ELSE '[]'::jsonb END) AS ${alias}(v)`);
    v = `${alias}.v`;
  };
  const { ops, leafIsArray } = col.members.length === 0 ? { ops: [], leafIsArray: true } : jsonOps(col);
  for (const step of ops) {
    if (step.op === "each") each();
    else v = `(${v} -> ${literal(step.key)})`;
  }
  const source = (): string => [from, ...joins].join(" ");
  const offending = (x: string): string => `(jsonb_typeof(${x}) <> 'string' OR ${x} #>> '{}' !~ ${pattern})`;
  if (!leafIsArray) {
    return `SELECT ${v} #>> '{}' AS v FROM ${source()} WHERE jsonb_typeof(${v}) <> 'null' AND ${offending(v)}`;
  }
  const notAList = `SELECT ${v}::text AS v FROM ${source()} WHERE jsonb_typeof(${v}) NOT IN ('array', 'null')`;
  each();
  return `SELECT COALESCE(${v} #>> '{}', 'null') AS v FROM ${source()} WHERE ${offending(v)} UNION ALL ${notAList}`;
}

async function countAndSample(
  offenders: string,
  query: RowQuery,
): Promise<{ nonCanonical: number; samples: string[] }> {
  const countRows = await query(`SELECT COUNT(*) AS n FROM (${offenders}) AS o`);
  const nonCanonical = Number(countRows[0]?.n ?? 0);
  if (nonCanonical === 0) return { nonCanonical, samples: [] };
  const sampleRows = await query(`SELECT DISTINCT o.v AS v FROM (${offenders}) AS o ORDER BY o.v LIMIT ${UUID_SAMPLE_LIMIT}`);
  return { nonCanonical, samples: sampleRows.map((r) => String(r.v)) };
}

/** A stored value as a finding quotes it: JSON-quoted, and cut short when it is long. */
export function quoteSample(value: string): string {
  const max = 60;
  return JSON.stringify(value.length > max ? `${value.slice(0, max)}…` : value);
}

/**
 * The printed report: one line per column, then the verdict. Exported for its test. `error` is
 * set when the database holds none of the columns, so nothing was read: most likely the wrong
 * database, and never a pass.
 */
export function uuidValuesReport(
  results: readonly UuidColumnResult[],
  displayUrl: string,
): { lines: string[]; failed: boolean; error?: string } {
  const lines: string[] = [];
  if (results.length === 0) {
    lines.push(`meta verify --uuid-values — no field.uuid column in ${displayUrl}'s governed tables; nothing to scan.`);
    return { lines, failed: false };
  }
  lines.push(`meta verify --uuid-values — ${results.length} field.uuid column(s) in ${displayUrl}:`);
  let offending = 0;
  let total = 0;
  for (const r of results) {
    const where = `  ${r.table}.${r.column}${r.jsonPath !== undefined ? ` ${r.jsonPath}` : ""} (${r.fields.join(", ")})`;
    if (r.status === "native") {
      lines.push(`${where}: native uuid column — the database only stores canonical uuids, not scanned`);
    } else if (r.status === "missing") {
      lines.push(`${where}: column not in the database — not scanned (meta verify --db reports schema drift)`);
    } else if (r.nonCanonical === 0) {
      lines.push(`${where}: every stored value is a canonical uuid`);
    } else {
      offending++;
      total += r.nonCanonical;
      lines.push(`${where}: ${r.nonCanonical} value(s) not a canonical uuid, e.g. ${r.samples.map(quoteSample).join(", ")}`);
    }
  }
  const missing = results.filter((r) => r.status === "missing").length;
  if (missing === results.length) {
    const error = `no field.uuid column found in ${displayUrl} — wrong database? None of the ${missing} column(s) exists there, so no value was read`;
    lines.push(`meta verify --uuid-values — ${error}.`);
    return { lines, failed: true, error };
  }
  const notScanned = missing > 0 ? ` ${missing} column(s) not in the database were not scanned.` : "";
  if (offending === 0) {
    lines.push(
      missing > 0
        ? `meta verify --uuid-values — every stored field.uuid value in the ${results.length - missing} column(s) present is canonical; the 1.3 uuid write check refuses none of them.${notScanned}`
        : "meta verify --uuid-values — every stored field.uuid value is canonical; the 1.3 uuid write check refuses none of them.",
    );
    return { lines, failed: false };
  }
  lines.push(
    `meta verify --uuid-values — ${total} stored value(s) in ${offending} column(s) are not canonical 8-4-4-4-12 uuids. ` +
      "The rows still read, but since 1.3.0 a create or update carrying such a value is refused (400 validation). " +
      "Rewrite each value to a canonical uuid (and every foreign key that points at it), or declare the field field.string if it never held uuids." +
      notScanned,
  );
  return { lines, failed: true };
}
