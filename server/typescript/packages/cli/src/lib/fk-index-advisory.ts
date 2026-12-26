// Schema index advisories — advisory authoring lints read off `meta migrate`'s expected schema.
//
// Three related checks live here and share one expected-schema build:
//   1. Unindexed foreign keys (`unindexed-foreign-key`): `meta migrate` emits a FOREIGN KEY
//      constraint for every enforced `identity.reference` and, unless `migrate.foreignKeyIndexes`
//      is set, no index on its columns.
//   2. Unindexed `@sortable` / `@filterable` fields (`unindexed-query-field`): fields marked for
//      sorting or filtering on a table whose expected schema has no primary key, unique key or
//      full (non-expression, non-partial) index leading with that column. Skips views, objects with no table,
//      `@db.indexed: true` fields, and fields already reported as an unindexed foreign key.
//   3. Symmetric many-to-many tables (`unindexed-symmetric-m2m`): a junction table referenced by a
//      `@symmetric: true` M:N relationship whose reverse FK column is not the first column of any
//      primary key, unique key or full (non-expression, non-partial) index.
//
// Coverage is read off the EXPECTED SCHEMA migrate itself builds (primary key, every
// `identity.secondary`, every `index.lookup`, every `@unique` field, plus FK indexes when
// `migrate.foreignKeyIndexes` is on), not re-derived from the metadata — so "covered" means
// covered in the DDL migrate would emit. Expression indexes are not counted. For foreign keys,
// partial indexes (`@where`) are counted (bias to under-flagging); for `@sortable`/`@filterable`
// fields and symmetric M:N reverse keys, partial indexes are not counted because an unfiltered
// sort, filter, or reverse join cannot use a partial index.

import {
  FIELD_ATTR_DB_COLUMN_TYPE,
  FIELD_ATTR_DB_INDEXED,
  FIELD_ATTR_FILTERABLE,
  FIELD_ATTR_INT_VALUE_MAP,
  FIELD_ATTR_SORTABLE,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_STRING,
  FIELD_SUBTYPE_URI,
  INDEX_SUBTYPE_LOOKUP,
  LAYOUT_DATA_GRID_ATTR_TEXT_SORT_CASE,
  LAYOUT_SUBTYPE_DATA_GRID,
  OBJECT_ATTR_DISCRIMINATOR,
  OBJECT_ATTR_DISCRIMINATOR_VALUE,
  RELATIONSHIP_ATTR_THROUGH,
  TEXT_SORT_CASE_INSENSITIVE,
  TEXT_SORT_CASE_SENSITIVE,
  TEXT_SORT_CASE_VALUES,
  TYPE_INDEX,
  TYPE_SUBTYPE_SEPARATOR,
  type TextSortCaseValue,
} from "@metaobjectsdev/metadata/constants";
import {
  deriveM2MFields,
  isMetaObject,
  physicalNamingOf,
  refTarget,
  resolveColumnName,
  sharedTableBase,
  type MetaData,
  type MetaField,
  type MetaObject,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import {
  buildExpectedSchemaWithProvenance,
  qualifiedDbName,
  storedIdentifier,
  type Dialect,
  type TableDescriptor,
} from "@metaobjectsdev/migrate-ts";
import type { SchemaBuildOptions } from "./schema-build-options.js";

export interface UnindexedFkFinding {
  /** The metadata file declaring the entity ("" when the loader recorded none). */
  file: string;
  /** `<entity FQN>.<reference name>`. */
  construct: string;
  message: string;
  /** `<Entity>.<reference>` (or `<Entity> (<fk>)`), the key in the author's terms. */
  label: string;
  /** The `index.lookup` to declare, as `{ name: …, fields: … }`. */
  declaration: string;
}

export interface UnindexedQueryFieldFinding {
  /** The metadata file declaring the entity ("" when the loader recorded none). */
  file: string;
  /** `<entity FQN>.<field name>`. */
  construct: string;
  message: string;
  /** `<Entity>.<field>`, the field in the author's terms. */
  label: string;
  /** The entity that owns the physical table (the base for a TPH subtype). */
  tableOwnerName: string;
  /** The field name in the model. */
  fieldName: string;
  /** The physical table name. */
  tableName: string;
  /** `@filterable`, `@sortable`, or `@filterable/@sortable`. */
  marks: string;
  /** The `index.lookup` to declare, as `{ name: …, fields: … }`. */
  declaration: string;
}

export interface UnindexedSymmetricM2mFinding {
  /** The metadata file declaring the junction entity ("" when the loader recorded none). */
  file: string;
  /** `<junction entity FQN>.<field name>`. */
  construct: string;
  message: string;
  /** `<Junction>.<field>`, the reverse FK field in the author's terms. */
  label: string;
  /** The `index.lookup` to declare, as `{ name: …, fields: … }`. */
  declaration: string;
}

export interface IndexAdvisories {
  unindexedFks: UnindexedFkFinding[];
  unindexedQueryFields: UnindexedQueryFieldFinding[];
  unindexedSymmetricM2m: UnindexedSymmetricM2mFinding[];
}

export interface UnindexedFkOptions {
  dialect: Dialect | "mysql";
  /** Skip an entity by FQN — imported (dependency) metadata is not the adopter's to index. */
  skip?: (fqn: string) => boolean;
  /** The project's schema settings: the conventions decide which FK indexes the schema already has. */
  schema: SchemaBuildOptions;
}

const INDEX_LOOKUP = `${TYPE_INDEX}${TYPE_SUBTYPE_SEPARATOR}${INDEX_SUBTYPE_LOOKUP}`;

function covered(table: TableDescriptor, fkColumns: readonly string[]): boolean {
  const want = new Set(fkColumns);
  const prefixes = [
    table.primaryKey,
    ...table.indexes.filter((i) => i.expr === undefined).map((i) => i.columns),
  ];
  return prefixes.some((cols) =>
    cols.length >= want.size && cols.slice(0, want.size).every((c) => want.has(c)));
}

/** First column of the primary key and every full (non-expression, non-partial) unique or lookup index on `table`. */
function leadingIndexedColumns(table: TableDescriptor): Set<string> {
  const cols = new Set<string>();
  if (table.primaryKey.length > 0) cols.add(table.primaryKey[0]!);
  for (const idx of table.indexes) {
    if (idx.expr === undefined && idx.where === undefined && idx.columns.length > 0) cols.add(idx.columns[0]!);
  }
  return cols;
}

function isTextSortField(field: MetaField): boolean {
  if (field.resolvedIsArray()) return false;
  if (field.subType === FIELD_SUBTYPE_STRING) {
    const colType = field.attr(FIELD_ATTR_DB_COLUMN_TYPE);
    return colType !== "uuid" && colType !== "jsonb";
  }
  if (field.subType === FIELD_SUBTYPE_URI) return true;
  if (field.subType === FIELD_SUBTYPE_ENUM) {
    const intMap = field.attr(FIELD_ATTR_INT_VALUE_MAP);
    return intMap === undefined || intMap === null || typeof intMap !== "object";
  }
  return false;
}

function entityTextSortCases(entity: MetaObject): readonly TextSortCaseValue[] {
  const seen = new Set<TextSortCaseValue>();
  for (const layout of entity.layouts()) {
    if (layout.subType !== LAYOUT_SUBTYPE_DATA_GRID) continue;
    const v = layout.attr(LAYOUT_DATA_GRID_ATTR_TEXT_SORT_CASE);
    if (v === TEXT_SORT_CASE_INSENSITIVE || v === TEXT_SORT_CASE_SENSITIVE) seen.add(v);
  }
  return TEXT_SORT_CASE_VALUES.filter((m) => seen.has(m));
}

/** First top-level comma-separated key item of a SQL index expression, trimmed. */
function firstIndexKeyExpr(expr: string): string {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "," && depth === 0) return expr.slice(0, i).trim();
    }
  }
  return expr.trim();
}

function stripOuterParens(s: string): string {
  let out = s.trim();
  while (out.startsWith("(") && out.endsWith(")")) {
    let depth = 0;
    let balanced = true;
    for (let i = 0; i < out.length - 1; i++) {
      if (out[i] === "(") depth++;
      else if (out[i] === ")") {
        depth--;
        if (depth === 0) {
          balanced = false;
          break;
        }
      }
    }
    if (!balanced) break;
    out = out.slice(1, -1).trim();
  }
  return out;
}

function normalizeColAtom(atom: string): string {
  const unwrapped = stripOuterParens(atom).replace(/::[a-z_][a-z0-9_ ]*$/i, "").trim();
  const inner = stripOuterParens(unwrapped);
  return inner.startsWith('"') && inner.endsWith('"') ? inner.slice(1, -1).replace(/""/g, '"') : inner;
}

/** Whether any full (non-partial) index on `table` covers `col` for the given `textSortCase` mode on `dialect`. */
function coversTextSortCase(
  table: TableDescriptor,
  col: string,
  mode: TextSortCaseValue,
  dialect: Dialect | "mysql",
  leadingCols: ReadonlySet<string>,
): boolean {
  // On SQLite/D1, TEXT columns already sort in BINARY order by default, so a plain leading index covers `sensitive`.
  if (mode === TEXT_SORT_CASE_SENSITIVE && (dialect === "sqlite" || dialect === "d1") && leadingCols.has(col)) {
    return true;
  }
  for (const idx of table.indexes) {
    if (idx.where !== undefined || idx.expr === undefined) continue;
    let key = stripOuterParens(firstIndexKeyExpr(idx.expr));
    // Strip optional trailing ASC/DESC and NULLS FIRST/LAST on the leading key.
    key = key.replace(/\s+NULLS\s+(?:FIRST|LAST)$/i, "").replace(/\s+(?:ASC|DESC)$/i, "").trim();
    let collation: string | undefined;
    const collMatch = /^(.*?)\s+COLLATE\s+("[^"]+"|[a-zA-Z0-9_]+)$/i.exec(key);
    if (collMatch !== null) {
      key = stripOuterParens(collMatch[1]!);
      collation = collMatch[2]!.replace(/^"|"$/g, "");
    }
    const lowerMatch = /^lower\s*\((.+)\)$/i.exec(key);
    if (mode === TEXT_SORT_CASE_INSENSITIVE) {
      if (lowerMatch === null) continue;
      if (normalizeColAtom(lowerMatch[1]!) !== col) continue;
      if (dialect === "postgres") {
        if (collation === "C" || collation === "POSIX") return true;
      } else if (dialect === "mysql") {
        if (collation?.toLowerCase() === "utf8mb4_bin") return true;
      } else {
        if (collation === undefined || collation.toUpperCase() === "BINARY") return true;
      }
    } else {
      if (lowerMatch !== null) continue;
      if (normalizeColAtom(key) !== col) continue;
      if (dialect === "postgres") {
        if (collation === "C" || collation === "POSIX") return true;
      } else if (dialect === "mysql") {
        if (collation?.toLowerCase() === "utf8mb4_bin") return true;
      } else {
        if (collation === undefined || collation.toUpperCase() === "BINARY") return true;
      }
    }
  }
  return false;
}

function textSortCaseIndexExpr(col: string, mode: TextSortCaseValue, dialect: Dialect | "mysql"): string | undefined {
  if (mode === TEXT_SORT_CASE_INSENSITIVE) {
    if (dialect === "postgres") return `lower(${col}) COLLATE "C"`;
    if (dialect === "mysql") return `(lower(${col}) COLLATE utf8mb4_bin)`;
    return `lower(${col})`;
  }
  if (dialect === "postgres") return `${col} COLLATE "C"`;
  if (dialect === "mysql") return `(${col} COLLATE utf8mb4_bin)`;
  // SQLite/D1 plain column index is already BINARY.
  return undefined;
}

function pascal(s: string): string {
  return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}

/** `<entity>By<suffix>`, numbered when the schema already has that index name. */
function newIndexName(entity: MetaObject, suffix: string, taken: ReadonlySet<string>, dialect: Dialect): string {
  const base = `${entity.name.charAt(0).toLowerCase()}${entity.name.slice(1)}By${suffix}`;
  let name = base;
  for (let n = 2; taken.has(storedIdentifier(name, dialect)); n++) name = `${base.slice(0, 60)}${n}`;
  return name;
}

function entityFiles(entity: MetaObject): readonly string[] {
  return "files" in entity.source ? entity.source.files : [];
}

function isLibraryOwned(files: readonly string[]): boolean {
  return files.some((f) => f.startsWith("library:"));
}

function discriminatorBaseOf(entity: MetaObject): MetaObject | undefined {
  let cur: MetaData | undefined = entity.superResolved;
  while (cur !== undefined) {
    if (cur.ownAttr(OBJECT_ATTR_DISCRIMINATOR) !== undefined && isMetaObject(cur)) return cur;
    cur = cur.superResolved;
  }
  return undefined;
}

/**
 * Run all three expected-schema index advisories in one build:
 *   - unindexed foreign keys (skipped on MySQL, where InnoDB indexes every FK itself)
 *   - unindexed `@sortable`/`@filterable` fields on tables
 *   - symmetric M:N junction tables missing a reverse-side index (skipped on MySQL)
 */
export function scanIndexAdvisories(root: MetaData, opts: UnindexedFkOptions): IndexAdvisories {
  const isMysql = opts.dialect === "mysql";
  const schemaDialect: Dialect = opts.dialect === "mysql" ? "postgres" : opts.dialect;
  const { snapshot, provenance } = buildExpectedSchemaWithProvenance(root, {
    ...opts.schema,
    dialect: schemaDialect,
  });
  // ADR-0058: the same column rule the expected schema just used, from the loaded root.
  const columnNamingStrategy = physicalNamingOf(root).columns;
  // ADR-0039: effective children — resolve rather than rely on root being unextended.
  const objectsByFqn = new Map(
    root.children().filter(isMetaObject).map((o) => [o.resolutionKey(), o] as const),
  );
  const tableByFqn = new Map<string, TableDescriptor>();
  for (const table of snapshot.tables) {
    const fqn = provenance.get(qualifiedDbName(table));
    if (fqn !== undefined) tableByFqn.set(fqn, table);
  }

  // Group concrete TPH subtypes and shared-table extended entities under the table owner they
  // fold into, so a @sortable/@filterable field declared on a subtype is checked against the
  // base table's indexes.
  const foldedIntoOwner = new Map<string, MetaObject[]>();
  for (const obj of objectsByFqn.values()) {
    if (obj.isAbstract) continue;
    let owner: MetaObject | undefined;
    if (obj.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE) !== undefined) {
      owner = discriminatorBaseOf(obj);
    }
    if (owner === undefined) {
      const shared = sharedTableBase(obj);
      if (shared !== undefined && isMetaObject(shared)) owner = shared;
    }
    if (owner === undefined) continue;
    const ownerKey = owner.resolutionKey();
    const list = foldedIntoOwner.get(ownerKey);
    if (list === undefined) foldedIntoOwner.set(ownerKey, [obj]);
    else list.push(obj);
  }

  const takenIndexNames = new Set(snapshot.tables.flatMap((t) => t.indexes.map((i) => i.name)));
  const unindexedFks: UnindexedFkFinding[] = [];
  const unindexedQueryFields: UnindexedQueryFieldFinding[] = [];
  const unindexedSymmetricM2m: UnindexedSymmetricM2mFinding[] = [];

  for (const table of snapshot.tables) {
    const fqn = provenance.get(qualifiedDbName(table));
    if (fqn === undefined || opts.skip?.(fqn) === true) continue;
    const entity = objectsByFqn.get(fqn);
    if (entity === undefined) continue;
    const files = entityFiles(entity);
    // A node a shipped library contributed is the library's design, not the adopter's.
    if (isLibraryOwned(files)) continue;

    // Columns whose leading index is already handled by the FK advisory (or by InnoDB on MySQL),
    // so a @sortable/@filterable FK field is not reported twice.
    const fkHandledLeadingCols = new Set<string>();
    for (const fk of table.foreignKeys) {
      if (isMysql) {
        if (fk.columns.length > 0) fkHandledLeadingCols.add(fk.columns[0]!);
        continue;
      }
      if (covered(table, fk.columns)) continue;
      if (fk.columns.length > 0) fkHandledLeadingCols.add(fk.columns[0]!);
      // Name the key in the author's terms: the reference and its FIELDS, not columns.
      // A TPH subtype's reference folds into its base's table and is not on `entity`;
      // it is then reported by column, which is still enough to act on.
      const ref = entity.referenceIdentities().find((r) => {
        const cols = r.fields.map((f) => {
          const field = entity.fields().find((x) => x.name === f);
          return field !== undefined ? resolveColumnName(field, columnNamingStrategy) : f;
        });
        return cols.length === fk.columns.length && cols.every((c, i) => c === fk.columns[i]);
      });
      const fields = ref !== undefined ? ref.fields : fk.columns;
      const label = ref !== undefined ? `${entity.name}.${ref.name}` : `${entity.name} (${fk.name})`;
      // Entity-prefixed: an index name is schema-wide in Postgres, so a bare `by<Field>`
      // suggested the SAME name to every entity sharing the FK field, and applying the advice
      // verbatim failed `meta migrate` with ERR_DUPLICATE_SQL_NAME.
      const indexName = newIndexName(entity, fields.map(pascal).join(""), takenIndexNames, schemaDialect);
      const fieldList = fields.length === 1 ? fields[0]! : `[${fields.join(", ")}]`;
      unindexedFks.push({
        file: files[0] ?? "",
        construct: `${fqn}.${ref?.name ?? fk.name}`,
        label,
        declaration: `{ name: ${indexName}, fields: ${fieldList} }`,
        message:
          `${label}: foreign key (${fields.join(", ")}) → ${fk.refTable} has no index covering it, ` +
          `so joins from ${fk.refTable} and its ON DELETE checks scan ${table.name}. ` +
          `Declare one on ${entity.name}: ${INDEX_LOOKUP}: { name: ${indexName}, fields: ${fieldList} }`,
      });
    }

    const leadingCols = leadingIndexedColumns(table);
    const tableColNames = new Set(table.columns.map((c) => c.name));
    const ownerFieldNames = new Set(entity.fields().map((f) => f.name));
    const seenCols = new Set<string>();
    const candidates: MetaObject[] = [entity, ...(foldedIntoOwner.get(fqn) ?? [])];
    for (const candidate of candidates) {
      const candFqn = candidate.resolutionKey();
      if (candFqn !== fqn && opts.skip?.(candFqn) === true) continue;
      const candFiles = entityFiles(candidate);
      if (candFqn !== fqn && isLibraryOwned(candFiles)) continue;

      const candTextCases = entityTextSortCases(candidate);
      const effectiveTextCases = candTextCases.length > 0 ? candTextCases : entityTextSortCases(entity);

      for (const field of candidate.fields()) {
        const filterable = field.attr(FIELD_ATTR_FILTERABLE) === true;
        const explicitSortable = field.attr(FIELD_ATTR_SORTABLE) === true;
        const sortable = explicitSortable || (filterable && field.attr(FIELD_ATTR_SORTABLE) !== false);
        if (!filterable && !explicitSortable) continue;
        if (field.attr(FIELD_ATTR_DB_INDEXED) === true) continue;
        const col = resolveColumnName(field, columnNamingStrategy);
        if (!tableColNames.has(col) || seenCols.has(col)) continue;
        seenCols.add(col);

        const subtypeOnly = candFqn !== fqn && !ownerFieldNames.has(field.name);
        const label = `${candidate.name}.${field.name}`;
        const textCases = sortable && isTextSortField(field) ? effectiveTextCases : [];
        // When a text field is ONLY @sortable (not @filterable) and every declared @textSortCase
        // needs an expression index on this dialect, advise the expression index(es) instead of a
        // plain fields index that the grid's case-mode sort cannot use.
        const needsOnlyExprSortIndex =
          !filterable &&
          textCases.length > 0 &&
          textCases.every((mode) => textSortCaseIndexExpr(col, mode, opts.dialect) !== undefined);

        let emittedPlain = false;
        if (!needsOnlyExprSortIndex && !leadingCols.has(col) && !fkHandledLeadingCols.has(col)) {
          emittedPlain = true;
          const marks = filterable && explicitSortable ? "@filterable/@sortable" : filterable ? "@filterable" : "@sortable";
          // A field declared only on a subtype that shares its base's table cannot take an
          // index.lookup today: the loader rejects it on the base (missing field) and the schema
          // builder does not emit subtype-owned indexes. Report it without an unapplicable edit.
          const declaration = subtypeOnly
            ? ""
            : `{ name: ${newIndexName(entity, pascal(field.name), takenIndexNames, schemaDialect)}, fields: ${field.name} }`;
          const message = subtypeOnly
            ? `${label} (${marks}): no index starts with ${field.name}, so queries on it scan ${table.name}. ` +
              `A small table does not need an index; no ${INDEX_LOOKUP} can be declared today for a field ` +
              `declared only on a subtype sharing ${entity.name}'s table, so this finding is informational ` +
              `and can be declined.`
            : `${label} (${marks}): no index starts with ${field.name}, so queries on it scan ${table.name}. ` +
              `A small table does not need an index; on a larger one, declare on ${entity.name}: ` +
              `${INDEX_LOOKUP}: ${declaration}`;
          unindexedQueryFields.push({
            file: candFiles[0] ?? files[0] ?? "",
            construct: `${candFqn}.${field.name}`,
            label,
            tableOwnerName: entity.name,
            fieldName: field.name,
            tableName: table.name,
            marks,
            declaration,
            message,
          });
        }

        for (const mode of textCases) {
          const expr = textSortCaseIndexExpr(col, mode, opts.dialect);
          // SQLite/D1 `sensitive` is already covered (or advised) by the plain leading-column index above.
          if (expr === undefined) continue;
          if (coversTextSortCase(table, col, mode, opts.dialect, leadingCols)) continue;
          const suffix = mode === TEXT_SORT_CASE_INSENSITIVE ? `${pascal(field.name)}Lower` : `${pascal(field.name)}Sensitive`;
          const indexName = newIndexName(entity, suffix, takenIndexNames, schemaDialect);
          const declaration = subtypeOnly ? "" : `{ name: ${indexName}, expr: ${JSON.stringify(expr)} }`;
          const marks = `@sortable (@textSortCase: ${mode})`;
          const message = subtypeOnly
            ? `${label} (${marks}): no index matches ${expr}, so ${mode} text sorts scan ${table.name}. ` +
              `A small table does not need an index; no ${INDEX_LOOKUP} can be declared today for a field ` +
              `declared only on a subtype sharing ${entity.name}'s table, so this finding is informational ` +
              `and can be declined.`
            : `${label} (${marks}): no index matches ${expr}, so ${mode} text sorts scan ${table.name}. ` +
              `A small table does not need an index; on a larger one, declare on ${entity.name}: ` +
              `${INDEX_LOOKUP}: ${declaration}`;
          const construct = !emittedPlain && textCases.length === 1
            ? `${candFqn}.${field.name}`
            : `${candFqn}.${field.name}:${mode}`;
          unindexedQueryFields.push({
            file: candFiles[0] ?? files[0] ?? "",
            construct,
            label,
            tableOwnerName: entity.name,
            fieldName: field.name,
            tableName: table.name,
            marks,
            declaration,
            message,
          });
        }
      }
    }
  }

  // Symmetric many-to-many junction tables: reads union both FK sides (`sourceField = :id OR
  // targetField = :id`). A composite PK `(a, b)` covers `a` as its first column, leaving `b`
  // (the reverse side) to scan the junction table unless an index leads with it. Skipped on
  // MySQL because InnoDB indexes every FK automatically.
  if (!isMysql) {
    const seenSymmetric = new Set<string>();
    for (const obj of objectsByFqn.values()) {
      for (const rel of obj.relationships()) {
        if (!rel.symmetric || rel.through === undefined) continue;
        const junction = refTarget(rel, RELATIONSHIP_ATTR_THROUGH);
        if (junction === undefined || !isMetaObject(junction)) continue;
        const junctionFqn = junction.resolutionKey();
        if (opts.skip?.(junctionFqn) === true) continue;
        const junctionFiles = entityFiles(junction);
        if (isLibraryOwned(junctionFiles)) continue;
        const junctionTable = tableByFqn.get(junctionFqn);
        if (junctionTable === undefined) continue;

        let derived: { sourceField: string; targetField: string };
        try {
          derived = deriveM2MFields(rel, obj, root as MetaRoot);
        } catch {
          continue;
        }
        const leadingCols = leadingIndexedColumns(junctionTable);
        for (const fkFieldName of [derived.sourceField, derived.targetField]) {
          const field = junction.fields().find((f) => f.name === fkFieldName);
          const col = field !== undefined ? resolveColumnName(field, columnNamingStrategy) : fkFieldName;
          if (leadingCols.has(col)) continue;
          const dedupeKey = `${junctionFqn}\u0000${fkFieldName}`;
          if (seenSymmetric.has(dedupeKey)) continue;
          seenSymmetric.add(dedupeKey);

          const indexName = newIndexName(junction, pascal(fkFieldName), takenIndexNames, schemaDialect);
          const declaration = `{ name: ${indexName}, fields: ${fkFieldName} }`;
          unindexedSymmetricM2m.push({
            file: junctionFiles[0] ?? "",
            construct: `${junctionFqn}.${fkFieldName}`,
            label: `${junction.name}.${fkFieldName}`,
            declaration,
            message:
              `${junction.name}.${fkFieldName}: symmetric many-to-many (${obj.name}.${rel.name}) has no index ` +
              `whose first column is ${fkFieldName}, so reverse lookups scan ${junctionTable.name}. ` +
              `A small table does not need an index; on a larger one, declare on ${junction.name}: ` +
              `${INDEX_LOOKUP}: ${declaration}`,
          });
        }
      }
    }
  }

  return { unindexedFks, unindexedQueryFields, unindexedSymmetricM2m };
}

/**
 * Every unindexed foreign key as ONE finding. The keys share a cause and a fix, so a model
 * with 25 of them read as 25 separate problems and buried everything else `meta verify`
 * said. The summary still names each key and the exact `index.lookup` to declare for it.
 * `construct` lists every key's `<entity FQN>.<reference>`, comma-separated; `file` is the
 * one file they share, or "" when they span several.
 */
export function summarizeUnindexedFks(
  findings: readonly UnindexedFkFinding[],
): { file: string; construct: string; message: string } | undefined {
  if (findings.length === 0) return undefined;
  const files = new Set(findings.map((f) => f.file));
  return {
    file: files.size === 1 ? findings[0]!.file : "",
    construct: findings.map((f) => f.construct).join(", "),
    message:
      `${findings.length} foreign key(s) have no index covering their columns, so joins from the ` +
      `referenced table and its ON DELETE checks scan the referencing one. To index every one, set ` +
      `"migrate": { "foreignKeyIndexes": true } in .metaobjects/config.json and run 'meta migrate'; ` +
      `to index them one at a time, declare an ${INDEX_LOOKUP} on each: ` +
      findings.map((f) => `${f.label} ${f.declaration}`).join("; "),
  };
}

/**
 * One text line summarizing all unindexed `@sortable`/`@filterable` fields, naming up to `limit`
 * fields (and how many more when truncated) while `--format json` still lists every field
 * individually and declines/baselines judge each field on its own.
 */
export function summarizeUnindexedQueryFieldsText(
  findings: readonly UnindexedQueryFieldFinding[],
  limit = Number.POSITIVE_INFINITY,
): string[] {
  if (findings.length === 0) return [];
  const first = findings[0]!;
  const editable = findings.find((f) => f.declaration.length > 0);
  if (findings.length === 1) {
    return [`${first.message} Run 'meta verify --format json' to list findings as JSON.`];
  }
  const cap = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : findings.length;
  const shown = findings.slice(0, cap).map((f) => f.label);
  const more = findings.length - shown.length;
  const listed = more > 0 ? `${shown.join(", ")}, …and ${more} more` : shown.join(", ");
  if (editable === undefined) {
    return [
      `${findings.length} @sortable/@filterable field(s) declared only on subtype(s) sharing a base table ` +
        `have no index starting with them (${listed}). A small table does not need an index; no ` +
        `${INDEX_LOOKUP} can be declared for subtype-only fields today, so these findings are informational ` +
        `and can be declined. Run 'meta verify --format json' to list all ${findings.length}.`,
    ];
  }
  const informational = findings.some((f) => f.declaration.length === 0)
    ? `No ${INDEX_LOOKUP} can be declared for subtype-only fields today. `
    : "";
  return [
    `${findings.length} @sortable/@filterable field(s) have no index starting with them (${listed}). ` +
      `A small table does not need an index; on a larger one, declare an ${INDEX_LOOKUP} on the entity ` +
      `— for example on ${editable.tableOwnerName}: ${INDEX_LOOKUP}: ${editable.declaration}. ` +
      informational +
      `Run 'meta verify --format json' to list all ${findings.length}.`,
  ];
}
