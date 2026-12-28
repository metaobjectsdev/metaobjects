import {
  DuplicateSqlNameError, FkTargetNotUniqueError, InvalidCheckNameError,
  type CheckNameProblem, type FkTargetViolation, type SqlNameCollision,
} from "./errors.js";
import { negateExpression, renderExpressionSql } from "./check-expression.js";
import { storedEnumValue, stringValueMapOf } from "@metaobjectsdev/metadata";
import { canBeUniqueConstraint, resolveSchemaConventions, type SchemaConventions } from "./schema-conventions.js";
import type {
  ColumnNamingStrategy, MetaData, MetaField, MetaObject, MetaReferenceIdentity, MetaRoot, MetaValidator,
} from "@metaobjectsdev/metadata";
import {
  VALIDATOR_SUBTYPE_NUMERIC, VALIDATOR_SUBTYPE_LENGTH, VALIDATOR_SUBTYPE_REGEX,
  VALIDATOR_SUBTYPE_COMPARISON, VALIDATOR_SUBTYPE_REQUIRED_WHEN,
  VALIDATOR_SUBTYPE_PRESENT_IFF, VALIDATOR_SUBTYPE_AT_LEAST_ONE, VALIDATOR_SUBTYPE_EXACTLY_ONE,
  VALIDATOR_ATTR_PATTERN,
  VALIDATOR_ATTR_LEFT, VALIDATOR_ATTR_OP, VALIDATOR_ATTR_RIGHT,
  VALIDATOR_ATTR_FIELD, VALIDATOR_ATTR_WHEN, VALIDATOR_ATTR_EQUALS, VALIDATOR_ATTR_FIELDS,
  TYPE_OBJECT,
  OBJECT_ATTR_DISCRIMINATOR,
  OBJECT_ATTR_DISCRIMINATOR_VALUE,
  isWritableSource,
  isReadOnlySource,
  SOURCE_ATTR_TABLE,
  SOURCE_ATTR_VIEW,
  isMetaObject,
  refTarget,
  IDENTITY_REFERENCE_ATTR_REFERENCES,
  IDENTITY_ATTR_GENERATION,
  IDENTITY_ATTR_ORDERS,
  IDENTITY_ATTR_WHERE,
  IDENTITY_ATTR_EXPR,
  IDENTITY_ATTR_USING,
  IDENTITY_ATTR_CONSTRAINT_NAME,
  FIELD_ATTR_DEFAULT,
  databaseDefaultExpression,
  isParenthesizedSql,
  FIELD_ATTR_AUTO_SET,
  AUTO_SET_ON_CREATE,
  AUTO_SET_ON_UPDATE,
  FIELD_ATTR_MAX_LENGTH,
  FIELD_ATTR_PRECISION,
  FIELD_ATTR_SCALE,
  FIELD_ATTR_UNIQUE,
  FIELD_SUBTYPE_STRING,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_DECIMAL,
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP,
  FIELD_SUBTYPE_OBJECT,
  FIELD_SUBTYPE_MAP,
  FIELD_SUBTYPE_UUID,
  FIELD_SUBTYPE_URI,
  FIELD_SUBTYPE_INET,
  FIELD_SUBTYPE_DURATION,
  formatPostgresInterval,
  parseDurationLiteral,
  parsePostgresInterval,
  FIELD_SUBTYPE_ENUM,
  FIELD_ATTR_VALUES,
  FIELD_ATTR_INT_VALUE_MAP,
  FIELD_ATTR_OBJECT_REF,
  FIELD_ATTR_STORAGE,
  FIELD_ATTR_DB_COLUMN_TYPE,
  DB_COLUMN_TYPE_UUID,
  DB_COLUMN_TYPE_JSONB,
  parseDbColumnType,
  FIELD_ATTR_LOCAL_TIME,
  FIELD_ATTR_LENIENT,
  STORAGE_FLATTENED,
  DOC_ATTR_DESCRIPTION,
  applyColumnNamingStrategy, physicalNamingOf,
  sharedTableBase,
  sharedTableDifferences,
  tableLookupIndexesOf,
  resolveTableName, resolveColumnName, resolveFlattenedColumnName, resolveTableSchema, resolveIndexName,
  resolveFieldPathColumn,
  resolveEnumMaxLength,
  IDENTITY_ATTR_SEQUENCE_NAME,
  IDENTITY_ATTR_SEQUENCE_START,
  VALIDATOR_ATTR_CONDITION,
  VALIDATOR_ATTR_MAX,
  VALIDATOR_ATTR_CONSTRAINT_NAME,
  VALIDATOR_ATTR_DB_CHECK,
  type ExprNode,
} from "@metaobjectsdev/metadata";
import type { SqlType } from "./sql-type.js";
import type { ColumnDefault,
  Dialect, SchemaSnapshot, TableDescriptor, ColumnDescriptor, IndexDescriptor, FkDescriptor,
  CheckDescriptor, ViewDescriptor,
} from "./types.js";
import { qualifiedDbName } from "./qualified-name.js";
import { SQLITE_ISO_NOW } from "./column-default.js";
import { viewFingerprint } from "./view-fingerprint.js";
import { columnOldNames, relationOldNames, sourceNaming } from "./expected-renames.js";
import { createHash } from "node:crypto";
import { DIALECT_SQLITE, PG_IDENTIFIER_MAX_BYTES, isSqliteFamily, storedIdentifier } from "./types.js";
import {
  resolveReferentialActions,
  findReferentialActionConflict,
  type ReferentialActionConflict,
  validateSetNullNullability,
  readIdentityFields,
  findField,
  isRequired,
} from "./referential-actions.js";

export interface BuildExpectedSchemaOptions {
  /**
   * If set, normalize column SqlTypes for the target dialect so the diff
   * matches what introspection will see. For sqlite (and d1, which is SQLite
   * at the SQL level) this collapses boolean → integer{64} and
   * timestamp/date/time → text, since sqlite has no native boolean/timestamp
   * affinity and Drizzle's `integer(..., {mode:"boolean"})` / `text("ts")`
   * patterns produce INTEGER / TEXT in the actual DB.
   */
  dialect?: Dialect;
  /**
   * Expected views (projection → CREATE VIEW body), computed by the caller via
   * codegen-ts's `buildProjectionViews` and threaded in. migrate-ts does NOT
   * generate view DDL itself (it stays dependency-pure — never importing the
   * code generator); view SQL has a single source, `emitViewDdl` in codegen-ts.
   * Defaults to none.
   *
   * Pass 4 computes each view's fingerprint.
   */
  views?: readonly ExpectedViewInput[];
  /**
   * Receives each foreign key whose two sides declare relationships that disagree on
   * its referential action (see `findReferentialActionConflict`). Called from the very
   * walk that emits the FK, so a report always names a constraint the DDL contains.
   * Advisory: the schema built is the same with or without it.
   */
  onReferentialActionConflict?: (conflict: ReferentialActionConflict) => void;
  /**
   * Names and physical choices for the objects no code addresses (PK and FK constraint
   * names, FK indexes, unique key kind). Absent = `defaultConventions`, what migrate has
   * always emitted. Resolved by the caller (the CLI reads `migrate.conventions` and
   * `metaobjects.config.ts`); this build reads no project setting off the model.
   */
  conventions?: SchemaConventions | undefined;
  /**
   * Leave out a validator CHECK the column already guarantees: a `validator.length` maximum
   * the column's VARCHAR(n) enforces (never on SQLite / D1, which do not enforce a declared
   * length) and a length minimum of 0 or less. A validator with a declared `@constraintName`
   * keeps its CHECK regardless. `migrate.checks.skipRedundant` in `.metaobjects/config.json`;
   * absent = false, every CHECK emitted.
   */
  skipRedundantChecks?: boolean | undefined;
  /**
   * Index every foreign key the conventions left without one: each enforced foreign key whose
   * columns no primary key, index or earlier foreign-key index already leads with gets a plain
   * index named `<table>_<column>[_<column>…]_idx`. `migrate.foreignKeyIndexes` in
   * `.metaobjects/config.json`; absent = false, the schema migrate has always built. Separate
   * from the conventions, so a project can have the indexes without renamed constraints; under
   * the `efcore` preset every foreign key is already indexed and this adds nothing.
   */
  foreignKeyIndexes?: boolean | undefined;
  /**
   * What to do with a foreign key whose target columns are not a unique key of the table it
   * references. `refuse` (absent = `refuse`) throws {@link FkTargetNotUniqueError}; `warn` reports
   * the violations and builds the schema anyway, as SQLite always does, for a database whose
   * unique index on the target is hand-made and not declared in the metadata.
   * `migrate.foreignKeyTargets` in `.metaobjects/config.json`.
   */
  foreignKeyTargets?: "refuse" | "warn" | undefined;
}

/**
 * The project settings an expected-schema build takes, which every path that builds one
 * (migrate, drift, the offline plan, a baseline) passes through unchanged so they agree.
 */
export type SchemaBuildSettings = Pick<BuildExpectedSchemaOptions, "conventions" | "skipRedundantChecks" | "foreignKeyIndexes" | "foreignKeyTargets">;

/**
 * A view as the caller (codegen-ts `buildProjectionViews`) produces it — structurally
 * an `ExpectedView`. It becomes a full `ViewDescriptor` in Pass 4, which is where the
 * fingerprint is computed.
 */
export interface ExpectedViewInput {
  name: string;
  schema?: string;
  sql?: string;
  dependsOn?: readonly string[];
  /** The body is author-written SQL (`@sql`). See `ViewDescriptor.opaque`. */
  opaque?: true;
  /**
   * `resolutionKey()` of the object that declared this view — its PROVENANCE.
   * Recorded in the provenance map and deliberately NEVER copied onto the
   * `ViewDescriptor`: descriptors are serialized into the committed snapshot, and
   * a descriptor that gains a field owes a `SNAPSHOT_FORMAT_VERSION` bump, which
   * hard-fails every older reader. Optional — a caller that supplies no FQN gets a
   * view with no provenance, which `scopeExpectedSchema` keeps (never guesses).
   */
  fqn?: string;
}

/**
 * Qualified physical name (`qualifiedDbName`) → the `resolutionKey()` of the
 * metadata object that declared it. The ONLY sound basis for a per-command scope
 * decision: a SQL name cannot be reversed into an FQN (naming strategies, `@table`
 * overrides and TPH folding are all lossy), and a second metadata walk would have
 * to re-implement Pass 1's skip rules — abstract, TPH subtype, no writable source,
 * `@unmanaged` — and would drift from them.
 */
export type SchemaProvenance = ReadonlyMap<string, string>;

/**
 * Qualified physical column (`<qualifiedDbName(table)>.<column>`) → full model field name
 * (`<owner.resolutionKey()>.<field>` or `<owner.resolutionKey()>.<flattenedField>.<member>`).
 * Recorded beside {@link SchemaProvenance} during Pass 2 so rename diagnostics can resolve a
 * field name back to its exact database column and table without guessing or re-walking the model.
 */
export type ColumnProvenance = ReadonlyMap<string, string>;

export interface ExpectedSchemaWithProvenance {
  snapshot: SchemaSnapshot;
  provenance: SchemaProvenance;
  /** Qualified physical column → full model field name (`pkg::Object.field`). */
  columnProvenance?: ColumnProvenance;
  /**
   * Foreign keys whose target columns are not a unique key of the table they reference.
   * Not thrown here: `scopeExpectedSchema` refuses the ones on governed tables and returns
   * the rest (an imported or out-of-scope holder is not this project's to fix), and
   * {@link buildExpectedSchema} refuses them all. Absent when there are none.
   */
  fkTargetViolations?: FkTargetViolation[];
  /**
   * Set on SQLite (not D1) when there are violations: SQLite checks foreign keys only with
   * `PRAGMA foreign_keys` on, which is off by default, so the `CREATE TABLE` succeeds and only
   * a write with enforcement on fails. The violations are then reported, never refused.
   */
  fkTargetsUnenforced?: true;
  /**
   * Set when the project's `migrate.foreignKeyTargets` is `warn` and there are violations: they are
   * reported, never refused, on any dialect. Always set together with `fkTargetsUnenforced`, so
   * every refusal site that honours that flag honours this one; it only changes what the report says.
   */
  fkTargetsAllowed?: true;
  /**
   * The indexes the schema carries because a table has foreign keys — added by the conventions
   * (`efcore`) or by `foreignKeyIndexes` — keyed by the table's qualified name. A generator that
   * maps the schema (Drizzle) declares these beside the indexes the model names. Absent when none.
   */
  foreignKeyIndexes?: ReadonlyMap<string, readonly IndexDescriptor[]>;
}

/** An object that owns a table: the entity and its resolved table name. */
export interface TableOwner { entity: MetaObject; tableName: string }

/**
 * Pass 1 of the schema build: which objects own a table, and the table every object's rows
 * live in. `entities` are the tables this build emits; `fkTargetOnly` are `@unmanaged` tables
 * (no descriptor, still a table in the database); `byKey` maps every object that has rows —
 * a table owner, a TPH member folded into its base, or an entity that extends a table owner
 * and shares its table — to that table's name.
 */
export function collectTableOwners(root: MetaData): {
  entities: TableOwner[];
  fkTargetOnly: TableOwner[];
  byKey: Map<string, string>;
} {
  // Pass 1: collect entities + their resolved table names.
  // Skip:
  //   - abstract objects (e.g., BaseEntity)
  //   - TPH subtypes (their columns fold into the discriminator base's table)
  //   - any object with no declared/inherited WRITABLE source (#248 — covers
  //     value objects, projections, sourceless entities, and any sourceless
  //     custom subtype uniformly; see the rule comment below)
  const entities: TableOwner[] = [];
  // #208 §7 — entities whose physical name must still resolve for FK TARGETING even
  // though we emit NO TableDescriptor for them: an @unmanaged table (Flyway/hand-
  // migration owns its DDL). An FK from a managed table INTO a Flyway-owned table is
  // legal and needs the target's physical name; only the table's own create/alter/drop
  // is suppressed (migration ORDERING vs the external tool is a documented adopter caveat).
  const fkTargetOnly: TableOwner[] = [];
  // FR-017 TPH: everything beneath a discriminator base — a concrete subtype, or an
  // abstract level in between — has no table of its own, but is still an FK TARGET: its
  // rows are in the base's table. Registered once the bases are known (below); skipping
  // them outright dropped every such FK from the expected schema, and `meta verify --db`
  // diffs against this builder, so the drop was silent.
  const tphMembers: { entity: MetaObject; base: MetaData }[] = [];
  const sharedTables: { entity: MetaObject; base: MetaData }[] = [];
  // ADR-0039: effective children — resolve rather than rely on root being unextended.
  for (const child of root.children()) {
    if (child.type !== TYPE_OBJECT) continue;
    // FR-017 TPH: a subtype shares its discriminator base's single table, so it
    // emits no table of its own. Its own columns are folded into the base below.
    const tphBase = discriminatorBaseOf(child);
    if (tphBase !== undefined && (child.isAbstract || isTphSubtype(child))) {
      tphMembers.push({ entity: child as MetaObject, base: tphBase });
      continue;
    }
    if (child.isAbstract) continue;
    // #248 — persistability derives from source presence, never subtype (loader
    // contract: zero sources ⇒ not persisted — metadata validate-source-roles).
    // Table iff a WRITABLE source is declared or inherited (ADR-0039 resolving).
    // Subsumes the old `subType === "value"` skip (value purity bans sources on
    // the resolving view) and the read-only-only projection skip (view pipeline
    // owns those); closes the fail-open where a sourceless object (custom
    // subtype or plain entity) got a phantom CREATE TABLE + fabricated FK name.
    // isWritableSource, not `instanceof MetaSource`: a second physical copy of
    // @metaobjectsdev/metadata would make the class check false for a real source
    // and silently drop this entity's table from the expected schema.
    const hasWritableSource = child.children().some(isWritableSource);
    if (!hasWritableSource) continue;
    // An entity on the table of the entity it extends emits no second table; like a TPH
    // member it stays an FK target, on the base's table.
    const tableOwner = sharedTableBase(child);
    if (tableOwner !== undefined) {
      sharedTables.push({ entity: child as MetaObject, base: tableOwner });
      continue;
    }
    const tableName = resolveTableName(child);
    // #208 §7 — an @unmanaged writable (table) source: emit no descriptor, but keep the
    // entity in entityToTable so an inbound FK resolves the physical name. OWN-source
    // detection (not resolving) to match collectUnmanagedNames, so the skip here and the
    // act-side drop-suppression there agree exactly — no split-brain where a table is not
    // created yet is still proposed for drop.
    const writableSource = child.ownChildren().find(isWritableSource);
    if (writableSource?.isUnmanaged) {
      fkTargetOnly.push({ entity: child as MetaObject, tableName });
      continue;
    }
    entities.push({ entity: child as MetaObject, tableName });
  }
  // FK targets resolve to the entity the loader bound for `@references` (ADR-0059 R7),
  // keyed by that entity's resolution key, so an FK binds the EXACT entity in the EXACT
  // package and never a same-named entity elsewhere.
  const byKey = new Map<string, string>();
  const tableOwners = [...entities, ...fkTargetOnly];
  const baseTables = new Map(tableOwners.map((e) => [e.entity.resolutionKey(), e.tableName]));
  const subtypeTargets = [...tphMembers, ...sharedTables].flatMap(({ entity, base }) => {
    // A base that emits no table (itself sourceless) gives its subtypes nothing to target.
    const tableName = baseTables.get(base.resolutionKey());
    return tableName === undefined ? [] : [{ entity, tableName }];
  });
  for (const e of [...tableOwners, ...subtypeTargets]) {
    byKey.set(e.entity.resolutionKey(), e.tableName);
  }
  return { entities, fkTargetOnly, byKey };
}

/** One stored field of a table: the column that holds it and the field that declares it. */
export interface StoredField {
  column: string;
  field: MetaField;
  /** The `Object.field` (or `Object.field.member`) path that names it in the model. */
  label: string;
  /** The full package-qualified path (`pkg::Object.field` or `pkg::Object.field.member`). */
  fullLabel: string;
  /** Set for a member of a `@storage: flattened` value object: the field that holds the object. */
  flattenedIn?: MetaField;
  /**
   * Set for a column TPH subtypes add to their base's table: each concrete subtype that stores
   * this field node there, with the discriminator value its rows carry (as stored). Sibling
   * subtypes may declare different nodes on one column; each node is its own entry, in the
   * order first seen, and the first entry for a column is the one the DDL is built from.
   */
  subtypes?: { object: MetaObject; value: string }[];
  /**
   * Set on a subtype entry for a column the base already stores, where the subtype's own node
   * differs from the base's (the subtype redeclares the field). The DDL is built from the base's
   * entry and never from this one; a reader of stored values reads the subtype's rows with it.
   */
  overridesBase?: true;
  /**
   * Set on a base entry whose column some TPH subtypes redeclare (see `overridesBase`): those
   * subtypes' rows hold their own node here, not this one.
   */
  exceptSubtypes?: { object: MetaObject; value: string }[];
}

/** A table that stores an object's rows, whether or not `meta migrate` owns its DDL. */
export interface StoredTable {
  schema?: string;
  table: string;
  /** Resolution key of the object that owns the table. */
  owner: string;
  /** The table's source is `@unmanaged`: `meta migrate` neither creates nor alters it. */
  unmanaged: boolean;
  /** A TPH discriminator base's table: the column that holds each row's discriminator value. */
  discriminatorColumn?: string;
  fields: StoredField[];
}

/**
 * Every table the model stores rows in, with the field behind each column. This is the layout
 * {@link buildExpectedSchema} turns into DDL, minus everything DDL needs and a reader does not:
 * it takes no dialect, builds no index, check or foreign key, refuses nothing, and it includes
 * `@unmanaged` tables. A tool that reads stored values (not one that owns the schema) starts here.
 */
export function storedTablesOf(root: MetaData): StoredTable[] {
  const strategy: ColumnNamingStrategy = physicalNamingOf(root).columns;
  const { entities, fkTargetOnly } = collectTableOwners(root);
  const one = ({ entity, tableName }: TableOwner, unmanaged: boolean): StoredTable => {
    const schema = resolveTableSchema(entity);
    const discriminator = discriminatorFieldOf(entity);
    return {
      ...(schema !== undefined ? { schema } : {}),
      table: tableName,
      owner: entity.resolutionKey(),
      unmanaged,
      ...(discriminator !== undefined ? { discriminatorColumn: resolveColumnName(discriminator, strategy) } : {}),
      fields: storedFieldsOf(entity, root as MetaRoot, strategy),
    };
  };
  return [...entities.map((e) => one(e, false)), ...fkTargetOnly.map((e) => one(e, true))];
}

/**
 * The fields a table stores, in column order: the owner's effective fields (a flattened value
 * object contributes one column per member, and no column of its own), then, for a TPH
 * discriminator base, each concrete subtype's further fields, then the `overridesBase` entries
 * of subtypes that redeclare a base column (never a column of their own). A derived field is
 * never stored. The one definition of "which column holds which field": {@link buildTable} builds its
 * columns from it.
 */
function storedFieldsOf(entity: MetaObject, root: MetaRoot, strategy: ColumnNamingStrategy): StoredField[] {
  const out: StoredField[] = [];
  for (const field of entity.fields()) {
    // #213 — a derived (origin-bearing) field is read-only and lives only on the
    // read (view) side (FR-024 §7 / ADR-0028); it is NOT a physical column on the
    // entity's write table. Excluding it here stops the leak that put a joined
    // passthrough onto the write table (and collided with a hand-written
    // `SELECT o.*, extra` view's alias).
    if (field.isDerived()) continue;
    out.push(...ownerFieldEntries(entity, field, strategy));
  }

  // FR-017 TPH: if this is a discriminator base, fold each concrete subtype's
  // OWN fields into the single table. A column the base already stores gets no
  // new column: a subtype that redeclares it gets an `overridesBase` entry, which
  // buildTable skips. Sibling subtypes that declare different field nodes on one
  // subtype column each get an entry (buildTable builds the column from the first).
  // ADR-0039: effective attr — @discriminator may be inherited (deep TPH base).
  if (entity.attr(OBJECT_ATTR_DISCRIMINATOR) !== undefined) {
    const baseColumns = new Set(out.map((c) => c.column));
    const baseFieldNames = new Set(entity.fields().map((f) => f.name));
    const discriminator = discriminatorFieldOf(entity);
    const intMap = discriminator === undefined ? undefined : intValueMapOf(discriminator);
    const byNode = new Map<MetaField, StoredField>();
    const baseByColumn = new Map(out.map((c) => [c.column, c]));
    const overrides = new Map<MetaField, StoredField>();
    const overrideEntries: StoredField[] = [];
    for (const sub of tphConcreteSubtypes(entity, root)) {
      // ADR-0039: effective attr — a sub-subtype may inherit @discriminatorValue.
      const symbol = String(sub.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE));
      const value = intMap?.[symbol] !== undefined ? String(intMap[symbol]) : symbol;
      // A subtype that redeclares a field the base stores (or names a field onto a base
      // column) puts its OWN node in that base column for its rows. The column and its DDL
      // stay the base's; the entry records which node those rows hold, for a reader.
      for (const field of sub.fields()) {
        if (field.isDerived()) continue;
        for (const e of ownerFieldEntries(sub, field, strategy)) {
          const base = baseByColumn.get(e.column);
          if (base === undefined || base.field === e.field) continue;
          (base.exceptSubtypes ??= []).push({ object: sub, value });
          const seen = overrides.get(e.field);
          if (seen !== undefined && seen.column === e.column) {
            seen.subtypes?.push({ object: sub, value });
            continue;
          }
          const entry: StoredField = { ...e, subtypes: [{ object: sub, value }], overridesBase: true };
          overrides.set(e.field, entry);
          overrideEntries.push(entry);
        }
      }
      // ADR-0039: effective fields — a field declared on an ABSTRACT intermediate level
      // (Party → abstract Organization → Carrier) is a column of this table too, and
      // only the resolving view reaches it. Reading the subtype's own children dropped
      // it, while codegen's `collectTphSubtypeFields` folds it: a Drizzle column with no
      // DDL behind it. Base fields are already emitted above, so they are skipped.
      for (const field of sub.fields()) {
        if (baseFieldNames.has(field.name)) continue;
        // #213 — a TPH subtype's derived field is read-only too; never a column.
        if (field.isDerived()) continue;
        const column = resolveColumnName(field, strategy);
        if (baseColumns.has(column)) continue;
        const stored = byNode.get(field);
        if (stored !== undefined) {
          stored.subtypes?.push({ object: sub, value });
          continue;
        }
        const entry: StoredField = {
          column,
          field,
          label: `${sub.name}.${field.name}`,
          fullLabel: `${sub.resolutionKey()}.${field.name}`,
          subtypes: [{ object: sub, value }],
        };
        byNode.set(field, entry);
        out.push(entry);
      }
    }
    out.push(...overrideEntries);
  }
  return out;
}

/**
 * The stored entries one field of `owner` contributes: one column, or for a `@storage:
 * flattened` value object one column per member and none of its own.
 */
export function ownerFieldEntries(owner: MetaObject, field: MetaField, strategy: ColumnNamingStrategy): StoredField[] {
  const label = `${owner.name}.${field.name}`;
  const fullLabel = `${owner.resolutionKey()}.${field.name}`;
  if (
    field.subType === FIELD_SUBTYPE_OBJECT &&
    // ADR-0039: resolving — @storage may be inherited via extends.
    field.attr(FIELD_ATTR_STORAGE) === STORAGE_FLATTENED
  ) {
    // Flattened storage: expand nested value-object fields as prefixed columns.
    // The parent field.object itself does NOT produce its own column.
    // ADR-0039: resolving — @objectRef may be inherited via extends.
    const targetObject = refTarget(field, FIELD_ATTR_OBJECT_REF);
    if (targetObject === undefined || !isMetaObject(targetObject)) return [];
    return targetObject.fields().map((nested) => ({
      column: resolveFlattenedColumnName(field, nested, strategy),
      field: nested,
      label: `${label}.${nested.name}`,
      fullLabel: `${fullLabel}.${nested.name}`,
      flattenedIn: field,
    }));
  }
  return [{ column: resolveColumnName(field, strategy), field, label, fullLabel }];
}

/**
 * The expected schema as every existing caller wants it. Thin wrapper over
 * {@link buildExpectedSchemaWithProvenance}; byte-identical output.
 */
export function buildExpectedSchema(
  root: MetaData,
  opts?: BuildExpectedSchemaOptions,
): SchemaSnapshot {
  const built = buildExpectedSchemaWithProvenance(root, opts);
  // No scope here: every FK whose target is not a unique key is refused.
  if (built.fkTargetViolations !== undefined && built.fkTargetsUnenforced === undefined) {
    throw new FkTargetNotUniqueError(built.fkTargetViolations);
  }
  return built.snapshot;
}

/**
 * The expected schema PLUS the declaring FQN of every table and view in it.
 *
 * Provenance is threaded out of the passes that already hold the declaring node —
 * Pass 2 has each table's entity, Pass 4 each view's input — so there is exactly
 * one walk and one set of skip rules. Callers that filter by scope
 * (`scopeExpectedSchema`) consume it; callers that don't use the wrapper above.
 */
export function buildExpectedSchemaWithProvenance(
  root: MetaData,
  opts?: BuildExpectedSchemaOptions,
): ExpectedSchemaWithProvenance {
  // D1 is SQLite at the SQL level; normalize it so downstream dialect checks
  // don't need to handle "d1" separately.
  const dialect = opts?.dialect === "d1" ? "sqlite" : opts?.dialect;
  // ADR-0058: the project's one column rule, carried by the loaded root — the value codegen
  // and every runtime read, so the schema and the code that addresses it cannot disagree.
  const strategy: ColumnNamingStrategy = physicalNamingOf(root).columns;

  const { entities, byKey } = collectTableOwners(root);
  const resolveTargetTable = (target: MetaObject): string | undefined => byKey.get(target.resolutionKey());

  // Provenance: qualified physical name → declaring object's FQN. Recorded as the
  // descriptors are built, never re-derived from a SQL name (lossy) and never by a
  // second walk (it would have to duplicate Pass 1's skip rules and would drift from
  // them — a TPH subtype, for one, shares its base's table and declares none of its own).
  const provenance = new Map<string, string>();
  const columnProvenance = new Map<string, string>();

  // Pass 2: build full descriptors with FK resolution.
  // The caller's conventions (checked for every member), else migrate's default.
  const conventions = resolveSchemaConventions(opts?.conventions);
  const skipRedundantChecks = opts?.skipRedundantChecks === true;
  const fkCtx: ForeignKeyBuildContext = { conventions, dialect, origins: new Map(), nameCollisions: [] };
  // Name the DECLARATION each built index came from, keyed by descriptor identity so two
  // colliding declarations on the same table (e.g. sibling TPH subtypes) both keep their own
  // owner label rather than overwriting one map slot.
  const indexOwnerLabels = new Map<IndexDescriptor, string>();
  // Schema is resolved here (not stored in Pass 1) to avoid exactOptionalPropertyTypes
  // issues with `string | undefined` vs `schema?: string`.
  const tables: TableDescriptor[] = entities.map(({ entity, tableName }) => {
    const columnOrigins = new Map<string, string>();
    const t = buildTable(
      entity, tableName, resolveTargetTable, root as MetaRoot, strategy, dialect, fkCtx,
      indexOwnerLabels, skipRedundantChecks, opts?.onReferentialActionConflict, columnOrigins,
    );
    const schema = resolveTableSchema(entity);
    if (schema !== undefined) t.schema = schema;
    const qualified = qualifiedDbName(t);
    provenance.set(qualified, entity.resolutionKey());
    t.origin = entity.resolutionKey();
    const oldNames = relationOldNames(entity, sourceNaming(entity, isWritableSource), SOURCE_ATTR_TABLE);
    if (oldNames !== undefined) t.oldNames = oldNames;
    for (const [colName, fullField] of columnOrigins) {
      columnProvenance.set(`${qualified}.${colName}`, fullField);
    }
    return t;
  });

  // Checked against the BUILT tables, before the conventions add FK indexes: a partial
  // unique index (including one declared on a TPH subtype) is not a key a database FK can reference.
  const fkTargetViolations = collectFkTargetViolations(tables, fkCtx.origins, provenance);
  const foreignKeyIndexes = applySchemaConventions(tables, conventions, dialect, opts?.foreignKeyIndexes === true);
  checkDeclaredCheckNames(tables, dialect);

  // Pass 3: dialect-specific SqlType normalization.
  if (dialect === "sqlite") {
    for (const table of tables) {
      for (const col of table.columns) {
        const kindBefore = col.sqlType.kind;
        col.sqlType = normalizeForSqlite(col.sqlType);
        // SQLite reads an expression default back without its outer parentheses.
        if (col.default?.kind === "expr") {
          let bare = col.default.value.trim();
          while (isParenthesizedSql(bare)) bare = bare.slice(1, -1).trim();
          if (bare !== col.default.value) col.default = databaseDefault(bare);
        }
        // The default VALUE must be normalized alongside the TYPE, or the three layers
        // disagree. A boolean column becomes an integer column here, so its canonical
        // "true"/"false" literal must become "1"/"0" too:
        //   - leave it as "false" → the emitter sees an integer column with a
        //     non-numeric literal and quotes it (`DEFAULT 'false'`), which SQLite
        //     stores as TEXT in a numeric-affinity column, so `WHERE col = 0` silently
        //     matches nothing;
        //   - emit `0` while the expected side still says "false" → introspection reads
        //     back "0", `columnDefaultsEqual` is a strict string compare, and the diff
        //     reports `change-column-default` forever — which on SQLite means a
        //     destructive recreate-and-copy of the whole table on EVERY migrate.
        // Normalizing here keeps expected == emitted == introspected.
        if (kindBefore === "boolean" && col.default?.kind === "literal") {
          const normalized = normalizeBooleanLiteralForSqlite(col.default.value);
          if (normalized !== undefined) col.default = { kind: "literal", value: normalized };
        }
        // A duration's default from @default is built in the Postgres interval spelling; the SQLite
        // column holds the microsecond integer, which is what the runtime writes there. A @dbDefault
        // may already be an integer ("60000000", "(60000000)", "0") or arbitrary SQL text ("'1 hour'");
        // keep integers as written and convert only text that parses as a Postgres interval, never
        // throwing on a @dbDefault spelling.
        if (kindBefore === "interval" && col.default?.kind === "literal" && !/^[-+]?\d+$/.test(col.default.value)) {
          try {
            col.default = { kind: "literal", value: String(parsePostgresInterval(col.default.value)) };
          } catch {
            // Not a fixed-length Postgres interval: keep as written rather than failing schema build.
          }
        }
        // `now()` is Postgres-only; SQLite has no such function, so a
        // `DEFAULT now()` (the @autoSet insert-time default, and any authored
        // @dbDefault "now()") makes the emitted CREATE TABLE un-appliable
        // (`near "(": syntax error`). Normalize to the SQL-standard
        // CURRENT_TIMESTAMP *here* — not at emit time — so all three layers
        // agree: emit renders `DEFAULT CURRENT_TIMESTAMP`, sqlite stores that
        // token verbatim, and introspection reads back the identical expr,
        // keeping the re-diff empty (an emit-only mapping would report
        // change-column-default forever → recreate-and-copy on every run).
        //
        // A TIMESTAMP column takes the ISO form instead (SQLITE_ISO_NOW), so a
        // database-defaulted row is spelled like the `…T…Z` value generated code
        // writes. An authored CURRENT_TIMESTAMP on a timestamp column means the same
        // thing and gets the same spelling. Existing CURRENT_TIMESTAMP columns do not
        // churn: columnDefaultsEqual treats the two as equal.
        if (col.default?.kind === "expr") {
          const value = col.default.value.trim();
          const isNow = /^now\(\)$/i.test(value);
          if (kindBefore === "timestamp" && (isNow || /^current_timestamp$/i.test(value))) {
            col.default = { kind: "expr", value: SQLITE_ISO_NOW };
          } else if (isNow) {
            col.default = { kind: "expr", value: "CURRENT_TIMESTAMP" };
          }
        }
      }
      // `@using` names a Postgres index access method (gin/gist/hash/…).
      // SQLite has exactly ONE access method (b-tree) and no USING clause, so
      // the attr is physically meaningless there: the emitter cannot render it
      // and introspection can never read it back. Strip it from the expected
      // snapshot — the closest physical realization is a plain index — so the
      // diff converges instead of proposing drop/add on every run.
      for (const index of table.indexes) {
        delete index.using;
      }
    }
  }

  // Dialect validation: SQLite has no schema concept; reject any non-default @schema.
  if (dialect === "sqlite") {
    for (const table of tables) {
      if (table.schema !== undefined) {
        throw new Error(
          `sqlite does not support DB schemas; entity-table "${table.name}" declares @schema "${table.schema}"`,
        );
      }
    }
  }

  // Pass 4: views from read-only projections — supplied by the caller (computed
  // via codegen-ts's buildProjectionViews, the single view-SQL source). migrate-ts
  // never generates view DDL itself, keeping it free of a codegen-ts dependency.
  //
  // The FINGERPRINT is derived here rather than by the caller: a hash of the generated
  // body. It is the only sound way to compare a view against Postgres, which deparses
  // view SQL and so can never hand back the text we wrote (see view-fingerprint.ts).
  // Computed here so the producer and the parser of the marker live in one package.
  const views: ViewDescriptor[] = (opts?.views ?? []).map((v) => {
    const descriptor: ViewDescriptor = {
      name: v.name,
      ...(v.schema !== undefined ? { schema: v.schema } : {}),
      ...(v.sql !== undefined ? { sql: v.sql, fingerprint: viewFingerprint(v.sql) } : {}),
      ...(v.dependsOn !== undefined ? { dependsOn: v.dependsOn } : {}),
      ...(v.opaque === true ? { opaque: true as const } : {}),
    };
    // The declaring FQN goes to the provenance map ONLY — never onto the descriptor,
    // which is what the committed snapshot serializes (see ExpectedViewInput.fqn).
    if (v.fqn !== undefined) {
      provenance.set(qualifiedDbName(descriptor), v.fqn);
      const declaring = root.children().find((c): c is MetaObject => isMetaObject(c) && c.resolutionKey() === v.fqn);
      const oldNames = declaring === undefined ? undefined
        : relationOldNames(declaring, sourceNaming(declaring, isReadOnlySource), SOURCE_ATTR_VIEW);
      if (oldNames !== undefined) descriptor.oldNames = oldNames;
    }
    return descriptor;
  });

  // Collision guard: two DISTINCT metadata objects that resolve to the same generated
  // database name (schema-qualified) produce un-appliable DDL — the DB rejects the second
  // CREATE, or a diff silently conflates the two. Catch it at build time with both owners
  // named, rather than shipping a broken migration. Covers table/table, view/view, and
  // table/view collisions across packages.
  const sqlNameOwners = new Map<string, string[]>();
  const addOwner = (schema: string | undefined, name: string, label: string): void => {
    const key = `${schema ?? ""}.${name}`;
    const list = sqlNameOwners.get(key);
    if (list) list.push(label);
    else sqlNameOwners.set(key, [label]);
  };
  const storageDifferences = new Map<string, string[]>();
  for (const { entity, tableName } of entities) {
    addOwner(resolveTableSchema(entity), tableName, `table ${entity.resolutionKey()}`);
    storageDifferences.set(`table ${entity.resolutionKey()}`, sharedTableDifferences(entity));
  }
  for (const v of views) addOwner(v.schema, v.name, `view "${v.name}"`);
  // Indexes share this namespace. On Postgres an index is a `pg_class` relation like a
  // table or a view, so it collides with those too; on SQLite an index name is
  // database-global. An `identity.secondary` carries its own name with no table
  // qualifier, so an identity declared on an ABSTRACT base collides once per concrete
  // entity that extends it — invisible in the metadata, because each entity reads
  // correctly on its own. Refused here rather than emitted, since the failure would
  // otherwise land at apply time on a migration this tool wrote.
  const indexOwners = new Set<string>();
  for (const t of tables) {
    for (const idx of t.indexes) {
      const label =
        indexOwnerLabels.get(idx) ?? `index "${idx.name}" on table "${t.name}"`;
      indexOwners.add(label);
      addOwner(t.schema, idx.name, label);
    }
  }
  // A declared sequence name is a relation too (Postgres `pg_class`, per schema): two tables
  // declaring one, or one naming a table, view or index, would fail at apply time — an
  // identity.primary @sequenceName on an abstract base is inherited by every entity extending it.
  for (const t of tables) {
    for (const col of t.columns) {
      if (col.sequence?.name !== undefined) {
        addOwner(t.schema, col.sequence.name, `identity.primary @sequenceName "${col.sequence.name}" on table "${t.name}"`);
      }
    }
  }
  const collisions: SqlNameCollision[] = [
    ...fkCtx.nameCollisions,
    ...[...sqlNameOwners.entries()]
      .filter(([, owners]) => owners.length > 1)
      .map(([key, owners]) => ({
        name: key.slice(key.indexOf(".") + 1),
        owners,
        involvesIndex: owners.some((o) => indexOwners.has(o)),
        storageDifferences: owners.flatMap((o) => storageDifferences.get(o) ?? []),
      })),
  ];
  if (collisions.length > 0) throw new DuplicateSqlNameError(collisions);

  return {
    snapshot: { tables, views },
    provenance,
    columnProvenance,
    ...(foreignKeyIndexes.size > 0 ? { foreignKeyIndexes } : {}),
    ...(fkTargetViolations.length > 0 ? { fkTargetViolations } : {}),
    // D1 always enforces foreign keys; plain SQLite only with the pragma on.
    ...(fkTargetViolations.length > 0 && opts?.dialect === DIALECT_SQLITE ? { fkTargetsUnenforced: true as const } : {}),
    ...(fkTargetViolations.length > 0 && opts?.foreignKeyTargets === "warn"
      ? { fkTargetsUnenforced: true as const, fkTargetsAllowed: true as const }
      : {}),
  };
}

/**
 * Normalize a canonical SqlType for what sqlite introspection will actually see.
 * sqlite stores all integers (including booleans) as INTEGER, and uses TEXT for
 * date/time/timestamp affinities by default.
 */
/**
 * SQLite has no boolean literal: the canonical "true"/"false" become 1/0 so the value
 * matches the integer column the type is normalized to. Returns undefined for anything
 * unrecognized (the loader validates coercibility long before here) so we never silently
 * rewrite a value we don't understand.
 */
function normalizeBooleanLiteralForSqlite(value: string): string | undefined {
  switch (value.trim().toLowerCase()) {
    case "true":
    case "1":
      return "1";
    case "false":
    case "0":
      return "0";
    default:
      return undefined;
  }
}

function normalizeForSqlite(sqlType: SqlType): SqlType {
  switch (sqlType.kind) {
    case "boolean":
      return { kind: "integer", bits: 64 };
    case "timestamp":
    case "date":
    case "time":
      return { kind: "text" };
    case "interval":
      // A duration is the 64-bit microsecond count: an integer orders and compares as the span.
      return { kind: "integer", bits: 64 };
    case "integer":
      // SQLite stores every INTEGER as a 64-bit value and Drizzle's int() emits
      // plain "INTEGER" regardless of source bit-width. Collapse 32 → 64 so the
      // expected snapshot matches what introspection sees.
      return { kind: "integer", bits: 64 };
    case "real4":
      // SQLite has a single float storage class ("REAL"); it cannot distinguish
      // single-precision (real4 / field.float) from double-precision (real /
      // field.double). Collapse real4 → real so the expected snapshot matches
      // what the SQLite introspector produces, preventing a phantom
      // change-column-type diff on every field.float column.
      return { kind: "real" };
    case "uuid":
      // SQLite has no native uuid type; uuid values are stored as TEXT (the
      // conformance corpus is Postgres-only, but TS supports a sqlite dialect).
      // Collapse uuid → text so the expected snapshot matches what the SQLite
      // introspector produces, preventing a phantom change-column-type diff.
      return { kind: "text" };
    case "array":
      // SQLite has no array type; the sqlite emit stores arrays as TEXT (JSON),
      // so the expected snapshot collapses array → text to match introspection.
      return { kind: "text" };
    default:
      return sqlType;
  }
}

// ---------------------------------------------------------------------------
// FR-017 TPH (table-per-hierarchy) — single-table schema emission.
// ---------------------------------------------------------------------------

/** The @discriminator-bearing ancestor of `entity`, or undefined for non-TPH. */
export function discriminatorBaseOf(entity: MetaData): MetaData | undefined {
  let a = entity.superResolved;
  while (a !== undefined) {
    // ADR-0039 category 3: super-resolution walk — read each ancestor's OWN
    // @discriminator as we ascend (this manual walk IS the resolution).
    if (a.ownAttr(OBJECT_ATTR_DISCRIMINATOR) !== undefined) return a;
    a = a.superResolved;
  }
  return undefined;
}

/** True if `entity` is a TPH SUBTYPE (declares @discriminatorValue + has a
 *  discriminator-bearing ancestor). Such an entity emits no table of its own. */
function isTphSubtype(entity: MetaData): boolean {
  return (
    // ADR-0039: effective attr — @discriminatorValue may be inherited (sub-subtype).
    entity.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE) !== undefined &&
    discriminatorBaseOf(entity) !== undefined
  );
}

/** The field a TPH discriminator base names in `@discriminator`, or undefined. */
function discriminatorFieldOf(entity: MetaObject): MetaField | undefined {
  // ADR-0039: effective attr — @discriminator may be inherited (deep TPH base).
  const name = entity.attr(OBJECT_ATTR_DISCRIMINATOR);
  return typeof name === "string" ? entity.fields().find((f) => f.name === name) : undefined;
}

/** Concrete TPH subtypes whose discriminator base is `base` (root-level scan). */
function tphConcreteSubtypes(base: MetaObject, root: MetaData): MetaObject[] {
  // ADR-0039: effective attr — @discriminator may be inherited.
  if (base.attr(OBJECT_ATTR_DISCRIMINATOR) === undefined) return [];
  // ADR-0039: effective children — resolve rather than rely on root being unextended.
  return root.children().filter(
    (c): c is MetaObject =>
      c.type === TYPE_OBJECT &&
      !c.isAbstract &&
      // ADR-0039: effective attr — @discriminatorValue may be inherited (sub-subtype).
      c.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE) !== undefined &&
      discriminatorBaseOf(c) === base,
  );
}

function buildTable(
  entity: MetaObject,
  tableName: string,
  resolveTargetTable: (target: MetaObject) => string | undefined,
  root: MetaRoot,
  strategy: ColumnNamingStrategy,
  dialect: Dialect | undefined,
  fkCtx: ForeignKeyBuildContext,
  indexOwnerLabels: Map<IndexDescriptor, string>,
  skipRedundantChecks: boolean,
  onConflict?: (conflict: ReferentialActionConflict) => void,
  columnOrigins?: Map<string, string>,
): TableDescriptor {
  // Use effective accessors so inherited fields/identities (from `extends:` /
  // abstract bases like BaseEntity) are included.
  const pkIdentity = entity.primaryIdentity();

  const pkJsNames = pkIdentity ? readIdentityFields(pkIdentity) : [];
  const pkGeneration = pkIdentity
    // ADR-0039: effective attr — @generation may be inherited via the identity's extends.
    ? (pkIdentity.attr(IDENTITY_ATTR_GENERATION) as string | undefined)
    : undefined;

  const primaryKey = pkJsNames.map((jsName) => {
    const field = findField(entity, jsName);
    return field ? resolveColumnName(field, strategy) : applyColumnNamingStrategy(jsName, strategy);
  });

  const recordOrigin = (col: ColumnDescriptor, stored: StoredField): void => {
    columnOrigins?.set(col.name, stored.fullLabel);
    col.origin = stored.fullLabel;
    const oldNames = columnOldNames(entity, stored, strategy);
    if (oldNames !== undefined) col.oldNames = oldNames;
  };
  const columns: ColumnDescriptor[] = [];
  for (const stored of storedFieldsOf(entity, root, strategy)) {
    const { field } = stored;
    // A subtype's redeclaration of a base column: the base's entry builds the column.
    if (stored.overridesBase) continue;
    if (stored.subtypes !== undefined) {
      // A sibling subtype's node on a column already built: the first node defines it.
      if (columns.some((c) => c.name === stored.column)) continue;
      const col = buildColumn(field, false, undefined, strategy);
      // Subtype-only columns are always nullable in TPH: a row of any OTHER
      // subtype stores NULL here. A DB DEFAULT defeats exactly that — a sibling
      // subtype's INSERT omits the column and silently takes the default instead
      // of NULL — so the default is dropped for the same reason the NOT NULL is.
      // This mirrors codegen's `forceNullable` (drizzle-schema.ts), which already
      // suppresses both; without it migrate puts a DEFAULT in the database that
      // the app's Drizzle schema does not know about, and `verify --db` cannot
      // see the disagreement because it shares this expected schema.
      col.nullable = true;
      // `delete`, not `= undefined`: the descriptor's `default` is an OPTIONAL
      // property and this package compiles with exactOptionalPropertyTypes, under
      // which assigning undefined is a type error (TS2412). `bun test` transpiles
      // per-file without typechecking, so that mistake passes the whole suite.
      delete col.default;
      columns.push(col);
      recordOrigin(col, stored);
    } else if (stored.flattenedIn !== undefined) {
      const col = { ...buildColumn(field, /* isPk */ false, /* pkGeneration */ undefined, strategy), name: stored.column };
      columns.push(col);
      recordOrigin(col, stored);
    } else {
      const isPk = pkJsNames.includes(field.name);
      const col = buildColumn(field, isPk, isPk ? pkGeneration : undefined, strategy);
      if (isPk && pkGeneration === "increment" && pkIdentity !== undefined) applyDeclaredSequence(col, pkIdentity);
      columns.push(col);
      recordOrigin(col, stored);
    }
  }

  const descriptor: TableDescriptor = {
    name: tableName,
    columns,
    indexes: buildSecondaryIndexes(entity, tableName, root, strategy, dialect, indexOwnerLabels),
    foreignKeys: buildForeignKeys(entity, tableName, resolveTargetTable, root, strategy, fkCtx, onConflict),
    checks: buildChecks(entity, tableName, strategy, dialect, skipRedundantChecks, root),
    primaryKey,
  };
  const entityDesc = readDescription(entity);
  if (entityDesc !== undefined) descriptor.description = entityDesc;
  return descriptor;
}

/**
 * Read effective `description` attr from a node. Returns the string if present
 * and non-empty, undefined otherwise. Uses `.attr` (effective, not own) so a
 * node that extends an abstract base picks up the base's description — required
 * for both entity- and field-level COMMENT ON parity with the entity-attr contract.
 */
function readDescription(node: { attr: (n: string) => unknown }): string | undefined {
  const v = node.attr(DOC_ATTR_DESCRIPTION);
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function buildSecondaryIndexes(
  entity: MetaObject,
  tableName: string,
  root: MetaRoot,
  strategy: ColumnNamingStrategy,
  dialect: Dialect | undefined,
  indexOwnerLabels: Map<IndexDescriptor, string>,
): IndexDescriptor[] {
  const indexes: IndexDescriptor[] = [];

  // (a) Implicit unique indexes from @unique fields. Drizzle auto-creates these
  // on the DB side using the convention `<table>_<column>_unique` whenever a
  // column has `.unique()`. We mirror them in the expected schema so the diff
  // doesn't see them as drop-only on the actual side.
  for (const field of entity.fields()) {
    // ADR-0039: resolving — @unique may be inherited via extends.
    if (field.attr(FIELD_ATTR_UNIQUE) !== true) continue;
    const colName = resolveColumnName(field, strategy);
    indexes.push({
      name: storedIdentifier(`${tableName}_${colName}_unique`, dialect),
      columns: [colName],
      unique: true,
    });
  }

  // (b) Explicit secondary identities — always unique (uniqueness is in the type).
  // The index carries the identity's own name, with no table prefix. This side is the
  // AUTHORITY: these names are already in live databases, so changing them would emit
  // DROP/CREATE INDEX churn against production. codegen was the side that disagreed —
  // it composed `idx_<table>_<col>...` — and this comment previously asserted that it
  // did not, which is how the divergence went unnoticed in both files at once. The two
  // are now compared by `codegen-ts`'s `secondary-index-name-parity.test.ts` rather than
  // by a claim in a comment.
  for (const identity of entity.secondaryIdentities()) {
    // ADR-0039: effective attrs — a secondary identity's attrs may be inherited via extends.
    const exprRaw = identity.attr(IDENTITY_ATTR_EXPR);
    const expr = typeof exprRaw === "string" && exprRaw.trim().length > 0 ? exprRaw.trim() : undefined;
    const fieldNames = readIdentityFields(identity);
    // An expression index keys off @expr (not @fields); a plain index needs @fields.
    if (fieldNames.length === 0 && expr === undefined) continue;
    const cols = fieldNames.map((jsName) => {
      const field = findField(entity, jsName);
      return field ? resolveColumnName(field, strategy) : applyColumnNamingStrategy(jsName, strategy);
    });
    const resolvedName = resolveIndexName(identity);
    const index: IndexDescriptor = {
      // resolveIndexName, not `identity.name`: codegen's Drizzle emitter and this
      // function used to spell the same answer independently, which is how
      // `fdb4118f1` happened. One door, so the strip and the empty-name refusal
      // cannot apply to one caller and not the other.
      name: storedIdentifier(resolvedName, dialect),
      columns: expr ? [] : cols,
      unique: true,
    };
    if (expr) index.expr = expr;
    const usingRaw = identity.attr(IDENTITY_ATTR_USING);
    if (typeof usingRaw === "string" && usingRaw.trim().length > 0 && usingRaw.trim() !== "btree") {
      index.using = usingRaw.trim();
    }
    // @orders — per-field sort direction (positional to @fields). Only attach when
    // at least one field is descending (an all-ascending array is the default and
    // must serialize identically to "no orders" for diff stability).
    const ordersRaw = identity.attr(IDENTITY_ATTR_ORDERS);
    if (Array.isArray(ordersRaw)) {
      const orders = cols.map((_, i) => (ordersRaw[i] === "desc" ? "desc" : "asc")) as (
        "asc" | "desc"
      )[];
      if (orders.some((o) => o === "desc")) index.orders = orders;
    }
    // @where — partial-index predicate.
    const whereRaw = identity.attr(IDENTITY_ATTR_WHERE);
    if (typeof whereRaw === "string" && whereRaw.trim().length > 0) {
      index.where = whereRaw.trim();
    }
    indexOwnerLabels.set(
      index,
      `${identity.type}.${identity.subType} "${resolvedName}" on ${entity.resolutionKey()} (table "${tableName}")`,
    );
    indexes.push(index);
  }

  // FR-017 TPH: unique keys (`@unique` and `identity.secondary`) declared on a subtype
  // (direct, abstract intermediate, or deep) are emitted as discriminator-filtered
  // (partial) unique indexes over the declaring subtype and its concrete descendants.
  for (const sub of subtypeUniqueIndexesOf(entity, tableName, root, strategy, dialect)) {
    indexOwnerLabels.set(sub.index, sub.ownerLabel);
    indexes.push(sub.index);
  }

  // (c) index.lookup — always non-unique. Physical attrs @orders/@using/@where/@expr share
  // the same constant names as identity.secondary (both registered by the db provider).
  // FR-017 TPH: `tableLookupIndexesOf` folds every concrete subtype's lookup indexes (at any
  // depth) onto the base table, emitting inherited nodes once and keeping colliding declarations
  // separate so the collision guard names both owners.
  for (const { lookup, declarer, holder } of tableLookupIndexesOf(entity, root)) {
    const exprRaw = lookup.attr(IDENTITY_ATTR_EXPR);
    const expr = typeof exprRaw === "string" && exprRaw.trim().length > 0 ? exprRaw.trim() : undefined;
    const fieldNames = lookup.fields(); // ADR-0039: resolving via MetaIndex.fields()
    // An expression index keys off @expr (not @fields); a plain index needs @fields.
    if (fieldNames.length === 0 && expr === undefined) continue;
    // Resolve base columns via `entity` (which owns base column DDL) and subtype-only
    // columns via the concrete subtype holder so subtype `@column` overrides are respected.
    const cols = fieldNames.map((jsName) => {
      const field = findField(entity, jsName) ?? findField(holder, jsName);
      return field ? resolveColumnName(field, strategy) : applyColumnNamingStrategy(jsName, strategy);
    });
    const resolvedName = resolveIndexName(lookup);
    const index: IndexDescriptor = {
      // See the identity.secondary site above — one resolver for both.
      name: storedIdentifier(resolvedName, dialect),
      columns: expr ? [] : cols,
      unique: false,
    };
    if (expr) index.expr = expr;
    const usingRaw = lookup.attr(IDENTITY_ATTR_USING);
    if (typeof usingRaw === "string" && usingRaw.trim().length > 0 && usingRaw.trim() !== "btree") {
      index.using = usingRaw.trim();
    }
    const ordersRaw = lookup.attr(IDENTITY_ATTR_ORDERS);
    if (Array.isArray(ordersRaw)) {
      const orders = cols.map((_, i) => (ordersRaw[i] === "desc" ? "desc" : "asc")) as (
        "asc" | "desc"
      )[];
      if (orders.some((o) => o === "desc")) index.orders = orders;
    }
    const whereRaw = lookup.attr(IDENTITY_ATTR_WHERE);
    if (typeof whereRaw === "string" && whereRaw.trim().length > 0) {
      index.where = whereRaw.trim();
    }
    indexOwnerLabels.set(
      index,
      `${lookup.type}.${lookup.subType} "${resolvedName}" on ${declarer.resolutionKey()} (table "${tableName}")`,
    );
    indexes.push(index);
  }

  return indexes;
}

/**
 * One TPH subtype-scoped unique key (`@unique` field or `identity.secondary` declared on a
 * subtype or abstract intermediate level), with the exact {@link IndexDescriptor} `meta migrate`
 * builds and its declaring metadata provenance. Shared by `migrate-ts` and `codegen-ts` so the
 * migrated database and the generated Drizzle table agree on index name, column list/order,
 * expression, access method, sort orders, and discriminator filter from one implementation.
 */
export interface SubtypeUniqueIndex {
  readonly index: IndexDescriptor;
  /** The metadata node that declared the rule (`MetaField` for `@unique`, `MetaData` for `identity.secondary`). */
  readonly source: MetaData;
  /** `"field"` for a subtype `@unique` field, `"identity"` for a subtype `identity.secondary`. */
  readonly kind: "field" | "identity";
  /** The entity that declared the rule (a concrete subtype or an abstract intermediate level). */
  readonly declarer: MetaObject;
  /** The first concrete subtype through which the rule reached the base table. */
  readonly holder: MetaObject;
  /** The base table's resolved physical name. */
  readonly tableName: string;
  /** Human-readable declaration label for collision checks and refusal messages. */
  readonly ownerLabel: string;
}

/**
 * Derive every discriminator-filtered unique index belonging to a TPH base table's subtypes
 * (`@unique` fields and `identity.secondary` declarations on direct subtypes, abstract
 * intermediate levels, or deeper descendants). Returns `[]` for non-TPH entities and for TPH
 * hierarchies with no subtype-declared unique keys; keys inherited from `entity` stay unfiltered
 * and are not included here.
 */
export function subtypeUniqueIndexesOf(
  entity: MetaObject,
  tableName: string,
  root: MetaRoot,
  strategy: ColumnNamingStrategy,
  dialect?: Dialect,
): SubtypeUniqueIndex[] {
  const normalizedDialect = dialect === "d1" ? "sqlite" : dialect;
  if (entity.attr(OBJECT_ATTR_DISCRIMINATOR) === undefined) return [];
  const discField = discriminatorFieldOf(entity);
  const concreteSubtypes = tphConcreteSubtypes(entity, root);
  if (discField === undefined || concreteSubtypes.length === 0) return [];

  const out: SubtypeUniqueIndex[] = [];
  const discCol = resolveColumnName(discField, strategy);
  const qDiscCol = quoteCheckCol(discCol);

  // (a-sub) Subtype `@unique` fields — grouped by field node across concrete descendants.
  const baseUniqueFieldNames = new Set(
    entity.fields().filter((f) => f.attr(FIELD_ATTR_UNIQUE) === true).map((f) => f.name),
  );
  const uniqueFieldsReached = new Map<
    MetaField,
    { holder: MetaObject; declarer: MetaObject; values: Set<string> }
  >();
  for (const sub of concreteSubtypes) {
    const discLit = renderDiscriminatorLiteral(
      sub.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE),
      discField,
      normalizedDialect,
    );
    for (const field of sub.fields()) {
      if (field.isDerived()) continue;
      if (field.attr(FIELD_ATTR_UNIQUE) !== true) continue;
      if (baseUniqueFieldNames.has(field.name)) continue;
      const entry = uniqueFieldsReached.get(field);
      if (entry === undefined) {
        const declarer =
          field.parent !== undefined && isMetaObject(field.parent) ? field.parent : sub;
        uniqueFieldsReached.set(field, { holder: sub, declarer, values: new Set([discLit]) });
      } else {
        entry.values.add(discLit);
      }
    }
  }
  for (const [field, { holder, declarer, values: valueSet }] of uniqueFieldsReached) {
    const baseField = findField(entity, field.name);
    const colName = resolveColumnName(baseField ?? field, strategy);
    const values = [...valueSet].sort();
    const where = formatDiscriminatorFilter(qDiscCol, values);
    const indexName = storedIdentifier(
      `${tableName}_${declarer.name.toLowerCase()}_${colName}_unique`,
      normalizedDialect,
    );
    const index: IndexDescriptor = {
      name: indexName,
      columns: [colName],
      unique: true,
      where,
      subtypeFilter: { column: discCol, values },
    };
    out.push({
      index,
      source: field,
      kind: "field",
      declarer,
      holder,
      tableName,
      ownerLabel: `field "${declarer.name}.${field.name}" @unique on ${declarer.resolutionKey()} (table "${tableName}")`,
    });
  }

  // (b-sub) Subtype `identity.secondary` — grouped by identity node across concrete descendants.
  const baseSecondaries = new Set<MetaData>(entity.secondaryIdentities());
  const secondariesReached = new Map<
    MetaData,
    { holder: MetaObject; declarer: MetaObject; values: Set<string> }
  >();
  for (const sub of concreteSubtypes) {
    const discLit = renderDiscriminatorLiteral(
      sub.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE),
      discField,
      normalizedDialect,
    );
    for (const identity of sub.secondaryIdentities()) {
      if (baseSecondaries.has(identity)) continue;
      const entry = secondariesReached.get(identity);
      if (entry === undefined) {
        const declarer =
          identity.parent !== undefined && isMetaObject(identity.parent) ? identity.parent : sub;
        secondariesReached.set(identity, { holder: sub, declarer, values: new Set([discLit]) });
      } else {
        entry.values.add(discLit);
      }
    }
  }
  for (const [identity, { holder, declarer, values: valueSet }] of secondariesReached) {
    const exprRaw = identity.attr(IDENTITY_ATTR_EXPR);
    const expr = typeof exprRaw === "string" && exprRaw.trim().length > 0 ? exprRaw.trim() : undefined;
    const fieldNames = readIdentityFields(identity);
    if (fieldNames.length === 0 && expr === undefined) continue;
    const cols = fieldNames.map((jsName) => {
      const field = findField(entity, jsName) ?? findField(holder, jsName);
      return field ? resolveColumnName(field, strategy) : applyColumnNamingStrategy(jsName, strategy);
    });
    const resolvedName = resolveIndexName(identity);
    const values = [...valueSet].sort();
    const discFilter = formatDiscriminatorFilter(qDiscCol, values);
    const whereRaw = identity.attr(IDENTITY_ATTR_WHERE);
    const userWhere = typeof whereRaw === "string" && whereRaw.trim().length > 0 ? whereRaw.trim() : undefined;
    const where = userWhere !== undefined ? `(${discFilter}) AND (${userWhere})` : discFilter;
    const index: IndexDescriptor = {
      name: storedIdentifier(resolvedName, normalizedDialect),
      columns: expr ? [] : cols,
      unique: true,
      where,
      subtypeFilter: {
        column: discCol,
        values,
        ...(userWhere !== undefined ? { userWhere } : {}),
      },
    };
    if (expr) index.expr = expr;
    const usingRaw = identity.attr(IDENTITY_ATTR_USING);
    if (typeof usingRaw === "string" && usingRaw.trim().length > 0 && usingRaw.trim() !== "btree") {
      index.using = usingRaw.trim();
    }
    const ordersRaw = identity.attr(IDENTITY_ATTR_ORDERS);
    if (Array.isArray(ordersRaw)) {
      const orders = cols.map((_, i) => (ordersRaw[i] === "desc" ? "desc" : "asc")) as (
        "asc" | "desc"
      )[];
      if (orders.some((o) => o === "desc")) index.orders = orders;
    }
    out.push({
      index,
      source: identity,
      kind: "identity",
      declarer,
      holder,
      tableName,
      ownerLabel: `${identity.type}.${identity.subType} "${resolvedName}" on ${declarer.resolutionKey()} (table "${tableName}")`,
    });
  }

  return out;
}

/**
 * Derive a CHECK constraint per `field.enum` field: `CHECK (<col> IN ('A', 'B'))`,
 * constraining the column to the declared `@values` members. The constraint name
 * is `<table>_<column>_chk`, mirroring the FK/index naming conventions.
 *
 * `@values` is read effective (`field.attr`) so a concrete field that extends an
 * abstract `field.enum` super inherits its members. The loader rejects a
 * `field.enum` without `@values` (ERR_MISSING_REQUIRED_ATTR), so a present enum
 * field always yields a non-empty member set; a defensive guard skips any edge
 * case where the array is absent rather than emitting `IN ()`.
 */
/**
 * Map a single declared validator to a DB CHECK descriptor, or null when it has
 * no SQL-expressible form on this dialect. The constraint name is
 * `<table>_<col>_<validator>_chk`. The expression references the resolved physical
 * column name verbatim (matching the enum-check convention).
 */
function validatorCheck(
  v: MetaValidator,
  qcol: string,
  tableName: string,
  col: string,
  dialect: Dialect | undefined,
  skipRedundant = false,
  enforcedMax?: number,
): CheckDescriptor | null {
  switch (v.subType) {
    case VALIDATOR_SUBTYPE_NUMERIC: {
      const parts: string[] = [];
      if (v.min !== undefined) parts.push(`${qcol} >= ${v.min}`);
      if (v.max !== undefined) parts.push(`${qcol} <= ${v.max}`);
      if (parts.length === 0) return null;
      return { name: `${tableName}_${col}_numeric_chk`, expression: parts.join(" AND ") };
    }
    case VALIDATOR_SUBTYPE_LENGTH: {
      const parts: string[] = [];
      // Under skipRedundant, a minimum of 0 is always true and a maximum the column's
      // VARCHAR(n) already enforces (n <= max) adds nothing.
      if (v.min !== undefined && !(skipRedundant && v.min <= 0)) parts.push(`length(${qcol}) >= ${v.min}`);
      if (v.max !== undefined && !(enforcedMax !== undefined && enforcedMax <= v.max)) parts.push(`length(${qcol}) <= ${v.max}`);
      if (parts.length === 0) return null;
      return { name: `${tableName}_${col}_length_chk`, expression: parts.join(" AND ") };
    }
    case VALIDATOR_SUBTYPE_REGEX: {
      // Postgres-only: SQLite has no native regex operator.
      if (dialect === "sqlite" || dialect === "d1") return null;
      // ADR-0039: effective attr — @pattern may be inherited via the validator's extends.
      const pattern = v.attr(VALIDATOR_ATTR_PATTERN);
      if (typeof pattern !== "string" || pattern.length === 0) return null;
      return {
        name: `${tableName}_${col}_regex_chk`,
        expression: `${qcol} ~ '${pattern.replace(/'/g, "''")}'`,
      };
    }
    default:
      return null;
  }
}

/**
 * Quote a column identifier for embedding in a CHECK expression. Both Postgres
 * and SQLite quote identifiers with double-quotes, so the dialect-neutral
 * expression text can carry a quoted column. Quoting is REQUIRED for a
 * mixed-case column (e.g. `enumVal`): a bare `enumVal IN (...)` folds to
 * lowercase `enumval` and references a non-existent column. The check-expression
 * comparator (`normalizeCheckExpr`) strips quotes so an introspected check still
 * compares equal.
 */
function quoteCheckCol(col: string): string {
  return `"${col.replace(/"/g, '""')}"`;
}

function buildChecks(
  entity: MetaObject,
  tableName: string,
  strategy: ColumnNamingStrategy,
  dialect: Dialect | undefined,
  skipRedundant: boolean,
  root?: MetaData,
): CheckDescriptor[] {
  const checks: CheckDescriptor[] = [];
  const fieldChecks = (field: MetaField): CheckDescriptor[] => {
    const out: CheckDescriptor[] = [];
    // No field-level CHECKs on array columns: the derived expressions assume a
    // SCALAR column. `"labels" IN ('A','B')` against a text[] is a type error at
    // CREATE TABLE; `length(col)`/range checks are equally scalar-shaped. Array
    // element validation (enum membership, ranges) is enforced app-side (Zod /
    // per-port validators), matching codegen-ts's column-mapper which also skips
    // the enum literal-union for isArray columns.
    // ADR-0039: resolving — array-ness may be inherited via extends.
    if (field.resolvedIsArray()) return out;
    // A derived (origin-bearing) field is no column of the table (the column builder skips it
    // too): a CHECK on it fails CREATE TABLE. Its validators apply where it is read.
    if (field.isDerived()) return out;
    const col = resolveColumnName(field, strategy);
    const qcol = quoteCheckCol(col);
    // Enum membership check. An INT-BACKED enum (@intValueMap, design D5) stores
    // the mapped integers, so the CHECK lists those integers unquoted rather than
    // the member strings — `IN (0, 5, 9)`, not `IN ('DRAFT', …)`. The members are
    // still the SSOT: the integers are read THROUGH the map, keyed by member, so a
    // member with no mapping cannot silently vanish from the constraint.
    // @dbCheck: false (ADR-0039 resolving) asks for no CHECK; the enum's membership and each
    // validator's rule are enforced app-side only.
    if (field.subType === FIELD_SUBTYPE_ENUM && !checkOptedOut(field)) {
      const raw = field.attr(FIELD_ATTR_VALUES);
      if (Array.isArray(raw) && raw.length > 0) {
        const values = raw.map((v) => String(v));
        const intMap = intValueMapOf(field);
        let expression: string;
        if (intMap !== undefined) {
          // The loader pins key-set-equals-@values (Check 5b) in every port, so every
          // member resolves. Guard anyway: emitting a partial IN list would silently
          // reject rows the model considers valid.
          const ints = values.map((v) => {
            const n = intMap[v];
            if (typeof n !== "number") {
              throw new Error(
                `field.enum '${field.name}' @intValueMap has no integer for member '${v}' — ` +
                  `cannot build the CHECK constraint for column '${col}'.`,
              );
            }
            return String(n);
          });
          expression = `${qcol} IN (${ints.join(", ")})`;
        } else {
          // rc.21: a member is stored as its @stringValueMap string, else as itself.
          expression = `${qcol} IN (${values.map((v) => `'${storedEnumValue(field, v).replace(/'/g, "''")}'`).join(", ")})`;
        }
        const enumCheck = { name: `${tableName}_${col}_chk`, expression };
        out.push(withDeclaredName(enumCheck, field));
      }
    }
    // Validator-derived checks.
    // The VARCHAR(n) the column already is, when the project skips what it enforces. Not on
    // SQLite / D1: they accept a declared length and store longer values anyway.
    const columnType = subtypeToSqlType(field);
    const enforcesLength = !isSqliteFamily(dialect);
    const enforcedMax = skipRedundant && enforcesLength && columnType.kind === "text" ? columnType.maxLength : undefined;
    for (const v of field.validators()) {
      if (checkOptedOut(v)) continue;
      // A declared @constraintName asks for the CHECK by name, so it is kept even where the
      // project's `migrate.checks.skipRedundant` would leave it out: a declaration beats a default.
      const keep = declaredCheckName(v) !== undefined;
      const check = keep
        ? validatorCheck(v, qcol, tableName, col, dialect)
        : validatorCheck(v, qcol, tableName, col, dialect, skipRedundant, enforcedMax);
      if (check) out.push(withDeclaredName(check, v));
    }
    return out;
  };
  for (const field of entity.fields()) checks.push(...fieldChecks(field));
  // FR-017 TPH: a discriminator base's table also holds every concrete subtype's folded columns,
  // so it carries their CHECKs too — subtypes in name order, so every port lists them alike. A
  // concrete subtype is one that declares its own @discriminatorValue (the loader requires one on
  // every concrete subtype, ERR_DISCRIMINATOR_VALUE_MISSING), the set the C# port takes.
  const discriminator = entity.attr(OBJECT_ATTR_DISCRIMINATOR);
  const subtypes = root === undefined ? [] : [...tphConcreteSubtypes(entity, root)]
    // ADR-0039: own — a concrete subtype declares its OWN value.
    .filter((c) => c.ownAttr(OBJECT_ATTR_DISCRIMINATOR_VALUE) !== undefined)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const valueOf = (sub: MetaObject): string => String(sub.ownAttr(OBJECT_ATTR_DISCRIMINATOR_VALUE));
  const discriminatorIn = (values: readonly string[]): ExprNode => {
    const eq = (value: string): ExprNode =>
      ({ op: "eq", left: { field: discriminator }, right: { value } }) as unknown as ExprNode;
    return values.length === 1 ? eq(values[0]!) : ({ op: "or", args: values.map(eq) } as unknown as ExprNode);
  };
  if (typeof discriminator === "string" && subtypes.length > 0) {
    // A column ONE field node owns (declared once, on a subtype or on an abstract level its
    // subtypes share) gets the text a base column gets, with no guard: a CHECK refuses only FALSE,
    // and a sibling's row holds NULL there, for which every field-level expression is NULL. So does
    // a column several sibling nodes declare with identical CHECKs. Sibling nodes that disagree
    // (different @values, a different pattern) each get their own CHECKs, guarded by the
    // discriminator values of the subtypes carrying that node and named after the declaring object
    // (`<table>_<declarer>_<col>_…`), so neither refuses the other's rows.
    const baseFieldNames = new Set(entity.fields().map((f) => f.name));
    const groups = new Map<string, { node: MetaField; values: string[] }[]>();
    for (const sub of subtypes) {
      // ADR-0039: effective fields — a field on an abstract level or a parent subtype is a column too.
      for (const field of sub.fields()) {
        if (baseFieldNames.has(field.name)) continue;
        const owners = groups.get(field.name) ?? [];
        if (!groups.has(field.name)) groups.set(field.name, owners);
        const owner = owners.find((o) => o.node === field);
        if (owner === undefined) owners.push({ node: field, values: [valueOf(sub)] });
        else owner.values.push(valueOf(sub));
      }
    }
    const same = (a: CheckDescriptor[], b: CheckDescriptor[]): boolean =>
      a.length === b.length && a.every((c, i) => c.name === b[i]!.name && c.expression === b[i]!.expression);
    for (const owners of groups.values()) {
      const per = owners.map((o) => ({ ...o, checks: fieldChecks(o.node) }));
      if (per.every((p) => same(p.checks, per[0]!.checks))) {
        checks.push(...per[0]!.checks);
        continue;
      }
      for (const { node, values, checks: nodeChecks } of per) {
        for (const check of nodeChecks) {
          const guarded = wrapCondition(check, discriminatorIn(values), entity, strategy, dialect);
          if (DECLARED_CHECKS.has(check)) {
            DECLARED_CHECKS.add(guarded);
            checks.push(guarded);
          } else {
            checks.push({ ...guarded, name: qualifiedCheckName(check.name, tableName, node.parent, dialect) });
          }
        }
      }
    }
  }
  // Entity-scoped cross-field validators (comparison / requiredWhen / presentIff / atLeastOne).
  // A cross-field validator always keeps its CHECK: it is enforced nowhere else, and the loader
  // refuses @dbCheck: false on one (ERR_CROSS_FIELD_WITHOUT_CHECK).
  for (const v of entity.validators()) {
    const check = crossFieldCheck(v, entity, tableName, strategy, dialect);
    if (check) checks.push(withDeclaredName(withCondition(check, v, entity, strategy, dialect), v));
  }
  // FR-017 TPH: a cross-field validator a subtype adds holds for that subtype's rows only —
  // the discriminator guards it, because unlike a field-level CHECK most cross-field rules are
  // FALSE (not NULL) over a sibling's NULL columns (atLeastOne, requiredWhen). The guard lists
  // every concrete subtype the validator reaches (an abstract level's, or a parent subtype's,
  // reaches each of its concrete descendants), as an @condition ANDed with the validator's own.
  // Its default name carries the declaring object, so the same rule on two siblings, or on a
  // sibling and the base, does not collide.
  if (typeof discriminator === "string" && subtypes.length > 0) {
    const baseValidators = new Set<MetaData>(entity.validators());
    const reached = new Map<MetaValidator, { holder: MetaObject; values: string[] }>();
    for (const sub of subtypes) {
      // ADR-0039: effective validators — one declared on an abstract level or a parent subtype applies here too.
      for (const v of sub.validators()) {
        if (baseValidators.has(v)) continue;
        const entry = reached.get(v);
        if (entry === undefined) reached.set(v, { holder: sub, values: [valueOf(sub)] });
        else entry.values.push(valueOf(sub));
      }
    }
    for (const [v, { holder, values }] of reached) {
      const check = crossFieldCheck(v, holder, tableName, strategy, dialect);
      if (!check) continue;
      const guarded = withCondition(check, v, holder, strategy, dialect, discriminatorIn(values));
      checks.push(declaredCheckName(v) !== undefined
        ? withDeclaredName(guarded, v)
        : { ...guarded, name: qualifiedCheckName(check.name, tableName, v.parent, dialect) });
    }
  }
  return distinctChecks(entity, checks, dialect);
}

/** A default CHECK name made unique to the object that declares the rule: `<table>_<declarer>_…`.
 *  On Postgres it is fitted to the 63-byte identifier limit ({@link fitPgIdentifier}). */
function qualifiedCheckName(name: string, tableName: string, declarer: MetaData | undefined, dialect: Dialect | undefined): string {
  const tag = (declarer?.name ?? "subtype").toLowerCase();
  const qualified = name.startsWith(`${tableName}_`) ? `${tableName}_${tag}_${name.slice(tableName.length + 1)}` : `${tag}_${name}`;
  return dialect === "sqlite" || dialect === "d1" ? qualified : fitPgIdentifier(qualified);
}

/**
 * rc.21 (N2): a generated name fitted to Postgres's 63-byte identifier limit. A longer name keeps
 * its first 54 bytes (whole characters) and gains `_` and the first 8 hex digits of the SHA-256
 * of the whole name, so two long names that share a prefix stay apart, and every port spells it
 * the same. A name that fits is unchanged. Postgres would otherwise truncate it at CREATE, so the
 * name the schema expects would never match the database.
 */
export function fitPgIdentifier(name: string): string {
  if (Buffer.byteLength(name, "utf8") <= PG_IDENTIFIER_MAX_BYTES) return name;
  const hash = createHash("sha256").update(name, "utf8").digest("hex").slice(0, 8);
  let head = "";
  for (const ch of name) {
    if (Buffer.byteLength(head + ch, "utf8") > PG_IDENTIFIER_MAX_BYTES - 9) break;
    head += ch;
  }
  return `${head}_${hash}`;
}

/**
 * One table's CHECKs, an exact repeat (same name, same expression) kept once, and two different
 * CHECKs under one name refused where the database requires unique names: Postgres would refuse
 * the second at CREATE TABLE. SQLite and D1 accept both under one name and enforce both (rc.21,
 * N1: probed on SQLite 3.51 and on Miniflare's D1), so both are kept there; the CHECK diff matches
 * a name to a list. A name shortened to fit the 63-byte limit that still collides is refused too.
 */
function distinctChecks(entity: MetaObject, checks: CheckDescriptor[], dialect: Dialect | undefined): CheckDescriptor[] {
  const unique = dialect !== "sqlite" && dialect !== "d1";
  const byName = new Map<string, CheckDescriptor>();
  const out: CheckDescriptor[] = [];
  for (const c of checks) {
    const seen = byName.get(c.name);
    if (seen !== undefined) {
      if (seen.expression === c.expression) continue;
      // A DECLARED name's collision is checkDeclaredCheckNames' to report, with its own error.
      if (!unique || DECLARED_CHECKS.has(c) || DECLARED_CHECKS.has(seen)) {
        out.push(c);
        continue;
      }
      throw new Error(
        `object.entity '${entity.name}': two CHECK constraints are both named '${c.name}' ` +
          `(${seen.expression} | ${c.expression}); Postgres requires each constraint on a table to have its own name. ` +
          `Give one of the validators (or enums) a @constraintName.`,
      );
    }
    byName.set(c.name, c);
    out.push(c);
  }
  return out;
}

/**
 * Null-safe (in)equality, spelled per dialect. Postgres has only the standard
 * `IS [NOT] DISTINCT FROM`. SQLite parses that spelling only from 3.39.0 (2022-06), and a
 * CHECK it cannot parse does not merely fail — `sqlite_master` is parsed on open, so an
 * older engine (Ubuntu 22.04's 3.37.2, the stdlib `sqlite3` of the Pythons it ships)
 * refuses the WHOLE database: `malformed database schema (<table>) - near "DISTINCT"`.
 * SQLite's own `IS NOT` / `IS` mean exactly the same thing, on every version, so the
 * sqlite/d1 DDL uses them. The migrate DDL floor is SQLite 3.35 (`ALTER TABLE … DROP
 * COLUMN`); see docs/features/migrations-and-drift.md → "SQLite version floor".
 */
function nullSafeDistinctOp(dialect: Dialect | undefined): string {
  return dialect === "sqlite" || dialect === "d1" ? "IS NOT" : "IS DISTINCT FROM";
}
function nullSafeEqualOp(dialect: Dialect | undefined): string {
  return dialect === "sqlite" || dialect === "d1" ? "IS" : "IS NOT DISTINCT FROM";
}

const COMPARISON_SQL_OP: Record<string, string> = {
  gt: ">", gte: ">=", lt: "<", lte: "<=", ne: "<>", eq: "=",
};

/** Resolve a by-name field reference to its physical column (quoted) + the MetaField, or null. */
function resolveRef(
  entity: MetaObject, name: unknown, strategy: ColumnNamingStrategy,
): { qcol: string; field: ReturnType<MetaObject["fields"]>[number] } | null {
  if (typeof name !== "string" || name.length === 0) return null;
  const field = entity.fields().find((f) => f.name === name);
  // A derived field has no column, so a cross-field CHECK naming it is skipped like a missing one.
  if (!field || field.isDerived()) return null;
  return { qcol: quoteCheckCol(resolveColumnName(field, strategy)), field };
}

/**
 * A literal compared with a `field.duration` column, in the form the column stores: the
 * interval spelling on Postgres (which refuses a signed ISO-8601 duration), the microsecond
 * integer on SQLite and D1. A literal that is not a duration is refused here, where the CHECK is
 * built, rather than by the database when it is applied.
 */
function durationLiteralSql(field: MetaData, raw: unknown, dialect: Dialect | undefined, where: string): string {
  const micros = typeof raw === "string" ? parseDurationLiteral(raw) : undefined;
  if (micros === undefined) {
    throw new Error(
      `${where} compares field.duration '${field.name}' with ${JSON.stringify(raw)}, which is not an ISO-8601 ` +
        `duration (such as PT1H30M; no years or months) — cannot build the CHECK.`,
    );
  }
  if (dialect === "sqlite" || dialect === "d1") return String(micros);
  return `'${formatPostgresInterval(micros)}'`;
}

/**
 * Render an @equals gating value as a SQL literal, typed by the gating field's
 * subtype: boolean → TRUE/FALSE (1/0 on sqlite/d1), numeric → bare number,
 * a duration → the form its column stores, everything else → quoted string.
 */
function renderEquals(
  raw: unknown, whenField: ReturnType<MetaObject["fields"]>[number], dialect: Dialect | undefined,
): string {
  if (whenField.subType === FIELD_SUBTYPE_DURATION) return durationLiteralSql(whenField, raw, dialect, "@equals");
  const s = String(raw);
  if (whenField.subType === FIELD_SUBTYPE_BOOLEAN) {
    const truthy = s === "true" || s === "1" || s === "TRUE";
    if (dialect === "sqlite" || dialect === "d1") return truthy ? "1" : "0";
    return truthy ? "TRUE" : "FALSE";
  }
  const numeric = whenField.subType === FIELD_SUBTYPE_INT || whenField.subType === FIELD_SUBTYPE_LONG
    || whenField.subType === FIELD_SUBTYPE_DOUBLE || whenField.subType === FIELD_SUBTYPE_FLOAT
    || whenField.subType === FIELD_SUBTYPE_DECIMAL || whenField.subType === FIELD_SUBTYPE_CURRENCY;
  if (numeric && /^-?\d+(\.\d+)?$/.test(s)) return s;
  // rc.21: a member of a @stringValueMap enum is compared as its stored string.
  const stored = whenField.subType === FIELD_SUBTYPE_ENUM ? storedEnumValue(whenField, s) : s;
  return `'${stored.replace(/'/g, "''")}'`;
}

/** Render a TPH `@discriminatorValue` as its stored SQL literal for partial-index predicates. */
function renderDiscriminatorLiteral(
  raw: unknown,
  discField: MetaField,
  dialect: Dialect | undefined,
): string {
  if (discField.subType === FIELD_SUBTYPE_ENUM) {
    const intMap = intValueMapOf(discField);
    if (intMap !== undefined) {
      const mapped = intMap[String(raw)];
      if (typeof mapped === "number") return String(mapped);
    }
  }
  return renderEquals(raw, discField, dialect);
}

/** Format a discriminator filter: `col = val` for a single subtype, `col IN (...)` for several. */
function formatDiscriminatorFilter(qDiscCol: string, values: readonly string[]): string {
  return values.length === 1
    ? `${qDiscCol} = ${values[0]!}`
    : `${qDiscCol} IN (${values.join(", ")})`;
}

/** Whether a validator or field.enum opts out of its CHECK (`@dbCheck: false`; ADR-0039 resolving).
 *  `migrate.checks.skipRedundant` is independent of it: it only ever leaves more out. */
function checkOptedOut(node: MetaData): boolean {
  return node.attr(VALIDATOR_ATTR_DB_CHECK) === false;
}

/** A validator's or field.enum's declared CHECK name (`@constraintName`; ADR-0039 resolving), if any. */
function declaredCheckName(node: MetaData): string | undefined {
  const name = node.attr(VALIDATOR_ATTR_CONSTRAINT_NAME);
  return typeof name === "string" && name.length > 0 ? name : undefined;
}

/** The CHECKs whose name was declared (`@constraintName`), so the name checks below apply only
 *  to names an author wrote: a derived name keeps the behaviour it always had. */
const DECLARED_CHECKS = new WeakSet<CheckDescriptor>();

function withDeclaredName(check: CheckDescriptor, node: MetaData): CheckDescriptor {
  const name = declaredCheckName(node);
  if (name === undefined) return check;
  const named = { ...check, name };
  DECLARED_CHECKS.add(named);
  return named;
}

/**
 * Refuse a declared CHECK name another constraint on the same table already has, or (on
 * Postgres) one over 63 bytes. Runs after the conventions have named primary keys, foreign
 * keys and unique constraints. A collision among derived names is left as it always was.
 */
function checkDeclaredCheckNames(tables: readonly TableDescriptor[], dialect: Dialect | undefined): void {
  const problems: CheckNameProblem[] = [];
  const limited = !isSqliteFamily(dialect);
  for (const t of tables) {
    const declared = new Set(t.checks.filter((c) => DECLARED_CHECKS.has(c)).map((c) => c.name));
    if (declared.size === 0) continue;
    const owners = new Map<string, string>();
    const reported = new Set<string>();
    const claim = (name: string, label: string): void => {
      const prior = owners.get(name);
      if (prior === undefined) {
        owners.set(name, label);
      } else if (declared.has(name) && !reported.has(name)) {
        reported.add(name);
        problems.push({ table: t.name, name, duplicateOf: prior });
      }
    };
    if (t.primaryKey.length > 0) claim(t.primaryKeyName ?? `${t.name}_pkey`, "the primary key");
    for (const fk of t.foreignKeys) claim(fk.name, `the foreign key "${fk.name}"`);
    for (const ix of t.indexes) if (ix.constraint === "unique") claim(ix.name, `the unique constraint "${ix.name}"`);
    for (const c of t.checks) claim(c.name, `another CHECK named "${c.name}"`);
    if (!limited) continue;
    for (const name of declared) {
      const bytes = Buffer.byteLength(name, "utf8");
      if (bytes > PG_IDENTIFIER_MAX_BYTES) problems.push({ table: t.name, name, bytes });
    }
  }
  if (problems.length > 0) throw new InvalidCheckNameError(problems);
}

/**
 * A cross-field validator's `@condition` (an attr.expression): the rule applies only when it
 * holds, so the CHECK is the negated condition OR the rule. A row the condition is NULL for is
 * not checked, as for any CHECK.
 */
function withCondition(
  check: CheckDescriptor, v: MetaValidator, entity: MetaObject, strategy: ColumnNamingStrategy, dialect: Dialect | undefined,
  guard?: ExprNode,
): CheckDescriptor {
  const declared = v.attr(VALIDATOR_ATTR_CONDITION);
  const own = declared === undefined || declared === null || typeof declared !== "object" ? undefined : (declared as ExprNode);
  // A TPH subtype's validator holds only where its discriminator guard does (buildChecks).
  const condition: ExprNode | undefined = guard === undefined
    ? own
    : own === undefined ? guard : ({ op: "and", args: [guard, own] } as unknown as ExprNode);
  return condition === undefined ? check : wrapCondition(check, condition, entity, strategy, dialect);
}

/** The CHECK holds only where `condition` does: the negated condition OR the rule. */
function wrapCondition(
  check: CheckDescriptor, condition: ExprNode, entity: MetaObject, strategy: ColumnNamingStrategy, dialect: Dialect | undefined,
): CheckDescriptor {
  const column = (name: string): string | undefined => {
    const field = entity.fields().find((f) => f.name === name);
    return field === undefined ? undefined : quoteCheckCol(resolveColumnName(field, strategy));
  };
  // An int-backed enum (@intValueMap) stores a member as its integer, so a member compared
  // with it is rendered as that integer; a duration is rendered in the form its column stores.
  const stored = (name: string, value: unknown): string | undefined => {
    const field = entity.fields().find((f) => f.name === name);
    if (field?.subType === FIELD_SUBTYPE_DURATION) return durationLiteralSql(field, value, dialect, "@condition");
    const intMap = field === undefined ? undefined : intValueMapOf(field);
    const n = intMap === undefined || typeof value !== "string" ? undefined : intMap[value];
    if (typeof n === "number") return String(n);
    // rc.21: a member compared with a @stringValueMap enum is its stored string.
    if (field !== undefined && typeof value === "string" && stringValueMapOf(field) !== undefined) {
      return `'${storedEnumValue(field, value).replace(/'/g, "''")}'`;
    }
    return undefined;
  };
  const unless = renderExpressionSql(negateExpression(condition), column, dialect, stored);
  return { ...check, expression: `(${unless}) OR (${check.expression})` };
}

/**
 * Derive a CHECK from an entity-scoped cross-field validator. Every reference is
 * resolved to its physical column by name; nothing raw is read from metadata.
 * Returns null (skips the check) if any referenced field is missing.
 */
function crossFieldCheck(
  v: MetaValidator, entity: MetaObject, tableName: string,
  strategy: ColumnNamingStrategy, dialect: Dialect | undefined,
): CheckDescriptor | null {
  switch (v.subType) {
    case VALIDATOR_SUBTYPE_COMPARISON: {
      // ADR-0039: effective attrs — cross-field validator attrs may be inherited via extends.
      const left = resolveRef(entity, v.attr(VALIDATOR_ATTR_LEFT), strategy);
      const right = resolveRef(entity, v.attr(VALIDATOR_ATTR_RIGHT), strategy);
      const op = COMPARISON_SQL_OP[String(v.attr(VALIDATOR_ATTR_OP))];
      if (!left || !right || !op) return null;
      const lc = resolveColumnName(left.field, strategy);
      return { name: `${tableName}_${lc}_cmp_chk`, expression: `${left.qcol} ${op} ${right.qcol}` };
    }
    case VALIDATOR_SUBTYPE_REQUIRED_WHEN: {
      // ADR-0039: effective attrs — cross-field validator attrs may be inherited via extends.
      const target = resolveRef(entity, v.attr(VALIDATOR_ATTR_FIELD), strategy);
      const when = resolveRef(entity, v.attr(VALIDATOR_ATTR_WHEN), strategy);
      if (!target || !when) return null;
      const lit = renderEquals(v.attr(VALIDATOR_ATTR_EQUALS), when.field, dialect);
      const fc = resolveColumnName(target.field, strategy);
      return {
        name: `${tableName}_${fc}_reqwhen_chk`,
        expression: `(${when.qcol} ${nullSafeDistinctOp(dialect)} ${lit}) OR (${target.qcol} IS NOT NULL)`,
      };
    }
    case VALIDATOR_SUBTYPE_PRESENT_IFF: {
      // ADR-0039: effective attrs — cross-field validator attrs may be inherited via extends.
      const target = resolveRef(entity, v.attr(VALIDATOR_ATTR_FIELD), strategy);
      const when = resolveRef(entity, v.attr(VALIDATOR_ATTR_WHEN), strategy);
      if (!target || !when) return null;
      const lit = renderEquals(v.attr(VALIDATOR_ATTR_EQUALS), when.field, dialect);
      const fc = resolveColumnName(target.field, strategy);
      return {
        name: `${tableName}_${fc}_presentiff_chk`,
        expression: `(${target.qcol} IS NOT NULL) = (${when.qcol} ${nullSafeEqualOp(dialect)} ${lit})`,
      };
    }
    case VALIDATOR_SUBTYPE_AT_LEAST_ONE: {
      // ADR-0039: effective attr — @fields may be inherited via the validator's extends.
      const raw = v.attr(VALIDATOR_ATTR_FIELDS);
      const names = Array.isArray(raw) ? raw : (typeof raw === "string" ? [raw] : []);
      const refs = names.map((n) => resolveRef(entity, n, strategy));
      if (refs.length === 0 || refs.some((r) => r === null)) return null;
      const firstCol = resolveColumnName(refs[0]!.field, strategy);
      // @max bounds how many may be present (@max 1: exactly one). Postgres counts them with
      // num_nonnulls; SQLite adds the presence tests, which it evaluates as 0 / 1.
      const max = v.attr(VALIDATOR_ATTR_MAX);
      if (typeof max === "number") {
        const count = dialect === "sqlite" || dialect === "d1"
          ? `(${refs.map((r) => `(${r!.qcol} IS NOT NULL)`).join(" + ")})`
          : `num_nonnulls(${refs.map((r) => r!.qcol).join(", ")})`;
        return {
          name: `${tableName}_${firstCol}_atleastone_chk`,
          // Two comparisons, not BETWEEN: Postgres stores a BETWEEN as these two comparisons, and
          // writing it the way Postgres reads it back keeps the CHECK free of drift.
          expression: max === 1 ? `${count} = 1` : `${count} >= 1 AND ${count} <= ${max}`,
        };
      }
      return {
        name: `${tableName}_${firstCol}_atleastone_chk`,
        expression: refs.map((r) => `${r!.qcol} IS NOT NULL`).join(" OR "),
      };
    }
    case VALIDATOR_SUBTYPE_EXACTLY_ONE: {
      // ADR-0039: effective attr — @fields may be inherited via the validator's extends.
      const raw = v.attr(VALIDATOR_ATTR_FIELDS);
      const names = Array.isArray(raw) ? raw : (typeof raw === "string" ? [raw] : []);
      const refs = names.map((n) => resolveRef(entity, n, strategy));
      if (refs.length === 0 || refs.some((r) => r === null)) return null;
      const firstCol = resolveColumnName(refs[0]!.field, strategy);
      // Postgres counts the present fields with num_nonnulls; SQLite and D1 add the presence
      // tests, which they evaluate as 0 / 1.
      const count = isSqliteFamily(dialect)
        ? `(${refs.map((r) => `(${r!.qcol} IS NOT NULL)`).join(" + ")})`
        : `num_nonnulls(${refs.map((r) => r!.qcol).join(", ")})`;
      return { name: `${tableName}_${firstCol}_exactlyone_chk`, expression: `${count} = 1` };
    }
    default:
      return null;
  }
}

function sameFkDefinition(a: FkDescriptor, b: FkDescriptor): boolean {
  return a.name === b.name
    && a.refTable === b.refTable
    && a.onDelete === b.onDelete
    && a.onUpdate === b.onUpdate
    && a.columns.length === b.columns.length
    && a.columns.every((c, i) => c === b.columns[i])
    && a.refColumns.length === b.refColumns.length
    && a.refColumns.every((c, i) => c === b.refColumns[i]);
}

function buildForeignKeys(
  entity: MetaObject,
  tableName: string,
  resolveTargetTable: (target: MetaObject) => string | undefined,
  root: MetaRoot,
  strategy: ColumnNamingStrategy,
  fkCtx: ForeignKeyBuildContext,
  onConflict?: (conflict: ReferentialActionConflict) => void,
): FkDescriptor[] {
  const fks: FkDescriptor[] = [];
  const byStoredName = new Map<string, { fk: FkDescriptor; holder: MetaObject; label: string }[]>();
  // FR-017 TPH: a discriminator base's table also carries every concrete subtype's
  // folded columns, so it carries their FKs too. Without this a reference declared
  // ON a subtype got its column and silently lost its constraint.
  const refs: { holder: MetaObject; refChild: MetaReferenceIdentity }[] = entity
    .referenceIdentities()
    .map((refChild) => ({ holder: entity, refChild }));
  // ADR-0039: effective attr — @discriminator may be inherited (deep TPH base).
  if (entity.attr(OBJECT_ATTR_DISCRIMINATOR) !== undefined) {
    const baseRefNames = new Set(refs.map((r) => r.refChild.name));
    for (const sub of tphConcreteSubtypes(entity, root)) {
      // ADR-0039: effective — same rule as the column fold in buildTable: a reference on
      // an abstract intermediate level belongs to this table; the base's own are above.
      for (const refChild of sub.referenceIdentities()) {
        if (baseRefNames.has(refChild.name)) continue;
        refs.push({ holder: sub, refChild });
      }
    }
  }
  for (const { holder, refChild } of refs) {
    // @enforce: false → logical-only reference; not a physical FK constraint.
    if (!refChild.enforce) continue;
    const targetObj = refTarget(refChild, IDENTITY_REFERENCE_ATTR_REFERENCES);
    if (targetObj === undefined || !isMetaObject(targetObj)) continue;
    const refTable = resolveTargetTable(targetObj);
    if (!refTable) continue;

    const fkFieldJsNames = readIdentityFields(refChild);
    if (fkFieldJsNames.length === 0) continue;

    // An entry may name a member of a flattened value object (`address.countryId`), whose
    // column is on this table under the embedding's prefix.
    const fkCols = fkFieldJsNames.map((jsName) => {
      const fkField = findField(holder, jsName);
      return fkField
        ? resolveColumnName(fkField, strategy)
        : resolveFieldPathColumn(holder, jsName, strategy) ?? applyColumnNamingStrategy(jsName, strategy);
    });

    // Target columns: the field each FK column is paired with (the explicit dotted form, else the
    // target's primary identity), and when the two sides do not pair, the explicit form or
    // MetaReferenceIdentity.resolvedTargetPkField. Each target FIELD name must resolve to
    // its PHYSICAL column via the target entity's own @column override (e.g. a
    // PK field `id` with `@column: "Id"`), exactly like fkCols above — the raw
    // naming strategy alone would emit the logical name and phantom-diff every
    // FK into that table (expected ["id"] vs actual ["Id"]).
    const explicitTargetFields = refChild.targetFields;
    const targetFieldNames = refChild.keyPairs()?.map((p) => p.targetField)
      ?? (explicitTargetFields.length > 1 ? explicitTargetFields : [refChild.resolvedTargetPkField(root) ?? "id"]);
    const refColumns = targetFieldNames.map((jsName) => {
      const targetField = findField(targetObj, jsName);
      return targetField
        ? resolveColumnName(targetField, strategy)
        : applyColumnNamingStrategy(jsName, strategy);
    });

    const { onDelete, onUpdate } = resolveReferentialActions(holder, refChild);
    if (onConflict !== undefined) {
      const conflict = findReferentialActionConflict(holder, refChild);
      if (conflict !== undefined) onConflict(conflict);
    }
    // An explicit @constraintName adopts an existing FK name (e.g. a database
    // created by another toolchain); absent → the auto-derived default.
    // ADR-0039: effective attr — @constraintName may be inherited via the identity's extends.
    const constraintNameOverride = refChild.attr(IDENTITY_ATTR_CONSTRAINT_NAME);
    const constraintName =
      typeof constraintNameOverride === "string" && constraintNameOverride.length > 0
        ? constraintNameOverride
        : fkCtx.conventions.foreignKeyName({ table: tableName, columns: fkCols, refTable, refColumns, dialect: fkCtx.dialect });

    // Guard: ON DELETE SET NULL requires nullable FK columns.
    validateSetNullNullability(holder, refChild, onDelete, constraintName);

    const fk: FkDescriptor = {
      name: constraintName,
      columns: fkCols,
      refTable,
      refColumns,
    };
    if (onDelete !== undefined) fk.onDelete = onDelete;
    if (onUpdate !== undefined) fk.onUpdate = onUpdate;

    const storedName = storedIdentifier(fk.name, fkCtx.dialect);
    const truncatedNote =
      storedName !== fk.name ? `, from "${fk.name}" truncated to ${PG_IDENTIFIER_MAX_BYTES} bytes` : "";
    const label =
      `identity.reference "${refChild.name}" on ${holder.resolutionKey()} ` +
      `(table "${tableName}", columns [${fkCols.join(", ")}] -> ${refTable}(${refColumns.join(", ")})${truncatedNote})`;
    const group = byStoredName.get(storedName);
    if (group !== undefined) {
      // FR-017 TPH: two sibling subtypes folding the exact same FK onto their shared base
      // table produce ONE column and ONE constraint. Two distinct FKs sharing a name (or
      // two declarations on the same entity) are never dropped — they are refused.
      const isTphDuplicate =
        holder !== entity && group.some((entry) => entry.holder !== holder && sameFkDefinition(entry.fk, fk));
      if (isTphDuplicate) continue;
      group.push({ fk, holder, label });
      continue;
    }
    byStoredName.set(storedName, [{ fk, holder, label }]);
    fks.push(fk);
    fkCtx.origins.set(fk, {
      entityName: holder.name, referenceName: refChild.name, targetEntityName: targetObj.name,
      targetKey: targetObj.resolutionKey(), targetFields: targetFieldNames,
    });
  }
  for (const [storedName, entries] of byStoredName) {
    if (entries.length > 1) {
      fkCtx.nameCollisions.push({
        name: storedName,
        owners: entries.map((e) => e.label),
        involvesIndex: false,
        involvesForeignKey: true,
      });
    }
  }
  return fks;
}

/** What building a table's foreign keys needs beyond the table: the conventions, and where refusals go. */
interface ForeignKeyBuildContext {
  conventions: SchemaConventions;
  dialect: Dialect | undefined;
  /** Where each built FK came from, for the target check that runs once every table is built. */
  origins: Map<FkDescriptor, FkOrigin>;
  /** Foreign-key constraint name collisions on one table, refused at the end of schema build. */
  nameCollisions: SqlNameCollision[];
}

interface FkOrigin {
  entityName: string;
  referenceName: string;
  targetEntityName: string;
  /** The target entity's resolution key, to tell a TPH subtype from the entity owning the table. */
  targetKey: string;
  targetFields: string[];
}

/**
 * Every built FK whose referenced columns are not a unique key of the BUILT target table: its
 * primary key, or a unique index with no predicate or expression, as a column set (Postgres
 * accepts any order). A target this model does not build — an @unmanaged table, another
 * owner's — is skipped: its keys are not known here, and the database is the judge.
 */
function collectFkTargetViolations(
  tables: TableDescriptor[],
  origins: ReadonlyMap<FkDescriptor, FkOrigin>,
  provenance: ReadonlyMap<string, string>,
): FkTargetViolation[] {
  const setOf = (columns: readonly string[]) => [...columns].sort().join(",");
  const violations: FkTargetViolation[] = [];
  for (const t of tables) {
    for (const fk of t.foreignKeys) {
      // The emitter assumes the referenced table lives in the holder's schema.
      const target = tables.find((x) => x.name === fk.refTable && x.schema === t.schema);
      if (target === undefined) continue;
      const wanted = setOf(fk.refColumns);
      const keys = [
        target.primaryKey,
        ...target.indexes.filter((ix) => ix.unique && ix.where === undefined && ix.expr === undefined).map((ix) => ix.columns),
      ];
      if (keys.some((k) => k.length > 0 && setOf(k) === wanted)) continue;
      const origin = origins.get(fk);
      if (origin === undefined) continue;
      const owner = provenance.get(qualifiedDbName(target));
      const storedIn = owner !== undefined && owner !== origin.targetKey ? owner.split("::").pop() : undefined;
      violations.push({
        table: qualifiedDbName(t),
        entityName: origin.entityName,
        referenceName: origin.referenceName,
        targetEntityName: origin.targetEntityName,
        targetFields: origin.targetFields,
        ...(storedIn !== undefined ? { storedIn } : {}),
      });
    }
  }
  return violations;
}

/**
 * The schema conventions' second pass, over every built table: the primary key's name, the
 * kind of each unique key (an FK anywhere in the model may reference it), and the index each
 * foreign key gets. FK names were decided while the FKs were built, where a declared
 * `@constraintName` is known. The default conventions change nothing here.
 */
function applySchemaConventions(
  tables: TableDescriptor[], conventions: SchemaConventions, dialect: Dialect | undefined, indexForeignKeys: boolean,
): Map<string, IndexDescriptor[]> {
  const added = new Map<string, IndexDescriptor[]>();
  // An FK references a table in its own schema (the emitter's assumption), so the key is schema-qualified.
  const keyOf = (schema: string | undefined, table: string, columns: readonly string[]) =>
    `${schema ?? ""}.${table}|${[...columns].sort().join(",")}`;
  const referenced = new Set(tables.flatMap((t) => t.foreignKeys.map((fk) => keyOf(t.schema, fk.refTable, fk.refColumns))));
  for (const t of tables) {
    if (t.primaryKey.length > 0) {
      const pkName = conventions.primaryKeyName({ table: t.name, columns: t.primaryKey, dialect });
      if (pkName !== `${t.name}_pkey`) t.primaryKeyName = pkName;
    }
    for (const ix of t.indexes) {
      // Only a plain key can be a UNIQUE constraint: one with a predicate, an expression, a DESC
      // column or a non-btree method stays an index whatever the conventions prefer.
      if (!canBeUniqueConstraint(ix)) continue;
      const kind = conventions.uniqueKeyKind({ table: t.name, columns: ix.columns, dialect, referencedByForeignKey: referenced.has(keyOf(t.schema, t.name, ix.columns)) });
      if (kind === "constraint") ix.constraint = "unique";
      else if (kind === "index") ix.plainIndex = true;
    }
    const fkIndexes = conventions.foreignKeyIndexes({
      table: t.name,
      dialect,
      primaryKey: t.primaryKey,
      indexes: t.indexes,
      foreignKeys: t.foreignKeys.map((fk) => ({ table: t.name, columns: fk.columns, refTable: fk.refTable, refColumns: fk.refColumns, dialect })),
    });
    const owner = (index: { columns: readonly string[] }) =>
      `the ${conventions.id} conventions' foreign-key index on [${index.columns.join(", ")}] of table "${t.name}"`;
    const tableAdded: IndexDescriptor[] = [];
    const push = (index: { name: string; columns: readonly string[] }, label: string) => {
      if (t.indexes.some((ix) => ix.name === index.name)) {
        throw new DuplicateSqlNameError([{
          name: index.name,
          owners: [label, `an index already named "${index.name}" on table "${t.name}"`],
          involvesIndex: true,
        }]);
      }
      const descriptor: IndexDescriptor = { name: index.name, columns: [...index.columns], unique: false };
      t.indexes.push(descriptor);
      tableAdded.push(descriptor);
    };
    for (const index of fkIndexes) push(index, owner(index));
    // `foreignKeyIndexes`: after the conventions, so a preset that indexes foreign keys
    // (efcore) leaves this nothing to add and its names stand.
    if (indexForeignKeys) {
      for (const columns of uncoveredForeignKeyColumns(t)) {
        push(
          { name: foreignKeyIndexName(t.name, columns, dialect), columns },
          `the foreign-key index on [${columns.join(", ")}] of table "${t.name}" (migrate.foreignKeyIndexes)`,
        );
      }
    }
    if (tableAdded.length > 0) added.set(qualifiedDbName(t), tableAdded);
  }
  return added;
}

/**
 * The name `foreignKeyIndexes` gives a foreign key's index: `<table>_<column>[_<column>…]_idx`.
 * Except on SQLite and D1, a name over 63 bytes is cut to the first 63 bytes, which is the name
 * Postgres stores, so a converged schema compares equal and nothing is proposed again. Two names
 * that cut to the same 63 bytes on one table are refused as duplicates.
 */
export function foreignKeyIndexName(table: string, columns: readonly string[], dialect?: Dialect): string {
  const name = `${table}_${columns.join("_")}_idx`;
  return storedIdentifier(name, dialect);
}

/** True when `prefix` leads with exactly `columns`, in any order (the advisory's rule, too). */
function leadsWith(prefix: readonly string[], columns: readonly string[]): boolean {
  if (columns.length === 0 || prefix.length < columns.length) return false;
  const want = new Set(columns);
  return prefix.slice(0, columns.length).every((c) => want.has(c));
}

/**
 * The column lists `foreignKeyIndexes` indexes on one table, in foreign-key order: each foreign
 * key whose columns the primary key or a column index (a partial one counts; an expression one
 * does not) does not lead with, once per column set, and none that a longer one here leads with.
 * Every port's mapping generator applies this same rule.
 */
export function uncoveredForeignKeyColumns(t: Pick<TableDescriptor, "primaryKey" | "indexes" | "foreignKeys">): string[][] {
  const existing = [t.primaryKey, ...t.indexes.filter((ix) => ix.expr === undefined).map((ix) => ix.columns)];
  const candidates: string[][] = [];
  for (const fk of t.foreignKeys) {
    if (existing.some((cols) => leadsWith(cols, fk.columns))) continue;
    if (candidates.some((c) => leadsWith(c, fk.columns) && c.length === fk.columns.length)) continue;
    candidates.push([...fk.columns]);
  }
  return candidates.filter((c) => !candidates.some((o) => o.length > c.length && leadsWith(o, c)));
}


/**
 * A `@dbDefault` as a column default. A lone SQL literal (`'open'`, `0`, `true`) is one:
 * introspection reads it back as a literal, so an expression here would drift forever.
 */
function databaseDefault(expression: string): ColumnDefault {
  const quoted = /^'((?:[^']|'')*)'$/.exec(expression);
  if (quoted !== null) return { kind: "literal", value: quoted[1]!.replace(/''/g, "'") };
  if (/^(?:-?\d+(?:\.\d+)?|true|false)$/i.test(expression)) return { kind: "literal", value: expression.toLowerCase() };
  return { kind: "expr", value: expression };
}

/**
 * The declared start and name of an increment key's sequence (identity.primary
 * @sequenceStart / @sequenceName; ADR-0039: resolving). Only what is declared is set, so only
 * that is compared against a live sequence.
 */
function applyDeclaredSequence(col: ColumnDescriptor, pkIdentity: MetaData): void {
  const start = pkIdentity.attr(IDENTITY_ATTR_SEQUENCE_START);
  const name = pkIdentity.attr(IDENTITY_ATTR_SEQUENCE_NAME);
  if (typeof start !== "number" && typeof name !== "string") return;
  col.sequence = {
    ...(typeof name === "string" ? { name } : {}),
    ...(typeof start === "number" ? { start } : {}),
  };
}

function buildColumn(
  field: MetaData,
  isPk: boolean,
  pkGeneration: string | undefined,
  strategy: ColumnNamingStrategy,
): ColumnDescriptor {
  // Both the @required attr and the validator.required child signal NOT NULL.
  const fieldIsRequired = isRequired(field);
  // ADR-0039: resolving — @default may be inherited via extends.
  const defaultRaw = field.attr(FIELD_ATTR_DEFAULT);

  const col: ColumnDescriptor = {
    name: resolveColumnName(field, strategy),
    sqlType: subtypeToSqlType(field),
    nullable: !isPk && !fieldIsRequired,
  };

  const expression = databaseDefaultExpression(field);
  if (expression !== undefined) {
    col.default = databaseDefault(expression);
  } else if (typeof defaultRaw === "string") {
    // An INT-BACKED enum's @default names a MEMBER SYMBOL, but the column holds the
    // mapped integer — emitting `DEFAULT 'DRAFT'` on an `integer` column is
    // un-appliable DDL. Lower it through the map. The member is already validated
    // against @values by the loader (FR-011 Check 5), so a miss here is unreachable;
    // throw rather than silently emit the symbol, which would fail only at apply time.
    const enumIntMap = field.subType === FIELD_SUBTYPE_ENUM ? intValueMapOf(field) : undefined;
    if (field.subType === FIELD_SUBTYPE_DURATION && col.sqlType.kind === "interval") {
      // Postgres refuses a signed ISO-8601 duration as interval input and stores any default in
      // its own spelling, so the default is written in that spelling: it reads back unchanged.
      const micros = parseDurationLiteral(defaultRaw);
      if (micros === undefined) {
        throw new Error(
          `field.duration '${field.name}' @default '${defaultRaw}' is not an ISO-8601 duration ` +
            `(such as PT1H30M; no years or months) — cannot build the column default for '${col.name}'.`,
        );
      }
      col.default = { kind: "literal", value: formatPostgresInterval(micros) };
    } else if (enumIntMap !== undefined) {
      const mapped = enumIntMap[defaultRaw];
      if (typeof mapped !== "number") {
        throw new Error(
          `field.enum '${field.name}' @default '${defaultRaw}' has no entry in @intValueMap — ` +
            `cannot lower the column default for '${col.name}'.`,
        );
      }
      col.default = { kind: "literal", value: String(mapped) };
    } else if (field.subType === FIELD_SUBTYPE_ENUM && stringValueMapOf(field) !== undefined) {
      // rc.21: a string-stored enum's @default names a member; the column holds its stored string.
      col.default = { kind: "literal", value: storedEnumValue(field, defaultRaw) };
    } else {
      // #235: an EMPTY-string default (`@default: ""`) is a real literal default —
      // codegen emits `.default("")` and the DB gets `DEFAULT ''`, so dropping it here
      // (a falsy `.length > 0` check) made the column drift forever on sqlite/d1 and
      // disagree with codegen. Keep it as a literal; only `undefined` means "no default".
      col.default = { kind: "literal", value: defaultRaw };
    }
  } else if (typeof defaultRaw === "boolean" || typeof defaultRaw === "number") {
    col.default = { kind: "literal", value: String(defaultRaw) };
  } else {
    // @autoSet stamps a timestamp column with the current time: "onCreate" on
    // insert, "onUpdate" on every write. Both need an insert-time DEFAULT so a
    // NOT NULL timestamp populates without an explicit value. (The per-update
    // refresh for "onUpdate" is the ORM/trigger's job, not the column default.)
    // An explicit @default or @dbDefault always wins, so this only applies when none was set.
    // ADR-0039: resolving — @autoSet may be inherited via extends.
    const autoSet = field.attr(FIELD_ATTR_AUTO_SET);
    if (autoSet === AUTO_SET_ON_CREATE || autoSet === AUTO_SET_ON_UPDATE) {
      col.default = { kind: "expr", value: "now()" };
    }
  }

  if (isPk && (pkGeneration === "increment" || pkGeneration === "uuid")) {
    col.identity = pkGeneration;
  }
  const fieldDesc = readDescription(field);
  if (fieldDesc !== undefined) col.description = fieldDesc;

  return col;
}

/**
 * The native Postgres array ELEMENT SqlType for an `isArray` scalar field, or
 * undefined when the subtype has no native-array form (object/map → single jsonb
 * column carrying the JSON array).
 *
 * MUST agree with codegen-ts's column-mapper, which emits Drizzle `.array()` for
 * EVERY scalar `@isArray` field on postgres (everything except object/map). When
 * this mapped only string/uuid, `field.int @isArray` got a SCALAR integer DB
 * column under an `integer("x").array()` Drizzle column — the first insert
 * failed (`column "x" is of type integer but expression is of type integer[]`)
 * with no drift signal, because both diff sides carried the same wrong scalar.
 *
 * Elements are deliberately UNQUALIFIED — bare `text` (no maxLength), bare
 * `numeric` (no precision/scale): information_schema reports NO qualifiers for
 * array elements (character_maximum_length / numeric_precision are NULL when
 * data_type = 'ARRAY'; verified on live PG 16), so a qualified expected element
 * could never converge with introspection and would churn change-column-type on
 * every run. The element qualifier is a codegen/validation concern, not a
 * migratable physical property.
 */
export function arrayElementSqlType(field: MetaData): SqlType | undefined {
  switch (field.subType) {
    // enum[] stores as text[] — membership is app-level (no CHECK — see buildChecks).
    // An INT-BACKED enum[] (@intValueMap) stores its mapped ints as integer[] (still no CHECK).
    case FIELD_SUBTYPE_ENUM:      return isIntBackedEnum(field) ? { kind: "integer", bits: 32 } : { kind: "text" };
    case FIELD_SUBTYPE_STRING:
    case FIELD_SUBTYPE_URI:       return { kind: "text" };
    case FIELD_SUBTYPE_UUID:      return { kind: "uuid" };
    case FIELD_SUBTYPE_INT:       return { kind: "integer", bits: 32 };
    case FIELD_SUBTYPE_LONG:
    case FIELD_SUBTYPE_CURRENCY:  return { kind: "integer", bits: 64 };
    case FIELD_SUBTYPE_DOUBLE:    return { kind: "real" };
    case FIELD_SUBTYPE_FLOAT:     return { kind: "real4" };
    case FIELD_SUBTYPE_DECIMAL:   return { kind: "numeric" };
    case FIELD_SUBTYPE_BOOLEAN:   return { kind: "boolean" };
    case FIELD_SUBTYPE_DATE:      return { kind: "date" };
    case FIELD_SUBTYPE_TIME:      return { kind: "time" };
    case FIELD_SUBTYPE_TIMESTAMP:
      // ADR-0039: resolving — @localTime may be inherited via extends.
      return { kind: "timestamp", withTimezone: field.attr(FIELD_ATTR_LOCAL_TIME) !== true };
    case FIELD_SUBTYPE_INET:      return { kind: "inet" };
    case FIELD_SUBTYPE_DURATION:  return { kind: "interval" };
    default:                      return undefined; // object/map → single jsonb column
  }
}

/** The SQL type `meta migrate` gives a field's column; a generated view casts to it. */
export function fieldSqlType(field: MetaData): SqlType {
  return subtypeToSqlType(field);
}

function subtypeToSqlType(field: MetaData): SqlType {
  // R6 Plan 2b: a physical @dbColumnType override selects the DB column type
  // instead of the subtype default (the loader has already validated the
  // (subtype × value) pairing, so an unrecognized value never reaches here).
  // dbColumnType slim-and-derive Phase 1: the array overrides (uuid_array /
  // text_array) are RETIRED — native text[]/uuid[] are derived from `isArray`
  // below, not declared here. ADR-0036 Wave 2: `timestamp_with_tz` is RETIRED
  // too — field.timestamp is tz-aware by default + @localTime opts into naive
  // (handled in the subtype switch below), not via this physical escape hatch.
  // ADR-0039: @dbColumnType is the ONE deliberately own-only attr — a physical
  // column-type override is never inherited (a logical field extending a base
  // must not silently pick up the base's physical DB type). Keep ownAttr.
  const dbColumnType = field.ownAttr(FIELD_ATTR_DB_COLUMN_TYPE);
  if (typeof dbColumnType === "string") {
    switch (dbColumnType) {
      case DB_COLUMN_TYPE_UUID:  return { kind: "uuid" };
      case DB_COLUMN_TYPE_JSONB: return { kind: "json" };
    }
    // rc.21 part B (U2): the text spellings. A sized one is the declared length.
    const parsed = parseDbColumnType(dbColumnType);
    if (parsed?.kind === "text") return { kind: "text" };
    if (parsed?.kind === "varchar") return parsed.length !== undefined ? { kind: "text", maxLength: parsed.length } : { kind: "text", variant: "varchar" };
    if (parsed?.kind === "char") return { kind: "text", maxLength: parsed.length, variant: "char" };
  }

  // Native array columns are DERIVED from `isArray` (dbColumnType slim-and-derive
  // Phase 1). Only scalar subtypes with a stable element SqlType get a native
  // Postgres array (e.g. field.string → text[], field.uuid → uuid[]). field.object
  // / field.map carry their array-ness inside a single jsonb column (no native
  // array — handled by the subtype switch returning { kind: "json" }).
  // ADR-0039: resolving — array-ness may be inherited via extends.
  if (field.resolvedIsArray()) {
    const element = arrayElementSqlType(field);
    if (element !== undefined) return { kind: "array", element };
  }

  const subType = field.subType;
  switch (subType) {
    case FIELD_SUBTYPE_STRING:    {
      // @maxLength is declared as ATTR_SUBTYPE_INT so the loader coerces it to a number.
      // ADR-0039: resolving — @maxLength may be inherited via extends.
      const m = field.attr(FIELD_ATTR_MAX_LENGTH);
      return typeof m === "number" ? { kind: "text", maxLength: m } : { kind: "text" };
    }
    case FIELD_SUBTYPE_INT:       return { kind: "integer", bits: 32 };
    case FIELD_SUBTYPE_LONG:
    case FIELD_SUBTYPE_CURRENCY:  return { kind: "integer", bits: 64 };
    case FIELD_SUBTYPE_DOUBLE:    return { kind: "real" };
    case FIELD_SUBTYPE_FLOAT:     return { kind: "real4" };
    case FIELD_SUBTYPE_DECIMAL:   {
      // @precision/@scale are declared as ATTR_SUBTYPE_INT so the loader coerces them
      // to numbers. Both present → NUMERIC(p,s); absent → bare NUMERIC (back-compat).
      // ADR-0039: resolving — @precision / @scale may be inherited via extends.
      const precision = field.attr(FIELD_ATTR_PRECISION);
      const scale = field.attr(FIELD_ATTR_SCALE);
      if (typeof precision === "number" && typeof scale === "number") {
        return { kind: "numeric", precision, scale };
      }
      // NUMERIC(p) IS NUMERIC(p,0) — the SQL standard defaults an omitted scale
      // to zero, and Postgres stores it that way (information_schema reports
      // numeric_scale = 0, not NULL). Model the scale the database will actually
      // hold, or expected (bare p) and introspected (p, 0) can never converge and
      // the column churns change-column-type on every migrate.
      if (typeof precision === "number") {
        return { kind: "numeric", precision, scale: 0 };
      }
      return { kind: "numeric" };
    }
    case FIELD_SUBTYPE_BOOLEAN:   return { kind: "boolean" };
    case FIELD_SUBTYPE_DATE:      return { kind: "date" };
    case FIELD_SUBTYPE_TIME:      return { kind: "time" }; // Postgres native TIME (whole-second wire form)
    case FIELD_SUBTYPE_TIMESTAMP:
      // ADR-0036 Wave 2: instant / tz-aware BY DEFAULT (→ timestamptz). A naive
      // wall-clock value opts out with @localTime:true (→ TIMESTAMP, no tz).
      // ADR-0039: resolving — @localTime may be inherited via extends.
      return { kind: "timestamp", withTimezone: field.attr(FIELD_ATTR_LOCAL_TIME) !== true };
    case FIELD_SUBTYPE_OBJECT:
    case FIELD_SUBTYPE_MAP:       return { kind: "json" }; // field.map → single jsonb (pg) / text-json (sqlite) column
    case FIELD_SUBTYPE_UUID:      return { kind: "uuid" }; // R6 Plan 2a — Postgres native uuid
    case FIELD_SUBTYPE_URI:       return { kind: "text" }; // ADR-0036/0037 Wave 3 — no Postgres uri type → text
    // ADR-0036/0037 Wave 3 — Postgres-native inet. #234: a @lenient field.inet
    // stores as text (the native inet column would reject a not-strictly-valid
    // value at INSERT). ADR-0039: resolving — @lenient may be inherited via extends.
    case FIELD_SUBTYPE_INET:      return field.attr(FIELD_ATTR_LENIENT) === true ? { kind: "text" } : { kind: "inet" };
    case FIELD_SUBTYPE_DURATION:  return { kind: "interval" }; // Postgres native INTERVAL; a BIGINT count of microseconds on SQLite
    // A string-backed field.enum is a text column with a membership CHECK; an
    // INT-BACKED one (@intValueMap, design D5) stores the mapped integer instead.
    // The TS/wire type is the member string either way — only the column differs.
    // A string-backed one with a length (its @maxLength, else the project's
    // enums.maxLength — core's resolveEnumMaxLength, which refuses a member that does not
    // fit) is VARCHAR(n); with none it stays unbounded text.
    case FIELD_SUBTYPE_ENUM: {
      if (isIntBackedEnum(field)) return { kind: "integer", bits: 32 };
      const length = resolveEnumMaxLength(field);
      return length === undefined ? { kind: "text" } : { kind: "text", maxLength: length };
    }
    default:                      return { kind: "text" }; // unknown → text fallback
  }
}

/**
 * True when this `field.enum` persists as an integer — i.e. it carries an
 * `@intValueMap` (design D5).
 *
 * ADR-0039: RESOLVING (`attr`, not `ownAttr`). Post-#246 a shared (root-level
 * abstract) enum OWNS the map and consuming fields inherit it — declaring an own
 * `@intValueMap` against a shared super is `ERR_ENUM_EXTENDS_VALUES_CONFLICT`. So
 * the inherited case is not an edge case, it is the CANONICAL authoring shape, and
 * an own-only read here would emit a `text` column for an integer-encoded value on
 * every consuming field of every shared enum.
 */
function isIntBackedEnum(field: MetaData): boolean {
  return intValueMapOf(field) !== undefined;
}

/** The resolved `@intValueMap` as a plain record, or undefined when absent. */
export function intValueMapOf(field: MetaData): Record<string, number> | undefined {
  const raw = field.attr(FIELD_ATTR_INT_VALUE_MAP);
  if (raw === undefined || raw === null || typeof raw !== "object") return undefined;
  return raw as Record<string, number>;
}

