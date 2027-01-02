import type { ColumnNamingStrategy, ExprNode, MetaData, TextSortCaseValue } from "@metaobjectsdev/metadata";
import {
  TYPE_FIELD, TYPE_IDENTITY, TYPE_ORIGIN,
  IDENTITY_SUBTYPE_PRIMARY,
  IDENTITY_ATTR_FIELDS,
  OBJECT_SUBTYPE_ENTITY, OBJECT_SUBTYPE_REPORT,
  isReadOnlySource, isWritableSource,
  DEFAULT_COLUMN_NAMING_STRATEGY,
  FIELD_SUBTYPE_DURATION, FIELD_SUBTYPE_ENUM,
  MetaSource, SOURCE_ATTR_SCHEMA, SOURCE_ROLE_PRIMARY,
  storedEnumValue, stringValueMapOf,
  resolveTableName, resolveTableSchema, resolveColumnName,
  durationToStoredMicros, formatPostgresInterval, parseDurationLiteral,
} from "@metaobjectsdev/metadata";
import { MetadataError } from "./errors.js";
import { intValueMapOf } from "./type-coercer.js";
import { compileCondition } from "./condition.js";
import type {
  Dialect, WhereClause, OrderBy, PrimitiveValue, Row,
  SelectSpec, InsertSpec, UpdateSpec, DeleteSpec, CountSpec, TableTarget,
} from "./persistence-driver.js";

export { resolveTableName } from "@metaobjectsdev/metadata";

/** The relation writes target: its primary table and, when its source declares one, its @schema. */
export function tableTarget(entity: MetaData): TableTarget {
  const schema = resolveTableSchema(entity);
  return schema === undefined ? { table: resolveTableName(entity) } : { table: resolveTableName(entity), schema };
}

/**
 * The relation reads select from: an own read-only source (`@role: primary` first, else an own
 * `@role: replica` view on a write-through / extended entity) when declared, else `tableTarget`.
 */
export function readTableTarget(entity: MetaData): TableTarget {
  const ownSources = entity.ownChildren().filter((c): c is MetaSource => c instanceof MetaSource && c.isReadOnly());
  const readSource = ownSources.find((s) => s.role === SOURCE_ROLE_PRIMARY) ?? ownSources[0];
  if (readSource !== undefined && readSource.physicalName !== "") {
    const schema = readSource.attr(SOURCE_ATTR_SCHEMA);
    return typeof schema === "string" && schema !== ""
      ? { table: readSource.physicalName, schema }
      : { table: readSource.physicalName };
  }
  return tableTarget(entity);
}

/** True when `entity` declares an own read-only source beside a writable table (write-through / extended). */
export function hasOwnReadView(entity: MetaData): boolean {
  // ADR-0039: own — the read view is classified by the source the object itself declares.
  if (!entity.ownChildren().some(isReadOnlySource)) return false;
  // ADR-0039: resolving for an entity, which may inherit its table through extends; own for any
  // other object, whose read-only-ness no `extends` changes.
  const sources = entity.subType === OBJECT_SUBTYPE_ENTITY ? entity.children() : entity.ownChildren();
  return sources.some(isWritableSource);
}

export type Filter =
  | Record<string, FilterValue>
  | ({ $and: Filter[]; $or?: Filter[] | undefined } & Record<string, FilterValue | Filter[] | undefined>)
  | ({ $or: Filter[]; $and?: Filter[] | undefined } & Record<string, FilterValue | Filter[] | undefined>);

export type FilterValue =
  | string | number | boolean | null
  | (string | number)[]
  | {
      $eq?: string | number | boolean | null | undefined;
      $ne?: string | number | boolean | null | undefined;
      $gt?: string | number | undefined;
      $gte?: string | number | undefined;
      $lt?: string | number | undefined;
      $lte?: string | number | undefined;
      $like?: string | undefined;
      /** Case-INSENSITIVE LIKE (`%`/`_` wildcards), as a REST list's `?search` matches. */
      $ilike?: string | undefined;
      $in?: (string | number)[] | undefined;
      $isNull?: boolean | undefined;
    };

export type OrderBySpec = [string, "asc" | "desc"] | [string, "asc" | "desc", TextSortCaseValue];

export interface QueryOpts {
  orderBy?: OrderBySpec | OrderBySpec[];
  limit?: number;
  offset?: number;
}

export function resolvePkFields(entity: MetaData): string[] {
  // Effective children (own + inherited via super) so a TPH subtype resolves
  // the discriminator base's primary identity (FR-017).
  const primary = entity.children().find(
    (c) => c.type === TYPE_IDENTITY && c.subType === IDENTITY_SUBTYPE_PRIMARY,
  );
  if (!primary) {
    throw new MetadataError(`Entity '${entity.name}' has no primary identity`, { entity: entity.name });
  }
  const attr = primary.attr(IDENTITY_ATTR_FIELDS);
  if (!Array.isArray(attr) || attr.length === 0) {
    throw new MetadataError(`Entity '${entity.name}' primary identity has no @fields`, { entity: entity.name });
  }
  return attr.map(String);
}

function listFieldNames(entity: MetaData): string[] {
  const out: string[] = [];
  // Effective children so a TPH subtype's column set is base fields + own.
  for (const child of entity.children()) {
    if (child.type === TYPE_FIELD) out.push(child.name);
  }
  return out;
}

/** Non-derived field names stored on the write table (excludes `origin.*` view-only fields). */
export function listWritableFieldNames(entity: MetaData): string[] {
  const out: string[] = [];
  for (const child of entity.children()) {
    if (child.type !== TYPE_FIELD) continue;
    // ADR-0039 own (category 4): origin.* never inherits (ADR-0029).
    if (child.ownChildren().some((c) => c.type === TYPE_ORIGIN)) continue;
    out.push(child.name);
  }
  return out;
}

function getField(entity: MetaData, fieldName: string): MetaData {
  const f = entity.children().find((c) => c.type === TYPE_FIELD && c.name === fieldName);
  if (!f) {
    throw new MetadataError(
      `Unknown field '${fieldName}' on entity '${entity.name}'`,
      { entity: entity.name },
    );
  }
  return f;
}

/**
 * The column name of each field, kept per entity and naming strategy: every statement names every
 * column, and the rule is a chain of string replacements. Only a FROZEN entity is remembered (its
 * fields and their @column can no longer change), as `MetaData.cached` does.
 */
const columnNames = new WeakMap<MetaData, Map<ColumnNamingStrategy, Map<string, string>>>();

function columnOf(entity: MetaData, fieldName: string, strategy: ColumnNamingStrategy): string {
  const known = columnNames.get(entity)?.get(strategy)?.get(fieldName);
  if (known !== undefined) return known;
  const column = resolveColumnName(getField(entity, fieldName), strategy);
  if (entity.isFrozen()) {
    let byStrategy = columnNames.get(entity);
    if (byStrategy === undefined) columnNames.set(entity, (byStrategy = new Map()));
    let byField = byStrategy.get(strategy);
    if (byField === undefined) byStrategy.set(strategy, (byField = new Map()));
    byField.set(fieldName, column);
  }
  return column;
}

function rowToColumns(entity: MetaData, data: Row, strategy: ColumnNamingStrategy): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(data)) {
    out[columnOf(entity, k, strategy)] = v;
  }
  return out;
}

/**
 * Returns null when `filter` has no clauses ({}, { $and: [] }, or { $or: [] }) — meaning
 * "match all" (callers should treat null the same as omitting the where clause entirely).
 * Every key on `filter` — `$and`, `$or`, and field entries — takes part, joined with AND.
 */
export function compileFilter(
  entity: MetaData,
  filter: Filter,
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
  dialect?: Dialect,
): WhereClause | null {
  if (filter === null || typeof filter !== "object" || Array.isArray(filter)) {
    throw new MetadataError(`Filter on entity '${entity.name}' must be an object`, { entity: entity.name });
  }
  const clauses: WhereClause[] = [];
  for (const [key, value] of Object.entries(filter)) {
    if (key === "$and") {
      if (value === undefined) continue;
      if (!Array.isArray(value)) {
        throw new MetadataError(`Filter '$and' expects an array of filters`, { entity: entity.name });
      }
      for (const f of value as Filter[]) {
        const c = compileFilter(entity, f, strategy, dialect);
        if (c !== null) clauses.push(c);
      }
      continue;
    }
    if (key === "$or") {
      if (value === undefined) continue;
      if (!Array.isArray(value)) {
        throw new MetadataError(`Filter '$or' expects an array of filters`, { entity: entity.name });
      }
      // An OR with no branch matches nothing, but `{ $or: [] }` reads as "no condition" the way
      // `{ $and: [] }` does, so it contributes no clause rather than `false`.
      const subClauses = (value as Filter[])
        .map((f) => compileFilter(entity, f, strategy, dialect))
        .filter((c): c is WhereClause => c !== null);
      if (subClauses.length === 1) clauses.push(subClauses[0]!);
      else if (subClauses.length > 1) clauses.push({ kind: "or", clauses: subClauses });
      continue;
    }
    clauses.push(compileEntry(entity, key, value as FilterValue, strategy, dialect));
  }
  if (clauses.length === 0) return null;
  return clauses.length === 1 ? clauses[0]! : { kind: "and", clauses };
}

function compileEntry(
  entity: MetaData, fieldName: string, value: FilterValue, strategy: ColumnNamingStrategy, dialect?: Dialect,
): WhereClause {
  const field = getField(entity, fieldName);
  const column = resolveColumnName(field, strategy);

  // An int-backed field.enum (@intValueMap) stores an INTEGER while its filter value
  // is the member SYMBOL, so every comparison value must be encoded before it is
  // bound — otherwise Postgres rejects the statement outright ("invalid input syntax
  // for type integer"). Applied at this ONE seam because every operator arrives here
  // with the field in hand; `like` is not reachable for such a field (the loader's
  // field-level operator band drops it), and `isNull` carries no value to encode.
  const enc = <T,>(v: T): T => encodeFilterValue(field, v, dialect);

  if (value === null) return { kind: "isNull", column, not: false };
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return { kind: "eq", column, value: enc(value) };
  }
  if (Array.isArray(value)) {
    return { kind: "in", column, values: (value as PrimitiveValue[]).map(enc) };
  }
  if (typeof value !== "object") {
    throw new MetadataError(`No recognized operator on filter for field '${fieldName}'`, { entity: entity.name });
  }

  // Every operator set on the field takes part, joined with `and`; a single operator
  // returns its clause directly. Any unrecognized operator key is refused by name.
  const clauses: WhereClause[] = [];
  for (const [opKey, opVal] of Object.entries(value)) {
    switch (opKey) {
      case "$eq":
        if (opVal === undefined) continue;
        clauses.push(
          opVal === null
            ? { kind: "isNull", column, not: false }
            : { kind: "eq", column, value: enc(opVal as PrimitiveValue) },
        );
        break;
      case "$ne":
        if (opVal === undefined) continue;
        clauses.push(
          opVal === null
            ? { kind: "isNull", column, not: true }
            : { kind: "ne", column, value: enc(opVal as PrimitiveValue) },
        );
        break;
      case "$gt":
        if (opVal === undefined) continue;
        clauses.push({ kind: "gt", column, value: enc(opVal as string | number) });
        break;
      case "$gte":
        if (opVal === undefined) continue;
        clauses.push({ kind: "gte", column, value: enc(opVal as string | number) });
        break;
      case "$lt":
        if (opVal === undefined) continue;
        clauses.push({ kind: "lt", column, value: enc(opVal as string | number) });
        break;
      case "$lte":
        if (opVal === undefined) continue;
        clauses.push({ kind: "lte", column, value: enc(opVal as string | number) });
        break;
      case "$like":
        if (opVal === undefined) continue;
        clauses.push({ kind: "like", column, pattern: opVal as string });
        break;
      case "$ilike":
        if (opVal === undefined) continue;
        clauses.push({ kind: "ilike", column, pattern: opVal as string });
        break;
      case "$in":
        if (opVal === undefined) continue;
        if (!Array.isArray(opVal)) {
          throw new MetadataError(`Filter operator '$in' for field '${fieldName}' expects an array`, { entity: entity.name });
        }
        clauses.push({ kind: "in", column, values: (opVal as PrimitiveValue[]).map(enc) });
        break;
      case "$isNull":
        if (opVal === undefined) continue;
        clauses.push({ kind: "isNull", column, not: !opVal });
        break;
      default:
        throw new MetadataError(
          `Unknown filter operator '${opKey}' for field '${fieldName}'`,
          { entity: entity.name },
        );
    }
  }
  if (clauses.length === 0) {
    throw new MetadataError(`No recognized operator on filter for field '${fieldName}'`, { entity: entity.name });
  }
  return clauses.length === 1 ? clauses[0]! : { kind: "and", clauses };
}

/**
 * Encode one filter comparison value for an int-backed `field.enum`: the member
 * SYMBOL becomes its declared integer. Anything else — a string-backed enum, a
 * non-string value, or a symbol with no mapping — passes through untouched. An
 * unmapped symbol is deliberately NOT rejected here: a filter that matches nothing
 * is the honest answer for a member that does not exist, and the loader already
 * pins `@intValueMap`'s key set to `@values`.
 */
function encodeFilterValue<T>(field: MetaData, value: T, dialect?: Dialect): T {
  // A duration is compared in the form its column stores: the microsecond integer on SQLite / D1 /
  // MySQL, the interval spelling on Postgres (which refuses a signed ISO-8601 duration). A value
  // that is not a duration is refused, not bound.
  if (field.subType === FIELD_SUBTYPE_DURATION && typeof value === "string") {
    const micros = parseDurationLiteral(value);
    if (micros === undefined) {
      throw new MetadataError(`filter on field.duration '${field.name}': ${JSON.stringify(value)} is not an ISO-8601 duration`);
    }
    if (dialect === "postgres") return formatPostgresInterval(micros) as T;
    if (dialect === "sqlite" || dialect === "mysql") return durationToStoredMicros(micros) as T;
    if (dialect === "memory") return micros as T;
    // With no dialect there is no stored form to compare against: an ISO string would match
    // nothing on a microsecond column and fail on an interval one.
    throw new MetadataError(`filter on field.duration '${field.name}' needs the driver's dialect to encode ${JSON.stringify(value)}`);
  }
  // rc.21: a @stringValueMap enum is compared as the member's stored string. Unlike an
  // @intValueMap symbol (which cannot equal an integer), an unmapped member passed through could
  // equal ANOTHER member's stored string and match its rows, so it is refused, as a write is
  // (rc.21 part B ruling N4, every port).
  const storedMap = field.subType === FIELD_SUBTYPE_ENUM && typeof value === "string" ? stringValueMapOf(field) : undefined;
  if (storedMap !== undefined) {
    if (typeof storedMap[value as string] !== "string") {
      throw new MetadataError(
        `filter on field.enum '${field.name}': ${JSON.stringify(value)} has no stored string in @stringValueMap ` +
          `(declared: ${JSON.stringify(storedMap)}) — the value is not one of the members the model declares.`,
      );
    }
    return storedEnumValue(field, value as string) as T;
  }
  const intMap = intValueMapOf(field);
  if (intMap === undefined || typeof value !== "string") return value;
  const stored = intMap[value];
  return (typeof stored === "number" ? stored : value) as T;
}

function normalizeOrderBy(
  input: QueryOpts["orderBy"], entity: MetaData, strategy: ColumnNamingStrategy,
): OrderBy[] | undefined {
  if (input === undefined) return undefined;
  const arr = Array.isArray(input[0]) ? (input as OrderBySpec[]) : [input as OrderBySpec];
  return arr.map(([fieldName, dir, textCase]) => ({
    column: columnOf(entity, fieldName, strategy),
    direction: dir,
    ...(textCase !== undefined ? { textCase } : {}),
  }));
}

/** If `projectedFields` is provided, only those fields are selected (PK is auto-added). */
export function buildSelectSpec(
  entity: MetaData,
  filter: Filter | undefined,
  opts: QueryOpts,
  projectedFields?: string[],
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
  dialect?: Dialect,
): SelectSpec {
  const allFields = projectedFields ?? listFieldNames(entity);
  // A report's read model (FR-044) has no identity, so there is no key to add to the
  // column list. Scoped to the report subtype: every other object still requires one.
  const isReport = entity.subType === OBJECT_SUBTYPE_REPORT;
  // A report node as DECLARED has no field children (its shape is derived); only its
  // read model does. Selecting from the bare node would be a query with no columns.
  if (isReport && listFieldNames(entity).length === 0) {
    throw new MetadataError(
      `Report '${entity.name}' has no fields to select: a report is read through its read model ` +
        `(reportReadModel), not through the declared node`,
      { entity: entity.name },
    );
  }
  const pkFields = isReport ? [] : resolvePkFields(entity);
  const fieldSet = new Set<string>(allFields);
  for (const pk of pkFields) fieldSet.add(pk);

  const columns = [...fieldSet].map((f) => columnOf(entity, f, strategy));
  const orderBy = normalizeOrderBy(opts.orderBy, entity, strategy);

  const spec: SelectSpec = {
    ...readTableTarget(entity),
    columns,
  };
  const where = filter !== undefined ? compileFilter(entity, filter, strategy, dialect) : null;
  if (where !== null) spec.where = where;
  if (orderBy !== undefined) spec.orderBy = orderBy;
  if (opts.limit !== undefined) spec.limit = opts.limit;
  if (opts.offset !== undefined) spec.offset = opts.offset;
  return spec;
}

export function buildCountSpec(
  entity: MetaData, filter: Filter | undefined,
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
  dialect?: Dialect,
): CountSpec {
  const spec: CountSpec = readTableTarget(entity);
  const where = filter !== undefined ? compileFilter(entity, filter, strategy, dialect) : null;
  if (where !== null) spec.where = where;
  return spec;
}

/** Drop ONLY declared derived (`origin.*`) fields from a write payload; unknown keys stay so `rowToColumns` rejects them. */
export function stripDerivedFields(entity: MetaData, data: Row): Row {
  const derived = new Set(
    entity.children()
      // ADR-0039 own (category 4): origin.* never inherits (ADR-0029).
      .filter((c) => c.type === TYPE_FIELD && c.ownChildren().some((g) => g.type === TYPE_ORIGIN))
      .map((c) => c.name),
  );
  if (derived.size === 0) return data;
  const out: Row = {};
  for (const [k, v] of Object.entries(data)) {
    if (!derived.has(k)) out[k] = v;
  }
  return out;
}

export function buildInsertSpec(
  entity: MetaData, data: Row,
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
): InsertSpec {
  const values = rowToColumns(entity, stripDerivedFields(entity, data), strategy);
  const allFields = listWritableFieldNames(entity);
  return {
    ...tableTarget(entity),
    values,
    returning: allFields.map((f) => columnOf(entity, f, strategy)),
    key: primaryKeyColumns(entity, strategy),
  };
}

/** The primary-key COLUMN names (a driver without RETURNING reads an insert back by them). */
export function primaryKeyColumns(
  entity: MetaData,
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
): string[] {
  return resolvePkFields(entity).map((f) => columnOf(entity, f, strategy));
}

/**
 * A TPH discriminator scope: AND'd into the by-id where so a subtype-scoped
 * update/delete only matches rows of that subtype (a row of a different
 * subtype is invisible → not found). `field` is the discriminator FIELD name;
 * the column is resolved via the entity's naming strategy.
 */
export interface DiscriminatorScope {
  field: string;
  value: PrimitiveValue;
}

function byIdWhere(
  entity: MetaData, id: unknown, scope: DiscriminatorScope | undefined,
  strategy: ColumnNamingStrategy,
): WhereClause {
  const pkColumn = columnOf(entity, resolvePkFields(entity)[0]!, strategy);
  const pkEq: WhereClause = { kind: "eq", column: pkColumn, value: id as PrimitiveValue };
  if (scope === undefined) return pkEq;
  const discColumn = columnOf(entity, scope.field, strategy);
  return { kind: "and", clauses: [pkEq, { kind: "eq", column: discColumn, value: scope.value }] };
}

export function buildUpdateSpec(
  entity: MetaData, data: Row, id: unknown,
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
  scope?: DiscriminatorScope,
): UpdateSpec {
  const values = rowToColumns(entity, stripDerivedFields(entity, data), strategy);
  const pkFields = resolvePkFields(entity);
  if (pkFields.length !== 1) {
    throw new MetadataError(
      `update-by-id requires single-column PK on '${entity.name}'; use updateMany for composite PKs`,
      { entity: entity.name },
    );
  }
  return {
    ...tableTarget(entity),
    values,
    where: byIdWhere(entity, id, scope, strategy),
    returning: listWritableFieldNames(entity).map((f) => columnOf(entity, f, strategy)),
  };
}

/**
 * A lifecycle transition's write (ADR-0066 §6 step 5): set `field` to `to` where the key matches,
 * `field` is one of `from`, and `condition` (the transition's `@condition`) holds. `from`, `to` and
 * every condition literal are the member SYMBOLS; each is stored in its column's form.
 */
export interface TransitionGuard {
  field: string;
  from: readonly string[];
  to: string;
  condition?: ExprNode;
}

/**
 * The one statement a guarded update makes: `UPDATE … SET <field> = :to WHERE <key> = :id AND
 * <field> IN (:from) [AND <condition>]`, TPH-scoped like any by-id write. `values` is the coerced
 * write of `{ [field]: to }`. No row back means the guard matched nothing.
 */
export function buildGuardedUpdateSpec(
  entity: MetaData, values: Row, id: unknown, guard: TransitionGuard,
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
  scope?: DiscriminatorScope,
  dialect?: Dialect,
): UpdateSpec {
  const base = buildUpdateSpec(entity, values, id, strategy, scope);
  const state = getField(entity, guard.field);
  const clauses: WhereClause[] = [
    base.where,
    { kind: "in", column: resolveColumnName(state, strategy), values: guard.from.map((s) => encodeFilterValue(state, s, dialect)) },
  ];
  if (guard.condition !== undefined) {
    clauses.push(compileCondition(guard.condition, {
      column: (f) => columnOf(entity, f, strategy),
      encode: (f, v) => encodeFilterValue(getField(entity, f), v, dialect),
    }));
  }
  return { ...base, where: { kind: "and", clauses }, key: base.where };
}

export function buildDeleteSpec(
  entity: MetaData, id: unknown,
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
  scope?: DiscriminatorScope,
): DeleteSpec {
  const pkFields = resolvePkFields(entity);
  if (pkFields.length !== 1) {
    throw new MetadataError(
      `delete-by-id requires single-column PK on '${entity.name}'; use deleteMany for composite PKs`,
      { entity: entity.name },
    );
  }
  return {
    ...tableTarget(entity),
    where: byIdWhere(entity, id, scope, strategy),
  };
}
