import { resolve as resolvePath } from "node:path";
import { checkRenames } from "../lib/renames-check.js";
import { ENUM_LENGTH_HINT, isEnumLengthRefusal } from "../lib/enum-length-refusal.js";
import { mkdir, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { parseMigrateArgs } from "../lib/args.js";
import { resolveMigrateConfig, MIGRATE_DEFAULT_OUT_DIR } from "../lib/config.js";
import type { DatabaseUrlSource, ResolvedMigrateConfig } from "../lib/config.js";
import { withCommittedOrigins } from "../lib/committed-origins.js";
import { formatMigrateResult, formatMigrateResultToon, type BlockedEntry, type MigrateResultShape, migrateResultToData } from "../lib/output.js";
import { formatMigrateResultJson } from "../lib/output-json.js";
import type { OutputFormat } from "../lib/format.js";
import { emitStructured, narrate, toonEncode } from "../lib/format.js";
import { sql } from "kysely";
import { buildKyselyFromUrl, inferDialect, redactUrl } from "../lib/kysely.js";
import { describeExprCanonPath, shadowSession } from "../lib/shadow.js";
import { OwnerConnectError, ownerDatabaseUrl } from "../lib/migrate-owner.js";
import { log } from "../lib/log.js";
import {
  NO_SCHEMA_SQL, ROWS_FILE_HINT, ROWS_WITHOUT_SNAPSHOT_HINT, d1RowsRecordPath, planFixedRows, readD1RowsRecord,
  withRowsCount, withRowsRecord, withRowsSql, writeD1RowsRecord, writesRows,
} from "../lib/fixed-rows.js";
import { warnUnenforcedFkTargets } from "../lib/fk-target-warning.js";
import { loadMemory, resolveCollection, resolveConfigDir, type Collection } from "@metaobjectsdev/sdk";
import { configNotLoadedWarning, loadMemoryOptionsFrom, loadMetaobjectsConfig, RemovedNamingConfigError, resolveGenConfigDir } from "../lib/load-metaobjects-config.js";
import { collectionLoadOptions } from "../lib/collection-load-options.js";
import { schemaBuildOptions, type SchemaBuildOptions } from "../lib/schema-build-options.js";
import { exclusionNotes, importedOption, migrateScopeMismatch } from "../lib/migrate-scope.js";
import {
  isBlockedChangesError,
  isRowsFileError,
  isPrimaryKeyChangeError,
  isDeclaredRenameError,
  isModelRenameError,
  withRecordedOrigins,
  isDuplicateSqlNameError,
  isInvalidCheckNameError,
  isFkTargetNotUniqueError,
  FkTargetNotUniqueError,
  type FkTargetViolation,
  isUnknownSchemaConventionsError,
  buildExpectedSchemaWithProvenance,
  scopeExpectedSchema,
  scopedDiffInputs,
  introspect,
  diff,
  collectUnmanagedNames,
  carryForwardOutOfScope,
  emit,
  appendOnlyTablesOf,
  writeMigration,
  baselineFromMetadata,
  planOffline,
  snapshotPath,
  readSnapshot,
  writeSnapshot,
  qualifiedDbName,
  renderD1Files,
  writeMigrationD1,
  writeMigrationFlyway,
  introspectD1,
  parseD1Rows,
  withoutFlywayHistory,
  applyPending,
  discoverMigrationNames,
  migrationStatus,
  rollbackTo,
  findWranglerConfig,
  parseWranglerConfig,
  resolveD1Binding,
  type Change,
  type DataHazard,
  type DiffResult,
  type Dialect,
  type D1Binding,
  type EmitResult,
  type RowsMigration,
  type D1Runner,
  type SchemaProvenance,
  type SchemaSnapshot,
  type TableDescriptor,
  postgresViewReplaceProbe,
  postgresExprCanonProbe,
  type ShadowSchemaSource,
  type ExprCanonPath,
  canonProbeOverShadow,
  adoptGeneratedSpelling,
  isMigrationOwnerError,
  findUniqueIndexDuplicates,
  formatUniqueDuplicateError,
} from "@metaobjectsdev/migrate-ts";
import {
  buildWranglerExecuteArgs,
  defaultWranglerRunner,
  type WranglerRunner,
} from "../lib/wrangler.js";
import { buildProjectionViews, type MetaobjectsGenConfig } from "@metaobjectsdev/codegen-ts";
import {
  tokensToAllowOptions, blockedEntriesFor, blockedHintLines, viewRecreateNote,
} from "../lib/allow.js";
import { ambiguousRenames, forgottenRenameText, type RenameEditor } from "../lib/forgotten-renames.js";
import { FAILED_TO_LOAD_METADATA, reportLoadError } from "../lib/load-error.js";
import { decimalPrecisionWarnings } from "../lib/decimal-precision-advisory.js";
import { schemaAdvisoryLines } from "../lib/schema-advisories.js";
import { scanForReferentialActionConflicts } from "../lib/referential-action-advisory.js";
import type { MetaData, MetaRoot } from "@metaobjectsdev/metadata";
import { warnWidenedExtenders } from "../lib/widened-extenders.js";
import { describeError } from "../lib/error-text.js";

/**
 * Print a load failure with everything the loader's ADR-0009 envelope carried — the stable
 * code, the file, the json path, and the loader's own next steps — instead of the bare
 * `err.message` five commands used to print. See `lib/load-error.ts`.
 */


export const MIGRATE_HELP_TEXT = `meta migrate — diff metadata vs live DB; emit migration SQL files

USAGE:
  meta migrate [baseline|apply-pending|status] [flags]

  Rows files in rows/, beside the model, are written into the same migration
  (order statuses, countries, message texts): docs/features/fixed-rows.md.

SUBCOMMANDS:
  baseline             Snapshot an EXISTING database's schema as the reference point
                       (use with --from-db). NOTE: for a brand-new/empty database use
                       the greenfield example below, NOT baseline — an offline baseline
                       records your metadata as already-applied and emits no CREATE TABLE.
  apply-pending        Replay committed migration files against --db (no diff).
                       Provisions a fresh/CI database when the chain BUILDS the
                       schema — 'meta verify --replay' proves that it does. A
                       database adopted via 'baseline --from-db' has no such
                       chain. postgres/sqlite only.
  status               Report which migrations are applied, pending, or ahead in --db
                       (read-only; never creates the ledger table, schema, or SQLite
                       file). Exits 0 when up to date for this code (including when
                       the database is ahead), 1 when behind, tampered, or missing
                       the migrations directory, 2 when no database was given, on a
                       database permission error, or when the dialect/format is
                       unsupported. postgres/sqlite only.

MIGRATE FLAGS:
  --db <url>           DB connection URL (required for live-introspect / --apply / --rollback)
                       Supports: file:, libsql:, postgres:, postgresql:
  --shadow-db <url>    Postgres: a scratch database for the drift comparison. Default: CREATE
                       DATABASE on the --db server (dropped afterwards), else the temp-object
                       probe on the target. Also SHADOW_DATABASE_URL / migrate.shadowDatabaseUrl.
  --dialect sqlite|postgres|d1
                       Optional dialect override (auto-detected from URL scheme)
  --migration-format default|flyway
                       Migration file layout (default: default). 'flyway' emits
                       V<N>__<slug>.sql + U<N>__<slug>.sql for a Flyway runner;
                       --apply/apply-pending/--rollback are refused under it
                       because Flyway owns apply and flyway_schema_history.
                       Also settable once as migrate.format in
                       .metaobjects/config.json.
  --out-dir <path>     Migration directory (default: ./.metaobjects/migrations;
                       flyway: src/main/resources/db/migration)
  --slug <name>        Required to WRITE a migration (not for --dry-run) (e.g., --slug add-user-shipping)
  --allow <csv>        Comma-separated destructive-change permissions:
                       drop-column,drop-table,type-change,drop-index,drop-fk,
                       drop-check,drop-view,drop-view-cascade,drop-column-read-by-view,
                       adopt-view,nullable-to-not-null,drop-identity-default,
                       drop-unmanaged,drop-comment
                       drop-column DELETES the column and every value in it. If
                       the column was RENAMED, record the old name in the model
                       with @renamedFrom instead: it keeps the data, and the
                       refusal prints the line to add.
                       drop-column:<schema.table.column> and
                       drop-table:<schema.table> permit that one drop only
                       (the schema is public when there is none).
                       drop-unmanaged permits dropping a table/view the committed
                       snapshot never contained — one this toolchain never managed.
                       Without it that drop is refused, because the migration it
                       writes cannot replay against a database where the object
                       never existed.
  --on-ambiguous abort|rename|drop-add
                       Deprecated, use @renamedFrom in the model. How to handle
                       ambiguous renames (default: abort)
  --rename-table [schema.]old_table=new_table
                       Deprecated, use @renamedFrom in the model.
                       Declare a table rename using database table names (repeatable).
                       Resolves the drop+create as ALTER TABLE ... RENAME TO whatever
                       the rename heuristic makes of the names; refused if no such
                       pair is pending.
  --rename-column [schema.]table.old_column=new_column
                       Deprecated, use @renamedFrom in the model.
                       Declare a column rename using database table and column names
                       (repeatable); keeps the column's data. 'table' is the target
                       database table name (the NEW database table name when the
                       table is renamed in the same run; pass --rename-table before
                       --rename-column). The column's type, nullability and default
                       must not change in the same run.
  --from-db            Introspect live DB instead of using the committed snapshot
  --apply              Run pending migration files against the DB after writing
  --rollback <target>  Roll back applied migrations newer than <target>
  --d1 <binding>       D1 binding name from wrangler.toml (only with --dialect d1)
  --remote             Target remote D1 instead of local (only with --dialect d1)
  --yes                Skip the --remote --apply confirmation pause
  --dry-run            Print the SQL, don't write (json/toon: in the document's sql field)
  --help, -h           Print this help

EXAMPLES:
  # New project — create tables in a fresh database (introspect → diff → CREATE TABLE → apply):
  meta migrate --from-db --db file:dev.sqlite --dialect sqlite --slug init --apply
  # Later — add a schema change and apply it:
  meta migrate --db file:dev.sqlite --dialect sqlite --slug add-users --apply
  meta migrate --db postgresql://localhost/mydb --slug add-index --apply
  # Adopt an existing database — snapshot its current schema first:
  meta migrate baseline --from-db --db postgresql://localhost/mydb
  # Provision a fresh/CI database from the committed migration files:
  meta migrate apply-pending --db postgresql://localhost/mydb
  # Check migration status against a database (read-only):
  meta migrate status --db postgresql://localhost/mydb
`;

/** Shared load-error prefixes for `meta migrate` subcommands (derived from `FAILED_TO_LOAD_METADATA`). */
const MIGRATE_LOAD_ERROR_PREFIX = `migrate: ${FAILED_TO_LOAD_METADATA}`;
const MIGRATE_BASELINE_LOAD_ERROR_PREFIX = `migrate baseline: ${FAILED_TO_LOAD_METADATA}`;

/** Flyway's conventional migrations location for a JVM project (#192). */
const FLYWAY_DEFAULT_OUT_DIR = "src/main/resources/db/migration";

/**
 * Resolve the migration output dir for the active format. Mirrors the D1 path's
 * shape: an explicit --out-dir always wins; otherwise each adapter falls back to
 * its own ecosystem convention rather than the homegrown default.
 */
function resolveFormatOutDir(config: ResolvedMigrateConfig, metaRoot: string): string {
  const isDefaultOutDir = config.outDir === MIGRATE_DEFAULT_OUT_DIR;
  if (config.format === "flyway" && isDefaultOutDir) {
    return resolvePath(metaRoot, FLYWAY_DEFAULT_OUT_DIR);
  }
  return resolvePath(metaRoot, config.outDir);
}

/**
 * D1's OWN directory convention — `--out-dir` > `wrangler.toml`'s
 * `migrations_dir` > `"migrations"` — kept apart from `resolveFormatOutDir`
 * because the middle term is not knowable until a wrangler binding has been
 * resolved (`runD1Migrate` step 1), while every other dialect can answer
 * immediately from `config` alone.
 */
function resolveD1OutDir(
  config: ResolvedMigrateConfig,
  metaRoot: string,
  migrationsDirHint: string | undefined,
): string {
  const isDefaultOutDir = config.outDir === MIGRATE_DEFAULT_OUT_DIR;
  return resolvePath(metaRoot, isDefaultOutDir ? (migrationsDirHint ?? "migrations") : config.outDir);
}

/**
 * Say so when the migrations directory this run will use is NOT the one sitting
 * in the working directory.
 *
 * `metaRoot` is now the discovered project root rather than ambient cwd, and the
 * migrations directory follows it. That is the right call — the ledger belongs
 * with the config that declares it — but it is a behaviour change for the two
 * subcommands that load no metadata at all: `apply-pending` and `--rollback`
 * used cwd unconditionally, so a subdirectory holding `.metaobjects/migrations`
 * under a project root that also has one now replays the ROOT's ledger.
 * Replaying somebody else's migration history silently is the worst outcome
 * available here, so it is announced.
 *
 * Conditioned on the local directory EXISTING, so the ordinary case — a run from
 * anywhere inside a project with one ledger at its root — says nothing.
 * `--out-dir` (and a `migrate.outDir` in the config) is honoured: the caller
 * must pass the directory THIS run will actually WRITE to, never a default
 * that was overridden — a deliberate redirection is compared, not a stale
 * guess. That answer comes from **two** call sites, because there are two
 * directory conventions: every dialect but d1 resolves via
 * `resolveFormatOutDir` before the format/dialect dispatch below; d1 has its
 * own convention (`resolveD1OutDir`, wrangler.toml's `migrations_dir`) that is
 * unknowable until its binding resolves, so it calls this again for itself
 * from inside `runD1Migrate`, once that binding is in hand.
 */
function warnIfLedgerRelocated(cwd: string, resolvedOutDir: string): void {
  const local = resolvePath(cwd, MIGRATE_DEFAULT_OUT_DIR);
  if (resolvedOutDir === local || !existsSync(local)) return;
  log.warn(
    `migrate: using the migrations directory ${resolvedOutDir}, not the ${local} ` +
      `in this working directory — the ledger belongs to the project root that declares it. ` +
      `Pass --out-dir ${local} to use the local one.`,
  );
}

/**
 * Report what this run did not govern — what a declared `migrate.scope` left out, and
 * what a DEPENDENCY owns (wording: `exclusionNotes`).
 *
 * STDOUT in text format, STDERR otherwise. `--format json` / `--format toon` put a
 * single machine-readable document on stdout, and a prose line ahead of it breaks
 * `| jq` outright — the same split `emitStructuredError` makes just below.
 * Routed to stderr rather than dropped, because the non-TTY default format is toon
 * (`resolveFormat`): suppressing it outright would silence the note for every
 * piped and CI run, which is most of them.
 */
function logOutOfScope(
  names: readonly string[],
  fromDependencies: readonly string[],
  fmt: OutputFormat,
): void {
  for (const msg of exclusionNotes("migrate", names, fromDependencies)) narrate(fmt, msg);
}

/**
 * End a migrate path that reports in prose. Text format prints the lines on stdout as it
 * always has. A structured format sends the same lines to STDERR and puts exactly ONE
 * document on stdout — `doc` — so `--format json | jq` always has something to parse
 * and never a sentence in front of it (the rule `logOutOfScope` states above).
 */
function finishMigrate(fmt: OutputFormat, lines: readonly string[], doc: Record<string, unknown>): void {
  for (const line of lines) narrate(fmt, line);
  if (fmt !== "text") emitStructured(doc, fmt);
}

/** The result fields both the offline and the d1 pipeline report when they have none of their own. */
function migrateResultDefaults(dryRun: boolean): Pick<MigrateResultShape, "blocked" | "writtenPaths" | "dryRun"> {
  return { blocked: [], writtenPaths: [], dryRun };
}

/** `viewRecreateNote` as the `notes` list a result carries: empty when there is nothing to say. */
function viewRecreateNotes(changes: Change[]): string[] {
  const note = viewRecreateNote(changes);
  return note === undefined ? [] : [note];
}

/** A result's notes as prose lines, for the paths that report through `finishMigrate`. */
function narratedNotes(notes: readonly string[]): string[] {
  return notes.map((n) => `migrate: ${n}`);
}

/** The `-- UP -- / -- DOWN --` preview a dry run prints in text format. */
function sqlPreview(sql: { up: string; down: string }): string {
  return `-- UP --\n${sql.up}\n\n-- DOWN --\n${sql.down}`;
}

/**
 * Warn about each foreign key whose two sides declare relationships that disagree on its
 * referential action — the parent's is overridden, and the DDL this run writes carries the
 * child's. Advisory: it never changes the exit code, and a scan that throws is dropped
 * (the schema build itself reports anything wrong with the model).
 */
function warnReferentialActionConflicts(metadata: MetaData, collection: Collection, schema: SchemaBuildOptions): void {
  let findings;
  try {
    findings = scanForReferentialActionConflicts(metadata, { skip: collection.imported, schema });
  } catch {
    return;
  }
  for (const f of findings) log.warn(`migrate: ${f.message}`);
}

/** W4 (ADR-0019 Amendment 1): warn once per wide decimal on a dialect that keeps 15 digits. */
function warnDecimalPrecision(metadata: MetaData, collection: Collection, dialect: string): void {
  for (const w of decimalPrecisionWarnings(metadata, dialect, { skip: collection.imported })) {
    log.warn(`migrate: ${w}`);
  }
}

/** Emit a structured error on stdout (not stderr) in the active format, per axi. */
function emitStructuredError(error: string, hint: string, fmt: OutputFormat): void {
  const payload = { error, hint };
  if (fmt === "json") {
    log.info(JSON.stringify(payload, null, 2));
  } else if (fmt === "toon") {
    log.info(toonEncode(payload));
  }
  // text format: errors go to stderr via log.error() — the caller handles that path
}

/**
 * The refusal for a `migrate.scope` that matches nothing, as all three of migrate's
 * pipelines (online, offline, D1) issue it.
 *
 * Returns the exit code to return, or `undefined` when there is nothing to refuse.
 * Three byte-identical copies of the report-and-exit differed only in a local
 * variable name; the hint string and the exit code are one decision, recorded once
 * — a configuration error, so exit 2.
 */
function refuseScopeMismatch(
  collection: Collection,
  provenance: () => SchemaProvenance,
  fmt: OutputFormat,
): number | undefined {
  const mismatch = migrateScopeMismatch(collection, provenance);
  if (mismatch === undefined) return undefined;
  log.error(`migrate: ${mismatch}`);
  emitStructuredError(`migrate: ${mismatch}`, "fix or remove migrate.scope in .metaobjects/config.json", fmt);
  return 2;
}

/**
 * Sentinel thrown by sub-functions that have already emitted a structured error
 * via emitStructuredError(). The top-level catch in migrateCommand re-throws
 * this as-is without double-emitting.
 */
class AlreadyEmittedError extends Error {
  constructor(public readonly exitCode: number) {
    super("already-emitted");
  }
}

/** The rename settings this run uses that `@renamedFrom` replaces, as the person wrote them. */
function deprecatedRenameFlags(config: ResolvedMigrateConfig): string[] {
  return [
    ...new Set(config.renames.map((r) => `--rename-${r.kind}`)),
    ...(config.onAmbiguous !== "abort" ? ["--on-ambiguous"] : []),
  ];
}

/** What the printed `@renamedFrom` line is built from. */
function renameEditor(root: MetaRoot, collection: Collection): RenameEditor {
  return { root, ownFiles: collection.ownFiles, baseDir: collection.configDir };
}

/**
 * FKs whose target is not a unique key, on tables this run does not govern (imported, or
 * outside migrate.scope). This project never emits them, so they are reported, not refused.
 */
function warnUngovernedFkTargets(violations: readonly FkTargetViolation[] | undefined): void {
  if (violations === undefined || violations.length === 0) return;
  log.warn(`migrate: ${new FkTargetNotUniqueError([...violations]).message}`);
  log.warn(`migrate: the table(s) holding ${violations.length === 1 ? "that foreign key are" : "those foreign keys are"} not governed by this run (imported, or outside migrate.scope), so nothing is refused.`);
}

/**
 * The report-and-exit for an engine refusal whose message the engine already made
 * actionable — the sibling of `refuseScopeMismatch` above, which is the same decision
 * for scope. The engine's guards (`isPrimaryKeyChangeError` et al.) narrow at the catch
 * site; only the hint varies by refusal, so each hint is written once.
 */
function refuseEngineError(err: Error, hint: string, fmt: OutputFormat): number {
  log.error(`migrate: ${err.message}`);
  emitStructuredError(`migrate: ${err.message}`, hint, fmt);
  return 1;
}

/**
 * The refusal for a foreign key onto a non-unique target. A text run drops every hint, and this
 * one carries the off switch (`migrate.foreignKeyTargets`), which nothing else would tell a person
 * whose database already holds the unique index by hand, so it is printed for text runs too.
 */
function refuseFkTargetError(err: Error, fmt: OutputFormat): number {
  const rc = refuseEngineError(err, FK_TARGET_NOT_UNIQUE_HINT, fmt);
  if (fmt === "text") log.error(`migrate: ${FK_TARGET_NOT_UNIQUE_HINT}`);
  return rc;
}

const SCHEMA_CONVENTIONS_HINT =
  "set migrate.conventions in .metaobjects/config.json to one of the presets, or supply your own conventions from metaobjects.config.ts";

/**
 * The project's schema settings (`migrate.conventions`, a conventions object from
 * `metaobjects.config.ts`, `migrate.checks`), or exit 2 after naming the config error: a
 * preset this version does not ship, or a conventions object missing a member.
 */
function resolveSchemaBuild(
  collection: Collection,
  genConfig: MetaobjectsGenConfig | undefined,
  fmt: OutputFormat,
): SchemaBuildOptions | number {
  try {
    return schemaBuildOptions(collection, genConfig);
  } catch (err) {
    if (!isUnknownSchemaConventionsError(err)) throw err;
    refuseEngineError(err, SCHEMA_CONVENTIONS_HINT, fmt);
    return 2;
  }
}

const PK_CHANGE_HINT =
  "align the primary key manually, or reconcile the metadata identity to match the live table";
const DUPLICATE_SQL_NAME_HINT =
  "rename one of the colliding declarations; an index's database name is its identity.secondary / index.lookup name, not prefixed with its table";
const DUPLICATE_FK_NAME_HINT =
  "give one of the colliding identity.reference declarations an explicit @constraintName";
const CHECK_NAME_HINT =
  "give each constraint on a table its own @constraintName, at most 63 bytes";
const FK_TARGET_NOT_UNIQUE_HINT =
  "declare an identity.secondary on the target entity with exactly the referenced fields, or reference its primary key; " +
  "if the database already holds a unique index there that the metadata does not declare, set migrate.foreignKeyTargets to \"warn\" in .metaobjects/config.json";
const MODEL_RENAME_HINT =
  "correct the @renamedFrom entry the message names, then run the same command again";
const DECLARED_RENAME_HINT =
  "fix or remove the --rename-table / --rename-column flag; both take database table and column names (for --rename-column, use the table's new database name when the table is renamed in the same run)";

type DeclaredRenameRefusal = Error & { suggestedFlag?: string };

function declaredRenameHint({ suggestedFlag }: DeclaredRenameRefusal): string {
  return suggestedFlag !== undefined
    ? `Replace the failing rename flag with ${suggestedFlag} and keep your other rename flags`
    : DECLARED_RENAME_HINT;
}

function refuseDeclaredRenameError(
  err: DeclaredRenameRefusal,
  renameCount: number,
  fmt: OutputFormat,
): number {
  const hint = declaredRenameHint(err);
  const rc = refuseEngineError(err, hint, fmt);
  if (fmt === "text" && err.suggestedFlag !== undefined && renameCount > 1) {
    log.error(`migrate: ${hint}`);
  }
  return rc;
}

/** Print what a rename in the model leaves for a person to do (`checkRenames`), one warning each. */
function warnRenames(root: MetaRoot, collection: Collection): string[] {
  const messages = checkRenames(root, collection.rulesSettings).map((d) => d.message);
  for (const m of messages) log.warn(`migrate: ${m}`);
  return messages;
}

/** Print the diff's advice that is not drift (`schemaAdvisoryLines`), one warning each. */
function warnAdvisories(advisories: DiffResult["advisories"] | undefined): string[] {
  const lines = schemaAdvisoryLines(advisories);
  for (const w of lines) log.warn(`migrate: ${w}`);
  return lines;
}

/**
 * Warn about changes that apply to an empty table and fail on a populated one. Warn, not
 * refuse: the diff cannot see rows, and a new required column on an empty table is fine.
 * The Postgres migration file carries the same warning, with the preparation step, above
 * the statement.
 */
function warnDataHazards(hazards: readonly DataHazard[]): string[] {
  const warnings = hazards.map((h) => {
    const t = h.schema !== undefined ? `${h.schema}.${h.table}` : h.table;
    switch (h.kind) {
      case "add-required-column":
        return `${t}.${h.column} is added NOT NULL with no default — fails if ${t} has rows. `
          + `Give the field a @default, or add it optional, backfill, then make it required.`;
      case "set-not-null":
        return `${t}.${h.column} becomes NOT NULL — fails if any row holds NULL. Backfill it first.`;
      case "add-check":
        return `CHECK ${h.check} is added to ${t} — fails if any existing row violates `
          + `(${h.expression}). Fix those rows first.`;
      case "add-unique-index":
        return `UNIQUE index ${h.index} is added to ${t}${h.where !== undefined ? ` (WHERE ${h.where})` : ""} — `
          + `fails if existing rows have duplicate keys. Deduplicate them first.`;
    }
  });
  for (const w of warnings) log.warn(`migrate: ${w}`);
  return warnings;
}

/**
 * The command that actually creates tables in a fresh/empty database. This is the
 * correct first step for a brand-new project — it introspects the (empty) DB, diffs
 * metadata against it to produce every CREATE TABLE, and applies them. Offline
 * `baseline` is NOT this: it records the desired schema as already-applied and emits
 * no DDL (launch-blocker B1).
 */
function greenfieldCreateCmd(dialect: string | undefined): string {
  const d = dialect ?? "sqlite";
  return `meta migrate --from-db --db <url> --dialect ${d} --slug init --apply`;
}

/** The command to adopt a database that already exists (snapshot its live schema). */
function adoptExistingDbCmd(): string {
  return "meta migrate baseline --from-db --db <url>";
}

/** Shared `emitStructuredError` detail — points at the greenfield-create and
 *  adopt-existing commands. Used by the empty-DB refusal and the no-snapshot hint. */
function nextStepsDetail(dialect: string | undefined): string {
  return `run \`${greenfieldCreateCmd(dialect)}\` to create tables, or \`${adoptExistingDbCmd()}\` to adopt an existing database`;
}

/** Table count of the target DB, or undefined when it can't be reached/introspected
 *  (any failure ⇒ unknown ⇒ never block; the caller warns instead of refusing). Under the
 *  flyway format Flyway's own history table is not counted: a database that holds only that
 *  table has none of the project's tables. */
async function countLiveTables(
  url: string,
  dialect: ResolvedMigrateConfig["dialect"],
  format: ResolvedMigrateConfig["format"],
): Promise<number | undefined> {
  try {
    const kysely = await buildKyselyFromUrl(url, dialect);
    try {
      const live = await introspect(kysely.db, kysely.dialect);
      return (format === "flyway" ? withoutFlywayHistory(live) : live).tables.length;
    } finally {
      await kysely.close();
    }
  } catch {
    return undefined;
  }
}

function summarizeChanges(changes: Change[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const c of changes) {
    counts[c.kind] = (counts[c.kind] ?? 0) + 1;
  }
  return counts;
}

/**
 * The qualified names of tables/views/constraints this diff proposes to DROP that
 * the committed snapshot never contained — i.e. objects this toolchain never
 * managed (#313).
 *
 * FAILS OPEN. No snapshot on disk, or one that cannot be read, yields an empty list:
 * a project that has never generated one is not in an error state, and refusing there
 * would break the first `meta migrate` of every greenfield project. A parse failure is
 * migrate's own error to raise elsewhere, with its own message, not a silent refusal
 * here.
 *
 * Table/view names come from `qualifiedDbName` and nothing else. Three independent
 * sets already have to agree on this spelling — the diff's identity maps, the
 * `@unmanaged` exclusion set, and the out-of-scope set — and a fourth encoding of
 * "absent schema means public" would silently un-guard every object it disagreed
 * about.
 *
 * `drop-fk`/`drop-check`/constraint-backed `drop-index` are checked at the
 * CONSTRAINT grain, not just the table's: the emitter's `IF EXISTS` on the
 * enclosing `ALTER TABLE` (the SQL half of this same #313 gap) only stops the
 * replay from failing outright — it says nothing about whether AUTHORING the
 * drop was ever supposed to be permission-free. A table can be fully managed
 * while carrying a constraint another tool added directly against the live
 * database; that constraint's name is absent from the snapshotted table's own
 * `foreignKeys`/`checks`/`indexes`, exactly like a whole unmanaged table is
 * absent from `snapshot.tables`.
 */
async function snapshotAbsentDrops(changes: Change[], snapPath: string): Promise<string[]> {
  let snapshot: SchemaSnapshot | null;
  try {
    snapshot = await readSnapshot(snapPath);
  } catch {
    return [];
  }
  if (snapshot === null) return [];

  const managedTables = new Map<string, TableDescriptor>();
  for (const t of snapshot.tables) managedTables.set(qualifiedDbName(t), t);
  const managedViews = new Set<string>();
  for (const v of snapshot.views) managedViews.add(qualifiedDbName(v));

  const absent: string[] = [];
  for (const c of changes) {
    if (c.kind === "drop-table") {
      const name = qualifiedDbName({ name: c.table, schema: c.schema });
      if (!managedTables.has(name)) absent.push(name);
    } else if (c.kind === "drop-view") {
      const name = qualifiedDbName({ name: c.view, schema: c.schema });
      if (!managedViews.has(name)) absent.push(name);
    } else if (c.kind === "drop-fk" || c.kind === "drop-check" || c.kind === "drop-index") {
      const tableName = qualifiedDbName({ name: c.table, schema: c.schema });
      const table = managedTables.get(tableName);
      const constraintName = c.kind === "drop-fk" ? c.fk : c.kind === "drop-check" ? c.check : c.index;
      const recorded =
        c.kind === "drop-fk" ? table?.foreignKeys
        : c.kind === "drop-check" ? table?.checks
        : table?.indexes;
      if (recorded === undefined || !recorded.some((d) => d.name === constraintName)) {
        absent.push(`${tableName}.${constraintName}`);
      }
    }
  }
  return absent;
}

/** Report blocked changes on stderr: the possible renames first, then one hint per change. */
function logBlocked(entries: readonly BlockedEntry[]): void {
  const renames = entries.flatMap((e) => e.rename ?? []);
  if (renames.length > 0) log.block(forgottenRenameText(renames));
  const others = entries.filter((e) => e.rename === undefined);
  if (others.length === 0) return;
  log.error(`migrate: ${others.length} destructive change(s) blocked; nothing written`);
  for (const e of others) for (const l of blockedHintLines(e)) log.error(`migrate:   ${l}`);
}

/** The changes this run refuses: those that need a permission, and each unanswered rename. */
function refusedChanges(result: DiffResult, unresolved: readonly Change[]): Change[] {
  return [...new Set([...unresolved, ...result.blocked])];
}

export async function migrateCommand(
  args: string[],
  cwd: string,
  /** Injectable wrangler runner — tests pass a mock; production uses the default. */
  wranglerRunner?: WranglerRunner,
  fmt: OutputFormat = "text",
): Promise<number> {
  // Intercept --help / -h before parseMigrateArgs (parseArgs strict mode rejects them).
  if (args.includes("--help") || args.includes("-h")) {
    log.info(MIGRATE_HELP_TEXT);
    return 0;
  }

  let flags;
  try {
    flags = parseMigrateArgs(args);
  } catch (err) {
    const msg = describeError(err);
    log.error(`migrate: ${msg}`);
    emitStructuredError(`migrate: ${msg}`, "run `meta migrate --help` for usage", fmt);
    return 2;
  }

  // The project root is the directory whose `.metaobjects/config.json` governs
  // this run — the same directory `resolveCollection` resolves the metadata
  // from, found the same way (design §4.6.1: "Per-port generator config is then
  // read from that same directory"). Everything below is relative to it: the
  // `.metaobjects/config.json` operational block and its `naming` (ADR-0058), the
  // migrations `outDir`, `wrangler.toml` discovery.
  //
  // Read from ambient cwd instead, as this did, they DIVERGE the moment the two
  // differ: run `meta migrate` from a subdirectory of a project whose root
  // declares literal column naming and the metadata resolves from the ancestor
  // while the rule silently defaults to snake_case — emitting a migration that
  // renames every column. Newly reachable, too: before metadata
  // sources were resolvable that invocation just failed with "no metaobjects/
  // found".
  //
  // `resolveConfigDir` rather than `resolveCollection` deliberately: this must
  // not require metadata to EXIST. `migrate apply-pending` and `--rollback`
  // replay committed SQL and load no metadata at all, and making them fail on a
  // project with no model would be a regression. It is the SAME walk
  // `resolveCollection` runs (one exported definition in the sdk's
  // `discovery.ts`, not two that agree by construction), so the directory this
  // resolves and the directory the metadata comes from cannot diverge.
  const metaRoot = await resolveConfigDir(cwd);
  // `metaobjects.config.ts` is the one thing here NOT governed by that walk. It
  // answers a different question from `.metaobjects/config.json` (design §4.6 —
  // per-port "how is code generated here?" versus port-neutral "where does metadata
  // come from?"), and in a Maven- or pip-rooted monorepo the two legitimately sit in
  // different directories. Reading it from `metaRoot` there silently drops the
  // providers and libraries a package declares (#326). Nearest wins, so a subdirectory declaring nothing
  // still walks up to the project root's config; identical to `metaRoot` in every
  // `meta init` project, where the two files sit together.
  const genRoot = resolveGenConfigDir(cwd, metaRoot);
  let config = await resolveMigrateConfig(flags, metaRoot);
  for (const flag of deprecatedRenameFlags(config)) {
    log.warn(`migrate: ${flag} is deprecated and still works. Record the rename in the model with `
      + `@renamedFrom instead: it then applies to every database, not only to this run.`);
  }
  // `resolveFormatOutDir`, not `resolvePath(metaRoot, config.outDir)`: under
  // `--migration-format flyway` with a default outDir the run writes to
  // Flyway's conventional location instead, so the unredirected path names a
  // directory this invocation will never touch.
  //
  // Skipped for a plain `--dialect d1` run (format !== flyway): d1 resolves
  // its OWN directory from wrangler.toml, unknowable until its binding
  // resolves, so it issues this warning for itself from inside
  // `runD1Migrate` instead — `resolveFormatOutDir` here would name the
  // Kysely-path default, a directory that run never writes to. A d1 +
  // `--migration-format flyway` run is refused just below before either
  // directory is ever touched, so THAT combination still wants this one.
  if (config.dialect !== "d1" || config.format === "flyway") {
    warnIfLedgerRelocated(cwd, resolveFormatOutDir(config, metaRoot));
  }

  try {
  // #192 — Flyway owns apply + history (flyway_schema_history). We generate the
  // migration; applying it is Flyway's job. Refuse at generation time rather than
  // emitting something that would desync its history table (the #226/#241/#258
  // detect-and-refuse posture).
  if (config.format === "flyway") {
    if (config.dialect === "d1") {
      log.error(`migrate: --migration-format flyway is not supported for dialect 'd1' (d1 has its own wrangler migrations layout)`);
      emitStructuredError(
        `migrate: --migration-format flyway is not supported for dialect 'd1'`,
        "drop --migration-format flyway for d1 — wrangler owns the migrations layout",
        fmt,
      );
      return 2;
    }
    if (config.apply) {
      log.error(`migrate: --apply is not supported with --migration-format flyway — run 'flyway migrate' to apply`);
      emitStructuredError(
        `migrate: --apply is not supported with --migration-format flyway`,
        "run 'flyway migrate' to apply — applying behind Flyway desyncs flyway_schema_history",
        fmt,
      );
      return 2;
    }
    if (config.applyPending) {
      log.error(`migrate apply-pending is not supported with --migration-format flyway — run 'flyway migrate' to replay`);
      emitStructuredError(
        `migrate apply-pending is not supported with --migration-format flyway`,
        "run 'flyway migrate' to replay committed migrations",
        fmt,
      );
      return 2;
    }
    if (config.status) {
      log.error(`migrate status is not supported with --migration-format flyway — run 'flyway validate' to check migration status`);
      emitStructuredError(
        `migrate status is not supported with --migration-format flyway`,
        "run 'flyway validate' to check migration status",
        fmt,
      );
      return 2;
    }
    if (config.rollback !== undefined) {
      log.error(`migrate: --rollback is not supported with --migration-format flyway — use 'flyway undo' (Teams) or roll forward`);
      emitStructuredError(
        `migrate: --rollback is not supported with --migration-format flyway`,
        "use 'flyway undo' (Flyway Teams) or roll forward — the metaobjects ledger does not exist on a Flyway-managed DB",
        fmt,
      );
      return 2;
    }
  }

  if (config.dialect === "d1") {
    if (config.baseline) {
      log.error(`migrate baseline is not supported for dialect 'd1' (snapshots are a postgres/sqlite concept)`);
      emitStructuredError(
        `migrate baseline is not supported for dialect 'd1'`,
        "drop 'baseline' for d1 — snapshots are a postgres/sqlite concept",
        fmt,
      );
      return 2;
    }
    if (config.applyPending) {
      log.error(`migrate apply-pending is not supported for dialect 'd1' — use 'wrangler d1 migrations apply' to replay committed migrations`);
      emitStructuredError(
        `migrate apply-pending is not supported for dialect 'd1'`,
        "use 'wrangler d1 migrations apply' to replay committed migrations for d1",
        fmt,
      );
      return 2;
    }
    if (config.status) {
      log.error(`migrate status is not supported for dialect 'd1' — use 'wrangler d1 migrations list' to check migration status`);
      emitStructuredError(
        `migrate status is not supported for dialect 'd1'`,
        "use 'wrangler d1 migrations list' to check migration status for d1",
        fmt,
      );
      return 2;
    }
    if (config.databaseUrl !== undefined) {
      log.error(`migrate: --db / DATABASE_URL is not used for dialect 'd1' — wrangler.toml owns connection`);
      emitStructuredError(
        `migrate: --db / DATABASE_URL is not used for dialect 'd1'`,
        "remove --db / DATABASE_URL for d1 — wrangler.toml owns the connection",
        fmt,
      );
      return 2;
    }
    if (config.rollback !== undefined) {
      log.error(`migrate: --rollback is not supported for dialect 'd1' (use 'wrangler d1 migrations' tooling)`);
      emitStructuredError(
        `migrate: --rollback is not supported for dialect 'd1'`,
        "use 'wrangler d1 migrations' tooling to roll back d1",
        fmt,
      );
      return 2;
    }
    return await runD1Migrate(config, metaRoot, cwd, wranglerRunner ?? defaultWranglerRunner, fmt);
  }

  // Every subcommand below that connects runs as the role granted `owner` on the database
  // (round 2 design slice 6, part 2): the address gets the owner's login, and the login is
  // checked on the server, once, before any of them starts.
  const connects =
    config.baseline ||
    config.applyPending ||
    config.status ||
    config.fromDb ||
    config.apply ||
    config.rollback !== undefined;
  if (connects && config.databaseUrl !== undefined) {
    try {
      const { url, owner } = await ownerDatabaseUrl(config.databaseUrl, config.dialect, metaRoot, genRoot);
      if (owner !== undefined) {
        narrate(fmt, `migrate: connecting as "${owner.login}", the role granted owner on ${owner.resource.resolutionKey()}`);
        config = { ...config, databaseUrl: url };
      }
    } catch (err) {
      if (isMigrationOwnerError(err)) {
        log.error(`migrate: ${err.message}`);
        emitStructuredError(`migrate: ${err.message}`, err.hint, fmt);
        return 2;
      }
      if (err instanceof OwnerConnectError) {
        log.error(`migrate: ${err.message}`);
        emitStructuredError(`migrate: ${err.message}`, "check the owner's password and that the provisioning step created its role", fmt);
        return 2;
      }
      reportLoadError(log, FAILED_TO_LOAD_METADATA, err);
      return 1;
    }
  }

  // `migrate baseline` — seed the committed reference snapshot, emit no migration.
  if (config.baseline) {
    return await runBaseline(config, metaRoot, fmt, genRoot);
  }

  // `migrate apply-pending` — replay committed migration files; no diff, no metadata load.
  if (config.applyPending) {
    return await runApplyPending(config, metaRoot, fmt);
  }

  // `migrate status` — read-only comparison of committed migration files against the ledger.
  if (config.status) {
    return await runStatus(config, metaRoot, fmt);
  }

  // Default = offline snapshot generation. The live-introspection path runs only
  // when explicitly requested via --from-db, when --apply needs a connection, or
  // for --rollback (which runs hand-authored down.sql against the live DB).
  if (!config.fromDb && !config.apply && config.rollback === undefined) {
    // The scratch database is one side of a comparison with a live database, which this
    // path never reads; a --shadow-db it silently ignored would read as a clean comparison.
    if (flags.shadowDb !== undefined) {
      log.error(`migrate: --shadow-db needs --from-db (or --apply): without it migrate compares the metadata with the committed snapshot and reads no database`);
      emitStructuredError("migrate: --shadow-db needs --from-db", "re-run with --from-db to compare the metadata with the database", fmt);
      return 2;
    }
    return await runOfflineGenerate(config, metaRoot, fmt, genRoot);
  }

  if (config.databaseUrl === undefined) {
    log.error(`migrate: --db <url> required (or set DATABASE_URL, or add migrate.databaseUrl to .metaobjects/config.json)`);
    emitStructuredError(
      `migrate: --db <url> required`,
      "pass --db <url>, set DATABASE_URL, or add migrate.databaseUrl to .metaobjects/config.json",
      fmt,
    );
    return 2;
  }

  // --rollback short-circuits the diff/emit pipeline: it runs the down.sql of
  // every applied migration NEWER than <target> (target retained), in reverse
  // order, ledger-tracked + advisory-locked. postgres/sqlite only.
  if (config.rollback !== undefined) {
    return await runRollback(config, metaRoot, fmt);
  }

  // Best-effort load of metaobjects.config.ts to pick up consumer-supplied
  // providers. Column naming is not read here: it is `naming` in
  // `.metaobjects/config.json`, set on the loaded root (ADR-0058).
  let postgresLoadOptions: ReturnType<typeof loadMemoryOptionsFrom> = {};
  let postgresGenConfig: MetaobjectsGenConfig | undefined;
  try {
    postgresGenConfig = await loadMetaobjectsConfig(genRoot);
    postgresLoadOptions = loadMemoryOptionsFrom(postgresGenConfig);
  } catch (e) {
    if (e instanceof RemovedNamingConfigError) {
      log.error(e.message);
      return 2;
    }
    const warning = configNotLoadedWarning(genRoot, e, "migrate");
    if (warning !== undefined) log.warn(warning);
    postgresLoadOptions = {};
  }

  // Discovery and load are two separate failure modes, kept in separate try blocks
  // (the `meta gen` pattern): a broad catch around both reports a genuine ParseError
  // as "no metadata found", masking the real failure. `resolveCollection` raises
  // ERR_COLLECTION_NOT_FOUND with its own message — the same exit 2 the hand-rolled
  // ENOENT sniff used to produce.
  let collection;
  try {
    collection = await resolveCollection(metaRoot);
  } catch (err) {
    log.error(describeError(err));
    return 2;
  }

  const schema = resolveSchemaBuild(collection, postgresGenConfig, fmt);
  if (typeof schema === "number") return schema;

  let metadata;
  try {
    metadata = await loadMemory(collection.configDir, {
      ...collectionLoadOptions(collection),
      ...postgresLoadOptions,
    });
  } catch (err) {
    reportLoadError(log, FAILED_TO_LOAD_METADATA, err);
    return 1;
  }
  // rc.21 part B (I2): an extender whose view now returns every row of a TPH base.
  warnWidenedExtenders(metadata, (line) => log.warn(line));
  warnReferentialActionConflicts(metadata, collection, schema);
  const renameWarnings = warnRenames(metadata, collection);

  let kysely;
  try {
    kysely = await buildKyselyFromUrl(config.databaseUrl, config.dialect);
  } catch (err) {
    log.error(`migrate: ${describeError(err)}`);
    return 2;
  }
  warnDecimalPrecision(metadata, collection, kysely.dialect);
  // Postgres: a scratch database is the expected side of the drift diff (lib/shadow.ts).
  const shadow = kysely.dialect === "postgres"
    ? shadowSession(config.shadowDatabaseUrl, config.databaseUrl)
    : undefined;

  let exitCode = 0;
  let writtenPaths: string[] = [];
  /** A dry run's SQL: printed in text format, carried in the document otherwise. */
  let dryRunSql: { up: string; down: string } | undefined;
  const notes: string[] = [];
  let appliedNames: string[] = [];
  let applyFailed = false;
  let blocked: BlockedEntry[] = [];
  let warnings: string[] = renameWarnings;
  let changeCounts: Record<string, number> = {};

  try {
    // Column naming (ADR-0058: `naming` in .metaobjects/config.json, carried by the loaded
    // root) drives BOTH the table schema and projection view DDL — read it once, up front,
    // so every view path agrees. A config.ts still setting the 1.0 key is refused, loudly.
    // Expected views from the SINGLE view-SQL source (codegen-ts emitViewDdl, via
    // buildProjectionViews). Threaded into the schema-diff so the diff produces all
    // view DDL (create/drop/replace + dependency-recreate) and emit() renders it —
    // there is no separate view-migration emitter.
    const expectedViews = buildProjectionViews(metadata, { dialect: kysely.dialect });
    const built = buildExpectedSchemaWithProvenance(metadata, {
      ...schema,
      dialect: kysely.dialect,
      views: expectedViews,
    });
    const scopeRc = refuseScopeMismatch(collection, () => built.provenance, fmt);
    if (scopeRc !== undefined) return scopeRc;
    // Per-command scope: objects outside `migrate.scope` are another owner's. They
    // leave the expected schema here and are suppressed on the actual side below —
    // dropping them from `expected` ALONE would propose DROP TABLE for every one of
    // them that exists in the database.
    let actual;
    try {
      actual = await introspect(kysely.db, kysely.dialect);
      // Flyway owns its history table; diffing it proposes DROP TABLE flyway_schema_history.
      if (config.format === "flyway") actual = withoutFlywayHistory(actual);
      actual = await withCommittedOrigins(actual, snapshotPath(resolvePath(metaRoot, config.outDir), kysely.dialect));
    } catch (err) {
      log.error(`migrate: failed to connect to ${kysely.displayUrl}: ${describeError(err)}`);
      await kysely.close();
      return 2;
    }
    const scoped = scopeExpectedSchema(built, collection.inMigrateScope, { prior: actual, ...importedOption(collection) });
    const expected = scoped.snapshot;
    logOutOfScope(scoped.outOfScope, scoped.importedOutOfScope ?? [], fmt);
    warnUngovernedFkTargets(scoped.ungovernedFkTargetViolations);
    warnUnenforcedFkTargets("migrate", scoped.unenforcedFkTargetViolations, scoped.fkTargetsAllowed !== undefined);

    const allow = tokensToAllowOptions(config.allow);
    const ambiguity = ambiguousRenames(config.onAmbiguous, allow);

    let diffResult;
    try {
      diffResult = await diff({
        // The three scoped-diff obligations as one value (migrate-ts's scope.ts
        // header has the mechanism): the narrowed expected side, `unmanagedNames`
        // merging #208 §7's declared-@unmanaged set with the out-of-scope names so
        // neither is created or dropped, and the schema scope pinned to the
        // UNSCOPED model so narrowing can never widen the run.
        ...scopedDiffInputs(scoped, collectUnmanagedNames(metadata)),
        provenance: built.provenance,
        ...(built.columnProvenance !== undefined ? { columnProvenance: built.columnProvenance } : {}),
        actual,
        dialect: kysely.dialect,
        // Postgres decides whether a changed view can be replaced in place: the probe
        // creates the new definition as a temporary view in a transaction it rolls back.
        ...(kysely.dialect === "postgres" ? { viewReplaceProbe: postgresViewReplaceProbe(kysely.db) } : {}),
        // ...and the same for CHECK / index expressions: Postgres says how it stores the expected
        // text, so a stored rewrite no string rule knows is not proposed as a drop and re-add.
        ...(kysely.dialect === "postgres" ? { exprCanonProbe: postgresExprCanonProbe(kysely.db) } : {}),
        ...(shadow !== undefined ? { shadowSchema: shadow.schema } : {}),
        allow,
        renames: config.renames,
        // #258 — adopting a live DB whose PRIMARY KEY differs from the metadata identity
        // has no expressible migration; refuse loudly instead of emitting SQL that drops
        // the constraint and breaks referencing FKs at apply.
        refusePrimaryKeyChange: true,
        onAmbiguous: ambiguity.onAmbiguous,
      });
    } catch (err) {
      // #258 — a primary-key move has no expressible migration; refuse loudly.
      if (isPrimaryKeyChangeError(err)) {
        const rc = refuseEngineError(err, PK_CHANGE_HINT, fmt);
        await kysely.close();
        return rc;
      }
      if (isModelRenameError(err)) {
        await kysely.close();
        return refuseEngineError(err, MODEL_RENAME_HINT, fmt);
      }
      if (isDeclaredRenameError(err)) {
        await kysely.close();
        return refuseDeclaredRenameError(err, config.renames.length, fmt);
      }
      throw err;
    }

    // A live comment the metadata does not declare is cleared only with --allow drop-comment.
    // Without it the change is reported and left out of the plan, rather than refusing the
    // whole migration over somebody else's comment (`meta verify --db` still reports it).
    const keptComments = diffResult.blocked.filter(
      (c): c is Extract<Change, { kind: "change-comment" }> => c.kind === "change-comment");
    if (keptComments.length > 0) {
      const kept = new Set<Change>(keptComments);
      diffResult = {
        ...diffResult,
        changes: diffResult.changes.filter((c) => !kept.has(c)),
        blocked: diffResult.blocked.filter((c) => !kept.has(c)),
      };
      notes.push(...keptComments.map((c) =>
        `kept the comment on ${c.column !== undefined ? `${c.table}.${c.column}` : c.table}, which the metadata `
        + `does not declare; pass --allow drop-comment to clear it.`));
    }

    changeCounts = summarizeChanges(diffResult.changes);
    warnings = [...renameWarnings, ...warnDataHazards(diffResult.hazards), ...warnAdvisories(diffResult.advisories)];

    // #313 — refuse to AUTHOR a drop for an object the committed snapshot never
    // contained. This path diffs metadata against introspection and never reads the
    // snapshot, so an object another tool owns reads as "in the DB, not in the model"
    // and is proposed for a drop; the migration that results cannot replay against a
    // database where that object never existed, which is how a chain stays broken for
    // months. `classify.ts` already states the doctrine — objects present in the DB
    // but not the snapshot "must never be treated as actionable drift or
    // auto-dropped" — and this is where it is finally enforced.
    //
    // It does not false-fire on the brownfield cases, because both of them ADD to the
    // snapshot: a `baseline --from-db` snapshot contains the foreign table, and a
    // scoped project carries its out-of-scope entries forward. The guard fires
    // precisely when nothing ever claimed the object.
    //
    // Only on THIS path, and that is not an omission: the offline path diffs metadata
    // against the committed snapshot, so it proposes a drop only for an object the
    // snapshot HAS. A snapshot-absent drop is unreachable there by construction.
    const unmanagedDrops = await snapshotAbsentDrops(
      diffResult.changes,
      snapshotPath(resolvePath(metaRoot, config.outDir), kysely.dialect),
    );
    if (unmanagedDrops.length > 0 && tokensToAllowOptions(config.allow).dropUnmanaged !== true) {
      const named = unmanagedDrops.join(", ");
      log.error(
        `migrate: refusing to drop ${named} — absent from the committed schema snapshot, so this ` +
          `toolchain never managed ${unmanagedDrops.length === 1 ? "it" : "them"} and the migration ` +
          `could not replay against a database where ${unmanagedDrops.length === 1 ? "it" : "they"} ` +
          `never existed. Re-run with '--allow drop-unmanaged' if the drop is intended.`,
      );
      emitStructuredError(
        `migrate: refusing to drop ${named} — absent from the committed schema snapshot`,
        "re-run with '--allow drop-unmanaged' if the drop is intended",
        fmt,
      );
      await kysely.close();
      return 2;
    }

    // All changes — tables AND views — are emitted by the one schema-diff path.
    // View DDL (create/drop/replace) is produced by diff()'s view passes (2b body
    // comparison, 2c dependency-recreate) and rendered by every dialect's emitter;
    // STAGE_ORDER sequences drop-view before and create-view after any column change
    // a view reads. There is no separate view-migration emitter, and unchanged views
    // produce no change (introspect reads the actual body, diff compares it).
    if (diffResult.exprCanonPath !== undefined) {
      notes.push(describeExprCanonPath(diffResult.exprCanonPath, diffResult.shadowUnavailable));
    }
    const live = kysely.db;
    const committedPath = snapshotPath(resolvePath(metaRoot, config.outDir), kysely.dialect);
    let committedSnapshot: SchemaSnapshot | null;
    try {
      committedSnapshot = await readSnapshot(committedPath);
    } catch (err) {
      log.error(`migrate: cannot read schema snapshot at ${committedPath}: ${describeError(err)}`);
      return 2;
    }
    const rows = await planFixedRows({
      collection, root: metadata, dialect: kysely.dialect, expected, changes: diffResult.changes,
      previous: committedSnapshot?.rows,
      query: async (q) => (await sql.raw<Record<string, unknown>>(q).execute(live)).rows,
    });
    changeCounts = withRowsCount(changeCounts, rows);
    notes.push(...(rows?.notices ?? []));
    const rowsOnly = diffResult.changes.length === 0 && writesRows(rows);
    // Recording this model as the schema the migrations build, when none of them built it, would
    // hide every table from the next offline run. `baseline` is the command that decides that.
    if (rowsOnly && committedSnapshot === null && !config.dryRun) {
      log.error(`migrate: there are fixed rows to load, and no schema snapshot at ${committedPath}: ${ROWS_WITHOUT_SNAPSHOT_HINT}`);
      emitStructuredError("migrate: there are fixed rows to load, and no schema snapshot", ROWS_WITHOUT_SNAPSHOT_HINT, fmt);
      return 2;
    }
    if (diffResult.changes.length === 0 && !rowsOnly) {
      // no-op — output will say "No schema changes"
      if (rows?.recordChanged === true && committedSnapshot !== null && !config.dryRun) {
        await writeSnapshot(committedPath, withRowsRecord(committedSnapshot, rows.records));
      }
    } else {
      notes.push(...viewRecreateNotes(diffResult.changes));
      const refused = refusedChanges(diffResult, ambiguity.unresolved(diffResult.changes));
      if (refused.length > 0) {
        blocked = blockedEntriesFor(refused, diffResult.changes, built, renameEditor(metadata, collection));
        // The text result shows them; a document escapes the line somebody has to copy.
        if (fmt !== "text") logBlocked(blocked);
        exitCode = 1;
      } else {
        const emitted = withRowsSql(rowsOnly ? NO_SCHEMA_SQL : emit(diffResult.changes, {
          dialect: kysely.dialect,
          expectedSchema: expected,
          actualSchema: actual,
          appendOnlyTables: appendOnlyTablesOf(metadata),
          ...(actual.meta !== undefined ? { actualMeta: actual.meta } : {}),
        }), rows);
        // Read-only duplicate pre-check for every unique add-index on an existing table,
        // before anything is written or applied. Never prints duplicated key values.
        const dupViolations = await findUniqueIndexDuplicates(
          kysely.db,
          kysely.dialect as "postgres" | "sqlite",
          diffResult.changes,
          actual,
        );
        if (dupViolations.length > 0) {
          const msg = formatUniqueDuplicateError(dupViolations);
          log.error(`migrate: ${msg}`);
          emitStructuredError(
            `migrate: ${msg}`,
            "deduplicate the offending rows before re-running meta migrate",
            fmt,
          );
          return 1;
        }
        notes.push(...(emitted.notices ?? []));
        if (config.dryRun) {
          dryRunSql = { up: emitted.up, down: emitted.down };
          if (fmt === "text") log.info(sqlPreview(dryRunSql));
        } else {
          // A preview names no migration; only a write needs the slug.
          if (config.slug === undefined) {
            log.error(`migrate: --slug <name> required when there are changes (e.g., --slug add-user-shipping)`);
            emitStructuredError(
              "migrate: --slug <name> required when there are changes",
              "re-run with --slug <name>; for a new database whose migrations are already committed, run `meta migrate apply-pending --db <url>`",
              fmt,
            );
            // The common way to land here is a NEW database (a fresh clone, CI, another
            // environment) whose migrations are already committed: the diff against an empty
            // database is every table, so it asks to author a new migration. That database
            // needs the committed chain replayed, not a new migration.
            log.error(
              `  New database, migrations already committed? Apply them instead: ` +
              `meta migrate apply-pending --db <url>`,
            );
            await kysely.close();
            return 2;
          }
          const outDir = resolveFormatOutDir(config, metaRoot);
          await mkdir(outDir, { recursive: true });
          // #192 — only the envelope differs; the emitted SQL is identical.
          const res = config.format === "flyway"
            ? await writeMigrationFlyway(
                { up: emitted.up, down: emitted.down },
                { dir: outDir, slug: config.slug },
              )
            : await writeMigration(
                { up: emitted.up, down: emitted.down },
                { dir: outDir, slug: config.slug },
              );
          writtenPaths = [res.upPath, res.downPath];
        }
      }
    }

    // --apply: run pending committed migration files against the DB, tracked by
    // the migration-history ledger, transactionally. Idempotency comes from the
    // ledger (skip already-applied), NOT from re-diffing — so this also applies
    // any previously-written-but-unapplied files in this run. Skipped on dry-run
    // and when a prior step set a non-zero exit (e.g. blocked changes).
    if (config.apply && exitCode === 0 && !config.dryRun) {
      const outDir = resolvePath(metaRoot, config.outDir);
      try {
        // applyPending calls ensureLedger internally (idempotent), so no need
        // to ensure it here. Pass the dialect so postgres gets schema-qualified
        // ledger DDL + the session advisory lock (sqlite is a no-op there).
        const result = await applyPending(kysely.db, outDir, {
          dryRun: false,
          dialect: kysely.dialect as "sqlite" | "postgres",
        });
        appliedNames = [...result.applied];
      } catch (err) {
        log.error(`migrate: apply failed: ${describeError(err)}`);
        exitCode = 1;
        applyFailed = true;
      }
    }

    // Advance the committed reference snapshot — the live-DB path writes the same
    // migration files the offline path does, so it owes the same bookkeeping. It
    // used to skip it, which broke the documented day-1 -> day-2 sequence: the
    // greenfield `--from-db … --apply` command `meta init` prints created the
    // schema but left no snapshot, so the very next incremental
    // `meta migrate --dialect <d> --slug …` died with `no schema snapshot` on a
    // project whose database was provably correct. (The `--apply`-only variant of
    // the documented everyday flow had it worse: no warning, and the next offline
    // diff re-emitted the already-applied change.)
    //
    // The snapshot means "the schema the COMMITTED MIGRATIONS land you in", so it
    // advances exactly when this run wrote one — the same rule runOfflineGenerate
    // follows (it returns on `no changes` before writing). Advancing on a run that
    // emitted nothing would be the greenfield-`baseline` trap by another door: a
    // drift check against a hand-migrated database would record the target schema
    // as already-applied with no CREATE TABLE anywhere, so the offline path would
    // report `no changes` forever and `apply-pending` would provision an empty
    // database. Dry-run previews nothing, and a blocked / refused / apply-failed
    // run must not record a schema the database is not in.
    //
    // Written as the metadata-expected schema — the same construction offline
    // persists as `nextSnapshot`, so both paths converge on one representation and
    // a follow-up offline diff sees no phantom churn — but carrying the live
    // engine version introspection just captured, which `emit` reads to choose
    // native ALTER vs recreate-and-copy on older SQLite.
    if (!config.dryRun && exitCode === 0 && !applyFailed && writtenPaths.length > 0) {
      try {
        // The COMMITTED snapshot keeps what `migrate.scope` excluded: writing the
        // narrowed schema would delete every out-of-scope entry, so a later widening
        // would propose CREATE TABLE for a table that exists and fail at apply. The
        // out-of-scope entries come from `actual` — they are in the database, which
        // is the same thing `baseline --from-db` records. Identical object, and so a
        // byte-identical snapshot, for an unscoped run.
        //
        // The trade-off, stated so it is not rediscovered: those carried entries are
        // INTROSPECTED descriptors, not metadata-built ones, so they can differ
        // cosmetically from what this model would have emitted for the same table
        // (column order, a default's rendered form). Removing the scope later can
        // therefore produce one round of alter churn. That is strictly better than
        // the alternative it replaced — a `CREATE TABLE` for a table that exists,
        // which fails at apply — and it is the same mixed-provenance snapshot
        // `baseline --from-db` writes for every table it adopts.
        const committed = carryForwardOutOfScope(expected, actual, scoped.outOfScope);
        await writeSnapshot(
          committedPath,
          withRowsRecord(
            rowsOnly && committedSnapshot !== null ? committedSnapshot
            : actual.meta !== undefined ? { ...committed, meta: actual.meta } : committed,
            rows?.records,
          ),
        );
      } catch (err) {
        // The migration itself is written (and possibly applied) — report the
        // bookkeeping failure for what it is rather than as an unexpected error.
        log.error(`migrate: failed to write the schema snapshot: ${describeError(err)}`);
        exitCode = 1;
      }
    }
  } finally {
    await shadow?.close();
    try {
      await kysely.close();
    } catch (err) {
      log.warn(`migrate: failed to close DB cleanly: ${describeError(err)}`);
    }
  }

  const migrateResult = {
    dialect: kysely.dialect,
    displayUrl: kysely.displayUrl,
    changeCounts,
    blocked,
    writtenPaths,
    dryRun: config.dryRun,
    format: config.format,
    applied: appliedNames,
    applyFailed,
    warnings,
    notes,
    ...(dryRunSql !== undefined ? { sql: dryRunSql } : {}),
  };
  const output =
    fmt === "toon" ? formatMigrateResultToon(migrateResult)
    : fmt === "json" ? formatMigrateResultJson(migrateResult)
    : formatMigrateResult(migrateResult, { isTTY: !!process.stdout.isTTY });

  log.info(output);
  if (config.apply && exitCode === 0) {
    // The document's summary already says what was applied; this line is narration,
    // so a structured run sends it to stderr rather than after the document.
    if (appliedNames.length > 0) {
      narrate(fmt, `migrate: applied ${appliedNames.length} migration(s): ${appliedNames.join(", ")}`);
    } else {
      narrate(fmt, `migrate: no pending migrations to apply`);
    }
  }
  return exitCode;
  } catch (err) {
    // AlreadyEmittedError: sub-function already called emitStructuredError — just
    // propagate the exit code without double-emitting.
    if (err instanceof AlreadyEmittedError) return err.exitCode;
    // A metadata defect, not a tool failure: two declarations generate one database name.
    if (isDuplicateSqlNameError(err)) {
      const anyFk = err.collisions.some((c) => c.involvesForeignKey);
      const anyNonFk = err.collisions.some((c) => !c.involvesForeignKey);
      const hint = anyFk && anyNonFk
        ? `${DUPLICATE_FK_NAME_HINT}; ${DUPLICATE_SQL_NAME_HINT}`
        : anyFk
          ? DUPLICATE_FK_NAME_HINT
          : DUPLICATE_SQL_NAME_HINT;
      return refuseEngineError(err, hint, fmt);
    }
    // A metadata defect too: a declared CHECK name that duplicates another constraint or is too long.
    if (isInvalidCheckNameError(err)) return refuseEngineError(err, CHECK_NAME_HINT, fmt);
    // A metadata defect too: a foreign key whose target columns are not a unique key there.
    if (isFkTargetNotUniqueError(err)) return refuseFkTargetError(err, fmt);
    // A metadata defect too: an enum member longer than the project's enums.maxLength.
    if (isEnumLengthRefusal(err)) return refuseEngineError(err, ENUM_LENGTH_HINT, fmt);
    // A rows file that does not fit the model, or a row that left the files without a delete line.
    if (isRowsFileError(err)) return refuseEngineError(err, ROWS_FILE_HINT, fmt);
    // Unexpected error: emit structured error on stdout in the active format, then exit 1.
    const msg = describeError(err) ?? String(err);
    log.error(`migrate: unexpected error: ${msg}`);
    emitStructuredError(`migrate: unexpected error: ${msg}`, "run `meta migrate --help` for usage", fmt);
    return 1;
  }
}

/**
 * Load the project's metadata the way `baseline` does: `metaobjects.config.ts` is read ONCE, up
 * front, for the consumer providers/libraries (mirroring the DB path and `meta gen`, so
 * config-registered custom subtypes resolve too, #157), and the result is deliberately NOT
 * scoped — `baseline` records a STARTING POINT.
 *
 * Throws what loading throws; a `RemovedNamingConfigError` from the config propagates unchanged.
 */
async function loadBaselineMetadata(
  metaRoot: string,
  genRoot: string,
): Promise<{ metadata: MetaRoot; schema: SchemaBuildOptions }> {
  let baselineLoadOptions: ReturnType<typeof loadMemoryOptionsFrom> = {};
  let cfg: MetaobjectsGenConfig | undefined;
  try {
    cfg = await loadMetaobjectsConfig(genRoot);
    baselineLoadOptions = loadMemoryOptionsFrom(cfg);
  } catch (e) {
    if (e instanceof RemovedNamingConfigError) throw e;
    // config absent — no custom providers, no libraries, default snake_case
    const warning = configNotLoadedWarning(genRoot, e, "migrate");
    if (warning !== undefined) log.warn(warning);
  }
  const collection = await resolveCollection(metaRoot);
  const schema = schemaBuildOptions(collection, cfg);
  const metadata = await loadMemory(collection.configDir, {
    ...collectionLoadOptions(collection),
    ...baselineLoadOptions,
  });
  return { metadata, schema };
}

/**
 * Postgres `baseline --from-db`: where the live database proves a CHECK or index expression is
 * exactly what the metadata would generate, record the GENERATED text instead of Postgres's
 * spelling of it, so the offline plan compares like with like (see migrate-ts
 * `adoptGeneratedSpelling`). Best effort and never fatal: baseline worked without metadata
 * before, so metadata that will not load, or a database that cannot answer the probe, leaves
 * the introspected snapshot exactly as it was.
 */
async function withGeneratedSpelling(
  snapshot: SchemaSnapshot,
  db: Parameters<typeof introspect>[0],
  dialect: Dialect,
  metaRoot: string,
  genRoot: string,
  shadow: ShadowSchemaSource,
): Promise<{ snapshot: SchemaSnapshot; path?: ExprCanonPath; shadowUnavailable?: string }> {
  let expected: SchemaSnapshot;
  try {
    const { metadata, schema } = await loadBaselineMetadata(metaRoot, genRoot);
    expected = baselineFromMetadata(metadata, dialect, buildProjectionViews(metadata, { dialect }), schema);
  } catch {
    return { snapshot };
  }
  // An explicitly configured scratch database that cannot be used rejects here, and is fatal.
  const answer = await shadow(expected);
  const chosen = "catalog" in answer
    ? { path: "shadow" as const, probe: canonProbeOverShadow(answer.catalog) }
    : { path: "probe" as const, probe: postgresExprCanonProbe(db), shadowUnavailable: answer.unavailable };
  const why = chosen.shadowUnavailable !== undefined ? { shadowUnavailable: chosen.shadowUnavailable } : {};
  try {
    return { snapshot: await adoptGeneratedSpelling(snapshot, expected, chosen.probe), path: chosen.path, ...why };
  } catch {
    return { snapshot, path: chosen.path, ...why };
  }
}

/**
 * `baseline --from-db` records the model item of each table and column, so a later rename is
 * recognised without a `table` or `column` key: from the model where it has that name now, else
 * from the file being replaced. Best effort, like {@link withGeneratedSpelling}.
 */
async function withKnownOrigins(
  live: SchemaSnapshot,
  path: string,
  dialect: Dialect,
  metaRoot: string,
  genRoot: string,
): Promise<SchemaSnapshot> {
  const kept = await withCommittedOrigins(live, path);
  try {
    const { metadata, schema } = await loadBaselineMetadata(metaRoot, genRoot);
    return withRecordedOrigins(
      kept,
      baselineFromMetadata(metadata, dialect, buildProjectionViews(metadata, { dialect }), schema),
    );
  } catch {
    return kept;
  }
}

/**
 * `meta migrate baseline [--from-db]` — seed the committed reference snapshot.
 * `--from-metadata` (default) derives it from metadata; `--from-db` introspects
 * an existing database once. Emits no migration.
 */
export async function runBaseline(
  config: ResolvedMigrateConfig,
  metaRoot: string,
  fmt: OutputFormat = "text",
  /** Directory whose `metaobjects.config.ts` governs — see `migrateCommand`'s
   *  `genRoot`. Defaults to `metaRoot`, the co-located case every `meta init`
   *  project is in and the only one the direct-call test suites construct. */
  genRoot: string = metaRoot,
): Promise<number> {
  if (config.dialect === undefined) {
    log.error(`migrate baseline: --dialect required (or set migrate.dialect in .metaobjects/config.json)`);
    return 2;
  }
  const outDir = resolvePath(metaRoot, config.outDir);
  const path = snapshotPath(outDir, config.dialect);

  let snapshot;
  if (config.fromDb) {
    if (config.databaseUrl === undefined) {
      log.error(`migrate baseline --from-db: --db <url> required`);
      return 2;
    }
    let kysely;
    try {
      kysely = await buildKyselyFromUrl(config.databaseUrl, config.dialect);
    } catch (err) {
      log.error(`migrate baseline: ${describeError(err)}`);
      return 2;
    }
    try {
      snapshot = await introspect(kysely.db, kysely.dialect);
      if (config.format === "flyway") snapshot = withoutFlywayHistory(snapshot);
      if (kysely.dialect === "postgres") {
        const shadow = shadowSession(config.shadowDatabaseUrl, config.databaseUrl);
        let adopted;
        try {
          adopted = await withGeneratedSpelling(snapshot, kysely.db, config.dialect, metaRoot, genRoot, shadow.schema);
        } catch (err) {
          log.error(`migrate baseline: ${describeError(err)}`);
          return 2;
        } finally {
          await shadow.close();
        }
        snapshot = adopted.snapshot;
        if (adopted.path !== undefined) {
          narrate(fmt, `migrate baseline: ${describeExprCanonPath(adopted.path, adopted.shadowUnavailable)}`);
        }
      }
    } finally {
      await kysely.close();
    }
    snapshot = await withKnownOrigins(snapshot, path, config.dialect, metaRoot, genRoot);
  } else {
    // Greenfield-trap guard (launch-blocker B1). An offline baseline records the
    // metadata's DESIRED schema as the already-applied baseline; on an empty/new
    // database that silently suppresses every CREATE TABLE forever. When we can see
    // the target --db and PROVE it has no tables, refuse and point at the working
    // greenfield path. In every OTHER case — no --db, a non-empty --db, or a --db we
    // couldn't reach — we still write the snapshot but WARN: an offline baseline is
    // only correct when the database already matches the metadata, and emits no DDL.
    const liveTableCount = config.databaseUrl !== undefined
      ? await countLiveTables(config.databaseUrl, config.dialect, config.format)
      : undefined;
    if (liveTableCount === 0) {
      // `liveTableCount === 0` ⇒ databaseUrl was defined (countLiveTables only
      // returns a number when it introspected a real connection).
      log.error(
        `migrate baseline: the database at ${redactUrl(config.databaseUrl!)} has no tables — ` +
        `baselining now would record your metadata as already-applied and no CREATE TABLE ` +
        `would ever be emitted. For a new/empty database run \`${greenfieldCreateCmd(config.dialect)}\` ` +
        `to create your tables (or \`${adoptExistingDbCmd()}\` to adopt an existing database).`,
      );
      emitStructuredError("migrate baseline: target database is empty", nextStepsDetail(config.dialect), fmt);
      return 2;
    }
    log.warn(
      `migrate baseline (offline): recording your metadata's schema as the already-applied ` +
      `baseline — this emits NO CREATE TABLE. Use it only if your database already matches ` +
      `your metadata; for a new/empty database run \`${greenfieldCreateCmd(config.dialect)}\` instead.`,
    );
    // `baseline` records a STARTING POINT, so it is deliberately NOT scoped: the
    // `--from-db` arm captures whatever the database holds (there is no provenance
    // for an introspected table), and an offline baseline that recorded less would
    // disagree with it. An out-of-scope table sitting in the snapshot is harmless:
    // every later run suppresses it on both sides of the diff, and an accepted
    // scoped run carries it FORWARD (`carryForwardOutOfScope`) rather than dropping
    // it — which is what makes that true. Committing the narrowed schema instead
    // would delete the entry, and removing the scope later would then propose
    // CREATE TABLE for a table that exists.
    let metadata;
    let schema;
    try {
      ({ metadata, schema } = await loadBaselineMetadata(metaRoot, genRoot));
    } catch (err) {
      if (err instanceof RemovedNamingConfigError) {
        log.error(err.message);
        return 2;
      }
      if (isUnknownSchemaConventionsError(err)) {
        refuseEngineError(err, SCHEMA_CONVENTIONS_HINT, fmt);
        return 2;
      }
      reportLoadError(log, MIGRATE_BASELINE_LOAD_ERROR_PREFIX, err);
      return 1;
    }
    const baselineViews = buildProjectionViews(metadata, { dialect: config.dialect });
    snapshot = baselineFromMetadata(metadata, config.dialect, baselineViews, schema);
  }

  // A baseline restates the schema. The rows the migrations loaded are still the rows they loaded.
  let loaded: SchemaSnapshot["rows"];
  try {
    loaded = (await readSnapshot(path))?.rows;
  } catch (err) {
    log.error(`migrate: cannot read schema snapshot at ${path}: ${describeError(err)}`);
    return 2;
  }

  if (config.dryRun) {
    finishMigrate(fmt, [`migrate baseline (dry-run): would write schema snapshot ${path}`], {
      snapshot: path, written: [], summary: "baseline preview only (nothing written)", help: ["re-run without --dry-run to write the snapshot"],
    });
    return 0;
  }

  await writeSnapshot(path, withRowsRecord(snapshot, loaded));
  finishMigrate(fmt, [`migrate: wrote schema snapshot ${path}`], {
    snapshot: path, written: [path], summary: "wrote schema snapshot", help: ["commit the snapshot; later runs diff against it"],
  });
  return 0;
}

/**
 * Human-readable database name (and host for network URLs) from a redacted URL,
 * never including credentials. Printed on the first line of `status` and `apply-pending`.
 */
export function describeDatabaseTarget(displayUrl: string): string {
  if (/^postgres(?:ql)?:\/\//i.test(displayUrl)) {
    try {
      const parsed = new URL(displayUrl);
      const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
      if (dbName.length > 0 && parsed.host.length > 0) {
        return `${dbName} on ${parsed.host}`;
      }
      if (parsed.host.length > 0) return parsed.host;
    } catch {
      // fall through to displayUrl
    }
  }
  if (/^file:/i.test(displayUrl)) {
    const rest = displayUrl.slice(5);
    if (rest === "" || rest === ":memory:") return ":memory:";
    if (rest.startsWith("///")) return rest.slice(2);
    if (rest.startsWith("//localhost/")) return rest.slice("//localhost".length);
    return rest;
  }
  if (/^libsql:\/\//i.test(displayUrl)) {
    try {
      const parsed = new URL(displayUrl);
      const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
      if (dbName.length > 0 && parsed.host.length > 0) {
        return `${dbName} on ${parsed.host}`;
      }
      if (parsed.host.length > 0) return parsed.host;
    } catch {
      // fall through to displayUrl
    }
  }
  return displayUrl;
}

function formatDatabaseLabel(displayUrl: string, source: DatabaseUrlSource | undefined): string {
  const target = describeDatabaseTarget(displayUrl);
  return source !== undefined ? `${target} (from ${source})` : target;
}

function migrationCountText(n: number): string {
  return `${n} ${n === 1 ? "migration" : "migrations"}`;
}

/**
 * If `url` names a local SQLite file path (not `:memory:` and not a remote `libsql://`
 * or Postgres URL), return that filesystem path; otherwise `undefined`.
 */
function localSqliteFilePath(url: string, dialect: Dialect): string | undefined {
  if (dialect !== "sqlite") return undefined;
  if (!/^file:/i.test(url)) return undefined;
  const rest = url.slice(5).split(/[?#]/, 1)[0] ?? "";
  if (rest === "" || rest === ":memory:") return undefined;
  let raw = rest;
  if (raw.startsWith("///")) {
    raw = raw.slice(2);
  } else if (/^\/\/localhost\//i.test(raw)) {
    raw = raw.slice("//localhost".length);
  } else if (raw.startsWith("//")) {
    raw = raw.slice(2);
  }
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // Keep raw path when percent-encoding is malformed.
  }
  if (raw === "" || raw === ":memory:") return undefined;
  return raw;
}

/**
 * True when an error thrown while inspecting the database is a database permission
 * or authorization failure (distinct from migration drift/behind/tamper so `status`
 * exits 2 rather than sharing exit 1 with "behind").
 */
function isDatabasePermissionError(err: unknown): boolean {
  const visited = new Set<unknown>();
  let cur: unknown = err;
  while (cur !== undefined && cur !== null && !visited.has(cur)) {
    visited.add(cur);
    const code = (cur as { code?: unknown }).code;
    if (
      code === "42501" || // Postgres insufficient_privilege
      code === "28000" || // Postgres invalid_authorization_specification
      code === "28P01" || // Postgres invalid_password
      code === "SQLITE_PERM" ||
      code === "SQLITE_AUTH"
    ) {
      return true;
    }
    const msg = (cur as { message?: unknown }).message;
    if (typeof msg === "string" && /permission denied|insufficient_privilege|not authorized/i.test(msg)) {
      return true;
    }
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Build the `meta migrate apply-pending ...` command suggested by `status` when the
 * database is behind. Uses `<url>` when a `--db` password was hidden, and carries
 * any explicit `--dialect` and `--out-dir` the caller passed.
 */
export function formatUpgradeCommand(
  config: Pick<ResolvedMigrateConfig, "databaseUrl" | "databaseUrlSource" | "cliOutDir" | "cliDialect">,
  displayUrl: string,
): string {
  const parts = ["meta", "migrate", "apply-pending"];
  if (config.databaseUrlSource === "--db") {
    const passwordHidden = config.databaseUrl !== undefined && displayUrl !== config.databaseUrl;
    parts.push("--db", passwordHidden ? "<url>" : displayUrl);
  }
  if (config.cliDialect !== undefined) {
    parts.push("--dialect", config.cliDialect);
  }
  if (config.cliOutDir !== undefined) {
    parts.push("--out-dir", config.cliOutDir);
  }
  return parts.join(" ");
}

/**
 * Verify that `dir` exists, is a directory, and is readable before `apply-pending` or
 * `status` reads from it. Kept in the CLI commands rather than `discoverMigrations`,
 * which other callers (`meta verify --replay`, `meta migrate --apply`) rely on to treat
 * an absent folder as empty.
 */
async function checkMigrationsDir(dir: string): Promise<string | undefined> {
  try {
    await readdir(dir);
    return undefined;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return `migrations directory not found: ${dir}`;
    }
    if (code === "ENOTDIR") {
      return `migrations path is not a directory: ${dir}`;
    }
    return `cannot read migrations directory ${dir}: ${describeError(err)}`;
  }
}

/**
 * `meta migrate status` — read-only comparison of committed migration files against
 * the target DB's ledger. Never creates the ledger table, schema, or SQLite file,
 * takes no lock, and writes nothing. postgres/sqlite only.
 *
 * Exit codes:
 *   0 — up to date for this code (including when the database is ahead)
 *   1 — database is behind, an applied file's checksum changed, or the migrations
 *       directory is missing / unreadable
 *   2 — no database was given, bad URL/driver, database permission error, or
 *       unsupported dialect/format
 */
export async function runStatus(
  config: ResolvedMigrateConfig,
  metaRoot: string,
  fmt: OutputFormat = "text",
): Promise<number> {
  if (config.databaseUrl === undefined) {
    log.error(
      `migrate status: refused: no database was given ` +
        `(pass --db <url>, set DATABASE_URL, or add migrate.databaseUrl to .metaobjects/config.json)`,
    );
    emitStructuredError(
      `migrate status: refused: no database was given`,
      "pass --db <url>, set DATABASE_URL, or add migrate.databaseUrl to .metaobjects/config.json",
      fmt,
    );
    return 2;
  }

  let resolvedDialect: Dialect;
  try {
    resolvedDialect = config.dialect ?? inferDialect(config.databaseUrl);
  } catch (err) {
    const msg = `migrate status: ${describeError(err)}`;
    log.error(msg);
    emitStructuredError(msg, "check --db / DATABASE_URL / migrate.databaseUrl", fmt);
    return 2;
  }
  const displayUrl = redactUrl(config.databaseUrl);

  const outDir = resolvePath(metaRoot, config.outDir);
  const dirProblem = await checkMigrationsDir(outDir);
  if (dirProblem !== undefined) {
    const msg = `migrate status: ${dirProblem}`;
    log.error(msg);
    emitStructuredError(
      msg,
      "ensure the migrations directory exists, or pass --out-dir <path> (or set migrate.outDir in .metaobjects/config.json)",
      fmt,
    );
    return 1;
  }

  // On SQLite, opening a non-existent file creates an empty file on disk.
  // Never open or create it: treat an absent file as an empty ledger.
  const sqliteFile = localSqliteFilePath(config.databaseUrl, resolvedDialect);
  const missingSqliteFile = sqliteFile !== undefined && !existsSync(sqliteFile) ? sqliteFile : undefined;

  let applied: string[] = [];
  let pending: string[] = [];
  let ahead: string[] = [];
  if (missingSqliteFile !== undefined) {
    try {
      pending = await discoverMigrationNames(outDir);
    } catch (err) {
      const msg = `migrate status: ${describeError(err)}`;
      log.error(msg);
      emitStructuredError(msg, "check the migrations directory", fmt);
      return 1;
    }
  } else {
    let kysely;
    try {
      kysely = await buildKyselyFromUrl(config.databaseUrl, resolvedDialect);
    } catch (err) {
      const msg = `migrate status: ${describeError(err)}`;
      log.error(msg);
      emitStructuredError(msg, "check --db / DATABASE_URL / migrate.databaseUrl", fmt);
      return 2;
    }
    try {
      const result = await migrationStatus(kysely.db, outDir, {
        dialect: kysely.dialect as "sqlite" | "postgres",
      });
      applied = [...result.applied];
      pending = [...result.pending];
      ahead = [...result.ahead];
    } catch (err) {
      const msg = `migrate status: ${describeError(err)}`;
      log.error(msg);
      const isPerm = isDatabasePermissionError(err);
      emitStructuredError(
        msg,
        isPerm
          ? "check that the database role has SELECT permission on _metaobjects_migrations"
          : "check the database connection and migration checksums",
        fmt,
      );
      return isPerm ? 2 : 1;
    } finally {
      try {
        await kysely.close();
      } catch (err) {
        log.warn(`migrate status: failed to close DB cleanly: ${describeError(err)}`);
      }
    }
  }

  const state =
    pending.length > 0 && ahead.length > 0 ? "behind-and-ahead"
    : pending.length > 0 ? "behind"
    : ahead.length > 0 ? "ahead"
    : "up-to-date";
  const exitCode = pending.length > 0 ? 1 : 0;

  const payload = {
    command: "status",
    dialect: resolvedDialect,
    displayUrl,
    ...(config.databaseUrlSource !== undefined ? { databaseSource: config.databaseUrlSource } : {}),
    ...(missingSqliteFile !== undefined ? { databaseFileExists: false } : {}),
    state,
    applied,
    pending,
    ahead,
  };
  if (fmt === "json") {
    log.info(JSON.stringify(payload, null, 2));
  } else if (fmt === "toon") {
    log.info(toonEncode(payload));
  } else {
    const dbLabel = formatDatabaseLabel(displayUrl, config.databaseUrlSource);
    const upgradeCmd = formatUpgradeCommand(config, displayUrl);
    if (pending.length > 0) {
      log.info(`${dbLabel}: BEHIND by ${pending.length}: ${pending.join(", ")}`);
      if (missingSqliteFile !== undefined) {
        log.info(`Database file does not exist yet: ${missingSqliteFile}`);
      }
      if (ahead.length > 0) {
        log.info(
          `${ahead.length} more ${ahead.length === 1 ? "is" : "are"} applied that this code does not have: ${ahead.join(", ")}`,
        );
        log.info(
          `This is expected after a rollback, when another project uses this database (sharing one ledger table), or when old migration folders were deleted.`,
        );
      }
      log.info(`To upgrade: ${upgradeCmd}`);
    } else if (ahead.length > 0) {
      log.info(`${dbLabel}: up to date for this code (${migrationCountText(applied.length)}).`);
      log.info(
        `${ahead.length} more ${ahead.length === 1 ? "is" : "are"} applied that this code does not have: ${ahead.join(", ")}`,
      );
      log.info(
        `This is expected after a rollback, when another project uses this database (sharing one ledger table), or when old migration folders were deleted.`,
      );
      log.info(`Nothing was changed.`);
    } else {
      log.info(`${dbLabel}: up to date (${migrationCountText(applied.length)})`);
      if (missingSqliteFile !== undefined) {
        log.info(`Database file does not exist yet: ${missingSqliteFile}`);
      }
    }
  }
  return exitCode;
}

/**
 * `meta migrate apply-pending` — replay the committed migration files against the
 * target DB, ledger-tracked and transactional (no diff, no metadata load). This is the
 * fresh-DB / CI provisioning path the diff-first `--apply` cannot serve. postgres/sqlite
 * only (d1 replays via `wrangler d1 migrations apply`). See #242.
 */
export async function runApplyPending(
  config: ResolvedMigrateConfig,
  metaRoot: string,
  fmt: OutputFormat = "text",
): Promise<number> {
  if (config.databaseUrl === undefined) {
    log.error(`migrate apply-pending: --db <url> required (or set DATABASE_URL, or add migrate.databaseUrl to .metaobjects/config.json)`);
    emitStructuredError(
      `migrate apply-pending: --db <url> required`,
      "pass --db <url>, set DATABASE_URL, or add migrate.databaseUrl to .metaobjects/config.json",
      fmt,
    );
    return 2;
  }

  let resolvedDialect: Dialect;
  try {
    resolvedDialect = config.dialect ?? inferDialect(config.databaseUrl);
  } catch (err) {
    log.error(`migrate apply-pending: ${describeError(err)}`);
    return 2;
  }
  const displayUrl = redactUrl(config.databaseUrl);

  const outDir = resolvePath(metaRoot, config.outDir);
  const dirProblem = await checkMigrationsDir(outDir);
  if (dirProblem !== undefined) {
    const msg = `migrate apply-pending: ${dirProblem}`;
    log.error(msg);
    emitStructuredError(
      msg,
      "ensure the migrations directory exists, or pass --out-dir <path> (or set migrate.outDir in .metaobjects/config.json)",
      fmt,
    );
    return 1;
  }

  // On SQLite dry-run, opening a non-existent file creates an empty file on disk.
  // Never open or create it: treat an absent file as an empty ledger.
  const sqliteFile = config.dryRun ? localSqliteFilePath(config.databaseUrl, resolvedDialect) : undefined;
  const missingSqliteFile = sqliteFile !== undefined && !existsSync(sqliteFile) ? sqliteFile : undefined;

  let exitCode = 0;
  let pendingNames: string[] = [];
  let appliedNames: string[] = [];
  let alreadyAppliedCount = 0;
  let unknownNames: string[] = [];
  if (missingSqliteFile !== undefined) {
    try {
      pendingNames = await discoverMigrationNames(outDir);
    } catch (err) {
      log.error(`migrate apply-pending: apply failed: ${describeError(err)}`);
      return 1;
    }
  } else {
    let kysely;
    try {
      kysely = await buildKyselyFromUrl(config.databaseUrl, resolvedDialect);
    } catch (err) {
      log.error(`migrate apply-pending: ${describeError(err)}`);
      return 2;
    }
    try {
      const result = await applyPending(kysely.db, outDir, {
        dryRun: config.dryRun,
        dialect: kysely.dialect as "sqlite" | "postgres",
      });
      pendingNames = [...result.pending];
      appliedNames = [...result.applied];
      alreadyAppliedCount = result.alreadyApplied.length;
      unknownNames = [...result.unknown];
    } catch (err) {
      log.error(`migrate apply-pending: apply failed: ${describeError(err)}`);
      exitCode = 1;
    } finally {
      try {
        await kysely.close();
      } catch (err) {
        log.warn(`migrate apply-pending: failed to close DB cleanly: ${describeError(err)}`);
      }
    }
  }
  if (exitCode !== 0) return exitCode;

  const payload = {
    command: "apply-pending",
    dialect: resolvedDialect,
    displayUrl,
    ...(config.databaseUrlSource !== undefined ? { databaseSource: config.databaseUrlSource } : {}),
    ...(missingSqliteFile !== undefined ? { databaseFileExists: false } : {}),
    dryRun: config.dryRun,
    pending: pendingNames,
    applied: appliedNames,
    unknown: unknownNames,
  };
  if (fmt === "json") {
    log.info(JSON.stringify(payload, null, 2));
  } else if (fmt === "toon") {
    log.info(toonEncode(payload));
  } else {
    const dbLabel = formatDatabaseLabel(displayUrl, config.databaseUrlSource);
    const prefix = config.dryRun ? `${dbLabel} (dry-run)` : dbLabel;
    const unknownCause =
      "expected after rolling back to older code, or when two projects share one ledger table";
    const listed = config.dryRun ? pendingNames : appliedNames;
    if (listed.length > 0) {
      if (unknownNames.length > 0) {
        log.info(
          `${prefix}: ${unknownNames.length} more ${unknownNames.length === 1 ? "is" : "are"} applied that this code does not have: ` +
            `${unknownNames.join(", ")} (${unknownCause})`,
        );
      }
      log.info(
        config.dryRun
          ? `${prefix}: ${pendingNames.length} pending: ${pendingNames.join(", ")}`
          : `${prefix}: applied ${appliedNames.length} migration(s): ${appliedNames.join(", ")}`,
      );
      if (missingSqliteFile !== undefined) {
        log.info(`Database file does not exist yet: ${missingSqliteFile}`);
      }
    } else if (unknownNames.length > 0) {
      log.info(`${prefix}: up to date for this code (${migrationCountText(alreadyAppliedCount)}).`);
      log.info(
        `${unknownNames.length} more ${unknownNames.length === 1 ? "is" : "are"} applied that this code does not have: ${unknownNames.join(", ")}`,
      );
      log.info(
        `This is expected after rolling back to older code, when two projects share one ledger table, or when old migration folders were deleted.`,
      );
      log.info(`Nothing was changed.`);
    } else {
      log.info(`${prefix}: already up to date (${migrationCountText(alreadyAppliedCount)})`);
      if (missingSqliteFile !== undefined) {
        log.info(`Database file does not exist yet: ${missingSqliteFile}`);
      }
    }
  }
  return 0;
}

/**
 * Default `meta migrate` generate path — fully offline. Diffs metadata against
 * the committed snapshot (no DB), writes up/down.sql, and advances the snapshot.
 * The live-introspection path is used only with --from-db or --apply.
 *
 * Scope: table/column/index/FK changes. Projection-view migrations stay on the
 * introspection path (offline-view parity is a follow-up).
 */
export async function runOfflineGenerate(
  config: ResolvedMigrateConfig,
  metaRoot: string,
  fmt: OutputFormat = "text",
  /** Directory whose `metaobjects.config.ts` governs — see `migrateCommand`'s
   *  `genRoot`. Defaults to `metaRoot`, the co-located case. */
  genRoot: string = metaRoot,
): Promise<number> {
  // `--dialect` is optional wherever a URL is known: the offline path reads the
  // committed snapshot rather than the database, but `--db` (or DATABASE_URL /
  // migrate.databaseUrl) still names which dialect that snapshot is for. The help has
  // always said "auto-detected from URL scheme"; this path used to refuse instead.
  if (config.dialect === undefined && config.databaseUrl !== undefined) {
    try {
      config = { ...config, dialect: inferDialect(config.databaseUrl) };
    } catch (err) {
      log.error(`migrate: ${describeError(err)}`);
      emitStructuredError(`migrate: ${describeError(err)}`, "pass --dialect sqlite|postgres|d1", fmt);
      return 2;
    }
  }
  if (config.dialect === undefined) {
    log.error(`migrate: --dialect required for offline generation — pass --dialect sqlite|postgres, or --db <url> to infer it (or use --from-db)`);
    emitStructuredError(
      "migrate: --dialect required for offline generation",
      "pass --dialect sqlite|postgres, or --db <url> to infer it from the URL scheme",
      fmt,
    );
    return 2;
  }
  // Load metaobjects.config.ts ONCE, up front, for the consumer providers/libraries —
  // mirroring the DB path (and `meta gen`) so offline generate resolves
  // config-registered custom subtypes too (#157).
  let offlineLoadOptions: ReturnType<typeof loadMemoryOptionsFrom> = {};
  let offlineGenConfig: MetaobjectsGenConfig | undefined;
  try {
    offlineGenConfig = await loadMetaobjectsConfig(genRoot);
    offlineLoadOptions = loadMemoryOptionsFrom(offlineGenConfig);
  } catch (e) {
    if (e instanceof RemovedNamingConfigError) {
      log.error(e.message);
      return 2;
    }
    // config absent — no custom providers, no libraries, default snake_case
    const warning = configNotLoadedWarning(genRoot, e, "migrate");
    if (warning !== undefined) log.warn(warning);
  }

  let metadata;
  let collection;
  try {
    collection = await resolveCollection(metaRoot);
    metadata = await loadMemory(collection.configDir, {
      ...collectionLoadOptions(collection),
      ...offlineLoadOptions,
    });
  } catch (err) {
    reportLoadError(log, MIGRATE_LOAD_ERROR_PREFIX, err);
    return 1;
  }
  // rc.21 part B (I2): an extender whose view now returns every row of a TPH base.
  warnWidenedExtenders(metadata, (line) => log.warn(line));
  const schema = resolveSchemaBuild(collection, offlineGenConfig, fmt);
  if (typeof schema === "number") return schema;
  warnReferentialActionConflicts(metadata, collection, schema);
  const renameWarnings = warnRenames(metadata, collection);
  warnDecimalPrecision(metadata, collection, config.dialect);

  const offlineDialect = config.dialect;
  const offlineViews = buildProjectionViews(metadata, { dialect: offlineDialect });
  const buildOffline = () => buildExpectedSchemaWithProvenance(metadata, {
    ...schema,
    dialect: offlineDialect,
    views: offlineViews,
  });
  const scopeRc = refuseScopeMismatch(collection, () => buildOffline().provenance, fmt);
  if (scopeRc !== undefined) return scopeRc;

  const outDir = resolvePath(metaRoot, config.outDir);
  const path = snapshotPath(outDir, config.dialect);
  let snapshot;
  try {
    snapshot = await readSnapshot(path);
  } catch (err) {
    log.error(`migrate: cannot read schema snapshot at ${path}: ${describeError(err)}`);
    return 2;
  }
  if (snapshot === null) {
    // For a brand-new project the working first step is the greenfield --from-db …
    // --apply path (introspect the empty DB, diff, CREATE TABLE, apply), NOT the
    // offline `baseline` subcommand — offline baseline records the desired schema as
    // already-applied and would suppress every CREATE TABLE (launch-blocker B1).
    log.error(
      `migrate: no schema snapshot at ${path}. For a new project run ` +
      `\`${greenfieldCreateCmd(config.dialect)}\` to create your tables, or ` +
      `\`${adoptExistingDbCmd()}\` to adopt an existing database.`,
    );
    // Structured next-step on stdout so callers / agents can parse it, in the active format.
    emitStructuredError("no schema snapshot", nextStepsDetail(config.dialect), fmt);
    return 2;
  }
  if (config.format === "flyway") snapshot = withoutFlywayHistory(snapshot);

  const allow = tokensToAllowOptions(config.allow);
  const ambiguity = ambiguousRenames(config.onAmbiguous, allow);

  const offlineScope = collection.inMigrateScope;

  let plan;
  try {
    plan = await planOffline({
      ...schema,
      metadata,
      dialect: config.dialect,
      snapshot,
      views: offlineViews,
      // Per-command scope — narrows BOTH sides of the offline diff (see planOffline).
      ...(offlineScope !== undefined ? { inScope: offlineScope } : {}),
      // ...and the import exclusion, which planOffline threads into the SAME call.
      // Passing it only at the direct call sites would leave the offline pipeline —
      // the default `meta migrate` — performing no import exclusion at all.
      ...importedOption(collection),
      allow,
      renames: config.renames,
      onAmbiguous: ambiguity.onAmbiguous,
    });
  } catch (err) {
    // #258 — a primary-key move has no expressible migration; refuse loudly.
    if (isPrimaryKeyChangeError(err)) return refuseEngineError(err, PK_CHANGE_HINT, fmt);
    if (isModelRenameError(err)) return refuseEngineError(err, MODEL_RENAME_HINT, fmt);
    if (isDeclaredRenameError(err)) {
      return refuseDeclaredRenameError(err, config.renames.length, fmt);
    }
    throw err;
  }

  // `nextSnapshot` is what gets COMMITTED (it retains this run's out-of-scope
  // entries); `expected` is the governed side the emitter renders against. Equal
  // for an unscoped run.
  const { diff: diffResult, nextSnapshot, expected: governedExpected } = plan;
  logOutOfScope(plan.outOfScope, plan.importedOutOfScope ?? [], fmt);
  warnUngovernedFkTargets(plan.ungovernedFkTargetViolations);
  warnUnenforcedFkTargets("migrate", plan.unenforcedFkTargetViolations, plan.fkTargetsAllowed !== undefined);

  let rows: RowsMigration | undefined;
  try {
    rows = await planFixedRows({
      collection, root: metadata, dialect: offlineDialect, expected: governedExpected,
      changes: diffResult.changes, previous: snapshot.rows,
    });
  } catch (err) {
    if (isRowsFileError(err)) return refuseEngineError(err, ROWS_FILE_HINT, fmt);
    throw err;
  }

  const offlineNotes = [...viewRecreateNotes(diffResult.changes), ...(rows?.notices ?? [])];
  // Which comparison ran (every Postgres run says so): this one never reads the database, so
  // a change somebody made there by hand is not seen here.
  if (config.dialect === "postgres") {
    offlineNotes.unshift("compared the metadata with the committed snapshot; no database was read, so a change "
      + "made directly in the database is not seen here (meta migrate --from-db or meta verify --db compares with it).");
  }
  const offlineResult = (extra: Partial<MigrateResultShape>): MigrateResultShape => ({
    dialect: offlineDialect,
    displayUrl: "",
    changeCounts: withRowsCount(summarizeChanges(diffResult.changes), rows),
    ...migrateResultDefaults(config.dryRun),
    format: config.format,
    notes: offlineNotes,
    ...extra,
  });
  const refused = refusedChanges(diffResult, ambiguity.unresolved(diffResult.changes));
  if (refused.length > 0) {
    const blocked = blockedEntriesFor(refused, diffResult.changes, buildOffline(), renameEditor(metadata, collection));
    logBlocked(blocked);
    if (fmt !== "text") emitStructured(migrateResultToData(offlineResult({ blocked, warnings: renameWarnings })), fmt);
    return 1;
  }
  const rowsOnly = diffResult.changes.length === 0 && writesRows(rows);
  if (diffResult.changes.length === 0 && !rowsOnly) {
    if (rows?.recordChanged === true && !config.dryRun) {
      await writeSnapshot(path, withRowsRecord(snapshot, rows.records));
    }
    finishMigrate(fmt, [`migrate: no changes`, ...narratedNotes(offlineNotes)], migrateResultToData(offlineResult({ warnings: renameWarnings })));
    return 0;
  }
  const offlineWarnings = [...renameWarnings, ...warnDataHazards(diffResult.hazards), ...warnAdvisories(diffResult.advisories)];

  const emitResult = withRowsSql(rowsOnly ? NO_SCHEMA_SQL : emit(diffResult.changes, {
    dialect: config.dialect,
    expectedSchema: governedExpected,
    actualSchema: snapshot,
    appendOnlyTables: appendOnlyTablesOf(metadata),
    ...(snapshot.meta ? { actualMeta: snapshot.meta } : {}),
  }), rows);

  // The emitter's own notices (e.g. a view dropped and recreated, its grants carried over).
  offlineNotes.push(...(emitResult.notices ?? []));

  if (config.dryRun) {
    const sql = { up: emitResult.up, down: emitResult.down };
    finishMigrate(
      fmt,
      [...narratedNotes(offlineNotes), sqlPreview(sql)],
      migrateResultToData(offlineResult({ sql, warnings: offlineWarnings })),
    );
    return 0;
  }

  // A preview (above) names no migration; only a write needs the slug.
  if (config.slug === undefined) {
    log.error(`migrate: --slug <name> required when there are changes (e.g., --slug add-user-shipping)`);
    emitStructuredError("migrate: --slug <name> required when there are changes", "re-run with --slug <name>", fmt);
    return 2;
  }

  // #192 — the MIGRATION FILES follow the active format's layout, while the
  // snapshot stays in `outDir` (it is metaobjects' own state). With the default
  // out-dir that separates them: snapshot in .metaobjects/migrations/, migrations
  // in the Flyway dir. With an explicit --out-dir the two coincide by the caller's
  // own choice — harmless, since the snapshot is a dotfile and Flyway scans *.sql.
  const writeDir = resolveFormatOutDir(config, metaRoot);
  await mkdir(writeDir, { recursive: true });
  const res = config.format === "flyway"
    ? await writeMigrationFlyway(
        { up: emitResult.up, down: emitResult.down },
        { dir: writeDir, slug: config.slug },
      )
    : await writeMigration(
        { up: emitResult.up, down: emitResult.down },
        { dir: writeDir, slug: config.slug },
      );
  await writeSnapshot(path, withRowsRecord(rowsOnly ? snapshot : nextSnapshot, rows?.records));
  finishMigrate(
    fmt,
    [`migrate: wrote ${res.upPath}`, `migrate: wrote ${res.downPath}`, ...narratedNotes(offlineNotes)],
    migrateResultToData(offlineResult({ writtenPaths: [res.upPath, res.downPath], warnings: offlineWarnings })),
  );
  return 0;
}

/**
 * `meta migrate --rollback <target>` — run the down.sql of every applied
 * migration newer than <target> (target retained) in reverse order, against the
 * live DB, ledger-tracked + advisory-locked. postgres/sqlite only.
 *
 * Pass `--rollback ""` (empty target) is treated as null → roll back everything.
 */
async function runRollback(
  config: ResolvedMigrateConfig,
  metaRoot: string,
  fmt: OutputFormat,
): Promise<number> {
  // databaseUrl is guaranteed defined by the caller's guard above.
  const databaseUrl = config.databaseUrl as string;

  // Rollback is destructive and runs hand-authored down.sql; there is no
  // meaningful dry-run plan (no diff to preview), so reject the combination
  // rather than silently executing.
  if (config.dryRun) {
    log.error(`migrate: --dry-run is not supported with --rollback`);
    return 2;
  }

  let kysely;
  try {
    kysely = await buildKyselyFromUrl(databaseUrl, config.dialect);
  } catch (err) {
    log.error(`migrate: ${describeError(err)}`);
    return 2;
  }
  // kysely.dialect is "sqlite" | "postgres" here — d1 is rejected upstream.
  const dialect = kysely.dialect as "sqlite" | "postgres";
  const outDir = resolvePath(metaRoot, config.outDir);
  // An empty --rollback string means "roll back everything".
  const target = config.rollback === "" ? null : (config.rollback ?? null);

  try {
    const result = await rollbackTo(kysely.db, outDir, target, { dialect });
    const summary = result.rolledBack.length > 0
      ? `rolled back ${result.rolledBack.length} migration(s): ${result.rolledBack.join(", ")}`
      : `nothing to roll back${target ? ` newer than '${target}'` : ""}`;
    finishMigrate(fmt, [`migrate: ${summary}`], { rolledBack: result.rolledBack, summary });
    return 0;
  } catch (err) {
    log.error(`migrate: rollback failed: ${describeError(err)}`);
    return 1;
  } finally {
    try {
      await kysely.close();
    } catch (err) {
      log.warn(`migrate: failed to close DB cleanly: ${describeError(err)}`);
    }
  }
}

async function runD1Migrate(
  config: ResolvedMigrateConfig,
  metaRoot: string,
  cwd: string,
  runner: WranglerRunner,
  fmt: OutputFormat = "text",
): Promise<number> {
  // Same split as `migrateCommand`: `.metaobjects/` state hangs off `metaRoot`,
  // `metaobjects.config.ts` off its own nearest-ancestor walk (#326). Recomputed
  // rather than threaded — it is a pure function of the two arguments this already
  // takes, so the two cannot disagree.
  const genRoot = resolveGenConfigDir(cwd, metaRoot);

  // 1. Resolve wrangler.toml + binding.
  const wranglerConfigPath = config.d1.wranglerConfigPath
    ? resolvePath(metaRoot, config.d1.wranglerConfigPath)
    : findWranglerConfig(metaRoot);

  if (wranglerConfigPath === undefined && config.d1.binding === undefined) {
    log.error(`migrate: no wrangler.toml found in ${metaRoot} or parents; pass --d1 <binding> to bypass`);
    return 2;
  }

  let binding: D1Binding;
  if (wranglerConfigPath !== undefined) {
    const parsed = parseWranglerConfig(wranglerConfigPath);
    try {
      binding = resolveD1Binding(parsed.d1Bindings, config.d1.binding);
    } catch (err) {
      log.error(`migrate: ${describeError(err)}`);
      return 2;
    }
  } else {
    // No wrangler config but explicit binding — let wrangler discover the DB itself.
    binding = { binding: config.d1.binding!, database_name: "", database_id: "", migrations_dir: undefined };
  }

  // The binding — and with it wrangler.toml's `migrations_dir` — is only now
  // known, so this is the earliest point d1 can honestly answer "where will
  // this run write?" (the caller skipped its own generic check for exactly
  // this reason; see the guard around that call).
  warnIfLedgerRelocated(cwd, resolveD1OutDir(config, metaRoot, binding.migrations_dir));

  // 2. Build a D1Runner closure over the wrangler runner.
  const d1Runner: D1Runner = async (sql) => {
    const args = buildWranglerExecuteArgs({
      binding: binding.binding,
      remote: config.d1.remote,
      command: sql,
      configPath: wranglerConfigPath,
    });
    const { stdout } = await runner(args, metaRoot);
    return stdout;
  };

  // 3. Load metadata. Best-effort config read for consumer providers; falls
  //    back to default core+forge bundle if metaobjects.config.ts is absent.
  let d1LoadOptions: ReturnType<typeof loadMemoryOptionsFrom> = {};
  let d1GenConfig: MetaobjectsGenConfig | undefined;
  try {
    d1GenConfig = await loadMetaobjectsConfig(genRoot);
    d1LoadOptions = loadMemoryOptionsFrom(d1GenConfig);
  } catch (e) {
    if (e instanceof RemovedNamingConfigError) {
      log.error(e.message);
      return 2;
    }
    const warning = configNotLoadedWarning(genRoot, e, "migrate");
    if (warning !== undefined) log.warn(warning);
    d1LoadOptions = {};
  }

  // Discovery and load are separate failure modes (the `meta gen` pattern);
  // `resolveCollection`'s own ERR_COLLECTION_NOT_FOUND replaces the hand-rolled
  // ENOENT sniff, with the same exit 2.
  let collection;
  try {
    collection = await resolveCollection(metaRoot);
  } catch (err) {
    log.error(describeError(err));
    return 2;
  }

  let metadata;
  try {
    metadata = await loadMemory(collection.configDir, {
      ...collectionLoadOptions(collection),
      ...d1LoadOptions,
    });
  } catch (err) {
    reportLoadError(log, MIGRATE_LOAD_ERROR_PREFIX, err);
    return 1;
  }
  // rc.21 part B (I2): an extender whose view now returns every row of a TPH base.
  warnWidenedExtenders(metadata, (line) => log.warn(line));
  const schema = resolveSchemaBuild(collection, d1GenConfig, fmt);
  if (typeof schema === "number") return schema;
  warnReferentialActionConflicts(metadata, collection, schema);
  warnRenames(metadata, collection);
  warnDecimalPrecision(metadata, collection, "d1");

  // 4. Build expected schema + introspect actual.
  const expectedViews = buildProjectionViews(metadata, { dialect: "d1" });
  const built = buildExpectedSchemaWithProvenance(metadata, { ...schema, dialect: "d1", views: expectedViews });
  const scopeRc = refuseScopeMismatch(collection, () => built.provenance, fmt);
  if (scopeRc !== undefined) return scopeRc;
  // Per-command scope — both-sided, exactly as on the Kysely path above.
  let actual;
  try {
    actual = await introspectD1({
      runner: d1Runner,
      binding: binding.binding,
      remote: config.d1.remote,
      configPath: wranglerConfigPath,
    });
  } catch (err) {
    log.error(`migrate: failed to introspect D1: ${describeError(err)}`);
    return 2;
  }
  const scoped = scopeExpectedSchema(built, collection.inMigrateScope, { prior: actual, ...importedOption(collection) });
  const expected = scoped.snapshot;
  logOutOfScope(scoped.outOfScope, scoped.importedOutOfScope ?? [], fmt);
  warnUngovernedFkTargets(scoped.ungovernedFkTargetViolations);
  warnUnenforcedFkTargets("migrate", scoped.unenforcedFkTargetViolations, scoped.fkTargetsAllowed !== undefined);

  // 5. Diff.
  const allow = tokensToAllowOptions(config.allow);
  const ambiguity = ambiguousRenames(config.onAmbiguous, allow);
  let diffResult;
  try {
    diffResult = await diff({
      // The three scoped-diff obligations, exactly as on the online path above.
      ...scopedDiffInputs(scoped, collectUnmanagedNames(metadata)),
      provenance: built.provenance,
      ...(built.columnProvenance !== undefined ? { columnProvenance: built.columnProvenance } : {}),
      actual,
      // D1 is SQLite at the SQL level — the dialect activates the sqlite diff
      // semantics (structural FK matching: SQLite stores no FK names; CHECK
      // evolution via recreate-and-copy). Omitting it left composite-FK /
      // @constraintName models churning and enum @values changes silent on D1.
      dialect: "d1",
      allow,
      renames: config.renames,
      // #258 — adopting a live D1 DB whose PRIMARY KEY differs from the metadata identity
      // has no expressible migration; refuse loudly instead of emitting SQL that drops
      // the constraint and breaks referencing FKs at apply (same failure as the online path).
      refusePrimaryKeyChange: true,
      onAmbiguous: ambiguity.onAmbiguous,
    });
  } catch (err) {
    // #258 — a primary-key move has no expressible migration; refuse loudly.
    if (isPrimaryKeyChangeError(err)) return refuseEngineError(err, PK_CHANGE_HINT, fmt);
    if (isModelRenameError(err)) return refuseEngineError(err, MODEL_RENAME_HINT, fmt);
    if (isDeclaredRenameError(err)) {
      return refuseDeclaredRenameError(err, config.renames.length, fmt);
    }
    throw err;
  }

  // Migration dir resolution — same convention `warnIfLedgerRelocated` was
  // just given above, so the two cannot drift apart.
  const migrationsDir = resolveD1OutDir(config, metaRoot, binding.migrations_dir);
  const rowsRecordPath = d1RowsRecordPath(migrationsDir);
  let rows: RowsMigration | undefined;
  try {
    rows = await planFixedRows({
      collection, root: metadata, dialect: "d1", expected, changes: diffResult.changes,
      previous: await readD1RowsRecord(rowsRecordPath),
      query: async (q) => parseD1Rows(await d1Runner(q)),
    });
  } catch (err) {
    if (isRowsFileError(err)) return refuseEngineError(err, ROWS_FILE_HINT, fmt);
    throw err;
  }

  const changeCounts = withRowsCount(summarizeChanges(diffResult.changes), rows);
  const d1Notes = [...viewRecreateNotes(diffResult.changes), ...(rows?.notices ?? [])];
  warnDataHazards(diffResult.hazards);
  warnAdvisories(diffResult.advisories);

  // Views are emitted by the one schema-diff path: renderD1Files = renderSqlite (which
  // renders view DDL) + the D1 safety pass (applied inside it, stripping the
  // BEGIN/COMMIT + PRAGMA that recreate-and-copy emits). There is no separate
  // view-migration emitter; introspectD1 now reads view bodies so unchanged views
  // produce no change and body changes emit a DROP+CREATE.
  const d1Result = (extra: Partial<MigrateResultShape>): MigrateResultShape => ({
    dialect: "d1",
    displayUrl: binding.binding,
    changeCounts,
    // No `format` key here on purpose: every d1 output this build ships was produced
    // without it; adding it would change bytes the tests pin.
    ...migrateResultDefaults(config.dryRun),
    ...extra,
  });
  const rowsOnly = diffResult.changes.length === 0 && writesRows(rows);
  if (diffResult.changes.length === 0 && !rowsOnly) {
    if (rows?.recordChanged === true && !config.dryRun) await writeD1RowsRecord(rowsRecordPath, rows.records);
    finishMigrate(fmt, [`migrate: no schema changes for d1 binding '${binding.binding}'`], migrateResultToData(d1Result({})));
    return 0;
  }

  // 6. Emit (with D1 safety pass) + write Wrangler migration files.
  const refused = refusedChanges(diffResult, ambiguity.unresolved(diffResult.changes));
  if (refused.length > 0) {
    const blocked = blockedEntriesFor(refused, diffResult.changes, built, renameEditor(metadata, collection));
    logBlocked(blocked);
    if (fmt !== "text") emitStructured(migrateResultToData(d1Result({ blocked })), fmt);
    return 1;
  }
  // Usually one file. A renamed table that is also rebuilt takes two: D1 runs a file as one
  // transaction and has no way to switch foreign keys off for the rebuild alone.
  const files: EmitResult[] = rowsOnly ? [NO_SCHEMA_SQL] : renderD1Files(diffResult.changes, expected, actual.meta, actual);
  files.push(withRowsSql(files.pop()!, rows));
  d1Notes.push(...files.flatMap((f) => f.notices ?? []));

  if (config.dryRun) {
    const sql = {
      up: files.map((f) => f.up).join("\n"),
      down: files.map((f) => f.down).reverse().join("\n"),
    };
    finishMigrate(fmt, [...narratedNotes(d1Notes), sqlPreview(sql)], migrateResultToData(d1Result({ sql, notes: d1Notes })));
    return 0;
  }

  // A preview (above) names no migration; only a write needs the slug.
  if (config.slug === undefined) {
    log.error(`migrate: --slug <name> required when there are changes`);
    emitStructuredError("migrate: --slug <name> required when there are changes", "re-run with --slug <name>", fmt);
    return 2;
  }

  const writtenPaths: string[] = [];
  for (const { up, down } of files) {
    const written = await writeMigrationD1({ up, down }, { dir: migrationsDir, slug: config.slug });
    writtenPaths.push(written.upPath, written.downPath);
  }
  if (rows?.recordChanged === true) await writeD1RowsRecord(rowsRecordPath, rows.records);
  finishMigrate(
    fmt,
    [
      ...writtenPaths.map((p) => `migrate: wrote ${p}`),
      ...Object.entries(changeCounts).map(([kind, count]) => `  ${kind}: ${count}`),
      ...narratedNotes(d1Notes),
    ],
    migrateResultToData(d1Result({ writtenPaths, notes: d1Notes })),
  );

  // 7. Optional --apply: run `wrangler d1 migrations apply`.
  if (config.d1.autoApply) {
    return await runWranglerApply(
      binding.binding,
      binding.database_name,
      config.d1.remote,
      wranglerConfigPath,
      config.yes,
    );
  }

  return 0;
}

async function runWranglerApply(
  bindingName: string,
  databaseName: string,
  remote: boolean,
  wranglerConfigPath: string | undefined,
  yes: boolean,
): Promise<number> {
  if (remote && !yes) {
    // Progress, not output: stderr, so it never lands in front of a document on stdout.
    log.warn(
      `Applying to remote D1 '${databaseName}' (binding=${bindingName}) in 2s — Ctrl+C to abort or pass --yes to skip this pause.`,
    );
    await new Promise<void>((r) => setTimeout(r, 2000));
  }
  const applyArgs = ["d1", "migrations", "apply", bindingName, remote ? "--remote" : "--local"];
  if (wranglerConfigPath !== undefined) applyArgs.push("--config", wranglerConfigPath);

  return await new Promise<number>((resolve) => {
    const child = spawn("wrangler", applyArgs, { stdio: "inherit" });
    child.on("error", (err) => {
      log.error(`migrate: failed to run wrangler: ${describeError(err)}`);
      resolve(2);
    });
    child.on("close", (code) => resolve(code ?? 1));
  });
}

