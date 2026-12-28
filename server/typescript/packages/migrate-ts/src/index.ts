// Public API surface for @metaobjectsdev/migrate-ts v0.1.0
//
// Architecture: pure pipeline — buildExpectedSchema(metadata) +
// introspect(db, dialect) → SchemaSnapshot; diff(expected, actual, opts)
// → Change[]; emit(changes, opts) → { up, down }; writeMigration(...)
// writes the pair to disk.
//
// See docs/specs/2026-05-11-v0.2-sp4-migrate-ts-design.md.

// Pipeline functions
export { buildExpectedSchema, buildExpectedSchemaWithProvenance, foreignKeyIndexName, subtypeUniqueIndexesOf, uncoveredForeignKeyColumns, storedTablesOf, type StoredField, type StoredTable, type SubtypeUniqueIndex } from "./expected-schema.js";
export {
  findReferentialActionConflict,
  describeReferentialActionConflict,
  type ReferentialActionConflict,
} from "./referential-actions.js";
export type { ExpectedSchemaWithProvenance, SchemaProvenance, ColumnProvenance, SchemaBuildSettings } from "./expected-schema.js";
export { introspect, introspectPostgres, introspectSqlite } from "./introspect/index.js";
// rc.21 part B (N2): each declared origin.function, checked against pg_proc by `meta verify --db`.
export { checkDeclaredFunctions, DECLARED_FUNCTION_CHECK_LIMITS } from "./introspect/declared-functions.js";
export { diff } from "./diff/index.js";
export {
  defaultConventions, efcoreConventions, resolveSchemaConventions, SCHEMA_CONVENTION_PRESETS,
  type SchemaConventions, type KeyContext, type ForeignKeyContext, type TableKeys,
} from "./schema-conventions.js";
export { collectUnmanagedNames } from "./unmanaged.js";
// Per-command scope (`migrate.scope`) — see scope.ts for why the suppression is
// two-sided and why the pattern engine stays in @metaobjectsdev/sdk.
export {
  scopeExpectedSchema,
  declaredSchemasOf,
  carryForwardOutOfScope,
  excludeFromSnapshot,
  scopedDiffInputs,
} from "./scope.js";
export type { ObjectScopePredicate, ScopedExpectedSchema, GovernedScope } from "./scope.js";
export { fullDropName, qualifiedDbName } from "./qualified-name.js";
export { computeDrift, computeDriftFromActual, type ComputeDriftOptions, type DriftResult } from "./drift/drift.js";
export type { RenamedFromUse } from "./drift/renamed-from-use.js";
export { classifyDrift, driftAgainstSnapshot } from "./drift/classify.js";
export type { DriftClassification } from "./drift/classify.js";
export { emit } from "./emit/index.js";
// The dialect SQL type for a snapshot column, delegating to the SAME renderer the
// DDL emitters use — see column-type-sql.ts for why it is not a switch at the call site.
export { columnTypeSql } from "./column-type-sql.js";
export { writeMigration } from "./write-migration.js";
export { writeMigrationD1 } from "./write-migration-d1.js";
export { writeMigrationFlyway, withoutFlywayHistory, FLYWAY_HISTORY_TABLE } from "./write-migration-flyway.js";

// Reference-snapshot generation (offline, deterministic).
export {
  serializeSnapshot,
  serializeExpectedSchema,
  parseSnapshot,
  SNAPSHOT_FORMAT_VERSION,
} from "./snapshot/serialize.js";
// Fixed rows: the `rows/` files beside the model, as a script and as a check.
export { isRowsFileError, planRowsMigration, readRows, RowsFileError, verifyRows } from "./rows/index.js";
export type {
  ReadRowsArgs, RecordValue, RowsFile, RowsMigration, RowsMigrationArgs, RowsPlan, RowsQuery,
  RowsRecord, RowsRecords, RowsVerifyResult, VerifyRowsArgs,
} from "./rows/index.js";
export { snapshotChecksum } from "./snapshot/checksum.js";
export { snapshotPath, readSnapshot, writeSnapshot } from "./snapshot/store.js";
export { planOffline, baselineFromMetadata } from "./snapshot/plan.js";
export type { PlanOfflineArgs, PlanOfflineResult } from "./snapshot/plan.js";

// Errors
export {
  BlockedChangesError, SetNullNotNullableError, PrimaryKeyChangeError, DeclaredRenameError,
  ModelRenameError, isModelRenameError,
  DuplicateSqlNameError,
  allowOptionFor, isBlockedChangesError, isPrimaryKeyChangeError, isDeclaredRenameError,
  isDuplicateSqlNameError,
  InvalidCheckNameError,
  isInvalidCheckNameError,
  isFkTargetNotUniqueError,
  isUnknownSchemaConventionsError,
  UnknownSchemaConventionsError,
  InvalidSchemaConventionsError,
  FkTargetNotUniqueError,
  type FkTargetViolation,
} from "./errors.js";
export type { SqlNameCollision, CheckNameProblem } from "./errors.js";

// Migrations run as the role granted `owner` on the database (round 2 design slice 6, part 2).
export {
  ERR_MIGRATE_NOT_OWNER,
  ERR_MIGRATE_OWNER_AMBIGUOUS,
  ERR_MIGRATE_OWNER_PASSWORD_UNSET,
  ERR_MIGRATE_RESOURCES_MIXED,
  MigrationOwnerError,
  assertConnectedAsOwner,
  isMigrationOwnerError,
  migratedResources,
  migrationOwner,
  ownerConnectionUrl,
} from "./owner.js";
export type { MigrationOwner, MigrationOwnerErrorCode, MigrationOwnerOptions } from "./owner.js";
// `meta verify --db` compares the database's roles, grants, schema owners and MAINTAIN with the model (design slice 12).
export {
  ERR_VERIFY_ROLES_RESOURCES_MIXED,
  appendOnlyTablesOf,
  checkRoleDrift,
  expectedRoleEstate,
  roleDriftEstate,
} from "./role-drift.js";
export type { ExpectedRole, ExpectedRoleEstate } from "./role-drift.js";

// Drop+add pairs in one table (or one schema, for tables) that may be a rename — the CLI's
// hint text reads these so the declared rename is offered ahead of the data-losing `--allow`.
export {
  suggestColumnRenames, suggestTableRenames, columnRenameChoices, tableRenameChoices,
  formatRenameFlags, columnRenameDecl, tableRenameDecls, renameConditionText, renameShapeNote, describeRenameChoices, sameSchema,
} from "./diff/rename-suggestions.js";
export type { ColumnRenameSuggestion, TableRenameSuggestion, ModelNames } from "./diff/rename-suggestions.js";

// SqlType helpers (rarely needed but useful for advanced consumers)
export { describeSqlType, isWidening, sqlTypeEquals } from "./sql-type.js";

// Types
export type { SqlType } from "./sql-type.js";
export type {
  SchemaSnapshot, SnapshotMeta,
  TableDescriptor, ColumnDescriptor, IndexDescriptor, FkDescriptor, CheckDescriptor, ColumnDefault,
  ViewDescriptor, ViewChangeReason, FkAction, NameChange,
  Change, ChangeKind, ChangeStatus,
  AllowOptions, AmbiguousChange, AmbiguousTableColumnRename, AmbiguousResolution, AmbiguousCallback,
  DiffResult, DataHazard, DeclaredRename, RenameChoices, EmitResult, Dialect, ExprCanonPath, SchemaAdvisory,
} from "./types.js";
export { DIALECT_POSTGRES, DIALECT_SQLITE, DIALECT_D1, DIALECTS, isSqliteFamily, storedIdentifier } from "./types.js";
export type { DiffArgs } from "./diff/index.js";
export type { EmitOptions } from "./emit/index.js";
export type { WriteMigrationOptions, WriteMigrationResult } from "./write-migration.js";
export type { WriteMigrationD1Options, WriteMigrationD1Result } from "./write-migration-d1.js";
export type { WriteMigrationFlywayOptions, WriteMigrationFlywayResult } from "./write-migration-flyway.js";

// View-body comparison — used by the diff to detect body drift (replace-view).
// View DDL itself is produced by the diff + rendered by each dialect's emitter;
// there is no standalone view-migration emitter (the source-aware-diff / view-diff
// / view-ddl-{postgres,sqlite} stack was folded into the schema-diff path).
export { normalizeViewSql, viewSqlEquals } from "./view-sql-compare.js";
export { isViewRecreateOnly, withoutViewRecreates, viewsNamingRenamedColumns } from "./view-change-reason.js";
// Whether a live Postgres view can be replaced in place is asked of the database, in a
// transaction that is always rolled back. Pass the probe to `diff` on a live plan.
export { postgresViewReplaceProbe } from "./view-replace-probe.js";
export type { ExactViewColumn, ViewReplaceEvidence, ViewReplaceProbe } from "./view-replace.js";
// Postgres's own spelling of an expected CHECK / index expression is asked of the database the
// same way (rolled-back scratch table); the string normaliser covers whatever it cannot answer.
export { postgresExprCanonProbe } from "./expr-canon-probe.js";
export { postgresShadowSchema, canonProbeOverShadow } from "./shadow-canon.js";
export type { ShadowHandle, ShadowOpener } from "./shadow-canon.js";
export type { ShadowCatalog, ShadowSchemaSource } from "./shadow-expected.js";
// Whether a view body selects `*` as a column list: `meta verify` advises against it, and a
// scratch catalog of such a view depends on the declaration order of the columns.
export { viewSelectsStar } from "./view-reads.js";
export type { ExprCanon, ExprCanonProbe, IndexExprCanon } from "./expr-canon.js";
// `baseline --from-db`: record the generated text for an expression the probe proved equal.
export { adoptGeneratedSpelling } from "./snapshot/adopt-generated-spelling.js";

// D1 dialect emitter + safety pass.
// renderD1 is exported directly (unlike renderSqlite/renderPostgres) so
// consumers writing raw wrangler batch scripts can apply the safety pass
// independently without going through emit().
export { withRecordedOrigins } from "./recorded-origins.js";
export { renderD1, renderD1Files } from "./emit/d1.js";
export { applyD1SafetyPass, D1UnsupportedStatementError } from "./emit/d1-safety-pass.js";
export {
  findReferencedRebuilds, D1ReferencedTableRebuildError, D1CyclicForeignKeyError, D1RenamedTableRebuildError,
} from "./emit/d1-fk-refuse.js";
export type { D1RebuildRefusal } from "./emit/d1-fk-refuse.js";

// D1 introspection
export { introspectD1, parseD1Rows, type D1Runner, type IntrospectD1Options } from "./introspect/d1.js";

// Migration-history ledger + ordered transactional apply (postgres/sqlite)
export {
  ensureLedger,
  ledgerExists,
  recordApplied,
  deleteApplied,
  appliedNames,
  appliedRecords,
  recordBaseline,
  baselineRecord,
  BASELINE_NAME,
  MIGRATIONS_TABLE,
  DEFAULT_LEDGER_SCHEMA,
  type LedgerRow,
  type LedgerOptions,
  type LedgerDialect,
} from "./apply/ledger.js";
export {
  applyPending,
  discoverMigrationNames,
  migrationStatus,
  MigrationApplyError,
  rollbackTo,
  type ApplyPendingOptions,
  type ApplyPendingResult,
  type MigrationStatusOptions,
  type MigrationStatusResult,
  type RollbackToOptions,
  type RollbackToResult,
} from "./apply/apply.js";

// Snapshot-integrity: replay migrations and assert == committed snapshot.
export { verifyReplay } from "./verify/replay.js";
export type { VerifyReplayArgs, VerifyReplayResult } from "./verify/replay.js";

// An empty in-process database to replay a committed chain into (#313).
export { openReplayEngine } from "./verify/replay-engine.js";
export type { ReplayEngine } from "./verify/replay-engine.js";

// Wrangler config helpers
export {
  findWranglerConfig,
  parseWranglerConfig,
  resolveD1Binding,
  type D1Binding,
  type WranglerConfig,
} from "./wrangler-config.js";
export { splitSqlStatements, type SplitSqlDialect } from "./sql/split-statements.js";
export { viewFingerprint } from "./view-fingerprint.js";
export {
  findUniqueIndexDuplicates,
  formatUniqueDuplicateError,
  UNIQUE_DUPLICATE_SAMPLE_LIMIT,
  type UniqueIndexDuplicateViolation,
} from "./unique-duplicates.js";
export { splitIndexKeyExpressions, uniqueIndexDuplicateSelectSql } from "./unique-duplicate-sql.js";
