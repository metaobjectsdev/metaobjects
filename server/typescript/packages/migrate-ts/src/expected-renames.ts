// What `@renamedFrom` (ADR-0076) says about the tables, columns and views of the expected
// schema: for each one, the names it may still have in a database that has not been migrated.
//
// Computed where the descriptors are built and carried ON them (`oldNames`, never written to a
// snapshot), so a scoped, unmanaged or imported object takes its old names with it and no
// caller has to thread a second map. Which of them is used is decided against the database, in
// `diff/model-renames.ts`.

import {
  FIELD_ATTR_COLUMN,
  FIELD_ATTR_FLATTENED_COLUMN_PREFIX,
  PACKAGE_SEPARATOR,
  RENAMED_FROM_KEY_NAME,
  SOURCE_ATTR_TABLE,
  SOURCE_ATTR_VIEW,
  applyColumnNamingStrategy,
  applyTableNamingRule,
  formatOldName,
  isMetaSource,
  oldNamesOf,
  physicalNamingOf,
  pluralizeTableNameLegacy,
  presentNamePath,
  resolveColumnName,
  resolveFlattenedColumnPrefix,
  type ColumnNamingStrategy,
  type MetaData,
  type MetaField,
  type MetaObject,
  type MetaSource,
  type OldName,
} from "@metaobjectsdev/metadata";
import { qualifiedDbName } from "./qualified-name.js";
import type { StoredField } from "./expected-schema.js";
import type { ColumnDescriptor, OldNameCandidate, OldNames, TableDescriptor } from "./types.js";

const last = (name: OldName): string => name[name.length - 1]!;

/** The full names an object has had, its present one first. */
export function objectNames(object: MetaObject): string[] {
  return [object.resolutionKey(), ...oldNamesOf(object, RENAMED_FROM_KEY_NAME).map(last)];
}

function carriedBy(node: MetaData): Pick<OldNameCandidate, "item"> {
  return { item: presentNamePath(node).join(".") };
}

/**
 * The old names of an object's table or view. `source` is the node whose physical name the
 * relation has; `key` is the attribute that names it.
 */
export function relationOldNames(
  object: MetaObject,
  source: MetaSource | undefined,
  key: typeof SOURCE_ATTR_TABLE | typeof SOURCE_ATTR_VIEW,
): OldNames | undefined {
  const candidates: OldNameCandidate[] = [];
  if (source !== undefined) {
    for (const old of oldNamesOf(source, key)) {
      if (old.length !== 2) continue; // refused by the loader
      candidates.push({
        ...carriedBy(source.parent ?? source), key, text: formatOldName(old), schema: old[0]!, table: old[1]!,
      });
    }
  }
  const rule = physicalNamingOf(object).tables;
  for (const old of oldNamesOf(object, RENAMED_FROM_KEY_NAME)) {
    const fqn = last(old);
    const bare = fqn.split(PACKAGE_SEPARATOR).pop()!;
    candidates.push({
      ...carriedBy(object), key: RENAMED_FROM_KEY_NAME, text: formatOldName(old), origins: [fqn],
      // What the naming rule called it, for a database whose tables have no recorded origin.
      table: pluralizeTableNameLegacy(applyTableNamingRule(bare, rule)),
    });
  }
  return candidates.length > 0 ? { candidates, origins: objectNames(object) } : undefined;
}

/** The qualified names a table or view may still have in a database that was not migrated. */
export function oldRelationNames(relation: { schema?: string | undefined; oldNames?: OldNames | undefined }): string[] {
  return (relation.oldNames?.candidates ?? []).map((c) =>
    qualifiedDbName({ name: c.table!, schema: c.schema ?? relation.schema }));
}

/** The full names a column may still have in a database that was not migrated. */
export function oldColumnNames(table: Pick<TableDescriptor, "name" | "schema">, column: ColumnDescriptor): string[] {
  const now = `${qualifiedDbName(table)}.${column.name}`;
  const names = (column.oldNames?.candidates ?? []).map((c) =>
    `${c.table === undefined ? qualifiedDbName(table) : qualifiedDbName({ name: c.table, schema: c.schema })}.${c.column!}`);
  return [...new Set(names)].filter((n) => n !== now);
}

/** The `source.rdb` of `object` that names its relation of `kind`, for its `table` or `view` key. */
export function sourceNaming(object: MetaObject, matches: (source: MetaSource) => boolean): MetaSource | undefined {
  return object.children().find((c): c is MetaSource => isMetaSource(c) && matches(c));
}

/** The old names of one stored column. */
export function columnOldNames(owner: MetaObject, stored: StoredField, strategy: ColumnNamingStrategy): OldNames | undefined {
  const objects = (stored.subtypes ?? [{ object: owner }]).flatMap((s) => objectNames(s.object));
  const originsOf = (path: string): string[] => [...new Set(objects.map((o) => `${o}.${path}`))];
  const { field, flattenedIn: container } = stored;
  const path = container === undefined ? field.name : `${container.name}.${field.name}`;
  const candidates: OldNameCandidate[] = [];

  for (const node of container === undefined ? [field] : [container, field]) {
    for (const old of oldNamesOf(node, FIELD_ATTR_COLUMN)) {
      if (old.length !== 3) continue; // refused by the loader
      // A flattened field has no column of its own: its `column` is the start of each member's.
      const column = node === container ? `${old[2]!}_${resolveColumnName(field, strategy)}` : old[2]!;
      candidates.push({
        ...carriedBy(node), key: FIELD_ATTR_COLUMN, text: formatOldName(old),
        schema: old[0]!, table: old[1]!, column,
      });
    }
  }
  const named = (name: string): string => applyColumnNamingStrategy(name, strategy);
  if (container === undefined) {
    for (const old of oldNamesOf(field, RENAMED_FROM_KEY_NAME)) {
      candidates.push({
        ...carriedBy(field), key: RENAMED_FROM_KEY_NAME, text: formatOldName(old),
        origins: originsOf(last(old)), column: named(last(old)),
      });
    }
  } else {
    // Either half may have been renamed, or both at once.
    const halves = (node: MetaField): { old: OldName | undefined; name: string }[] => [
      { old: undefined, name: node.name },
      ...oldNamesOf(node, RENAMED_FROM_KEY_NAME).map((old) => ({ old, name: last(old) })),
    ];
    for (const outer of halves(container)) {
      for (const inner of halves(field)) {
        const old = inner.old ?? outer.old;
        if (old === undefined) continue;
        candidates.push({
          ...carriedBy(inner.old !== undefined ? field : container), key: RENAMED_FROM_KEY_NAME, text: formatOldName(old),
          origins: originsOf(`${outer.name}.${inner.name}`),
          column:
            (outer.old === undefined || container.attr(FIELD_ATTR_FLATTENED_COLUMN_PREFIX) !== undefined
              ? resolveFlattenedColumnPrefix(container, strategy)
              : `${named(outer.name)}_`) +
            (inner.old === undefined ? resolveColumnName(field, strategy) : named(inner.name)),
        });
      }
    }
  }
  const origins = originsOf(path);
  // One origin and nothing declared is what the column's own `origin` already says.
  return candidates.length > 0 || origins.length > 1 ? { candidates, origins } : undefined;
}
