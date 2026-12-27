import type { ColumnNamingStrategy, MetaData, MetaObject, MetaReferenceIdentity, ReferenceKeyPair } from "@metaobjectsdev/metadata";
import {
  TYPE_OBJECT, TYPE_RELATIONSHIP,
  RELATIONSHIP_ATTR_CARDINALITY, RELATIONSHIP_ATTR_OBJECT_REF,
  RELATIONSHIP_ATTR_SOURCE_REF_FIELD,
  CARDINALITY_ONE, CARDINALITY_MANY,
  DEFAULT_COLUMN_NAMING_STRATEGY,
  resolveRelationshipReference,
  refTarget,
} from "@metaobjectsdev/metadata";
import { MetadataError } from "./errors.js";
import {
  buildSelectSpec, resolvePkFields, type Filter,
} from "./query-builder.js";
import type { Dialect, SelectSpec, PrimitiveValue, Row } from "./persistence-driver.js";

export interface RelationDescriptor {
  /** "one" = source holds the FK pointing at target. "many" = target holds the FK pointing back at source. */
  cardinality: typeof CARDINALITY_ONE | typeof CARDINALITY_MANY;
  /** Entity name we're loading rows OF. */
  targetEntityName: string;
  /** Field on the source record to read the lookup value from (one-side: FK column; many-side: source PK). */
  sourceField: string;
  /** Field on the target table to filter by (one-side: target PK; many-side: back-pointing FK). */
  targetField: string;
  /** The other field pairs of a composite key; a lookup matches on all of them. */
  moreFields?: readonly KeyFieldPair[];
}

export interface KeyFieldPair {
  readonly sourceField: string;
  readonly targetField: string;
}

/** Every field pair a relation looks its rows up by. */
export function keyFieldsOf(desc: RelationDescriptor): readonly KeyFieldPair[] {
  return [desc, ...(desc.moreFields ?? [])];
}

/** The key `record` holds in `fields`, comparable between records; null when a part is missing. */
export function keyOf(record: Row, fields: readonly string[]): unknown {
  const values = fields.map((f) => record[f]);
  if (values.some((v) => v === null || v === undefined)) return null;
  return values.length === 1 ? values[0] : JSON.stringify(values.map(String));
}

/**
 * The reference a `@cardinality: one` relationship navigates through.
 * #368: an entity may declare several identity.reference nodes onto the same
 * target, so the target alone is not enough — resolve through the shared ladder.
 */
function findReference(
  holder: MetaData,
  targetName: MetaData,
  relationshipName: string,
  sourceRefField?: string,
): MetaReferenceIdentity | undefined {
  const ref = resolveRelationshipReference(
    holder as unknown as MetaObject, relationshipName, targetName, sourceRefField,
  );
  return ref?.fields[0] === undefined ? undefined : ref;
}

/** Every pair of a composite reference (a one-column one keeps `targetPk`), the holder's field first. */
export function referenceKeyPairs(holder: MetaData, ref: MetaReferenceIdentity, targetPk: string): readonly ReferenceKeyPair[] {
  if (ref.fields.length < 2) return [{ field: ref.fields[0]!, targetField: targetPk }];
  const pairs = ref.keyPairs();
  if (pairs === undefined) {
    throw new MetadataError(
      `Reference '${ref.name}' on '${holder.name}': its @fields do not match the key of '${ref.referencesRaw}' one for one`,
      { entity: holder.name },
    );
  }
  return pairs;
}

function fieldPairs(pairs: readonly KeyFieldPair[]): Pick<RelationDescriptor, "sourceField" | "targetField" | "moreFields"> {
  const [first, ...more] = pairs;
  return { ...first!, ...(more.length > 0 ? { moreFields: more } : {}) };
}

/**
 * Walks one-side (relationship children of `sourceEntity`) then many-side (relationship
 * children of any OTHER entity pointing to `sourceEntity`). The inverse-side relation name
 * is computed via the same convention as SP2's relation-resolver: variableNameFromEntity
 * (lower-camel + plural) of the declaring source.
 *
 * FK direction is sourced from identity.reference declarations, not relationship attrs.
 */
export function resolveRelationDescriptor(
  sourceEntity: MetaData,
  relationName: string,
  root: MetaData,
): RelationDescriptor {
  // ADR-0039: effective children — a relationship may be inherited via extends.
  for (const child of sourceEntity.children()) {
    if (child.type !== TYPE_RELATIONSHIP) continue;
    if (child.name !== relationName) continue;
    // ADR-0039: effective attrs — @cardinality/@objectRef may be inherited.
    const card = child.attr(RELATIONSHIP_ATTR_CARDINALITY);
    if (card !== CARDINALITY_ONE) continue;
    const targetEntityName = child.attr(RELATIONSHIP_ATTR_OBJECT_REF) as string | undefined;
    if (!targetEntityName) {
      throw new MetadataError(
        `Relationship '${relationName}' on '${sourceEntity.name}' missing @objectRef`,
        { entity: sourceEntity.name },
      );
    }
    // ADR-0059 R7: the target the loader bound, never a short-name match.
    const target = refTarget(child, RELATIONSHIP_ATTR_OBJECT_REF);
    if (!target || target.type !== TYPE_OBJECT) {
      throw new MetadataError(
        `Target entity '${targetEntityName}' not found for relation '${relationName}' on '${sourceEntity.name}'`,
        { entity: sourceEntity.name },
      );
    }
    // ADR-0039: resolving — @sourceRefField may be inherited via extends.
    const declaredRefField = child.attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD) as string | undefined;
    const ref = findReference(sourceEntity, target, child.name, declaredRefField);
    if (!ref) {
      throw new MetadataError(
        `Relationship '${relationName}' on '${sourceEntity.name}' has no identity.reference targeting '${targetEntityName}'`,
        { entity: sourceEntity.name },
      );
    }
    return {
      cardinality: "one",
      targetEntityName: target.name,
      ...fieldPairs(referenceKeyPairs(sourceEntity, ref, resolvePkFields(target)[0]!)
        .map((p) => ({ sourceField: p.field, targetField: p.targetField }))),
    };
  }

  // ADR-0039: effective children — resolve rather than rely on root being unextended.
  for (const other of root.children()) {
    if (other.type !== TYPE_OBJECT) continue;
    if (other.name === sourceEntity.name) continue;
    // ADR-0039: effective children — a relationship may be inherited via extends.
    for (const child of other.children()) {
      if (child.type !== TYPE_RELATIONSHIP) continue;
      // ADR-0039: effective attrs — @cardinality/@objectRef may be inherited.
      const card = child.attr(RELATIONSHIP_ATTR_CARDINALITY);
      if (card !== CARDINALITY_ONE) continue;
      // ADR-0059 R7: compare the bound target, not a name.
      if (refTarget(child, RELATIONSHIP_ATTR_OBJECT_REF) !== sourceEntity) continue;
      const inverseName = inversePluralName(other.name);
      if (inverseName !== relationName) continue;
      // ADR-0039: resolving — @sourceRefField may be inherited via extends. This
      // FK lives on `other` and belongs to `other`'s own relationship `child` —
      // not to anything declared on sourceEntity (see #368 module comment).
      const declaredRefField = child.attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD) as string | undefined;
      const ref = findReference(other, sourceEntity, child.name, declaredRefField);
      if (!ref) {
        throw new MetadataError(
          `Inverse relationship for '${relationName}' on '${sourceEntity.name}': entity '${other.name}' has no identity.reference targeting '${sourceEntity.name}'`,
          { entity: sourceEntity.name },
        );
      }
      return {
        cardinality: "many",
        targetEntityName: other.name,
        ...fieldPairs(referenceKeyPairs(other, ref, resolvePkFields(sourceEntity)[0]!)
          .map((p) => ({ sourceField: p.targetField, targetField: p.field }))),
      };
    }
  }

  throw new MetadataError(
    `Unknown relation '${relationName}' on entity '${sourceEntity.name}'`,
    { entity: sourceEntity.name },
  );
}

// Mirrors codegen-ts's variableNameFromEntity: lower-camel + plural.
function inversePluralName(entityName: string): string {
  const camel = entityName.charAt(0).toLowerCase() + entityName.slice(1);
  if (/(s|x|z|ch|sh)$/i.test(camel)) return camel + "es";
  if (/[^aeiou]y$/i.test(camel)) return camel.slice(0, -1) + "ies";
  return camel + "s";
}

/** The target rows `record` relates to, matched on the whole key; null when a part of it is missing. */
function keyFilter(desc: RelationDescriptor, record: Row): Filter | null {
  const pairs = keyFieldsOf(desc);
  if (keyOf(record, pairs.map((k) => k.sourceField)) === null) return null;
  return Object.fromEntries(pairs.map((k) => [k.targetField, record[k.sourceField] as PrimitiveValue]));
}

/** Returns null when the source-side lookup value is null — caller returns null/[]. */
export function buildLazyRelateSpec(
  desc: RelationDescriptor,
  sourceRecord: Row,
  root: MetaData,
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
  dialect?: Dialect,
): SelectSpec | null {
  const filter = keyFilter(desc, sourceRecord);
  if (filter === null) return null;
  const target = mustGetEntity(root, desc.targetEntityName);
  return buildSelectSpec(target, filter, {}, undefined, strategy, dialect);
}

/** Builds one batched IN(...) lookup. Returns null when there are no non-null source values. */
export function buildIncludeBatchSpec(
  desc: RelationDescriptor,
  sourceRecords: Row[],
  root: MetaData,
  strategy: ColumnNamingStrategy = DEFAULT_COLUMN_NAMING_STRATEGY,
  dialect?: Dialect,
): SelectSpec | null {
  if (desc.moreFields !== undefined) {
    const byKey = new Map<unknown, Filter>();
    for (const rec of sourceRecords) {
      const filter = keyFilter(desc, rec);
      if (filter !== null) byKey.set(keyOf(rec, keyFieldsOf(desc).map((k) => k.sourceField)), filter);
    }
    if (byKey.size === 0) return null;
    const target = mustGetEntity(root, desc.targetEntityName);
    return buildSelectSpec(target, { $or: [...byKey.values()] }, {}, undefined, strategy, dialect);
  }
  const seen = new Set<PrimitiveValue>();
  for (const rec of sourceRecords) {
    const v = rec[desc.sourceField];
    if (v === null || v === undefined) continue;
    seen.add(v as PrimitiveValue);
  }
  if (seen.size === 0) return null;
  const target = mustGetEntity(root, desc.targetEntityName);
  return buildSelectSpec(target, { [desc.targetField]: [...seen] as (string | number)[] }, {}, undefined, strategy, dialect);
}

function mustGetEntity(root: MetaData, name: string): MetaData {
  // ADR-0039: effective children — resolve rather than rely on root being unextended.
  const e = root.children().find((c) => c.type === TYPE_OBJECT && c.name === name);
  if (!e) throw new MetadataError(`Entity '${name}' not found`, { entity: name });
  return e;
}
