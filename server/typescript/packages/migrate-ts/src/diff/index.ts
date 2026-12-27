import type {
  SchemaSnapshot, TableDescriptor, ColumnDescriptor, IndexDescriptor, FkDescriptor,
  ViewDescriptor, ViewChangeReason,
  DependentRelation,
  Change, ChangeStatus, DiffResult, AllowOptions, AmbiguousCallback, Dialect,
  CheckDescriptor, ColumnDefault, NameChange, DeclaredRename, ExprCanonPath,
  SchemaAdvisory,
} from "../types.js";
import { PG_IDENTIFIER_MAX_BYTES, pgStoredIdentifier } from "../types.js";
import type { SqlType } from "../sql-type.js";
import { sqlTypeEquals } from "../sql-type.js";
import { applyStatus } from "./status.js";
import { PrimaryKeyChangeError } from "../errors.js";
import type { ColumnProvenance, SchemaProvenance } from "../expected-schema.js";
import { detectColumnRenames, detectTableRenames, type RenameDiagnosticsContext } from "./rename-heuristic.js";
import { firstViewSqlDifference, firstViewSqlDifferenceInSelectList, viewSqlEquals } from "../view-sql-compare.js";
import { viewReplaceIsLegal, type ViewReplaceProbe } from "../view-replace.js";
import { liveViewReadsTable, sqlNamesIdentifier, viewSelectsStar } from "../view-reads.js";
import { viewsNamingRenamedColumns } from "../view-change-reason.js";
import { expectedFromShadow, shadowIdentityProbe, type ShadowSchemaSource } from "../shadow-expected.js";
import { checkExprEquals, checkExprRespelledNullSafe, normalizeCheckExpr, renameExprIdentifiers } from "../check-expr-compare.js";
import { checkMatchesLive, columnDefaultMatchesLive, indexExprMatchesLive, NO_EXPR_CANON, type ExprCanon, type ExprCanonProbe, type IndexExprCanon } from "../expr-canon.js";
import { isPgAutoSequenceDefault } from "../pg-identity-default.js";
import { DEFAULT_DB_SCHEMA_POSTGRES } from "@metaobjectsdev/metadata";
import { qualifiedDbName, renameSource } from "../qualified-name.js";
import {
  applyColumnRenames, applyTableRenames, flagsBeyondModel, resolveColumnRenames, resolveTableRenames,
  resolveViewRenames, type Renamed,
} from "./model-renames.js";
import { columnDefaultsEqual } from "../column-default.js";
import { schemaSpread } from "../schema-spread.js";
import { dataHazardOf } from "../hazards.js";

export interface DiffArgs {
  expected: SchemaSnapshot;
  actual: SchemaSnapshot;
  allow?: AllowOptions;
  onAmbiguous?: AmbiguousCallback;
  /**
   * Renames the author declares (`--rename-table` / `--rename-column`). Each resolves its
   * drop+add pair as a rename before the heuristic runs, without asking `onAmbiguous`; one
   * that finds no such pair throws {@link DeclaredRenameError} rather than falling back to
   * drop+add. Set by migration generation only — the drift/verify path never renames.
   */
  renames?: readonly DeclaredRename[];
  /**
   * Table-name patterns to ignore on both sides of the diff. Tables matching
   * any pattern are excluded from comparison — neither create-table nor
   * drop-table changes are emitted for them, and they're omitted from index/
   * fk passes. Supports exact names and `*` glob wildcards.
   *
   * Defaults to [`__drizzle_migrations`] when omitted so the Drizzle migration-
   * tracking table doesn't surface as a drop. Pass `[]` explicitly to disable
   * the default. Pass additional patterns to extend.
   */
  ignoreTables?: string[];
  /**
   * Restrict the diff to a set of DB schemas. A table whose schema is not in this
   * set is excluded from BOTH sides — neither created/altered nor dropped.
   *
   * When omitted, the scope is **auto-derived from the schemas the expected
   * (metadata) side declares**: the model manages only the schemas it actually
   * mentions, so a table living in a schema the model never declares belongs to
   * another owner (e.g. a downstream app's schema sharing the same database) and is
   * left untouched. This makes per-owner drift gates clean without manual config —
   * a model that declares only `public` ignores a co-located downstream-app schema,
   * and vice versa. Pass an explicit set to override; pass nothing for the smart default.
   *
   * Auto-scoping is skipped when the expected side declares no tables at all
   * (nothing to manage → prior whole-DB behavior is preserved).
   */
  scopeSchemas?: string[];
  /**
   * Qualified physical names (`schema.name`, schema defaulting to Postgres `public`)
   * of DB objects declared `@unmanaged` (#208 §7). Excluded from the ACTUAL side of the
   * diff, so a declared-external table/view is never proposed for drop — silence, not a
   * policy-gated drop. They are already absent from `expected` (skipped in
   * buildExpectedSchema Pass 1 / buildProjectionViews), so no create is proposed either.
   * Net: the tool leaves a declared-external object entirely alone. Compute via
   * `collectUnmanagedNames`; the format matches `tableIdentity`/`viewIdentity`.
   */
  unmanagedNames?: string[];
  /** Dialect; CHECK-constraint evolution on existing tables is emitted for postgres only. */
  dialect?: Dialect;
  /**
   * Postgres: asks the live database whether a changed view can be replaced in place
   * (`postgresViewReplaceProbe`). A view is planned as `replace-view` only when the probe
   * proves `CREATE OR REPLACE VIEW` legal. Without a probe (an offline plan against the
   * committed snapshot), or when it cannot answer, the plan is DROP + CREATE.
   */
  viewReplaceProbe?: ViewReplaceProbe;
  /**
   * Postgres: asks the live database how it stores each expected CHECK and index expression
   * (`postgresExprCanonProbe`), so those are compared as the plain strings Postgres produced
   * instead of through the string normaliser. Without a probe (an offline plan against the
   * committed snapshot, SQLite, D1), or for any expression the probe cannot answer (a
   * read-only connection, no TEMP privilege, an expression that does not compile against
   * the live columns), the normaliser decides exactly as it always has.
   */
  exprCanonProbe?: ExprCanonProbe;
  /**
   * Postgres: the primary path. A scratch (shadow) database the expected schema is applied to;
   * when it resolves a catalog, drift is the diff of that catalog against `actual` (see
   * shadow-expected.ts) and `exprCanonProbe` is not consulted. When it resolves none,
   * `exprCanonProbe` answers, and without one the string normaliser does.
   */
  shadowSchema?: ShadowSchemaSource;
  /**
   * #258 — refuse (throw {@link PrimaryKeyChangeError}) when an existing table's live
   * PRIMARY KEY differs from the metadata identity. There is no primary-key change kind
   * in the emitter, so such a move would silently degrade into add-column + drop-column
   * and leave the table with no PK, breaking referencing FKs at apply time. Set by the
   * migration-generation path (snapshot/plan.ts); left unset by the read-only drift/verify
   * path so `meta verify` keeps reporting drift rather than throwing. Off by default —
   * existing callers are byte-identical.
   */
  refusePrimaryKeyChange?: boolean;
  /**
   * Optional table provenance (`qualifiedDbName(table)` → `entity.resolutionKey()`) from
   * {@link buildExpectedSchemaWithProvenance}. Used by declared-rename refusals and
   * ambiguous-rename messages to name the model object behind a table.
   */
  provenance?: SchemaProvenance | undefined;
  /**
   * Optional column provenance (`<qualifiedDbName(table)>.<column>` → `pkg::Object.field`)
   * from {@link buildExpectedSchemaWithProvenance}. Used by declared-rename refusals and
   * ambiguous-rename messages to resolve a field name to its database column and table.
   */
  columnProvenance?: ColumnProvenance | undefined;
}

const ALLOWED: ChangeStatus = { state: "allowed" };

/**
 * Default ignore-table patterns. Catches migration-tracking and replication
 * sidecar tables that downstream tools (Drizzle, litestream) create automatically.
 */
const DEFAULT_IGNORE_TABLES: string[] = [
  "__drizzle_migrations",
  "_litestream_*",
];

/**
 * Normalize undefined schema to "public" (Postgres default) for comparison purposes.
 * Allows snapshots from buildExpectedSchema (often undefined) to compare equal to
 * snapshots from introspect (always populated for Postgres).
 *
 * For SQLite (no schema concept), every table has schema=undefined, so this maps
 * all tables to the same "public." prefix — harmless and preserves existing behavior.
 *
 * `qualifiedDbName` is THE definition (qualified-name.ts): the act-side exclusion
 * sets — declared-`@unmanaged` and out-of-scope — are matched against these keys, so
 * a second spelling here would silently un-suppress an object and propose its drop.
 */
const tableIdentity = qualifiedDbName;

function tableMatchesPattern(name: string, pattern: string): boolean {
  if (pattern.includes("*")) {
    const regex = new RegExp(
      "^" + pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$",
    );
    return regex.test(name);
  }
  return name === pattern;
}

function shouldIgnoreTable(name: string, patterns: string[]): boolean {
  return patterns.some((p) => tableMatchesPattern(name, p));
}

/**
 * Compares an expected schema (from metadata) against an actual schema (from introspection)
 * and produces the change list to bring actual → expected. Always returns a Promise.
 *
 * Per spec §6.
 *
 * Accepts either the full DiffArgs object, or positional (expected, actual[, opts]) for
 * convenience in tests and simple callers.
 */
export async function diff(args: DiffArgs): Promise<DiffResult>;
export async function diff(expected: SchemaSnapshot, actual: SchemaSnapshot, opts?: Omit<DiffArgs, "expected" | "actual">): Promise<DiffResult>;
export async function diff(
  argsOrExpected: DiffArgs | SchemaSnapshot,
  actualMaybe?: SchemaSnapshot,
  optsMaybe?: Omit<DiffArgs, "expected" | "actual">,
): Promise<DiffResult> {
  // Normalize args.
  const given: DiffArgs = isDiffArgs(argsOrExpected)
    ? argsOrExpected
    : { expected: argsOrExpected, actual: actualMaybe!, ...(optsMaybe ?? {}) };
  // Postgres, primary path: the expected side becomes the shadow database's own catalog.
  const shadowAnswer = given.dialect === "postgres" && given.shadowSchema !== undefined
    ? await given.shadowSchema(given.expected)
    : undefined;
  const shadow = shadowAnswer !== undefined && "catalog" in shadowAnswer ? shadowAnswer.catalog : undefined;
  const args: DiffArgs = shadow !== undefined ? { ...given, expected: expectedFromShadow(shadow, given.expected) } : given;

  const changes: Change[] = [];

  const ignorePatterns = args.ignoreTables ?? DEFAULT_IGNORE_TABLES;

  // Schema scope (see DiffArgs.scopeSchemas): an explicit set, else the schemas the
  // expected/metadata side declares (the smart default — the model owns only the
  // schemas it mentions), else null = no scoping (empty model → prior whole-DB
  // behavior). A table outside the scope is excluded from both sides, so a
  // co-located schema owned by another app is neither dropped nor reported.
  const declaredSchemas = new Set([
    ...args.expected.tables.map((t) => t.schema ?? DEFAULT_DB_SCHEMA_POSTGRES),
    // A model that declares views in a schema with no table of its own (e.g. an
    // API/read-model schema like `acme_api` sitting alongside an all-`public`
    // entity model) must still bring that schema into scope — otherwise its
    // views are silently excluded from BOTH sides of the diff (never compared,
    // so real drift in an opaque @sql body or a genuine missing/extra view goes
    // undetected) rather than gated on it as an owned schema.
    ...args.expected.views.map((v) => v.schema ?? DEFAULT_DB_SCHEMA_POSTGRES),
  ]);
  const scopeSchemas: Set<string> | null =
    args.scopeSchemas !== undefined
      ? new Set(args.scopeSchemas)
      : declaredSchemas.size > 0
        ? declaredSchemas
        : null;
  const inScope = (schema: string | undefined): boolean =>
    scopeSchemas === null || scopeSchemas.has(schema ?? DEFAULT_DB_SCHEMA_POSTGRES);

  // #208 §7 — declared-@unmanaged qualified names. Excluded from the ACTUAL side only:
  // an @unmanaged object is already absent from `expected`, so dropping it from actual
  // too means the diff never proposes create OR drop for it — silence, not a gated drop.
  const unmanaged = new Set(args.unmanagedNames ?? []);

  // Key tables on (schema, name) identity — same table name in different schemas
  // are distinct entities. tableIdentity normalizes undefined → "public".
  const expectedTables = new Map(
    args.expected.tables
      .filter((t) => !shouldIgnoreTable(t.name, ignorePatterns) && inScope(t.schema))
      .map((t) => [tableIdentity(t), t] as const),
  );
  const actualTables = new Map(
    args.actual.tables
      .filter(
        (t) =>
          !shouldIgnoreTable(t.name, ignorePatterns) &&
          inScope(t.schema) &&
          !unmanaged.has(tableIdentity(t)),
      )
      .map((t) => [tableIdentity(t), t] as const),
  );

  // Before anything is compared: the renames the model itself records. The tables of a schema
  // the model does not declare take part, because a table may have moved out of one; only a
  // table that did is then compared.
  const everyActualTable = new Map(
    args.actual.tables
      .filter((t) => !shouldIgnoreTable(t.name, ignorePatterns) && !unmanaged.has(tableIdentity(t)))
      .map((t) => [tableIdentity(t), t] as const),
  );
  const modelTables = resolveTableRenames(expectedTables, everyActualTable, args.renames ?? []);
  for (const { from } of modelTables.pairs) actualTables.set(tableIdentity(from), from);

  // Pass 1: tables present in expected but not actual → create-table + add-index + add-fk
  // Indexes and FKs are separate SQL statements (not part of CREATE TABLE), so they
  // must be emitted as individual changes even for brand-new tables.
  for (const [id, table] of expectedTables) {
    if (!actualTables.has(id)) {
      changes.push({ kind: "create-table", table, ...schemaSpread(table.schema), status: ALLOWED });
      for (const index of table.indexes) {
        changes.push({
          kind: "add-index", table: table.name, ...schemaSpread(table.schema),
          index, status: ALLOWED,
        });
      }
      for (const fk of table.foreignKeys) {
        changes.push({
          kind: "add-fk", table: table.name, ...schemaSpread(table.schema),
          fk, status: ALLOWED,
        });
      }
      // CHECK constraints are inlined into the CREATE TABLE DDL at emit time
      // (both postgres and sqlite support inline CHECK), so they ride on
      // `create-table.table.checks` rather than as separate add-check changes.
      // For brand-new tables no add-check is emitted here; existing-table CHECK
      // evolution (add/drop on tables present on both sides) is handled by
      // diffTableChecks in Pass 2.
    }
  }
  // Pass 1b: tables present in actual but not expected → drop-table
  // Attach _columns side-channel so detectTableRenames can compare column sets.
  for (const [id, t] of actualTables) {
    if (!expectedTables.has(id)) {
      const dropChange: Change & { _columns?: ColumnDescriptor[] } = {
        kind: "drop-table", table: t.name, ...schemaSpread(t.schema), restore: t, status: ALLOWED,
      };
      dropChange._columns = t.columns;
      changes.push(dropChange);
    }
  }

  // Pass 1c: table renames, resolved BEFORE Pass 2. A renamed table is then diffed like
  // any table present on both sides (diffRenamedTables), and its columns are never
  // scanned as orphaned drop/add pairs by the column heuristic in Pass 3.
  const renameCtx: RenameDiagnosticsContext = {
    expectedTables,
    actualTables,
    ...(args.provenance !== undefined ? { provenance: args.provenance } : {}),
    ...(args.columnProvenance !== undefined ? { columnProvenance: args.columnProvenance } : {}),
  };
  applyTableRenames(changes, modelTables.pairs);
  await detectTableRenames(
    changes, args.onAmbiguous, flagsBeyondModel(args.renames, modelTables.pairs, new Map()), renameCtx);
  let exprCanonPath: ExprCanonPath = "normaliser";
  let canonProbe: ExprCanonProbe | undefined;
  if (args.dialect === "postgres") {
    if (shadow !== undefined) { canonProbe = shadowIdentityProbe; exprCanonPath = "shadow"; }
    else if (args.exprCanonProbe !== undefined) { canonProbe = args.exprCanonProbe; exprCanonPath = "probe"; }
  }
  const probed = await probeExprCanon(canonProbe, args.dialect, changes, expectedTables, actualTables);
  // A snapshot older than formatVersion 4 never recorded identity or comments: unknown, not absent.
  const catalog = shadow !== undefined && given.expected.meta?.identityAndCommentsUnknown !== true;
  const canon: ExprCanon = catalog ? { ...probed, catalog: true } : probed;
  const { renamed, predecessors } = diffRenamedTables(changes, expectedTables, actualTables, args.dialect, canon);

  // The columns the model says were renamed, for every table that is on both sides by now.
  const modelColumns = new Map<string, Renamed<ColumnDescriptor>[]>();
  const advisories: SchemaAdvisory[] = [...modelTables.advisories];
  for (const [id, expectedTable] of expectedTables) {
    const live = predecessors.get(id) ?? actualTables.get(id);
    if (live === undefined) continue;
    const found = resolveColumnRenames(expectedTable, live, args.renames ?? []);
    if (found.pairs.length > 0) modelColumns.set(id, found.pairs);
    advisories.push(...found.advisories);
  }

  // Pass 2: tables in both → compare columns/indexes/FKs
  const demotedKeys: { table: TableDescriptor; columns: readonly string[] }[] = [];
  const renamedConstraints = new Map<string, ReadonlyMap<string, string>>();
  for (const [id, expectedTable] of expectedTables) {
    const actualTable = actualTables.get(id);
    if (!actualTable) continue;
    // An FK onto a renamed table follows the rename in the engine — compare it as such.
    if (args.dialect !== "postgres") {
      diffTablePair(expectedTable, withRenamedRefTables(actualTable, renamed), changes, args.dialect, canon);
      continue;
    }
    // Postgres: a constraint or index whose only change is its name is renamed in place, and so
    // is a primary key. A unique key that changed only between index and constraint is promoted
    // in place, or demoted by drop and re-create.
    const tableChanges: Change[] = [];
    diffTablePair(expectedTable, withRenamedRefTables(actualTable, renamed), tableChanges, args.dialect, canon);
    const { constraintRenames, indexRenames, rest } = pairNameOnlyChanges(tableChanges, textColumnsOf(actualTable), canon);
    const pk = primaryKeyRename(expectedTable, actualTable, actualTable.name);
    if (pk !== undefined) constraintRenames.push(pk);
    // A renamed key is compared for its kind under the name it is renamed to: a live UNIQUE
    // constraint renamed onto a key the conventions want as a plain index is renamed AND
    // demoted, in one migration. The rename runs first, so the demotion uses the new name.
    const { promotions, demotions } = uniqueKindChanges(
      expectedTable, withRenamedIndexes(actualTable, [...constraintRenames, ...indexRenames]), canon);
    if (constraintRenames.length > 0) renamedConstraints.set(id, new Map(constraintRenames.map((r) => [r.from, r.to])));
    if (constraintRenames.length > 0 || indexRenames.length > 0 || promotions.length > 0) {
      changes.push({
        kind: "rename-constraints", table: expectedTable.name, ...schemaSpread(expectedTable.schema),
        ...(constraintRenames.length > 0 ? { constraintRenames } : {}),
        ...(indexRenames.length > 0 ? { indexRenames } : {}),
        ...(promotions.length > 0 ? { uniquePromotions: promotions } : {}),
        status: ALLOWED,
      });
    }
    changes.push(...rest);
    for (const d of demotions) {
      const sx = schemaSpread(expectedTable.schema);
      changes.push({ kind: "drop-index", table: expectedTable.name, ...sx, index: d.live.name, restore: d.live, status: ALLOWED });
      changes.push({ kind: "add-index", table: expectedTable.name, ...sx, index: d.want, status: ALLOWED });
      demotedKeys.push({ table: expectedTable, columns: d.live.columns });
    }
  }
  // A demoted UNIQUE constraint is dropped, and Postgres refuses that while a foreign key
  // relies on it, so each such FK is dropped first and added back once the index exists.
  if (demotedKeys.length > 0) refitForeignKeysOnto(demotedKeys, actualTables, expectedTables, renamedConstraints, changes);

  // Pass 2b: views. Identity is (schema, name). How "changed" is decided is
  // DIALECT-DEPENDENT — see diffViews.
  const expectedViewsInScope = args.expected.views.filter((v) => inScope(v.schema));
  // #208 §7 — a declared-@unmanaged view is dropped from the actual side so it produces
  // no drop-view (it's absent from expected, so no create-view either): full silence.
  const actualViewsInScope = args.actual.views.filter(
    (v) => inScope(v.schema) && !unmanaged.has(viewIdentity(v)),
  );
  // On the shadow path a view's body is Postgres's deparse of the shadow's copy, compared
  // with the deparse of the live one.
  const catalogBodies = new Map((shadow?.views ?? []).flatMap((v) => (v.sql !== undefined ? [[viewIdentity(v), v.sql] as const] : [])));
  await diffViews(expectedViewsInScope, actualViewsInScope, changes, args.dialect, args.viewReplaceProbe, catalogBodies);
  for (const { from, to } of resolveViewRenames(expectedViewsInScope, actualViewsInScope)) {
    for (const c of changes) {
      if (c.kind === "drop-view" && viewIdentity({ name: c.view, schema: c.schema }) === viewIdentity(from)) {
        c.replacedBy = viewIdentity(to);
      }
    }
  }

  // Pass 2c: a change that disturbs the table under a view forces the view to be
  // dropped before and recreated after — postgres blocks ALTER on a column a view
  // depends on; sqlite/d1 rebuild the table via recreate-and-copy for column, FK, AND
  // CHECK/enum changes (#243), any of which strands the view. Body-unchanged dependent
  // views get no change from Pass 2b, so this is where they're picked up.
  recreateViewsDependingOnChangedTables(expectedViewsInScope, actualViewsInScope, changes, args.dialect);

  // Any drop-view (from Pass 2b or 2c) that would destroy relations we do NOT manage
  // must say so — a plain DROP fails at apply, and a CASCADE destroys them for good.
  //
  // Deliberately fed the UNSCOPED actual views: CASCADE does not respect our schema
  // scoping. A downstream application's view lives in ITS OWN schema — precisely the
  // schema the model never declares, and therefore the one scoping filters out — and
  // that is exactly the object a cascade must not destroy silently.
  annotateViewDropDependents(args.actual.views, changes);

  // A live view this tool neither rewrites nor drops stays in place and blocks a column drop
  // at apply. Whether a planned drop-view/replace-view is itself blocked is decided by the
  // statuses, so assign them first; applyStatus below assigns them again over the final list.
  applyStatus(changes, args.allow ?? {});
  annotateUnownedColumnReaders(args.actual.views, changes);

  // Pass 3: column renames (table renames were resolved in Pass 1c), the model's own first. A
  // renamed column that also changed is compared with its old self under its new name.
  for (const [id, pairs] of modelColumns) {
    const table = expectedTables.get(id)!;
    applyColumnRenames(changes, table, pairs, ({ from, to }) => {
      const reshaped: Change[] = [];
      diffTableColumns(
        { ...table, columns: [to] }, { ...table, columns: [{ ...from, name: to.name }] },
        reshaped, args.dialect, canon);
      return reshaped;
    });
  }
  const flags = flagsBeyondModel(args.renames, modelTables.pairs, modelColumns)?.filter((d) => d.kind === "column");
  await detectColumnRenames(changes, args.onAmbiguous, flags, {
    ...renameCtx,
    renamedTables: renamed,
    predecessors,
  });
  // Pass 3b: a renamed column carries the constraints and indexes named after it.
  await carryThroughColumnRenames(changes, args.dialect, (id) => {
    const live = predecessors.get(id) ?? actualTables.get(id);
    return live === undefined ? NO_TEXT_COLUMNS : textColumnsOf(live);
  }, canonProbe === undefined ? undefined : {
    probe: canonProbe,
    liveOf: (id) => predecessors.get(id) ?? actualTables.get(id),
    expectedOf: (id) => expectedTables.get(id),
  });

  // Strip the rename-detection side-channel fields before status assignment / return.
  for (const c of changes) {
    type Aug = Change & { _sqlType?: unknown; _nullable?: unknown; _columns?: unknown };
    delete (c as Aug)._sqlType;
    delete (c as Aug)._nullable;
    delete (c as Aug)._columns;
  }

  // #258: refuse a primary-key MOVE at generation time. There is no primary-key change
  // kind, so a table whose live PK differs from the metadata identity would degrade into
  // an add-column + drop-column and lose the constraint (breaking referencing FKs at
  // apply). Runs after rename detection so a PK column that was merely RENAMED (PK
  // preserved by the engine) is not mistaken for a move. Gated by refusePrimaryKeyChange
  // so only migration generation refuses; the read-only drift/verify path is unchanged.
  if (args.refusePrimaryKeyChange === true) {
    // A renamed table is checked against its live predecessor (Pass 1c's `predecessors`):
    // its columns are diffed too.
    for (const [id, expectedTable] of expectedTables) {
      const actualTable = actualTables.get(id) ?? predecessors.get(id);
      if (actualTable === undefined) continue; // create-table: PK is inline, not a move
      assertPrimaryKeyUnchanged(expectedTable, actualTable, changes);
    }
  }

  applyStatus(changes, args.allow ?? {});
  const createdTables = new Set(
    changes
      .filter((c): c is Extract<Change, { kind: "create-table" }> => c.kind === "create-table")
      .map((c) => tableIdentity({ name: c.table.name, ...schemaSpread(c.schema) })),
  );
  return {
    changes,
    blocked: changes.filter((c) => c.status.state === "blocked"),
    hazards: changes.flatMap((c) => dataHazardOf(c, createdTables) ?? []),
    advisories: [
      ...advisories,
      ...intervalAsStringAdvisories(expectedTables, (id) => actualTables.get(id) ?? predecessors.get(id)),
      ...(args.dialect === "sqlite" || args.dialect === "d1" ? sequenceNotAppliedAdvisories(changes) : []),
      ...viewsNamingRenamedColumns(changes),
    ],
    ...(args.dialect === "postgres" ? { exprCanonPath } : {}),
    ...(shadowAnswer !== undefined && "unavailable" in shadowAnswer ? { shadowUnavailable: shadowAnswer.unavailable } : {}),
  };
}

/**
 * A resolved table rename replaced its drop/create pair, but two things are still wrong:
 * Pass 1 queued the new name's indexes and FKs as if the table were being created, and
 * nothing has compared the table itself. `ALTER TABLE … RENAME TO` carries every index,
 * FK and CHECK the table owns, so re-creating them fails the apply (`relation … already
 * exists`) and dropping them in the down loses them.
 *
 * So: discard those queued adds, diff the renamed table against its declaration exactly
 * as Pass 2 diffs a table present on both sides, and — on Postgres — fold a constraint or
 * index whose only difference is its NAME (the table-derived `<table>_<col>_fk` / `_chk`)
 * into the rename-table change as a rename. SQLite/D1 fold nothing: they key FKs by column
 * set and CHECKs by expression, so neither surfaces a name-only difference, and an index
 * renamed alongside the table stays a native DROP INDEX + CREATE INDEX (SQLite has no
 * index rename).
 *
 * Returns `renamed` (qualified old name → new name) for FKs onto a renamed table, and
 * `predecessors` (new identity → live table) for the #258 PK refusal — so neither
 * consumer re-derives what this pass already looked up.
 */
function diffRenamedTables(
  changes: Change[],
  expectedTables: ReadonlyMap<string, TableDescriptor>,
  actualTables: ReadonlyMap<string, TableDescriptor>,
  dialect: Dialect | undefined,
  canon: ExprCanon,
): { renamed: Map<string, string>; predecessors: Map<string, TableDescriptor> } {
  const renames = changes.filter(
    (c): c is Extract<Change, { kind: "rename-table" }> => c.kind === "rename-table",
  );
  const renamed = new Map(
    renames.map((r) => [tableIdentity(renameSource(r)), r.to] as const),
  );
  const predecessors = new Map<string, TableDescriptor>();
  if (renames.length === 0) return { renamed, predecessors };
  // ONE pass discards Pass 1's queued creates for every renamed table, before the
  // per-rename diffs below push into `changes` — so the scan sees only what Pass 1 queued.
  const newIds = new Set<string>();
  for (const r of renames) newIds.add(tableIdentity({ name: r.to, ...schemaSpread(r.schema) }));
  for (let i = changes.length - 1; i >= 0; i--) {
    const c = changes[i]!;
    if ((c.kind === "add-index" || c.kind === "add-fk")
        && newIds.has(tableIdentity({ name: c.table, ...schemaSpread(c.schema) }))) {
      changes.splice(i, 1);
    }
  }
  for (const r of renames) {
    const newId = tableIdentity({ name: r.to, ...schemaSpread(r.schema) });
    const expected = expectedTables.get(newId)!;
    const actual = actualTables.get(tableIdentity(renameSource(r)))!;
    predecessors.set(newId, actual);
    const { schema: _left, ...unmoved } = withRenamedRefTables(actual, renamed);
    const carried = { ...unmoved, name: r.to, ...schemaSpread(expected.schema) };
    const tableChanges: Change[] = [];
    diffTablePair(expected, carried, tableChanges, dialect, canon);
    if (dialect !== "postgres") { changes.push(...tableChanges); continue; }
    changes.push(...foldNameOnlyChanges(r, tableChanges, textColumnsOf(actual), canon));
    // `ALTER TABLE … RENAME` keeps the old primary-key name.
    const pk = primaryKeyRename(expected, actual, r.from);
    if (pk !== undefined) (r.constraintRenames ??= []).push(pk);
  }
  return { renamed, predecessors };
}

/**
 * Postgres: ask the live database how it stores each expected CHECK and index expression,
 * for every table that has a live counterpart (present on both sides, or carried through a
 * rename), so the comparison below sees Postgres's own spelling on both sides. Only
 * expressions whose text differs from the live one need asking: identical text is equal.
 * Anything the probe cannot answer is absent from the result and keeps the string
 * normaliser (see expr-canon.ts).
 */
async function probeExprCanon(
  probe: ExprCanonProbe | undefined,
  dialect: Dialect | undefined,
  changes: readonly Change[],
  expectedTables: ReadonlyMap<string, TableDescriptor>,
  actualTables: ReadonlyMap<string, TableDescriptor>,
): Promise<ExprCanon> {
  if (probe === undefined || dialect !== "postgres") return NO_EXPR_CANON;
  const liveOf = new Map<string, TableDescriptor>();
  for (const c of changes) {
    if (c.kind !== "rename-table") continue;
    const live = actualTables.get(tableIdentity(renameSource(c)));
    if (live !== undefined) liveOf.set(tableIdentity({ name: c.to, ...schemaSpread(c.schema) }), live);
  }
  const checks = new Map<CheckDescriptor, string>();
  const indexes = new Map<IndexDescriptor, IndexExprCanon>();
  const defaults = new Map<ColumnDescriptor, ColumnDefault>();
  for (const [id, expected] of expectedTables) {
    const live = actualTables.get(id) ?? liveOf.get(id);
    if (live === undefined) continue;
    const liveChecks = new Map(live.checks.map((c) => [c.name, c.expression]));
    const liveIndexes = new Map(live.indexes.map((ix) => [ix.name, ix]));
    const liveColumns = new Map(live.columns.map((c) => [c.name, c]));
    // Every lookup is by expected descriptor, so the probe is asked only about those the
    // comparison could not settle by identical text.
    const unsettled: TableDescriptor = {
      ...expected,
      checks: expected.checks.filter((c) => liveChecks.get(c.name) !== c.expression),
      indexes: expected.indexes.filter((ix) => {
        const l = liveIndexes.get(ix.name);
        return l === undefined || ix.expr !== l.expr || ix.where !== l.where;
      }),
      // A default is only a spelling question when both sides have one; a missing side is
      // a real add or drop.
      columns: expected.columns.filter((c) => {
        const l = liveColumns.get(c.name)?.default;
        return c.default !== undefined && l !== undefined && !columnDefaultsEqual(c.default, l);
      }),
    };
    if (unsettled.checks.length === 0 && unsettled.indexes.length === 0 && unsettled.columns.length === 0) continue;
    const answer = await probe(live, unsettled);
    if (answer === undefined) continue;
    for (const [c, text] of answer.checks) checks.set(c, text);
    for (const [ix, text] of answer.indexes) indexes.set(ix, text);
    for (const [c, d] of answer.defaults) defaults.set(c, d);
  }
  return { checks, indexes, defaults };
}

/**
 * The per-table diff tier — run by Pass 2 for tables present on both sides and by
 * Pass 1c for tables carried through a rename. One sequence on purpose: a resolved
 * rename IS a table present on both sides, and a dimension added here lands on both
 * paths at once (they were near-copies, which is how the rename path came to skip
 * the comparison entirely). `actual`'s FK refTables are expected already rename-mapped.
 */
function diffTablePair(
  expected: TableDescriptor,
  actual: TableDescriptor,
  changes: Change[],
  dialect: Dialect | undefined,
  canon: ExprCanon,
): void {
  diffTableColumns(expected, actual, changes, dialect, canon);
  if (canon.catalog === true && expected.description !== actual.description) {
    changes.push({
      kind: "change-comment", table: expected.name, ...schemaSpread(expected.schema), status: ALLOWED,
      ...(actual.description !== undefined ? { from: actual.description } : {}),
      ...(expected.description !== undefined ? { to: expected.description } : {}),
    });
  }
  diffTableIndexes(expected, actual, changes, canon);
  diffTableForeignKeys(expected, actual, changes, dialect);
  // CHECK constraints on existing tables are evolved whenever a dialect is
  // known (postgres: ALTER ADD/DROP CONSTRAINT; sqlite/d1: the emitter routes
  // the check change through recreate-and-copy — checks are create-time-only
  // inline there). Requires `actual.checks` to be populated: pg_constraint
  // introspection, sqlite_master DDL parsing, or the offline snapshot. With
  // no dialect (legacy positional callers) checks stay un-diffed — those
  // callers may hold hand-built snapshots with empty check lists, and
  // diffing them would re-propose every modeled check forever.
  if (dialect !== undefined) diffTableChecks(expected, actual, changes, dialect, canon);
}

/** `t` with each FK's `refTable` mapped through the table renames (refs share `t`'s schema). */
function withRenamedRefTables(t: TableDescriptor, renamed: ReadonlyMap<string, string>): TableDescriptor {
  if (renamed.size === 0) return t;
  return {
    ...t,
    foreignKeys: t.foreignKeys.map((fk) => {
      const to = renamed.get(tableIdentity({ name: fk.refTable, ...schemaSpread(t.schema) }));
      return to === undefined ? fk : { ...fk, refTable: to };
    }),
  };
}

/**
 * Replace each drop+add pair in `tableChanges` that differs only by name with a rename on
 * `r`, and return the changes to keep. A pair only exists when the names differ (name is
 * the Postgres identity), so an equal shape means a pure rename.
 *
 * Only NON-DESTRUCTIVE name-only pairs may be folded: the resulting `rename-table` change
 * sits in the always-allowed status bucket, so a fold over a pair that differed in shape
 * would silently bypass the gate.
 */
function foldNameOnlyChanges(
  r: Extract<Change, { kind: "rename-table" }>,
  tableChanges: Change[],
  textColumns: ReadonlySet<string>,
  canon: ExprCanon,
): Change[] {
  const { constraintRenames, indexRenames, rest } = pairNameOnlyChanges(tableChanges, textColumns, canon);
  if (constraintRenames.length > 0) r.constraintRenames = constraintRenames;
  if (indexRenames.length > 0) r.indexRenames = indexRenames;
  return rest;
}

/**
 * Pair each drop of a constraint or index with an add of the SAME definition under another
 * name. The pairs are name changes; `rest` is every other change, in order.
 */
function pairNameOnlyChanges(
  tableChanges: Change[],
  textColumns: ReadonlySet<string>,
  canon: ExprCanon,
): { constraintRenames: NameChange[]; indexRenames: NameChange[]; rest: Change[] } {
  const constraintRenames: NameChange[] = [];
  const indexRenames: NameChange[] = [];
  const folded = new Set<Change>();
  for (const d of tableChanges) {
    if (folded.has(d)) continue;
    if (d.kind === "drop-fk" && d.restore !== undefined) {
      const restore = d.restore;
      const a = tableChanges.find((c): c is Extract<Change, { kind: "add-fk" }> =>
        c.kind === "add-fk" && !folded.has(c) && fkEquals(c.fk, restore));
      if (a) { folded.add(d).add(a); constraintRenames.push({ from: d.fk, to: a.fk.name }); }
    } else if (d.kind === "drop-check" && d.restore !== undefined) {
      const restore = d.restore;
      const a = tableChanges.find((c): c is Extract<Change, { kind: "add-check" }> =>
        c.kind === "add-check" && !folded.has(c) && checkMatchesLive(canon, c.check, restore, textColumns));
      if (a) { folded.add(d).add(a); constraintRenames.push({ from: d.check, to: a.check.name }); }
    } else if (d.kind === "drop-index" && d.restore !== undefined) {
      const restore = d.restore;
      const a = tableChanges.find((c): c is Extract<Change, { kind: "add-index" }> =>
        c.kind === "add-index" && !folded.has(c) && indexEquals(c.index, restore, canon));
      if (a) {
        folded.add(d).add(a);
        // Renaming a UNIQUE constraint renames its backing index with it.
        (restore.constraint !== undefined ? constraintRenames : indexRenames)
          .push({ from: d.index, to: a.index.name });
      }
    }
  }
  return { constraintRenames, indexRenames, rest: folded.size === 0 ? tableChanges : tableChanges.filter((c) => !folded.has(c)) };
}

function idOfChange(c: Change): string | undefined {
  return "table" in c && typeof c.table === "string"
    ? tableIdentity({ name: c.table, ...schemaSpread(c.schema) })
    : undefined;
}

/**
 * Pair each drop+add of a CHECK / FK / index that a `rename-column` in the same table
 * explains — the add is the drop with the renamed columns respelled — and mark it carried.
 *
 * Constraint names are derived from the physical column (`<table>_<col>_numeric_chk`,
 * `<table>_<col>_fk`), so renaming a constrained column made the diff see its constraint
 * dropped and a new one added, and the drop was refused as destructive. Nothing is
 * destroyed: `RENAME COLUMN` keeps the constraint and rewrites its body on both engines.
 *
 *  - Postgres: the pair folds into the rename-column as a name change
 *    (`RENAME CONSTRAINT` / `ALTER INDEX … RENAME`), or disappears when the name did not
 *    change — the `foldNameOnlyChanges` treatment a table rename already gets.
 *  - sqlite/d1: the pair stays, marked `carriedByRename`, so it is not gated and raises no
 *    data hazard; the CHECK/FK change rebuilds the table, which writes the constraint under
 *    its new name while copying the column's data across.
 *
 * Anything that is not EXACTLY the old rule under the new names stays a gated drop+add.
 */
async function carryThroughColumnRenames(
  changes: Change[],
  dialect: Dialect | undefined,
  textColumnsOfTable: (tableId: string) => ReadonlySet<string>,
  postgres?: {
    probe: ExprCanonProbe;
    liveOf: (tableId: string) => TableDescriptor | undefined;
    expectedOf: (tableId: string) => TableDescriptor | undefined;
  },
): Promise<void> {
  const renamesByTable = new Map<string, Map<string, string>>();
  const renameChangeByTable = new Map<string, Extract<Change, { kind: "rename-column" }>>();
  for (const c of changes) {
    if (c.kind !== "rename-column") continue;
    const id = tableIdentity({ name: c.table, ...schemaSpread(c.schema) });
    if (!renamesByTable.has(id)) renamesByTable.set(id, new Map());
    renamesByTable.get(id)!.set(c.from, c.to);
    if (!renameChangeByTable.has(id)) renameChangeByTable.set(id, c);
  }
  if (renamesByTable.size === 0) return;

  const idOf = idOfChange;
  const mapCols = (cols: readonly string[], m: ReadonlyMap<string, string>): string[] =>
    cols.map((col) => m.get(col) ?? col);

  // Postgres: the add half of a CHECK pair mentions the NEW column name, which the live table
  // does not have yet, so the Pass 1 probe could not compile it. Ask again on a scratch copy
  // whose columns are renamed first, so the comparison below is Postgres's spelling against
  // Postgres's (the live body respelled for the rename) rather than two strings.
  const checkCanon = new Map<CheckDescriptor, string>();
  if (postgres !== undefined && dialect === "postgres") {
    for (const [table, renames] of renamesByTable) {
      const live = postgres.liveOf(table);
      const expected = postgres.expectedOf(table);
      if (live === undefined || expected === undefined) continue;
      const adds = changes.flatMap((c) => (c.kind === "add-check" && idOfChange(c) === table ? [c.check] : []));
      if (adds.length === 0) continue;
      const answer = await postgres.probe(live, { ...expected, checks: adds, indexes: [], columns: [] }, renames);
      for (const [c, text] of answer?.checks ?? []) checkCanon.set(c, text);
    }
  }
  const canon: ExprCanon = { ...NO_EXPR_CANON, checks: checkCanon };

  const paired = new Set<Change>();
  const pairs: { drop: Change; add: Change; from: string; to: string; index: boolean; table: string }[] = [];
  for (const d of changes) {
    if (paired.has(d)) continue;
    const table = idOf(d);
    const renames = table === undefined ? undefined : renamesByTable.get(table);
    if (table === undefined || renames === undefined) continue;
    const sameTable = (c: Change): boolean => !paired.has(c) && idOf(c) === table;
    if (d.kind === "drop-check" && d.restore !== undefined) {
      const want = renameExprIdentifiers(d.restore.expression, renames);
      const lowerRenames = new Map([...renames].map(([from, to]) => [from.toLowerCase(), to.toLowerCase()]));
      const textColumns = new Set([...textColumnsOfTable(table)].map((col) => lowerRenames.get(col) ?? col));
      const a = changes.find((c): c is Extract<Change, { kind: "add-check" }> =>
        c.kind === "add-check" && sameTable(c)
        && checkMatchesLive(canon, c.check, { ...d.restore!, expression: want }, textColumns));
      if (a) { paired.add(d).add(a); pairs.push({ drop: d, add: a, from: d.check, to: a.check.name, index: false, table }); }
    } else if (d.kind === "drop-fk" && d.restore !== undefined) {
      const want: FkDescriptor = { ...d.restore, columns: mapCols(d.restore.columns, renames) };
      const a = changes.find((c): c is Extract<Change, { kind: "add-fk" }> =>
        c.kind === "add-fk" && sameTable(c) && fkEquals(c.fk, want));
      if (a) { paired.add(d).add(a); pairs.push({ drop: d, add: a, from: d.fk, to: a.fk.name, index: false, table }); }
    } else if (d.kind === "drop-index" && d.restore !== undefined) {
      const restore = d.restore;
      const want: IndexDescriptor = {
        ...restore,
        columns: mapCols(restore.columns, renames),
        ...(restore.expr !== undefined ? { expr: renameExprIdentifiers(restore.expr, renames) } : {}),
        ...(restore.where !== undefined ? { where: renameExprIdentifiers(restore.where, renames) } : {}),
      };
      const a = changes.find((c): c is Extract<Change, { kind: "add-index" }> =>
        c.kind === "add-index" && sameTable(c) && indexEquals(c.index, want));
      if (a) {
        paired.add(d).add(a);
        // Renaming a UNIQUE constraint renames its backing index with it.
        pairs.push({ drop: d, add: a, from: d.index, to: a.index.name, index: restore.constraint === undefined, table });
      }
    }
  }
  if (pairs.length === 0) return;

  if (dialect === "postgres") {
    for (const p of pairs) {
      if (p.from === p.to) continue; // the body follows the column; the name needs nothing
      const r = renameChangeByTable.get(p.table)!;
      const list = p.index ? (r.indexRenames ??= []) : (r.constraintRenames ??= []);
      list.push({ from: p.from, to: p.to });
    }
    for (let i = changes.length - 1; i >= 0; i--) if (paired.has(changes[i]!)) changes.splice(i, 1);
    return;
  }
  for (const p of pairs) {
    for (const c of [p.drop, p.add]) {
      if (
        c.kind === "drop-check" ||
        c.kind === "add-check" ||
        c.kind === "drop-fk" ||
        c.kind === "drop-index" ||
        c.kind === "add-index"
      ) {
        c.carriedByRename = true;
      }
    }
  }
}


/**
 * The rename a live primary key needs to carry the name the schema conventions give it, or
 * undefined when the names agree or either side has no key (pg-mem reports none). An absent
 * name is `<table>_pkey`; `liveTable` is the table's name as the database knows it.
 */
function primaryKeyRename(expected: TableDescriptor, actual: TableDescriptor, liveTable: string): NameChange | undefined {
  if (expected.primaryKey.length === 0 || actual.primaryKey.length === 0) return undefined;
  const from = pgStoredIdentifier(actual.primaryKeyName ?? `${liveTable}_pkey`);
  const to = pgStoredIdentifier(expected.primaryKeyName ?? `${expected.name}_pkey`);
  return from === to ? undefined : { from, to };
}

/** The live table with each renamed index (or the index backing a renamed constraint) under its new name. */
function withRenamedIndexes(actual: TableDescriptor, renames: readonly NameChange[]): TableDescriptor {
  if (renames.length === 0) return actual;
  const to = new Map(renames.map((r) => [r.from, r.to]));
  return { ...actual, indexes: actual.indexes.map((i) => (to.has(i.name) ? { ...i, name: to.get(i.name)! } : i)) };
}

/**
 * Unique keys whose definition and name match but which differ only in being a plain index or
 * a UNIQUE constraint. `promotions` are the expected constraints a live index becomes;
 * `demotions` pair a live constraint with the plain index the conventions ask for (`plainIndex`);
 * under conventions with no preference a live constraint stays.
 */
function uniqueKindChanges(
  expected: TableDescriptor,
  actual: TableDescriptor,
  canon: ExprCanon,
): { promotions: IndexDescriptor[]; demotions: { live: IndexDescriptor; want: IndexDescriptor }[] } {
  const promotions: IndexDescriptor[] = [];
  const demotions: { live: IndexDescriptor; want: IndexDescriptor }[] = [];
  const live = new Map(actual.indexes.map((i) => [i.name, i]));
  for (const want of expected.indexes) {
    const a = live.get(want.name);
    if (a === undefined || !want.unique || !a.unique || !indexEquals(want, a, canon)) continue;
    // Only a plain index and a UNIQUE constraint trade places; a PK or EXCLUDE index is not a unique key.
    if ((want.constraint ?? "unique") !== "unique" || (a.constraint ?? "unique") !== "unique") continue;
    if (want.constraint === "unique" && a.constraint === undefined) promotions.push(want);
    else if (want.plainIndex === true && a.constraint === "unique") demotions.push({ live: a, want });
  }
  return { promotions, demotions };
}

/**
 * Drop and re-add every live foreign key that targets a demoted key's columns, unless the
 * diff already drops it. An FK the same migration renames is dropped under its new name, since
 * the rename runs first. The re-added FK is the expected one when the model still declares
 * it, else the live one.
 */
function refitForeignKeysOnto(
  keys: readonly { table: TableDescriptor; columns: readonly string[] }[],
  actualTables: ReadonlyMap<string, TableDescriptor>,
  expectedTables: ReadonlyMap<string, TableDescriptor>,
  renamedConstraints: ReadonlyMap<string, ReadonlyMap<string, string>>,
  changes: Change[],
): void {
  const dropped = new Set(changes.flatMap((c) =>
    c.kind === "drop-fk" ? [`${tableIdentity({ name: c.table, ...schemaSpread(c.schema) })}\u0000${c.fk}`] : []));
  for (const [id, t] of actualTables) {
    for (const fk of t.foreignKeys) {
      // An FK names its target table in the referencing table's schema.
      const target = keys.find((k) => fk.refTable === k.table.name && t.schema === k.table.schema
        && fk.refColumns.length === k.columns.length && fk.refColumns.every((c, i) => c === k.columns[i]));
      if (target === undefined || dropped.has(`${id}\u0000${fk.name}`)) continue;
      const sx = schemaSpread(t.schema);
      const name = renamedConstraints.get(id)?.get(fk.name) ?? fk.name;
      const live = name === fk.name ? fk : { ...fk, name };
      const want = expectedTables.get(id)?.foreignKeys.find((f) => f.name === name) ?? live;
      changes.push({ kind: "drop-fk", table: t.name, ...sx, fk: name, restore: live, status: ALLOWED });
      if (!changes.some((c) => c.kind === "add-fk" && idOfChange(c) === id && c.fk.name === want.name)) {
        changes.push({ kind: "add-fk", table: t.name, ...sx, fk: want, status: ALLOWED });
      }
    }
  }
}

/**
 * #258 — throw {@link PrimaryKeyChangeError} when a table's live PRIMARY KEY differs from
 * the metadata identity. Live PK column names are first mapped through any detected
 * `rename-column` for this table, so a renamed PK column (the engine preserves the PK
 * through a `RENAME COLUMN`) is not treated as a move. A genuine move — a PK column added
 * or dropped, or the key repointed to different columns — has no expressible migration and
 * is refused.
 */
function assertPrimaryKeyUnchanged(
  expected: TableDescriptor,
  actual: TableDescriptor,
  changes: Change[],
): void {
  const wantId = tableIdentity(expected);
  const renamed = new Map<string, string>();
  for (const c of changes) {
    if (c.kind === "rename-column" && tableIdentity({ name: c.table, ...schemaSpread(c.schema) }) === wantId) {
      renamed.set(c.from, c.to);
    }
  }
  const livePk = actual.primaryKey.map((col) => renamed.get(col) ?? col);
  const wantPk = expected.primaryKey;
  const unchanged = livePk.length === wantPk.length && livePk.every((col, i) => col === wantPk[i]);
  if (unchanged) return;
  throw new PrimaryKeyChangeError(expected.name, actual.primaryKey, expected.primaryKey, expected.schema);
}

function isDiffArgs(x: DiffArgs | SchemaSnapshot): x is DiffArgs {
  return "expected" in x && "actual" in x;
}

/**
 * Collapse a SqlType to what SQLite/D1 can PHYSICALLY store, so the diff never
 * reports drift the database could never represent (and thus could never fix).
 *
 * SQLite/D1 has a single text storage class: `json` is stored as TEXT (no native
 * json type), and a `VARCHAR(N)` length is cosmetic — not enforced — so a bounded
 * and an unbounded text column are the same physical column. Both collapse to bare
 * `text`. The tool's own emit round-trips are unaffected (VARCHAR(8) and TEXT both
 * canon to `text`), while a hand-written `TEXT` column now matches maxLength'd /
 * jsonb metadata. Postgres represents both faithfully and is left exact.
 */
function canonTypeForDialect(t: SqlType, dialect: Dialect | undefined): SqlType {
  if (dialect !== "sqlite" && dialect !== "d1") return t;
  if (t.kind === "json") return { kind: "text" };
  if (t.kind === "text" && t.maxLength !== undefined) return { kind: "text" };
  // SQLite has no boolean storage class: a BOOLEAN column stores integers, which is the
  // INTEGER the expected schema writes. And it ignores a NUMERIC column's precision and
  // scale, so DECIMAL and NUMERIC(10,2) are one column. Another tool's DDL writes the
  // first spelling of each (Prisma does).
  if (t.kind === "boolean") return { kind: "integer", bits: 64 };
  if (t.kind === "numeric") return { kind: "numeric" };
  return t;
}

/**
 * Before field.duration, introspection read a Postgres `interval` column as `text`, and a model
 * could only describe one as a string. So a live interval column the model declares as text is
 * read as text, exactly as it was, and does not turn into drift (an `interval-as-string`
 * advisory says so). An expected interval compares as one, and any other expected type is a
 * real type change from the interval.
 */
function asPreDurationType(actual: SqlType, expected: SqlType): SqlType {
  // Only where the model expects text (a field.string): a live interval modelled as anything
  // else is a real type change, reported as interval → that type.
  if (actual.kind === "interval" && expected.kind === "text") return { kind: "text" };
  if (actual.kind === "array" && expected.kind === "array") {
    const element = asPreDurationType(actual.element, expected.element);
    return element === actual.element ? actual : { kind: "array", element };
  }
  return actual;
}

/** Every column a live `interval` (or array of them) the model does not declare as a duration:
 *  `asPreDurationType` reads it as text so it is not drift, and this says so. */
function intervalAsStringAdvisories(
  expectedTables: ReadonlyMap<string, TableDescriptor>, liveOf: (id: string) => TableDescriptor | undefined,
): SchemaAdvisory[] {
  const out: SchemaAdvisory[] = [];
  for (const [id, expected] of expectedTables) {
    const live = liveOf(id);
    if (live === undefined) continue;
    const liveCols = new Map(live.columns.map((c) => [c.name, c]));
    for (const ec of expected.columns) {
      const lc = liveCols.get(ec.name);
      if (lc === undefined || asPreDurationType(lc.sqlType, ec.sqlType) === lc.sqlType) continue;
      out.push({ kind: "interval-as-string", table: expected.name, ...schemaSpread(expected.schema), column: ec.name });
    }
  }
  return out;
}

/** A column this diff creates on SQLite or D1 with a declared sequence start or name, which
 *  that database cannot hold (it has no sequence). */
function sequenceNotAppliedAdvisories(changes: readonly Change[]): SchemaAdvisory[] {
  const out: SchemaAdvisory[] = [];
  const at = (table: string, schema: string | undefined, column: ColumnDescriptor): void => {
    if (column.sequence !== undefined) out.push({ kind: "sequence-not-applied", table, ...schemaSpread(schema), column: column.name });
  };
  for (const c of changes) {
    if (c.kind === "create-table") for (const col of c.table.columns) at(c.table.name, c.table.schema, col);
    if (c.kind === "add-column") at(c.table, c.schema, c.column);
  }
  return out;
}

function sqlTypeEqualsForDialect(a: SqlType, b: SqlType, dialect: Dialect | undefined): boolean {
  return sqlTypeEquals(canonTypeForDialect(a, dialect), canonTypeForDialect(b, dialect));
}

/**
 * The name Postgres gives an identity or serial column's sequence when none is declared:
 * `<table>_<column>_seq`. Undefined past the 63-byte identifier limit, where Postgres
 * truncates by its own rule; such a name is then never compared offline.
 */
function defaultSequenceName(table: string, column: string): string | undefined {
  const name = `${table}_${column}_seq`;
  return Buffer.byteLength(name, "utf8") <= PG_IDENTIFIER_MAX_BYTES ? name : undefined;
}

function diffTableColumns(
  expected: TableDescriptor,
  actual: TableDescriptor,
  changes: Change[],
  dialect?: Dialect,
  canon: ExprCanon = NO_EXPR_CANON,
): void {
  const table = expected.name;
  const sx = schemaSpread(expected.schema);
  const expectedCols = new Map(expected.columns.map((c) => [c.name, c]));
  const actualCols = new Map(actual.columns.map((c) => [c.name, c]));

  for (const [name, ec] of expectedCols) {
    const live = actualCols.get(name);
    if (!live) {
      changes.push({ kind: "add-column", table, ...sx, column: ec, status: ALLOWED });
      continue;
    }
    const preDuration = asPreDurationType(live.sqlType, ec.sqlType);
    const ac = preDuration === live.sqlType ? live : { ...live, sqlType: preDuration };
    // Compare type, nullable, default — emit per-aspect change. Type equality is
    // dialect-aware: SQLite/D1 cannot physically represent a VARCHAR length or a
    // native json type, so those distinctions must not read as drift (see
    // canonTypeForDialect). Postgres stays exact.
    // A type change CARRIES the column's default change (fromDefault/toDefault, types.ts),
    // filled in below once the identity rule has decided what the default should be.
    let typeChange: Extract<Change, { kind: "change-column-type" }> | undefined;
    if (!sqlTypeEqualsForDialect(ec.sqlType, ac.sqlType, dialect)) {
      typeChange = {
        kind: "change-column-type", table, ...sx, column: name,
        from: ac.sqlType, to: ec.sqlType, status: ALLOWED,
      };
      changes.push(typeChange);
    }
    if (ec.nullable !== ac.nullable) {
      changes.push({
        kind: "change-column-nullable", table, ...sx, column: name,
        from: ac.nullable, to: ec.nullable, status: ALLOWED,
      });
    }
    // An `identity: "uuid"` PK's physical DEFAULT is synthesized purely at DDL-emit
    // time (sqlite/d1: `(lower(hex(randomblob(16))))`; postgres: `gen_random_uuid()`)
    // and is deliberately never recorded as a ColumnDefault on the expected side —
    // uuid generation is modeled as `identity`, not `default`. Introspection, however,
    // reads that DEFAULT back off the live table as a real `expr` default, so comparing
    // the two always disagrees — for every uuid-PK table, on every run, with zero
    // metadata changes. On SQLite/D1 the false positive is destructive rather than
    // merely noisy: there is no ALTER COLUMN, so the recreate-and-copy path rebuilds
    // the WHOLE table. Identity-driven values are not ordinary defaults — don't diff
    // them.
    //
    // `increment` is NOT automatically the same case: SQLite AUTOINCREMENT and a
    // modern Postgres `GENERATED ... AS IDENTITY` column genuinely carry no DEFAULT,
    // but a legacy Postgres `serial`/`bigserial` column is historical sugar for
    // `integer` + a sequence + a REAL `DEFAULT nextval(...)` clause — introspection
    // correctly reads that back as a live default even though the expected side
    // correctly declares none. Left diffed, that surfaced as
    // `ALTER COLUMN … DROP DEFAULT` with no replacement generation mechanism —
    // destructive against a live table, since every insert that doesn't supply the
    // PK explicitly then starts failing. So an `increment` PK skips the default-diff
    // ONLY when the live default is that exact auto-sequence shape
    // (isPgAutoSequenceDefault, shared with the introspector that already recognizes
    // it) — a genuinely wrong, non-sequence default on an increment PK still reports
    // as drift.
    const liveIsAutoSequenceDefault =
      ac.default !== undefined && ac.default.kind === "expr" && isPgAutoSequenceDefault(ac.default.value);
    const skipIdentityDefaultDiff =
      ec.identity === "uuid" || (ec.identity === "increment" && liveIsAutoSequenceDefault);
    if (typeChange) {
      // An identity default the diff deliberately never compares is KEPT: the emitter drops
      // and re-sets a default around a converting type change, so leaving `toDefault` unset
      // here would drop it for good.
      const toDefault = skipIdentityDefaultDiff ? ac.default : ec.default;
      if (ac.default !== undefined) typeChange.fromDefault = ac.default;
      if (toDefault !== undefined) typeChange.toDefault = toDefault;
    } else if (!skipIdentityDefaultDiff && !columnDefaultMatchesLive(canon, ec, ac)) {
      const change: Change = {
        kind: "change-column-default", table, ...sx, column: name,
        status: ALLOWED,
        ...(ac.default !== undefined ? { from: ac.default } : {}),
        ...(ec.default !== undefined ? { to: ec.default } : {}),
      };
      changes.push(change);
    }
    // The declared start and name of an increment key's sequence (Postgres only; SQLite has
    // none). Only what the model DECLARES is compared, so an undeclared one never produces a
    // change. The other side is the live sequence when introspected (`liveSequence`), else —
    // a committed snapshot — what the previous model declared, with Postgres's defaults (start
    // 1, `<table>_<column>_seq`) for what it left undeclared.
    if (dialect === "postgres" && ec.identity === "increment" && ac.identity === "increment" && ec.sequence !== undefined) {
      const live = ac.liveSequence;
      const actualName = live?.name ?? ac.sequence?.name ?? defaultSequenceName(table, name);
      const actualStart = live?.start ?? ac.sequence?.start ?? 1;
      const startDiffers = ec.sequence.start !== undefined && ec.sequence.start !== actualStart;
      const nameDiffers = ec.sequence.name !== undefined && actualName !== undefined && ec.sequence.name !== actualName;
      if ((startDiffers || nameDiffers) && actualName !== undefined) {
        changes.push({
          kind: "alter-sequence", table, ...sx, column: name, sequence: actualName, status: ALLOWED,
          ...(live?.schema !== undefined ? { sequenceSchema: live.schema } : {}),
          ...(startDiffers ? { fromStart: actualStart, toStart: ec.sequence.start! } : {}),
          ...(nameDiffers ? { toName: ec.sequence.name! } : {}),
        });
      }
    }
    if (canon.catalog === true) {
      // Both sides read `increment` off a GENERATED identity (attidentity) or a legacy serial's
      // nextval default; a serial losing its sequence is the default change above, not this.
      const from = ac.identity === "increment" ? "increment" : undefined;
      const to = ec.identity === "increment" ? "increment" : undefined;
      if (from !== to && !(from !== undefined && liveIsAutoSequenceDefault)) {
        changes.push({
          kind: "change-column-identity", table, ...sx, column: name, status: ALLOWED,
          ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}),
          ...(to !== undefined && ec.sequence !== undefined ? { sequence: ec.sequence } : {}),
        });
      }
      if (ec.description !== ac.description) {
        changes.push({
          kind: "change-comment", table, ...sx, column: name, status: ALLOWED,
          ...(ac.description !== undefined ? { from: ac.description } : {}),
          ...(ec.description !== undefined ? { to: ec.description } : {}),
        });
      }
    }
  }
  for (const [name, ac] of actualCols) {
    if (!expectedCols.has(name)) {
      const dropChange: Change & { _sqlType?: SqlType; _nullable?: boolean } = {
        kind: "drop-column", table, ...sx, column: name, restore: ac, status: ALLOWED,
      };
      dropChange._sqlType = ac.sqlType;
      dropChange._nullable = ac.nullable;
      changes.push(dropChange);
    }
  }
}

function diffTableIndexes(
  expected: TableDescriptor,
  actual: TableDescriptor,
  changes: Change[],
  canon: ExprCanon,
): void {
  const table = expected.name;
  const sx = schemaSpread(expected.schema);
  const textColumns = textColumnsOf(actual);
  const expectedIdx = new Map(expected.indexes.map((i) => [i.name, i]));
  const actualIdx = new Map(actual.indexes.map((i) => [i.name, i]));
  for (const [name, ix] of expectedIdx) {
    const a = actualIdx.get(name);
    if (!a) {
      changes.push({ kind: "add-index", table, ...sx, index: ix, status: ALLOWED });
    } else if (!indexEquals(ix, a, canon, textColumns)) {
      // Index shape changed: drop + add (atomic from caller's perspective).
      // restore = the ACTUAL shape so the down re-creates the original index.
      const subtypeFilterUpdate = isSubtypeFilterUpdate(ix, a, canon, textColumns)
        ? { subtypeFilterUpdate: true as const }
        : {};
      changes.push({ kind: "drop-index", table, ...sx, index: name, restore: a, ...subtypeFilterUpdate, status: ALLOWED });
      changes.push({ kind: "add-index", table, ...sx, index: ix, status: ALLOWED });
    }
  }
  for (const [name, ai] of actualIdx) {
    if (!expectedIdx.has(name)) {
      changes.push({ kind: "drop-index", table, ...sx, index: name, restore: ai, status: ALLOWED });
    }
  }
}

/**
 * FK identity key. Postgres stores constraint names, so name IS the identity.
 * SQLite does NOT store FK names at all (the emitter writes unnamed FOREIGN KEY
 * clauses; pragma_foreign_key_list has no name column), so introspection can only
 * SYNTHESIZE a name — which diverges from the expected side for any composite FK
 * (`t_a_fk` vs `t_a_b_fk`) and for every `@constraintName` override, producing a
 * phantom drop-fk/add-fk (and thus a recreate-and-copy, or a permanently blocked
 * migrate) on every run. On sqlite/d1 the FK's real identity is its COLUMN SET:
 * key on that and let fkEquals (which never compares names) catch genuine
 * refTable/refColumns/action changes as drop+add.
 *
 * If the same column set carries two FKs (possible in SQL, never produced by
 * buildExpectedSchema), the map would silently collapse them — fall back to
 * name-keying for that table rather than mis-diff.
 */
function fkColsKey(f: FkDescriptor): string {
  return f.columns.join("\u001f");
}

/**
 * Decide the FK keying mode for a table, considering BOTH sides at once.
 *
 * Structural (column-set) keying is what makes sqlite/d1 converge — the engine stores no
 * FK names, so introspection synthesizes them and they can never match a composite or
 * `@constraintName`-overridden expected name. But the duplicate-column-set fallback MUST
 * be decided jointly: deciding it per side lets one side key by column set while the
 * other keys by (synthesized, colliding) name, so even the FK that genuinely MATCHES
 * mis-diffs into a phantom add + drops of both actual FKs.
 */
function fkKeyingIsStructural(
  expected: readonly FkDescriptor[],
  actual: readonly FkDescriptor[],
  dialect: Dialect | undefined,
): boolean {
  if (dialect !== "sqlite" && dialect !== "d1") return false;
  const distinct = (fks: readonly FkDescriptor[]): boolean =>
    new Set(fks.map(fkColsKey)).size === fks.length;
  // Either side carrying duplicate column sets → structural keying would drop one; both
  // sides fall back to names together.
  return distinct(expected) && distinct(actual);
}

/**
 * Keyed by column set when `structural`, else by name. On Postgres the name is the one Postgres
 * stores (its first 63 bytes), so a derived name over the limit matches its live, cut form
 * instead of being proposed as a rename on every run.
 */
function fkMapFor(
  fks: readonly FkDescriptor[],
  structural: boolean,
  dialect: Dialect | undefined,
): Map<string, FkDescriptor> {
  const nameKey = (name: string): string => (dialect === "sqlite" || dialect === "d1" ? name : pgStoredIdentifier(name));
  return new Map(fks.map((f) => [structural ? fkColsKey(f) : nameKey(f.name), f] as const));
}

function diffTableForeignKeys(
  expected: TableDescriptor,
  actual: TableDescriptor,
  changes: Change[],
  dialect: Dialect | undefined,
): void {
  const table = expected.name;
  const sx = schemaSpread(expected.schema);
  const structuralFk = fkKeyingIsStructural(expected.foreignKeys, actual.foreignKeys, dialect);
  const expectedFk = fkMapFor(expected.foreignKeys, structuralFk, dialect);
  const actualFk = fkMapFor(actual.foreignKeys, structuralFk, dialect);
  // NOTE: the map key is the FK's identity (name on postgres; column set on
  // sqlite/d1 — see fkMapFor). Change records always carry the DESCRIPTOR's
  // constraint name, never the key.
  for (const [key, fk] of expectedFk) {
    const a = actualFk.get(key);
    if (!a) {
      changes.push({ kind: "add-fk", table, ...sx, fk, status: ALLOWED });
    } else if (!fkEquals(fk, a)) {
      // FK shape changed: drop + add. restore = the ACTUAL shape so the down
      // re-creates the original FK.
      changes.push({ kind: "drop-fk", table, ...sx, fk: a.name, restore: a, status: ALLOWED });
      changes.push({ kind: "add-fk", table, ...sx, fk, status: ALLOWED });
    }
  }
  for (const [key, af] of actualFk) {
    if (!expectedFk.has(key)) {
      changes.push({ kind: "drop-fk", table, ...sx, fk: af.name, restore: af, status: ALLOWED });
    }
  }
}

/** `{ respelled: true }` when `actual` is `expected` in the pre-1.0.9 null-safe spelling. */
function respelledSpread(expected: CheckDescriptor, actual: CheckDescriptor): { respelled?: true } {
  return checkExprRespelledNullSafe(expected.expression, actual.expression) ? { respelled: true } : {};
}

const PG_TEXT_FAMILY_UDTS: ReadonlySet<string> = new Set(["text", "varchar"]);

const NO_TEXT_COLUMNS: ReadonlySet<string> = new Set();

function textColumnsOf(table: TableDescriptor): Set<string> {
  return new Set(
    table.columns.filter((c) => c.udtName !== undefined && PG_TEXT_FAMILY_UDTS.has(c.udtName)).map((c) => c.name.toLowerCase()),
  );
}

function diffTableChecks(
  expected: TableDescriptor,
  actual: TableDescriptor,
  changes: Change[],
  dialect: Dialect | undefined,
  canon: ExprCanon,
): void {
  const sx = schemaSpread(expected.schema);
  // SQLite/D1 stores no constraint identity for an inline `CHECK (…)`, so hand-written
  // DDL yields anonymous (empty-name) checks. When an expected named check has no
  // same-name actual, fall back to matching by NORMALIZED EXPRESSION so an
  // already-enforced constraint is not re-proposed as add-check (and its actual is not
  // re-proposed as drop-check). The fallback scans ALL still-unconsumed actual checks,
  // so it also reconciles a name-MISMATCHED actual (a check the DB named differently
  // than the model's generated `<table>_<col>_chk`), not only truly-anonymous ones —
  // beneficial and safe: the name-keyed pass runs first, so a genuine expression change
  // on a name-matched check is still caught as drop+add. Postgres constraints are always
  // named, so it keeps the exact name-keyed behavior (exprFallback off).
  const exprFallback = dialect === "sqlite" || dialect === "d1";
  // rc.21 (N1): SQLite and D1 accept two CHECKs under one name, and the expected schema may hold
  // two there, so a name keys a LIST: the same-name actual with the same rule is taken first.
  const actualByName = new Map<string, CheckDescriptor[]>();
  for (const c of actual.checks) {
    if (c.name === "") continue;
    const list = actualByName.get(c.name) ?? [];
    if (!actualByName.has(c.name)) actualByName.set(c.name, list);
    list.push(c);
  }
  const consumed = new Set<CheckDescriptor>();
  const textColumns = textColumnsOf(actual);

  for (const ec of expected.checks) {
    const named = (actualByName.get(ec.name) ?? []).filter((a) => !consumed.has(a));
    const ac = named.find((a) => checkMatchesLive(canon, ec, a, textColumns)) ?? named[0];
    if (ac) {
      consumed.add(ac);
      if (!checkMatchesLive(canon, ec, ac, textColumns)) {
        const respelled = respelledSpread(ec, ac);
        changes.push({ kind: "drop-check", table: expected.name, ...sx, check: ec.name, restore: ac, ...respelled, status: ALLOWED });
        changes.push({ kind: "add-check", table: expected.name, ...sx, check: ec, ...respelled, status: ALLOWED });
      }
      continue;
    }
    if (exprFallback) {
      const match = actual.checks.find((a) => !consumed.has(a) && checkMatchesLive(canon, ec, a));
      if (match) { consumed.add(match); continue; }
      // An anonymous/name-mismatched check in the pre-1.0.9 null-safe spelling: the same
      // rule, re-spelled once so an older SQLite can open the database.
      const legacy = actual.checks.find((a) => !consumed.has(a) && checkExprRespelledNullSafe(ec.expression, a.expression));
      if (legacy) {
        consumed.add(legacy);
        changes.push({ kind: "drop-check", table: expected.name, ...sx, check: legacy.name, restore: legacy, respelled: true, status: ALLOWED });
        changes.push({ kind: "add-check", table: expected.name, ...sx, check: ec, respelled: true, status: ALLOWED });
        continue;
      }
    }
    changes.push({ kind: "add-check", table: expected.name, ...sx, check: ec, status: ALLOWED });
  }
  for (const ac of actual.checks) {
    if (consumed.has(ac)) continue;
    changes.push({ kind: "drop-check", table: expected.name, ...sx, check: ac.name, restore: ac, status: ALLOWED });
  }
}

const viewIdentity = qualifiedDbName;

/**
 * Decide, per view, whether the DB matches the model.
 *
 * TWO comparison strategies, because the engines differ in kind, not degree:
 *
 *   - SQLite/D1 store the view's SQL verbatim, so comparing the normalized body is
 *     exact. Unchanged behavior.
 *
 *   - Postgres stores a PARSE TREE. `pg_get_viewdef()` deparses it into Postgres's own
 *     style (`LEFT OUTER JOIN` → `LEFT JOIN`, parenthesized FROM items, lowercased
 *     functions, dropped aliases), so the text we wrote can NEVER come back. Comparing
 *     it reported a difference every single time — which is exactly why replace-view
 *     fired on every migrate, forever, and why `verify --db` was permanently red for
 *     any project with a projection. Postgres therefore compares FINGERPRINTS: a hash
 *     of the body we generated, stamped into the view's COMMENT at emit time. Both
 *     sides of that comparison come from our emitter; the deparser is never consulted.
 *
 * An unknown dialect keeps the old body comparison (legacy positional callers hold
 * hand-built snapshots; changing their semantics silently is worse than leaving them).
 */
async function diffViews(
  expected: ViewDescriptor[], actual: ViewDescriptor[], changes: Change[],
  dialect: Dialect | undefined,
  probe: ViewReplaceProbe | undefined,
  catalogBodies: ReadonlyMap<string, string> = new Map(),
): Promise<void> {
  const exp = new Map(expected.map((v) => [viewIdentity(v), v] as const));
  const act = new Map(actual.map((v) => [viewIdentity(v), v] as const));

  for (const [id, v] of exp) {
    const a = act.get(id);
    if (a === undefined) {
      changes.push({
        kind: "create-view", view: v, ...schemaSpread(v.schema), reason: { kind: "missing" }, status: ALLOWED,
      });
      continue;
    }

    if (dialect === "postgres") {
      // Shadow path: the view applied to the scratch database, so Postgres's deparse of it
      // is compared with its deparse of the live one, catalog to catalog.
      const body = catalogBodies.get(id);
      if (body !== undefined) {
        if (a.sql === body) continue;
        const firstDifference = a.sql !== undefined ? firstViewSqlDifference(body, a.sql) : undefined;
        const starExpansion = v.sql !== undefined && viewSelectsStar(v.sql)
          && a.sql !== undefined && firstViewSqlDifferenceInSelectList(body, a.sql);
        await pushViewUpdate(v, a, changes, probe, a.fingerprint === undefined, {
          kind: "definition", compared: "text", ...(firstDifference !== undefined ? { firstDifference } : {}),
          ...(starExpansion ? { starExpansion: true as const } : {}),
        });
        continue;
      }
      // No expected fingerprint (an unresolvable projection body) → we cannot prove a
      // change. Leave it alone rather than propose a spurious replace.
      if (v.fingerprint === undefined) continue;

      // The DB view carries no stamp. It is EITHER a view created before fingerprinting
      // existed, OR somebody's hand-written SQL sitting at a projection's name — and on
      // Postgres those are indistinguishable, because the deparser destroyed the text
      // evidence. Overwriting the second destroys work nothing can restore, so fail
      // closed: propose the adoption but BLOCK it pending `allow.adoptView`.
      //
      // #239: route through the SAME legal/illegal OR-REPLACE decision the managed
      // path makes — a structural change (rename/reorder/mid-insert/retype) is not a
      // legal CREATE OR REPLACE and must be drop+create. `unmanaged: true` carries the
      // adopt-view gate onto whichever change kind we emit.
      if (a.fingerprint === undefined) {
        await pushViewUpdate(v, a, changes, probe, /* unmanaged */ true);
        continue;
      }

      // Stamped and equal → converged. THIS is the line that makes `meta migrate` a
      // no-op on an unchanged schema.
      if (a.fingerprint === v.fingerprint) continue;

      // Stamped and different → the view genuinely changed. A non-destructive
      // CREATE OR REPLACE when Postgres is shown to accept it; drop+create otherwise.
      await pushViewUpdate(v, a, changes, probe);
      continue;
    }

    // SQLite/D1 (and unknown dialects): verbatim body comparison.
    if (v.sql !== undefined && a.sql !== undefined && !viewSqlEquals(v.sql, a.sql)) {
      const firstDifference = firstViewSqlDifference(v.sql, a.sql);
      changes.push({
        kind: "replace-view", view: v, ...schemaSpread(v.schema), restore: a,
        reason: { kind: "definition", compared: "text", ...(firstDifference !== undefined ? { firstDifference } : {}) },
        status: ALLOWED,
      });
    }
  }

  for (const [id, v] of act) {
    if (!exp.has(id)) {
      changes.push({
        kind: "drop-view", view: v.name, ...schemaSpread(v.schema), restore: v,
        reason: { kind: "undeclared" }, status: ALLOWED,
      });
    }
  }
}

/**
 * Emit either a non-destructive replace, or the drop+create pair.
 *
 * Replace is strictly better when it is legal: dependent views, grants, and the
 * object's OID all survive. Whether it is legal is Postgres's to say, so the probe asks
 * it (view-replace.ts): the live view's columns must be a prefix of the expected view's,
 * by name, type and collation. A view's columns come out in projection DECLARATION
 * order, so a field APPENDED to a projection lands last, which is what the rule permits.
 *
 * A replace is planned ONLY on that evidence. No probe (an offline plan), or a probe
 * that could not answer (no permission, a definition that does not compile against the
 * schema as it stands), plans the drop+create pair: it always applies, and it is loud
 * about what depends on the view. This holds for a managed change and for an adoption,
 * and for a derived body and an opaque `@sql` one alike.
 *
 * The probe answers for the schema as it stands, and the replace runs after the rest of
 * this plan, with the live view standing meanwhile. When the plan may change what either
 * body reads ({@link planMayChangeWhatBodyReads}), the probe is not asked.
 */
async function pushViewUpdate(
  expected: ViewDescriptor, actual: ViewDescriptor, changes: Change[],
  probe: ViewReplaceProbe | undefined,
  // #239: when the ACTUAL view is unmanaged (no fingerprint), this is an ADOPTION —
  // stamp the adopt-view gate (`unmanagedActual`) onto whichever change we emit so
  // status.ts fails closed on `allow.adoptView`, legal-replace and drop+create alike.
  unmanaged = false,
  // Shadow path: the deparsed bodies were compared, and this says where they differ.
  catalogReason?: ViewChangeReason,
): Promise<void> {
  const sx = schemaSpread(expected.schema);
  const adopt = unmanaged ? { unmanagedActual: true as const } : {};
  // Off the shadow path Postgres compares fingerprints, never text: an unstamped view cannot be compared at all.
  const reason: ViewChangeReason = unmanaged
    ? { kind: "unfingerprinted" }
    : catalogReason ?? { kind: "definition", compared: "fingerprint" };
  const evidence = probe === undefined || planMayChangeWhatBodyReads(expected, actual, changes)
    ? undefined
    : await probe(expected, actual);
  if (evidence !== undefined && viewReplaceIsLegal(evidence.expected, evidence.live)) {
    changes.push({
      kind: "replace-view", view: expected, ...sx, restore: actual, ...adopt, reason,
      proven: { restorable: viewReplaceIsLegal(evidence.live, evidence.expected) },
      status: ALLOWED,
    });
    return;
  }
  // Not shown to be a legal replace. The view is dropped and rebuilt — which is
  // destructive to anything depending on it (annotateViewDropDependents makes that loud).
  changes.push({ kind: "drop-view", view: expected.name, ...sx, restore: actual, ...adopt, reason, status: ALLOWED });
  changes.push({ kind: "create-view", view: expected, ...sx, reason, status: ALLOWED });
}

/**
 * Attach, to every planned `drop-view`, the relations a CASCADE would destroy.
 *
 * Only EXTERNAL dependents count. A managed view that this same migration drops and
 * recreates is not a loss — it comes back. Everything else is: an unmanaged view, a
 * materialized view, or a managed view not part of this migration. Those belong to
 * someone else, a CASCADE destroys them irrecoverably, and this tool cannot restore
 * what it does not manage.
 *
 * Dependencies are transitive: dropping A cascades to B which cascades to C.
 */
function annotateViewDropDependents(actual: readonly ViewDescriptor[], changes: Change[]): void {
  const byId = new Map(actual.map((v) => [viewIdentity(v), v] as const));
  // Views this migration drops AND recreates — they survive the migration, so a
  // dependent that is one of them is not destroyed.
  const recreated = new Set(
    changes
      .filter((c): c is Extract<Change, { kind: "create-view" }> => c.kind === "create-view")
      .map((c) => viewIdentity(c.view)),
  );

  for (const c of changes) {
    if (c.kind !== "drop-view") continue;
    const dropped = viewIdentity({ name: c.view, ...(c.schema !== undefined ? { schema: c.schema } : {}) });

    // Transitive closure over the dependency edges introspection gave us.
    const seen = new Set<string>([dropped]);
    const queue = [dropped];
    const external: DependentRelation[] = [];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const dep of byId.get(cur)?.dependents ?? []) {
        const depId = viewIdentity(dep);
        if (seen.has(depId)) continue;
        seen.add(depId);
        queue.push(depId);
        if (dep.managed && recreated.has(depId)) continue;   // comes back — not a loss
        external.push(dep);
      }
    }
    if (external.length > 0) c.dependents = external;
  }
}

/**
 * Mark each `drop-column` that a live view this migration leaves in place still reads.
 *
 * A view with a drop-view or replace-view in `changes` that is not blocked is dropped or
 * rewritten around the change, so it does not strand the drop. Every other live view
 * does: a declared-`@unmanaged` one, one in a schema the model does not scope, a hand-made
 * one whose drop-view is blocked. A view with no recorded body cannot be matched, so it is
 * not blocked on.
 */
function annotateUnownedColumnReaders(
  actual: readonly ViewDescriptor[],
  changes: Change[],
): void {
  const handled = new Set<string>();
  for (const c of changes) {
    if (c.status.state === "blocked") continue;
    if (c.kind === "drop-view") handled.add(viewIdentity({ name: c.view, ...schemaSpread(c.schema) }));
    else if (c.kind === "replace-view") handled.add(viewIdentity({ name: c.view.name, ...schemaSpread(c.schema) }));
  }
  const unowned = actual.filter((v) => v.sql !== undefined && !handled.has(viewIdentity(v)));
  if (unowned.length === 0) return;
  const liveName = liveTableNames(changes);
  for (const c of changes) {
    if (c.kind !== "drop-column") continue;
    const table = liveName(c.table);
    const readBy = unowned
      .filter((v) => sqlNamesIdentifier(v.sql!, table) && sqlNamesIdentifier(v.sql!, c.column))
      .map((v) => (v.schema !== undefined ? `${v.schema}.${v.name}` : v.name));
    if (readBy.length > 0) c.readBy = readBy;
  }
}

/**
 * Postgres: a view reading a column blocks `ALTER … ALTER COLUMN TYPE`, a drop and a rename
 * of it, so those force the view to be dropped-before / recreated-after. A new default or a
 * changed nullability alters in place under a view. FK/CHECK changes are
 * `ALTER TABLE ADD/DROP CONSTRAINT` — no table rebuild — so a dependent view is unaffected.
 */
const VIEW_RECREATE_TRIGGERS_PG = new Set<Change["kind"]>([
  "change-column-type", "drop-column", "rename-column",
]);
/**
 * No dialect: the caller has not said which emitter runs, and it may be SQLite's, which
 * rebuilds the table for a nullable or default change too. Every column-altering kind
 * recreates every view over the table.
 */
const VIEW_RECREATE_TRIGGERS_UNKNOWN_DIALECT = new Set<Change["kind"]>([
  ...VIEW_RECREATE_TRIGGERS_PG,
  "change-column-nullable", "change-column-default",
]);
/**
 * SQLite / D1: recreate-and-copy DROPs + RENAMEs the whole table for ANY of these
 * (RECREATE_TRIGGERING_KINDS), which strands a dependent view across the rebuild even
 * when the columns the view reads are unchanged — an evolved `field.enum @values`, a
 * CHECK, or an FK change. So the FK/CHECK kinds join the column-altering set here. (#243)
 */
const VIEW_RECREATE_TRIGGERS_SQLITE = new Set<Change["kind"]>([
  ...VIEW_RECREATE_TRIGGERS_UNKNOWN_DIALECT,
  "add-fk", "drop-fk", "add-check", "drop-check",
]);

/** The column names a change touches, or undefined for a change that is table-wide. */
function changedColumns(c: Change): string[] | undefined {
  switch (c.kind) {
    case "change-column-type":
    case "change-column-nullable":
    case "change-column-default":
    case "drop-column":
      return [c.column];
    case "rename-column":
      return [c.from, c.to];
    default:
      return undefined;
  }
}

/** `count(*)` has a star but does not read every column; strip it before the `*` test. */
const COUNT_STAR_RE = /count\s*\(\s*\*\s*\)/gi;
/** `NATURAL JOIN` joins on every column the two tables share, naming none of them. */
const NATURAL_JOIN_RE = /\bNATURAL\b/i;

/**
 * Does the body read columns it does not name? A `*` in the select list reads every column,
 * and a `NATURAL JOIN` reads each shared column. Both are a property of the body. Generated
 * projection and report bodies use neither; a hand-written `@sql` body may.
 */
function viewReadsEveryColumn(sql: string): boolean {
  return /\*/.test(sql.replace(COUNT_STAR_RE, "")) || NATURAL_JOIN_RE.test(sql);
}

/**
 * Does `sql` read any of `cols`? A textual match on the identifier
 * ({@link sqlNamesIdentifier}), which can over-report. A body can also read a column
 * WITHOUT naming it, and those forms are `readsEverything` ({@link viewReadsEveryColumn}),
 * computed once per view rather than per altered column.
 */
function viewReadsAnyColumn(sql: string, cols: Iterable<string>, readsEverything: boolean): boolean {
  if (readsEverything) return true;
  for (const col of cols) {
    if (sqlNamesIdentifier(sql, col)) return true;
  }
  return false;
}

/**
 * The name each table has in the database before this plan runs. Pass 1c turns a renamed
 * table's drop and create into a `rename-table`, and every other change on that table is
 * keyed by its NEW name, which a live view body cannot hold yet.
 */
function liveTableNames(changes: readonly Change[]): (table: string) => string {
  const renamedFrom = new Map<string, string>();
  for (const c of changes) if (c.kind === "rename-table") renamedFrom.set(c.to, c.from);
  return (table) => renamedFrom.get(table) ?? table;
}

/**
 * Postgres: every table change that can alter a column some view body reads. Only Postgres
 * has a probe, so the kinds that rebuild a table on SQLite and D1 are not listed.
 */
const TABLE_COLUMN_CHANGES = new Set<Change["kind"]>([
  ...VIEW_RECREATE_TRIGGERS_UNKNOWN_DIALECT, "add-column", "drop-table",
]);
const VIEW_CHANGES = new Set<Change["kind"]>(["create-view", "replace-view", "drop-view"]);
/** Postgres refuses each of these on a table while a view that reads it stands. */
const TABLE_CHANGES_A_VIEW_BLOCKS = new Set<Change["kind"]>([...VIEW_RECREATE_TRIGGERS_PG, "drop-table"]);

/**
 * May the rest of this plan change what the view reads, in its new body or its live one?
 *
 * The invariant: a probe's answer is trusted only when the plan cannot change what the
 * probed body reads, and the live view may stand only while the plan changes nothing it
 * reads. The probe sees the schema as it stands and proves the NEW body. The replace runs
 * after the plan's table changes and after the view changes planned ahead of it, and the
 * LIVE view stands while they run. `changes` holds both by the time a view is planned.
 *
 *   - A derived body names every column it reads and lists every table it reads in
 *     `dependsOn`. Pass 2c turns its replace into the pair when one of those tables
 *     changes, so for the new body the probe decides.
 *   - An opaque `@sql` body may read a table `dependsOn` does not list (ADR-0043), so a
 *     change to any table's columns may be a change to what it reads.
 *   - A body that reads columns it does not name (`SELECT *`, `NATURAL JOIN`) takes its
 *     column list from what it reads, so a change to any table's columns or to any other
 *     view may change that list.
 *   - The live body, of any view, may read a table the new body no longer reads. That
 *     table is outside `dependsOn`, so Pass 2c does not see it, and the probe never saw the
 *     live body. Postgres refuses to retype, drop or rename a column of it, or to drop it,
 *     while the live view stands. The live body's own text says which tables it reads.
 */
function planMayChangeWhatBodyReads(
  expected: ViewDescriptor, actual: ViewDescriptor, changes: readonly Change[],
): boolean {
  const unnamedColumns = expected.sql !== undefined && viewReadsEveryColumn(expected.sql);
  const untracked = unnamedColumns || expected.opaque === true;
  const tracked = expected.dependsOn ?? [];
  const liveName = liveTableNames(changes);
  return changes.some((c) => {
    if (untracked && TABLE_COLUMN_CHANGES.has(c.kind)) return true;
    if (unnamedColumns && VIEW_CHANGES.has(c.kind)) return true;
    if (!TABLE_CHANGES_A_VIEW_BLOCKS.has(c.kind)) return false;
    const table = (c as { table?: string }).table;
    return typeof table === "string" && !tracked.includes(table) && liveViewReadsTable(actual, liveName(table));
  });
}

function recreateViewsDependingOnChangedTables(
  expectedViews: ViewDescriptor[],
  actualViews: ViewDescriptor[],
  changes: Change[],
  dialect: Dialect | undefined,
): void {
  // Only Postgres is known to alter a column in place, so only there is a view stranded by
  // the columns it reads. Everywhere else a triggering change strands every view over the
  // table: the recreate-and-copy dialects rebuild it, and without a dialect they may.
  const columnScoped = dialect === "postgres";
  const triggers = dialect === "postgres"
    ? VIEW_RECREATE_TRIGGERS_PG
    : dialect === undefined ? VIEW_RECREATE_TRIGGERS_UNKNOWN_DIALECT : VIEW_RECREATE_TRIGGERS_SQLITE;
  const actualById = new Map(actualViews.map((v) => [viewIdentity(v), v] as const));
  // table -> the columns altered on it, or `null` when a change rebuilds the whole table.
  const alteredTables = new Map<string, Set<string> | null>();
  for (const c of changes) {
    if (!triggers.has(c.kind)) continue;
    const t = (c as { table?: string }).table;
    if (typeof t !== "string") continue;
    const cols = changedColumns(c);
    if (cols === undefined || !columnScoped) {
      alteredTables.set(t, null);   // a rebuild strands every view over the table
    } else if (alteredTables.get(t) !== null) {
      const set = alteredTables.get(t) ?? new Set<string>();
      for (const col of cols) set.add(col);
      alteredTables.set(t, set);
    }
  }
  if (alteredTables.size === 0) return;

  // View identities already queued for a definition change, collected once instead of
  // rescanning `changes` per expected view over a diff that can carry hundreds of changes.
  const definitionQueued = new Set<string>();
  const createQueued = new Set<string>();
  for (const c of changes) {
    if (c.kind !== "replace-view" && c.kind !== "create-view") continue;
    const queuedId = viewIdentity(c.view);
    definitionQueued.add(queuedId);
    if (c.kind === "create-view") createQueued.add(queuedId);
  }

  const liveName = liveTableNames(changes);
  for (const v of expectedViews) {
    const id = viewIdentity(v);
    const viewChanges = definitionQueued.has(id);
    const sql = v.sql;
    const readsEverything = sql !== undefined && viewReadsEveryColumn(sql);
    const tracked = v.dependsOn ?? [];
    const tables = tracked.filter((t) => {
      if (!alteredTables.has(t)) return false;
      // A view whose own definition is unchanged is stranded only if it READS an altered
      // column. One already queued for a replace (its definition differs) is recreated
      // regardless: the old definition may read a column the new one does not.
      const cols = alteredTables.get(t) ?? null;
      if (cols === null || viewChanges || sql === undefined) return true;
      return viewReadsAnyColumn(sql, cols, readsEverything);
    });
    const prior = actualById.get(id);
    // The view in the database is stranded by every table ITS body reads, and that body
    // may read one `dependsOn` leaves out: a table the new body no longer reads, or one an
    // `@sql` body joins (ADR-0043). Its own text says which. On Postgres it is stranded
    // only when it also reads an altered column, as above. (A Postgres view whose
    // definition changes never gets this far as a replace: pushViewUpdate plans the pair.)
    if (prior !== undefined) {
      const priorReadsEverything = prior.sql !== undefined && viewReadsEveryColumn(prior.sql);
      for (const [t, cols] of alteredTables) {
        if (tracked.includes(t) || !liveViewReadsTable(prior, liveName(t))) continue;
        if (cols === null || prior.sql === undefined || viewReadsAnyColumn(prior.sql, cols, priorReadsEverything)) {
          tables.push(t);
        }
      }
    }
    if (tables.length === 0) continue;

    // Brand-new view (create-view already queued): the DB has no prior view to
    // block the ALTER, and the queued create-view already builds it post-change.
    if (createQueued.has(id)) continue;

    // Supersede any replace-view (CREATE OR REPLACE can't run mid-ALTER) with an
    // explicit drop(before)/create(after) pair — the emit STAGE_ORDER sequences
    // drop-view ahead of the column change and create-view after it.
    let superseded: Extract<Change, { kind: "replace-view" }> | undefined;
    for (let i = changes.length - 1; i >= 0; i--) {
      const c = changes[i]!;
      if (c.kind === "replace-view" && viewIdentity(c.view) === id) {
        superseded = c;
        changes.splice(i, 1);
      }
    }
    const reason = recreateReason(v, prior, superseded, tables, dialect);
    changes.push({
      kind: "drop-view", view: v.name, ...schemaSpread(v.schema),
      ...(prior !== undefined ? { restore: prior } : {}),
      // A superseded ADOPTION (#239) keeps its gate: the pair would otherwise auto-allow
      // overwriting a view that may be hand-written.
      ...(superseded?.unmanagedActual === true ? { unmanagedActual: true } : {}),
      ...(reason !== undefined ? { reason } : {}),
      status: ALLOWED,
    });
    changes.push({
      kind: "create-view", view: v, ...schemaSpread(v.schema),
      ...(reason !== undefined ? { reason } : {}),
      status: ALLOWED,
    });
  }
}

/**
 * Why Pass 2c recreates `v` (D3). A superseded replace-view keeps its own reason, now
 * naming the altered tables. Otherwise the definition is `unchanged` — but only when the
 * comparison Pass 2b makes on this dialect actually PROVED it equal. When it could not (no
 * expected fingerprint, or a body missing on either side) the change gets no reason, which
 * reports it as drift: the honest answer to a comparison that never ran.
 */
function recreateReason(
  v: ViewDescriptor,
  prior: ViewDescriptor | undefined,
  superseded: Extract<Change, { kind: "replace-view" }> | undefined,
  tables: readonly string[],
  dialect: Dialect | undefined,
): ViewChangeReason | undefined {
  if (superseded !== undefined) {
    const r = superseded.reason;
    return r?.kind === "definition" || r?.kind === "unfingerprinted" ? { ...r, tables } : undefined;
  }
  if (prior === undefined) return undefined;
  const proven = dialect === "postgres"
    ? v.fingerprint !== undefined && prior.fingerprint === v.fingerprint
    : viewSqlEquals(v.sql, prior.sql);
  return proven ? { kind: "unchanged", tables } : undefined;
}

const SQL_LITERAL_PATTERN = `(?:'(?:[^']|'')*'|-?\\d+(?:\\.\\d+)?|true|false)`;

function indexShapeWithoutWhereEquals(
  a: IndexDescriptor,
  b: IndexDescriptor,
  canon: ExprCanon,
  textColumns?: ReadonlySet<string>,
): boolean {
  const stored = canon.indexes.get(a);
  if (a.unique !== b.unique) return false;
  // Access method: absent = "btree" (the default).
  if ((a.using ?? "btree") !== (b.using ?? "btree")) return false;
  // Expression-key index: compare the normalized key expression (same canonicalizer
  // as predicates). Both-absent = plain index; one-absent = different.
  if ((a.expr === undefined) !== (b.expr === undefined)) return false;
  if (a.expr !== undefined && b.expr !== undefined) {
    if (!indexExprMatchesLive(stored?.expr, a.expr, b.expr, textColumns)) return false;
  }
  if (a.columns.length !== b.columns.length) return false;
  if (!a.columns.every((c, i) => c === b.columns[i])) return false;
  // Per-column ordering: an absent `orders` means all-ascending, so compare against
  // a normalized array (default "asc") rather than requiring both to be present.
  const orderAt = (ix: IndexDescriptor, i: number): "asc" | "desc" => ix.orders?.[i] ?? "asc";
  if (a.columns.some((_, i) => orderAt(a, i) !== orderAt(b, i))) return false;
  return true;
}

/**
 * True ONLY when `expected` is a generated TPH subtype unique index replacing `actual` of
 * the same name on the same table, where the ONLY difference is the discriminator value list
 * (and any author-declared `@where` is unchanged). Every other index edit stays gated.
 */
function isSubtypeFilterUpdate(
  expected: IndexDescriptor,
  actual: IndexDescriptor,
  canon: ExprCanon,
  textColumns: ReadonlySet<string>,
): boolean {
  const sf = expected.subtypeFilter;
  if (sf === undefined || actual.where === undefined || expected.where === undefined) return false;
  if (!indexShapeWithoutWhereEquals(expected, actual, canon, textColumns)) return false;
  const col = sf.column.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const normActual = normalizeCheckExpr(actual.where, textColumns);
  const discPrefixRe = new RegExp(
    `^${col}(?:=${SQL_LITERAL_PATTERN}| in ${SQL_LITERAL_PATTERN}(?:,${SQL_LITERAL_PATTERN})*)`,
  );
  const m = discPrefixRe.exec(normActual);
  if (m === null) return false;
  const rest = normActual.slice(m[0].length);
  if (sf.userWhere === undefined) return rest.length === 0;
  if (!rest.startsWith(" and ")) return false;
  return rest.slice(" and ".length) === normalizeCheckExpr(sf.userWhere, textColumns);
}

function indexEquals(
  a: IndexDescriptor,
  b: IndexDescriptor,
  canon: ExprCanon = NO_EXPR_CANON,
  textColumns?: ReadonlySet<string>,
): boolean {
  if (!indexShapeWithoutWhereEquals(a, b, canon, textColumns)) return false;
  const stored = canon.indexes.get(a);
  // Partial-index predicate: normalize (reuse the CHECK-expr canonicalizer — same PG
  // rewrites: casts, parens, whitespace) so an authored predicate compares equal to
  // the introspected `pg_get_expr` form. Both-absent = equal; one-absent = different.
  if ((a.where === undefined) !== (b.where === undefined)) return false;
  if (a.where !== undefined && b.where !== undefined) {
    if (!indexExprMatchesLive(stored?.where, a.where, b.where, textColumns)) return false;
  }
  return true;
}

function fkEquals(a: FkDescriptor, b: FkDescriptor): boolean {
  if (a.refTable !== b.refTable) return false;
  if (a.onDelete !== b.onDelete || a.onUpdate !== b.onUpdate) return false;
  if (a.columns.length !== b.columns.length || a.refColumns.length !== b.refColumns.length) return false;
  return a.columns.every((c, i) => c === b.columns[i])
      && a.refColumns.every((c, i) => c === b.refColumns[i]);
}
