import { CodegenError } from "../errors.js";
import { DEFAULT_DB_SCHEMA_POSTGRES } from "@metaobjectsdev/metadata";
import { pgType, type SqlType } from "@metaobjectsdev/migrate-ts/expected";
import type {
  JoinNode, ViewSpec, ViewFilterClause, ViewExprNode, ViewOrderKey, SelectColumn, ColRef, CastTarget, AggregateColumn, GrainColumn,
} from "./view-spec.js";
import { isRelativeNow } from "./report-spec.js";
import { relativeNowSql } from "./time-sql.js";
import { CodeWriter } from "../writer/code-writer.js";

// Quote an identifier only when it isn't a plain lowercase snake identifier —
// exactly postgres's own rule. This keeps snake_case output unquoted (the common
// case + every existing fixture) while quoting mixed-case / kebab identifiers
// (the `literal`/`kebab-case` strategies) so postgres preserves their case
// instead of folding `programId` → `programid`. Both postgres and sqlite quote
// with double-quotes, so one helper serves every dialect.
function quoteIfNeeded(ident: string): string {
  if (/^[a-z_][a-z0-9_]*$/.test(ident)) return ident;
  return `"${ident.replace(/"/g, '""')}"`;
}

/** Quote the column part of an `alias.column` reference, leaving the alias bare. */
function quoteRef(ref: string): string {
  const dot = ref.indexOf(".");
  if (dot < 0) return quoteIfNeeded(ref);
  return ref.slice(0, dot) + "." + quoteIfNeeded(ref.slice(dot + 1));
}

export interface EmitOptions {
  readonly dialect: "postgres" | "sqlite";
  /** Resolved table name for the JoinTree's base entity. */
  readonly baseTableName: string;
  /** Map from entity name → table name for every entity referenced in joins. */
  readonly joinTables: Readonly<Record<string, string>>;
  /**
   * Map from entity name (the `joinTables` keys, the base entity included) to its declared
   * `@schema`. Postgres qualifies a relation with it when the entity declares one, so the view
   * reads that schema's table whatever `search_path` is current when it is created. An entity
   * with no `@schema` stays a bare name. SQLite and D1 have no schemas here and stay bare.
   */
  readonly tableSchemas?: Readonly<Record<string, string | undefined>>;
  /**
   * When true, return only the view BODY (`SELECT … FROM …`, no `CREATE VIEW … AS`
   * wrapper, no trailing `;`). This is what migrate-ts's expected-schema/diff layer
   * consumes (it re-wraps the body); the full statement is for direct application.
   */
  readonly bodyOnly?: boolean;
}

/** A relation a view reads, as the FROM / JOIN / subquery names it: schema-qualified on Postgres
 *  only when the entity declares a `@schema`. */
export function viewRelation(entity: string, table: string, options: EmitOptions): string {
  const schema = options.dialect === "postgres" ? options.tableSchemas?.[entity] : undefined;
  return schema === undefined ? quoteIfNeeded(table) : `${quoteIfNeeded(schema)}.${quoteIfNeeded(table)}`;
}

/** SQL literal for a filter value, dialect-aware for booleans. */
function sqlLiteral(value: unknown, dialect: EmitOptions["dialect"]): string {
  if (value === null || value === undefined) return "NULL";
  if (isRelativeNow(value)) return relativeNowSql(value.duration, value.temporal, dialect, value.startOf);
  if (isColRef(value)) return quoteRef(value.ref);
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") {
    return dialect === "sqlite" ? (value ? "1" : "0") : (value ? "TRUE" : "FALSE");
  }
  return `'${String(value).replace(/'/g, "''")}'`;
}

const FILTER_OP_SQL: Readonly<Record<string, string>> = {
  eq: "=", ne: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "LIKE",
};

/** rc.19 correlated-filter's null-safe comparisons, per dialect (SQLite's IS / IS NOT are null-safe). */
function nullSafeOpSql(op: string, dialect: EmitOptions["dialect"]): string | undefined {
  if (op === "isDistinctFrom") return dialect === "sqlite" ? "IS NOT" : "IS DISTINCT FROM";
  if (op === "isNotDistinctFrom") return dialect === "sqlite" ? "IS" : "IS NOT DISTINCT FROM";
  return undefined;
}

function isColRef(v: unknown): v is ColRef {
  return typeof v === "object" && v !== null && (v as { kind?: unknown }).kind === "colRef";
}

/** Render a resolved {@link ViewFilterClause} to a SQL boolean expression. */
function renderFilterCond(clause: ViewFilterClause, options: EmitOptions): string {
  const dialect = options.dialect;
  if (clause.kind === "and" || clause.kind === "or") {
    const joined = clause.clauses.map((c) => renderFilterCond(c, options)).join(clause.kind === "and" ? " AND " : " OR ");
    return `(${joined})`;
  }
  // The left-hand side is a bare `alias.column` for a `cmp`, or a parenthesized
  // inlined computed expression for #207's `exprCmp` (a projection @filter ref to
  // an origin.computed field). The op handling below is identical for both.
  const lhs = clause.kind === "exprCmp" ? `(${renderExpr(clause.expr, options)})` : quoteRef(clause.ref);
  if (clause.op === "isNull") return clause.value === false ? `${lhs} IS NOT NULL` : `${lhs} IS NULL`;
  if (clause.op === "in") {
    const vals = (Array.isArray(clause.value) ? clause.value : [clause.value]).map((v) => sqlLiteral(v, dialect));
    return `${lhs} IN (${vals.join(", ")})`;
  }
  const op = FILTER_OP_SQL[clause.op] ?? nullSafeOpSql(clause.op, dialect);
  if (!op) throw new Error(`view-ddl-emit: unsupported filter operator "${clause.op}".`);
  return `${lhs} ${op} ${sqlLiteral(clause.value, dialect)}`;
}

/** Alias of the json_each table that a SQLite collect column sorts its elements over.
 *  Scoped to its own scalar subquery, so it cannot collide with a JOIN-tree alias; named
 *  distinctly anyway so it is obvious in emitted DDL where it came from. */
const JSON_EACH_ALIAS = "mo_je";

/**
 * Render resolved ordering keys, applying the #195 nulls-last pin (`NULLS LAST` in
 * both directions — PG + SQLite ≥ 3.30). `alias` qualifies each key's column.
 */
function renderOrderKeys(keys: readonly ViewOrderKey[], alias: string): string {
  return keys
    .map((k) => `${alias}.${quoteIfNeeded(k.column)} ${k.dir.toUpperCase()} NULLS LAST`)
    .join(", ");
}

/** Lower a resolved computed expression tree (#195 origin.computed) to a SQL scalar expression. */
/** An inlined `first` correlates with the row it sits in; without that alias the subquery
 *  would compare against `.fk` and the view would fail only when it is applied. */
function requireOuterAlias(column: Extract<SelectColumn, { kind: "first" }>): string {
  const outer = column.outerAlias;
  if (outer === undefined || outer.length === 0) {
    throw new Error(`view-ddl-emit: an inlined origin.first for "${column.fieldName}" has no outer alias to correlate with.`);
  }
  return outer;
}

function renderExpr(node: ViewExprNode, options: EmitOptions): string {
  const dialect = options.dialect;
  switch (node.kind) {
    case "col":
      return quoteRef(node.ref);
    case "lit":
      return sqlLiteral(node.value, options.dialect);
    case "cmp": {
      const op = FILTER_OP_SQL[node.op];
      if (!op) throw new Error(`view-ddl-emit: unsupported computed comparison operator "${node.op}".`);
      return `${renderExpr(node.left, options)} ${op} ${renderExpr(node.right, options)}`;
    }
    case "nullTest":
      return `${renderExpr(node.arg, options)} IS ${node.negated ? "NOT " : ""}NULL`;
    case "not":
      return `NOT (${renderExpr(node.arg, options)})`;
    case "logic": {
      const joiner = node.op === "and" ? " AND " : " OR ";
      return `(${node.args.map((a) => renderExpr(a, options)).join(joiner)})`;
    }
    case "coalesce":
      return `COALESCE(${node.args.map((a) => renderExpr(a, options)).join(", ")})`;
    case "first":
      return firstSubquery(node.column, options, requireOuterAlias(node.column));
    case "now":
      return relativeNowSql(node.value.duration, node.value.temporal, dialect, node.value.startOf);
    case "case": {
      const arms = node.whens.map((w) => ` WHEN ${renderExpr(w.when, options)} THEN ${renderExpr(w.then, options)}`).join("");
      const head = node.operand !== undefined ? `CASE ${renderExpr(node.operand, options)}` : "CASE";
      const otherwise = node.else !== undefined ? ` ELSE ${renderExpr(node.else, options)}` : "";
      return `(${head}${arms}${otherwise} END)`;
    }
    case "fn":
      return renderFn(node.name, node.args.map((a) => renderExpr(a, options)), node.args, dialect);
    case "cast":
      return `CAST(${renderExpr(node.arg, options)} AS ${castTypeSql(node.to, dialect)})`;
    case "agg":
      return aggregateSql(node.column, options);
    case "call": {
      if (dialect !== "postgres") {
        throw new CodegenError(`view-ddl-emit: origin.function "${node.name}" calls a database function, which SQLite does not have.`);
      }
      const fn = `${quoteIfNeeded(node.schema ?? DEFAULT_DB_SCHEMA_POSTGRES)}.${quoteIfNeeded(node.name)}`;
      return `${fn}(${node.args.map((a) => renderExpr(a, options)).join(", ")})`;
    }
  }
}

/**
 * rc.21 part B (U11, U13): one function of the closed set, in the dialect's spelling. Where SQLite
 * has no function of the same meaning it is spelled from ones it has; where it cannot be, the
 * emitter refuses rather than write SQL that means something else.
 */
function renderFn(name: string, args: readonly string[], nodes: readonly ViewExprNode[], dialect: EmitOptions["dialect"]): string {
  const pg = dialect === "postgres";
  const list = args.join(", ");
  switch (name) {
    case "lower": return `LOWER(${list})`;
    case "upper": return `UPPER(${list})`;
    case "btrim": return pg ? `BTRIM(${list})` : `TRIM(${list})`;
    case "replace": return `REPLACE(${list})`;
    case "nullif": return `NULLIF(${list})`;
    case "length": return pg ? `CHAR_LENGTH(${list})` : `LENGTH(${list})`;
    // fix round M9: SQLite's substr counts a non-positive start from the end, and has no left/right;
    // these spellings give Postgres's meaning for every count (a negative one included).
    case "substring": {
      if (pg) return `SUBSTR(${list})`;
      const [str, start, len] = args;
      const from1 = len === undefined ? `SUBSTR(${str}, 1)` : `SUBSTR(${str}, 1, MAX((${len}) + (${start}) - 1, 0))`;
      return `(CASE WHEN ${start} >= 1 THEN SUBSTR(${list}) ELSE ${from1} END)`;
    }
    case "left":
      return pg ? `LEFT(${list})`
        : `(CASE WHEN ${args[1]} >= 0 THEN SUBSTR(${args[0]}, 1, ${args[1]}) ELSE SUBSTR(${args[0]}, 1, MAX(LENGTH(${args[0]}) + (${args[1]}), 0)) END)`;
    case "right":
      return pg ? `RIGHT(${list})`
        : `(CASE WHEN ${args[1]} > 0 THEN SUBSTR(${args[0]}, -(${args[1]})) WHEN ${args[1]} = 0 THEN '' ELSE SUBSTR(${args[0]}, 1 - (${args[1]})) END)`;
    case "concat":
      return pg ? `CONCAT(${list})` : `(${args.map((a) => `COALESCE(CAST(${a} AS TEXT), '')`).join(" || ")})`;
    case "concatWs": {
      if (pg) return `CONCAT_WS(${list})`;
      // Each non-null value is prefixed with the separator, and the first separator dropped.
      const [sep, ...rest] = args;
      const joined = rest.map((a) => `COALESCE(${sep} || CAST(${a} AS TEXT), '')`).join(" || ");
      return `(CASE WHEN ${sep} IS NULL THEN NULL ELSE SUBSTR(${joined}, LENGTH(${sep}) + 1) END)`;
    }
    case "splitPart": {
      if (pg) return `SPLIT_PART(${list})`;
      // SQLite has no split_part. The first part is spelled with instr/substr; any other is refused.
      const n = nodes[2];
      if (n?.kind !== "lit" || n.value !== 1) {
        throw new CodegenError("view-ddl-emit: splitPart on SQLite is lowered only for the first part (a literal 1); SQLite has no split_part.");
      }
      const [str, delim] = args;
      return `(CASE WHEN INSTR(${str}, ${delim}) = 0 THEN ${str} ELSE SUBSTR(${str}, 1, INSTR(${str}, ${delim}) - 1) END)`;
    }
    case "greatest":
    case "least": {
      if (pg) return `${name.toUpperCase()}(${list})`;
      if (args.length === 1) return args[0]!;
      // SQLite's scalar max/min return NULL if any argument is; Postgres's skip NULLs. Each slot
      // falls back to the others, so the result is the max (min) of the non-null values, NULL
      // only when every one is.
      const slots = args.map((a, i) => `COALESCE(${[a, ...args.filter((_, j) => j !== i)].join(", ")})`);
      return `${name === "greatest" ? "MAX" : "MIN"}(${slots.join(", ")})`;
    }
  }
  throw new Error(`view-ddl-emit: unknown expression function "${name}".`);
}

/** rc.21 part B (U12): the column type a cast names, in the dialect's spelling. */
function castTypeSql(to: CastTarget, dialect: EmitOptions["dialect"]): string {
  const pg = dialect === "postgres";
  // N1: a field's own column type is spelled by the table DDL's own function.
  if (pg && to.column !== undefined) return pgType(to.column);
  switch (to.subType) {
    case "string": {
      if (!pg) return "TEXT";
      const sp = to.spelling;
      if (sp?.kind === "char") return `CHARACTER(${sp.length ?? 1})`;
      if (sp?.kind === "varchar") return sp.length !== undefined ? `VARCHAR(${sp.length})` : "VARCHAR";
      return "TEXT";
    }
    case "int": return pg ? "INTEGER" : "INTEGER";
    case "long": return pg ? "BIGINT" : "INTEGER";
    case "double": return pg ? "DOUBLE PRECISION" : "REAL";
    case "float": return pg ? "REAL" : "REAL";
    case "decimal": return "NUMERIC";
    case "boolean": return pg ? "BOOLEAN" : "INTEGER";
    case "date": return pg ? "DATE" : "TEXT";
    case "timestamp": return pg ? "TIMESTAMPTZ" : "TEXT";
    case "uuid": return pg ? "UUID" : "TEXT";
  }
  throw new Error(`view-ddl-emit: a cast to "${to.subType}" has no column type.`);
}

/**
 * Lower an `origin.first` column (#195) to a correlated scalar subquery. The subquery
 * keys on the OUTER base alias (`baseAlias`), so it composes with the view's GROUP BY
 * (the base PK is always a grouped passthrough column). The child PK ascending is
 * ALWAYS appended as the final tie-breaker so equal-order rows stay byte-deterministic.
 */
function renderFirst(
  c: Extract<SelectColumn, { kind: "first" }>,
  options: EmitOptions,
  baseAlias: string,
): string {
  return `${firstSubquery(c, options, c.outerAlias ?? baseAlias)} AS ${quoteIfNeeded(c.dbColAlias)}`;
}

/** origin.first's correlated scalar subquery, keyed on `baseAlias` (the view's base, or the
 *  alias an entity-derived field is reached on). */
function firstSubquery(
  c: Extract<SelectColumn, { kind: "first" }>,
  options: EmitOptions,
  baseAlias: string,
): string {
  const childTable = options.joinTables[c.childEntity];
  if (!childTable) {
    throw new Error(`view-ddl-emit: no table name registered for origin.first child entity "${c.childEntity}".`);
  }
  // The selected row is the LAST join's; the first hop is the correlated one.
  const term = c.innerJoins !== undefined && c.innerJoins.length > 0 ? c.innerJoins[c.innerJoins.length - 1]!.alias : c.childAlias;
  const of = `${term}.${quoteIfNeeded(c.sourceColumn)}`;
  let prev = c.childAlias;
  let joins = "";
  for (const j of c.innerJoins ?? []) {
    const table = options.joinTables[j.entity];
    if (!table) throw new Error(`view-ddl-emit: no table name registered for origin.first hop entity "${j.entity}".`);
    const on = j.referenceHolder === "source"
      ? `${j.alias}.${quoteIfNeeded(j.pkColumn)} = ${prev}.${quoteIfNeeded(j.fkColumn)}`
      : `${j.alias}.${quoteIfNeeded(j.fkColumn)} = ${prev}.${quoteIfNeeded(j.pkColumn)}`;
    const scope = j.tphScope !== undefined
      ? ` AND ${j.alias}.${quoteIfNeeded(j.tphScope.column)}${tphScopeSql(j.tphScope.values, (v) => sqlLiteral(v, options.dialect))}`
      : "";
    joins += ` INNER JOIN ${viewRelation(j.entity, table, options)} ${j.alias} ON ${on}${scope}`;
    prev = j.alias;
  }
  const fk = quoteIfNeeded(c.fkColumn);
  const pk = quoteIfNeeded(c.pkColumn);
  // Mirror renderJoin's ON clause, with the child in the subquery and the base outside.
  //   referenceHolder "source" → FK on base:  child.pk = base.fk   (belongs-to)
  //   referenceHolder "target" → FK on child: child.fk = base.pk   (has-many)
  const correlation = c.referenceHolder === "source"
    ? `${c.childAlias}.${pk} = ${baseAlias}.${fk}`
    : `${c.childAlias}.${fk} = ${baseAlias}.${pk}`;
  const filterClause = c.filter ? ` AND ${renderFilterCond(c.filter, options)}` : "";
  // The @orderBy keys carry the nulls-last pin; the appended PK tie-breaker never does
  // (a primary key is non-null, so NULLS LAST would be noise). Its ASC direction makes
  // equal-order rows byte-deterministic.
  const tieBreak = `${term}.${quoteIfNeeded(c.childPkColumn)} ASC`;
  const orderKeys = c.orderBy.length > 0
    ? `${renderOrderKeys(c.orderBy, term)}, ${tieBreak}`
    : tieBreak;
  return (
    `(SELECT ${of} FROM ${viewRelation(c.childEntity, childTable, options)} ${c.childAlias}${joins}` +
    ` WHERE ${correlation}${filterClause} ORDER BY ${orderKeys} LIMIT 1)`
  );
}

type CollectColumn = Extract<SelectColumn, { kind: "collectAgg" | "collectObjectAgg" }>;

/** Alias of the grouped inner query in a two-level SQLite view. */
const GROUPED_ALIAS = "mo_g";
/** Alias of the sorted element subquery in a SQLite collect column. */
const SORTED_ALIAS = "mo_s";

/**
 * How a SQLite collect column orders its elements. Each element is stored as a JSON array
 * `[key1, …, keyN, payload]`, or as the bare value when `bare` is set (a `@distinct`
 * collect orders by the value itself).
 */
interface SqliteCollectLayout {
  readonly keys: readonly { readonly expr: string; readonly order: string }[];
  readonly payload: string;
  readonly bare: boolean;
  /** Wrap each element in json() when re-aggregating — true for a JSON object payload. */
  readonly json: boolean;
}

function sqliteCollectLayout(c: CollectColumn): SqliteCollectLayout {
  const col = (name: string): string => `${c.sourceAlias}.${quoteIfNeeded(name)}`;
  const orderKeys = c.orderBy.map((k) => ({ expr: col(k.column), order: `${k.dir.toUpperCase()} NULLS LAST` }));
  if (c.kind === "collectObjectAgg") {
    const pairs = c.members.map((m) => `'${m.memberName}', ${col(m.sourceColumn)}`).join(", ");
    // Default element order is the related entity's PK; an explicit @orderBy leads with the
    // PK appended as a tie-break, so equal-order rows stay byte-deterministic.
    return {
      keys: [...orderKeys, { expr: col(c.joinedPkColumn), order: "ASC" }],
      payload: `json_object(${pairs})`,
      bare: false,
      json: true,
    };
  }
  const src = col(c.sourceColumn);
  // @distinct always orders by the value; otherwise an explicit @orderBy, else value ascending.
  if (c.distinct) return { keys: [], payload: src, bare: true, json: false };
  return {
    keys: orderKeys.length > 0 ? orderKeys : [{ expr: src, order: "ASC" }],
    payload: src,
    bare: false,
    json: false,
  };
}

/**
 * SQLite collect, inner half: the grouped query aggregates the related rows UNSORTED, each
 * element carrying its sort keys. Ordering happens in the outer query
 * ({@link sqliteCollectOuter}).
 *
 * Why two levels. The ordered aggregate `json_group_array(x ORDER BY …)` needs SQLite 3.44,
 * and a database holding such a view will not open on anything older (Ubuntu 22.04 ships
 * 3.37). Before 3.44 the only way to order an aggregate's input is to aggregate over a
 * sorted subquery — and a subquery cannot read an aggregate of the query around it
 * ("misuse of aggregate function"), so the sort has to sit one query further out, reading
 * the grouped result as a plain column. Measured on SQLite 3.35.5, 3.37.2, 3.44 and 3.53.
 *
 * This also keeps whole-object elements as JSON objects: without an in-aggregate ORDER BY
 * `json_group_array(json_array(…, json_object(…)))` nests correctly, where on 3.44
 * `json_group_array(json_object(…) ORDER BY …)` returned an array of quoted strings.
 */
function sqliteCollectInner(c: CollectColumn): string {
  const layout = sqliteCollectLayout(c);
  const guard = `${c.sourceAlias}.${quoteIfNeeded(c.joinedPkColumn)} IS NOT NULL`;
  const element = layout.bare
    ? `DISTINCT ${layout.payload}`
    : `json_array(${[...layout.keys.map((k) => k.expr), layout.payload].join(", ")})`;
  return `COALESCE(json_group_array(${element}) FILTER (WHERE ${guard}), json_array())`;
}

/** SQLite collect, outer half: sort the grouped column's elements and re-aggregate them. */
function sqliteCollectOuter(c: CollectColumn): string {
  const layout = sqliteCollectLayout(c);
  const grouped = `${GROUPED_ALIAS}.${quoteIfNeeded(c.dbColAlias)}`;
  const at = (i: number): string => `json_extract(${JSON_EACH_ALIAS}.value, '$[${i}]')`;
  const value = layout.bare ? `${JSON_EACH_ALIAS}.value` : at(layout.keys.length);
  const orderBy = layout.bare
    ? `${JSON_EACH_ALIAS}.value ASC`
    : layout.keys.map((k, i) => `${at(i)} ${k.order}`).join(", ");
  const element = layout.json ? `json(${SORTED_ALIAS}.v)` : `${SORTED_ALIAS}.v`;
  return (
    `(SELECT json_group_array(${element}) FROM (SELECT ${value} AS v FROM json_each(${grouped}) ${JSON_EACH_ALIAS}` +
    ` ORDER BY ${orderBy}) ${SORTED_ALIAS}) AS ${quoteIfNeeded(c.dbColAlias)}`
  );
}

const isCollect = (c: SelectColumn): c is CollectColumn =>
  c.kind === "collectAgg" || c.kind === "collectObjectAgg";

/** bug `cast`: a column the declared type must win over, cast to it on Postgres (SQLite views are untyped). */
function cast(sql: string, to: SqlType | undefined, dialect: EmitOptions["dialect"]): string {
  return to === undefined || dialect !== "postgres" ? sql : `CAST(${sql} AS ${pgType(to)})`;
}

function renderColumn(c: SelectColumn, options: EmitOptions, baseAlias: string): string {
  const dialect = options.dialect;
  const alias = quoteIfNeeded(c.dbColAlias);

  if (c.kind === "passthrough") {
    return `${cast(`${c.sourceAlias}.${quoteIfNeeded(c.sourceColumn)}`, c.castTo, dialect)} AS ${alias}`;
  }

  if (c.kind === "aggregate" || c.kind === "predicateAgg") {
    return `${aggregateSql(c, options)} AS ${alias}`;
  }

  if (c.kind === "element") {
    return `${grainElementSql(c, options)} AS ${alias}`;
  }

  if (c.kind === "collectAgg") {
    const src = `${c.sourceAlias}.${quoteIfNeeded(c.sourceColumn)}`;
    const guard = `${c.sourceAlias}.${quoteIfNeeded(c.joinedPkColumn)} IS NOT NULL`;
    const distinctKw = c.distinct ? "DISTINCT " : "";
    // Element order: @distinct always orders by the value (PG's array_agg(DISTINCT x
    // ORDER BY x) co-occurrence rule); otherwise an explicit @orderBy, else the
    // value-ascending default (both for conformance byte-stability).
    const orderClause = !c.distinct && c.orderBy.length > 0
      ? `ORDER BY ${renderOrderKeys(c.orderBy, c.sourceAlias)}`
      : `ORDER BY ${src} ASC`;
    if (dialect === "sqlite") {
      // Unsorted here; the outer query of the two-level SQLite view sorts it (see
      // sqliteCollectInner / sqliteCollectOuter).
      return `${sqliteCollectInner(c)} AS ${alias}`;
    }
    return `COALESCE(array_agg(${distinctKw}${src} ${orderClause}) FILTER (WHERE ${guard}), '{}') AS ${alias}`;
  }

  if (c.kind === "collectObjectAgg") {
    if (dialect === "sqlite") {
      // SQLite: unsorted here; the outer query of the two-level view sorts it.
      return `${sqliteCollectInner(c)} AS ${alias}`;
    }
    // #335 whole-object rollup. jsonb, not json: PG's `json` has neither an equality
    // nor an ordering operator, so `json_agg(json_build_object(…) ORDER BY …)` does not
    // run — verified against a real PG 15.
    const guard = `${c.sourceAlias}.${quoteIfNeeded(c.joinedPkColumn)} IS NOT NULL`;
    const pk = `${c.sourceAlias}.${quoteIfNeeded(c.joinedPkColumn)}`;
    // Element order: the related entity's PK ascending by default — "value ascending"
    // is meaningless for an object (and does not parse on PG json). An explicit
    // @orderBy leads, with the PK appended as a tie-break so equal-order rows stay
    // byte-deterministic. The SCALAR arm above deliberately keeps its no-tie-break
    // behaviour: adding one there would alter emitted SQL for every existing project.
    const orderClause = c.orderBy.length > 0
      ? `ORDER BY ${renderOrderKeys(c.orderBy, c.sourceAlias)}, ${pk} ASC`
      : `ORDER BY ${pk} ASC`;
    // The JSON key is the VO MEMBER name; the value reads the TERMINAL entity's
    // physical column. Those two differ whenever a field carries @column.
    const pairs = c.members
      .map((m) => `'${m.memberName}', ${c.sourceAlias}.${quoteIfNeeded(m.sourceColumn)}`)
      .join(", ");
    // PG's jsonb_build_object already yields real jsonb, so jsonb_agg nests it correctly
    // with no wrapper — verified against a real engine, not assumed by symmetry.
    return `COALESCE(jsonb_agg(jsonb_build_object(${pairs}) ${orderClause}) FILTER (WHERE ${guard}), '[]'::jsonb) AS ${alias}`;
  }

  if (c.kind === "computed") {
    return `${cast(renderExpr(c.expr, options), c.castTo, dialect)} AS ${alias}`;
  }

  // first — a correlated scalar subquery keyed on the base alias.
  return renderFirst(c, options, baseAlias);
}

/** A scalar aggregate or an any/all column's expression (no alias): a column, or (U13) read by a computed. */
function aggregateSql(c: AggregateColumn, options: EmitOptions): string {
  const dialect = options.dialect;
  if (c.kind === "aggregate") {
    const src = `${c.sourceAlias}.${quoteIfNeeded(c.sourceColumn)}`;
    // aggregate — use DISTINCT for count() over joined PKs to avoid join inflation.
    // A scoping @filter renders as postgres `FILTER (WHERE …)`; sqlite (no aggregate
    // FILTER pre-3.30) uses the portable `CASE WHEN … END` argument form.
    const cond = c.filter ? renderFilterCond(c.filter, options) : undefined;
    if (c.agg === "count") {
      if (cond && dialect === "sqlite") return `COUNT(DISTINCT CASE WHEN ${cond} THEN ${src} END)`;
      if (cond) return `COUNT(DISTINCT ${src}) FILTER (WHERE ${cond})`;
      return `COUNT(DISTINCT ${src})`;
    }
    const fn = c.agg.toUpperCase();
    if (cond && dialect === "sqlite") return `${fn}(CASE WHEN ${cond} THEN ${src} END)`;
    if (cond) return `${fn}(${src}) FILTER (WHERE ${cond})`;
    return `${fn}(${src})`;
  }
  // #195 any/all. The phantom-row guard (joined.pk IS NOT NULL) EXCLUDES null-extended
  // LEFT-JOIN non-matches, so the empty-related-set pins hold: any=false / all=true.
  const pred = renderFilterCond(c.pred, options);
  const guard = `${c.sourceAlias}.${quoteIfNeeded(c.joinedPkColumn)} IS NOT NULL`;
  if (dialect === "sqlite") {
    // No boolean aggregates: MAX≡bool_or, MIN≡bool_and over 1/0. The outer CASE yields
    // NULL (not 0) for phantom rows so MIN/MAX ignore them — the COALESCE default then
    // supplies the empty-set pin (0 for any, 1 for all).
    const fn = c.quant === "any" ? "MAX" : "MIN";
    const empty = c.quant === "any" ? "0" : "1";
    return `COALESCE(${fn}(CASE WHEN ${guard} THEN (CASE WHEN ${pred} THEN 1 ELSE 0 END) END), ${empty})`;
  }
  const fn = c.quant === "any" ? "bool_or" : "bool_and";
  const empty = c.quant === "any" ? "FALSE" : "TRUE";
  return `COALESCE(${fn}(${pred}) FILTER (WHERE ${guard}), ${empty})`;
}

/** The alias of a `@grain` view's element relation (its `value` and position). */
const GRAIN_ALIAS = "mo_el";

/** rc.21 part B (U14): a grain element member, or the element's 1-based position. */
function grainElementSql(c: GrainColumn, options: EmitOptions): string {
  const pg = options.dialect === "postgres";
  if (c.member === undefined) {
    // WITH ORDINALITY is a bigint; a field.int position is cast to it.
    if (!pg) return `(${GRAIN_ALIAS}.key + 1)`;
    return c.castTo.kind === "integer" && c.castTo.bits === 64 ? `${GRAIN_ALIAS}.ordinality` : `CAST(${GRAIN_ALIAS}.ordinality AS ${pgType(c.castTo)})`;
  }
  const key = c.member.replace(/'/g, "''");
  if (!pg) return `json_extract(${GRAIN_ALIAS}.value, '$.${key.replace(/"/g, '""')}')`;
  const text = `(${GRAIN_ALIAS}.value ->> '${key}')`;
  return c.castTo.kind === "text" && c.castTo.maxLength === undefined && c.castTo.variant === undefined
    ? text : `CAST(${text} AS ${pgType(c.castTo)})`;
}

/** A TPH scope's comparison after its column: ` = v` for one value, ` IN (a, b)` for several. */
export function tphScopeSql(values: readonly (string | number)[], literal: (v: string | number) => string): string {
  return values.length === 1 ? ` = ${literal(values[0]!)}` : ` IN (${values.map(literal).join(", ")})`;
}

/**
 * A view's text: the body alone (`bodyOnly`), or `CREATE VIEW <name> AS` and the body, ended by
 * `;`. The body is written one level in, and its clauses at that level.
 */
export function viewDdlText(quotedName: string, bodyOnly: boolean | undefined, body: (w: CodeWriter) => void): string {
  const w = new CodeWriter({ trailingComma: false });
  if (bodyOnly !== true) w.line(`CREATE VIEW ${quotedName} AS`);
  w.indented(() => body(w));
  const text = w.toString().trimEnd();
  return bodyOnly === true ? text : `${text};`;
}

/** A `SELECT` and its column list, one per line one level in, comma-separated. */
export function writeSelectList(w: CodeWriter, columns: readonly string[]): void {
  w.line("SELECT");
  w.indented(() => {
    columns.forEach((c, i) => w.line(i < columns.length - 1 ? `${c},` : c));
  });
}

/** One LEFT OUTER JOIN per node, the node's own joins after it, every one at the same level. */
function writeJoin(
  w: CodeWriter,
  node: JoinNode,
  parentAlias: string,
  options: EmitOptions,
): void {
  const table = options.joinTables[node.targetEntity];
  if (!table) {
    throw new Error(
      `view-ddl-emit: no table name registered for joined entity "${node.targetEntity}".`,
    );
  }
  // JoinNode carries physical column names already resolved by extractViewSpec
  // (naming strategy + @column applied); quote them if the strategy produced a
  // case-sensitive identifier.
  const fkCol = quoteIfNeeded(node.fkColumn);
  const pkCol = quoteIfNeeded(node.pkColumn);
  const childAlias = node.alias;
  // referenceHolder = "source" → FK on parent (source): child.pk = parent.fk  (belongs-to)
  // referenceHolder = "target" → FK on child  (target): child.fk = parent.pk  (has-many)
  const onClause = node.referenceHolder === "source"
    ? `${childAlias}.${pkCol} = ${parentAlias}.${fkCol}`
    : `${childAlias}.${fkCol} = ${parentAlias}.${pkCol}`;
  // Every generated view join is LEFT OUTER.
  const joinKw = "LEFT OUTER JOIN";
  // A join onto a TPH level keeps only its rows of the shared table.
  const scope = node.tphScope !== undefined
    ? ` AND ${childAlias}.${quoteIfNeeded(node.tphScope.column)}${tphScopeSql(node.tphScope.values, (v) => sqlLiteral(v, options.dialect))}`
    : "";
  w.line(`${joinKw} ${viewRelation(node.targetEntity, table, options)} ${childAlias} ON ${onClause}${scope}`);
  for (const childJoin of node.children) writeJoin(w, childJoin, childAlias, options);
}

export function emitViewDdl(spec: ViewSpec, options: EmitOptions): string {
  // rc.21 part B (U15): the member bodies follow this one, UNIONed. Each reads its own base.
  const members = (spec.union?.members ?? []).map((m) => {
    const table = options.joinTables[m.joinTree.baseEntity];
    if (table === undefined) throw new Error(`view-ddl-emit: no table name registered for union member base "${m.joinTree.baseEntity}".`);
    return { spec: m, options: { ...options, baseTableName: table } };
  });
  const union = spec.union?.all === true ? "UNION ALL" : "UNION";
  return viewDdlText(quoteIfNeeded(spec.viewName), options.bodyOnly, (w) => {
    writeViewBody(w, spec, options);
    for (const m of members) {
      w.line(union);
      writeViewBody(w, m.spec, m.options);
    }
  });
}

/** A @grain view's array column on its base row. */
function grainCol(spec: ViewSpec): string {
  return `${spec.joinTree.baseAlias}.${quoteIfNeeded(spec.grain!.column)}`;
}

/** One SELECT of a view: its columns, base, grain, joins, WHERE and GROUP BY. */
function writeViewBody(w: CodeWriter, spec: ViewSpec, options: EmitOptions): void {
  // SQLite orders collect elements in an outer query over the grouped one — see
  // sqliteCollectInner for why. Every other column passes straight through. The grouped
  // query sits at the outer one's level inside its parentheses.
  const collects = options.dialect === "sqlite" && spec.selectSpec.columns.some(isCollect);
  if (!collects) {
    writeGroupedBody(w, spec, options);
    return;
  }
  writeSelectList(w, spec.selectSpec.columns.map((c) => isCollect(c)
    ? sqliteCollectOuter(c)
    : `${GROUPED_ALIAS}.${quoteIfNeeded(c.dbColAlias)} AS ${quoteIfNeeded(c.dbColAlias)}`));
  w.line("FROM (");
  writeGroupedBody(w, spec, options);
  w.line(`) ${GROUPED_ALIAS}`);
}

/** The grouped SELECT: its columns, base, grain, joins, WHERE and GROUP BY. */
function writeGroupedBody(w: CodeWriter, spec: ViewSpec, options: EmitOptions): void {
  writeSelectList(w, spec.selectSpec.columns.map((c) => renderColumn(c, options, spec.joinTree.baseAlias)));
  // rc.21 part B (U14): a @grain view reads one row per element of the base row's jsonb array.
  const grain = spec.grain === undefined ? ""
    : options.dialect === "postgres"
      // fix round M3: a row whose value is JSON null, an object or a scalar has no element (rather than
      // failing the whole query on Postgres, or iterating an object's keys on SQLite).
      ? ` CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(${grainCol(spec)}) = 'array' THEN ${grainCol(spec)} END) WITH ORDINALITY AS ${GRAIN_ALIAS}(value, ordinality)`
      : ` CROSS JOIN json_each(CASE WHEN json_type(${grainCol(spec)}) = 'array' THEN ${grainCol(spec)} END) ${GRAIN_ALIAS}`;
  w.line(`FROM ${viewRelation(spec.joinTree.baseEntity, options.baseTableName, options)} ${spec.joinTree.baseAlias}${grain}`);
  for (const j of spec.joinTree.joins) writeJoin(w, j, spec.joinTree.baseAlias, options);
  // #207 — a projection-level row @filter is an outer WHERE that scopes which base
  // rows the view returns. It renders AFTER the joins and BEFORE any GROUP BY (it
  // filters rows, not aggregate groups — a post-aggregate HAVING is a separate concern).
  if (spec.where !== undefined) w.line(`WHERE ${renderFilterCond(spec.where, options)}`);
  if (spec.groupBy.length > 0) w.line(`GROUP BY ${spec.groupBy.map(quoteRef).join(", ")}`);
}
