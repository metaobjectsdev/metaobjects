import { jsonNamesOf, type JsonNames, type MetaData } from "@metaobjectsdev/metadata";
import { physicalNamingGuideUrl } from "@metaobjectsdev/metadata/release-docs";
import {
  TYPE_OBJECT, TYPE_FIELD,
  OBJECT_SUBTYPE_REPORT,
  isAppendOnly, isMetaObject, isMetaRoot, isReadOnlySource, reportReadModel,
  FIELD_SUBTYPE_INT, FIELD_SUBTYPE_ENUM, FIELD_ATTR_VALUES, FIELD_ATTR_REQUIRED,
  FIELD_ATTR_AUTO_SET, AUTO_SET_ON_CREATE, AUTO_SET_ON_UPDATE,
  FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT, FIELD_SUBTYPE_DECIMAL,
  FIELD_SUBTYPE_BOOLEAN, FIELD_SUBTYPE_CURRENCY, FIELD_SUBTYPE_DATE, FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP, FIELD_SUBTYPE_UUID, FIELD_SUBTYPE_DURATION,
  resolveColumnName,
} from "@metaobjectsdev/metadata";
import type {
  Dialect, PersistenceDriver, Row, WhereClause,
  InsertManySpec, UpdateManySpec, DeleteManySpec,
} from "./persistence-driver.js";
import { toMarkerValue, type MarkerKind, type MarkerValue } from "./drizzle-fastify/list-marker.js";
import {
  buildSelectSpec, buildCountSpec, buildInsertSpec, buildUpdateSpec, buildDeleteSpec, buildGuardedUpdateSpec,
  resolvePkFields, compileFilter, primaryKeyColumns, tableTarget, hasOwnReadView,
  listWritableFieldNames, stripDerivedFields,
  type Filter, type QueryOpts, type DiscriminatorScope, type TransitionGuard,
} from "./query-builder.js";
import { tphSubtypeOf, type TphSubtype } from "./tph.js";
import {
  buildNameMap, physicalNamingOf, physicalNamingRemovedMessage,
  type ColumnNamingStrategy, type EntityNameMap,
} from "@metaobjectsdev/metadata";
import { coerceRowOnRead, coerceRowOnWrite, intValueMapOf } from "./type-coercer.js";
import { decodeRef, encodeRef } from "./ref-codec.js";
import { runValidators } from "./validator-runner.js";
import { resolveIdentity, type IdentityResolution } from "./identity-strategy.js";
import {
  viewFieldNames,
  fieldViewSpec, entityViewSpec,
  type FieldViewSpec, type EntityViewSpec,
} from "./view.js";
import type { ValidationResult } from "./validator-runner.js";
import {
  resolveRelationDescriptor, buildLazyRelateSpec, buildIncludeBatchSpec, keyFieldsOf, keyOf,
} from "./relation-resolver.js";
import {
  resolveN2mDescriptor, buildN2mLazySpecs, buildN2mBatchSpecs, keyText,
  resolveJoinColumnName,
} from "./n2m-resolver.js";
import { MetadataError, UnsafeNameError, ValidationError, NotFoundError, InvalidKeyError } from "./errors.js";
import { isCanonicalDecimal, isCanonicalInteger } from "./canonical-key.js";
import { VALID_ENTITY_NAME, DEFAULT_IF_MISSING } from "./constants.js";

export interface ObjectManagerOptions {
  metadata: MetaData;
  driver: PersistenceDriver;
}

export interface ReadOpts extends QueryOpts {
  view?: string;
  include?: string[];
  tx?: PersistenceDriver;
}

/** Options for {@link ObjectManager.findPage}: adds an extra raw WhereClause and exact marker reads. */
export interface PageReadOpts extends ReadOpts {
  extraWhere?: WhereClause;
  exactFields?: readonly { readonly field: string; readonly alias: string; readonly kind: MarkerKind }[];
}

/** Column name, exact marker kind and nullability for one field of an entity. */
export interface MarkerFieldInfo {
  readonly column: string;
  readonly kind: MarkerKind;
  readonly nullable: boolean;
}

export interface WriteOpts {
  view?: string;
  tx?: PersistenceDriver;
  ifMissing?: "throw" | "ignore";
}

export class ObjectManager {
  private readonly metadata: MetaData;
  private readonly driver: PersistenceDriver;
  private readonly columnNamingStrategy: ColumnNamingStrategy;
  private readonly jsonNamesCache = new Map<string, { readonly names: JsonNames | undefined }>();
  private readonly nameMapCache = new Map<string, EntityNameMap>();

  constructor(opts: ObjectManagerOptions) {
    this.metadata = opts.metadata;
    this.driver = opts.driver;
    // ADR-0058: the column rule is the project's one setting (`naming` in
    // .metaobjects/config.json), carried by the loaded root — the same value codegen and
    // `meta migrate` read, so the runtime cannot address columns the schema does not have.
    // The 1.0 option is refused rather than dropped: its value may be the one that matches.
    const removedNaming = (opts as { columnNamingStrategy?: unknown }).columnNamingStrategy;
    if (removedNaming !== undefined) {
      throw new Error(physicalNamingRemovedMessage("the ObjectManager columnNamingStrategy option", String(removedNaming), physicalNamingGuideUrl()));
    }
    this.columnNamingStrategy = physicalNamingOf(this.metadata).columns;
  }

  private nameMap(entity: MetaData): EntityNameMap {
    let m = this.nameMapCache.get(entity.name);
    if (!m) {
      m = buildNameMap(entity, this.columnNamingStrategy);
      this.nameMapCache.set(entity.name, m);
    }
    return m;
  }

  /** TPH discriminator scope for a subtype entity, or undefined for non-TPH. */
  private tphScope(entity: MetaData): DiscriminatorScope | undefined {
    const t = tphSubtypeOf(entity);
    return t ? { field: t.field, value: t.value } : undefined;
  }

  /** AND the TPH discriminator predicate into a filter (subtype-scoped reads). */
  private scopeFilter(filter: Filter | undefined, tph: TphSubtype | null): Filter | undefined {
    if (tph === null) return filter;
    const disc = { [tph.field]: { $eq: tph.value } } as Filter;
    if (filter === undefined) return disc;
    return { $and: [filter, disc] } as Filter;
  }

  /**
   * The predicate of a filtered write: the caller's filter, which must not be empty, then the
   * subtype's discriminator. Emptiness is judged first, because the subtype is not a condition
   * the caller wrote.
   */
  private manyWhere(entity: MetaData, filter: Filter, op: string, dialect?: Dialect): WhereClause {
    const where = requireNonEmptyFilter(entity, filter, op, this.columnNamingStrategy, dialect);
    const tph = tphSubtypeOf(entity);
    if (tph === null) return where;
    return requireNonEmptyFilter(entity, this.scopeFilter(filter, tph)!, op, this.columnNamingStrategy, dialect);
  }

  /**
   * Coerce a raw string id (typically an HTTP path param) to the PK field's
   * DECLARED type: a numeric-subtype pk gets Number(); a string/uuid pk keeps
   * the string EXACTLY — '0123' and '123' are different keys, and Number()-ing
   * them conflates the two (SQLite affinity then matches the WRONG row).
   * Non-string ids and composite-pk entities pass through untouched.
   */
  private coerceIdArg(entity: MetaData, id: unknown): unknown {
    if (typeof id !== "string") return id;
    const pkFields = resolvePkFields(entity);
    if (pkFields.length !== 1) return id;
    return coercePkValue(entity, pkFields[0]!, id);
  }

  async findById(entityName: string, id: unknown, opts: ReadOpts = {}): Promise<Row | null> {
    const entity = this.requireIdentified(entityName, "findById");
    const pkFields = resolvePkFields(entity);
    if (pkFields.length !== 1) {
      throw new MetadataError(
        `findById on '${entityName}' requires a single-column primary key; '${entityName}' has composite key (${pkFields.join(", ")}) — use load() or findFirst().`,
        { entity: entityName },
      );
    }
    return this.findFirst(entityName, { [pkFields[0]!]: this.coerceIdArg(entity, id) as string | number }, opts);
  }

  async findFirst(entityName: string, filter: Filter, opts: ReadOpts = {}): Promise<Row | null> {
    const entity = this.requireEntity(entityName);
    const driver = opts.tx ?? this.driver;
    const scoped = this.scopeFilter(filter, tphSubtypeOf(entity));
    const spec = buildSelectSpec(entity, scoped, { ...opts, limit: 1 }, undefined, this.columnNamingStrategy, driver.dialect);
    const row = await driver.selectOne(spec);
    if (row === null) return null;
    const jsRow = this.toJsRow(entity, row);
    if (opts.include && opts.include.length > 0) {
      await this.attachIncludes(entity, [jsRow], opts.include, driver);
    }
    return jsRow;
  }

  async findMany(entityName: string, filter?: Filter, opts: ReadOpts = {}): Promise<Row[]> {
    const { rows } = await this.findPage(entityName, filter, opts);
    return rows;
  }

  /**
   * Read a list page, optionally ANDing a raw {@link WhereClause} (e.g. a keyset marker condition)
   * and selecting exact marker values through `spec.exact`. Fails loudly if a driver omits any
   * requested exact alias.
   */
  async findPage(
    entityName: string,
    filter?: Filter,
    opts: PageReadOpts = {},
  ): Promise<{ rows: Row[]; exactValues: MarkerValue[][] }> {
    const entity = this.requireEntity(entityName);
    const driver = opts.tx ?? this.driver;
    const scoped = this.scopeFilter(filter, tphSubtypeOf(entity));
    const spec = buildSelectSpec(entity, scoped, opts, undefined, this.columnNamingStrategy, driver.dialect);
    if (opts.extraWhere !== undefined) {
      spec.where = spec.where === undefined ? opts.extraWhere : { kind: "and", clauses: [spec.where, opts.extraWhere] };
    }
    const exactFields = opts.exactFields;
    if (exactFields !== undefined && exactFields.length > 0) {
      spec.exact = exactFields.map((ef) => {
        const f = entity.children().find((c) => c.type === TYPE_FIELD && c.name === ef.field);
        if (!f) throw new MetadataError(`Unknown field '${ef.field}' on entity '${entity.name}'`, { entity: entity.name });
        return {
          column: resolveColumnName(f, this.columnNamingStrategy),
          alias: ef.alias,
          kind: ef.kind,
        };
      });
    }
    const rawRows = await driver.selectMany(spec);
    const exactValues: MarkerValue[][] = [];
    if (exactFields !== undefined && exactFields.length > 0) {
      for (const raw of rawRows) {
        const vals: MarkerValue[] = [];
        for (const ef of exactFields) {
          if (!(ef.alias in raw)) {
            throw new Error(
              `PersistenceDriver '${driver.dialect}' did not return exact marker column '${ef.alias}' for ${entityName}.${ef.field}.`,
            );
          }
          vals.push(toMarkerValue(raw[ef.alias]));
        }
        exactValues.push(vals);
      }
    }
    const rows = rawRows.map((r) => this.toJsRow(entity, r));
    if (opts.include && opts.include.length > 0) {
      await this.attachIncludes(entity, rows, opts.include, driver);
    }
    return { rows, exactValues };
  }

  /** The persistence dialect backing this ObjectManager. */
  get dialect(): Dialect {
    return this.driver.dialect;
  }

  /** Physical column name, marker kind and nullability for one field of `entityName`. */
  markerFieldInfo(entityName: string, fieldName: string): MarkerFieldInfo {
    const entity = this.requireEntity(entityName);
    const field = entity.children().find((c) => c.type === TYPE_FIELD && c.name === fieldName);
    if (!field) {
      throw new MetadataError(`Unknown field '${fieldName}' on entity '${entity.name}'`, { entity: entity.name });
    }
    const column = resolveColumnName(field, this.columnNamingStrategy);
    const pkFields = entity.subType === OBJECT_SUBTYPE_REPORT ? [] : resolvePkFields(entity);
    const nullable = !pkFields.includes(fieldName) && (tphSubtypeOf(entity) !== null || field.attr(FIELD_ATTR_REQUIRED) !== true);
    return { column, kind: markerKindForMetaField(field, this.driver.dialect), nullable };
  }

  async count(entityName: string, filter?: Filter, opts: Pick<ReadOpts, "tx"> = {}): Promise<number> {
    const entity = this.requireEntity(entityName);
    const driver = opts.tx ?? this.driver;
    const scoped = this.scopeFilter(filter, tphSubtypeOf(entity));
    return driver.count(buildCountSpec(entity, scoped, this.columnNamingStrategy, driver.dialect));
  }

  /**
   * The primary-key fields of an object, in declared order; empty for a report (FR-044),
   * which has no identity. A REST list with no `?sort` orders by these, so its pages are
   * stable on every engine.
   */
  keyFields(entityName: string): readonly string[] {
    const entity = this.requireObject(entityName);
    return entity.subType === OBJECT_SUBTYPE_REPORT ? [] : resolvePkFields(entity);
  }

  /** The fields of an object (effective: inherited ones included), as `findMany` returns them. */
  fieldNames(entityName: string): readonly string[] {
    return this.requireEntity(entityName).children().filter((c) => c.type === TYPE_FIELD).map((c) => c.name);
  }

  /** The names table of an object (ADR-0079), or undefined when its JSON names are the model's. A mounted
   *  route converts with it; the rows and data of this class have the model's names. */
  jsonNames(entityName: string): JsonNames | undefined {
    const entity = this.requireObject(entityName);
    if (!entity.isFrozen()) return isMetaObject(entity) ? jsonNamesOf(entity) : undefined;
    let known = this.jsonNamesCache.get(entityName);
    if (known === undefined) {
      known = { names: isMetaObject(entity) ? jsonNamesOf(entity) : undefined };
      this.jsonNamesCache.set(entityName, known);
    }
    return known.names;
  }

  async load(refString: string): Promise<Row | null> {
    const { entity: entityName, pkValues } = decodeRef(refString);
    const entity = this.requireIdentified(entityName, "load");
    const pkFields = resolvePkFields(entity);
    if (pkValues.length !== pkFields.length) {
      throw new MetadataError(
        `Reference '${refString}' has ${pkValues.length} PK values; entity '${entityName}' expects ${pkFields.length}`,
        { entity: entityName },
      );
    }
    const filter: Filter = {};
    for (let i = 0; i < pkFields.length; i++) {
      const fieldName = pkFields[i]!;
      const rawValue = pkValues[i]!;
      filter[fieldName] = coercePkValue(entity, fieldName, rawValue);
    }
    return this.findFirst(entityName, filter);
  }

  refOf(entityName: string, record: Row): string {
    const entity = this.requireIdentified(entityName, "refOf");
    return encodeRef(entityName, record, resolvePkFields(entity));
  }

  async create(entityName: string, data: Row, opts: WriteOpts = {}): Promise<Row> {
    const entity = this.requireIdentified(entityName, "create");
    const driver = opts.tx ?? this.driver;

    const restricted0 = this.applyViewRestriction(entity, data, opts.view);
    // FR-017 TPH: a subtype create injects its discriminator value (the entity
    // names the subtype; the caller never sets it).
    const tph = tphSubtypeOf(entity);
    const restricted = tph ? { ...restricted0, [tph.field]: tph.value } : restricted0;
    const ident = resolveIdentity(entity, restricted);
    const merged: Row = applyAutoSetOnCreate(entity, { ...restricted, ...ident.values });

    const validation = runValidators(entity, merged, storeFilledOpts(ident));
    if (!validation.ok) {
      throw new ValidationError(formatValidationMessage(entityName, validation.errors), { entity: entityName, errors: validation.errors });
    }

    const coerced = coerceRowOnWrite(entity, merged, driver.dialect);
    const spec = buildInsertSpec(entity, coerced, this.columnNamingStrategy);
    const dbRow = await driver.insert(spec);
    return this.throughReadView(entity, this.toJsRow(entity, dbRow), driver);
  }

  async update(entityName: string, id: unknown, data: Row, opts: WriteOpts = {}): Promise<Row | null> {
    const entity = this.requireMutable(entityName, "update");
    const driver = opts.tx ?? this.driver;

    const restricted0 = this.applyViewRestriction(entity, data, opts.view);
    // FR-017 TPH: the discriminator is immutable — a subtype can't be changed
    // into another subtype, so strip it from the patch before validating/writing.
    const tph = tphSubtypeOf(entity);
    let restricted = restricted0;
    if (tph && tph.field in restricted0) {
      const { [tph.field]: _omit, ...rest } = restricted0;
      restricted = rest;
    }
    restricted = applyAutoSetOnUpdate(entity, restricted);

    // Partial mode: only validate fields the caller actually passed; absent keys are untouched.
    const validation = runValidators(entity, restricted, { partial: true });
    if (!validation.ok) {
      throw new ValidationError(formatValidationMessage(entityName, validation.errors), { entity: entityName, errors: validation.errors });
    }

    const coerced = coerceRowOnWrite(entity, restricted, driver.dialect);
    // FR-017 TPH: scope the by-id update to the subtype (cross-subtype → not found).
    const spec = buildUpdateSpec(entity, coerced, this.coerceIdArg(entity, id), this.columnNamingStrategy, this.tphScope(entity));
    // Nothing to write (e.g. a patch of `@autoSet: onCreate` fields only): answer as a read.
    const dbRow = Object.keys(spec.values).length === 0
      ? await driver.selectOne({ ...tableTarget(entity), columns: spec.returning, where: spec.where, limit: 1 })
      : await driver.update(spec);
    if (dbRow === null) {
      const mode = opts.ifMissing ?? DEFAULT_IF_MISSING;
      if (mode === "throw") throw new NotFoundError(`${entityName} ${String(id)} not found`, { entity: entityName, id });
      return null;
    }
    return this.throughReadView(entity, this.toJsRow(entity, dbRow), driver);
  }

  /**
   * The guarded update (ADR-0066 §6 step 5): move the row keyed `id` to `guard.to` in ONE
   * statement, only when its `guard.field` is one of `guard.from` and `guard.condition` holds.
   * Answers the row as written, or null when the guard matched nothing — a row in another state,
   * a failing condition, a missing row, or the loser of two concurrent moves. Null is the
   * shell's 409, never a not-found, so `ifMissing` does not apply.
   */
  async guardedUpdate(entityName: string, id: unknown, guard: TransitionGuard, opts: Pick<WriteOpts, "tx"> = {}): Promise<Row | null> {
    const entity = this.requireMutable(entityName, "guardedUpdate");
    const driver = opts.tx ?? this.driver;
    if (guard.from.length === 0) {
      throw new MetadataError(`guardedUpdate on ${entityName}.${guard.field}: 'from' names no state`, { entity: entityName });
    }
    // ADR-0039: effective children — the state field may be inherited through extends.
    const state = entity.children().find((c) => c.type === TYPE_FIELD && c.name === guard.field);
    if (state === undefined) {
      throw new MetadataError(`guardedUpdate on ${entityName}: no field '${guard.field}'`, { entity: entityName });
    }
    if (state.subType === FIELD_SUBTYPE_ENUM) {
      // A lifecycle's states are its enum's members; a symbol outside them is a broken guard, not
      // a guard that happens to match nothing (an unmapped symbol would otherwise be written raw).
      const members = state.attr(FIELD_ATTR_VALUES);
      const known = new Set(Array.isArray(members) ? members.map(String) : []);
      const stray = [...guard.from, guard.to].filter((s) => !known.has(s));
      if (stray.length > 0) {
        throw new MetadataError(
          `guardedUpdate on ${entityName}.${guard.field}: ${stray.map((s) => JSON.stringify(s)).join(", ")} is not a member of its @values`,
          { entity: entityName },
        );
      }
    }
    const write = applyAutoSetOnUpdate(entity, { [guard.field]: guard.to });
    const validation = runValidators(entity, write, { partial: true });
    if (!validation.ok) {
      throw new ValidationError(formatValidationMessage(entityName, validation.errors), { entity: entityName, errors: validation.errors });
    }
    const coerced = coerceRowOnWrite(entity, write, driver.dialect);
    const spec = buildGuardedUpdateSpec(
      entity, coerced, this.coerceIdArg(entity, id), guard, this.columnNamingStrategy, this.tphScope(entity), driver.dialect,
    );
    const dbRow = await driver.update(spec);
    return dbRow === null ? null : this.throughReadView(entity, this.toJsRow(entity, dbRow), driver);
  }

  async delete(entityName: string, id: unknown, opts: WriteOpts = {}): Promise<boolean> {
    const entity = this.requireMutable(entityName, "delete");
    const driver = opts.tx ?? this.driver;
    // FR-017 TPH: scope the by-id delete to the subtype (cross-subtype → not found).
    const spec = buildDeleteSpec(entity, this.coerceIdArg(entity, id), this.columnNamingStrategy, this.tphScope(entity));
    const n = await driver.delete(spec);
    if (n === 0) {
      const mode = opts.ifMissing ?? DEFAULT_IF_MISSING;
      if (mode === "throw") throw new NotFoundError(`${entityName} ${String(id)} not found`, { entity: entityName, id });
      return false;
    }
    return true;
  }

  async createMany(entityName: string, dataArray: Row[], opts: WriteOpts = {}): Promise<Row[]> {
    const entity = this.requireIdentified(entityName, "createMany");
    const driver = opts.tx ?? this.driver;

    // Validate + identity-resolve every row before any insert so a late failure can't leave partial state.
    const validatedRows: Row[] = [];
    // FR-017 TPH: as in `create`, a subtype writes its own discriminator value into every row.
    const tph = tphSubtypeOf(entity);
    const now = new Date();
    for (const data of dataArray) {
      const restricted0 = this.applyViewRestriction(entity, data, opts.view);
      const restricted = tph ? { ...restricted0, [tph.field]: tph.value } : restricted0;
      const ident = resolveIdentity(entity, restricted);
      const merged: Row = applyAutoSetOnCreate(entity, { ...restricted, ...ident.values }, now);
      const v = runValidators(entity, merged, storeFilledOpts(ident));
      if (!v.ok) {
        throw new ValidationError(formatValidationMessage(entityName, v.errors), { entity: entityName, errors: v.errors });
      }
      validatedRows.push(merged);
    }

    const spec: InsertManySpec = {
      ...tableTarget(entity),
      rows: validatedRows.map((r) => this.toDbRow(entity, coerceRowOnWrite(entity, r, driver.dialect))),
      returning: listWritableFieldNames(entity).map((f) => this.nameMap(entity).jsToDb.get(f)!),
      key: primaryKeyColumns(entity, this.columnNamingStrategy),
    };
    // Wrap the batch in a transaction so a driver-level constraint failure on row N
    // rolls back rows 1..N-1. Caller-supplied opts.tx already provides this.
    const dbRows = opts.tx
      ? await driver.insertMany(spec)
      : await driver.transaction((tx) => tx.insertMany(spec));
    const created: Row[] = [];
    for (const r of dbRows) created.push(await this.throughReadView(entity, this.toJsRow(entity, r), driver));
    return created;
  }

  async updateMany(entityName: string, filter: Filter, partial: Row, opts: WriteOpts = {}): Promise<number> {
    const entity = this.requireMutable(entityName, "updateMany");
    const driver = opts.tx ?? this.driver;
    let restricted = this.applyViewRestriction(entity, partial, opts.view);
    // FR-017 TPH: the discriminator is immutable, as in `update` — strip it from the patch.
    const tph = tphSubtypeOf(entity);
    if (tph && tph.field in restricted) {
      const { [tph.field]: _omit, ...rest } = restricted;
      restricted = rest;
    }
    restricted = applyAutoSetOnUpdate(entity, restricted);
    const v = runValidators(entity, restricted, { partial: true });
    if (!v.ok) {
      throw new ValidationError(formatValidationMessage(entityName, v.errors), { entity: entityName, errors: v.errors });
    }

    const coerced = coerceRowOnWrite(entity, restricted, driver.dialect);
    const spec: UpdateManySpec = {
      ...tableTarget(entity),
      values: this.toDbRow(entity, coerced),
      where: this.manyWhere(entity, filter, "updateMany", driver.dialect),
    };
    if (Object.keys(spec.values).length === 0) return 0;
    return driver.updateMany(spec);
  }

  async deleteMany(entityName: string, filter: Filter, opts: WriteOpts = {}): Promise<number> {
    const entity = this.requireMutable(entityName, "deleteMany");
    const driver = opts.tx ?? this.driver;
    const spec: DeleteManySpec = {
      ...tableTarget(entity),
      where: this.manyWhere(entity, filter, "deleteMany", driver.dialect),
    };
    return driver.deleteMany(spec);
  }

  async transaction<T>(fn: (txOm: ObjectManager) => Promise<T>): Promise<T> {
    return this.driver.transaction(async (txDriver) => {
      const txOm = new ObjectManager({
        metadata: this.metadata, driver: txDriver,
      });
      return fn(txOm);
    });
  }

  async relate(entityName: string, record: Row, relationName: string, opts: ReadOpts = {}): Promise<Row | Row[] | null> {
    const entity = this.requireEntity(entityName);
    const driver = opts.tx ?? this.driver;

    // N:M is checked first because its descriptor is more specific; fall through to 1:1/1:N otherwise.
    const n2m = resolveN2mDescriptor(entity, relationName, this.metadata);
    if (n2m !== null) {
      const target = this.requireEntity(n2m.targetEntityName);
      const { joinSpec, makeTargetSpec } = buildN2mLazySpecs(n2m, record, this.metadata, this.columnNamingStrategy, driver.dialect);
      const joinRows = await driver.selectMany(joinSpec);
      const targetSpec = makeTargetSpec(joinRows);
      if (targetSpec === null) return [];
      const rows = await driver.selectMany(targetSpec);
      return rows.map((r) => this.toJsRow(target, r));
    }

    const desc = resolveRelationDescriptor(entity, relationName, this.metadata);
    const target = this.requireEntity(desc.targetEntityName);
    const spec = buildLazyRelateSpec(desc, record, this.metadata, this.columnNamingStrategy, driver.dialect);
    if (spec === null) return desc.cardinality === "one" ? null : [];
    if (desc.cardinality === "one") {
      const row = await driver.selectOne(spec);
      return row === null ? null : this.toJsRow(target, row);
    }
    const rows = await driver.selectMany(spec);
    return rows.map((r) => this.toJsRow(target, r));
  }

  viewFields(entityName: string, viewName: string): string[] {
    return viewFieldNames(this.requireEntity(entityName), viewName);
  }

  fieldView(entityName: string, fieldName: string, viewName: string): FieldViewSpec | null {
    return fieldViewSpec(this.requireEntity(entityName), fieldName, viewName);
  }

  entityView(entityName: string, viewName: string): EntityViewSpec {
    return entityViewSpec(this.requireEntity(entityName), viewName);
  }

  validate(entityName: string, data: Row): ValidationResult {
    return runValidators(this.requireEntity(entityName), data);
  }

  private async attachIncludes(
    entity: MetaData,
    records: Row[],
    includes: string[],
    driver: PersistenceDriver,
  ): Promise<void> {
    for (const inc of includes) {
      if (inc.includes(".")) {
        throw new MetadataError(
          `Nested includes ('${inc}') are not supported in v0.1; flat includes only`,
          { entity: entity.name },
        );
      }

      const n2m = resolveN2mDescriptor(entity, inc, this.metadata);
      if (n2m !== null) {
        const target = this.requireEntity(n2m.targetEntityName);
        const { joinSpec, makeTargetSpec } = buildN2mBatchSpecs(n2m, records, this.metadata, this.columnNamingStrategy, driver.dialect);
        const joinRows = await driver.selectMany(joinSpec);
        const targetSpec = makeTargetSpec(joinRows);
        const targetRows = targetSpec === null ? [] : (await driver.selectMany(targetSpec)).map((r) => this.toJsRow(target, r));

        const joinEntity = this.requireEntity(n2m.joinEntityName);
        const joinCols = (key: typeof n2m.sourceKey): string[] =>
          key.map((p) => resolveJoinColumnName(joinEntity, p.field, this.columnNamingStrategy));
        const sourceJoinDbCols = joinCols(n2m.sourceKey);
        const targetJoinDbCols = joinCols(n2m.targetKey);
        const sourcePk = n2m.sourceKey.map((p) => p.targetField);
        const targetPk = n2m.targetKey.map((p) => p.targetField);
        // Key everything as canonical text over every key column (sorted by target field name):
        // join rows are raw (a BIGINT FK arrives as a string from the driver) while JS rows' keys
        // are coerced, and a symmetric self-join may list its two references' columns in different
        // orders. A symmetric self-join deduplicates per owner by the full related key, so mirrored
        // junction rows never attach the same target twice.
        const targetById = new Map(targetRows.map((r) => [keyText(r, targetPk, targetPk), r]));
        const sourceKeys = new Set(records.map((r) => keyText(r, sourcePk, sourcePk)));
        const grouped = new Map<string, Row[]>();
        const seen = new Map<string, Set<string>>();
        const attach = (ownerKey: string | null, relatedKey: string | null): void => {
          if (ownerKey === null || relatedKey === null) return;
          const t = targetById.get(relatedKey);
          if (!t) return;
          if (n2m.symmetric) {
            const ownerSeen = seen.get(ownerKey) ?? new Set<string>();
            if (ownerSeen.has(relatedKey)) return;
            seen.set(ownerKey, ownerSeen.add(relatedKey));
          }
          if (!grouped.has(ownerKey)) grouped.set(ownerKey, []);
          grouped.get(ownerKey)!.push(t);
        };
        for (const j of joinRows) {
          const a = keyText(j, sourceJoinDbCols, sourcePk);
          const b = keyText(j, targetJoinDbCols, targetPk);
          if (n2m.symmetric) {
            // Union-on-read: a row (a,b) relates a↔b. Attach to whichever
            // endpoint(s) are in this batch; the related id is the OTHER one.
            if (a !== null && sourceKeys.has(a)) attach(a, b);
            if (b !== null && a !== b && sourceKeys.has(b)) attach(b, a);
          } else {
            attach(a, b);
          }
        }
        for (const r of records) r[inc] = grouped.get(keyText(r, sourcePk, sourcePk) ?? "\0") ?? [];
        continue;
      }

      const desc = resolveRelationDescriptor(entity, inc, this.metadata);
      const target = this.requireEntity(desc.targetEntityName);
      const spec = buildIncludeBatchSpec(desc, records, this.metadata, this.columnNamingStrategy, driver.dialect);
      const targetRows = spec === null ? [] : (await driver.selectMany(spec)).map((r) => this.toJsRow(target, r));

      const sourceFields = keyFieldsOf(desc).map((k) => k.sourceField);
      const targetFields = keyFieldsOf(desc).map((k) => k.targetField);
      if (desc.cardinality === "one") {
        const byKey = new Map(targetRows.map((r) => [keyOf(r, targetFields), r]));
        for (const r of records) r[inc] = byKey.get(keyOf(r, sourceFields)) ?? null;
      } else {
        const grouped = new Map<unknown, Row[]>();
        for (const t of targetRows) {
          const k = keyOf(t, targetFields);
          if (!grouped.has(k)) grouped.set(k, []);
          grouped.get(k)!.push(t);
        }
        for (const r of records) r[inc] = grouped.get(keyOf(r, sourceFields)) ?? [];
      }
    }
  }

  private toDbRow(entity: MetaData, jsRow: Row): Row {
    const { jsToDb } = this.nameMap(entity);
    const writable = stripDerivedFields(entity, jsRow);
    const out: Row = {};
    for (const [jsName, dbCol] of jsToDb) {
      if (jsName in writable) out[dbCol] = writable[jsName];
    }
    return out;
  }

  /** A written row as a read answers it: through the entity's own read view when it has one. */
  private async throughReadView(entity: MetaData, written: Row, driver: PersistenceDriver): Promise<Row> {
    if (!hasOwnReadView(entity)) return written;
    const pkFields = resolvePkFields(entity);
    if (pkFields.length !== 1 || written[pkFields[0]!] === undefined) return written;
    return (await this.findById(entity.name, written[pkFields[0]!], { tx: driver })) ?? written;
  }

  private applyViewRestriction(entity: MetaData, data: Row, viewName: string | undefined): Row {
    if (viewName === undefined) return data;
    const allowed = new Set(viewFieldNames(entity, viewName));
    const offending = Object.keys(data).filter((k) => !allowed.has(k));
    if (offending.length > 0) {
      throw new ValidationError(
        `View '${viewName}' on '${entity.name}' does not allow fields: ${offending.join(", ")}`,
        {
          entity: entity.name,
          errors: offending.map((field) => ({
            field, rule: "view_restricted",
            message: `Field '${field}' is not in view '${viewName}'`,
          })),
        },
      );
    }
    return data;
  }

  private requireEntity(entityName: string): MetaData {
    const entity = this.requireObject(entityName);
    return entity.subType === OBJECT_SUBTYPE_REPORT ? this.reportReadModelOf(entity) : entity;
  }

  /** The declared object node, exactly as loaded (a report is NOT swapped for its read model). */
  private requireObject(entityName: string): MetaData {
    if (!VALID_ENTITY_NAME.test(entityName)) {
      throw new UnsafeNameError(
        `Unsafe entity name '${entityName}'`,
        { value: entityName },
      );
    }
    // ADR-0039: effective children — resolve rather than rely on root being unextended.
    const entity = this.metadata.children().find((c) => c.type === TYPE_OBJECT && c.name === entityName);
    if (!entity) {
      throw new MetadataError(`Unknown entity '${entityName}'`, { entity: entityName });
    }
    return entity;
  }

  /**
   * FR-044: a report declares no fields — its read shape is derived — so it is read
   * through a detached read model carrying one real field per derived field and the
   * report's own read-only source. Everything downstream (column list, filter and
   * sort resolution, the name map, read coercion) then treats it as it treats a
   * projection. The model is built once per report node and never joins the tree.
   *
   * A report with no read-only source of its own has no view (Table A), so there is
   * nothing to read: refused here rather than falling through to a default table name.
   */
  private reportReadModelOf(report: MetaData): MetaData {
    if (!isMetaObject(report) || !isMetaRoot(this.metadata)) {
      throw new MetadataError(
        `Report '${report.name}' cannot be read: the ObjectManager's metadata is not a loaded root`,
        { entity: report.name },
      );
    }
    let model: MetaData;
    try {
      model = reportReadModel(report, this.metadata);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new MetadataError(`Report '${report.name}' cannot be read: ${detail}`, { entity: report.name, cause });
    }
    if (!model.children().some((c) => isReadOnlySource(c))) {
      throw new MetadataError(
        `Report '${report.name}' is not served: it declares no read-only source, so it has no view to read`,
        { entity: report.name },
      );
    }
    return model;
  }

  /**
   * Resolve an entity for an operation that needs an identity or writes: get-by-id,
   * reference encode/decode, and every create/update/delete. A report (FR-044) is an
   * aggregate over a view — it has no primary key and no write target — so these are
   * refused by name before anything else is looked at (a sourceless report included).
   */
  private requireIdentified(entityName: string, op: string): MetaData {
    const entity = this.requireObject(entityName);
    if (entity.subType === OBJECT_SUBTYPE_REPORT) {
      throw new MetadataError(
        `${op} is not supported on '${entityName}': a report is read-only and has no identity ` +
          `(read it with findMany, findFirst or count)`,
        { entity: entityName },
      );
    }
    return entity;
  }

  /**
   * Resolve an entity for an update or delete: refuses reports (via {@link requireIdentified})
   * and append-only entities (`@appendOnly: true`, ADR-0074).
   */
  private requireMutable(entityName: string, op: string): MetaData {
    const entity = this.requireIdentified(entityName, op);
    if (isMetaObject(entity) && isMetaRoot(this.metadata) && isAppendOnly(entity, this.metadata)) {
      throw new MetadataError(
        `${op} is not allowed on '${entityName}': it is append-only (@appendOnly: true), so rows may only be added`,
        { entity: entityName },
      );
    }
    return entity;
  }

  private toJsRow(entity: MetaData, dbRow: Row): Row {
    const { dbToJs } = this.nameMap(entity);
    const out: Row = {};
    for (const [dbCol, jsName] of dbToJs) {
      if (dbCol in dbRow) out[jsName] = dbRow[dbCol];
    }
    return coerceRowOnRead(entity, out, this.driver.dialect);
  }
}

// updateMany / deleteMany with an empty filter would silently affect every row.
// Force callers to be explicit (use $or-style or a tautology if they really mean "all").
function requireNonEmptyFilter(
  entity: MetaData, filter: Filter, op: string, strategy: ColumnNamingStrategy, dialect?: Dialect,
): WhereClause {
  const where = compileFilter(entity, filter, strategy, dialect);
  if (where === null) {
    throw new MetadataError(
      `${op} on '${entity.name}' requires a non-empty filter — pass an explicit condition or use a per-row loop`,
      { entity: entity.name },
    );
  }
  return where;
}

/** A driver-generated key is filled by the store on insert, so an absent one is not a required failure. */
function storeFilledOpts(ident: IdentityResolution): { storeFilled?: readonly string[] } {
  return ident.kind === "driver-generated" ? { storeFilled: ident.fields } : {};
}

function autoSetStampValue(field: MetaData, now: Date): string {
  const iso = now.toISOString();
  if (field.subType === FIELD_SUBTYPE_DATE) return iso.slice(0, 10);
  if (field.subType === FIELD_SUBTYPE_TIME) return iso.slice(11, 23);
  return iso;
}

/** Stamp `@autoSet: onCreate` and `@autoSet: onUpdate` fields with one shared instant, overwriting caller values. */
function applyAutoSetOnCreate(entity: MetaData, row: Row, now: Date = new Date()): Row {
  let out: Row | null = null;
  // ADR-0039: effective children & resolving attr — @autoSet may be inherited via extends.
  for (const field of entity.children()) {
    if (field.type !== TYPE_FIELD || field.resolvedIsArray()) continue;
    const policy = field.attr(FIELD_ATTR_AUTO_SET);
    if (policy !== AUTO_SET_ON_CREATE && policy !== AUTO_SET_ON_UPDATE) continue;
    out ??= { ...row };
    out[field.name] = autoSetStampValue(field, now);
  }
  return out ?? row;
}

/** Drop `@autoSet: onCreate` (immutable after create) and stamp `@autoSet: onUpdate` with one shared instant. */
function applyAutoSetOnUpdate(entity: MetaData, patch: Row, now: Date = new Date()): Row {
  let out: Row | null = null;
  // ADR-0039: effective children & resolving attr — @autoSet may be inherited via extends.
  for (const field of entity.children()) {
    if (field.type !== TYPE_FIELD || field.resolvedIsArray()) continue;
    const policy = field.attr(FIELD_ATTR_AUTO_SET);
    if (policy === AUTO_SET_ON_CREATE) {
      if (field.name in patch) {
        out ??= { ...patch };
        delete out[field.name];
      }
    } else if (policy === AUTO_SET_ON_UPDATE) {
      out ??= { ...patch };
      out[field.name] = autoSetStampValue(field, now);
    }
  }
  return out ?? patch;
}

function formatValidationMessage(entityName: string, errors: { field: string; rule: string }[]): string {
  const summary = errors.map((e) => `${e.field}: ${e.rule}`).join("; ");
  return `Validation failed for ${entityName} (${summary})`;
}

const INTEGER_SUBTYPES = new Set([FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG]);
const DECIMAL_SUBTYPES = new Set([FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT, FIELD_SUBTYPE_DECIMAL]);

// Coerce a raw string PK value to the field's declared type: numeric subtypes
// get Number(), but only from canonical decimal text (`0x1` and `1e0` are not a
// key: InvalidKeyError); everything else keeps the string exactly. Serves
// decodeRef (which always returns strings) AND raw HTTP path params via
// coerceIdArg — a string/uuid pk must never be Number()-ed ('0123' ≠ '123').
function coercePkValue(entity: MetaData, fieldName: string, rawValue: string): string | number {
  // ADR-0039: resolving — the PK field may be inherited from a BaseEntity via extends.
  const field = entity.children().find((c) => c.type === TYPE_FIELD && c.name === fieldName);
  if (field && INTEGER_SUBTYPES.has(field.subType)) {
    if (!isCanonicalInteger(rawValue)) throw new InvalidKeyError(entity.name, fieldName, "a canonical decimal integer");
    return Number(rawValue);
  }
  if (field && DECIMAL_SUBTYPES.has(field.subType)) {
    if (!isCanonicalDecimal(rawValue)) throw new InvalidKeyError(entity.name, fieldName, "a canonical decimal number");
    return Number(rawValue);
  }
  return rawValue;
}

/** Exact marker kind for a metadata field on `dialect`. */
function markerKindForMetaField(field: MetaData, dialect: Dialect): MarkerKind {
  switch (field.subType) {
    case FIELD_SUBTYPE_INT:
    case FIELD_SUBTYPE_CURRENCY: return "integer";
    case FIELD_SUBTYPE_LONG: return "bigint";
    case FIELD_SUBTYPE_DECIMAL: return "decimal";
    case FIELD_SUBTYPE_FLOAT:
    case FIELD_SUBTYPE_DOUBLE: return "float";
    case FIELD_SUBTYPE_BOOLEAN: return "boolean";
    case FIELD_SUBTYPE_UUID: return "uuid";
    case FIELD_SUBTYPE_DATE: return "date";
    case FIELD_SUBTYPE_TIME: return "time";
    case FIELD_SUBTYPE_TIMESTAMP: return "timestamp";
    case FIELD_SUBTYPE_DURATION: return dialect === "postgres" ? "interval" : "bigint";
    case FIELD_SUBTYPE_ENUM: return intValueMapOf(field) !== undefined ? "integer" : "text";
    default: return "text";
  }
}
