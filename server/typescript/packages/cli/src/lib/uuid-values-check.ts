// `meta verify --uuid-values` — a read-only scan of the values already stored wherever the model
// types a value `field.uuid`.
//
// 1.3.0 made the generated create and update schemas refuse a `field.uuid` value that is not the
// 8-4-4-4-12 hex shape, on every dialect. Postgres stores a uuid in a native `uuid` column, which
// could never hold anything else; SQLite and D1 store it as text and accepted any string. A
// project whose rows carry ids such as `"mbr1"` still reads them after the upgrade, but no client
// can write those values again. This scan finds them BEFORE the upgrade: per place, how many
// stored values are not canonical and a few of them. It never writes.
//
// What to read is one enumeration. The tables and columns come from `storedTablesOf`, the layout
// `meta migrate` builds its columns from, so the scan and the schema cannot disagree about which
// column holds a field. Every table the model stores rows in is read: `@unmanaged` tables and
// tables outside `migrate.scope` included, because the write check applies to them and reading
// changes nothing. Inside a column, the walk follows the nesting the write schema validates: a
// uuid, a list of uuids, a value object's members, a list of value objects, a map of value objects.
//
// Every place ends in one status, and the run claims all-clear only when every place was read.

import {
  FIELD_ATTR_OBJECT_REF,
  FIELD_SUBTYPE_MAP,
  FIELD_SUBTYPE_OBJECT,
  FIELD_SUBTYPE_UUID,
  isMetaObject,
  refTarget,
  type MetaData,
  type MetaField,
  type MetaObject,
} from "@metaobjectsdev/metadata";
import { storedTablesOf, type StoredField } from "@metaobjectsdev/migrate-ts";

/** The canonical shape the 1.3 write check accepts: 8-4-4-4-12 hex digits, either case. */
export const CANONICAL_UUID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

/** How many distinct offending values a finding quotes. */
export const UUID_SAMPLE_LIMIT = 5;

/** One step from a column's stored value down to a uuid inside it. */
export type UuidStep =
  | { kind: "member"; key: string } // a value object's member
  | { kind: "elements" } // each element of a JSON list
  | { kind: "values" }; // each value of a JSON map (field.map)

/** A position in stored data that the model types as `field.uuid`. */
export interface UuidPlace {
  schema?: string;
  table: string;
  column: string;
  /** Empty: the column stores the uuid itself. Otherwise the walk into the column's JSON. */
  steps: UuidStep[];
  /** `Object.field[.member…]` for every field stored at this place, as the model names it. */
  labels: string[];
  /** The table's source is `@unmanaged`: reported, never a reason to skip. */
  unmanaged: boolean;
  /**
   * Set when only some rows hold this place: TPH subtypes that declare different fields on one
   * column (siblings, or a subtype redeclaring a base field). Only rows whose discriminator column
   * holds one of `values` are read, or, with `exclude`, rows whose discriminator holds none of them.
   */
  rows?: { column: string; values: string[]; exclude?: true };
  /** Set when the walk stopped early: a value object that contains itself. */
  truncated?: string;
}

/** What the scan found at one place. */
export interface UuidColumnResult {
  table: string;
  column: string;
  /** Where inside the column's JSON the uuid is read, such as `$[*].memberId`. */
  jsonPath?: string;
  /** The field stored at this place, as `Object.field[.member…]`. */
  fields: string[];
  unmanaged: boolean;
  /**
   * `scanned`: every stored value was read. `native`: a Postgres `uuid` / `uuid[]` column, whose
   * type guarantees the shape. `missing`: the table or column is not in this database.
   * `unreadable`: the read failed, or the value cannot be reached. Only the first two count as read.
   */
  status: "scanned" | "native" | "missing" | "unreadable";
  /** Why, for `missing` and `unreadable`. */
  reason?: string;
  nonCanonical: number;
  samples: string[];
}

/** Runs one read-only query and returns its rows. */
export type RowQuery = (sql: string) => Promise<Record<string, unknown>[]>;

/** The SQL family the scan speaks: Postgres, or SQLite (which D1 is). */
export type UuidScanDialect = "postgres" | "sqlite";

/** Every place the model types as `field.uuid`, in every table the model stores rows in. */
export function uuidPlacesOf(root: MetaData): UuidPlace[] {
  const places: UuidPlace[] = [];
  for (const t of storedTablesOf(root)) {
    // One place per column and path, with the rows that hold it: the union of the rows of every
    // stored entry whose field puts a uuid there.
    const found = new Map<string, { place: UuidPlace; rows: RowSet }>();
    const visitStored = (stored: StoredField): void => {
      const own = rowsOf(stored);
      const at = (steps: UuidStep[], label: string, truncated?: string): void => {
        const key = `${stored.column}\u0000${jsonPathOf(steps) ?? ""}`;
        const existing = found.get(key);
        if (existing === undefined) {
          found.set(key, {
            place: {
              ...(t.schema !== undefined ? { schema: t.schema } : {}),
              table: t.table,
              column: stored.column,
              steps,
              labels: [label],
              unmanaged: t.unmanaged,
              ...(truncated !== undefined ? { truncated } : {}),
            },
            rows: own,
          });
          return;
        }
        if (!existing.place.labels.includes(label)) existing.place.labels.push(label);
        existing.rows = unionRows(existing.rows, own);
      };
      const visit = (field: MetaField, steps: UuidStep[], label: string, seen: ReadonlySet<MetaData>): void => {
        const list: UuidStep[] = field.resolvedIsArray() ? [{ kind: "elements" }] : [];
        if (field.subType === FIELD_SUBTYPE_UUID) {
          at([...steps, ...list], label);
          return;
        }
        const vo = valueObjectOf(field);
        if (vo === undefined) return;
        const inner: UuidStep[] = field.subType === FIELD_SUBTYPE_OBJECT ? [...steps, ...list] : [...steps, { kind: "values" }];
        if (seen.has(vo)) {
          if (reachesUuid(vo, new Set([vo]))) at(inner, label, `value object ${vo.name} contains itself; read to this depth only`);
          return;
        }
        const deeper = new Set([...seen, vo]);
        for (const member of vo.fields()) {
          visit(member, [...inner, { kind: "member", key: member.name }], `${label}.${member.name}`, deeper);
        }
      };
      visit(stored.field, [], stored.label, new Set());
    };
    for (const f of t.fields) visitStored(f);

    // Per column: every discriminator value a subtype entry stores there, and whether some entry
    // holds every row but a listed few (a base field), in which case no subtype set covers it.
    const carriers = new Map<string, Set<string>>();
    const baseHeld = new Set<string>();
    for (const f of t.fields) {
      if (f.subtypes === undefined) baseHeld.add(f.column);
      for (const s of f.subtypes ?? []) carriers.set(f.column, (carriers.get(f.column) ?? new Set()).add(s.value));
    }
    for (const { place, rows } of found.values()) {
      if (t.discriminatorColumn !== undefined && rows.kind !== "all") {
        const values = [...rows.values].sort();
        if (rows.kind === "except") {
          if (values.length > 0) place.rows = { column: t.discriminatorColumn, values, exclude: true };
        } else if (baseHeld.has(place.column) || values.length < (carriers.get(place.column)?.size ?? 0)) {
          place.rows = { column: t.discriminatorColumn, values };
        }
      }
      places.push(place);
    }
  }
  return places;
}

/** Which rows of a TPH table hold a stored entry: all, only some subtypes', or all but some. */
type RowSet = { kind: "all" } | { kind: "only"; values: Set<string> } | { kind: "except"; values: Set<string> };

function rowsOf(stored: StoredField): RowSet {
  if (stored.subtypes !== undefined) return { kind: "only", values: new Set(stored.subtypes.map((s) => s.value)) };
  if (stored.exceptSubtypes !== undefined) return { kind: "except", values: new Set(stored.exceptSubtypes.map((s) => s.value)) };
  return { kind: "all" };
}

function unionRows(a: RowSet, b: RowSet): RowSet {
  if (a.kind === "all" || b.kind === "all") return { kind: "all" };
  if (a.kind === "only" && b.kind === "only") return { kind: "only", values: new Set([...a.values, ...b.values]) };
  if (a.kind === "except" && b.kind === "except") return { kind: "except", values: new Set([...a.values].filter((v) => b.values.has(v))) };
  const [only, except] = a.kind === "only" ? [a, b] : [b, a];
  return { kind: "except", values: new Set([...except.values].filter((v) => !only.values.has(v))) };
}

/** The value object a `field.object` or `field.map` holds, or undefined for any other field. */
function valueObjectOf(field: MetaField): MetaObject | undefined {
  if (field.subType !== FIELD_SUBTYPE_OBJECT && field.subType !== FIELD_SUBTYPE_MAP) return undefined;
  // ADR-0039: resolving — @objectRef may be inherited via extends.
  const vo = refTarget(field, FIELD_ATTR_OBJECT_REF);
  // No value object: an open JSON bag or a map of scalars holds no position typed field.uuid.
  return vo !== undefined && isMetaObject(vo) ? vo : undefined;
}

/** Whether a `field.uuid` sits anywhere inside `vo`, at any depth. */
function reachesUuid(vo: MetaObject, seen: Set<MetaData>): boolean {
  return vo.fields().some((member) => {
    if (member.subType === FIELD_SUBTYPE_UUID) return true;
    const inner = valueObjectOf(member);
    if (inner === undefined || seen.has(inner)) return false;
    seen.add(inner);
    return reachesUuid(inner, seen);
  });
}

/** `$.meta[*].ownerId` — how a finding names a position inside a JSON column. */
function jsonPathOf(steps: readonly UuidStep[]): string | undefined {
  if (steps.length === 0) return undefined;
  return `$${steps.map((s) => (s.kind === "member" ? `.${s.key}` : s.kind === "elements" ? "[*]" : ".*")).join("")}`;
}

const ident = (name: string): string => `"${name.replaceAll(`"`, `""`)}"`;
const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`;

/**
 * The canonical shape on SQLite, which has no regular expressions. D1 refuses a LIKE/GLOB pattern
 * over 50 bytes, so the shape is spelled out: 36 bytes, dashes at 9/14/19/24 and nowhere else,
 * every other byte a hex digit. The one pattern is 18 bytes.
 */
function sqliteIsCanonical(v: string, type: string): string {
  return `(${type} = 'text' AND length(CAST(${v} AS BLOB)) = 36 AND substr(${v}, 9, 1) = '-' AND substr(${v}, 14, 1) = '-' ` +
    `AND substr(${v}, 19, 1) = '-' AND substr(${v}, 24, 1) = '-' AND length(replace(${v}, '-', '')) = 32 ` +
    `AND ${v} NOT GLOB '*[^0-9a-fA-F-]*')`;
}

/** ` AND <discriminator> IN (…)` when only some rows hold the place; empty when every row does. */
function rowsOnly(place: UuidPlace, discriminator: (column: string) => string): string {
  if (place.rows === undefined) return "";
  const d = discriminator(ident(place.rows.column));
  const list = place.rows.values.map(literal).join(", ");
  return place.rows.exclude ? ` AND (${d} IS NULL OR ${d} NOT IN (${list}))` : ` AND ${d} IN (${list})`;
}

/** One row per stored value at the place that is not a canonical uuid, on SQLite or D1. */
function sqliteOffenders(place: UuidPlace): string {
  const table = ident(place.table);
  const column = `${table}.${ident(place.column)}`;
  const only = rowsOnly(place, (c) => `CAST(${table}.${c} AS TEXT)`);
  if (place.steps.length === 0) {
    return `SELECT CAST(${column} AS TEXT) AS v FROM ${table} WHERE ${column} IS NOT NULL AND NOT ${sqliteIsCanonical(column, `typeof(${column})`)}${only}`;
  }
  // The column holds JSON text. `doc` is the JSON value the walk stands in (NULL when there is
  // none to read), `path` the run of member keys not yet applied to it: one json_* call per run,
  // so the SQL grows linearly with depth (D1 refuses a statement over 100 KB).
  const from = [table];
  let doc = `CASE WHEN json_valid(${column}) THEN ${column} END`;
  let path = "$";
  const each = (want: "array" | "object"): string => {
    const alias = `j${from.length}`;
    from.push(`json_each(CASE WHEN json_type(${doc}, ${literal(path)}) = '${want}' THEN ${doc} END, ${literal(path)}) AS ${alias}`);
    doc = `CASE WHEN ${alias}.type IN ('object', 'array') THEN ${alias}.value END`;
    path = "$";
    return alias;
  };
  const steps = [...place.steps];
  const leafList = steps.at(-1)?.kind === "elements";
  if (leafList) steps.pop();
  for (const s of steps) {
    if (s.kind === "member") path += `.${JSON.stringify(s.key)}`;
    else each(s.kind === "elements" ? "array" : "object");
  }
  if (!leafList) {
    // A uuid member: absent or JSON null is not a value; anything else must be canonical.
    const v = `json_extract(${doc}, ${literal(path)})`;
    const t = `json_type(${doc}, ${literal(path)})`;
    return `SELECT CAST(${v} AS TEXT) AS v FROM ${from.join(", ")} WHERE ${t} <> 'null' AND NOT ${sqliteIsCanonical(v, t)}${only}`;
  }
  // A uuid list: a stored value that is not a list at all, then each element (a JSON null too).
  const atRoot = from.length === 1 && path === "$";
  const notAList = atRoot
    ? `SELECT CAST(${column} AS TEXT) AS v FROM ${table} WHERE ${column} IS NOT NULL AND CASE WHEN json_valid(${column}) THEN json_type(${column}) NOT IN ('array', 'null') ELSE 1 END${only}`
    : `SELECT CAST(json_extract(${doc}, ${literal(path)}) AS TEXT) AS v FROM ${from.join(", ")} WHERE json_type(${doc}, ${literal(path)}) NOT IN ('array', 'null')${only}`;
  const e = each("array");
  return `SELECT COALESCE(CAST(${e}.value AS TEXT), 'null') AS v FROM ${from.join(", ")} WHERE NOT ${sqliteIsCanonical(`${e}.value`, `${e}.type`)}${only} UNION ALL ${notAList}`;
}

/** Rows whose stored text is not JSON at all: the uuids inside could not be read. */
function sqliteUnparsable(place: UuidPlace): string {
  const t = ident(place.table);
  const c = `${t}.${ident(place.column)}`;
  return `SELECT CAST(${c} AS TEXT) AS v FROM ${t} WHERE ${c} IS NOT NULL AND NOT json_valid(${c})${rowsOnly(place, (d) => `CAST(${t}.${d} AS TEXT)`)}`;
}

/** How Postgres stores the place: decided from the column's real type, never from the model. */
type PgPlan = { native: true } | { sql: string } | { unreadable: string };

function postgresPlan(place: UuidPlace, typname: string): PgPlan {
  const table = place.schema !== undefined ? `${ident(place.schema)}.${ident(place.table)}` : ident(place.table);
  const column = `t.${ident(place.column)}`;
  const pattern = literal(CANONICAL_UUID_PATTERN);
  const only = rowsOnly(place, (c) => `t.${c}::text`);
  if (place.steps.length === 0) {
    // A native uuid column holds nothing else.
    if (typname === "uuid") return { native: true };
    return { sql: `SELECT ${column}::text AS v FROM ${table} AS t WHERE ${column} IS NOT NULL AND ${column}::text !~ ${pattern}${only}` };
  }
  const rootList = place.steps.length === 1 && place.steps[0]?.kind === "elements";
  if (rootList && typname === "_uuid") return { native: true };
  if (rootList && typname.startsWith("_")) {
    // A null element counts: the write check refuses it.
    return { sql: `SELECT COALESCE(e.v::text, 'null') AS v FROM ${table} AS t CROSS JOIN LATERAL unnest(${column}) AS e(v) WHERE (e.v IS NULL OR e.v::text !~ ${pattern})${only}` };
  }
  if (typname !== "jsonb" && typname !== "json") {
    return { unreadable: `column type ${typname} is not json or jsonb: the value inside it cannot be read` };
  }
  const joins: string[] = [];
  let v = `${column}::jsonb`;
  const each = (want: "array" | "object"): void => {
    const alias = `e${joins.length}`;
    joins.push(want === "array"
      ? `CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(${v}) = 'array' THEN ${v} ELSE '[]'::jsonb END) AS ${alias}(v)`
      : `CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(${v}) = 'object' THEN ${v} ELSE '{}'::jsonb END) AS ${alias}(k, v)`);
    v = `${alias}.v`;
  };
  const steps = [...place.steps];
  const leafList = steps.at(-1)?.kind === "elements";
  if (leafList) steps.pop();
  for (const s of steps) {
    if (s.kind === "member") v = `(${v} -> ${literal(s.key)})`;
    else each(s.kind === "elements" ? "array" : "object");
  }
  const source = (): string => [`${table} AS t`, ...joins].join(" ");
  const offending = (x: string): string => `(jsonb_typeof(${x}) <> 'string' OR ${x} #>> '{}' !~ ${pattern})`;
  if (!leafList) {
    return { sql: `SELECT ${v} #>> '{}' AS v FROM ${source()} WHERE jsonb_typeof(${v}) <> 'null' AND ${offending(v)}${only}` };
  }
  const notAList = `SELECT ${v}::text AS v FROM ${source()} WHERE jsonb_typeof(${v}) NOT IN ('array', 'null')${only}`;
  each("array");
  return { sql: `SELECT COALESCE(${v} #>> '{}', 'null') AS v FROM ${source()} WHERE ${offending(v)}${only} UNION ALL ${notAList}` };
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Scan every place; reads only, and never more than a count and a few samples per place. A
 * failure is recorded on the place it belongs to, never thrown.
 */
export async function scanUuidPlaces(
  places: readonly UuidPlace[],
  dialect: UuidScanDialect,
  query: RowQuery,
): Promise<UuidColumnResult[]> {
  // One catalog read per table: which columns exist, and their types.
  const catalogs = new Map<string, Map<string, string> | { error: string }>();
  const catalogOf = async (p: UuidPlace): Promise<Map<string, string> | { error: string }> => {
    const key = `${p.schema ?? ""}\u0000${p.table}`;
    let cat = catalogs.get(key);
    if (cat === undefined) {
      try {
        const rows = dialect === "sqlite"
          ? await query(`SELECT name AS column_name, type AS type_name FROM pragma_table_info(${literal(p.table)})`)
          // pg_catalog, not information_schema: the latter hides a table the role cannot read,
          // which would report a permission problem as a missing table.
          : await query(
            `SELECT a.attname AS column_name, ty.typname AS type_name FROM pg_catalog.pg_attribute a ` +
              `JOIN pg_catalog.pg_class c ON c.oid = a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace ` +
              `JOIN pg_catalog.pg_type ty ON ty.oid = a.atttypid ` +
              `WHERE n.nspname = ${p.schema !== undefined ? literal(p.schema) : "current_schema()"} AND c.relname = ${literal(p.table)} ` +
              `AND a.attnum > 0 AND NOT a.attisdropped`,
          );
        cat = new Map(rows.map((r) => [String(r.column_name), String(r.type_name)]));
      } catch (err) {
        cat = { error: message(err) };
      }
      catalogs.set(key, cat);
    }
    return cat;
  };
  const countAndSample = async (offenders: string): Promise<{ nonCanonical: number; samples: string[] }> => {
    const nonCanonical = Number((await query(`SELECT COUNT(*) AS n FROM (${offenders}) AS o`))[0]?.n ?? 0);
    if (nonCanonical === 0) return { nonCanonical, samples: [] };
    const rows = await query(`SELECT DISTINCT o.v AS v FROM (${offenders}) AS o ORDER BY o.v LIMIT ${UUID_SAMPLE_LIMIT}`);
    return { nonCanonical, samples: rows.map((r) => String(r.v)) };
  };

  const results: UuidColumnResult[] = [];
  // SQLite: a JSON column is checked once for text that is not JSON, whatever it holds.
  const parsedColumns = new Set<string>();
  for (const p of places) {
    const jsonPath = jsonPathOf(p.steps);
    const base = {
      table: p.table,
      column: p.column,
      ...(jsonPath !== undefined ? { jsonPath } : {}),
      fields: p.labels,
      unmanaged: p.unmanaged,
    };
    const none = { nonCanonical: 0, samples: [] as string[] };
    const cat = await catalogOf(p);
    if (!(cat instanceof Map)) {
      results.push({ ...base, status: "unreadable", reason: cat.error, ...none });
      continue;
    }
    if (cat.size === 0) {
      results.push({ ...base, status: "missing", reason: "table not in this database", ...none });
      continue;
    }
    const type = cat.get(p.column);
    if (type === undefined) {
      results.push({ ...base, status: "missing", reason: "column not in this database", ...none });
      continue;
    }
    if (p.truncated !== undefined) {
      results.push({ ...base, status: "unreadable", reason: p.truncated, ...none });
      continue;
    }
    try {
      let sql: string;
      if (dialect === "postgres") {
        const plan = postgresPlan(p, type);
        if ("native" in plan) {
          results.push({ ...base, status: "native", ...none });
          continue;
        }
        if ("unreadable" in plan) {
          results.push({ ...base, status: "unreadable", reason: plan.unreadable, ...none });
          continue;
        }
        sql = plan.sql;
      } else {
        sql = sqliteOffenders(p);
        // A root uuid list reports text that is not JSON as a finding; anything deeper cannot read it.
        const rootList = p.steps.length === 1 && p.steps[0]?.kind === "elements";
        const colKey = `${p.table}\u0000${p.column}\u0000${p.rows?.exclude ? "!" : ""}${p.rows?.values.join("\u0000") ?? ""}`;
        if (p.steps.length > 0 && !rootList && !parsedColumns.has(colKey)) {
          parsedColumns.add(colKey);
          const bad = await countAndSample(sqliteUnparsable(p));
          if (bad.nonCanonical > 0) {
            const memberSteps = p.steps.filter((s) => s.kind === "member").length;
            const fieldOf = (label: string): string => label.split(".").slice(0, label.split(".").length - memberSteps).join(".");
            results.push({
              table: p.table,
              column: p.column,
              fields: [...new Set(p.labels.map(fieldOf))],
              unmanaged: p.unmanaged,
              status: "unreadable",
              reason: "stored text is not JSON: the uuids inside could not be read",
              ...bad,
            });
          }
        }
      }
      results.push({ ...base, status: "scanned", ...(await countAndSample(sql)) });
    } catch (err) {
      results.push({ ...base, status: "unreadable", reason: message(err), ...none });
    }
  }
  return results;
}

/** The run's verdict: all-clear only when every place was read. */
export type UuidVerdict = "clear" | "found" | "incomplete" | "nothing-declared";

export function uuidVerdict(results: readonly UuidColumnResult[]): UuidVerdict {
  if (results.length === 0) return "nothing-declared";
  if (results.some((r) => r.status === "scanned" && r.nonCanonical > 0)) return "found";
  if (results.some((r) => r.status === "missing" || r.status === "unreadable")) return "incomplete";
  return "clear";
}

/** A stored value as a finding quotes it: JSON-quoted, and cut short when it is long. */
export function quoteSample(value: string): string {
  const max = 60;
  return JSON.stringify(value.length > max ? `${value.slice(0, max)}…` : value);
}

/**
 * The printed report: one line per place, then the verdict. Exported for its test. `error` is set
 * when a place was not read and nothing was found: the run is incomplete, never a pass.
 */
export function uuidValuesReport(
  results: readonly UuidColumnResult[],
  displayUrl: string,
): { lines: string[]; failed: boolean; error?: string } {
  const lines: string[] = [];
  const verdict = uuidVerdict(results);
  if (verdict === "nothing-declared") {
    lines.push("meta verify --uuid-values — this model declares no stored field.uuid; nothing to scan.");
    return { lines, failed: false };
  }
  lines.push(`meta verify --uuid-values — ${results.length} field.uuid place(s) in ${displayUrl}:`);
  let offending = 0;
  let total = 0;
  const unread: string[] = [];
  for (const r of results) {
    const place = `${r.table}.${r.column}${r.jsonPath !== undefined ? ` ${r.jsonPath}` : ""}`;
    const where = `  ${place} (${r.fields.join(", ")}${r.unmanaged ? ", @unmanaged" : ""})`;
    if (r.status === "native") {
      lines.push(`${where}: native uuid column — the database only stores canonical uuids, not read`);
    } else if (r.status === "missing" || r.status === "unreadable") {
      unread.push(place);
      const quoted = r.nonCanonical > 0 ? `; ${r.nonCanonical} value(s), e.g. ${r.samples.map(quoteSample).join(", ")}` : "";
      lines.push(`${where}: NOT READ — ${r.reason ?? r.status}${quoted}`);
    } else if (r.nonCanonical === 0) {
      lines.push(`${where}: every stored value is a canonical uuid`);
    } else {
      offending++;
      total += r.nonCanonical;
      lines.push(`${where}: ${r.nonCanonical} value(s) not a canonical uuid, e.g. ${r.samples.map(quoteSample).join(", ")}`);
    }
  }
  const notRead = unread.length > 0 ? ` ${unread.length} place(s) were not read (listed above): ${unread.join(", ")}.` : "";
  if (verdict === "clear") {
    lines.push("meta verify --uuid-values — every stored field.uuid value is canonical; the 1.3 uuid write check refuses none of them.");
    return { lines, failed: false };
  }
  if (verdict === "incomplete") {
    const error = `incomplete — ${unread.length} of ${results.length} field.uuid place(s) in ${displayUrl} were not read, so the check cannot say every stored value is canonical: ${unread.join(", ")}`;
    lines.push(`meta verify --uuid-values — ${error}. Point --db at the database the model describes, or fix what each line names.`);
    return { lines, failed: true, error };
  }
  lines.push(
    `meta verify --uuid-values — ${total} stored value(s) in ${offending} place(s) are not canonical 8-4-4-4-12 uuids. ` +
      "The rows still read, but since 1.3.0 a create or update carrying such a value is refused (400 validation). " +
      "Rewrite each value to a canonical uuid (and every foreign key that points at it), or declare the field field.string if it never held uuids." +
      notRead,
  );
  return { lines, failed: true };
}
