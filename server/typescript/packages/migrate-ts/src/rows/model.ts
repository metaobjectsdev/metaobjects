// What the model says about a table that has fixed rows: its columns, its unique keys, the
// references it holds and the references other tables hold to it. Nothing here reads a file.

import {
  AUTO_SET_VALUES,
  FIELD_ATTR_AUTO_SET,
  FIELD_ATTR_UNIQUE,
  GENERATION_INCREMENT,
  GENERATION_UUID,
  IDENTITY_ATTR_EXPR,
  IDENTITY_ATTR_GENERATION,
  IDENTITY_ATTR_WHERE,
  IDENTITY_REFERENCE_ATTR_REFERENCES,
  applyColumnNamingStrategy,
  isAppendOnly,
  isMetaObject,
  physicalNamingOf,
  refTarget,
  resolveColumnName,
  resolveFieldPathColumn,
  resolveTableSchema,
  type ColumnNamingStrategy,
  type MetaData,
  type MetaField,
  type MetaObject,
  type MetaReferenceIdentity,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import { collectTableOwners, fieldSqlType, ownerFieldEntries } from "../expected-schema.js";
import { qualifiedDbName } from "../qualified-name.js";
import { findField, readIdentityFields, resolveReferentialActions } from "../referential-actions.js";
import type { SqlType } from "../sql-type.js";
import type { ColumnDescriptor, Dialect, SchemaSnapshot } from "../types.js";
import { quoteIdent } from "../unique-duplicate-sql.js";

export interface RowsTable { name: string; schema?: string }

export interface RowsColumn {
  /** The path a row gives the value under: `label`, or `address.city` for a flattened object. */
  path: string;
  field: MetaField;
  column: string;
  sqlType: SqlType;
  /** Absent for a table this run does not own. */
  descriptor?: ColumnDescriptor;
  autoSet: boolean;
}

export interface RowsReference {
  name: string;
  table: RowsTable;
  /** The object that owns the referring table. */
  holder: string;
  /** The referring fields, by path, and their columns, in the order of the target columns. */
  fields: string[];
  columns: string[];
  target: MetaObject;
  targetTable: RowsTable;
  targetColumns: string[];
  enforced: boolean;
  /** The database moves this reference itself when the key it points at changes. Never on for an append-only table, whose rows must not change (ADR-0074). */
  followsUpdate: boolean;
}

export interface RowsKey {
  /** The name `key:` takes: the identity's, or the field's for a `@unique` field. */
  name: string;
  fields: string[];
  columns: string[];
}

/** An object with a table, seen as something rows are written to or pointed at. */
export interface RowsEntity {
  object: MetaObject;
  fqn: string;
  table: RowsTable;
  columns: Map<string, RowsColumn>;
  references: RowsReference[];
  keys: RowsKey[];
  generatedKeyFields: string[];
}

export interface RowsModel {
  dialect: Dialect;
  entity(object: MetaObject): RowsEntity | undefined;
  /** An object by its full name. */
  find(fqn: string): MetaObject | undefined;
  /** Every object the model names, for a "did you mean". */
  objects: readonly MetaObject[];
  /** The object's rows live in a table of its own that this run creates and alters. */
  ownsTable(object: MetaObject): boolean;
  /** Every reference, in any table of the model, to rows of `table`. */
  referencesTo(table: RowsTable): RowsReference[];
  /** `Country`, or the full name when two packages have a Country. */
  shortName(object: MetaObject): string;
}

export function sqlTable(t: RowsTable): string {
  return t.schema === undefined ? quoteIdent(t.name) : `${quoteIdent(t.schema)}.${quoteIdent(t.name)}`;
}

export function sameTable(a: RowsTable, b: RowsTable): boolean {
  return qualifiedDbName(a) === qualifiedDbName(b);
}

export interface RowsModelArgs {
  root: MetaData;
  dialect: Dialect;
  /** The governed expected schema: the tables this run owns, with their columns as built. */
  expected: SchemaSnapshot;
}

export function buildRowsModel({ root, dialect, expected }: RowsModelArgs): RowsModel {
  const strategy: ColumnNamingStrategy = physicalNamingOf(root).columns;
  const { entities, fkTargetOnly, byKey } = collectTableOwners(root);
  const objects = root.children().filter(isMetaObject);
  const cache = new Map<string, RowsEntity | undefined>();
  const governed = new Map(expected.tables.map((t) => [qualifiedDbName(t), t]));
  const ownerKeys = new Set(entities.map((e) => e.entity.resolutionKey()));

  const tableOf = (object: MetaObject): RowsTable | undefined => {
    const name = byKey.get(object.resolutionKey());
    if (name === undefined) return undefined;
    const schema = dialect === "postgres" ? resolveTableSchema(object) : undefined;
    return { name, ...(schema !== undefined ? { schema } : {}) };
  };

  const columnOf = (object: MetaObject, path: string): string => {
    const field = findField(object, path);
    return field !== undefined
      ? resolveColumnName(field, strategy)
      : resolveFieldPathColumn(object, path, strategy) ?? applyColumnNamingStrategy(path, strategy);
  };

  const referenceOf = (object: MetaObject, table: RowsTable, ref: MetaReferenceIdentity): RowsReference | undefined => {
    const target = refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES);
    if (target === undefined || !isMetaObject(target)) return undefined;
    const targetTable = tableOf(target);
    const fields = readIdentityFields(ref);
    if (targetTable === undefined || fields.length === 0) return undefined;
    // A key the database does not hold, onto a table this run does not build: the value may
    // belong to another database, so it stays the plain field it is.
    if (!ref.enforce && !governed.has(qualifiedDbName(targetTable))) return undefined;
    const pairs = ref.keyPairs();
    const named = ref.targetFields;
    // The same rule the foreign key is built with (expected-schema `buildForeignKeys`).
    const targetFields = pairs?.map((p) => p.targetField)
      ?? (named.length > 1 ? named : [ref.resolvedTargetPkField(root as MetaRoot) ?? "id"]);
    if (targetFields.length !== fields.length) return undefined;
    return {
      name: ref.name,
      table,
      holder: object.resolutionKey(),
      fields,
      columns: fields.map((f) => columnOf(object, f)),
      target,
      targetTable,
      targetColumns: targetFields.map((f) => columnOf(target, f)),
      enforced: ref.enforce,
      followsUpdate: ref.enforce && resolveReferentialActions(object, ref).onUpdate === "cascade" && !isAppendOnly(object),
    };
  };

  const build = (object: MetaObject): RowsEntity | undefined => {
    const table = tableOf(object);
    if (table === undefined) return undefined;
    const descriptors = new Map((governed.get(qualifiedDbName(table))?.columns ?? []).map((c) => [c.name, c]));
    const columns = new Map<string, RowsColumn>();
    for (const field of object.fields()) {
      if (field.isDerived()) continue;
      for (const stored of ownerFieldEntries(object, field, strategy)) {
        const path = stored.flattenedIn === undefined ? field.name : `${field.name}.${stored.field.name}`;
        const descriptor = descriptors.get(stored.column);
        // ADR-0039: resolving, @autoSet may be inherited.
        const autoSet = (AUTO_SET_VALUES as readonly unknown[]).includes(stored.field.attr(FIELD_ATTR_AUTO_SET));
        columns.set(path, {
          path, field: stored.field, column: stored.column, autoSet,
          sqlType: descriptor?.sqlType ?? fieldSqlType(stored.field),
          ...(descriptor !== undefined ? { descriptor } : {}),
        });
      }
    }

    const keys: RowsKey[] = [];
    const addKey = (name: string, fields: string[]): void => {
      if (fields.length === 0) return;
      const id = [...fields].sort().join("\0");
      if (keys.some((k) => [...k.fields].sort().join("\0") === id)) return;
      keys.push({ name, fields, columns: fields.map((f) => columnOf(object, f)) });
    };
    const primary = object.primaryIdentity();
    let generatedKeyFields: string[] = [];
    if (primary !== undefined) {
      const generation = primary.attr(IDENTITY_ATTR_GENERATION);
      const fields = readIdentityFields(primary);
      if (generation === GENERATION_INCREMENT || generation === GENERATION_UUID) generatedKeyFields = fields;
      else addKey(primary.name, fields);
    }
    for (const identity of object.secondaryIdentities()) {
      // A key on an expression, or on some of the rows, does not say that the fields alone are unique.
      if (identity.attr(IDENTITY_ATTR_EXPR) !== undefined || identity.attr(IDENTITY_ATTR_WHERE) !== undefined) continue;
      addKey(identity.name, readIdentityFields(identity));
    }
    for (const field of object.fields()) {
      if (field.attr(FIELD_ATTR_UNIQUE) === true && !field.isDerived()) addKey(field.name, [field.name]);
    }

    return {
      object, fqn: object.resolutionKey(), table, columns, keys, generatedKeyFields,
      references: object.referenceIdentities()
        .map((r) => referenceOf(object, table, r))
        .filter((r): r is RowsReference => r !== undefined),
    };
  };

  // Every table's references. A TPH subtype's own references are on its base's table, and an
  // entity that shares its base's table may add some, so every object with rows is asked.
  let allReferences: RowsReference[] | undefined;
  const everyReference = (): RowsReference[] => {
    if (allReferences !== undefined) return allReferences;
    const seen = new Set<string>();
    allReferences = [];
    for (const object of objects) {
      const table = tableOf(object);
      if (table === undefined) continue;
      for (const child of object.referenceIdentities()) {
        const ref = referenceOf(object, table, child);
        if (ref === undefined) continue;
        // A reference into a database this run does not own need not have its table here.
        if (!ref.enforced && !governed.has(qualifiedDbName(table)) && !fkTargetOnly.some((e) => e.entity === object)) continue;
        const id = JSON.stringify([qualifiedDbName(table), ref.columns, qualifiedDbName(ref.targetTable), ref.targetColumns]);
        if (seen.has(id)) continue;
        seen.add(id);
        allReferences.push(ref);
      }
    }
    return allReferences;
  };

  const nameCount = new Map<string, number>();
  for (const o of objects) nameCount.set(o.name, (nameCount.get(o.name) ?? 0) + 1);

  return {
    dialect,
    objects,
    entity(object) {
      const key = object.resolutionKey();
      if (!cache.has(key)) cache.set(key, build(object));
      return cache.get(key);
    },
    find: (fqn) => objects.find((o) => o.resolutionKey() === fqn),
    ownsTable(object) {
      const table = tableOf(object);
      return table !== undefined && ownerKeys.has(object.resolutionKey()) && governed.has(qualifiedDbName(table));
    },
    referencesTo: (table) => everyReference().filter((r) => sameTable(r.targetTable, table)),
    shortName: (o) => (nameCount.get(o.name) === 1 ? o.name : o.resolutionKey()),
  };
}
