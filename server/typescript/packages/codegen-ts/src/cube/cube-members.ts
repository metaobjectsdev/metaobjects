// FR-044 Plan 4, Tables C and D — one dimension's type and SQL, one measure, one segment, on
// the cube of the entity they are read over. `@of`, `@segment`, `@filter` and ratio operands
// resolve through the same functions the report view lowering calls (report-resolve.ts), and
// conditions render through its own `cond`, with the Cube renderer (cube-sql.ts). Which members a cube has, and
// in what order, is build-cube-model.ts's concern.

import { CodegenError } from "../errors.js";
import {
  AGG_ALL,
  AGG_ANY,
  AGG_COUNT,
  CHILD_REF_SEPARATOR,
  DERIVED_FN_ADD,
  DERIVED_FN_DIVIDE,
  DERIVED_FN_SUBTRACT,
  DOC_ATTR_DESCRIPTION,
  DOC_ATTR_TITLE,
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_DECIMAL,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_INET,
  FIELD_SUBTYPE_DURATION,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_MAP,
  FIELD_SUBTYPE_STRING,
  FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP,
  FIELD_SUBTYPE_URI,
  FIELD_SUBTYPE_UUID,
  type MetaData,
  type MetaDimension,
  type MetaField,
  type MetaMeasure,
  type MetaObject,
  type MetaRoot,
  type MetaSegment,
  type DerivedExprNode,
  TYPE_MEASURE,
  derivedExprFields,
} from "@metaobjectsdev/metadata";
import { enumStorageMapOf } from "../enum-meta.js";
import { sourceColumnNameFor, type ExtractContext } from "../projection/extract-view-spec.js";
import { ratioOperand, resolveAggregate } from "../projection/report-resolve.js";
import { cond, declared, mysqlTupleCount, resolveReportFilter, type SqlRenderer } from "../projection/report-sql.js";
import {
  CubeModelError,
  ERR_CUBE_DERIVED_DIMENSION,
  ERR_CUBE_UNMAPPABLE_DIMENSION,
  ERR_CUBE_VALUE_OBJECT_MEMBER,
} from "./cube-errors.js";
import type {
  CubeDialect,
  CubeDimensionSpec,
  CubeDimensionType,
  CubeMeasureSpec,
  CubeMeasureType,
  CubeSegmentSpec,
} from "./cube-model-spec.js";
import { CUBE_SELF, cubeColumn, cubeSqlRenderer, memberRef } from "./cube-sql.js";
import type { ReportDialect } from "../projection/time-sql.js";

/**
 * FR-044 R12: a report reads a member of a flattened value object only beside a grouping by the
 * value object's other members (its currency), and Cube cannot hold a query to that, so the
 * exporter refuses every `@of` that names a member rather than let Cube add amounts across units.
 */
export function valueObjectMemberError(where: string, of: string): CubeModelError {
  return new CubeModelError(
    ERR_CUBE_VALUE_OBJECT_MEMBER,
    `${where} @of '${of}' names a member of a value object, which the Cube exporter does not map: a Cube ` +
      `query could sum it without grouping by the value object's unit member (a currency). Read it through a ` +
      `report with a view source, or remove the member from the exported entity.`,
  );
}

/** What every member mapping reads: the model, the dialect, the column naming strategy. */
export interface MemberContext {
  readonly root: MetaRoot;
  readonly dialect: CubeDialect;
  readonly extract: ExtractContext;
}

const NUMBER_SUBTYPES: ReadonlySet<string> = new Set([
  FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT, FIELD_SUBTYPE_DECIMAL,
  FIELD_SUBTYPE_CURRENCY,
]);
// uri and inet are strings on the wire, and Cube has no URI or network-address dimension type, so
// each is a string dimension over its column.
const STRING_SUBTYPES: ReadonlySet<string> = new Set([
  FIELD_SUBTYPE_STRING, FIELD_SUBTYPE_ENUM, FIELD_SUBTYPE_UUID, FIELD_SUBTYPE_TIME, FIELD_SUBTYPE_URI,
  FIELD_SUBTYPE_INET,
]);

// The subtypes `dimensionOfField` maps, in the order the refusal below lists them — derived from
// the dispatch sets and checks, so the message cannot go stale when a mapping is added or removed.
const MAPPED_DIMENSION_SUBTYPES: readonly string[] = [
  ...STRING_SUBTYPES, ...NUMBER_SUBTYPES, FIELD_SUBTYPE_DURATION, FIELD_SUBTYPE_BOOLEAN, FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_TIMESTAMP,
];

/** `<owner resolution key>.<name>`: a member's address, as `@of` and `@via` spell it. */
export function memberKey(node: MetaData): string {
  const owner = node.parent;
  return owner === undefined ? node.resolutionKey() : `${owner.resolutionKey()}${CHILD_REF_SEPARATOR}${node.name}`;
}

/** The common attributes `title` and `description`, when declared. `notes` is internal-only. */
export function docOf(node: MetaData): { title?: string; description?: string } {
  // ADR-0039: resolving attr(), as every doc-gen tier reads them.
  const title = node.attr(DOC_ATTR_TITLE);
  const description = node.attr(DOC_ATTR_DESCRIPTION);
  return {
    ...(typeof title === "string" && title !== "" ? { title } : {}),
    ...(typeof description === "string" && description !== "" ? { description } : {}),
  };
}

/** A `dimension.time`'s `@grains` as `meta.grains` (Table B); Cube does not enforce them. */
export function grainsOf(dim: MetaDimension): Pick<CubeDimensionSpec, "meta"> {
  const grains = dim.isTime() ? dim.grains() : [];
  return grains.length === 0 ? {} : { meta: { grains } };
}

/** Table C: a field as a dimension's type and SQL on the cube that owns its column. */
export function dimensionColumn(
  field: MetaField,
  where: string,
  renderer: SqlRenderer,
  mc: MemberContext,
): { sql: string; type: CubeDimensionType } {
  const read = `field '${memberKey(field)}'`;
  const unmappable = (detail: string): CubeModelError =>
    new CubeModelError(
      ERR_CUBE_UNMAPPABLE_DIMENSION,
      `${where} reads ${read} (${detail}), which no Cube dimension can hold: Cube has no array or JSON ` +
        `dimension type. Group by a scalar field instead, or remove the dimension.`,
    );
  // ADR-0039: resolving isArray and @objectRef, so an inherited one is seen.
  if (field.resolvedIsArray()) throw unmappable(`field.${field.subType}, isArray`);
  // A field.object, or a field with an @objectRef, never reaches here: the loader refuses it as a
  // report dimension (D5). A field.map is a valid dimension that Cube cannot hold.
  if (field.subType === FIELD_SUBTYPE_MAP) throw unmappable(`field.${field.subType}`);
  const d = mc.dialect;
  const col = cubeColumn(sourceColumnNameFor(field, mc.extract), d, renderer);
  if (field.subType === FIELD_SUBTYPE_ENUM) {
    const intMap = enumStorageMapOf(field);
    if (intMap !== undefined) {
      // An int-backed enum stores the integer (a @stringValueMap one its stored string, rc.21);
      // the wire carries the member symbol, as every port's read does.
      const arms = Object.entries(intMap).map(([symbol, n]) =>
        `WHEN ${typeof n === "number" ? String(n) : renderer.literal(n, d)} THEN ${renderer.literal(symbol, d)}`);
      return { sql: `CASE ${col} ${arms.join(" ")} END`, type: "string" };
    }
  }
  if (STRING_SUBTYPES.has(field.subType)) return { sql: col, type: "string" };
  if (NUMBER_SUBTYPES.has(field.subType)) return { sql: col, type: "number" };
  if (field.subType === FIELD_SUBTYPE_DURATION) {
    // Cube has no interval dimension type; a number of SECONDS sorts and filters by the span.
    // Postgres: EXTRACT(EPOCH FROM interval) is an exact numeric. MySQL stores a BIGINT count of
    // microseconds; its `/` keeps only the dividend's scale plus div_precision_increment (4 by
    // default), so the dividend is widened to six fractional digits first to keep every microsecond.
    const sql = d === "postgres" ? `EXTRACT(EPOCH FROM ${col})` : `CAST(${col} AS DECIMAL(65, 6)) / 1000000`;
    return { sql, type: "number" };
  }
  if (field.subType === FIELD_SUBTYPE_BOOLEAN) return { sql: col, type: "boolean" };
  if (field.subType === FIELD_SUBTYPE_TIMESTAMP) return { sql: col, type: "time" };
  if (field.subType === FIELD_SUBTYPE_DATE) {
    // Cube's time dimension is a TIMESTAMP. MySQL's CAST has no TIMESTAMP target; DATETIME is its type.
    return { sql: `CAST(${col} AS ${d === "mysql" ? "DATETIME" : "TIMESTAMP"})`, type: "time" };
  }
  throw new CubeModelError(
    ERR_CUBE_UNMAPPABLE_DIMENSION,
    `${where} reads ${read} (field.${field.subType}), and the exporter maps no Cube dimension type for ` +
      `field.${field.subType}: it maps ${MAPPED_DIMENSION_SUBTYPES.slice(0, -1).join(", ")} and ` +
      `${MAPPED_DIMENSION_SUBTYPES.at(-1)}. Group by a field of one of those subtypes, or remove the dimension.`,
  );
}

/** `<m>Raw`: the member that holds a defaulted measure.aggregate's aggregate (Table G, added members). */
export function rawMeasureName(measure: string): string {
  return `${measure}Raw`;
}

/**
 * The `<m>Raw` twin a measure earns: only a non-ratio `measure.aggregate` with `@default` gets one.
 * `measureMembers` emits under this name and the facts cube keeps it — one rule, two consumers.
 */
export function defaultedRawMemberName(m: MetaMeasure): string | undefined {
  // ADR-0039: defaultValue() resolves, so a measure inherited through extends keeps its default.
  return !m.isRatio() && m.defaultValue() !== undefined ? rawMeasureName(m.name) : undefined;
}

/**
 * One measure as Cube members. `raw` is present for a measure.aggregate with `@default`: it is
 * the Table D aggregate, `public: false`, under `<m>Raw`, and `measure` reads it through
 * `COALESCE` (the zero-rows / measure-defaults plan, Table D: `COALESCE(E, n)`).
 */
export interface MeasureMembers {
  readonly raw?: CubeMeasureSpec;
  readonly measure: CubeMeasureSpec;
}

/** `COALESCE(<sql>, n)`: `n` is the measure's integer `@default`. A boolean measure's `@default` is
 *  0 or 1, written as a boolean literal on Postgres (the view's own form). */
function withDefault(sql: string, n: number, boolean: boolean, d: ReportDialect): string {
  if (boolean && d === "postgres") return `COALESCE(${sql}, ${n === 1 ? "TRUE" : "FALSE"})`;
  return `COALESCE(${sql}, ${String(n)})`;
}

/**
 * FR-044 R13: the measures a `measure.derived`'s `@expr` names, resolved on `entity`. A Cube measure
 * reads other measures, never a group's dimension value, so a name that is not a measure is refused.
 */
function derivedOperands(entity: MetaObject, m: MetaMeasure, where: string): MetaMeasure[] {
  const expr = m.expr();
  if (expr === undefined) throw new CodegenError(`${where}: measure '${m.name}' @expr is not an arithmetic expression.`);
  return derivedExprFields(expr).map((name) => {
    const operand = declared(entity, TYPE_MEASURE, name) as MetaMeasure | undefined;
    if (operand === undefined) {
      throw new CubeModelError(
        ERR_CUBE_DERIVED_DIMENSION,
        `${where}: measure '${m.name}' reads dimension '${name}'. A Cube measure reads other measures, not a ` +
          `group's dimension value, so the exporter cannot write it; read the dimension in the report view instead.`,
      );
    }
    return operand;
  });
}

/** Every measure `m`'s Cube SQL references, transitively: a ratio's operands, a derived measure's
 *  operands and theirs. Not `m` itself. */
export function measuresRead(entity: MetaObject, m: MetaMeasure, where: string): MetaMeasure[] {
  const direct = m.isRatio()
    ? [ratioOperand(entity, m, m.numerator(), where), ratioOperand(entity, m, m.denominator(), where)]
    : m.isDerived()
      ? derivedOperands(entity, m, where)
      : [];
  return direct.flatMap((o) => [o, ...measuresRead(entity, o, where)]);
}

/** R13: a derived measure's Cube SQL over its operand members; `divide` divides as a ratio does. */
function derivedSql(node: DerivedExprNode, d: ReportDialect, top = true): string {
  if ("field" in node) return memberRef(node.field);
  if ("value" in node) return node.value < 0 ? `(${String(node.value)})` : String(node.value);
  const l = derivedSql(node.args[0], d, false);
  const r = derivedSql(node.args[1], d, false);
  const sql =
    node.fn === DERIVED_FN_DIVIDE
      ? `${d === "postgres" ? `CAST(${l} AS NUMERIC)` : l} / NULLIF(${r}, 0)`
      : `${l} ${node.fn === DERIVED_FN_ADD ? "+" : node.fn === DERIVED_FN_SUBTRACT ? "-" : "*"} ${r}`;
  return top ? sql : `(${sql})`;
}

/** Table D, and the zero-rows / measure-defaults plan's Table D: one measure over `entity`'s own rows. */
export function measureMembers(entity: MetaObject, m: MetaMeasure, where: string, mc: MemberContext): MeasureMembers {
  // ADR-0039: defaultValue() resolves, so a measure inherited through extends keeps its default.
  const n = m.defaultValue();
  if (m.isDerived()) {
    derivedOperands(entity, m, where); // refuses a dimension operand
    return { measure: { name: m.name, sql: derivedSql(m.expr()!, mc.dialect), type: "number", ...docOf(m) } };
  }
  if (m.isRatio()) {
    // Member references: each operand is its full Cube expression, condition included, and an
    // operand with its own @default is its COALESCE member, so that default reaches the ratio
    // (the plan's decision 4). The ratio's own @default wraps the whole quotient.
    const num = memberRef(ratioOperand(entity, m, m.numerator(), where).name);
    const den = memberRef(ratioOperand(entity, m, m.denominator(), where).name);
    const quotient = mc.dialect === "postgres" ? `CAST(${num} AS NUMERIC) / NULLIF(${den}, 0)` : `${num} / NULLIF(${den}, 0)`;
    return { measure: { name: m.name, sql: n === undefined ? quotient : withDefault(quotient, n, false, mc.dialect), type: "number", ...docOf(m) } };
  }
  const aggregate = aggregateSpec(entity, m, where, mc);
  if (n === undefined) return { measure: { name: m.name, ...aggregate, ...docOf(m) } };
  // Past the ratio branch, this measure satisfies the helper's rule: its twin name exists.
  const raw = defaultedRawMemberName(m)!;
  return {
    raw: { name: raw, ...aggregate, public: false },
    measure: {
      name: m.name,
      sql: withDefault(memberRef(raw), n, aggregate.type === "boolean", mc.dialect),
      type: aggregate.type === "boolean" ? "boolean" : "number",
      ...docOf(m),
    },
  };
}

/** Table D: a measure.aggregate's Cube aggregate (type, sql and filters), without its name or docs. */
function aggregateSpec(
  entity: MetaObject,
  m: MetaMeasure,
  where: string,
  mc: MemberContext,
): Pick<CubeMeasureSpec, "sql" | "type" | "filters"> {
  const d = mc.dialect;
  const renderer = cubeSqlRenderer(where);
  // The view's own resolution: @of read from the cube's entity, then its condition.
  const { agg, distinct, columns, condition, readsMember } = resolveAggregate(m, entity, mc.root, CUBE_SELF, mc.extract, where);
  if (readsMember) throw valueObjectMemberError(where, m.ofColumns().join(", "));
  const cols = columns.map((c) => cubeColumn(c, d, renderer));
  const c = condition === undefined ? undefined : cond(condition, d, renderer);
  // Only @agg any / all may omit @of (rule M0); they are handled below.
  if (cols.length === 0 && agg !== AGG_ANY && agg !== AGG_ALL) throw new CodegenError(`${where}: has no @of.`);
  if (cols.length > 1) {
    if (agg !== AGG_COUNT || !distinct) throw new CodegenError(`${where}: a column tuple needs @agg: count with @distinct.`);
    if (d === "mysql") {
      // The view's own MySQL form (report-ddl-emit.ts): the multi-argument COUNT(DISTINCT a, b),
      // which skips a tuple with a NULL component and compares each component by its column's
      // collation. A count_distinct over JSON_ARRAY(a, b) compares JSON strings byte for byte, so
      // under MySQL's default utf8mb4_0900_ai_ci it counts 'abc' and 'ABC' twice where the view
      // counts them once (executed on mysql:8.4: 6 against the view's 4). Cube takes the
      // aggregate as written in a `number` measure.
      return { sql: mysqlTupleCount(cols, c), type: "number" };
    }
    // A tuple with any NULL component is not counted, as in the view.
    const filter = [...cols.map((x) => `${x} IS NOT NULL`), ...(c === undefined ? [] : [c])].join(" AND ");
    return { sql: `ROW(${cols.join(", ")})`, type: "count_distinct", filters: [{ sql: filter }] };
  }
  if (agg === AGG_ANY || agg === AGG_ALL) {
    // A boolean OR / AND, written as the view writes it (report-ddl-emit.ts) and typed `boolean`.
    // Cube's min/max cannot take a boolean column (Postgres has no MAX(boolean)), and the
    // condition travels in the SQL: the aggregate is Cube's `boolean` type, which takes none.
    const col = cols[0];
    const fn = d === "postgres" ? (agg === AGG_ANY ? "bool_or" : "bool_and") : agg === AGG_ANY ? "MAX" : "MIN";
    // No @of (rule M0): the condition is the quantified predicate, as in the view.
    if (col === undefined) {
      if (c === undefined) throw new CodegenError(`${where}: @agg '${agg}' has neither @of nor a condition.`);
      return { sql: `${fn}(COALESCE(${c}, ${d === "postgres" ? "FALSE" : "0"}))`, type: "boolean" };
    }
    if (d === "postgres") {
      return { sql: c === undefined ? `${fn}(${col})` : `${fn}(${col}) FILTER (WHERE ${c})`, type: "boolean" };
    }
    return { sql: `${fn}(${c === undefined ? col : `CASE WHEN ${c} THEN ${col} END`})`, type: "boolean" };
  }
  const type: CubeMeasureType = agg === AGG_COUNT ? (distinct ? "count_distinct" : "count") : agg;
  return { sql: cols[0]!, type, ...(c === undefined ? {} : { filters: [{ sql: c }] }) };
}

/** A `segment.filter`: its filter over `entity`'s fields. */
export function segmentSpec(entity: MetaObject, s: MetaSegment, where: string, mc: MemberContext): CubeSegmentSpec {
  const clause = resolveReportFilter(s.filter(), entity, CUBE_SELF, mc.extract, where);
  if (clause === undefined) throw new CodegenError(`${where}: declares no @filter.`);
  return { name: s.name, sql: cond(clause, mc.dialect, cubeSqlRenderer(where)), ...docOf(s) };
}
