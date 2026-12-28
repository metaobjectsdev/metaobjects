// Two-stage M:N resolution.
//
// A M:N relationship declares only the slim FR-018 vocabulary on the source
// entity: `@cardinality: "many"` + `@objectRef: <target>` + `@through:
// <junction>` (plus optional `@sourceRefField` / `@symmetric` for self-joins).
// It does NOT restate the junction FK columns — those are DERIVED from the
// junction entity's two `identity.reference` children via the shared
// `deriveM2MFields` helper (the SSOT for FK direction, the same one the loader
// validator + every other port use). This kills the pre-FR-018 stopgap that
// read `@joinEntity` / `@joinFields` off the relationship.
//
// Resolution has three modes (see the FR-018 design):
//   1. Hetero (source != target): junction WHERE sourceField (IN|=) source.pk,
//      collect targetField, then target WHERE pk IN (...).
//   2. Directed self-join (`@sourceRefField`): identical traversal; the helper
//      has already picked which junction FK is the source side.
//   3. Symmetric self-join (`@symmetric: true`): single-row storage, union on
//      read — junction WHERE sourceField (IN|=) id OR targetField (IN|=) id;
//      for each row the related id is whichever FK column is NOT the source id.

import type { ColumnNamingStrategy, MetaData, MetaObject, ReferenceKeyPair } from "@metaobjectsdev/metadata";
import {
  TYPE_OBJECT, TYPE_FIELD, TYPE_RELATIONSHIP,
  RELATIONSHIP_ATTR_CARDINALITY, RELATIONSHIP_ATTR_OBJECT_REF, RELATIONSHIP_ATTR_THROUGH,
  refTarget,
  CARDINALITY_MANY,
  DEFAULT_COLUMN_NAMING_STRATEGY,
  resolveColumnName,
  deriveM2MReferences,
} from "@metaobjectsdev/metadata";
import type { MetaRelationship } from "@metaobjectsdev/metadata";
import { MetadataError } from "./errors.js";
import { buildSelectSpec, type Filter } from "./query-builder.js";
import { referenceKeyPairs } from "./relation-resolver.js";
import type { Dialect, SelectSpec, WhereClause, PrimitiveValue, Row } from "./persistence-driver.js";

export interface N2mDescriptor {
  /** Entity that declares the relationship (source of the lookup; its PK feeds sourceField). */
  sourceEntityName: string;
  targetEntityName: string;
  joinEntityName: string;
  /** Junction FK field holding the source-side key (derived from the junction's references). */
  sourceJoinField: string;
  /** Junction FK field holding the target-side key (derived from the junction's references). */
  targetJoinField: string;
  /** Every column of each side's key: the junction's field, and the entity's field it holds. */
  sourceKey: readonly ReferenceKeyPair[];
  targetKey: readonly ReferenceKeyPair[];
  /** Undirected self-join: union both junction FK columns at read time. */
  symmetric: boolean;
}

export interface N2mLazyOutput {
  joinSpec: SelectSpec;
  /** Caller runs joinSpec, then passes the rows here to build the target spec. */
  makeTargetSpec: (joinRows: Row[]) => SelectSpec | null;
}

export type N2mBatchOutput = N2mLazyOutput;

/** The one key field of an entity. The select itself refuses an entity without a primary identity. */
function pkFieldOf(entity: MetaData): string {
  return (entity as MetaObject).primaryIdentity()?.fields[0] ?? "id";
}

/** Returns null if the named relationship is not M:N — caller should try resolveRelationDescriptor. */
export function resolveN2mDescriptor(
  sourceEntity: MetaData,
  relationName: string,
  root: MetaData,
): N2mDescriptor | null {
  // ADR-0039: effective children — a relationship may be inherited via extends.
  for (const child of sourceEntity.children()) {
    if (child.type !== TYPE_RELATIONSHIP) continue;
    if (child.name !== relationName) continue;
    // ADR-0039: effective attrs — @cardinality/@through/@objectRef may be inherited.
    if (child.attr(RELATIONSHIP_ATTR_CARDINALITY) !== CARDINALITY_MANY) continue;
    if (child.attr(RELATIONSHIP_ATTR_THROUGH) === undefined) continue; // 1:N many — not M:N.

    const rel = child as MetaRelationship;
    // ADR-0059 R7: the loader bound @objectRef/@through once; read those targets.
    const target = refTarget(rel, RELATIONSHIP_ATTR_OBJECT_REF);
    const junction = refTarget(rel, RELATIONSHIP_ATTR_THROUGH);
    if (!target?.name || !junction?.name) {
      throw new MetadataError(
        `M:N relationship '${relationName}' on '${sourceEntity.name}' requires @objectRef + @through`,
        { entity: sourceEntity.name },
      );
    }

    // Derive the [sourceFK, targetFK] junction columns from the junction's two
    // identity.reference children (handles hetero / directed / symmetric).
    let refs;
    try {
      refs = deriveM2MReferences(rel, sourceEntity as MetaObject);
    } catch (e) {
      throw new MetadataError(
        `M:N relationship '${relationName}' on '${sourceEntity.name}': ${(e as Error).message}`,
        { entity: sourceEntity.name },
      );
    }

    return {
      sourceEntityName: sourceEntity.name,
      targetEntityName: target.name,
      joinEntityName: junction.name,
      sourceJoinField: refs.source.fields[0]!,
      targetJoinField: refs.target.fields[0]!,
      sourceKey: referenceKeyPairs(junction, refs.source, pkFieldOf(sourceEntity)),
      targetKey: referenceKeyPairs(junction, refs.target, pkFieldOf(target)),
      symmetric: rel.symmetric,
    };
  }
  return null;
}

export function buildN2mLazySpecs(
  desc: N2mDescriptor,
  sourceRecord: Row,
  root: MetaData,
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
  dialect?: Dialect,
): N2mLazyOutput {
  return buildSpecs(desc, sourceRecord, root, strategy, dialect);
}

export function buildN2mBatchSpecs(
  desc: N2mDescriptor,
  sourceRecords: Row[],
  root: MetaData,
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
  dialect?: Dialect,
): N2mBatchOutput {
  return buildSpecs(desc, sourceRecords, root, strategy, dialect);
}

// Single + batch share one code path: a single record is the one-element case.
function buildSpecs(
  desc: N2mDescriptor,
  source: Row | Row[],
  root: MetaData,
  strategy: ColumnNamingStrategy,
  dialect: Dialect | undefined,
): N2mLazyOutput {
  const joinEntity = mustGetEntity(root, desc.joinEntityName);
  const targetEntity = mustGetEntity(root, desc.targetEntityName);
  const records = Array.isArray(source) ? source : [source];
  const sourceKeys = distinctKeys(records.map((r) => keyValues(r, desc.sourceKey.map((p) => p.targetField))));

  const columns = (key: readonly ReferenceKeyPair[]): string[] =>
    key.map((p) => resolveJoinColumnName(joinEntity, p.field, strategy));
  const sourceCols = columns(desc.sourceKey);
  const targetCols = columns(desc.targetKey);

  // buildSelectSpec compiles a filter on the entity's fields; for symmetric we
  // need an OR across two columns, which the filter DSL can't express. So we
  // build the join spec directly off buildSelectSpec then swap in the where.
  const joinSpec = buildSelectSpec(joinEntity, undefined, {}, undefined, strategy, dialect);
  joinSpec.where = desc.symmetric
    ? { kind: "or", clauses: [matchKeys(sourceCols, sourceKeys), matchKeys(targetCols, sourceKeys)] }
    : matchKeys(sourceCols, sourceKeys);

  const makeTargetSpec = (joinRows: Row[]): SelectSpec | null => {
    const targetKeys = desc.symmetric
      ? collectSymmetricTargetKeys(joinRows, sourceCols, targetCols, sourceKeys)
      : distinctKeys(joinRows.map((r) => keyValues(r, targetCols)));
    if (targetKeys.length === 0) return null;
    const fields = desc.targetKey.map((p) => p.targetField);
    const filter: Filter = fields.length === 1
      // PK values are always string|number; the IN filter type excludes boolean.
      ? { [fields[0]!]: targetKeys.map((k) => k[0]!).filter((v): v is string | number => typeof v !== "boolean") }
      : { $or: targetKeys.map((k) => Object.fromEntries(fields.map((f, n) => [f, k[n]!]))) };
    return buildSelectSpec(targetEntity, filter, {}, undefined, strategy, dialect);
  };

  return { joinSpec, makeTargetSpec };
}

/** A key's values, in column order. */
type Key = readonly PrimitiveValue[];

/** The rows whose `columns` hold one of `keys`: `= x`, `IN (...)`, or an OR of whole composite keys. */
function matchKeys(columns: readonly string[], keys: readonly Key[]): WhereClause {
  if (columns.length === 1) return inOrEq(columns[0]!, keys.map((k) => k[0]!));
  if (keys.length === 0) return { kind: "in", column: columns[0]!, values: [] };
  const clauses = keys.map((k): WhereClause => ({
    kind: "and", clauses: columns.map((column, i): WhereClause => ({ kind: "eq", column, value: k[i]! })),
  }));
  return clauses.length === 1 ? clauses[0]! : { kind: "or", clauses };
}

/** `= x` for a single id, `IN (...)` for many (degenerate empty → IN [] = no rows). */
function inOrEq(column: string, ids: PrimitiveValue[]): WhereClause {
  return ids.length === 1
    ? { kind: "eq", column, value: ids[0]! }
    : { kind: "in", column, values: ids };
}

/** The key `row` holds under `names`; undefined when a part of it is missing. */
function keyValues(row: Row, names: readonly string[]): Key | undefined {
  const values = names.map((n) => row[n]);
  return values.some((v) => v === null || v === undefined) ? undefined : values as PrimitiveValue[];
}

/**
 * A key as text, or null when a part of it is missing. String-coerced: a source key comes from
 * the in-process record (a JS number) while a junction key comes straight off the driver, where a
 * BIGINT arrives as a string.
 */
export function keyText(row: Row, names: readonly string[]): string | null {
  const key = keyValues(row, names);
  return key === undefined ? null : textOf(key);
}

function textOf(key: Key): string {
  return JSON.stringify(key.map(String));
}

function distinctKeys(keys: readonly (Key | undefined)[]): Key[] {
  const seen = new Map<string, Key>();
  for (const k of keys) if (k !== undefined && !seen.has(textOf(k))) seen.set(textOf(k), k);
  return [...seen.values()];
}

function mustGetEntity(root: MetaData, name: string): MetaData {
  // ADR-0039: effective children — resolve rather than rely on root being unextended.
  const e = root.children().find((c) => c.type === TYPE_OBJECT && c.name === name);
  if (!e) throw new MetadataError(`Entity '${name}' not found`, { entity: name });
  return e;
}

/**
 * Symmetric union-on-read: this gathers the set of related ids to FETCH for the
 * second-stage query. For each junction row (a,b) that surfaced via the
 * `a IN ids OR b IN ids` join filter, the related endpoint is the column that is
 * NOT a source — EXCEPT when BOTH columns are sources (two mutually-related
 * records queried in the same batch), where both must be fetched so the
 * eager-include grouping can attach a→b AND b→a. A self-loop row (a==b, a a
 * source) yields a itself.
 *
 * Membership is compared as text (`keyText`).
 */
function collectSymmetricTargetKeys(
  joinRows: Row[], sourceCols: readonly string[], targetCols: readonly string[], sourceKeys: readonly Key[],
): Key[] {
  const sources = new Set(sourceKeys.map(textOf));
  const isSource = (k: Key | undefined): boolean => k !== undefined && sources.has(textOf(k));
  const related: (Key | undefined)[] = [];
  for (const r of joinRows) {
    const a = keyValues(r, sourceCols);
    const b = keyValues(r, targetCols);
    // When a is a source, b is its related key, and the other way round. Both can hold at once
    // (mutually-related batch members): fetch both endpoints then.
    if (isSource(a)) related.push(b);
    if (isSource(b)) related.push(a);
    // Surfaced by the join filter though neither side matches as text: take the side that is there.
    if (!isSource(a) && !isSource(b)) related.push(a ?? b);
  }
  return distinctKeys(related);
}

export function resolveJoinColumnName(
  joinEntity: MetaData, fieldName: string,
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
): string {
  // ADR-0039: effective children — a junction field may be inherited via extends.
  const field = joinEntity.children().find((c) => c.type === TYPE_FIELD && c.name === fieldName);
  if (!field) throw new MetadataError(`Join field '${fieldName}' not on '${joinEntity.name}'`);
  return resolveColumnName(field, strategy);
}
