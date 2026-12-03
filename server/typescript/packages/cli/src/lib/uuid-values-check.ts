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
// has no write check to fall foul of).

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

/** One physical column that holds a `field.uuid` (a key, a foreign key or any other uuid field). */
export interface UuidColumn {
  schema?: string;
  table: string;
  column: string;
  /** `field.uuid @isArray`: the column holds a list, each element checked. */
  isArray: boolean;
  /** Every field stored in this column, as `Object.field` (a TPH table can fold several). */
  fields: string[];
}

/** What the scan found in one column. */
export interface UuidColumnResult {
  table: string;
  column: string;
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
 * others. The schema is built for Postgres only to name things: table and column names do
 * not depend on the dialect, and the Postgres build refuses nothing SQLite accepts here.
 */
export function uuidColumnsOf(
  root: MetaData,
  settings: SchemaBuildSettings,
  inScope?: (fqn: string) => boolean,
): UuidColumn[] {
  const built = buildExpectedSchemaWithProvenance(root, { ...settings, dialect: "postgres" });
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
  ): void => {
    // A column the schema builder does not emit (a derived field, a name this walk got
    // wrong) is not read: only what `meta migrate` creates is scanned.
    if (!target.columns.has(column)) return;
    const key = `${target.schema ?? ""}\u0000${target.table}\u0000${column}`;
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
      fields: [label],
    });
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
        add(target, resolveColumnName(field, strategy), field.resolvedIsArray(), label);
      } else if (
        field.subType === FIELD_SUBTYPE_OBJECT &&
        // ADR-0039: resolving — @storage may be inherited via extends.
        field.attr(FIELD_ATTR_STORAGE) === STORAGE_FLATTENED
      ) {
        const vo = refTarget(field, FIELD_ATTR_OBJECT_REF);
        if (vo === undefined || !isMetaObject(vo)) continue;
        for (const member of vo.fields()) {
          if (member.subType !== FIELD_SUBTYPE_UUID) continue;
          add(target, resolveFlattenedColumnName(field, member, strategy), member.resolvedIsArray(), `${label}.${member.name}`);
        }
      }
    }
  }
  return [...found.values()].sort((a, b) =>
    `${a.schema ?? ""}.${a.table}.${a.column}`.localeCompare(`${b.schema ?? ""}.${b.table}.${b.column}`));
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

async function scanSqlite(col: UuidColumn, query: RowQuery): Promise<UuidColumnResult> {
  const table = ident(col.table);
  const column = `${table}.${ident(col.column)}`;
  const base = { table: col.table, column: col.column, fields: col.fields };
  const exists = await query(`SELECT 1 AS ok FROM pragma_table_info(${literal(col.table)}) WHERE name = ${literal(col.column)}`);
  if (exists.length === 0) return { ...base, status: "missing", nonCanonical: 0, samples: [] };

  const notCanonical = (v: string, type: string): string =>
    `(${type} <> 'text' OR ${v} NOT GLOB ${literal(SQLITE_UUID_GLOB)})`;
  // A scalar column: each non-null value. An array column holds JSON text: each element
  // of a well-formed array, and the whole stored value when it is not a JSON array at all.
  const offenders = col.isArray
    ? [
        `SELECT CAST(j.value AS TEXT) AS v FROM ${table}, json_each(${column}) AS j ` +
          `WHERE json_valid(${column}) AND json_type(${column}) = 'array' AND j.value IS NOT NULL AND ${notCanonical("j.value", "j.type")}`,
        `SELECT CAST(${column} AS TEXT) AS v FROM ${table} ` +
          `WHERE ${column} IS NOT NULL AND (NOT json_valid(${column}) OR json_type(${column}) <> 'array')`,
      ].join(" UNION ALL ")
    : `SELECT CAST(${column} AS TEXT) AS v FROM ${table} WHERE ${column} IS NOT NULL AND ${notCanonical(column, `typeof(${column})`)}`;
  return { ...base, status: "scanned", ...(await countAndSample(offenders, query)) };
}

async function scanPostgres(col: UuidColumn, query: RowQuery): Promise<UuidColumnResult> {
  const base = { table: col.table, column: col.column, fields: col.fields };
  const schema = col.schema !== undefined ? literal(col.schema) : "current_schema()";
  const typeRows = await query(
    `SELECT udt_name FROM information_schema.columns WHERE table_schema = ${schema} ` +
      `AND table_name = ${literal(col.table)} AND column_name = ${literal(col.column)}`,
  );
  if (typeRows.length === 0) return { ...base, status: "missing", nonCanonical: 0, samples: [] };
  const udt = String(typeRows[0]?.udt_name ?? "");
  // A native uuid (or uuid[]) column holds nothing else: the database already guarantees it.
  if (udt === "uuid" || udt === "_uuid") return { ...base, status: "native", nonCanonical: 0, samples: [] };

  const table = col.schema !== undefined ? `${ident(col.schema)}.${ident(col.table)}` : ident(col.table);
  const column = `t.${ident(col.column)}`;
  const pattern = literal(CANONICAL_UUID_PATTERN);
  let offenders: string;
  if (col.isArray && udt.startsWith("_")) {
    offenders = `SELECT e.v::text AS v FROM ${table} AS t, unnest(${column}) AS e(v) WHERE e.v IS NOT NULL AND e.v::text !~ ${pattern}`;
  } else if (col.isArray && (udt === "jsonb" || udt === "json")) {
    offenders = `SELECT e.v AS v FROM ${table} AS t, jsonb_array_elements_text(${column}::jsonb) AS e(v) ` +
      `WHERE jsonb_typeof(${column}::jsonb) = 'array' AND e.v IS NOT NULL AND e.v !~ ${pattern}`;
  } else {
    offenders = `SELECT ${column}::text AS v FROM ${table} AS t WHERE ${column} IS NOT NULL AND ${column}::text !~ ${pattern}`;
  }
  return { ...base, status: "scanned", ...(await countAndSample(offenders, query)) };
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

/** The printed report: one line per column, then the verdict. Exported for its test. */
export function uuidValuesReport(results: readonly UuidColumnResult[], displayUrl: string): { lines: string[]; failed: boolean } {
  const lines: string[] = [];
  if (results.length === 0) {
    lines.push(`meta verify --uuid-values — no field.uuid column in ${displayUrl}'s governed tables; nothing to scan.`);
    return { lines, failed: false };
  }
  lines.push(`meta verify --uuid-values — ${results.length} field.uuid column(s) in ${displayUrl}:`);
  let offending = 0;
  let total = 0;
  for (const r of results) {
    const where = `  ${r.table}.${r.column} (${r.fields.join(", ")})`;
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
  if (offending === 0) {
    lines.push("meta verify --uuid-values — every stored field.uuid value is canonical; the 1.3 uuid write check refuses none of them.");
    return { lines, failed: false };
  }
  lines.push(
    `meta verify --uuid-values — ${total} stored value(s) in ${offending} column(s) are not canonical 8-4-4-4-12 uuids. ` +
      "The rows still read, but since 1.3.0 a create or update carrying such a value is refused (400 validation). " +
      "Rewrite each value to a canonical uuid (and every foreign key that points at it), or declare the field field.string if it never held uuids.",
  );
  return { lines, failed: true };
}
